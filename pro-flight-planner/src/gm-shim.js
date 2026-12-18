// PRO Flight Planner - stands in for the Tampermonkey functions the original userscript used.
// Runs in the page (MAIN world) just before planner.js.
// - GM_xmlhttpRequest: forwarded to the extension's background worker through
//   bridge.js, so cross-origin GETs (the airport database on GitHub) are not
//   blocked by pilops.com's Content-Security-Policy.
// - Leaflet's CSS is injected by the manifest itself, so GM_getResourceText is
//   deliberately not defined (planner.js then skips its own CSS injection).
(function () {
  'use strict';
  const TAG = '__pilopsPro';
  const pending = new Map();
  let seq = 0;
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data[TAG] !== 'res') return;
    const p = pending.get(ev.data.id);
    if (!p) return;
    pending.delete(ev.data.id);
    clearTimeout(p.timer);
    const d = ev.data;
    if (d.error === 'timeout') { if (p.opts.ontimeout) p.opts.ontimeout({}); return; }
    if (d.error) { if (p.opts.onerror) p.opts.onerror({ error: d.error }); return; }
    if (p.opts.onload) p.opts.onload({ status: d.status, statusText: d.statusText || '', responseText: d.responseText, finalUrl: d.url });
  });
  function GM_xmlhttpRequest(opts) {
    const id = ++seq;
    const timeout = opts.timeout || 30000;
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      if (opts.ontimeout) opts.ontimeout({});
    }, timeout + 2000);
    pending.set(id, { opts, timer });
    window.postMessage({ [TAG]: 'req', id, method: opts.method || 'GET', url: opts.url, timeout }, window.location.origin);
    return { abort() { pending.delete(id); clearTimeout(timer); } };
  }
  window.GM_xmlhttpRequest = GM_xmlhttpRequest;
})();
