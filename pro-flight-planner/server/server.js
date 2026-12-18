'use strict';
// PRO Flight Planner airline server (beta). Zero dependencies. Node 22+ (node:sqlite).
// Env: PORT (8080), DATA_DIR (./data), JWT_SECRET (auto-made and kept in DATA_DIR), PILOPS_API_BASE, RETENTION_DAYS (30)
const http = require('node:http');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const R = require(fs.existsSync(path.join(__dirname, 'rules.js')) ? './rules.js' : '../src/rules.js');

function createServer(opts = {}) {
  const PORT = opts.port != null ? opts.port : Number(process.env.PORT || 8080);
  const DATA = opts.dataDir || process.env.DATA_DIR || path.join(__dirname, 'data');
  const API = (opts.pilopsApi || process.env.PILOPS_API_BASE || 'https://apiv2.pilops.com').replace(/\/$/, '');
  const KEEP_DAYS = Number(opts.retentionDays || process.env.RETENTION_DAYS || 30);
  const TTL = 3600;
  fs.mkdirSync(DATA, { recursive: true });
  let secret = opts.secret || process.env.JWT_SECRET;
  if (!secret) {
    const f = path.join(DATA, 'jwt.secret');
    if (!fs.existsSync(f)) fs.writeFileSync(f, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
    secret = fs.readFileSync(f, 'utf8').trim();
  }
  const db = new DatabaseSync(opts.dbFile || path.join(DATA, 'airline.db'));
  db.exec(`CREATE TABLE IF NOT EXISTS rules(company TEXT PRIMARY KEY, json TEXT NOT NULL, updated TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS managers(company TEXT, user TEXT, name TEXT, PRIMARY KEY(company,user));
    CREATE TABLE IF NOT EXISTS reports(id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT, at TEXT, pilot TEXT, user TEXT, level TEXT, plane TEXT, class TEXT, route TEXT, routeId TEXT, text TEXT, flight TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS rep_flight ON reports(company, flight) WHERE flight IS NOT NULL AND flight != '' ;
    CREATE INDEX IF NOT EXISTS rep_co ON reports(company, id);`);

  // ---- JWT (HS256)
  const b64 = (b) => Buffer.from(b).toString('base64url');
  const sign = (obj) => { const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' })), p = b64(JSON.stringify(obj)); return h + '.' + p + '.' + crypto.createHmac('sha256', secret).update(h + '.' + p).digest('base64url'); };
  function verify(tok) {
    const parts = String(tok || '').split('.'); if (parts.length !== 3) return null;
    const good = crypto.createHmac('sha256', secret).update(parts[0] + '.' + parts[1]).digest('base64url');
    const a = Buffer.from(good), b = Buffer.from(parts[2]); if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    try { const p = JSON.parse(Buffer.from(parts[1], 'base64url').toString()); return p.exp > Date.now() / 1000 ? p : null; } catch (e) { return null; }
  }

  async function pilops(p, token) {
    const r = await fetch(API + p, { headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' }, signal: AbortSignal.timeout(10000) });
    if (!r.ok) { const e = new Error('Pilops answered ' + r.status); e.status = r.status; throw e; }
    return r.json();
  }
  const pick = (o, ...ks) => { for (const k of ks) { const v = k.split('.').reduce((a, x) => (a == null ? a : a[x]), o); if (v != null && v !== '') return v; } return ''; };

  const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Allow-Methods': 'GET,POST,PUT,OPTIONS', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(obj)); };
  const readBody = (req) => new Promise((ok, no) => { let n = 0; const c = []; req.on('data', (d) => { n += d.length; if (n > 512 * 1024) { no(Object.assign(new Error('Body too large'), { status: 413 })); req.destroy(); } else c.push(d); }); req.on('end', () => { try { ok(c.length ? JSON.parse(Buffer.concat(c).toString()) : {}); } catch (e) { no(Object.assign(new Error('Bad JSON'), { status: 400 })); } }); });
  const bearer = (req) => { const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || ''); return m ? m[1] : ''; };
  const isStaff = (s) => s.role === 'admin' || s.role === 'manager';
  const purge = () => db.prepare('DELETE FROM reports WHERE at < ?').run(new Date(Date.now() - KEEP_DAYS * 864e5).toISOString());

  // ---- rate limit: fixed 1-minute window per client IP (Pangolin sets X-Forwarded-For). In memory.
  const LIM = Object.assign({ login: 20, write: 60, other: 300 }, opts.limits || {});
  const hits = new Map();
  function limited(req, kind) {
    const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
    const key = kind + '|' + ip, now = Date.now(); let h = hits.get(key);
    if (!h || now - h.t > 60000) { h = { t: now, n: 0 }; hits.set(key, h); }
    if (hits.size > 5000) for (const [k, v] of hits) if (now - v.t > 60000) hits.delete(k);
    return ++h.n > LIM[kind];
  }
  async function handle(req, res) {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const u = new URL(req.url, 'http://x'); const p = u.pathname;
    if (p !== '/v1/health' && limited(req, p === '/v1/login' ? 'login' : req.method === 'GET' ? 'other' : 'write')) { res.setHeader('Retry-After', '60'); return send(res, 429, { error: 'Too many requests. Wait a minute.' }); }
    if (process.env.LOG_IP === '1') console.log(`[ip] ${req.method} ${p} client=${String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || '(no X-Forwarded-For)'} socket=${req.socket.remoteAddress}`); // never logs tokens or bodies
    if (p === '/v1/health') { try { db.prepare('SELECT 1').get(); return send(res, 200, { ok: true, legs: typeof R.allowedNext === 'function' }); } catch (e) { return send(res, 503, { ok: false }); } }
    if (p === '/v1/login' && req.method === 'POST') {
      const body = await readBody(req); const cid = String(body.companyId || '');
      if (!/^[A-Za-z0-9_-]{5,64}$/.test(cid)) return send(res, 400, { error: 'Bad company id' });
      const tok = bearer(req); if (!tok) return send(res, 401, { error: 'Missing Pilops token' });
      let co, me;
      try { [co, me] = await Promise.all([pilops('/company/' + cid, tok), pilops('/user', tok).catch(() => ({}))]); }
      catch (e) { return send(res, e.status === 401 || e.status === 403 ? 401 : 502, { error: e.status === 401 || e.status === 403 ? 'Pilops rejected your sign-in' : 'Cannot reach Pilops' }); }
      const pr = String(pick(co, 'userRole', 'company.userRole')).toUpperCase();
      if (!pr) return send(res, 403, { error: 'You are not a member of this company' });
      const userId = String(pick(me, 'id', 'user.id', 'userId') || pick(co, 'userId'));
      if (!userId) return send(res, 502, { error: 'Pilops did not say who you are' });
      const name = String(pick(me, 'nickname', 'name', 'user.nickname', 'username') || userId);
      // Pilops has two kinds of user id: /user gives one, the airline pilot list gives another (auth0|...). The Team screen saves the
      // pilot-list id, so find that one too (by nickname) and accept a manager entry under either.
      const ids = new Set([userId]);
      (function scan(o, d) { if (!o || typeof o !== 'object' || d > 3) return; for (const v of Object.values(o)) { if (typeof v === 'string' && /^auth0\|/.test(v)) ids.add(v); else scan(v, d + 1); } })(me, 0);
      try {
        const arr = (o, d) => { if (Array.isArray(o)) return o; if (!o || typeof o !== 'object' || d > 2) return null; for (const v of Object.values(o)) { const r = arr(v, d + 1); if (r && r.length) return r; } return null; };
        for (let pg = 1; pg <= 20; pg++) {
          const list = arr(await pilops('/company/pilots/' + cid + '?page=' + pg + '&pageSize=100', tok), 0) || [];
          const me2 = list.find((x) => x && String(x.nickname || '').toLowerCase() === name.toLowerCase());
          if (me2) { const pid = typeof me2.user === 'string' ? me2.user : String(me2.userId || (me2.user && me2.user.id) || ''); if (pid) ids.add(pid); break; }
          if (list.length < 100) break;
        }
      } catch (e) { /* the pilot list is optional help only */ }
      const uids = [...ids].slice(0, 4);
      const isMgr = (list) => list.some((u) => db.prepare('SELECT 1 FROM managers WHERE company=? AND user=?').get(cid, u));
      let role = pr === 'ADMIN' ? 'admin' : 'member';
      if (role === 'member' && isMgr(uids)) role = 'manager';
      const session = sign({ cid, uid: userId, uids, role, name, exp: Math.floor(Date.now() / 1000) + TTL });
      return send(res, 200, { session, role, name, userId, companyName: String(pick(co, 'name', 'company.name')), expiresIn: TTL });
    }
    const s = verify(bearer(req)); if (!s) return send(res, 401, { error: 'Session expired' });
    const cid = s.cid;
    // role can change (manager added/removed): re-read it
    if (s.role !== 'admin') s.role = (s.uids || [s.uid]).some((u) => db.prepare('SELECT 1 FROM managers WHERE company=? AND user=?').get(cid, u)) ? 'manager' : 'member';
    if (p === '/v1/rules' && req.method === 'GET') {
      const row = db.prepare('SELECT json FROM rules WHERE company=?').get(cid);
      return send(res, 200, row ? JSON.parse(row.json) : R.emptyRules(cid));
    }
    if (p === '/v1/rules' && req.method === 'PUT') {
      if (!isStaff(s)) return send(res, 403, { error: 'Only admins and managers can change rules' });
      const clean = R.normalizeRules(await readBody(req)); clean.companyId = cid; clean.updatedAt = new Date().toISOString();
      db.prepare('INSERT INTO rules(company,json,updated) VALUES(?,?,?) ON CONFLICT(company) DO UPDATE SET json=excluded.json, updated=excluded.updated').run(cid, JSON.stringify(clean), clean.updatedAt);
      return send(res, 200, clean);
    }
    if (p === '/v1/team' && req.method === 'GET') {
      if (!isStaff(s)) return send(res, 403, { error: 'Only admins and managers can see the team' });
      return send(res, 200, { managers: db.prepare('SELECT user AS userId, name FROM managers WHERE company=?').all(cid) });
    }
    if (p === '/v1/managers' && req.method === 'PUT') {
      if (s.role !== 'admin') return send(res, 403, { error: 'Only airline admins can choose managers' });
      const b = await readBody(req); const uid = String(b.userId || '').slice(0, 80); if (!uid) return send(res, 400, { error: 'userId needed' });
      if (b.manager) db.prepare('INSERT OR REPLACE INTO managers(company,user,name) VALUES(?,?,?)').run(cid, uid, String(b.name || '').slice(0, 80));
      else db.prepare('DELETE FROM managers WHERE company=? AND user=?').run(cid, uid);
      return send(res, 200, { ok: true });
    }
    if (p === '/v1/reports' && req.method === 'POST') {
      const b = await readBody(req); const level = ['None', 'Suggest', 'Warn', 'Require', 'Outside'].includes(b.level) ? b.level : null;
      if (!level) return send(res, 400, { error: 'Bad level' });
      const t = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').slice(0, n);
      const flight = t(b.flightId, 64);
      const r = db.prepare('INSERT OR IGNORE INTO reports(company,at,pilot,user,level,plane,class,route,routeId,text,flight) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(cid, new Date().toISOString(), s.name, s.uid, level, t(b.planeName, 60), /^[PTJA][01]$/.test(b.classKey || '') ? b.classKey : '', t(b.routeName, 60), t(b.routeId, 40), t(b.text, 300), flight || null);
      purge();
      return send(res, 200, { ok: true, stored: Number(r.changes) > 0 });
    }
    if (p === '/v1/reports' && req.method === 'GET') {
      if (!isStaff(s)) return send(res, 403, { error: 'Only admins and managers can read reports' });
      purge();
      const row = db.prepare('SELECT json FROM rules WHERE company=?').get(cid); const rules = row ? JSON.parse(row.json) : R.emptyRules(cid);
      const all = db.prepare('SELECT * FROM reports WHERE company=? ORDER BY id DESC LIMIT 2000').all(cid).map((x) => ({ id: x.id, at: x.at, pilot: x.pilot, level: x.level, planeName: x.plane, classKey: x.class, routeName: x.route, routeId: x.routeId, text: x.text, flightId: x.flight || '' }));
      const badge = all.filter((x) => R.countsTowardBadge(x, rules)).length;
      const limit = Math.min(Number(u.searchParams.get('limit')) || 200, 1000);
      return send(res, 200, { rows: u.searchParams.get('badge') ? [] : all.slice(0, limit), badge });
    }
    return send(res, 404, { error: 'Not found' });
  }
  const server = http.createServer((req, res) => { handle(req, res).catch((e) => send(res, e.status || 500, { error: e.status ? e.message : 'Server error' })); });
  return { server, db, listen: () => new Promise((ok) => server.listen(PORT, () => ok(server.address().port))), close: () => new Promise((ok) => { server.close(() => { db.close(); ok(); }); }) };
}
module.exports = { createServer };
if (require.main === module) createServer().listen().then((p) => console.log('PRO FP airline server on :' + p));
