/**
 * server.js - Campus Kit equipment loan API (runs on EC2).
 *
 * Request flow in AWS:
 *   Browser loads the web page from AWS Amplify Hosting.
 *   User logs in with Amazon Cognito and gets an ID token.
 *   Browser API calls (with token) -> CloudFront -> Load Balancer -> EC2 (this app) -> DynamoDB
 *                                     DynamoDB Stream -> Lambda -> LoanAudit table
 *
 * REST API (all /api/loans routes need a logged-in user):
 *   GET    /api/me             who is logged in, and their role
 *   GET    /api/loans          staff: all loans      | student: only their own
 *   GET    /api/loans/:id      staff: any loan       | student: only their own
 *   POST   /api/loans          staff: any student    | student: a loan for themselves
 *   PUT    /api/loans/:id      staff only (edit, extend, mark returned)
 *   DELETE /api/loans/:id      staff only
 *   GET    /api/activity       staff only (audit log written by Lambda)
 *   GET    /api/info           public (equipment list, server name)
 *   GET    /health             public (load balancer health check)
 */
const express = require('express');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const db = require('./db');
const auth = require('./auth');

// Safety check: never run on AWS (DynamoDB) without real Cognito login
if (db.isAws && !auth.cognitoEnabled) {
  console.error('ERROR: COGNITO_USER_POOL_ID and COGNITO_CLIENT_ID must be set when using DynamoDB.');
  process.exit(1);
}

const app = express();
const PORT = process.env.PORT || 3000;

// Kit that students can borrow, and the possible loan states
const EQUIPMENT = ['Laptop', 'DSLR camera', 'Tripod', 'Projector', 'VR headset', 'Microphone kit', 'Arduino kit'];
const STATUSES = ['On loan', 'Returned'];

// CORS: the web page is hosted on AWS Amplify (a different domain), so the
// browser must be told it may call this API. Only the Amplify domain is allowed,
// e.g. ALLOWED_ORIGIN=https://main.d1234abcd.amplifyapp.com
const ALLOWED_ORIGIN = (process.env.ALLOWED_ORIGIN || '').replace(/\/$/, '');
app.use((req, res, next) => {
  if (ALLOWED_ORIGIN && req.headers.origin === ALLOWED_ORIGIN) {
    res.set({
      'Access-Control-Allow-Origin': ALLOWED_ORIGIN,
      'Access-Control-Allow-Methods': 'GET,POST,PUT,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
      'Access-Control-Max-Age': '600',
      Vary: 'Origin',
    });
  }
  if (req.method === 'OPTIONS') return res.status(204).end(); // browser "preflight" check
  next();
});

app.use(express.json({ limit: '10kb' })); // small limit = basic abuse protection
app.use(express.static(path.join(__dirname, 'public')));

// Log every request (on EC2 these go to the system journal). No tokens are logged.
app.use((req, _res, next) => {
  console.log(`${new Date().toISOString()} ${req.method} ${req.url}`);
  next();
});

// ---------------------------------------------------------------------------
// Validation: never trust input from the browser
// ---------------------------------------------------------------------------
function validate(body) {
  const errors = [];
  const clean = {
    studentName: String(body.studentName || '').trim(),
    studentId: String(body.studentId || '').trim().toUpperCase(),
    email: String(body.email || '').trim().toLowerCase(),
    equipment: String(body.equipment || '').trim(),
    borrowDate: String(body.borrowDate || '').trim(),
    returnDate: String(body.returnDate || '').trim(),
    status: String(body.status || 'On loan').trim(),
    notes: String(body.notes || '').trim(),
  };
  const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d);

  if (clean.studentName.length < 2 || clean.studentName.length > 80) errors.push('Name must be 2-80 characters.');
  if (!/^[A-Z0-9]{4,12}$/.test(clean.studentId)) errors.push('Student ID must be 4-12 letters or numbers.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clean.email)) errors.push('Email is not valid.');
  if (!EQUIPMENT.includes(clean.equipment)) errors.push('Choose a valid item of equipment.');
  if (!isDate(clean.borrowDate)) errors.push('Borrow date must be YYYY-MM-DD.');
  if (!isDate(clean.returnDate)) errors.push('Return date must be YYYY-MM-DD.');
  if (isDate(clean.borrowDate) && isDate(clean.returnDate) && clean.returnDate < clean.borrowDate) {
    errors.push('Return date cannot be before the borrow date.');
  }
  if (!STATUSES.includes(clean.status)) errors.push('Status must be "On loan" or "Returned".');
  if (clean.notes.length > 300) errors.push('Notes must be 300 characters or less.');

  return { errors, clean };
}

