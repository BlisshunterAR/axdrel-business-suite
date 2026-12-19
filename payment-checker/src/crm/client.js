// Read-only connection to the online CRM.
//
// Uses the same login as the website (username + password + 4-digit code).
// Only three CRM calls are ever made: log in, read the data (GET /api/state)
// and log out. Nothing is ever written to the CRM. Only Admin accounts may
// use this program; anyone else is logged out again straight away.

export class CrmError extends Error {
  constructor(message, { status, needsPin, hasPin } = {}) {
    super(message);
    this.status = status;
    this.needsPin = needsPin;
    this.hasPin = hasPin;
  }
}

export function normalizeCrmUrl(url) {
  let u = String(url || '').trim();
  if (!u) throw new CrmError('Enter the CRM address.');
  if (!/^https?:\/\//i.test(u)) u = `https://${u}`;
  const parsed = new URL(u);
  if (parsed.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(parsed.hostname)) throw new CrmError('The CRM address must start with https://');
  return parsed.origin;
}

async function call(baseUrl, path, { method = 'GET', body, token } = {}) {
  const headers = { Accept: 'application/json', 'User-Agent': 'AxdrelPaymentChecker/1.0' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Cookie = `session=${encodeURIComponent(token)}`;
  let res;
  try {
    res = await fetch(baseUrl + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual', signal: AbortSignal.timeout(60000) });
  } catch (err) {
    throw new CrmError(`Could not reach the CRM at ${baseUrl}. Check the internet connection. (${err.cause?.code || err.message})`);
  }
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
  return { res, json, text };
}

function sessionFrom(res) {
  for (const c of res.headers.getSetCookie?.() || []) {
    const m = /^session=([^;]*)/.exec(c);
    if (m && m[1]) return decodeURIComponent(m[1]);
  }
  return null;
}

/**
 * Step 1 (password) and step 2 (code). Returns { needsPin, hasPin } until the
 * code is given, then { token, user }.
 */
export async function crmLogin(baseUrl, { username, password, pin }) {
  if (!username || !password) throw new CrmError('Enter your username and password.');
  const body = { username: String(username).trim(), password: String(password), remember: false };
  if (pin !== undefined && pin !== '') body.pin = String(pin);
  const { res, json } = await call(baseUrl, '/api/login', { method: 'POST', body });
  if (res.status === 429) throw new CrmError(json?.error || 'Too many failed logins. Try again in 15 minutes.', { status: 429 });
  if (!res.ok) throw new CrmError(json?.error || `Login failed (HTTP ${res.status}).`, { status: res.status, needsPin: json?.needsPin, hasPin: json?.hasPin });
  if (json?.needsPin) {
    if (!json.hasPin) {
      // Choosing a code would be a change in the CRM; this program never changes anything.
      throw new CrmError('This account has no 4-digit login code yet. Log in once on the CRM website to choose one, then come back.', { needsPin: true, hasPin: false });
    }
    return { needsPin: true, hasPin: true, name: json.name || '' };
  }
  const token = sessionFrom(res);
  if (!token) throw new CrmError('The CRM accepted the login but sent no session. Is this the right CRM address?');
  // Check the account before anything else is read.
  const state = await crmReadState(baseUrl, token);
  const user = state.user || {};
  if (!(user.role === 'Admin' || user.master === true)) {
    await crmLogout(baseUrl, token);
    throw new CrmError('Only Admin accounts can use the Payment Checker.', { status: 403 });
  }
  return { token, user: { id: user.id, name: user.name, username: user.username, role: user.role }, state };
}

/** GET /api/state: everything the CRM shows an admin. Read-only. */
export async function crmReadState(baseUrl, token) {
  const { res, json } = await call(baseUrl, '/api/state', { token });
  if (res.status === 401) throw Object.assign(new CrmError('The CRM session has ended. Please log in again.', { status: 401 }), { sessionEnded: true });
  if (!res.ok || !json?.data) throw new CrmError(json?.error || `Could not read the CRM data (HTTP ${res.status}).`, { status: res.status });
  return json;
}

export async function crmLogout(baseUrl, token) {
  try { await call(baseUrl, '/api/logout', { method: 'POST', body: {}, token }); } catch { /* ignore */ }
}
