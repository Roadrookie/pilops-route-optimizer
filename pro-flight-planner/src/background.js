// PRO Flight Planner - background service worker.
// 1) Performs the few cross-origin GETs the tool needs (only hosts in ALLOWED, read-only).
// 2) Keeps the latest sign-in token in session storage (memory only, cleared when Chrome closes,
//    not readable by web pages) so the side panel can call the Pilops API.
// 3) Remembers whether you want the floating panel or the side panel, and wires the toolbar icon to match.
const ALLOWED = ['raw.githubusercontent.com'];

// The full airport file is ~9 MB; the tool needs 4 fields per airport. Slim it here so far less data is passed around.
const AIRPORTS_PATH = '/mwgg/Airports/master/airports.json';
const AIRPORT_CACHE_KEY = 'airportDbV3', AIRPORT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
async function cachedAirports() {
  try {
    const r = (await chrome.storage.local.get(AIRPORT_CACHE_KEY))[AIRPORT_CACHE_KEY];
    if (r && typeof r.text === 'string' && Date.now() - r.at < AIRPORT_TTL_MS) return r.text;
  } catch (e) { /* no cache */ }
  return null;
}
function slimAirports(text) {
  try {
    const db = JSON.parse(text), out = {};
    for (const k in db) {
      const a = db[k];
      if (!a || typeof a.lat !== 'number' || typeof a.lon !== 'number') continue;
      out[k] = { city: a.city || '', state: a.state || '', lat: Math.round(a.lat * 1e4) / 1e4, lon: Math.round(a.lon * 1e4) / 1e4 };
    }
    return JSON.stringify(out);
  } catch (e) { return text; }
}

async function applyMode() {
  try {
    const { proMode } = await chrome.storage.local.get('proMode');
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: proMode === 'sidepanel' });
  } catch (e) { /* older Chrome without sidePanel - ignore */ }
}
chrome.runtime.onInstalled.addListener(applyMode);
chrome.runtime.onStartup.addListener(applyMode);
applyMode();


// ---- beta 0.1.0: local storage for rules/reports and calls to the airline server ----------------------------------
const KV_KEYS = ['proRulesLocal', 'proSessions', 'proToolFlights', 'proReportedOutside', 'proReportsLocal', 'proRulesCache', 'proSettings', 'proLog', 'proConsent'];
// The airline server is fixed (run only by the extension's owner). No user setting.
const SERVER_ORIGIN = 'https://profp.roadrookie.com';
async function serverBase() { return SERVER_ORIGIN; }
async function betaOp(op, p) {
  p = p || {};
  if (op === 'kvGet') {
    if (KV_KEYS.indexOf(p.key) < 0) return { error: 'bad key' };
    const r = await chrome.storage.local.get(p.key); return { value: r[p.key] == null ? null : r[p.key] };
  }
  if (op === 'kvSet') {
    if (KV_KEYS.indexOf(p.key) < 0) return { error: 'bad key' };
    if (JSON.stringify(p.value == null ? null : p.value).length > 400000) return { error: 'too big' };
    await chrome.storage.local.set({ [p.key]: p.value }); return { ok: true };
  }
  if (op === 'srv') {
    const base = await serverBase();
    if (!base) return { error: 'no server set' };
    const method = String(p.method || 'GET').toUpperCase();
    if (['GET', 'POST', 'PUT'].indexOf(method) < 0) return { error: 'bad method' };
    if (typeof p.path !== 'string' || !/^\/v1\/[A-Za-z0-9\/._?=&%-]{0,200}$/.test(p.path)) return { error: 'bad path' };
    if (p.bearer != null && !(typeof p.bearer === 'string' && p.bearer.length < 8192 && /^[^\s]+$/.test(p.bearer))) return { error: 'bad token' };
    const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 15000);
    try {
      const r = await fetch(base + p.path, { method, credentials: 'omit', signal: ctl.signal,
        headers: Object.assign({ 'Content-Type': 'application/json' }, p.bearer ? { Authorization: 'Bearer ' + p.bearer } : {}),
        body: method === 'GET' ? undefined : JSON.stringify(p.body == null ? {} : p.body) });
      const text = await r.text(); let json = null; try { json = JSON.parse(text); } catch (e) { /* not json */ }
      return { status: r.status, json };
    } catch (e) { return { error: e.name === 'AbortError' ? 'timeout' : (e.message || 'network error') }; }
    finally { clearTimeout(timer); }
  }
  return { error: 'unknown op' };
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg) return false;

  if (msg.type === 'beta') { betaOp(msg.op, msg.payload).then(sendResponse, (e) => sendResponse({ error: e.message || 'failed' })); return true; }

  if (msg.type === 'token') {
    if (typeof msg.token === 'string' && msg.token.length < 8192 && /^Bearer [^\s]+$/.test(msg.token)) chrome.storage.session.set({ proToken: msg.token, proTokenAt: Date.now() });
    return false;
  }

  if (msg.type === 'setMode') {
    if (msg.mode !== 'sidepanel' && msg.mode !== 'floating') { sendResponse({ error: 'bad mode' }); return false; }
    // Open first, while the click that asked for it still counts as a user action.
    let openP = Promise.resolve(false);
    if (msg.mode === 'sidepanel' && sender.tab && sender.tab.id != null) {
      openP = chrome.sidePanel.open({ tabId: sender.tab.id }).then(() => true, () => false);
    }
    openP.then(async (opened) => {
      await chrome.storage.local.set({ proMode: msg.mode });
      await applyMode();
      sendResponse({ opened });
    }).catch((e) => sendResponse({ error: e.message || 'failed' }));
    return true;
  }

  if (msg.type === 'fetch') {
    let u;
    try { u = new URL(msg.url); } catch (e) { sendResponse({ error: 'bad url' }); return false; }
    if (u.protocol !== 'https:' || !ALLOWED.includes(u.hostname) || (msg.method || 'GET') !== 'GET') {
      sendResponse({ error: 'blocked by PRO Flight Planner: only GET to ' + ALLOWED.join(', ') });
      return false;
    }
    const isAirports = u.pathname === AIRPORTS_PATH;
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), msg.timeout || 30000);
    (async () => {
      if (isAirports) {
        const hit = await cachedAirports();
        if (hit) { sendResponse({ status: 200, statusText: 'OK (cached)', url: u.href, responseText: hit }); return null; }
      }
      return fetch(u.href, { method: 'GET', signal: ctl.signal, credentials: 'omit' });
    })()
      .then(async (r) => {
        if (!r) return;
        const text = isAirports ? slimAirports(await r.text()) : await r.text();
        if (isAirports && r.ok) { try { await chrome.storage.local.set({ [AIRPORT_CACHE_KEY]: { at: Date.now(), text } }); } catch (e) { /* too big: just not cached */ } }
        sendResponse({ status: r.status, statusText: r.statusText, url: r.url, responseText: text });
      })
      .catch((e) => sendResponse({ error: e.name === 'AbortError' ? 'timeout' : (e.message || 'network error') }))
      .finally(() => clearTimeout(timer));
    return true; // async response
  }
  return false;
});
