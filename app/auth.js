/**
 * auth.js - Login checks for the API.
 *
 * Users log in with Amazon Cognito (AWS's identity service for app users).
 * After login, the browser sends the Cognito "ID token" with every request:
 *     Authorization: Bearer <token>
 * This file checks that token on EVERY request:
 *   - signature (it really came from our Cognito user pool)
 *   - expiry (tokens last 1 hour)
 *   - audience (it was issued for our app client)
 * The user's role comes from their Cognito group:
 *   - "Staff" group  -> full access to all loans
 *   - anyone else    -> student: can only see and request their own loans
 *
 * LOCAL TEST MODE: when Cognito is not configured AND the app is not using
 * DynamoDB, a simple test login is accepted so the app can be tried on a laptop.
 * It is impossible to use this mode on AWS (see server.js start-up check).
 */
const { CognitoJwtVerifier } = require('aws-jwt-verify');

const USER_POOL_ID = process.env.COGNITO_USER_POOL_ID; // e.g. eu-west-2_AbCdEf123
const CLIENT_ID = process.env.COGNITO_CLIENT_ID;       // the app client id
const STAFF_GROUP = 'Staff';

const cognitoEnabled = Boolean(USER_POOL_ID && CLIENT_ID);

const verifier = cognitoEnabled
  ? CognitoJwtVerifier.create({ userPoolId: USER_POOL_ID, clientId: CLIENT_ID, tokenUse: 'id' })
  : null;

// Turn a token into { email, name, isStaff }, or throw if it is not valid
async function userFromToken(token) {
  if (cognitoEnabled) {
    const claims = await verifier.verify(token);
    const groups = claims['cognito:groups'] || [];
    return {
      email: String(claims.email || '').toLowerCase(),
      name: claims.name || claims.email,
      isStaff: groups.includes(STAFF_GROUP),
    };
  }

  // Local test mode only. Token looks like "local:staff:jane@uni.ac.uk"
  const match = /^local:(staff|student):([^\s@]+@[^\s@]+)$/.exec(token);
  if (!match) throw new Error('Invalid local test token');
  return { email: match[2].toLowerCase(), name: match[2], isStaff: match[1] === 'staff' };
}

// Middleware: request must come from a logged-in user
function requireLogin(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return res.status(401).json({ error: 'Please log in.' });

  userFromToken(token)
    .then((user) => {
      req.user = user;
      next();
    })
    .catch(() => res.status(401).json({ error: 'Your session has expired. Please log in again.' }));
}

// Middleware: only users in the Cognito "Staff" group
function staffOnly(req, res, next) {
  if (!req.user.isStaff) return res.status(403).json({ error: 'Only staff can do this.' });
  next();
}

module.exports = {
  requireLogin,
  staffOnly,
  cognitoEnabled,
  mode: cognitoEnabled ? 'cognito' : 'local',
};
