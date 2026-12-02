'use strict';
// Finance Hub — runs on your own computer. No packages to install; needs Node.js 18 or newer.
//   Start:            node server.js            (or double-click start.bat on Windows)
//   Reset password:   node server.js reset-password
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const readline = require('readline');

const FH = require('./public/fh.js');

const PORT = Number(process.env.PORT) || 5173;
const HOST = '127.0.0.1'; // only this computer can reach the app
const ROOT = __dirname;
const PUB = path.join(ROOT, 'public');
const DATA = path.join(ROOT, 'data');
const BAK = path.join(DATA, 'backups');
fs.mkdirSync(BAK, { recursive: true });

const FILES = { users: path.join(DATA, 'users.json'), sessions: path.join(DATA, 'sessions.json') };
const SESSION_DAYS = 14;
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const ALLOWED_ORIGINS = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`]);

// ---------- small file helpers ----------
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const writeJSON = (f, v) => { const t = f + '.tmp'; fs.writeFileSync(t, JSON.stringify(v)); fs.renameSync(t, f); };
const dataFile = (uid) => path.join(DATA, `${uid}.json`);
const EMPTY = () => ({ accounts: [], history: [], tx: {}, rules: {} });

let users = readJSON(FILES.users, { users: [] }).users;
let sessions = readJSON(FILES.sessions, {}); // sha256(token) -> { uid, exp }
const saveUsers = () => writeJSON(FILES.users, { users });
const saveSessions = () => writeJSON(FILES.sessions, sessions);

// ---------- passwords ----------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const scrypt = (pw, salt) => new Promise((ok, no) =>
  crypto.scrypt(pw, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => (e ? no(e) : ok(k))));
async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString('hex'), hash: (await scrypt(pw, salt)).toString('hex') };
}
const DUMMY = { salt: '00'.repeat(16), hash: '00'.repeat(64) };
async function checkPassword(u, pw) {
  const k = await scrypt(pw, Buffer.from(u.salt, 'hex'));
  const h = Buffer.from(u.hash, 'hex');
  return h.length === k.length && crypto.timingSafeEqual(h, k);
}
const validUsername = (s) => typeof s === 'string' && /^[A-Za-z0-9._-]{3,32}$/.test(s);
const validPassword = (s) => typeof s === 'string' && s.length >= 10 && s.length <= 200;

// ---------- sessions ----------
function setCookie(res, value, maxAge) {
  res.setHeader('Set-Cookie', `fh_session=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAge}`);
}
function startSession(res, uid) {
  const token = crypto.randomBytes(32).toString('hex');
  const now = Date.now();
  for (const [k, s] of Object.entries(sessions)) if (s.exp < now) delete sessions[k];
  sessions[sha(token)] = { uid, exp: now + SESSION_DAYS * 864e5 };
  saveSessions();
  setCookie(res, token, SESSION_DAYS * 86400);
}
function sessionKey(req) {
  const m = /(?:^|;\s*)fh_session=([a-f0-9]{64})/.exec(req.headers.cookie || '');
  return m ? sha(m[1]) : null;
}
function currentUser(req) {
  const k = sessionKey(req);
  const s = k && sessions[k];
  if (!s || s.exp < Date.now()) return null;
  return users.find((u) => u.id === s.uid) || null;
}

// ---------- sign-in throttling ----------
let failures = 0, lockedUntil = 0;
function noteFailure() {
  failures++;
  if (failures >= 5) lockedUntil = Date.now() + Math.min(15 * 60e3, 30e3 * 2 ** (failures - 5));
}

// ---------- responses ----------
const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline' https://cdn.plaid.com",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    'font-src https://fonts.gstatic.com',
    "img-src 'self' data: https://cdn.plaid.com",
    'frame-src https://cdn.plaid.com',
    "connect-src 'self' https://production.plaid.com https://sandbox.plaid.com",
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; '),
};
function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function redirect(res, to) { res.writeHead(302, { ...SECURITY_HEADERS, Location: to, 'Cache-Control': 'no-store' }); res.end(); }
const page = (res, file) => send(res, 200, fs.readFileSync(path.join(PUB, file)), 'text/html; charset=utf-8');
const fail = (code, message) => Object.assign(new Error(message), { status: code });

function readBody(req, limit = 8e6) {
  return new Promise((ok, no) => {
    let size = 0; const chunks = [];
    req.on('data', (d) => { size += d.length; if (size > limit) { no(fail(413, 'That’s too much data to save at once.')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { try { ok(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch { no(fail(400, 'Bad request')); } });
    req.on('error', no);
  });
}

function backupOncePerDay(uid) {
  const src = dataFile(uid);
  if (!fs.existsSync(src)) return;
  const day = new Date().toISOString().slice(0, 10);
  const dest = path.join(BAK, `${uid}-${day}.json`);
  if (!fs.existsSync(dest)) fs.copyFileSync(src, dest);
  const mine = fs.readdirSync(BAK).filter((f) => f.startsWith(uid + '-')).sort();
  for (const old of mine.slice(0, Math.max(0, mine.length - 30))) fs.unlinkSync(path.join(BAK, old));
}

// ---------- Plaid (linked bank, card and investment accounts) ----------
const PLAID_FILE = path.join(DATA, 'plaid.json');
const PLAID_BASE = { sandbox: 'https://sandbox.plaid.com', production: 'https://production.plaid.com' };
if (process.env.FH_PLAID_MOCK) PLAID_BASE.sandbox = PLAID_BASE.production = process.env.FH_PLAID_MOCK; // for testing only
const plaidConfig = () => readJSON(PLAID_FILE, null);
const linksFile = (uid) => path.join(DATA, `${uid}-links.json`);
const readLinks = (uid) => readJSON(linksFile(uid), { items: [] }).items;
const writeLinks = (uid, items) => writeJSON(linksFile(uid), { items });
const localDate = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in this computer's time zone
const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

async function plaid(endpoint, body, cfg = plaidConfig()) {
  if (!cfg) throw fail(400, 'Add your Plaid keys first.');
  let r;
  try {
    r = await fetch(PLAID_BASE[cfg.env] + endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: cfg.client_id, secret: cfg.secret, ...body }),
      signal: AbortSignal.timeout(45000),
    });
  } catch { throw fail(502, 'Couldn’t reach Plaid. Check your internet connection.'); }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = fail(400, j.display_message || j.error_message || 'Plaid returned an error.');
    e.plaidCode = j.error_code || '';
    throw e;
  }
  return j;
}

function mapType(a) {
  const t = a.type, s = String(a.subtype || '').toLowerCase();
  if (t === 'credit') return 'credit';
  if (t === 'loan') return 'loan';
  if (t === 'investment' || t === 'brokerage') {
    if (/crypto/.test(s)) return 'crypto';
    if (/401|403|457|ira|roth|retirement|pension|sep|simple|tsp|keogh|profit sharing|thrift/.test(s)) return 'retirement';
    return 'brokerage';
  }
  if (t === 'depository') return /savings|money market|cd/.test(s) ? 'savings' : 'checking';
  return 'other';
}

const PFC_PRIMARY = {
  FOOD_AND_DRINK: 'Dining & coffee', TRANSPORTATION: 'Transport', TRAVEL: 'Travel', GENERAL_MERCHANDISE: 'Shopping',
  HOME_IMPROVEMENT: 'Shopping', ENTERTAINMENT: 'Entertainment', MEDICAL: 'Health & fitness', PERSONAL_CARE: 'Health & fitness',
  BANK_FEES: 'Fees & interest', LOAN_PAYMENTS: 'Transfers & payments', TRANSFER_IN: 'Transfers & payments',
  TRANSFER_OUT: 'Transfers & payments', INCOME: 'Income', GOVERNMENT_AND_NON_PROFIT: 'Gifts & donations',
  RENT_AND_UTILITIES: 'Utilities & phone', GENERAL_SERVICES: 'Other',
};
const PFC_DETAILED = {
  FOOD_AND_DRINK_GROCERIES: 'Groceries', RENT_AND_UTILITIES_RENT: 'Housing', LOAN_PAYMENTS_MORTGAGE_PAYMENT: 'Housing',
  GENERAL_SERVICES_INSURANCE: 'Housing', BANK_FEES_INTEREST_CHARGE: 'Fees & interest',
};
function categorizeLinked(t, desc, rules) {
  const k = FH.key(desc);
  if (rules && rules[k] && FH.CATS.includes(rules[k])) return rules[k];       // your own choices first
  const kw = FH.categorize(desc);
  if (kw === 'Subscriptions' || kw === 'Housing') return kw;                  // Plaid has no "subscriptions"
  const pfc = t.personal_finance_category || {};
  return PFC_DETAILED[pfc.detailed] || PFC_PRIMARY[pfc.primary] || kw;
}

function addHistoryPoint(data) {
  const sum = (...types) => data.accounts.filter((a) => types.includes(a.type)).reduce((s, a) => s + (Number(a.bal) || 0), 0);
  const sav = sum('savings'), inv = sum('brokerage', 'retirement', 'crypto'), chk = sum('checking', 'other'), debt = sum('credit', 'loan');
  const d = localDate();
  data.history = (data.history || []).filter((p) => p.d !== d);
  data.history.push({ d, nw: round2(sav + inv + chk - debt), assets: round2(sav + inv + chk), debt: round2(debt), sav: round2(sav), inv: round2(inv) });
  data.history.sort((a, b) => (a.d < b.d ? -1 : 1));
  if (data.history.length > 500) data.history = data.history.slice(-500);
}

// Pull balances and new transactions for every linked connection, then save
async function syncUser(user) {
  const items = readLinks(user.id);
  const data = readJSON(dataFile(user.id), EMPTY());
  data.accounts = data.accounts || []; data.tx = data.tx || {}; data.rules = data.rules || {};
  const byId = new Map(data.accounts.map((a) => [a.id, a]));
  const today = localDate();
  let problems = 0, added = 0;

  // where each transaction lives, so updates and removals can find it
  const where = new Map();
  for (const [m, list] of Object.entries(data.tx)) for (const t of list) where.set(t.id, m);
  const take = (id) => {
    const m = where.get(id); if (!m) return null;
    const i = data.tx[m].findIndex((x) => x.id === id); if (i < 0) return null;
    const [old] = data.tx[m].splice(i, 1); where.delete(id); return old;
  };

  for (const it of items) {
    try {
      const ar = await plaid('/accounts/get', { access_token: it.access_token });
      const names = {};
      it.accounts = ar.accounts.length;
      for (const a of ar.accounts) {
        const id = 'p_' + a.account_id, b = a.balances || {};
        let x = byId.get(id);
        if (!x) {
          x = { id, kind: 'account', name: String(a.name || a.official_name || 'Account').slice(0, 60), inst: String(it.institution || '').slice(0, 40), type: mapType(a) };
          data.accounts.push(x); byId.set(id, x);
        }
        x.bal = round2(b.current ?? b.available ?? 0);
        x.updated = today; x.linked = 1; x.item = it.item_id;
        if (a.mask) x.mask = String(a.mask).slice(-4);
        if (x.type === 'credit' && b.limit) x.limit = round2(b.limit);
        names[a.account_id] = x.name;
      }

      if (it.kind !== 'investments') {
        const start = it.cursor || '';
        let cursor = start, more = true, tries = 0, add = [], mod = [], rem = [];
        while (more) {
          try {
            const r = await plaid('/transactions/sync', { access_token: it.access_token, ...(cursor ? { cursor } : {}), count: 500 });
            add.push(...r.added); mod.push(...r.modified); rem.push(...r.removed);
            cursor = r.next_cursor; more = r.has_more;
          } catch (e) {
            if (e.plaidCode === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION' && tries++ < 3) { cursor = start; add = []; mod = []; rem = []; more = true; continue; }
            throw e;
          }
        }
        for (const r of rem) take('p_' + r.transaction_id);
        for (const t of [...add, ...mod]) {
          const id = 'p_' + t.transaction_id;
          let prev = take(id);
          if (t.pending) continue; // wait until it posts
          const desc = String(t.merchant_name || t.name || 'Transaction').replace(/\s+/g, ' ').slice(0, 80);
          const amt = round2(t.amount); // Plaid: positive = money out
          const m = String(t.date).slice(0, 7);
          if (!prev && data.tx[m]) { // same charge already imported from a CSV statement? replace it
            const dup = data.tx[m].find((x) => x.src !== 'plaid' && x.d === t.date && Math.abs(x.amt - amt) < 0.005);
            if (dup) prev = take(dup.id);
          }
          const keep = prev && prev.man;
          const rec = { id, d: t.date, desc, amt, cat: keep ? prev.cat : categorizeLinked(t, desc, data.rules), acct: names[t.account_id] || '', src: 'plaid' };
          if (keep) rec.man = 1;
          (data.tx[m] = data.tx[m] || []).push(rec); where.set(id, m);
          if (!prev) added++;
        }
        it.cursor = cursor;
      }
      it.error = null;
      it.last_sync = new Date().toISOString();
    } catch (e) {
      if (!e.status) throw e;
      problems++;
      it.error = { code: e.plaidCode || '', message: e.message };
    }
  }
  for (const m of Object.keys(data.tx)) if (!data.tx[m].length) delete data.tx[m];
  if (items.length) addHistoryPoint(data);
  backupOncePerDay(user.id);
  writeJSON(dataFile(user.id), data);
  writeLinks(user.id, items);
  return { ok: true, problems, added };
}

function plaidStatus(user) {
  const cfg = plaidConfig();
  return {
    configured: !!cfg,
    env: cfg ? cfg.env : null,
    items: readLinks(user.id).map((it) => ({
      item_id: it.item_id, institution: it.institution || 'Bank', kind: it.kind || 'banking',
      accounts: it.accounts || 0, last_sync: it.last_sync || null, error: it.error || null,
    })),
  };
}

// ---------- routes ----------
async function handle(req, res) {
  const host = req.headers.host || '';
  if (!ALLOWED_HOSTS.has(host)) return send(res, 421, { error: 'Open the app at http://localhost:' + PORT });
  const url = new URL(req.url, 'http://' + host);
  const p = url.pathname, method = req.method;
  const user = currentUser(req);
  const hasAccount = users.length > 0;

  // Changes must come from the app's own pages
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = req.headers.origin;
    if (req.headers['x-fh'] !== '1' || (origin && !ALLOWED_ORIGINS.has(origin))) return send(res, 403, { error: 'Blocked' });
  }

  if (method === 'GET') {
    if (p === '/') return !hasAccount ? redirect(res, '/setup') : !user ? redirect(res, '/login') : page(res, 'app.html');
    if (p === '/setup') return hasAccount ? redirect(res, user ? '/' : '/login') : page(res, 'auth.html');
    if (p === '/login') return !hasAccount ? redirect(res, '/setup') : user ? redirect(res, '/') : page(res, 'auth.html');
    if (p === '/api/data') {
      if (!user) return send(res, 401, { error: 'Signed out' });
      return send(res, 200, { user: { username: user.username }, data: readJSON(dataFile(user.id), EMPTY()) });
    }
    if (p === '/api/plaid/status') {
      if (!user) return send(res, 401, { error: 'Signed out' });
      return send(res, 200, plaidStatus(user));
    }
    if (p === '/fh.js') return send(res, 200, fs.readFileSync(path.join(PUB, 'fh.js')), 'text/javascript; charset=utf-8');
    if (p === '/favicon.ico') return send(res, 204, '');
    return send(res, 404, { error: 'Not found' });
  }

  if (method === 'POST' && p === '/api/setup') {
    if (hasAccount) return send(res, 403, { error: 'An account already exists. Sign in instead.' });
    const { username, password } = await readBody(req, 1e4);
    if (!validUsername(username)) return send(res, 400, { error: 'Usernames are 3–32 letters, numbers, dots, dashes or underscores.' });
    if (!validPassword(password)) return send(res, 400, { error: 'Use a password of at least 10 characters.' });
    const u = { id: 'u' + crypto.randomBytes(6).toString('hex'), username, ...(await hashPassword(password)), created: new Date().toISOString() };
    users.push(u); saveUsers();
    if (!fs.existsSync(dataFile(u.id))) writeJSON(dataFile(u.id), EMPTY());
    startSession(res, u.id);
    console.log(`Account created for ${username}.`);
    return send(res, 200, { ok: true });
  }

  if (method === 'POST' && p === '/api/login') {
    const wait = lockedUntil - Date.now();
    if (wait > 0) return send(res, 429, { error: `Too many wrong tries. Try again in ${Math.ceil(wait / 1000)} seconds.` });
    const { username, password } = await readBody(req, 1e4);
    const u = typeof username === 'string' ? users.find((x) => x.username.toLowerCase() === username.trim().toLowerCase()) : null;
    const ok = (await checkPassword(u || DUMMY, typeof password === 'string' ? password : '')) && !!u;
    if (!ok) { noteFailure(); return send(res, 401, { error: 'Wrong username or password.' }); }
    failures = 0; lockedUntil = 0;
    startSession(res, u.id);
    return send(res, 200, { ok: true });
  }

  if (method === 'POST' && p === '/api/logout') {
    const k = sessionKey(req);
    if (k && sessions[k]) { delete sessions[k]; saveSessions(); }
    setCookie(res, '', 0);
    return send(res, 200, { ok: true });
  }

  if (!user) return send(res, 401, { error: 'Signed out' });

  if (method === 'PUT' && p === '/api/data') {
    const d = await readBody(req);
    if (!d || !Array.isArray(d.accounts) || !Array.isArray(d.history) || typeof d.tx !== 'object' || typeof d.rules !== 'object')
      return send(res, 400, { error: 'That doesn’t look like Finance Hub data.' });
    backupOncePerDay(user.id);
    writeJSON(dataFile(user.id), { accounts: d.accounts, history: d.history, tx: d.tx || {}, rules: d.rules || {} });
    return send(res, 200, { ok: true });
  }

  if (method === 'POST' && p === '/api/password') {
    const { current, next } = await readBody(req, 1e4);
    if (!(await checkPassword(user, typeof current === 'string' ? current : ''))) return send(res, 401, { error: 'Your current password isn’t right.' });
    if (!validPassword(next)) return send(res, 400, { error: 'Use a new password of at least 10 characters.' });
    Object.assign(user, await hashPassword(next)); saveUsers();
    for (const [k, s] of Object.entries(sessions)) if (s.uid === user.id) delete sessions[k];
    startSession(res, user.id); // keeps you signed in here, signs out everywhere else
    return send(res, 200, { ok: true });
  }

  if (method === 'POST' && p === '/api/plaid/config') {
    const { client_id, secret, env } = await readBody(req, 1e4);
    if (typeof client_id !== 'string' || !/^[A-Za-z0-9]{10,64}$/.test(client_id.trim())) return send(res, 400, { error: 'That client ID doesn’t look right. Copy it from Developers → Keys in Plaid.' });
    if (typeof secret !== 'string' || !/^[A-Za-z0-9]{10,64}$/.test(secret.trim())) return send(res, 400, { error: 'That secret doesn’t look right. Copy it from Developers → Keys in Plaid.' });
    if (!PLAID_BASE[env]) return send(res, 400, { error: 'Pick Production or Sandbox.' });
    const old = plaidConfig();
    if (old && old.env !== env && readLinks(user.id).length) return send(res, 400, { error: 'Remove your linked connections before switching between Production and Sandbox.' });
    const cfg = { client_id: client_id.trim(), secret: secret.trim(), env };
    // check the keys work by asking Plaid for a link token
    try {
      await plaid('/link/token/create', { client_name: 'Finance Hub', user: { client_user_id: user.id }, products: ['transactions'], country_codes: ['US'], language: 'en' }, cfg);
    } catch (e) {
      if (!e.status) throw e;
      return send(res, 400, { error: e.plaidCode === 'INVALID_API_KEYS' ? `Plaid didn’t accept those keys. Make sure you copied the ${env === 'production' ? 'Production' : 'Sandbox'} secret.` : e.message });
    }
    writeJSON(PLAID_FILE, cfg);
    return send(res, 200, { ok: true });
  }

  if (method === 'POST' && p === '/api/plaid/link-token') {
    const { kind, item_id } = await readBody(req, 1e4);
    const body = { client_name: 'Finance Hub', user: { client_user_id: user.id }, country_codes: ['US'], language: 'en' };
    if (item_id) { // reconnect an existing connection
      const it = readLinks(user.id).find((x) => x.item_id === item_id);
      if (!it) return send(res, 404, { error: 'That connection no longer exists.' });
      body.access_token = it.access_token;
    } else if (kind === 'investments') {
      body.products = ['investments'];
    } else {
      body.products = ['transactions'];
      body.transactions = { days_requested: 730 };
    }
    const r = await plaid('/link/token/create', body);
    return send(res, 200, { link_token: r.link_token });
  }

  if (method === 'POST' && p === '/api/plaid/exchange') {
    const { public_token, institution, kind } = await readBody(req, 1e4);
    if (typeof public_token !== 'string' || !public_token) return send(res, 400, { error: 'Missing token from Plaid.' });
    const r = await plaid('/item/public_token/exchange', { public_token });
    const items = readLinks(user.id).filter((x) => x.item_id !== r.item_id);
    items.push({
      item_id: r.item_id, access_token: r.access_token,
      institution: institution && typeof institution.name === 'string' ? institution.name.slice(0, 60) : 'Bank',
      kind: kind === 'investments' ? 'investments' : 'banking', added: new Date().toISOString(),
    });
    writeLinks(user.id, items);
    return send(res, 200, await syncUser(user));
  }

  if (method === 'POST' && p === '/api/plaid/sync') return send(res, 200, await syncUser(user));

  if (method === 'POST' && p === '/api/plaid/remove') {
    const { item_id } = await readBody(req, 1e4);
    const items = readLinks(user.id), it = items.find((x) => x.item_id === item_id);
    if (!it) return send(res, 404, { error: 'That connection no longer exists.' });
    try { await plaid('/item/remove', { access_token: it.access_token }); } catch (e) { if (!e.status) throw e; }
    writeLinks(user.id, items.filter((x) => x !== it));
    const data = readJSON(dataFile(user.id), EMPTY());
    for (const a of data.accounts || []) if (a.item === item_id) { delete a.linked; delete a.item; } // keep them as manual accounts
    writeJSON(dataFile(user.id), data);
    return send(res, 200, { ok: true });
  }

  return send(res, 404, { error: 'Not found' });
}

// ---------- reset password from the command line ----------
if (process.argv[2] === 'reset-password') {
  if (!users.length) { console.log('No account yet. Start the app to create one.'); process.exit(0); }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const u = users[0];
  rl.question(`New password for ${u.username} (at least 10 characters): `, async (pw) => {
    rl.close();
    if (!validPassword(pw)) { console.log('Too short. Nothing changed.'); process.exit(1); }
    Object.assign(u, await hashPassword(pw)); saveUsers();
    sessions = {}; saveSessions();
    console.log('Password changed. Start the app and sign in with it. (Tip: clear this window afterwards so the password isn’t left on screen.)');
    process.exit(0);
  });
} else {
  http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      if (e.status) return send(res, e.status, { error: e.message });
      console.error(e); send(res, 500, { error: 'Something went wrong on the server.' });
    });
  }).listen(PORT, HOST, () => {
    const url = `http://localhost:${PORT}`;
    console.log(`\nFinance Hub is running at ${url}\nKeep this window open while you use it. Close it to stop the app.\n`);
    if (process.argv.includes('--open')) {
      const cmd = process.platform === 'win32' ? `start "" "${url}"` : process.platform === 'darwin' ? `open "${url}"` : `xdg-open "${url}"`;
      require('child_process').exec(cmd);
    }
  }).on('error', (e) => {
    if (e.code === 'EADDRINUSE') console.log(`Port ${PORT} is busy — Finance Hub may already be running. Open http://localhost:${PORT}`);
    else console.error(e);
    process.exitCode = 1;
  });
}
