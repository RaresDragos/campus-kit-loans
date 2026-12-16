/**
 * crud-test.js - Automated functional + security test (Task 3 evidence).
 *
 * LOCAL (no setup needed):
 *   node test/crud-test.js
 *
 * AWS (needs real Cognito tokens - see DEPLOY-GUIDE.md, Step 11):
 *   $env:STAFF_TOKEN   = "<ID token of a user in the Staff group>"
 *   $env:STUDENT_TOKEN = "<ID token of a student user>"      (optional)
 *   node test/crud-test.js https://d1234abcd.cloudfront.net
 *
 * Steps: login checks -> Create -> Read -> Update -> Delete -> gone -> bad input -> role checks.
 */
const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const isLocal = /localhost|127\.0\.0\.1/.test(BASE);

// Local mode accepts simple test tokens. On AWS, real Cognito tokens are required.
const STAFF = process.env.STAFF_TOKEN || (isLocal ? 'local:staff:staff@uni.ac.uk' : '');
const STUDENT = process.env.STUDENT_TOKEN || (isLocal ? 'local:student:jane@student.ac.uk' : '');

let passed = 0;
let failed = 0;

function check(name, condition, detail = '') {
  if (condition) { passed++; console.log(`  PASS  ${name}`); }
  else { failed++; console.log(`  FAIL  ${name} ${detail}`); }
}

async function call(method, path, body, tokenValue) {
  const headers = { 'Content-Type': 'application/json' };
  if (tokenValue) headers.Authorization = `Bearer ${tokenValue}`;
  const res = await fetch(BASE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: res.status, data };
}

(async () => {
  console.log(`\nTesting ${BASE}\n`);
  if (!STAFF) {
    console.log('Set STAFF_TOKEN first (see DEPLOY-GUIDE.md, Step 11).');
    process.exit(1);
  }

  // 0. Health check and login protection
  const health = await call('GET', '/health');
  check('Health check returns 200', health.status === 200);
  const noLogin = await call('GET', '/api/loans');
  check('No login -> 401 (data is protected)', noLogin.status === 401);
  const fake = await call('GET', '/api/loans', null, 'fake-token');
  check('Fake token -> 401', fake.status === 401);

  // 1. CREATE (staff)
  const sample = {
    studentName: 'Test Student', studentId: 'S1234567', email: 'test@student.ac.uk',
    equipment: 'DSLR camera', borrowDate: '2027-01-10', returnDate: '2027-01-17',
    status: 'On loan', notes: 'Created by automated test',
  };
  const created = await call('POST', '/api/loans', sample, STAFF);
  check('CREATE returns 201', created.status === 201, `(got ${created.status})`);
  const id = created.data && created.data.id;
  check('CREATE returns an id', Boolean(id));

  // 2. READ
  const read = await call('GET', `/api/loans/${id}`, null, STAFF);
  check('READ returns the new loan', read.status === 200 && read.data.equipment === 'DSLR camera');
  const list = await call('GET', '/api/loans', null, STAFF);
  check('LIST contains the new loan', Array.isArray(list.data) && list.data.some((l) => l.id === id));

  // 3. UPDATE (student returns the camera)
  const updated = await call('PUT', `/api/loans/${id}`, { ...sample, status: 'Returned' }, STAFF);
  check('UPDATE returns 200', updated.status === 200);
  const reread = await call('GET', `/api/loans/${id}`, null, STAFF);
  check('Database shows status "Returned"', reread.data.status === 'Returned');

  // 4. Validation
  const bad = await call('POST', '/api/loans', { ...sample, email: 'not-an-email' }, STAFF);
  check('Invalid email is rejected (400)', bad.status === 400);
  const badDates = await call('POST', '/api/loans', { ...sample, returnDate: '2027-01-01' }, STAFF);
  check('Return date before borrow date is rejected (400)', badDates.status === 400);

  // 5. Role checks (student = least privilege)
  if (STUDENT) {
    const me = await call('GET', '/api/me', null, STUDENT);
    const own = await call('POST', '/api/loans', { ...sample, email: 'someone.else@uni.ac.uk' }, STUDENT);
    check('Student can request a loan (201)', own.status === 201);
    check('Student loan uses their own email, not the one sent', own.data && own.data.email === me.data.email);
    const studentList = await call('GET', '/api/loans', null, STUDENT);
    check('Student only sees their own loans', studentList.data.every((l) => l.email === me.data.email));
    const studentRead = await call('GET', `/api/loans/${id}`, null, STUDENT);
    check("Student cannot read someone else's loan (404)", studentRead.status === 404);
    const studentDelete = await call('DELETE', `/api/loans/${own.data.id}`, null, STUDENT);
    check('Student cannot delete (403)', studentDelete.status === 403);
    const studentActivity = await call('GET', '/api/activity', null, STUDENT);
    check('Student cannot see the audit log (403)', studentActivity.status === 403);
    await call('DELETE', `/api/loans/${own.data.id}`, null, STAFF); // clean up
  } else {
    console.log('  SKIP  Student role checks (set STUDENT_TOKEN to run them)');
  }

  // 6. DELETE (staff)
  const del = await call('DELETE', `/api/loans/${id}`, null, STAFF);
  check('DELETE returns 204', del.status === 204);
  const gone = await call('GET', `/api/loans/${id}`, null, STAFF);
  check('Deleted loan is gone (404)', gone.status === 404);

  console.log(`\nResult: ${passed} passed, ${failed} failed\n`);
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error('Test could not run:', err.message);
  process.exit(1);
});
