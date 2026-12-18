// PRO Flight Planner side panel - runs after planner.js.
// Feeds the sign-in token (kept by the background worker) to the optimizer, opens its panel, and wires the header button.
(function () {
  'use strict';
  const banner = document.getElementById('pro-banner');
  let hadToken = false;
  function feed(token) {
    window.dispatchEvent(new CustomEvent('pilops-pro-token', { detail: token || null }));
    banner.hidden = !!token;
    // First token after opening with none: the aircraft list failed to load earlier, so close and reopen the panel logic to reload it.
    if (token && !hadToken && panelOpened) { const t = document.getElementById('plo-toggle'); if (t) { t.click(); t.click(); } }
    hadToken = !!token;
  }
  let panelOpened = false;
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'session' && ch.proToken) feed(ch.proToken.newValue); });

  document.getElementById('pro-to-floating').addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'setMode', mode: 'floating' }, () => window.close());
  });

  // planner.js builds its panel on DOMContentLoaded (registered before this); clicking the hidden launcher opens and loads it.
  function open() {
    const t = document.getElementById('plo-toggle');
    // Hand over any token the background worker already holds BEFORE the first load, so the aircraft list loads straight away.
    chrome.storage.session.get('proToken', (r) => {
      feed(r && r.proToken);
      if (t) t.click();
      panelOpened = true;
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', open); else open();
})();