// Wrap async handlers so errors go to the error handler
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// A student may only touch their own loans
const canSee = (user, loan) => user.isStaff || loan.email === user.email;

// ---------------------------------------------------------------------------
// Public routes
// ---------------------------------------------------------------------------

// Health check for the Application Load Balancer target group
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// Info: shows which EC2 instance answered (proves load balancing works)
app.get('/api/info', (_req, res) => {
  res.json({ server: os.hostname(), storage: db.mode, authMode: auth.mode, equipment: EQUIPMENT, statuses: STATUSES });
});

// ---------------------------------------------------------------------------
// Everything below needs a logged-in user
// ---------------------------------------------------------------------------
app.use('/api', auth.requireLogin);

// Who am I?
app.get('/api/me', (req, res) => res.json(req.user));

// READ all (staff: everything, student: own loans). Soonest return date first.
app.get('/api/loans', wrap(async (req, res) => {
  const items = (await db.list()).filter((loan) => canSee(req.user, loan));
  items.sort((a, b) => a.returnDate.localeCompare(b.returnDate));
  res.json(items);
}));

// READ one
app.get('/api/loans/:id', wrap(async (req, res) => {
  const item = await db.get(req.params.id);
  if (!item || !canSee(req.user, item)) return res.status(404).json({ error: 'Loan not found' });
  res.json(item);
}));

// CREATE (students can only create a loan for themselves)
app.post('/api/loans', wrap(async (req, res) => {
  const body = { ...req.body };
  if (!req.user.isStaff) {
    body.email = req.user.email; // taken from the verified token, not from the form
    body.status = 'On loan';
  }
  const { errors, clean } = validate(body);
  if (errors.length) return res.status(400).json({ errors });

  const now = new Date().toISOString();
  const item = { id: crypto.randomUUID(), ...clean, createdBy: req.user.email, createdAt: now, updatedAt: now };
  await db.create(item);
  res.status(201).json(item);
}));

// UPDATE (staff only)
app.put('/api/loans/:id', auth.staffOnly, wrap(async (req, res) => {
  const { errors, clean } = validate(req.body);
  if (errors.length) return res.status(400).json({ errors });

  const item = await db.update(req.params.id, { ...clean, updatedAt: new Date().toISOString() });
  if (!item) return res.status(404).json({ error: 'Loan not found' });
  res.json(item);
}));

// DELETE (staff only)
app.delete('/api/loans/:id', auth.staffOnly, wrap(async (req, res) => {
  const ok = await db.remove(req.params.id);
  if (!ok) return res.status(404).json({ error: 'Loan not found' });
  res.status(204).end();
}));

// Activity log written by the Lambda function (staff only)
app.get('/api/activity', auth.staffOnly, wrap(async (_req, res) => {
  const items = await db.activity();
  items.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  res.json(items.slice(0, 15));
}));

// Error handler: log details on the server, show a generic message to users
app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

app.listen(PORT, () => {
  console.log(`Campus Kit Loans running on port ${PORT}`);
  console.log(`Storage: ${db.mode}`);
  console.log(`Login:   ${auth.cognitoEnabled ? 'Amazon Cognito' : 'LOCAL TEST LOGIN (not for AWS)'}`);
  console.log(`CORS allowed origin: ${ALLOWED_ORIGIN || '(none - same origin only)'}`);
});
