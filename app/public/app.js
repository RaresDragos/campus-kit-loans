// app.js - Browser code. Hosted on AWS Amplify.
// 1. The user logs in with Amazon Cognito and gets an ID token.
// 2. Every API call sends that token to the API on EC2 (through CloudFront + ALB).
// 3. The page shows staff or student features depending on the user's role.

const CFG = window.APP_CONFIG || {};
const API_BASE = (CFG.apiBase || '').replace(/\/$/, '');
const COGNITO_DOMAIN = (CFG.cognitoDomain || '').replace(/\/$/, '');

const $ = (id) => document.getElementById(id);
const form = $('loan-form');
const fields = ['studentName', 'studentId', 'email', 'equipment', 'borrowDate', 'returnDate', 'status', 'notes'];
const today = () => new Date().toISOString().slice(0, 10);

let authMode = 'local'; // 'cognito' on AWS, 'local' on a laptop (told by the API)
let me = null;          // { email, name, isStaff }

// =====================================================================
// LOGIN with Amazon Cognito (OAuth 2.0 "authorization code + PKCE")
// The password is typed on Cognito's own login page, never in this app.
// The token is kept in sessionStorage, so it is cleared when the tab closes.
// =====================================================================
const token = {
  get: () => sessionStorage.getItem('idToken'),
  set: (v) => (v ? sessionStorage.setItem('idToken', v) : sessionStorage.removeItem('idToken')),
};
const redirectUri = () => location.origin + '/';
const base64url = (bytes) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

// Send the user to the Cognito login page
async function startCognitoLogin() {
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const state = base64url(crypto.getRandomValues(new Uint8Array(16)));
  sessionStorage.setItem('pkce', JSON.stringify({ verifier, state }));

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CFG.cognitoClientId,
    redirect_uri: redirectUri(),
    scope: 'openid email profile',
    code_challenge_method: 'S256',
    code_challenge: challenge,
    state,
  });
  location.assign(`${COGNITO_DOMAIN}/oauth2/authorize?${params}`);
}

