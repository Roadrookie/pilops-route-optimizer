// PRO Flight Planner - runs in the extension's isolated world on pilops.com.
// Relays: (1) cross-origin GET requests from the page to the background worker,
// (2) the sign-in token, to the background worker (kept in memory-only session storage for the side panel),
// (3) "move to side panel" clicks, and it applies the saved display mode (floating vs side panel).
(function () {
  'use strict';
  const TAG = '__pilopsPro';
  const root = document.documentElement;
  const toPage = (d) => window.postMessage(Object.assign({ [TAG]: 'res' }, d), window.location.origin);
  const send = (msg, cb) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) { cb && cb({ error: chrome.runtime.lastError.message || 'extension error' }); return; }
        cb && cb(res || { error: 'no response' });
      });
    } catch (e) { cb && cb({ error: e.message || 'extension error' }); }
  };

  function applyMode(mode) { root.classList.toggle('plo-sidepanel-mode', mode === 'sidepanel'); }
  try {
    chrome.storage.local.get('proMode', (r) => applyMode(r && r.proMode));
    chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.proMode) applyMode(ch.proMode.newValue); });
  } catch (e) { /* extension reloaded while page open - ignore */ }

  try {
    chrome.storage.onChanged.addListener((ch, area) => {
      if (area === 'local' && ch.proUi) window.postMessage({ [TAG]: 'ui', ui: ch.proUi.newValue || null, initial: false }, window.location.origin);
    });
  } catch (e) { /* ignore */ }

  function toast(text) {
    const old = document.getElementById('plo-pro-toast'); if (old) old.remove();
    const t = document.createElement('div'); t.id = 'plo-pro-toast'; t.textContent = text;
    (document.body || root).appendChild(t);
    setTimeout(() => t.remove(), 9000);
  }

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data) return;
    const d = ev.data;
    if (d[TAG] === 'req') {
      send({ type: 'fetch', method: d.method, url: d.url, timeout: d.timeout }, (res) => toPage(Object.assign({ id: d.id }, res)));
    } else if (d[TAG] === 'token' && typeof d.token === 'string' && /^Bearer [^\s]+$/.test(d.token) && d.token.length < 8192) {
      send({ type: 'token', token: d.token });
    } else if (d[TAG] === 'call' && typeof d.id === 'number' && typeof d.op === 'string' && d.op.length < 20) {
      // beta: storage + server calls for the rules and admin features (see background.js 'beta')
      send({ type: 'beta', op: d.op, payload: d.payload }, (res) => window.postMessage({ [TAG]: 'callres', id: d.id, res }, window.location.origin));
    } else if (d[TAG] === 'uiSet' && d.ui && typeof d.ui === 'object') {
      try { if (JSON.stringify(d.ui).length < 20000) chrome.storage.local.set({ proUi: d.ui }); } catch (e) { /* ignore */ }
    } else if (d[TAG] === 'uiGet') {
      try { chrome.storage.local.get('proUi', (r) => window.postMessage({ [TAG]: 'ui', ui: (r && r.proUi) || null, initial: true }, window.location.origin)); } catch (e) { /* ignore */ }
    } else if (d[TAG] === 'setMode' && (d.mode === 'sidepanel' || d.mode === 'floating')) {
      send({ type: 'setMode', mode: d.mode }, (res) => {
        if (res && res.error) { toast('PRO Flight Planner: could not switch (' + res.error + ').'); return; }
        toast(res && res.opened ? 'PRO Flight Planner moved to the side panel.'
          : 'PRO Flight Planner moved to the side panel. Click the PRO Flight Planner icon in the Chrome toolbar to open it.');
      });
    }
  });
})();
