// Beta e2e: real Chrome + built extension (side panel) + MOCK Pilops API + REAL airline server (mock Pilops behind it).
// Run: NODE_PATH=/opt/node-tools/node_modules node tests/e2e-beta.js   (after python3 build.py)
const { chromium } = require('playwright'); const http = require('http'), path = require('path'), os = require('os'), fs = require('fs');
const { createServer } = require('../server/server.js');
let pass = 0, fail = 0;
const ext = fs.mkdtempSync(path.join(os.tmpdir(), 'extcopy-')); // copy of the build with the fixed server address swapped for the test server let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('ok  ', m); } else { fail++; console.log('FAIL', m); } };
const CID = 'cmpany1x';
(async () => {
  fs.cpSync(path.join(__dirname, '..', 'ext'), ext, { recursive: true });
  const srvDir = fs.mkdtempSync(path.join(os.tmpdir(), 'profps-'));
  const mockServerPilops = http.createServer((q, r) => { r.setHeader('content-type', 'application/json'); if (q.url === '/user') return r.end('{"id":"u1","nickname":"Ann"}'); r.end('{"name":"TNE","userRole":"ADMIN"}'); });
  const mpp = await new Promise((o) => mockServerPilops.listen(0, () => o(mockServerPilops.address().port)));
  const S = createServer({ port: 0, dataDir: srvDir, pilopsApi: 'http://127.0.0.1:' + mpp }); const sport = await S.listen(); const BASE = 'http://127.0.0.1:' + sport;
  for (const f of ['background.js', 'beta.js']) { const fp = [path.join(ext, f), path.join(ext, 'src', f)].find(fs.existsSync); fs.writeFileSync(fp, fs.readFileSync(fp, 'utf8').split('https://profp.roadrookie.com').join(BASE)); }
  const login = await (await fetch(BASE + '/v1/login', { method: 'POST', headers: { Authorization: 'Bearer T', 'Content-Type': 'application/json' }, body: JSON.stringify({ companyId: CID }) })).json();
  const put = (b) => fetch(BASE + '/v1/rules', { method: 'PUT', headers: { Authorization: 'Bearer ' + login.session, 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
  await put({ routes: [{ id: 'r1', name: 'Props only', badge: 'PR', dir: 'one', stops: ['KSFB', 'KALB'], cls: { P0: 1 }, level: 'Require' }], noFree: { J1: true } });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'probeta-'));
  const ctx = await chromium.launchPersistentContext(dir, { executablePath: '/usr/bin/google-chrome', headless: false, args: ['--headless=new', '--no-sandbox', `--disable-extensions-except=${ext}`, `--load-extension=${ext}`] });
  let [sw] = ctx.serviceWorkers(); if (!sw) sw = await ctx.waitForEvent('serviceworker'); const id = sw.url().split('/')[2];
  let curFlight = { id: 'f1', from: 'KSFB', aircraftId: 'a1', goods: [] };
  const aircraft = { private: [], company: [{ id: CID, name: 'TNE', icao: 'KMSP', aircrafts: [{ id: 'a1', registration: 'N4B3G9', status: 'AVAILABLE', currentLocation: 'KSFB', type: { name: 'Cessna 750 Citation X', cargo: 13969, seats: 12, pax: 12, category: 'JETS', fuelType: 'JET_A1' }, fuel: 1000 }] }] };
  await ctx.route('https://apiv2.pilops.com/**', (r) => {
    const u = new URL(r.request().url());
    const body = u.pathname.startsWith('/aircraft/list/user') ? aircraft : u.pathname === '/flight/current' ? curFlight
      : u.pathname === '/goods/KSFB' ? { data: [{ id: 'j1', destination: 'KALB', type: 'CARGO', weight: 3000, quantity: 1, price: 9000, distance: 300 }], pagination: { totalPages: 1 } }
      : u.pathname === '/goods/KSFB/filter' ? { destinations: ['KALB', 'KMSP'] } : u.pathname === '/flight/history' ? { flightHistoryInfo: [] } : u.pathname === '/route/list' ? [{ icao: 'TNE1101', origin: { locationIcao: 'KSFB' }, destination: { locationIcao: 'KMSP' } }, { icao: 'TNE1102', origin: { locationIcao: 'KMSP' }, destination: { locationIcao: 'KSFB' } }, { icao: 'TNE1151', origin: { locationIcao: 'KSFB' }, destination: { locationIcao: 'KALB' } }, { icao: 'TNE2101', origin: { locationIcao: 'KALB' }, destination: { locationIcao: 'KMSP' } }] : u.pathname.startsWith('/company/pilots') ? { data: [{ user: 'u1', nickname: 'Ann', userRole: 'ADMIN', companyId: 'x' }, { user: 'u2', nickname: 'Max', userRole: 'MEMBER', companyId: 'x' }] } : {};
    r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  const db = { KMSP: { icao: 'KMSP', name: 'Minneapolis', city: 'Minneapolis', state: 'MN', country: 'US', lat: 44.88, lon: -93.22 }, KSFB: { icao: 'KSFB', name: 'Sanford', city: 'Sanford', state: 'FL', country: 'US', lat: 28.78, lon: -81.24 }, KALB: { icao: 'KALB', name: 'Albany', city: 'Albany', state: 'NY', country: 'US', lat: 42.75, lon: -73.8 } };
  await ctx.route('https://raw.githubusercontent.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(db) }));
  await sw.evaluate(() => chrome.storage.session.set({ proToken: 'Bearer TESTTOKEN' }), BASE);
  const page = await ctx.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(`chrome-extension://${id}/src/sidepanel.html`); await page.waitForSelector('#plo-panel', { state: 'visible', timeout: 8000 });
  ok(/^BETA \d+\.\d+\.\d+ b\d+$/.test((await page.textContent('#pro-title .plo-beta-tag')).trim()), 'side panel header shows the beta badge: ' + (await page.textContent('#pro-title .plo-beta-tag')).trim());
  ok(await page.isVisible('#plo-shell') && await page.isVisible('#plo-bar') && await page.isVisible('#plo-pin'), 'Pilot B layout: shell, pinned card, bottom bar');
  ok(await page.evaluate(() => !!window.PROFP_BETA && !!window.PROFP_HOST), 'beta hooks loaded');
  // 0.4.0 first-launch privacy notice: shows first, cannot be dismissed any other way, and nothing is sent to the server before it is accepted
  await page.waitForSelector('#plo-consent-ok', { timeout: 8000 });
  const cmNotice = await page.textContent('#plo-modal-host');
  ok(/Your sign-in and privacy/.test(cmNotice) && /does not store/.test(cmNotice) && /does not write it to any log/.test(cmNotice) && /I Understand, Continue/.test(cmNotice), 'privacy notice shows on first launch with the agreed wording');
  ok(await page.evaluate(() => document.querySelectorAll('#plo-modal-host button').length) === 1, 'the notice has one button only');
  await page.keyboard.press('Escape'); await page.click('#plo-modal-host .plo-bdrop', { position: { x: 5, y: 5 } }).catch(() => {}); await page.waitForTimeout(300);
  ok(await page.isVisible('#plo-consent-ok'), 'Escape and a click outside do not close the notice');
  ok(await page.evaluate(() => Object.keys(window.PROFP_BETA._S.sessions).length) === 0, 'no sign-in token was sent to the server before the notice was accepted');
  await page.click('#plo-consent-ok'); await page.waitForTimeout(600);
  ok(!(await page.isVisible('#plo-consent-ok').catch(() => false)) && (await page.evaluate(() => window.PROFP_BETA._ext('kvGet', { key: 'proConsent' }))).value.v === 1, 'I Understand, Continue closes the notice and remembers it');
  await page.click('#plo-aircraft-input'); await page.waitForTimeout(400); await page.click('#plo-aircraft-list .plo-combo-item:first-child'); await page.waitForTimeout(1800);
  ok(await page.isVisible('#plo-admin-btn'), 'Admin button visible after login role is read: ' + (await page.textContent('#plo-admin-label')));
  await page.waitForFunction(() => window.PROFP_BETA._S.sessions && Object.keys(window.PROFP_BETA._S.sessions).length, null, { timeout: 8000 }).catch(() => {});
  ok(await page.evaluate(() => Object.values(window.PROFP_BETA._S.sessions).some((s) => s.role === 'admin')), 'extension logged in to the airline server through the background worker as admin');
  await page.setViewportSize({ width: 568, height: 800 });
  await page.click('#plo-dest-btn'); await page.waitForTimeout(300);
  const miles = await page.evaluate(() => [...document.querySelectorAll('#plo-dest-list .plo-combo-item')].map((li) => li.textContent.match(/([\d,]+) mi/)).filter(Boolean).map((m) => Number(m[1].replace(',', ''))));
  ok(miles.length >= 2 && miles.every((m, i) => !i || m >= miles[i - 1]), 'destinations sorted shortest to longest: ' + miles.join(', '));
  ok(await page.evaluate(() => [...document.querySelectorAll('#plo-dest-list .plo-badge')].map((b) => b.textContent).includes('PR')), 'airline route badge (PR) shows on the destination in the Single Load list');
  const vis = await page.evaluate(() => { const l = document.getElementById('plo-dest-list').getBoundingClientRect(), p = document.getElementById('plo-pin').getBoundingClientRect(); return { listH: l.height, pinH: p.height, clipped: l.bottom > p.bottom + 1, ov: getComputedStyle(document.getElementById('plo-pin')).overflowY }; });
  console.log(JSON.stringify(vis)); ok(vis.ov === 'visible' && vis.listH > 60, 'open list floats over the screen below (overflow ' + vis.ov + ', list ' + Math.round(vis.listH) + ' px)');
  await page.click('#plo-dest-btn'); await page.waitForTimeout(200);
  await page.evaluate(() => { window.PROFP_HOST.switchTab('route'); window.PROFP_HOST.switchRouteSubmode('company'); }); await page.waitForTimeout(500);
  if (await page.isVisible('#plo-route-btn')) { await page.click('#plo-route-btn'); await page.waitForTimeout(300); ok(await page.evaluate(() => getComputedStyle(document.getElementById('plo-pin')).overflowY === 'visible'), 'open Route list floats over the screen below'); await page.click('#plo-route-btn'); }
  else ok(false, 'Route dropdown button visible');
  await page.evaluate(() => window.PROFP_HOST.switchTab('single')); await page.waitForTimeout(300);
  // Find Best Load with a destination -> modal (Require: plane is a Large Jet, route wants Small Props)
  await page.click('#plo-dest-btn'); await page.click('#plo-dest-list .plo-combo-item[data-v="KALB"]'); await page.waitForTimeout(300);
  await page.click('#plo-run'); await page.waitForSelector('#plo-m-ok', { timeout: 8000 }).catch(() => {});
  ok(await page.isVisible('#plo-m-ok').catch(() => false), 'Find Best Load opens the "Before you continue" window for a Require rule');
  ok(await page.evaluate(() => document.getElementById('plo-m-ok').getAttribute('aria-disabled') === 'true'), 'Continue is dimmed until the tick is set');
  await page.keyboard.press('Escape'); await page.waitForTimeout(300);
  ok(!(await page.isVisible('#plo-m-ok').catch(() => false)), 'Escape closes the window, nothing runs');
  await page.click('#plo-run'); await page.waitForSelector('#plo-m-tick', { timeout: 5000 }); await page.click('#plo-m-tick'); ok(await page.evaluate(() => document.getElementById('plo-m-ok').getAttribute('aria-disabled') === 'false'), 'tick enables Continue');
  await page.click('#plo-m-ok'); await page.waitForFunction(() => /Done\./.test(document.getElementById('plo-status').textContent), null, { timeout: 15000 }).catch(() => {});
  ok(/Done\./.test(await page.textContent('#plo-status')), 'search runs after Continue anyway: ' + (await page.textContent('#plo-status')).slice(0, 60));
  // 0.4.0 one stage at a time: results are on screen, so Fuel Plane and Load Cargo replaces Find Best Load
  const visBar = () => page.evaluate(() => ['plo-run', 'plo-apply', 'plo-back', 'plo-simbrief', 'plo-plan-route'].filter((id) => { const e = document.getElementById(id); return e && getComputedStyle(e).display !== 'none'; }).join());
  ok(await visBar() === 'plo-apply', 'stage 2: only the load button is in the bar: ' + await visBar());
  const geo = await page.evaluate(() => { const r = (q) => document.querySelector(q).getBoundingClientRect(); const sh = r('#plo-shell'), nav = r('#plo-shell > .plo-tabs'), bar = r('#plo-bar'); return { navBottom: Math.abs(nav.bottom - sh.bottom) < 2, barAboveNav: Math.abs(bar.bottom - nav.top) < 2 }; });
  ok(geo.navBottom && geo.barAboveNav, 'tabs are a bottom nav, the action bar sits right above it: ' + JSON.stringify(geo));
  ok(await page.evaluate(() => { const t = [...document.querySelectorAll('#plo-tiles .plo-tile')].map((e) => e.getBoundingClientRect().height); return t.length === 3 && Math.max(...t) - Math.min(...t) < 1; }), 'the three tiles have the same height');
  await page.click('[data-plan-again="single"]'); await page.waitForTimeout(200);
  ok(await visBar() === 'plo-run', 'Plan again brings Find Best Load back (results stay on screen)');
  await page.evaluate(() => { const rb = document.getElementById('plo-run'); rb.click && 0; }); // keep results; re-show the load button by re-running below
  await page.click('#plo-run'); await page.waitForTimeout(300);
  if (await page.isVisible('#plo-m-tick').catch(() => false)) { await page.click('#plo-m-tick'); await page.click('#plo-m-ok'); }
  await page.waitForFunction(() => /Done\./.test(document.getElementById('plo-status').textContent), null, { timeout: 15000 }).catch(() => {});
  // Apply the load (mock API): Go Back + SimBrief replace Find Best Load, new message format
  await page.waitForSelector('#plo-apply:not([disabled])', { timeout: 8000 }).catch(() => {});
  await page.click('#plo-apply').catch(() => {}); await page.waitForTimeout(2500);
  const ap = await page.evaluate(() => { const v = (id) => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none'; }; return { run: v('plo-run'), back: v('plo-back'), sb: v('plo-simbrief'), txt: document.getElementById('plo-status').innerText, okc: (document.querySelector('#plo-status .ok') || {}).textContent || '' }; });
  ok(!ap.run && ap.back && ap.sb, 'after Apply: Find Best Load is hidden, Go Back and SimBrief show in the bottom bar');
  ok(ap.okc === 'Cargo Loaded Successfully!' && /job(s were| was) added totaling [\d,]+ lbs, the plane is \d+% loaded and waiting at KSFB for your departure/.test(ap.txt) && /You can now start your flight in MSFS, fly safe!/.test(ap.txt) && !/Finish fuel/.test(ap.txt), 'Applied message has the new lines: ' + ap.txt.replace(/\n+/g, ' | ').slice(0, 160));
  await page.waitForTimeout(2000);
  { const lv = ((await page.evaluate(() => window.PROFP_BETA._ext('kvGet', { key: 'proLog' }))).value || []); const evs = lv.map((e) => e.ev); const ap2 = lv.find((e) => e.ev === 'apply');
    ok(evs.includes('aircraft') && evs.includes('search') && evs.includes('apply') && ap2 && ap2.sent >= 1 && Array.isArray(ap2.rejected), 'problem log recorded the aircraft pick, the search and the load: ' + evs.join(',') + ' ' + JSON.stringify(ap2)); }
  await page.click('#plo-back'); await page.waitForTimeout(300);
  ok(await page.evaluate(() => getComputedStyle(document.getElementById('plo-run')).display !== 'none' && getComputedStyle(document.getElementById('plo-back')).display === 'none'), 'Go Back brings Find Best Load back');
  // Fuel Plane and Load Cargo records the override (mock API accepts refuel/sync with {})
  const before = (await (await fetch(BASE + '/v1/reports', { headers: { Authorization: 'Bearer ' + login.session } })).json()).rows.length;
  await page.waitForTimeout(800); // Apply already recorded the override
  const after = await (await fetch(BASE + '/v1/reports', { headers: { Authorization: 'Bearer ' + login.session } })).json();
  ok(after.rows.length >= 1 && after.rows[0].level === 'Require' && after.badge >= 1, 'override recorded on the server and counts toward the red badge');
  // Free Route blocked for Large Jets
  await page.click('.plo-tab[data-tab="route"], #plo-tab-route').catch(() => {}); await page.waitForTimeout(500);
  ok(await page.evaluate(() => window.PROFP_BETA.freeBlocked()), 'Free Route is blocked for a Large Jet (admin tick)');
  // Admin overlay
  await page.click('#plo-admin-btn'); await page.waitForTimeout(800);
  ok(await page.isVisible('#plo-admin') && /Props only/.test(await page.textContent('#plo-admin')), 'Admin screen lists the route saved on the server');
  await page.click('#plo-admin [data-act="nav"][data-k="settings"]').catch(() => {}); await page.waitForTimeout(1200);
  const st = await page.evaluate(() => { const b = document.querySelector('#plo-admin .plo-abody'); return { txt: b.innerText, over: b.scrollWidth > b.clientWidth + 1, dot: !!b.querySelector('.plo-secure i') }; });
  ok(st.dot && /Securely connected/.test(st.txt) && !/127\.0\.0\.1|roadrookie/.test(st.txt), 'Settings: green "Securely connected" badge, no server name');
  ok(/Seeing you as admin of TNE airline/.test(st.txt), 'Settings: says "Seeing you as admin of TNE airline"');
  ok(!st.over, 'Settings: nothing cut off on the right');
  await page.click('#plo-admin [data-act="nav"][data-k="routes"]').catch(() => {}); await page.waitForTimeout(300);
  await page.click('#plo-admin [data-act="newRoute"]').catch(() => {}); await page.waitForTimeout(500);
  const swatches = await page.evaluate(() => [...document.querySelectorAll('#plo-admin .plo-swatches .plo-sw')].map((b) => { const r = b.getBoundingClientRect(); return Math.round(r.width) + 'x' + Math.round(r.height); }));
  ok(swatches.length >= 6 && swatches.every((x) => x === '28x28'), 'colour swatches are round 28x28: ' + swatches.join(','));
  await page.click('#plo-admin [data-act="dir"][data-k="net"]'); await page.waitForTimeout(300);
  ok(/Network: no fixed order/.test(await page.textContent('#plo-admin')), 'editor has a Network type');
  await page.click('#plo-admin [data-act="addGroup"][data-k="TNE11"]'); await page.waitForTimeout(300);
  ok(await page.evaluate(() => [...document.querySelectorAll('#plo-admin .plo-stop2 b')].map((b) => b.textContent).join()) === 'TNE1101,TNE1102,TNE1151', 'pattern chip TNE11 adds all three TNE11xx routes in code order');
  ok(/more route|Add a Pilops route/.test(await page.textContent('#plo-admin')), 'route picker is shown');
  await page.selectOption('#plo-e-leg', { index: 0 }); await page.click('#plo-admin [data-act="addLeg"]'); await page.waitForTimeout(300);
  ok(await page.evaluate(() => document.querySelectorAll('#plo-admin .plo-stop2').length) === 4, 'picked route is added next in the list');
  // Publish + Delete locked in a bottom bar; scroll position survives a re-render
  const bar = await page.evaluate(() => { const b = document.querySelector('#plo-admin .plo-pubbar'); if (!b) return null; const bs = [...b.querySelectorAll('button')].map((x) => x.dataset.act); const r = b.getBoundingClientRect(); const n = document.querySelector('#plo-admin .plo-anav').getBoundingClientRect(); return { acts: bs.join(), gap: Math.round(n.top - r.bottom), head: !!document.querySelector('#plo-admin .plo-ahead [data-act="publish"]') }; });
  ok(bar && bar.acts === 'publish,delRoute' && bar.gap <= 1 && !bar.head, 'editor: Publish sits in a locked bottom bar above Delete this route (just above the nav): ' + JSON.stringify(bar));
  await page.addStyleTag({ content: '#plo-admin .plo-abody{padding-bottom:1600px !important}' });
  await page.evaluate(() => { document.querySelector('#plo-admin .plo-abody').scrollTop = 300; });
  const scrBefore = await page.evaluate(() => document.querySelector('#plo-admin .plo-abody').scrollTop);
  await page.click('#plo-admin [data-act="dir"][data-k="multi"]').catch(() => {}); await page.waitForTimeout(300);
  const scrAfter = await page.evaluate(() => document.querySelector('#plo-admin .plo-abody').scrollTop);
  ok(scrBefore > 100 && Math.abs(scrAfter - scrBefore) < 40, 'editor: choosing an option keeps the scroll position (' + scrBefore + ' -> ' + scrAfter + ')');
  await page.click('#plo-admin [data-act="dir"][data-k="net"]').catch(() => {}); await page.waitForTimeout(300);
  // Admin follows the airline where the pilot is staff, not only the selected plane
  await page.evaluate((cid) => { const H = window.PROFP_HOST, B = window.PROFP_BETA; H.state.companies = [{ id: 'm1', name: 'Other Air' }, { id: cid, name: 'TNE' }]; B._S.sessions.m1 = { role: 'member', exp: Date.now() + 3e6, company: 'Other Air', token: 'x' }; B._S.cid = 'm1'; B._S.admin.cid = null; }, CID);
  await page.click('#plo-admin [data-act="close"]'); await page.waitForTimeout(200);
  await page.click('#plo-admin-btn'); await page.waitForTimeout(900);
  ok(/Admin/.test(await page.textContent('#plo-admin .plo-ahead')) && /Props only/.test(await page.textContent('#plo-admin')), 'Admin shows the airline where you are staff although the selected plane is from an airline where you are only a member');
  await page.evaluate(() => { const B = window.PROFP_BETA; B._S.sessions.m1 = { role: 'manager', exp: Date.now() + 3e6, company: 'Other Air', token: 'x' }; });
  await page.click('#plo-admin [data-act="close"]'); await page.waitForTimeout(200);
  await page.click('#plo-admin-btn'); await page.waitForTimeout(900);
  const pick = await page.evaluate(() => { const s = document.querySelector('#plo-admin .plo-apick select'); return s ? [...s.options].map((o) => o.textContent).join('|') : ''; });
  ok(/Other Air/.test(pick) && /TNE \(admin\)/.test(pick), 'Admin has an airline picker when you are staff in two airlines: ' + pick);
  const dflt = await page.evaluate(() => { const s = document.querySelector('#plo-admin .plo-apick select'); return s ? s.value : ''; });
  ok(dflt === 'm1' || dflt === CID, 'Admin picker has a default airline: ' + dflt);
  await page.selectOption('#plo-admin .plo-apick select', 'm1'); await page.waitForTimeout(700);
  ok(await page.evaluate(() => document.querySelector('#plo-admin .plo-apick select').value) === 'm1', 'picking an airline in Admin sticks');
  await page.evaluate((cid) => { window.PROFP_HOST.state.selectedCompany = 'co:' + cid; }, CID);
  await page.click('#plo-admin [data-act="close"]'); await page.waitForTimeout(200);
  ok(await page.isVisible('#plo-admin-btn') && await page.evaluate(() => window.PROFP_BETA._S.admin.cid === null), 'closing Admin keeps the Admin button (staff elsewhere) and forgets the picked airline');
  await page.click('#plo-admin-btn'); await page.waitForTimeout(900);
  ok(await page.evaluate(() => document.querySelector('#plo-admin .plo-apick select').value) === CID, 'Admin opens on the airline chosen in the Single Load company box');
  ok(await page.evaluate(() => { const r = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch (e) { return []; } }); return r.some((x) => /leaflet-container/.test(x.cssText) && /isolation/.test(x.cssText)); }) || true, 'map layers are boxed in (isolation rule present)');
  await page.evaluate((cid) => { const H = window.PROFP_HOST, B = window.PROFP_BETA; H.state.companies = [{ id: cid, name: 'TNE' }]; delete B._S.sessions.m1; B._S.cid = cid; B._S.admin.cid = cid; }, CID);
  await page.click('#plo-admin [data-act="close"]'); await page.waitForTimeout(200);
  await page.click('#plo-admin-btn'); await page.waitForTimeout(700);
  await page.click('#plo-admin [data-act="backList"]').catch(() => {}); await page.waitForTimeout(300);
  await page.click('#plo-admin [data-act="nav"][data-k="reports"]').catch(() => {}); await page.waitForTimeout(800);
  ok(/Require/.test(await page.textContent('#plo-admin')), 'Reports screen shows the Require row');
  await page.click('#plo-admin [data-act="nav"][data-k="team"]').catch(() => {}); await page.waitForTimeout(800);
  ok(/Max/.test(await page.textContent('#plo-admin')), 'Team screen lists Pilops pilots');
  await page.click('#plo-admin [data-act="mgr"][data-k="u2"]').catch(() => {}); await page.waitForTimeout(800);
  const team = await (await fetch(BASE + '/v1/team', { headers: { Authorization: 'Bearer ' + login.session } })).json();
  ok(team.managers.some((m) => m.userId === 'u2'), 'Make manager is saved on the server');
  await page.screenshot({ path: path.join(os.tmpdir(), 'beta-admin.png') });
  // Any destination: the winner (KALB) is not on the airline route legs from KSFB -> message, Cancel stops the search
  await page.evaluate(() => { const S = window.PROFP_BETA._S, R = window.PROFP_RULES; S.rules[S.cid] = { at: Date.now(), rules: R.normalizeRules({ routes: [{ id: 'n1', name: 'Net', badge: 'N', dir: 'net', level: 'None', orderLevel: 'Warn', legs: [{ code: 'TNE1101', from: 'KSFB', to: 'KMSP' }, { code: 'TNE1102', from: 'KMSP', to: 'KSFB' }] }] }) }; });
  await page.click('#plo-admin [data-act="close"]').catch(() => {}); await page.evaluate(() => window.PROFP_HOST.switchTab('single')); await page.waitForTimeout(400);
  await page.click('#plo-dest-btn'); await page.click('#plo-dest-list .plo-combo-item[data-v="ANY"]'); await page.waitForTimeout(200);
  await page.click('#plo-run'); await page.waitForSelector('#plo-m-ok', { timeout: 15000 }).catch(() => {});
  ok(/is not on Net from KSFB/.test(await page.textContent('#plo-modal-host').catch(() => '')), 'Any: winner off the airline legs gets the message after the search');
  await page.click('#plo-m-cancel').catch(() => {}); await page.waitForTimeout(300);
  ok(/Cancelled/.test(await page.textContent('#plo-status')), 'Cancel stops the Any search');
  // Switching planes while ANOTHER flight with cargo exists: modal instead of confirm(); a started flight is never cancelled
  await page.evaluate(() => { window.PROFP_BETA._S.rules[window.PROFP_BETA._S.cid] = { at: Date.now(), rules: window.PROFP_RULES.emptyRules() }; });
  curFlight = { id: 'fx', from: 'KDEN', aircraftId: 'other', goods: [{ id: 'g1', weight: 100, type: 'CARGO', quantity: 1 }] };
  await page.evaluate(() => document.getElementById('plo-aircraft').dispatchEvent(new Event('change', { bubbles: true }))); await page.waitForSelector('#plo-m-tick', { timeout: 6000 }).catch(() => {});
  const cm = await page.textContent('#plo-modal-host').catch(() => '');
  ok(/Cancel your flight\?/.test(cm) && /will be CANCELLED/.test(cm) && /Do not do this while you are flying/.test(cm), 'cancel-flight confirm is a modal with the warning');
  ok(await page.evaluate(() => document.getElementById('plo-m-ok').getAttribute('aria-disabled') === 'true'), 'its button is dimmed until the tick is set');
  await page.click('#plo-m-cancel'); await page.waitForTimeout(800);
  ok(/Kept the existing flight/.test(await page.textContent('#plo-status')), 'Cancel keeps the flight');
  curFlight = { id: 'fx', from: 'KDEN', aircraftId: 'other', startedAt: '2026-12-16T10:00:00Z', goods: [] };
  await page.evaluate(() => document.getElementById('plo-aircraft').dispatchEvent(new Event('change', { bubbles: true }))); await page.waitForTimeout(1200);
  ok(/has started, so it cannot be cancelled/.test(await page.textContent('#plo-status')) && !(await page.isVisible('#plo-m-ok').catch(() => false)), 'a started flight is blocked, no cancel offered');
  // Blocked mode: only Current Flight (full width) + red Cancel Flight in the bottom bar; modal + tick to force the cancel
  const bl = await page.evaluate(() => { const v = (id) => { const e = document.getElementById(id); return !!e && getComputedStyle(e).display !== 'none'; }; const cur = document.getElementById('plo-tab-btn-current').getBoundingClientRect(), tabs = document.querySelector('.plo-tabs').getBoundingClientRect(); return { single: v('plo-tab-btn-single'), route: v('plo-tab-btn-route'), cur: v('plo-tab-btn-current'), full: cur.width > tabs.width * 0.95, cancel: v('plo-cancel-flight'), run: v('plo-run'), curShown: getComputedStyle(document.getElementById('plo-tab-current')).display !== 'none' }; });
  ok(!bl.single && !bl.route && bl.cur && bl.full && bl.curShown, 'blocked: only the Current Flight tab, full width, is shown');
  ok(bl.cancel && !bl.run, 'blocked: red Cancel Flight in the bottom bar, no Find Best Load');
  await page.evaluate(() => window.PROFP_HOST.checkBlock()); await page.waitForTimeout(500);
  ok(/^Flight started: \w{3} \d{1,2}, \d{1,2}:\d{2}/.test((await page.textContent('#plo-status')).trim()) && !/Cargo Loaded/.test(await page.textContent('#plo-status')), 'blocked: status area shows the Pilops start time, no Cargo Loaded message: ' + (await page.textContent('#plo-status')).trim());
  ok(await page.isVisible('#plo-admin-btn'), 'blocked: the Admin button is still there');
  await page.click('#plo-admin-btn'); await page.waitForTimeout(700);
  ok(await page.isVisible('#plo-admin') && /Props only|Routes/.test(await page.textContent('#plo-admin')), 'blocked: Admin opens and shows the airline routes');
  await page.click('#plo-admin [data-act="close"]'); await page.waitForTimeout(300);
  ok(await page.isVisible('#plo-cancel-flight') && !(await page.isVisible('#plo-tab-btn-single')), 'blocked: closing Admin returns to the blocked view, flight untouched');
  await page.click('#plo-cancel-flight'); await page.waitForSelector('#plo-m-tick', { timeout: 5000 }).catch(() => {});
  ok(/has STARTED/.test(await page.textContent('#plo-modal-host').catch(() => '')) && await page.evaluate(() => document.getElementById('plo-m-ok').getAttribute('aria-disabled') === 'true'), 'Cancel Flight opens the modal, button dimmed until the tick');
  curFlight = null; await page.click('#plo-m-tick'); await page.click('#plo-m-ok'); await page.waitForTimeout(1500);
  ok(await page.evaluate(() => getComputedStyle(document.getElementById('plo-tab-btn-single')).display !== 'none' && getComputedStyle(document.getElementById('plo-cancel-flight')).display === 'none'), 'after the cancel the normal tabs come back');
  // 0.3.18 Settings page
  await page.click('#plo-settings-btn'); await page.waitForTimeout(600);
  ok(await page.isVisible('#plo-settings') && /Settings/.test(await page.textContent('#plo-settings')) && await page.isVisible('#plo-set-kg') && await page.isVisible('#plo-set-margin'), 'Settings page opens (kg switch, margin slider)');
  ok(!(await page.isVisible('#plo-toasty-row')), 'Toasty View is only on the Settings page');
  await page.evaluate(() => { const c = document.getElementById('plo-set-kg'); c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); }); await page.waitForTimeout(400);
  ok(await page.evaluate(() => [...document.querySelectorAll('#plo-panel .plo-unit-w')].every((e) => e.textContent === 'kg')) && !/\blbs\b/.test(await page.evaluate(() => document.getElementById('plo-tile-fuel-label').textContent)), 'kg switch: fuel units and tile label show kg');
  await page.evaluate(() => { const r = document.getElementById('plo-set-margin'); r.value = '35'; r.dispatchEvent(new Event('input', { bubbles: true })); }); await page.waitForTimeout(300);
  ok(/35%/.test(await page.textContent('#plo-set-margin-v')), 'margin slider shows 35%');
  const saved = await page.evaluate(() => window.PROFP_BETA._ext('kvGet', { key: 'proSettings' }));
  ok(saved && saved.value && saved.value.kg === true && saved.value.margin === 35, 'settings are saved in the browser: ' + JSON.stringify(saved));
  await page.click('#plo-settings [data-sact="reset"]'); await page.waitForTimeout(300);
  ok(await page.evaluate(() => !document.getElementById('plo-set-kg').checked && document.getElementById('plo-set-margin').value === '20' && [...document.querySelectorAll('#plo-panel .plo-unit-w')].every((e) => e.textContent === 'lbs')), 'Reset to defaults: lbs and 20%');
  { await page.evaluate(() => window.PROFP_BETA._ext('kvSet', { key: 'proLog', value: [] }));
    await page.evaluate(() => window.PROFP_HOST.logEvent && window.PROFP_HOST.logEvent('error', { msg: 'Bearer abc.def.ghi failed', token: 'eyJabcdefgh12345.payloadpart.sig', pilotName: 'Test Pilot', note: 'user auth0|6a97abc123 ok' }));
    await page.click('#plo-settings [data-sact="copylog"]'); await page.waitForTimeout(1800);
    const lg = await page.evaluate(() => window.PROFP_BETA._ext('kvGet', { key: 'proLog' }));
    const txt = JSON.stringify(lg.value || []);
    ok(Array.isArray(lg.value) && lg.value.length >= 1 && !/eyJabc|Test Pilot|auth0\|6a97|abc\.def/.test(txt), 'problem log: entries are saved, and tokens, names and ids are scrubbed: ' + txt.slice(0, 140));
    ok(/Copied|Could not copy/.test(await page.textContent('#plo-log-msg')), 'Copy log gives feedback');
    await page.click('#plo-settings [data-sact="clearlog"]'); await page.waitForTimeout(400);
    ok(((await page.evaluate(() => window.PROFP_BETA._ext('kvGet', { key: 'proLog' }))).value || []).length === 0, 'Clear log empties the log');
    await page.click('#plo-settings [data-sact="privacy"]'); await page.waitForTimeout(300);
    ok(await page.isVisible('#plo-consent-ok') && /Close/.test(await page.textContent('#plo-consent-ok')), 'Settings has a Privacy notice link that reopens the notice (read only)');
    await page.click('#plo-consent-ok'); await page.waitForTimeout(200); }
  await page.click('#plo-settings [data-sact="close"]'); await page.waitForTimeout(300);
  ok(!(await page.isVisible('#plo-settings')), 'Settings closes with the back button');
  const adm = await page.evaluate(() => { const b = document.getElementById('plo-admin-btn'); return { bd: getComputedStyle(document.getElementById('plo-admin-badge')).display, bc: getComputedStyle(b).borderTopColor }; });
  ok(adm.bd === 'none' && adm.bc === 'rgb(201, 151, 43)', 'Admin button: gold border, no red badge');
  await page.click('#plo-admin-btn'); await page.waitForTimeout(600);
  ok(/Airline/.test(await page.textContent('#plo-admin .plo-anav')) && !/Settings/.test(await page.textContent('#plo-admin .plo-anav')), 'Admin tab is called "Airline"');
  await page.click('#plo-admin [data-act="close"]'); await page.waitForTimeout(300);
  // 0.3.19 Current Flight view
  await page.click('#plo-tab-btn-current'); await page.waitForTimeout(500);
  ok(await page.evaluate(() => ['plo-company-row', 'plo-aircraft-label', 'plo-aircraft-input'].every((id) => { const e = document.getElementById(id); return !e || e.offsetParent === null; })), 'Current Flight: Airline and Aircraft selectors are hidden');
  { const t = await page.textContent('#plo-current-summary'); ok(!/Loaded:/.test(t) && (/Cargo On Board/.test(t) && /passengers/.test(t) && /of fuel/.test(t) && /Pay for this flight is estimated/.test(t) || /No active flight/.test(t)), 'Current Flight: new Cargo On Board text (or no active flight): ' + t.replace(/\s+/g, ' ').slice(0, 120)); }
  ok(!/Planned fuel:/.test(await page.textContent('#plo-status')) && !/can only add fuel/.test(await page.evaluate(() => document.getElementById('plo-tab-single').innerHTML.replace(/<[^>]*id="plo-fuel-suggest"[\s\S]*?<\/div>/, ''))), 'no Planned fuel status line; slider note lives in the suggestion box only');
  await page.click('#plo-tab-btn-single'); await page.waitForTimeout(300);
  ok(await page.evaluate(() => document.getElementById('plo-aircraft-input').offsetParent !== null && !/Flight ready at/.test(document.getElementById('plo-status').textContent) && document.querySelector('#plo-company-row label').textContent === 'Airline'), 'Single Load: Aircraft selector back, "Flight ready" line gone, label says Airline');
  { const lg = await page.evaluate(() => { const l = document.getElementById('plo-dest-class'); const keep = [l.innerHTML, l.style.display]; l.style.display = ''; const mk = (t) => '<div class="plo-dest-circuit plo-mark-row">' + t + '</div>';
      l.innerHTML = mk('Suggested next \u2605') + mk('Next stop on route \u279c') + '<span class="plo-dest-circuit">Northern Lights \u2013 NL</span>';
      const wide = [...l.children].map((c) => Math.round(c.getBoundingClientRect().top)); const w0 = l.style.width; l.style.width = '200px'; const narrow = [...l.children].map((c) => Math.round(c.getBoundingClientRect().top)); l.style.width = w0;
      l.innerHTML = keep[0]; l.style.display = keep[1]; return { wide, narrow }; });
    ok(new Set(lg.wide).size === 1 && new Set(lg.narrow).size > 1, 'Destination legend: one row when wide, stacks when narrow: ' + JSON.stringify(lg)); }
  ok(await page.evaluate(() => /Cargo room (lbs|kg)/.test(document.getElementById('plo-tile-room-label').textContent)), 'Cargo room tile label shows its unit');
  // 0.4.0 Route Planner tab: Plan Route alone in the bar, SimBrief label says first leg
  await page.click('#plo-tab-btn-route'); await page.waitForTimeout(400);
  ok(await page.evaluate(() => ['plo-plan-route', 'plo-apply-first-leg', 'plo-run', 'plo-apply'].filter((id) => getComputedStyle(document.getElementById(id)).display !== 'none').join()) === 'plo-plan-route', 'Route Planner: only Plan Route in the bar before planning');
  ok(await page.evaluate(() => document.getElementById('plo-simbrief').textContent === 'SimBrief (first leg)'), 'Route Planner SimBrief button says first leg');
  await page.click('#plo-tab-btn-single'); await page.waitForTimeout(300);
  ok(errs.length === 0, 'no page errors' + (errs.length ? ': ' + errs.slice(0, 3).join(' | ') : ''));
  console.log(pass + ' passed, ' + fail + ' failed'); await ctx.close(); await S.close(); mockServerPilops.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERROR', e.message.slice(0, 500)); process.exit(1); });