// When Cognito sends the user back with ?code=..., swap the code for tokens
async function finishCognitoLogin() {
  const query = new URLSearchParams(location.search);
  const code = query.get('code');
  if (!code) return;
  history.replaceState(null, '', location.pathname); // remove ?code from the address bar

  const saved = JSON.parse(sessionStorage.getItem('pkce') || '{}');
  sessionStorage.removeItem('pkce');
  if (query.get('state') !== saved.state) throw new Error('Login check failed. Please try again.');

  const res = await fetch(`${COGNITO_DOMAIN}/oauth2/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: CFG.cognitoClientId,
      code,
      redirect_uri: redirectUri(),
      code_verifier: saved.verifier,
    }),
  });
  if (!res.ok) throw new Error('Login failed. Please try again.');
  const tokens = await res.json();
  token.set(tokens.id_token);
}

function logout() {
  token.set(null);
  me = null;
  if (authMode === 'cognito') {
    const params = new URLSearchParams({ client_id: CFG.cognitoClientId, logout_uri: redirectUri() });
    location.assign(`${COGNITO_DOMAIN}/logout?${params}`);
  } else {
    showLogin();
  }
}

// =====================================================================
// API helper: adds the login token to every request
// =====================================================================
async function api(method, url, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token.get()) headers.Authorization = `Bearer ${token.get()}`;

  const res = await fetch(API_BASE + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401) { // not logged in, or token expired
    token.set(null);
    showLogin();
    throw new Error('Please log in again.');
  }
  if (res.status === 204) return null;
  const data = await res.json();
  if (!res.ok) throw new Error((data.errors || [data.error]).join(' '));
  return data;
}

// =====================================================================
// Screens
// =====================================================================
function showLogin() {
  $('app-view').hidden = true;
  $('user-bar').hidden = true;
  $('login-view').hidden = false;
  $('cognito-login').hidden = authMode !== 'cognito';
  $('local-login').hidden = authMode !== 'local';
}

async function showApp() {
  me = await api('GET', '/api/me');
  document.body.classList.toggle('student', !me.isStaff);
  $('login-view').hidden = true;
  $('app-view').hidden = false;
  $('user-bar').hidden = false;
  $('user-email').textContent = me.email;
  $('user-role').textContent = me.isStaff ? 'Staff' : 'Student';
  $('list-title').textContent = me.isStaff ? 'All loans' : 'My loans';
  resetForm();
  refresh();
}

// Local test login (only offered when the API says authMode = 'local')
$('local-login').addEventListener('submit', (e) => {
  e.preventDefault();
  token.set(`local:${$('local-role').value}:${$('local-email').value.trim()}`);
  showApp().catch((err) => ($('login-error').textContent = err.message));
});
$('cognito-btn').onclick = () => startCognitoLogin();
$('logout').onclick = logout;

// =====================================================================
// Page helpers
// =====================================================================
function toast(message) {
  const t = $('toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 2500);
}

// Build a table cell safely (textContent prevents HTML/script injection)
function cell(text) {
  const td = document.createElement('td');
  td.textContent = text;
  return td;
}

function button(label, className, onClick) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.className = className;
  b.onclick = onClick;
  return b;
}

// A loan is overdue if it is still out and the return date has passed
function statusBadge(loan) {
  const overdue = loan.status === 'On loan' && loan.returnDate < today();
  const label = overdue ? 'Overdue' : loan.status;
  const span = document.createElement('span');
  span.className = 'badge ' + label.replace(' ', '-').toLowerCase();
  span.textContent = label;
  const td = document.createElement('td');
  td.append(span);
  return td;
}

// =====================================================================
// READ
// =====================================================================
async function loadLoans() {
  const items = await api('GET', '/api/loans');
  const list = $('list');
  list.replaceChildren();
  $('empty').hidden = items.length > 0;

  for (const loan of items) {
    const tr = document.createElement('tr');
    tr.append(
      cell(loan.equipment), cell(loan.studentName), cell(loan.studentId),
      cell(loan.borrowDate), cell(loan.returnDate), statusBadge(loan),
    );
    const actions = document.createElement('td');
    actions.className = 'buttons';
    if (me.isStaff) { // only staff can change or delete loans
      if (loan.status === 'On loan') actions.append(button('Mark returned', 'small', () => markReturned(loan)));
      actions.append(
        button('Edit', 'small secondary', () => startEdit(loan)),
        button('Delete', 'small danger', () => removeLoan(loan)),
      );
    }
    tr.append(actions);
    list.append(tr);
  }
}

async function loadActivity() {
  if (!me.isStaff) return;
  const items = await api('GET', '/api/activity');
  const ul = $('activity');
  ul.replaceChildren();
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = 'No activity yet.';
    ul.append(li);
  }
  const words = { INSERT: 'Created', MODIFY: 'Updated', REMOVE: 'Deleted' };
  for (const e of items) {
    const li = document.createElement('li');
    const tag = document.createElement('span');
    tag.className = `tag ${e.action}`;
    tag.textContent = words[e.action] || e.action;
    li.append(tag, `${e.equipment || 'Loan'} · ${e.studentName || ''} (${e.status || ''}) — ${new Date(e.timestamp).toLocaleString()}`);
    ul.append(li);
  }
}

async function refresh() {
  try {
    await loadLoans();
    await loadActivity();
  } catch (err) {
    toast('Could not load data: ' + err.message);
  }
}

// Lambda runs asynchronously, so wait a moment before reloading the activity log
async function afterChange(message) {
  toast(message);
  await loadLoans();
  setTimeout(loadActivity, 1500);
}

// =====================================================================
// CREATE / UPDATE
// =====================================================================
form.addEventListener('submit', async (e) => {
  e.preventDefault();
  $('form-errors').textContent = '';
  const data = Object.fromEntries(fields.map((f) => [f, $(f).value]));
  const id = $('id').value;

  try {
    if (id) {
      await api('PUT', `/api/loans/${id}`, data);
      resetForm();
      await afterChange('Loan updated');
    } else {
      await api('POST', '/api/loans', data);
      resetForm();
      await afterChange(me.isStaff ? 'Loan created' : 'Loan requested');
    }
  } catch (err) {
    $('form-errors').textContent = err.message;
  }
});

// Quick UPDATE: one click to mark kit as returned (staff)
async function markReturned(loan) {
  try {
    await api('PUT', `/api/loans/${loan.id}`, { ...loan, status: 'Returned' });
    await afterChange(`${loan.equipment} marked as returned`);
  } catch (err) {
    toast(err.message);
  }
}

function startEdit(loan) {
  $('id').value = loan.id;
  fields.forEach((f) => ($(f).value = loan[f] || ''));
  $('email').readOnly = false;
  $('form-title').textContent = 'Edit loan';
  $('submit-btn').textContent = 'Save changes';
  $('cancel-edit').hidden = false;
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function resetForm() {
  form.reset();
  $('id').value = '';
  $('borrowDate').value = today();
  $('cancel-edit').hidden = true;
  $('form-errors').textContent = '';
  if (me && !me.isStaff) {
    // Students can only request kit for themselves: email comes from their login
    $('email').value = me.email;
    $('email').readOnly = true;
    $('form-title').textContent = 'Request equipment';
    $('submit-btn').textContent = 'Request loan';
  } else {
    $('email').readOnly = false;
    $('form-title').textContent = 'New loan';
    $('submit-btn').textContent = 'Create loan';
  }
}
$('cancel-edit').onclick = resetForm;

// =====================================================================
// DELETE (staff)
// =====================================================================
async function removeLoan(loan) {
  if (!confirm(`Delete the ${loan.equipment} loan for ${loan.studentName}?`)) return;
  try {
    await api('DELETE', `/api/loans/${loan.id}`);
    if ($('id').value === loan.id) resetForm();
    await afterChange('Loan deleted');
  } catch (err) {
    toast(err.message);
  }
}

// =====================================================================
// Start
// =====================================================================
$('refresh').onclick = refresh;

(async function init() {
  try {
    const info = await api('GET', '/api/info');
    authMode = info.authMode;
    $('equipment').replaceChildren(...info.equipment.map((s) => new Option(s, s)));
    $('status').replaceChildren(...info.statuses.map((s) => new Option(s, s)));
    $('server-info').textContent = `Served by: ${info.server} · Storage: ${info.storage} · Login: ${authMode === 'cognito' ? 'Amazon Cognito' : 'local test'}`;
  } catch {
    $('server-info').textContent = 'Server not reachable';
    return;
  }

  try {
    if (authMode === 'cognito') await finishCognitoLogin();
    if (token.get()) await showApp();
    else showLogin();
  } catch (err) {
    showLogin();
    $('login-error').textContent = err.message;
  }
})();
