// PRO Flight Planner side panel - runs first, before planner.js.
// Marks the page as "panel mode" and stands in for GM_xmlhttpRequest (extension pages are not bound by pilops.com's CSP).
window.__PILOPS_PRO_MODE = 'panel';

// The full airport file is ~9 MB; the tool needs 4 fields per airport. Slim it here so far less data is passed around.
const AIRPORTS_PATH = '/mwgg/Airports/master/airports.json';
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
const AIRPORT_CACHE_KEY = 'airportDbV3', AIRPORT_TTL_MS = 30 * 24 * 60 * 60 * 1000;
window.GM_xmlhttpRequest = function (opts) {
  const ALLOWED = ['raw.githubusercontent.com'];
  let u;
  try { u = new URL(opts.url); } catch (e) { setTimeout(() => opts.onerror && opts.onerror({ error: 'bad url' }), 0); return { abort() {} }; }
  if (u.protocol !== 'https:' || !ALLOWED.includes(u.hostname) || (opts.method || 'GET') !== 'GET') {
    setTimeout(() => opts.onerror && opts.onerror({ error: 'blocked by PRO Flight Planner' }), 0);
    return { abort() {} };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => { ctl.abort(); opts.ontimeout && opts.ontimeout({}); }, opts.timeout || 30000);
  const isAirports = u.pathname === AIRPORTS_PATH;
  const cached = isAirports
    ? chrome.storage.local.get(AIRPORT_CACHE_KEY).then((o) => { const r = o[AIRPORT_CACHE_KEY]; return r && typeof r.text === 'string' && Date.now() - r.at < AIRPORT_TTL_MS ? r.text : null; }, () => null)
    : Promise.resolve(null);
  cached.then((hit) => hit ? { hit } : fetch(u.href, { signal: ctl.signal, credentials: 'omit' }))
    .then(async (r) => {
      clearTimeout(timer);
      if (r.hit) { opts.onload && opts.onload({ status: 200, responseText: r.hit, finalUrl: u.href }); return; }
      const t0 = await r.text(); const t = isAirports ? slimAirports(t0) : t0;
      if (isAirports && r.ok) { try { await chrome.storage.local.set({ [AIRPORT_CACHE_KEY]: { at: Date.now(), text: t } }); } catch (e) { /* not cached */ } }
      opts.onload && opts.onload({ status: r.status, responseText: t, finalUrl: r.url });
    })
    .catch((e) => { clearTimeout(timer); if (e.name !== 'AbortError') opts.onerror && opts.onerror({ error: e.message || 'network error' }); });
  return { abort() { clearTimeout(timer); ctl.abort(); } };
};
