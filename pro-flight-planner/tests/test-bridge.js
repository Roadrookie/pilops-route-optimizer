// PRO Flight Planner: isolated test of gm-shim.js -> bridge.js -> background.js with stubbed window/chrome/fetch.
const fs = require('fs'), path = require('path'), vm = require('vm');
const ext = path.join(__dirname, '..', 'ext', 'src');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('ok  ', m); } else { fail++; console.log('FAIL', m); } };
const listeners = [];
const win = {
  location: { origin: 'https://pilops.com' },
  addEventListener: (t, f) => { if (t === 'message') listeners.push(f); },
  postMessage: (data) => setTimeout(() => listeners.forEach((f) => f({ source: win, data })), 0),
};
let bgListener;
const fetched = [];
const chromeStub = {
  runtime: {
    onMessage: { addListener: (f) => { bgListener = f; } },
    onInstalled: { addListener: () => {} }, onStartup: { addListener: () => {} },
    sendMessage: (msg, cb) => { const r = bgListener(msg, {}, cb); if (r !== true) {/* sync */} },
    lastError: null,
  },
};
const store = {}, session = {};
chromeStub.storage = { local: { get: async (k) => (typeof k === 'string' ? (k in store ? { [k]: store[k] } : {}) : {}), set: async (o) => { Object.assign(store, o); } }, session: { set: (o) => Object.assign(session, o) }, onChanged: { addListener: () => {} } };
chromeStub.sidePanel = { setPanelBehavior: async () => {}, open: async () => {} };
const fetchStub = async (url) => { fetched.push(url); if (url.includes('fail')) throw new Error('boom'); return { ok: true, status: 200, statusText: 'OK', url, text: async () => url.includes('airports.json') ? '{"KJFK":{"icao":"KJFK","iata":"JFK","name":"John F Kennedy Intl","city":"New York","state":"New York","country":"US","elevation":13,"lat":40.63980103,"lon":-73.77890015,"tz":"America/New_York"},"BAD":{"name":"no coords"}}' : '{"ok":1}' }; };
win.document = { documentElement: { classList: { toggle: () => {} } }, getElementById: () => null, createElement: () => ({}), body: null };
const ctx = vm.createContext({ document: win.document, window: win, chrome: chromeStub, fetch: fetchStub, URL, AbortController, setTimeout, clearTimeout, console });
for (const f of ['background.js', 'bridge.js', 'gm-shim.js']) vm.runInContext(fs.readFileSync(path.join(ext, f), 'utf8'), ctx);
const req = (url, method) => new Promise((res) => win.GM_xmlhttpRequest({ method: method || 'GET', url, timeout: 2000,
  onload: (r) => res(['load', r]), onerror: (e) => res(['error', e]), ontimeout: () => res(['timeout']) }));
(async () => {
  ok(typeof win.GM_xmlhttpRequest === 'function', 'shim defines GM_xmlhttpRequest on the page window');
  let [k, r] = await req('https://raw.githubusercontent.com/example/other/main/file.json');
  ok(k === 'load' && r.status === 200 && r.responseText === '{"ok":1}', 'GitHub GET goes through background and returns text');
  [k, r] = await req('https://raw.githubusercontent.com/mwgg/Airports/master/airports.json');
  const r0 = r; const slim = JSON.parse(r.responseText);
  ok(k === 'load' && JSON.stringify(slim) === '{"KJFK":{"city":"New York","state":"New York","lat":40.6398,"lon":-73.7789}}', 'airport database is slimmed to city/state/lat/lon in the background worker (entries without coordinates dropped)');
  [k] = await req('https://evil.example.com/x');
  ok(k === 'error', 'other hosts are refused');
  [k] = await req('https://raw.githubusercontent.com/x', 'POST');
  ok(k === 'error', 'non-GET is refused');
  [k] = await req('https://raw.githubusercontent.com/fail');
  ok(k === 'error', 'network failure reports onerror');
  ok(fetched.length === 3, 'only the allowed URLs were fetched');
  // R2: the slimmed airport file is cached in extension storage; a second request does not hit the network
  ok(store.airportDbV3 && store.airportDbV3.text === r0.responseText, 'airport database cached in chrome.storage.local (not pilops.com localStorage)');
  const before = fetched.length;
  const [k2, rc] = await req('https://raw.githubusercontent.com/mwgg/Airports/master/airports.json');
  ok(k2 === 'load' && fetched.length === before && rc.responseText === r0.responseText, 'second airport request is served from the cache');
  // R10: only real "Bearer ..." tokens are stored
  win.postMessage({ __pilopsPro: 'token', token: 'not a token' }); win.postMessage({ __pilopsPro: 'token', token: 'Bearer abc.def' });
  await new Promise((r) => setTimeout(r, 30));
  ok(session.proToken === 'Bearer abc.def', 'token validation: bad value ignored, Bearer token stored');
  const man = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'ext', 'manifest.json')));
  const main = man.content_scripts.find((c) => c.world === 'MAIN');
  ok(main && main.js.join() === 'lib/leaflet.js,src/rules.js,src/gm-shim.js,src/planner.js,src/beta.js' && main.run_at === 'document_start', 'manifest: page scripts in order at document_start');
  ok(man.content_scripts.every((c) => c.matches.join() === 'https://pilops.com/*'), 'manifest: only runs on pilops.com');
  const pro = fs.readFileSync(path.join(ext, 'planner.js'), 'utf8');
  ok(!/\/\/ ==UserScript==/.test(pro) && /PRO Flight Planner <span class="plo-beta-tag"(?: style="display:none")?>(?:BETA [\d.]+ b\d+|v[\d.]+)<\/span><\/h3>/.test(pro), 'planner.js has no userscript header and shows the PRO Flight Planner title');
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
