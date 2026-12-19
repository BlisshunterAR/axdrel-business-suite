// The Payment Checker runs as a small web server on this PC only (127.0.0.1),
// shown in the normal web browser. Nothing leaves the PC except the read-only
// calls to the CRM (log in, read data, log out).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { readStatementPdf, StatementReadError } from '../statement/index.js';
import { formatCents } from '../statement/money.js';
import { crmLogin, crmLogout, crmReadState, normalizeCrmUrl, CrmError } from '../crm/client.js';
import { buildSnapshot } from '../crm/snapshot.js';
import { runCheck } from '../match/match.js';
import { reportHtml, reportXlsx } from '../report/report.js';

export const VERSION = '1.1.0';
export const DEFAULT_CRM_URL = 'https://axdrel-crm-ricks.vercel.app';

export function dataDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), '.local', 'share');
  return path.join(base, 'AxdrelPaymentChecker');
}

export function createApp({ uiHtml, dir = dataDir(), appToken = crypto.randomBytes(24).toString('hex') } = {}) {
  for (const sub of ['statements', 'snapshots', 'checks']) fs.mkdirSync(path.join(dir, sub), { recursive: true });
  const file = (...p) => path.join(dir, ...p);
  const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } };
  const writeJson = (f, v) => { const tmp = `${f}.tmp`; fs.writeFileSync(tmp, JSON.stringify(v)); fs.renameSync(tmp, f); };
  const newId = () => `${new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)}-${crypto.randomBytes(3).toString('hex')}`;
  const safeId = id => (/^[\w-]{6,60}$/.test(id) ? id : null);
  const list = sub => fs.readdirSync(file(sub)).filter(f => f.endsWith('.json')).sort().reverse().map(f => f.slice(0, -5));

  let session = null; // { crmUrl, token, user, snapshotId }
  const settings = () => ({ crmUrl: DEFAULT_CRM_URL, ...readJson(file('settings.json'), {}) });

  function statementSummary(id, s) {
    const st = s.statement;
    return {
      id, file: s.file, addedAt: s.addedAt, ok: Boolean(s.verification?.ok), error: s.error || null,
      account: st?.header.account, currency: st?.header.currency, from: st?.header.from, to: st?.header.to, name: st?.header.name,
      pages: st?.pages, lines: st?.transactions.length, opening: st?.opening, closing: st?.closing, totals: st?.totals,
      checks: s.verification?.checks || [],
      counts: st ? st.transactions.reduce((m, t) => ((m[t.kind] = (m[t.kind] || 0) + 1), m), {}) : {},
    };
  }
  function snapshotSummary(id, s) {
    if (!s) return null;
    const pays = s.payments.filter(p => !p.refund);
    return { id, takenAt: s.takenAt, company: s.company, takenBy: s.takenBy, orders: s.orders.length, payments: pays.length,
      byMethod: pays.reduce((m, p) => ((m[p.method] = (m[p.method] || 0) + 1), m), {}),
      openOrders: s.orders.filter(o => !o.canceled && o.balance > 0).length };
  }
  function checkListItem(id, c) {
    return { id, from: c.result.from, to: c.result.to, createdAt: c.result.createdAt, createdBy: c.createdBy, summary: c.result.summary,
      ticked: Object.values(c.marks?.ticks || {}).filter(Boolean).length };
  }

  async function body(req, limit) {
    const chunks = [];
    let size = 0;
    for await (const ch of req) { size += ch.length; if (size > limit) throw Object.assign(new Error('File too large'), { status: 413 }); chunks.push(ch); }
    return Buffer.concat(chunks);
  }
  const json = async req => { const b = await body(req, 2_000_000); return b.length ? JSON.parse(b.toString('utf8')) : {}; };
  const send = (res, status, data, headers = {}) => {
    const isBuf = Buffer.isBuffer(data);
    res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...(isBuf || typeof data === 'string' ? {} : { 'Content-Type': 'application/json; charset=utf-8' }), ...headers });
    res.end(isBuf || typeof data === 'string' ? data : JSON.stringify(data));
  };
  const fail = (res, status, error) => send(res, status, { error });

  async function route(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const p = url.pathname;
    // Only this PC's browser, through the page this program opened.
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return fail(res, 403, 'Forbidden');
    if (req.method === 'GET' && p === '/') {
      return send(res, 200, uiHtml, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'", 'Referrer-Policy': 'no-referrer' });
    }
    const token = req.headers['x-app-token'] || url.searchParams.get('t');
    if (!token || token.length !== appToken.length || !crypto.timingSafeEqual(Buffer.from(String(token)), Buffer.from(appToken))) return fail(res, 403, 'Open the program from its own window.');

    if (p === '/api/status' && req.method === 'GET') return send(res, 200, { version: VERSION, loggedIn: Boolean(session), user: session?.user || null, crmUrl: session?.crmUrl || settings().crmUrl, dataDir: dir });
    if (p === '/api/login' && req.method === 'POST') {
      const b = await json(req);
      const crmUrl = normalizeCrmUrl(b.crmUrl || settings().crmUrl);
      const r = await crmLogin(crmUrl, { username: b.username, password: b.password, pin: b.pin });
      if (r.needsPin) return send(res, 200, { needsPin: true, name: r.name });
      writeJson(file('settings.json'), { ...settings(), crmUrl, lastUsername: String(b.username || '').trim() });
      const snap = buildSnapshot(r.state, { crmUrl });
      const snapshotId = newId();
      writeJson(file('snapshots', `${snapshotId}.json`), snap);
      session = { crmUrl, token: r.token, user: r.user, snapshotId };
      return send(res, 200, { ok: true, user: r.user, snapshot: snapshotSummary(snapshotId, snap) });
    }
    if (p === '/api/settings' && req.method === 'GET') { const s = settings(); return send(res, 200, { crmUrl: s.crmUrl, lastUsername: s.lastUsername || '' }); }
    if (!session) return fail(res, 401, 'Please log in with your CRM admin account.');

    if (p === '/api/logout' && req.method === 'POST') { const s = session; session = null; await crmLogout(s.crmUrl, s.token); return send(res, 200, { ok: true }); }

    if (p === '/api/pull' && req.method === 'POST') {
      const state = await crmReadState(session.crmUrl, session.token);
      if (!(state.user?.role === 'Admin' || state.user?.master)) { session = null; throw new CrmError('This account is no longer an Admin.', { status: 403 }); }
      const snap = buildSnapshot(state, { crmUrl: session.crmUrl });
      const id = newId();
      writeJson(file('snapshots', `${id}.json`), snap);
      session.snapshotId = id;
      return send(res, 200, snapshotSummary(id, snap));
    }
    if (p === '/api/snapshot' && req.method === 'GET') return send(res, 200, snapshotSummary(session.snapshotId, readJson(file('snapshots', `${session.snapshotId}.json`), null)));

    if (p === '/api/statements' && req.method === 'POST') {
      const name = String(url.searchParams.get('name') || 'statement.pdf').replace(/[^\w .()-]/g, '_').slice(0, 120);
      const bytes = await body(req, 50_000_000);
      if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') return fail(res, 400, `${name} is not a PDF file.`);
      const id = newId();
      let rec;
      try {
        const { statement, verification } = await readStatementPdf(bytes);
        rec = { file: name, addedAt: new Date().toISOString(), sha256: crypto.createHash('sha256').update(bytes).digest('hex'), statement, verification };
      } catch (err) {
        const msg = err instanceof StatementReadError ? err.message : `The PDF could not be read: ${err.message}`;
        rec = { file: name, addedAt: new Date().toISOString(), statement: null, verification: { ok: false, checks: [] }, error: msg };
      }
      writeJson(file('statements', `${id}.json`), rec);
      return send(res, 200, statementSummary(id, rec));
    }
    if (p === '/api/statements' && req.method === 'GET') return send(res, 200, list('statements').map(id => statementSummary(id, readJson(file('statements', `${id}.json`), {}))));
    let m;
    if ((m = /^\/api\/statements\/([\w-]+)$/.exec(p))) {
      const id = safeId(m[1]); const f = id && file('statements', `${id}.json`);
      if (!f || !fs.existsSync(f)) return fail(res, 404, 'Not found');
      if (req.method === 'DELETE') { fs.unlinkSync(f); return send(res, 200, { ok: true }); }
      const s = readJson(f, {});
      return send(res, 200, { ...statementSummary(id, s), transactions: s.statement?.transactions || [] });
    }

    if (p === '/api/checks' && req.method === 'POST') {
      const b = await json(req);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(b.from || '') || !/^\d{4}-\d{2}-\d{2}$/.test(b.to || '') || b.from > b.to) return fail(res, 400, 'Choose a valid period.');
      const ids = (b.statementIds || []).map(safeId).filter(Boolean);
      const statements = ids.map(id => ({ id, ...readJson(file('statements', `${id}.json`), {}) })).filter(s => s.statement);
      if (!statements.some(s => s.verification?.ok)) return fail(res, 400, 'Add at least one verified bank statement.');
      const snapshot = readJson(file('snapshots', `${session.snapshotId}.json`), null);
      if (!snapshot) return fail(res, 400, 'Pull the CRM data first.');
      const result = runCheck({ snapshot, statements, from: b.from, to: b.to });
      const id = newId();
      writeJson(file('checks', `${id}.json`), { result, createdBy: session.user.name, statementIds: ids, snapshotId: session.snapshotId, marks: { ticks: {}, notes: {} } });
      return send(res, 200, { id });
    }
    if (p === '/api/checks' && req.method === 'GET') return send(res, 200, list('checks').map(id => checkListItem(id, readJson(file('checks', `${id}.json`), null))).filter(c => c.from));
    if ((m = /^\/api\/checks\/([\w-]+)(\/marks)?$/.exec(p))) {
      const id = safeId(m[1]); const f = id && file('checks', `${id}.json`);
      if (!f || !fs.existsSync(f)) return fail(res, 404, 'Not found');
      const c = readJson(f, null);
      if (m[2] && req.method === 'POST') {
        const b = await json(req);
        const key = String(b.key || '').slice(0, 100);
        if (!key) return fail(res, 400, 'No row');
        c.marks = c.marks || { ticks: {}, notes: {} };
        if (b.ticked !== undefined) { if (b.ticked) c.marks.ticks[key] = { by: session.user.name, at: new Date().toISOString() }; else delete c.marks.ticks[key]; }
        if (b.note !== undefined) { const n = String(b.note).slice(0, 1000); if (n) c.marks.notes[key] = n; else delete c.marks.notes[key]; }
        writeJson(f, c);
        return send(res, 200, c.marks);
      }
      if (req.method === 'DELETE') { fs.unlinkSync(f); return send(res, 200, { ok: true }); }
      return send(res, 200, { id, ...c });
    }
    if ((m = /^\/report\/([\w-]+)\.(html|xlsx)$/.exec(p)) && req.method === 'GET') {
      const id = safeId(m[1]); const c = id && readJson(file('checks', `${id}.json`), null);
      if (!c) return fail(res, 404, 'Not found');
      const include = Object.fromEntries(['paid', 'check', 'missing', 'notInCrm', 'open'].map(k => [k, url.searchParams.get(k) !== '0']));
      if (url.searchParams.get('paid') === null) include.paid = false;
      const marks = { ticks: c.marks?.ticks || {}, notes: c.marks?.notes || {}, include };
      const base = `Payment-check-${c.result.from}-to-${c.result.to}`;
      if (m[2] === 'html') return send(res, 200, reportHtml(c.result, marks), { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'" });
      return send(res, 200, reportXlsx(c.result, marks), { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${base}.xlsx"` });
    }
    return fail(res, 404, 'Not found');
  }

  const server = http.createServer((req, res) => {
    route(req, res).catch(err => {
      const status = err instanceof CrmError ? (err.sessionEnded ? 401 : 400) : err.status || (err instanceof SyntaxError ? 400 : 500);
      if (err instanceof CrmError && err.sessionEnded) session = null;
      if (status === 500) console.error(err);
      if (!res.headersSent) send(res, status, { error: err.message || 'Something went wrong', ...(err.needsPin ? { needsPin: true } : {}) });
    });
  });
  return { server, appToken, dir, formatCents };
}
