// PRO Flight Planner (beta) - airline rules, the "Before you continue" window, the admin screens and the server link.
// Loaded after planner.js (and rules.js) in the page and in the side panel. planner.js calls the small PROFP_BETA hooks at the bottom;
// everything else lives here. If this file fails to load, planner.js still works like the stable version.
(function () {
  'use strict';
  const TAG = '__pilopsPro';
  const R = window.PROFP_RULES;
  if (!R) { console.warn('[PRO Flight Planner] rules.js missing: beta features off'); return; }
  const host = () => window.PROFP_HOST;
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  const PANEL = window.__PILOPS_PRO_MODE === 'panel';
  const SERVER_URL = 'https://profp.roadrookie.com'; // fixed: the airline server is run only by the extension's owner
  const RULES_TTL = 5 * 60 * 1000;

  /* ---------------------------------------------------------------- extension channel (storage + server) */
  let seq = 0; const pend = new Map();
  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data[TAG] !== 'callres') return;
    const p = pend.get(ev.data.id); if (!p) return; pend.delete(ev.data.id); clearTimeout(p.t); p.ok(ev.data.res || { error: 'no response' });
  });
  function ext(op, payload) {
    return new Promise((ok) => {
      try {
        if (PANEL) { chrome.runtime.sendMessage({ type: 'beta', op, payload }, (r) => ok(chrome.runtime.lastError ? { error: chrome.runtime.lastError.message } : (r || { error: 'no response' }))); return; }
        const id = ++seq; const t = setTimeout(() => { if (pend.delete(id)) ok({ error: 'timeout' }); }, 25000);
        pend.set(id, { ok, t });
        window.postMessage({ [TAG]: 'call', id, op, payload }, window.location.origin);
      } catch (e) { ok({ error: e.message || 'extension error' }); }
    });
  }
  const kvGet = async (key) => { const r = await ext('kvGet', { key }); return r && !r.error ? r.value : null; };
  const kvSet = (key, value) => ext('kvSet', { key, value });

  /* ---------------------------------------------------------------- state */
  const S = {
    server: '', rules: {}, sessions: {}, routeId: null, pending: null, cid: null, aircraftKey: '', loading: null,
    consent: false, consentUp: false,
    errors: {}, admin: { open: false, screen: 'routes', draft: null, dirty: false, editId: null, openAcc: { Basics: true, Stops: true, Classes: false, Rules: false }, filter: 'All', reports: null, badge: 0, team: null, msg: '' },
  };
  const now = () => Date.now();

  async function loadConfig() {
    S.server = SERVER_URL;
    const ses = await kvGet('proSessions'); if (ses && typeof ses === 'object') S.sessions = ses;
    const c = await kvGet('proConsent'); S.consent = !!(c && c.v >= CONSENT_VERSION);
  }

  /* ---------------------------------------------------------------- server */
  async function srv(method, path, body, bearer) { return ext('srv', { method, path, body, bearer }); }
  async function ensureSession(cid, force) {
    if (!S.consent) throw new Error('Please read the privacy notice and press "I Understand, Continue" first.');
    const s = S.sessions[cid];
    if (!force && s && s.exp > now() + 60000) return s;
    const tok = host() && host().token();
    if (!tok) throw new Error('Open pilops.com and click around once so the tool can see your sign-in.');
    const r = await srv('POST', '/v1/login', { companyId: cid }, String(tok).replace(/^Bearer /, ''));
    if (r.error) throw new Error('Cannot reach the airline server (' + r.error + ').');
    if (r.status !== 200 || !r.json || !r.json.session) throw new Error((r.json && r.json.error) || ('Server login failed (' + r.status + ').'));
    S.sessions[cid] = { token: r.json.session, role: r.json.role, name: r.json.name || '', userId: r.json.userId || '', company: r.json.companyName || '', at: now(), exp: now() + (Number(r.json.expiresIn) || 3600) * 1000 };
    kvSet('proSessions', S.sessions);
    return S.sessions[cid];
  }
  async function call(cid, method, path, body) {
    let s = await ensureSession(cid, false);
    let r = await srv(method, path, body, s.token);
    if (r.status === 401) { delete S.sessions[cid]; s = await ensureSession(cid, true); r = await srv(method, path, body, s.token); }
    if (r.error) throw new Error('Cannot reach the airline server (' + r.error + ').');
    if (r.status >= 400) throw new Error((r.json && r.json.error) || ('Server error ' + r.status));
    return r.json || {};
  }

  /* ---------------------------------------------------------------- rules store */
  async function localRules(cid) { const all = (await kvGet('proRulesLocal')) || {}; return all[cid] ? R.normalizeRules(all[cid]) : R.emptyRules(); }
  async function saveLocalRules(cid, rules) { const all = (await kvGet('proRulesLocal')) || {}; all[cid] = rules; return kvSet('proRulesLocal', all); }
  async function getRules(cid, force) {
    const hit = S.rules[cid];
    if (hit && !force && now() - hit.at < RULES_TTL) return hit.rules;
    if (S.loading && S.loading.cid === cid) return S.loading.p;
    const p = (async () => {
      let entry;
      if (S.server) {
        try {
          const j = await call(cid, 'GET', '/v1/rules');
          const rules = R.normalizeRules(j.rules || j); rules.companyId = cid;
          entry = { rules, at: now(), source: 'server' }; delete S.errors[cid];
          const cache = (await kvGet('proRulesCache')) || {}; cache[cid] = rules; kvSet('proRulesCache', cache);
        } catch (e) {
          S.errors[cid] = e.message;
          const cache = (await kvGet('proRulesCache')) || {};
          entry = cache[cid] ? { rules: R.normalizeRules(cache[cid]), at: now() - RULES_TTL + 30000, source: 'cache' } : { rules: await localRules(cid), at: now() - RULES_TTL + 30000, source: 'local' };
        }
      } else entry = { rules: await localRules(cid), at: now(), source: 'local' };
      S.rules[cid] = entry; return entry.rules;
    })();
    S.loading = { cid, p }; try { return await p; } finally { S.loading = null; }
  }

  /* ---------------------------------------------------------------- current plane */
  function ctx() {
    const h = host(); if (!h) return null;
    // while a started flight blocks the planner no plane is selected: use the plane of that flight, so Admin still knows the airline
    let a = h.currentAircraft(); if (!a && h.state.blocked) a = (h.state.aircraftOptions || []).find((x) => x.id === h.state.blocked.aircraftId) || null;
    if (!a) return null;
    const cls = h.aircraftClassOf(a.type);
    return { a, cid: a.companyId || null, cls, ck: R.classKeyOf(cls), name: (a.type && a.type.name) || 'This plane', from: h.state.flight ? h.state.flight.from : '' };
  }
  const rulesNow = () => (S.cid && S.rules[S.cid] ? S.rules[S.cid].rules : null);
  const roleNow = () => { const s = S.cid && S.sessions[S.cid]; return s && s.exp > now() ? s.role : null; };

  /* ---------------------------------------------------------------- hooks used by planner.js */
  function freeBlocked() { const c = ctx(); const r = rulesNow(); return !!(c && r && R.freeRouteBlocked(r, c.ck)); }
  function routeChosen() { const r = rulesNow(); return r && S.routeId ? (r.routes.find((x) => x.id === S.routeId) || null) : null; }
  function filterGraph(g) { const rt = routeChosen(); return rt ? R.filterGraphForRoute(g, rt) : g; }

  // Badges for the Destination list: airline routes (rules) with a leg from `from` to each destination.
  async function destBadges(cid, from, dests) {
    const rules = await getRules(cid); const out = {};
    if (!rules || !rules.routes.length) return out;
    (dests || []).forEach((d) => {
      rules.routes.forEach((rt) => {
        if (!rt.badge || R.allowedNext(rt, String(from).toUpperCase()).indexOf(String(d).toUpperCase()) < 0) return;
        const legs = (rt.legs || []).filter((l) => l.from === from && l.to === String(d).toUpperCase()).map((l) => l.code).filter(Boolean);
        (out[d] = out[d] || []).push({ short: rt.badge, name: rt.name, color: rt.color, codes: legs.length ? legs : [rt.name] });
      });
    });
    return out;
  }
  // Replaces the browser confirm() when switching planes would cancel a flight that has cargo loaded.
  function confirmCancel(info) {
    const items = info.started
      ? [`Your flight from ${info.from} has STARTED. Cancelling it will remove the flight and the ${info.jobs} loaded job(s) cannot be delivered.`, 'Do not do this while you are flying in MSFS. Finish the flight there instead.']
      : [`Your flight from ${info.from} with ${info.jobs} job(s) loaded will be CANCELLED and the loaded cargo and passengers will be lost.`, 'Do not do this while you are flying this flight in MSFS.'];
    const ev = { groups: [{ level: 'Require', head: 'Your current flight will be cancelled', color: R.LEVEL_COLOR.Require, items }], needsTick: true };
    return showModal(ev, '', 'cancel', { title: 'Cancel your flight?', hint: '', okLabel: info.started ? 'Cancel flight' : 'Cancel flight and switch', tick: info.started ? 'I understand and want to cancel this started flight' : 'I am not flying this flight right now' });
  }
  async function gateWinner(dest) { return gate('single', dest); }
  async function gate(kind, winner) {
    const c = ctx(); if (!c || !c.cid) { S.pending = null; return true; }
    if (S.cid !== c.cid) { S.cid = c.cid; }
    const rules = await getRules(c.cid);
    S.pending = null;
    if (!rules.routes.length || !c.ck) return true;
    const h = host(); let ev;
    if (kind === 'single') {
      const dest = winner || h.destination();
      if (!dest || dest === 'ANY') return true;
      ev = R.evaluate({ rules, ck: c.ck, planeName: c.name, from: c.from, dest });
    } else {
      if (!S.routeId) return true;
      ev = R.evaluate({ rules, ck: c.ck, planeName: c.name, routeId: S.routeId });
    }
    const rec = ev.record ? Object.assign({}, ev.record, { planeName: c.name, dest: kind === 'single' ? h.destination() : '' }) : null;
    if (!ev.groups.length) { S.pending = rec; return true; }
    const what = kind === 'single' ? `${c.name} to ${h.destination()}` : `${c.name} on ${ev.route ? ev.route.name : 'this route'}`;
    const go = await showModal(ev, what, kind);
    if (go) S.pending = rec;
    return go;
  }

  async function record() {
    const h = host(); const c = ctx(); const fid = h && h.state.flight ? h.state.flight.id : null;
    if (fid) { const list = ((await kvGet('proToolFlights')) || []).filter((x) => x !== fid); list.push(fid); kvSet('proToolFlights', list.slice(-200)); }
    const p = S.pending; S.pending = null; if (!p || !c || !c.cid) return;
    sendReport(c.cid, { level: p.level, planeName: p.planeName, classKey: p.classKey, routeId: p.routeId, routeName: p.routeName, text: p.text, flightId: fid || '' });
  }
  async function sendReport(cid, rep) {
    if (S.server) {
      try { await call(cid, 'POST', '/v1/reports', rep); return; } catch (e) { S.errors[cid] = e.message; }
    }
    const list = (await kvGet('proReportsLocal')) || [];
    list.unshift(Object.assign({ at: new Date().toISOString(), pilot: 'You', companyId: cid }, rep)); kvSet('proReportsLocal', list.slice(0, 200));
  }


  /* ---------------------------------------------------------------- first-launch privacy notice */
  const CONSENT_VERSION = 1;
  function showConsent(readOnly) {
    const hostEl = $('plo-modal-host'); if (!hostEl || S.consentUp) return;
    S.consentUp = true;
    hostEl.innerHTML = `<div class="plo-ovl"><div class="plo-bdrop"></div><div class="plo-modal" role="dialog" aria-modal="true" aria-label="Your sign-in and privacy">
      <b style="display:block;font-size:16px;color:#fff;margin-bottom:8px">Your sign-in and privacy</b>
      <div style="font-size:13px;line-height:1.5">
        <p style="margin:0 0 8px">PRO Flight Planner uses your Pilops account. To check which airline you belong to, it sends your Pilops sign-in token to the PRO Flight Planner server.</p>
        <ul style="margin:0 0 8px;padding-left:20px">
          <li>The token is sent only to confirm who you are.</li>
          <li>The server does <b>not store</b> your token.</li>
          <li>The server does <b>not write it to any log</b>.</li>
        </ul>
        <p style="margin:0">${readOnly ? 'This is the notice you accepted when you first used the tool.' : 'By choosing <b>I Understand, Continue</b>, you confirm that you understand this and agree to use PRO Flight Planner on these terms.'}</p>
      </div>
      <div style="display:flex;margin-top:14px"><button type="button" id="plo-consent-ok" style="margin:0;flex:1;background:var(--plo-accent);border-color:var(--plo-accent);color:#fff">${readOnly ? 'Close' : 'I Understand, Continue'}</button></div></div></div>`;
    const ok = $('plo-consent-ok');
    const finish = () => { hostEl.innerHTML = ''; S.consentUp = false; };
    ok.addEventListener('click', () => {
      finish();
      if (readOnly) return;
      S.consent = true; kvSet('proConsent', { v: CONSENT_VERSION, at: new Date().toISOString() });
      loadRoles().then(() => { renderAdminButton(); refreshBadge(); }).catch(() => {});
    });
    ok.focus();
  }
  function maybeConsent() { if (!S.consent && !S.consentUp) showConsent(false); }

  /* ---------------------------------------------------------------- "Before you continue" window */
  let modalCleanup = null;
  function showModal(ev, what, kind, o) {
    o = o || {};
    return new Promise((resolve) => {
      const hostEl = $('plo-modal-host'); if (!hostEl) { resolve(true); return; }
      const n = ev.groups.reduce((a, g) => a + g.items.length, 0);
      let ticked = false;
      const boxes = ev.groups.map((g) => `<div class="plo-msg" style="--c:${g.color}"><b>${esc(g.head)}</b><ul class="plo-msg-list">${g.items.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>${g.level === 'Require' ? `<label class="plo-checkbox-row"><input type="checkbox" id="plo-m-tick" /> ${esc(o.tick || 'Continue anyway')}</label>` : ''}</div>`).join('');
      const okLabel = o.okLabel || (ev.needsTick ? 'Continue' : (kind === 'single' ? 'OK, find best load' : 'OK, plan route'));
      hostEl.innerHTML = `<div class="plo-ovl"><div class="plo-bdrop"></div><div class="plo-modal" role="dialog" aria-modal="true" aria-label="Before you continue">
        <div style="display:flex;align-items:center;margin-bottom:4px"><b style="flex:1;font-size:16px;color:#fff">${esc(o.title || 'Before you continue')}</b><button type="button" id="plo-m-x" aria-label="Close" style="width:auto;margin:0;padding:2px 10px">×</button></div>
        ${o.hint === '' ? '' : `<div class="plo-hint" style="margin:0 0 10px">${o.hint ? esc(o.hint) : `Your airline set ${n === 1 ? 'a message' : n + ' messages'} for ${esc(what)}.`}</div>`}${boxes}
        <div style="display:flex;gap:8px;margin-top:12px"><button type="button" id="plo-m-cancel" style="margin:0">Cancel</button><button type="button" id="plo-m-ok" style="margin:0;background:var(--plo-accent);border-color:var(--plo-accent);color:#fff">${okLabel}</button></div></div></div>`;
      const ok = $('plo-m-ok'); const sync = () => { const off = ev.needsTick && !ticked; ok.style.opacity = off ? '.4' : '1'; ok.setAttribute('aria-disabled', String(off)); };
      sync();
      const finish = (v) => { document.removeEventListener('keydown', onKey, true); hostEl.innerHTML = ''; modalCleanup = null; resolve(v); };
      const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); finish(false); } };
      document.addEventListener('keydown', onKey, true);
      modalCleanup = () => finish(false);
      const tick = $('plo-m-tick'); if (tick) tick.addEventListener('change', () => { ticked = tick.checked; sync(); });
      ok.addEventListener('click', () => { if (ev.needsTick && !ticked) return; finish(true); });
      $('plo-m-cancel').addEventListener('click', () => finish(false));
      $('plo-m-x').addEventListener('click', () => finish(false));
      hostEl.querySelector('.plo-bdrop').addEventListener('click', () => finish(false));
      (tick || ok).focus();
    });
  }

  /* ---------------------------------------------------------------- pilot screen: route picker + Free Route block */
  function renderPicker() {
    const rules = rulesNow(); const row = $('plo-route-pick-row'); if (!row) return;
    const routes = rules ? rules.routes : [];
    row.dataset.empty = routes.length ? '' : '1';
    if (S.routeId && !routes.some((r) => r.id === S.routeId)) S.routeId = null;
    const txt = $('plo-route-text'); const rt = routeChosen();
    if (txt) txt.innerHTML = rt ? `<span class="plo-dot" style="--plo-dot:${esc(rt.color)}"></span>${esc(rt.name)}` : 'Any company route';
    const ul = $('plo-route-list');
    if (ul) ul.innerHTML = [`<li class="plo-combo-item${S.routeId ? '' : ' selected'}" data-id="">Any company route<small>The planner picks the best of all company routes</small></li>`]
      .concat(routes.map((r) => `<li class="plo-combo-item${r.id === S.routeId ? ' selected' : ''}" data-id="${esc(r.id)}"><span class="plo-dot" style="--plo-dot:${esc(r.color)}"></span>${esc(r.name)}<small>${esc(r.badge || '')} ${r.badge ? '· ' : ''}${r.dir === 'one' ? 'Circuit' : 'Multi-Path'} · ${r.stops.length} stops</small></li>`)).join('');
    host().syncBar();
  }
  function applyFreeBlock() {
    const blocked = freeBlocked(); const h = host();
    const btn = $('plo-submode-free'); if (btn) btn.style.display = blocked ? 'none' : '';
    const box = $('plo-free-blocked'); const c = ctx();
    if (box) { box.style.display = blocked ? '' : 'none'; const t = $('plo-free-blocked-text'); if (t && c) t.textContent = `Your airline does not allow Free Route for ${c.name} (${R.classLabel(c.ck)}). Plan on a company route.`; }
    if (blocked && btn && btn.classList.contains('active')) h.switchRouteSubmode('company');
  }

  /* ---------------------------------------------------------------- change watcher (plane, flight, role) */
  async function onAircraftChange() {
    const c = ctx(); S.cid = c ? c.cid : null; S.routeId = null; S.pending = null;
    if (c && c.cid) { try { await getRules(c.cid); } catch (e) { /* offline: keep going */ } }
    renderPicker(); applyFreeBlock(); renderAdminButton(); detectOutside();
  }
  setInterval(() => {
    const c = ctx(); const key = c ? c.a.id + '|' + (c.cid || '') + '|' + (host().state.flight ? host().state.flight.id : '') : '';
    if (key !== S.aircraftKey) { S.aircraftKey = key; onAircraftChange(); }
  }, 800);

  // Flights that carry cargo but were not set up through this tool, on a plane class that may not fly Free Route.
  let detectBusy = false;
  async function detectOutside() {
    if (detectBusy) return; detectBusy = true;
    try {
      const c = ctx(); const f = host().state.flight; const rules = rulesNow();
      if (!c || !c.cid || !f || !f.id || !(f.goods || []).length || !rules || !R.freeRouteBlocked(rules, c.ck)) return;
      const mine = (await kvGet('proToolFlights')) || []; if (mine.indexOf(f.id) >= 0) return;
      const done = (await kvGet('proReportedOutside')) || []; if (done.indexOf(f.id) >= 0) return;
      done.push(f.id); await kvSet('proReportedOutside', done.slice(-200));
      await sendReport(c.cid, { level: 'Outside', planeName: c.name, classKey: c.ck, routeId: '', routeName: '', text: `Flight from ${f.from || '?'} was set up outside the tool (Free Route is off for ${R.classLabel(c.ck)}).`, flightId: f.id });
      refreshBadge();
    } catch (e) { /* detection must never disturb the planner */ } finally { detectBusy = false; }
  }

  /* ---------------------------------------------------------------- admin: access, badge, button */
  // The Admin screen has its own airline. It does not follow the selected plane: a pilot can be admin of one airline and manager of another.
  function staffCids() {
    const cos = (host() && host().state.companies) || [];
    return cos.map((c) => c.id).filter((id) => { const s = S.sessions[id]; return s && s.exp > now() && (s.role === 'admin' || s.role === 'manager'); });
  }
  function AC() {
    const st = staffCids(); const a = S.admin; const cos = ((host() && host().state.companies) || []).map((c) => c.id);
    if (a.cid && cos.indexOf(a.cid) >= 0) return a.cid; // chosen in the Admin airline picker
    const sc = host() && host().state.selectedCompany; const pick = sc && /^co:/.test(sc) ? sc.slice(3) : null; // company chosen on the Single Load page
    if (pick && st.indexOf(pick) >= 0) return pick;
    if (S.cid && st.indexOf(S.cid) >= 0) return S.cid;
    return st[0] || S.cid;
  }
  const aRole = () => { const id = AC(); const s = id && S.sessions[id]; return s && s.exp > now() ? s.role : null; };
  const aRules = () => { const id = AC(); return id && S.rules[id] ? S.rules[id].rules : null; };
  function adminMode() { // 'staff' (server admin/manager) | 'local' (no server) | 'member' (connection only)
    if (!S.server) return 'local';
    const r = aRole(); return r === 'admin' || r === 'manager' ? 'staff' : 'member';
  }
  function renderAdminButton() {
    const b = $('plo-admin-btn'); if (!b) return;
    const mode = adminMode(); const anyStaff = staffCids().length > 0;
    // hidden only for a signed-in plain member of EVERY airline (nothing for them to manage); staff anywhere keeps the button
    b.style.display = S.server && !anyStaff && aRole() ? 'none' : '';
    $('plo-admin-label').textContent = anyStaff || mode === 'staff' ? 'Admin' : (S.server ? 'Setup' : 'Rules');
    const bd = $('plo-admin-badge'); bd.style.display = 'none'; bd.textContent = '';
  }
  async function refreshBadge() {
    try { if (S.server) await loadRoles(); } catch (e) { /* ignore */ }
    try {
      const rules = aRules(); const mode = adminMode();
      if (mode === 'staff' && AC()) { const j = await call(AC(), 'GET', '/v1/reports?badge=1'); S.admin.badge = Number(j.badge) || 0; }
      else if (mode === 'local') { const list = (await kvGet('proReportsLocal')) || []; S.admin.badge = list.filter((x) => R.countsTowardBadge(x, rules)).length; }
      else S.admin.badge = 0;
    } catch (e) { S.admin.badge = 0; }
    renderAdminButton(); if (S.admin.open && S.admin.screen) renderAdmin();
  }
  setInterval(refreshBadge, 120000);

  /* ---------------------------------------------------------------- admin overlay */
  const SWATCH = ['#2dd4bf', '#fb923c', '#38bdf8', '#a78bfa', '#f472b6', '#facc15', '#4ade80', '#f87171'];
  const CN = { P: ['Props', '#f5a623'], T: ['Turboprops', '#4aa3ff'], J: ['Jets', '#2ecc71'], A: ['Airliners', '#b77bff'] };
  const A = () => S.admin;
  function draftRules() { if (!A().draft) A().draft = JSON.parse(JSON.stringify(aRules() || R.emptyRules())); return A().draft; }
  const dirty = () => { A().dirty = true; };
  function nav() {
    const mode = adminMode();
    const items = mode === 'staff' ? [['routes', 'Routes'], ['team', 'Team'], ['reports', 'Reports'], ['settings', 'Airline']] : (mode === 'local' ? [['routes', 'Routes'], ['reports', 'Reports'], ['settings', 'Airline']] : [['settings', 'Setup']]);
    return `<div class="plo-anav">${items.map(([k, n]) => `<button type="button" data-act="nav" data-k="${k}" class="${A().screen === k ? 'on' : ''}">${n}${k === 'reports' && A().badge > 0 ? `<span class="plo-count">${A().badge}</span>` : ''}</button>`).join('')}</div>`;
  }
  async function openAdmin() {
    try { if (S.server) await loadRoles(); } catch (e) { /* ignore */ }
    A().cid = null; A().cid = AC(); try { if (A().cid) await getRules(A().cid); } catch (e) { /* offline */ }
    const mode = adminMode(); A().open = true; A().draft = null; A().dirty = false; A().editId = null; A().msg = '';
    A().screen = mode === 'member' ? 'settings' : 'routes'; renderAdmin(); $('plo-admin').style.display = 'flex'; if (modalCleanup) modalCleanup();
  }
  function closeAdmin() { A().open = false; A().cid = null; renderAdminButton(); $('plo-admin').style.display = 'none'; }
  const chip = (on, label, act, k, color) => `<button type="button" data-act="${act}" data-k="${esc(k)}" class="plo-chipb${on ? ' on' : ''}"${color ? ` style="--dc:${color}"` : ''}>${label}</button>`;
  const levels = (cur, act, k) => `<div class="plo-seg">${R.LEVELS.map((l) => `<button type="button" data-act="${act}" data-k="${esc(k)}" data-v="${l}" class="${cur === l ? 'active' : ''}">${l}</button>`).join('')}</div>`;

  function screenRoutes() {
    const d = draftRules(); const mode = adminMode();
    const cards = d.routes.map((r) => `<button type="button" class="plo-acard" data-act="edit" data-k="${esc(r.id)}"><span class="plo-badge2" style="background:${esc(r.color)}">${esc(r.badge || '—')}</span><span class="sp"><b>${esc(r.name)}</b><br><small>${r.dir === 'one' ? 'Circuit' : 'Multi-Path'} · ${r.stops.length} stops · ${esc(R.classListText(r.cls))}</small></span><span class="plo-lv" style="color:${R.LEVEL_COLOR[r.level]}">${r.level}</span></button>`).join('');
    return `<div class="plo-arow"><b class="sp">Routes · ${d.routes.length}</b><button type="button" data-act="exportCsv">Export CSV</button><button type="button" class="pri" data-act="newRoute">+ New</button></div>
      ${cards || '<div class="plo-hint">No routes yet. Press + New. A leg of a route must be a route that already exists in Pilops: this tool does not create Pilops routes.</div>'}
      <div class="plo-hint" style="margin-top:10px">${mode === 'local' ? 'No airline server is set. Routes are saved on this computer only.' : 'Pilots get these routes after you publish.'}</div>`;
  }
  // ---- legs picker: Pilops routes of the airline, added to the route in the order chosen
  async function loadRoutes(cid) {
    const a = A(); a.routes = a.routes || {};
    if (a.routes[cid]) return;
    try { a.routes[cid] = await host().routes(cid); a.routesErr = ''; } catch (e) { a.routesErr = e.message || 'failed'; }
  }
  function legsSection(r) {
    const a = A(); const all = (a.routes && a.routes[AC()]) || null;
    if (!all) return `<div class="plo-msg plo-msg-warn"><b>Could not load your Pilops routes</b>${esc(a.routesErr || 'Pick a company aircraft first.')}</div>`;
    const has = (x) => r.legs.some((l) => l.code === x.code && l.from === x.from && l.to === x.to);
    const avail = all.filter((x) => !has(x)).sort((x, y) => x.code.localeCompare(y.code));
    const last = r.legs[r.legs.length - 1];
    const cont = last ? avail.filter((x) => x.from === last.to) : [];
    const rest = avail.filter((x) => cont.indexOf(x) < 0);
    const opt = (x) => `<option value="${esc(x.code + '|' + x.from + '|' + x.to)}">${esc(x.code)} · ${esc(x.from)} → ${esc(x.to)}</option>`;
    const groups = {}; avail.forEach((x) => { const k = R.codePrefix(x.code); (groups[k] = groups[k] || []).push(x); });
    const pre = r.legs.length ? R.codePrefix(r.legs[0].code) : '';
    const suggest = pre && groups[pre] ? `<div class="plo-msg" style="--c:#4aa3ff"><b>Suggestion</b>${groups[pre].length} more route${groups[pre].length === 1 ? '' : 's'} start with <b>${esc(pre)}</b>, like the first leg.<div class="plo-arow" style="margin-top:6px"><button type="button" class="pri" data-act="addGroup" data-k="${esc(pre)}" style="width:auto">Add all ${groups[pre].length}</button></div></div>`
      : (!r.legs.length && Object.keys(groups).length ? `<div class="plo-hint">Routes that share a number pattern. Tap one to add them all:</div><div class="plo-swatches" style="margin:6px 0">${Object.keys(groups).sort().slice(0, 16).map((k) => `<button type="button" class="plo-chipb" data-act="addGroup" data-k="${esc(k)}">${esc(k)} · ${groups[k].length}</button>`).join('')}</div>` : '');
    const list = r.legs.map((l, i) => `<div class="plo-stop2"><span class="sp">${r.dir === 'one' ? `<small>${i + 1}</small> ` : ''}<b>${esc(l.code || 'leg')}</b> <small>${esc(l.from)} → ${esc(l.to)}</small></span><button type="button" data-act="upLeg" data-k="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Move up">▲</button><button type="button" data-act="downLeg" data-k="${i}" ${i === r.legs.length - 1 ? 'disabled' : ''} aria-label="Move down">▼</button><button type="button" data-act="rmLeg" data-k="${i}" aria-label="Remove">✕</button></div>`).join('');
    return `${suggest}<label>Add a Pilops route</label><div class="plo-arow"><select id="plo-e-leg" class="sp">${cont.length ? `<optgroup label="Continues from ${esc(last.to)}">${cont.map(opt).join('')}</optgroup><optgroup label="All routes">${rest.map(opt).join('')}</optgroup>` : avail.map(opt).join('')}</select><button type="button" class="pri" data-act="addLeg" style="width:auto" ${avail.length ? '' : 'disabled'}>Add</button></div>
      ${list || '<div class="plo-hint">No legs yet.</div>'}<div class="plo-hint">Each leg is an existing Pilops route. This tool never creates Pilops routes.</div>`;
  }
  function screenEditor() {
    const d = draftRules(); const r = d.routes.find((x) => x.id === A().editId); if (!r) return '';
    const acc = (k, title, sum, body) => `<div class="plo-acc"><button type="button" data-act="acc" data-k="${k}" class="plo-acch"><span class="sp"><b>${title}</b><br><small>${esc(sum)}</small></span><span>${A().openAcc[k] ? '▴' : '▾'}</span></button>${A().openAcc[k] ? `<div class="plo-accb">${body}</div>` : ''}</div>`;
    const one = r.dir !== 'multi'; // order enforcement applies to Circuit and Network
    const basics = `<label>Route name</label><input id="plo-e-name" value="${esc(r.name)}" maxlength="60"><div class="plo-arow"><div style="width:90px"><label>Badge</label><input id="plo-e-badge" value="${esc(r.badge)}" maxlength="4"></div><div class="sp"><label>Colour</label><div class="plo-swatches">${SWATCH.map((c) => `<button type="button" data-act="color" data-k="${c}" class="plo-sw${r.color === c ? ' on' : ''}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('')}</div></div></div>
      <label>Type</label><div class="plo-seg"><button type="button" data-act="dir" data-k="one" class="${r.dir === 'one' ? 'active' : ''}">Circuit</button><button type="button" data-act="dir" data-k="net" class="${r.dir === 'net' ? 'active' : ''}">Network</button><button type="button" data-act="dir" data-k="multi" class="${r.dir === 'multi' ? 'active' : ''}">Multi-Path</button></div>
      <div class="plo-hint">${r.dir === 'one' ? 'Circuit: legs are listed in flying order. Add a shortcut leg and pilots may use it too.' : (r.dir === 'net' ? 'Network: no fixed order. From each airport, pilots may fly any listed leg that starts there.' : 'Multi-Path: any order between the airports of these legs.')}</div>`;
    const legs = legsSection(r);
    const classes = ['P', 'T', 'J', 'A'].map((l) => `<div class="plo-arow"><span class="sp"><span class="plo-dot" style="--plo-dot:${CN[l][1]}"></span><b>${CN[l][0]}</b></span>${chip(!!r.cls[l + '0'], 'Small', 'cls', l + '0', CN[l][1])}${chip(!!r.cls[l + '1'], 'Large', 'cls', l + '1', CN[l][1])}</div>`).join('') + '<div class="plo-hint">None selected = any plane.</div>';
    const rules = `<label>Class enforcement</label>${levels(r.level, 'level', 'level')}${one ? `<label>Route enforcement (allowed legs)</label>${levels(r.orderLevel, 'level', 'orderLevel')}` : ''}<div class="plo-hint">None = nothing shown, recorded quietly. Suggest and Warn show a message. Require shows a message and the pilot must tick Continue anyway.</div>`;
    return `<div class="plo-arow"><button type="button" data-act="backList">‹ Routes</button><b class="sp" style="text-align:center">${esc(r.name)}</b></div>
      ${acc('Basics', 'Basics', (r.badge || '—') + ' · ' + ({ one: 'Circuit', net: 'Network', multi: 'Multi-Path' }[r.dir]), basics)}${acc('Stops', 'Legs', r.legs.length + ' legs', legs)}${acc('Classes', 'Plane classes', R.classListText(r.cls), classes)}${acc('Rules', 'Rules', 'Class ' + r.level + (one ? ' · Route ' + r.orderLevel : ''), rules)}`;
  }
  async function screenTeam() {
    const cid = AC(); if (!cid) return '<div class="plo-hint">Pick a company aircraft first.</div>';
    const admin = aRole() === 'admin';
    if (!A().team) {
      try {
        const h = host(); const [pr, tm] = await Promise.all([h.apiGet(`/company/pilots/${cid}`, { page: 1, pageSize: 100 }), call(cid, 'GET', '/v1/team')]);
        const findArr = (o, d) => { if (Array.isArray(o)) return o; if (!o || typeof o !== 'object' || d > 2) return null; for (const k of Object.keys(o)) { const r = findArr(o[k], d + 1); if (r && r.length && typeof r[0] === 'object') return r; } return null; };
        const list = findArr(pr, 0) || [];
        if (!list.length) throw new Error('Pilops sent no pilot list (answer keys: ' + (pr && typeof pr === 'object' ? Object.keys(pr).slice(0, 8).join(', ') || 'none' : typeof pr) + ').');
        const mg = new Set((tm.managers || []).map((m) => m.userId));
        A().team = list.map((p) => { const u = p.user && typeof p.user === 'object' ? p.user : (p.pilot || p.member || {}); const id = String(p.userId || (typeof p.user === 'string' ? p.user : '') || u.id || p.id || ''); const nm = p.nickname || p.username || p.name || u.nickname || u.username || u.name || id; return { id, name: String(nm), pilopsRole: String(p.userRole || p.role || u.role || ''), manager: mg.has(id) }; }).filter((p) => p.id);
        if (!A().team.length) { A().team = null; throw new Error('Pilops sent ' + list.length + ' entries but no user id. First entry keys: ' + Object.keys(list[0] || {}).slice(0, 12).join(', ') + (list[0] && typeof list[0].user === 'object' && list[0].user ? '; user keys: ' + Object.keys(list[0].user).slice(0, 12).join(', ') : '') + '.'); }
      } catch (e) { return `<div class="plo-msg plo-msg-warn"><b>Could not load the team</b>${esc(e.message)}</div>`; }
    }
    const rows = A().team.map((p) => `<div class="plo-acard" style="cursor:default"><span class="sp"><b>${esc(p.name)}</b><br><small>${esc(p.pilopsRole || 'Pilot')}${p.manager ? ' · Manager' : ''}</small></span>${admin ? `<button type="button" data-act="mgr" data-k="${esc(p.id)}" style="width:auto">${p.manager ? 'Remove manager' : 'Make manager'}</button>` : ''}</div>`).join('');
    return `<b>Pilots · ${A().team.length}</b>${admin ? '' : '<div class="plo-hint">Only airline admins choose managers. You can see the list.</div>'}<div style="margin-top:8px">${rows || '<div class="plo-hint">No pilots found.</div>'}</div>`;
  }
  async function screenReports() {
    const mode = adminMode(); let rows = [];
    try {
      if (mode === 'staff') { if (!A().reports) { const j = await call(AC(), 'GET', '/v1/reports?limit=200'); A().reports = j.rows || []; A().badge = Number(j.badge) || 0; } rows = A().reports; }
      else rows = ((await kvGet('proReportsLocal')) || []);
    } catch (e) { return `<div class="plo-msg plo-msg-warn"><b>Could not load reports</b>${esc(e.message)}</div>`; }
    const f = A().filter; const rules = aRules();
    const cnt = (l) => rows.filter((x) => x.level === l).length;
    const shown = rows.filter((x) => f === 'All' || x.level === f);
    const tiles = [['Require', cnt('Require'), R.LEVEL_COLOR.Require], ['Warn', cnt('Warn'), R.LEVEL_COLOR.Warn], ['Suggest', cnt('Suggest'), R.LEVEL_COLOR.Suggest], ['None', cnt('None'), R.LEVEL_COLOR.None], ['Outside tool', cnt('Outside'), '#9aa4b8']];
    const col = (l) => (l === 'Outside' ? '#9aa4b8' : R.LEVEL_COLOR[l] || '#9aa4b8');
    const when = (iso) => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); };
    return `<div class="plo-tiles2">${tiles.map(([n, v, c]) => `<div class="plo-tile"><span>${n}</span><b style="color:${c}">${v}</b></div>`).join('')}</div>
      <div class="plo-seg" style="flex-wrap:wrap">${['All', 'Require', 'Warn', 'None', 'Outside'].map((n) => `<button type="button" data-act="filter" data-k="${n}" class="${f === n ? 'active' : ''}">${n === 'Outside' ? 'Outside tool' : n}</button>`).join('')}</div>
      ${shown.map((x) => `<div class="plo-acard" style="cursor:default;border-left:3px solid ${col(x.level)}"><span class="sp"><b>${esc(x.pilot || 'Pilot')}</b> <span class="plo-lv" style="color:${col(x.level)}">${x.level === 'Outside' ? 'Outside tool' : esc(x.level)}</span> <small>${esc(when(x.at))}</small><br>${esc(x.planeName || x.plane || '')}${x.classKey ? ' (' + esc(R.classLabel(x.classKey)) + ')' : ''}<br><small>${esc(x.level === 'Outside' ? x.text : ((x.routeName || '') + (x.routeName ? ' · ' : '') + x.text))}${R.countsTowardBadge(x, rules) && x.level === 'Outside' ? ' · counts toward the red badge' : ''}</small></span></div>`).join('') || '<div class="plo-hint">Nothing to show.</div>'}
      <div class="plo-hint" style="margin-top:8px">Only Require counts toward the red badge. Outside tool rows count only for a plane class with Free Route off. Records are kept 30 days on the server.</div>`;
  }
  async function loadRoles() { // sign in to every airline the pilot belongs to, so we can say where they are admin or manager
    const h = host(); const cos = (h && h.state.companies) || [];
    // A cached "member" session is checked again (at most every 20 s): the admin may have made this pilot a manager since the last login.
    await Promise.all(cos.map((c) => { const old = S.sessions[c.id]; const again = !!(old && old.role === 'member' && now() - (old.at || 0) > 20000);
      return ensureSession(c.id, again).then(() => { delete S.errors[c.id]; }, (e) => { S.errors[c.id] = e.message; }); }));
    const out = { admin: [], manager: [], member: [] };
    cos.forEach((c) => { const ss = S.sessions[c.id]; if (ss && ss.exp > now()) (out[ss.role] || out.member).push(ss.company || c.name || 'airline'); });
    return out;
  }
  async function screenSettings() {
    const roles = S.server ? await loadRoles() : { admin: [], manager: [], member: [] };
    const mode = adminMode(); const d = draftRules(); const c = ctx(); const role = aRole();
    const free = mode === 'member' ? '' : `<div class="plo-acard" style="display:block;cursor:default"><b>Do not allow Free Route</b><div class="plo-hint">Tick a plane class. Pilots who pick a ticked plane do not see Free Route. Pilops itself is unchanged, so this guides pilots and does not lock them. Flights set up outside the tool on a ticked class are logged as "Outside tool".</div>
      ${['P', 'T', 'J', 'A'].map((l) => `<div class="plo-arow"><span class="sp"><span class="plo-dot" style="--plo-dot:${CN[l][1]}"></span><b>${CN[l][0]}</b></span>${chip(!!d.noFree[l + '0'], 'Small', 'nofree', l + '0', CN[l][1])}${chip(!!d.noFree[l + '1'], 'Large', 'nofree', l + '1', CN[l][1])}</div>`).join('')}</div>`;
    const seeing = (word, list) => (list.length ? `<div class="plo-hint" style="margin-top:6px">Seeing you as ${word} of ${list.length === 1 ? '<b>' + esc(list[0]) + '</b> airline.' : 'these airlines:</div><ul style="margin:2px 0 0 18px;padding:0;color:var(--plo-text);font-size:13px">' + list.map((n) => '<li>' + esc(n) + '</li>').join('') + '</ul><div>'}</div>` : '');
    const anyRole = roles.admin.length || roles.manager.length || roles.member.length;
    const status = S.server && anyRole ? '<span class="plo-secure"><i></i>Securely connected</span>' : '<span class="plo-hint">Not connected.</span>';
    const conn = `<div class="plo-acard" style="display:block;cursor:default"><b>Airline connection</b><div style="margin-top:6px">${status}</div>${seeing('admin', roles.admin)}${seeing('manager', roles.manager)}${roles.member.length && !roles.admin.length && !roles.manager.length ? seeing('a member', roles.member).replace('of ', 'of ') : ''}${S.sessions[AC()] && S.sessions[AC()].userId ? '<div class="plo-hint">Signed in as ' + esc(S.sessions[AC()].name) + ' (id ' + esc(S.sessions[AC()].userId) + ')</div>' : ''}${c && S.errors[c.cid] ? '<div class="plo-hint">Last problem: ' + esc(S.errors[c.cid]) + '</div>' : ''}
      <div class="plo-arow" style="margin-top:6px"><button type="button" class="pri" data-act="saveServer">Test connection</button></div>
      <div class="plo-hint">When you press Test connection, the tool sends your Pilops sign-in token to the airline server once, to prove you are a member of the company. The server does not store it.</div></div>`;
    const io = mode === 'member' ? '' : `<div class="plo-acard" style="display:block;cursor:default"><b>Rules file</b><div class="plo-arow" style="margin-top:6px"><button type="button" data-act="exportJson">Export JSON</button><button type="button" data-act="importJson">Import JSON</button></div><input id="plo-e-file" type="file" accept=".json,application/json" style="display:none"></div>`;
    return `${free}${io}${conn}`;
  }

  let renderToken = 0;
  async function renderAdmin() {
    const root = $('plo-admin'); if (!root) return; const tok = ++renderToken;
    const a = A(); const mode = adminMode();
    const editing = a.screen === 'routes' && a.editId;
    let body = '';
    if (editing) { await loadRoutes(AC()); body = screenEditor(); }
    else if (a.screen === 'routes') body = screenRoutes();
    else if (a.screen === 'settings') { body = await screenSettings(); }
    else if (a.screen === 'team') { root.querySelector('.plo-abody') && (root.querySelector('.plo-abody').innerHTML = '<div class="plo-hint">Loading…</div>'); body = await screenTeam(); }
    else if (a.screen === 'reports') { body = await screenReports(); }
    if (tok !== renderToken) return;
    const showPublish = (a.screen === 'routes' || a.screen === 'settings') && mode !== 'member';
    const prev = root.querySelector('.plo-abody'); const key = a.screen + '|' + (a.editId || ''); const keep = prev && root.dataset.key === key ? prev.scrollTop : 0;
    const cosAll = ((host() && host().state.companies) || []).filter((c) => (S.sessions[c.id] && S.sessions[c.id].exp > now()) || S.errors[c.id]);
    const roleText = (c) => { const s = S.sessions[c.id]; return s && s.exp > now() ? s.role : 'no connection'; };
    const picker = cosAll.length > 1 ? `<div class="plo-apick"><label>Airline</label><select data-act="airline">${cosAll.map((c) => `<option value="${esc(c.id)}"${c.id === AC() ? ' selected' : ''}>${esc((S.sessions[c.id] && S.sessions[c.id].company) || c.name || 'Airline')} (${esc(roleText(c))})</option>`).join('')}</select>${S.errors[AC()] ? `<div class="plo-hint">No connection for this airline: ${esc(S.errors[AC()])}</div>` : ''}</div>` : '';
    const pub = showPublish ? `<div class="plo-pubbar"><button type="button" class="pri" data-act="publish" ${a.dirty ? '' : 'disabled'}>${mode === 'local' ? 'Save' : 'Publish'}</button>${editing ? '<button type="button" class="plo-danger" data-act="delRoute">Delete this route</button>' : ''}</div>` : '';
    root.innerHTML = `<div class="plo-ahead"><button type="button" data-act="close">‹ Planner</button><b class="sp" style="text-align:center">${mode === 'staff' ? 'Admin' : 'Airline rules'}</b><span style="width:70px"></span></div>${picker}
      ${a.msg ? `<div class="plo-msg ${/^Could|^Cannot|^Not|failed/i.test(a.msg) ? 'plo-msg-warn' : 'plo-msg-ok'}" style="margin:8px 12px 0"><b>${esc(a.msg)}</b></div>` : ''}
      <div class="plo-abody">${body}</div>${pub}${nav()}`;
    root.dataset.key = key;
    const nb = root.querySelector('.plo-abody'); if (nb && keep) nb.scrollTop = keep;
  }

  function csvOf(rules) {
    const q = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
    return ['Name,Badge,Type,Stops,Plane classes,Class level,Route level'].concat(rules.routes.map((r) => [r.name, r.badge, r.dir === 'one' ? 'Circuit' : 'Multi-Path', r.stops.join(' '), R.classListText(r.cls), r.level, r.dir === 'one' ? r.orderLevel : ''].map(q).join(','))).join('\r\n');
  }
  function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], { type })); const a = document.createElement('a'); a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
  }

  async function publish() {
    const a = A(); const d = a.draft; if (!d || !AC()) return;
    const clean = R.normalizeRules(d); clean.companyId = AC(); clean.updatedAt = new Date().toISOString();
    try {
      if (adminMode() === 'local') await saveLocalRules(AC(), clean);
      else {
        const back = R.normalizeRules(await call(AC(), 'PUT', '/v1/rules', clean));
        const sum = (x) => x.routes.reduce((n, r) => n + (r.legs ? r.legs.length : 0), 0), types = (x) => x.routes.map((r) => r.dir).join();
        if (sum(back) !== sum(clean) || types(back) !== types(clean)) throw new Error('The airline server is out of date: it dropped route legs or types. Ask the server owner to update the server (rebuild with the newest rules.js).');
      }
      S.rules[AC()] = { rules: clean, at: now(), source: adminMode() === 'local' ? 'local' : 'server' };
      a.draft = JSON.parse(JSON.stringify(clean)); a.dirty = false; a.msg = adminMode() === 'local' ? 'Saved on this computer.' : 'Published. Pilots get it within 5 minutes.';
      renderPicker(); applyFreeBlock();
    } catch (e) { a.msg = 'Not published: ' + e.message; }
    renderAdmin();
  }

  function onAdminClick(e) {
    const b = e.target.closest('[data-act]'); if (!b) return;
    const act = b.dataset.act, k = b.dataset.k, v = b.dataset.v; const a = A();
    const d = a.draft || (a.draft = draftRules());
    const route = () => d.routes.find((x) => x.id === a.editId);
    const readFields = () => { const r = route(); if (!r) return; const n = $('plo-e-name'), bd = $('plo-e-badge'); if (n) r.name = n.value.trim().slice(0, 60) || r.name; if (bd) r.badge = bd.value.trim().toUpperCase().slice(0, 4); };
    a.msg = '';
    if (act === 'close') { closeAdmin(); return; }
    if (act === 'nav') { readFields(); a.screen = k; a.editId = null; if (k === 'reports') a.reports = null; if (k === 'team') a.team = null; renderAdmin(); return; }
    if (act === 'edit') { a.editId = k; renderAdmin(); return; }
    if (act === 'backList') { readFields(); const r = route(); if (r) dirty(); a.editId = null; renderAdmin(); return; }
    if (act === 'newRoute') { const id = 'r' + Math.random().toString(36).slice(2, 8); d.routes.push(R.normalizeRules({ routes: [{ id, name: 'New route', badge: '', color: SWATCH[d.routes.length % SWATCH.length], dir: 'one', stops: [], cls: {}, level: 'None', orderLevel: 'None' }] }).routes[0]); a.editId = id; dirty(); renderAdmin(); return; }
    if (act === 'delRoute') { d.routes = d.routes.filter((x) => x.id !== a.editId); a.editId = null; dirty(); renderAdmin(); return; }
    if (act === 'acc') { readFields(); a.openAcc[k] = !a.openAcc[k]; renderAdmin(); return; }
    if (['color', 'dir', 'cls', 'level', 'addStop', 'up', 'down', 'rmStop', 'addLeg', 'addGroup', 'upLeg', 'downLeg', 'rmLeg'].indexOf(act) >= 0) {
      readFields(); const r = route(); if (!r) return; dirty();
      if (act === 'color') r.color = k;
      else if (act === 'dir') { r.dir = k; if (k === 'multi') r.orderLevel = 'None'; }
      else if (act === 'addLeg') { const sel = $('plo-e-leg'); const [code, from, to] = sel && sel.value ? sel.value.split('|') : []; if (code) r.legs.push({ code, from, to }); else a.msg = 'Not added: nothing to add.'; }
      else if (act === 'addGroup') { const have = (x) => r.legs.some((l) => l.code === x.code); ((a.routes && a.routes[AC()]) || []).filter((x) => R.codePrefix(x.code) === k && !have(x)).sort((x, y) => x.code.localeCompare(y.code)).forEach((x) => r.legs.push({ code: x.code, from: x.from, to: x.to })); }
      else if (act === 'rmLeg') r.legs.splice(Number(k), 1);
      else if (act === 'upLeg' || act === 'downLeg') { const i = Number(k), j = act === 'upLeg' ? i - 1 : i + 1; if (j >= 0 && j < r.legs.length) { const t = r.legs[i]; r.legs[i] = r.legs[j]; r.legs[j] = t; } }
      else if (act === 'cls') r.cls[k] = r.cls[k] ? 0 : 1;
      else if (act === 'level') r[k] = v;
      else if (act === 'addStop') { const i = $('plo-e-add'); const s = i ? i.value.trim().toUpperCase() : ''; if (/^[A-Z0-9]{3,5}$/.test(s) && r.stops.indexOf(s) < 0) r.stops.push(s); else a.msg = 'Not added: type a 3 to 5 letter ICAO code that is not in the list yet.'; }
      else { const i = Number(k); if (act === 'rmStop') r.stops.splice(i, 1); else { const j = act === 'up' ? i - 1 : i + 1; if (j >= 0 && j < r.stops.length) { const t = r.stops[i]; r.stops[i] = r.stops[j]; r.stops[j] = t; } } }
      if (['addLeg', 'addGroup', 'upLeg', 'downLeg', 'rmLeg'].indexOf(act) >= 0) { r.stops = R.stopsFromLegs(r.legs); dirty(); }
      renderAdmin(); return;
    }
    if (act === 'nofree') { d.noFree[k] = !d.noFree[k]; dirty(); renderAdmin(); return; }
    if (act === 'publish') { readFields(); publish(); return; }
    if (act === 'exportCsv') { download('company-routes.csv', csvOf(d), 'text/csv'); return; }
    if (act === 'exportJson') { download('airline-rules.json', JSON.stringify(R.normalizeRules(d), null, 2), 'application/json'); return; }
    if (act === 'importJson') { const f = $('plo-e-file'); if (f) f.click(); return; }
    if (act === 'filter') { a.filter = k; renderAdmin(); return; }
    if (act === 'mgr') {
      const p = (a.team || []).find((x) => x.id === k); if (!p) return;
      call(AC(), 'PUT', '/v1/managers', { userId: p.id, name: p.name, manager: !p.manager }).then(() => { p.manager = !p.manager; a.msg = p.manager ? p.name + ' is now a manager.' : p.name + ' is no longer a manager.'; renderAdmin(); }, (er) => { a.msg = 'Could not change: ' + er.message; renderAdmin(); });
      return;
    }
    if (act === 'saveServer') {
      const url = S.server;
      (async () => {
        S.sessions = {}; await kvSet('proSessions', {}); S.rules = {};
        if (url && AC()) { try { await ensureSession(AC(), true); await getRules(AC(), true); a.msg = 'Connected. Signed in as ' + aRole() + '.'; } catch (er) { a.msg = 'Could not connect: ' + er.message; } }
        else a.msg = url ? 'Saved. Pick a company aircraft to test the connection.' : 'Server removed. Rules stay on this computer.';
        a.draft = null; a.dirty = false; renderPicker(); applyFreeBlock(); renderAdminButton(); renderAdmin();
      })();
    }
  }
  function onAdminChange(e) {
    if (e.target && e.target.dataset && e.target.dataset.act === 'airline') {
      const a = A(); a.cid = e.target.value; a.draft = null; a.dirty = false; a.editId = null; a.reports = null; a.team = null; a.routes = null; a.msg = '';
      getRules(a.cid).catch(() => null).then(() => { renderAdminButton(); refreshBadge(); renderAdmin(); });
      return;
    }
    if (e.target && e.target.id === 'plo-e-file') {
      const f = e.target.files && e.target.files[0]; if (!f) return;
      f.text().then((txt) => { const j = JSON.parse(txt); const n = R.normalizeRules(j); A().draft = n; A().dirty = true; A().msg = 'Imported ' + n.routes.length + ' routes. Press ' + (adminMode() === 'local' ? 'Save' : 'Publish') + ' to use them.'; renderAdmin(); }, () => { A().msg = 'Could not read that file.'; renderAdmin(); });
      e.target.value = '';
    }
  }

  /* ---------------------------------------------------------------- styles + wiring (called by planner.js after the panel is built) */
  function addStyle() {
    if ($('plo-beta-style')) return;
    const s = document.createElement('style'); s.id = 'plo-beta-style';
    s.textContent = `
    #plo-panel #plo-admin-btn { border: 2px solid #c9972b; color: #f0c35a; font-weight: 700; }
    #plo-panel #plo-admin { position: absolute; inset: 0; z-index: 30; flex-direction: column; background: var(--plo-bg); }
    #plo-panel .plo-ahead { flex: none; display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-bottom: 1px solid var(--plo-border); }
    #plo-panel .plo-abody { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px; }
    #plo-panel .plo-ahead button, #plo-panel .plo-arow button, #plo-panel .plo-stop2 button { width: auto; margin: 0; }
    #plo-panel .plo-arow { display: flex; align-items: center; gap: 8px; margin: 6px 0; }
    #plo-panel .plo-arow .sp, #plo-panel .plo-acard .sp, #plo-panel .plo-acch .sp { flex: 1; min-width: 0; text-align: left; }
    #plo-panel .plo-arow input { margin: 0; }
    #plo-panel .pri { background: var(--plo-accent); border-color: var(--plo-accent); color: #fff; }
    #plo-panel .leaflet-container { isolation: isolate; z-index: 0; }
    #plo-panel .plo-pubbar { flex: none; display: flex; flex-direction: column; gap: 6px; padding: 8px 12px; border-top: 1px solid var(--plo-border); background: var(--plo-bg); }
    #plo-panel .plo-pubbar button { width: 100%; margin: 0; }
    #plo-panel .plo-apick { flex: none; padding: 8px 12px 0; }
    #plo-panel .plo-apick select { width: 100%; margin: 0; }
    #plo-panel .plo-danger { background: #3a2230; border-color: var(--plo-danger); color: var(--plo-danger); }
    #plo-panel .plo-secure { display: inline-flex; align-items: center; gap: 6px; padding: 3px 10px; border-radius: 999px; background: rgba(46,204,113,.12); border: 1px solid rgba(46,204,113,.5); color: #2ecc71; font-size: 12px; font-weight: 600; }
    #plo-panel .plo-secure i { width: 8px; height: 8px; border-radius: 50%; background: #2ecc71; }
    #plo-panel .plo-acard { box-sizing: border-box; min-width: 0; display: flex; align-items: center; gap: 10px; width: 100%; margin: 0 0 8px; padding: 10px 12px; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; text-align: left; color: var(--plo-text); cursor: pointer; }
    #plo-panel .plo-acard small, #plo-panel .plo-acch small { color: var(--plo-muted); font-weight: 400; }
    #plo-panel .plo-badge2 { flex: none; min-width: 34px; padding: 3px 6px; border-radius: 6px; color: #0b1220; font-weight: 700; font-size: 11px; text-align: center; }
    #plo-panel .plo-lv { flex: none; font-size: 11px; font-weight: 700; }
    #plo-panel .plo-anav { flex: none; display: flex; border-top: 1px solid var(--plo-border); background: #10141b; }
    #plo-panel .plo-anav button { flex: 1; margin: 0; border: 0; border-radius: 0; background: none; color: var(--plo-muted); padding: 10px 4px 12px; font-size: 12px; }
    #plo-panel .plo-anav button.on { color: #fff; box-shadow: inset 0 2px 0 var(--plo-accent); }
    #plo-panel .plo-acc { margin: 0 0 8px; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; }
    #plo-panel .plo-acch { display: flex; align-items: center; width: 100%; margin: 0; padding: 10px 12px; background: none; border: 0; color: var(--plo-text); text-align: left; }
    #plo-panel .plo-accb { padding: 0 12px 12px; }
    #plo-panel .plo-swatches { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 4px; }
    #plo-panel .plo-sw { flex: none; box-sizing: border-box; width: 28px; min-width: 28px; max-width: 28px; height: 28px; min-height: 28px; aspect-ratio: 1; padding: 0; margin: 0; border-radius: 50%; border: 2px solid transparent; }
    #plo-panel .plo-sw.on { border-color: #fff; }
    #plo-panel .plo-stop2 { display: flex; align-items: center; gap: 6px; margin: 4px 0; padding: 4px 8px; background: var(--plo-bg); border: 1px solid var(--plo-border); border-radius: 8px; }
    #plo-panel .plo-stop2 button { padding: 2px 8px; min-height: 28px; }
    #plo-panel .plo-chipb { width: auto; margin: 0; padding: 4px 12px; border-radius: 999px; min-height: 30px; }
    #plo-panel .plo-chipb.on { background: var(--plo-selected); border-color: var(--dc, var(--plo-accent)); color: #fff; }
    #plo-panel .plo-tiles2 { display: flex; gap: 6px; margin-bottom: 10px; }
    #plo-panel .plo-tiles2 .plo-tile { padding: 6px 8px; }`;
    document.documentElement.appendChild(s);
  }

  function wire() {
    addStyle();
    const btn = $('plo-route-btn'), ul = $('plo-route-list');
    if (btn && ul && !btn.dataset.w) {
      btn.dataset.w = '1';
      const close = () => { ul.style.display = 'none'; btn.setAttribute('aria-expanded', 'false'); };
      btn.addEventListener('click', () => { const open = ul.style.display === 'none'; ul.style.display = open ? '' : 'none'; btn.setAttribute('aria-expanded', String(open)); });
      btn.addEventListener('blur', () => setTimeout(close, 150));
      ul.addEventListener('mousedown', (e) => { const li = e.target.closest('li[data-id]'); if (!li) return; e.preventDefault(); S.routeId = li.dataset.id || null; renderPicker(); close(); const h = host(); if (h) h.setStatus(S.routeId ? 'Route Planner will stay on ' + routeChosen().name + '.' : 'Route Planner uses every company route.'); });
    }
    const ab = $('plo-admin-btn'); if (ab && !ab.dataset.w) { ab.dataset.w = '1'; ab.addEventListener('click', openAdmin); }
    const root = $('plo-admin'); if (root && !root.dataset.w) { root.dataset.w = '1'; root.addEventListener('click', onAdminClick); root.addEventListener('change', onAdminChange); }
    renderPicker(); renderAdminButton();
    maybeConsent();
  }

  window.PROFP_BETA = { gate, gateWinner, confirmCancel, destBadges, freeBlocked, filterGraph, routeChosen, record, wire, showPrivacy: () => { S.consentUp = false; showConsent(true); }, _S: S, _ext: ext };
  loadConfig().then(() => { renderAdminButton(); maybeConsent(); if (S.consent) refreshBadge(); });
})();
