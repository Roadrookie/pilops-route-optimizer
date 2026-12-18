// PRO Flight Planner: small unit checks on planner.js (pure functions + safety greps).
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'planner.js'), 'utf8');
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('ok  ', m); } else { fail++; console.log('FAIL', m); } };
const grab = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); if (i < 0 || j < 0) throw new Error('marker ' + a); return src.slice(i, j); };
const { linreg, flatAvg } = new Function(grab('  function linreg(points)', '  async function fitBurnModels') + '; return { linreg, flatAvg };')();
ok(linreg([[100, 5], [100, 6], [100, 7]]) === null, 'R1: same distance everywhere -> linreg returns null (no NaN)');
const l = linreg([[100, 10], [200, 20], [300, 30]]); ok(Math.abs(l.b - 0.1) < 1e-9 && Math.abs(l.a) < 1e-9, 'R1: normal data still fits a line');
ok(flatAvg([[0, 0]]) === 0 && flatAvg([]) === 0, 'R1: flatAvg never returns NaN');
const { trimToCapacity } = new Function(grab('  function trimToCapacity', '  const loadPct') + '; return { trimToCapacity };')();
const jobs = [{ id: 'a', weight: 600, price: 100 }, { id: 'b', weight: 600, price: 900 }];
const t = trimToCapacity(jobs, 0, 500, 1200);
ok(t.kept.length === 1 && t.kept[0].id === 'b' && t.dropped[0].id === 'a', '100% guard drops the lowest value-per-lb job');
ok(!/\$\{g\.destination\}/.test(src.replace(/escHtml\(g\.destination\)/g, '')), 'S1: no raw ${g.destination} in HTML');
ok(!/<option value="co:\$\{c\.id\}">\$\{c\.name\}/.test(src), 'S1: company names are escaped');
ok(!/POST', `\/flight\/\$\{flightId\}\/cancel/.test(src) && !src.includes('/cancel`'), 'R7: guessed cancel endpoint removed');
ok(!/localStorage\.(get|set)Item\(AIRPORT_DB_CACHE_KEY/.test(src), 'R2: airport file no longer stored in pilops.com localStorage');
ok(/MEM_SCALE/.test(src) && /deviceMemory/.test(src), 'P4: memory budget scales with device memory');
const { fmtMoney } = new Function(grab('  function fmtMoney', '  function fmtNum') + '; return { fmtMoney };')();
ok(fmtMoney(225869.3) === 'P$ 225,869.30' && fmtMoney(10) === 'P$ 10.00' && fmtMoney(9757.05) === 'P$ 9,757.05', 'money always shows 2 decimals: ' + fmtMoney(225869.3));

const { dropShortcuts } = new Function(grab('  function dropShortcuts', '  const preferHopOn') + '; return { dropShortcuts };')();
const E = (f, to) => ({ from: f, to });
const hop = dropShortcuts([E('A', 'B'), E('A', 'C'), E('B', 'C')]).map((e) => e.from + e.to).join();
ok(hop === 'AB,BC', 'Prefer hopping: A->B, A->C, B->C drops the direct A->C (' + hop + ')');
ok(dropShortcuts([E('A', 'C'), E('C', 'A')]).length === 2, 'Prefer hopping: no middle stop = nothing dropped');
ok(dropShortcuts([E('A', 'B'), E('B', 'A'), E('A', 'C')]).length === 3, 'Prefer hopping: a return leg is not treated as a shortcut');
ok(/plo-prefer-hop/.test(src) && /'plo-next-stop-only', 'plo-prefer-hop'/.test(src), 'Prefer hopping box exists, next to Next stop only, and is remembered between panels');

const mkCT = (v) => new Function('document', grab('  const cargoTypeValue', '  async function fetchAllGoods(') + '; return byCargoType;')({ getElementById: (id) => (id === 'plo-cargo-type' ? { value: v } : null) });
const jl = [{ type: 'PASSENGER' }, { type: 'CARGO' }, { type: 'PASSENGER' }];
ok(mkCT('all')(jl).length === 3 && mkCT('pax')(jl).length === 2 && mkCT('cargo')(jl).length === 1 && mkCT('cargo')(jl)[0].type === 'CARGO', 'Cargo type: all=3, passengers only=2, cargo only=1');
ok(/plo-rt-cargo-type/.test(src) && /VALUES = \['plo-cargo-type', 'plo-rt-cargo-type'/.test(src), 'Cargo type: select on both tabs, remembered between panels');

// page-size fallback: 1000 returns too few -> 100 works
(async () => {
  const code = grab('  const GOODS_PAGE_LIMITS', '  /* ====') ;
  const mk = (behaviour) => { const asked = [];
    const Api = { goodsPage: async (icao, f, page, limit) => { asked.push(limit); return behaviour(page, limit); } };
    const win = {}; const con = { info() {}, warn() {} };
    return { asked, run: new Function('Api', 'window', 'console', 'document', code.slice(0, code.indexOf('  /* ===')) + '; return { fetchAllGoods, fetchAllGoodsCached };')(Api, win, con, { getElementById: () => null }) }; };
  const R = (m) => m.run;
  const rows = (n, o = 0) => Array.from({ length: n }, (_, i) => ({ id: 'j' + (o + i), destination: 'KBOS' }));
  let m = mk((page, limit) => { if (limit === 1000 && false) throw new Error('GET /goods -> 400: limit too large'); return { data: rows(limit === 1000 ? 50 : (page === 3 ? 50 : 100), (page - 1) * 100), pagination: { total: 250, totalPages: limit === 1000 ? 1 : 3 } }; });
  let all = await m.run.fetchAllGoods('KSFB', 'f', 'ANY');
  ok(all.length === 250 && m.asked.includes(1000) && m.asked.includes(100), 'page-size fallback 1000 (too few jobs) -> 100 gets all 250 jobs: asked ' + m.asked.join('/'));
  m = mk((page, limit) => ({ data: rows(300), pagination: { total: 300, totalPages: 1 } }));
  all = await m.run.fetchAllGoods('KSFB', 'f', 'ANY');
  ok(all.length === 300 && m.asked.length === 1 && m.asked[0] === 1000, 'normal case: one request at 1000');
  m = mk((page, limit) => ({ data: rows(30), pagination: { total: 30, totalPages: 1 } }));
  await m.run.fetchAllGoodsCached('KSFB', 'f1', 'ANY'); await m.run.fetchAllGoodsCached('KSFB', 'f1', 'ANY');
  ok(m.asked.length === 1, 'job cache: second plan within 2 min reuses the download (requests: ' + m.asked.length + ')');
  const [x, y] = await Promise.all([m.run.fetchAllGoodsCached('KDEN', 'f1', 'ANY'), m.run.fetchAllGoodsCached('KDEN', 'f1', 'ANY')]);
  ok(m.asked.length === 2 && x.length === 30 && y.length === 30, 'job cache: two plans asking at the same time share one running download');
  await m.run.fetchAllGoodsCached('KSFB', 'f2', 'ANY');
  ok(m.asked.length === 3, 'job cache: a different flight downloads again');
  // 2.11.0: Route Planner fuel suggestion after planning
  {
    const code3 = grab('  function showRouteFuelSuggestion', '  async function planFreeRoute');
    const box = { className: '', innerHTML: '', textContent: '' };
    const calls3 = [];
    const mk3 = (touched) => new Function('document', 'state', 'fuelLimits', 'plannedFuelFor', 'setFuelUiValue', 'storePlannedFuel', 'escHtml', 'fmtNum', 'fuelMarginX', 'renderFuelSuggestion',
      code3.replace(/\n  async function planFreeRoute[\s\S]*$/, '') + '; return showRouteFuelSuggestion;')(
      { getElementById: () => box }, { fuelTouched: touched }, () => ({ min: 1000, max: 6000 }), () => 1000,
      (v) => calls3.push(['set', v]), () => calls3.push(['store']), (x) => x, (n) => String(n), () => 1.2,
      (id, lbs, basis) => { box.className = 'plo-msg'; box.innerHTML = 'Suggested fuel: ' + lbs + ' lbs ' + basis; });
    const it = { stops: [{ departEdge: { distance: 500, to: 'KDEN' } }] };
    mk3(false)(it, { fuelA: 200, fuelB: 2 }, {}); // burn 1200 -> +20% = 1440
    ok(calls3[0] && calls3[0][0] === 'set' && calls3[0][1] === 1440 && /Suggested fuel: 1440 lbs/.test(box.innerHTML) && box.className === 'plo-msg', '2.11.0: Route Planner suggests the first leg burn +20% and sets the slider: ' + JSON.stringify(calls3[0]));
    calls3.length = 0;
    mk3(true)(it, { fuelA: 200, fuelB: 2 }, {});
    ok(calls3.length === 0 && /kept/.test(box.innerHTML), '2.11.0: a fuel level the pilot set is kept (slider not overwritten)');
    mk3(false)({ stops: [{ departEdge: { distance: 5000, to: 'KDEN' } }] }, { fuelA: 0, fuelB: 2 }, {});
    ok(calls3.filter((c) => c[0] === 'set').pop()[1] === 6000 && /Limited to 6000/.test(box.innerHTML), '2.11.0: the suggestion is limited to what the aircraft can hold');
  }
  // 2.16.0: each destination gets its own room (fuel differs per trip)
  {
    const codeB = grab('  async function findBestSingleDestinationLoad', '  // Returns a small handle');
    const optimizeLoad = async (items, room) => { const ids = []; let w = 0, v = 0; items.slice().sort((x, y) => y.price - x.price).forEach((it) => { if (w + it.weight <= room) { w += it.weight; v += it.price; ids.push(it.id); } }); return { ids, weight: w, value: v }; };
    const fb = new Function('optimizeLoad', 'MAX_SAME_DEST_CANDIDATES', codeB + '; return findBestSingleDestinationLoad;')(optimizeLoad, 40);
    const jobs = [{ id: 'n', destination: 'NEAR', weight: 600, price: 600 }, { id: 'f', destination: 'FAR', weight: 700, price: 900 }];
    const fixed = await fb(jobs, 1000, 10, null, 'total');
    ok(fixed.dest === 'FAR', '2.16.0: with one fixed room the far destination wins on payout: ' + fixed.dest);
    const perDest = await fb(jobs, 1000, 10, null, 'total', (d) => (d === 'FAR' ? 500 : 1000));
    ok(perDest.dest === 'NEAR', '2.16.0: the far destination needs more fuel, so less room, and the near one wins: ' + perDest.dest);
    const skip = await fb(jobs, 1000, 10, null, 'total', (d) => (d === 'FAR' ? null : 1000));
    ok(skip.dest === 'NEAR', '2.16.0: a destination out of range for the plane (null room) is skipped');
  }
  // 2.14.0: real-world fallback estimate
  {
    const codeR = grab('  const REAL_WORLD_PERF', '  async function computeFuelSuggestion');
    const { realWorldEstimate, fmtDuration } = new Function(codeR + '; return { realWorldEstimate, fmtDuration };')();
    const cx = realWorldEstimate({ name: 'Cessna 750 Citation X', category: 'JETS', fuelCapacity: 13000 }, 954);
    ok(cx && !cx.rough && Math.abs(cx.hours - (954 / 450 + 0.3)) < 1e-9 && Math.round(cx.lbs) === Math.round((954 / 450 + 0.3) * 1850), '2.14.0: Citation X 954 nm = distance / 450 kt + 0.3 h, burn 1,850 lb/hr: ' + fmtDuration(cx.hours));
    const unk = realWorldEstimate({ name: 'Unknown Jet', category: 'JETS', fuelCapacity: 6800 }, 840);
    ok(unk && unk.rough && Math.round(unk.lbPerHr) === 1000 && unk.kt === 420, '2.14.0: unlisted type = rough guess (tank / 6.8 h, class speed)');
    ok(realWorldEstimate({ name: 'X', category: 'ROCKETS', fuelCapacity: 100 }, 100) === null, '2.14.0: no category and no table entry = no estimate');
    ok(fmtDuration(2.4) === '2 h 25 min' && fmtDuration(0.5) === '0 h 30 min', '2.14.0: durations are rounded to 5 minutes: ' + fmtDuration(2.4));
  }
  // 2.7.0: only airports a plan can depart from are downloaded
  {
    const code2 = grab('  function departureAirports', '  async function sampleGraphDistances') + grab('  async function sampleGraphDistances', '  /* ====');
    const edge = (from, to, hasJobs = true) => ({ routeId: from + to, from, to, distance: 100, distanceSource: 'haversine_fallback', hasJobs });
    const graph = [edge('A', 'B'), edge('B', 'C'), edge('C', 'D'), edge('D', 'E'), edge('X', 'A')];
    const asked2 = [];
    const f2 = new Function('fetchAllGoodsCached', 'window', code2.replace(/\n\/\*[\s\S]*$/, '') + '; return { departureAirports, sampleGraphDistances };')(
      async (icao) => { asked2.push(icao); return [{ routeId: icao + { A: 'B', B: 'C', C: 'D', D: 'E' }[icao], distance: 321 }]; }, {});
    ok(JSON.stringify(f2.departureAirports(graph, 'A', 3)) === JSON.stringify(['A', 'B', 'C']), '2.7.0: 3 hops from A departs from A, B, C only (last airport only receives)');
    const n = await f2.sampleGraphDistances(graph, 'A', 3, 'f');
    ok(n === 3 && asked2.sort().join() === 'A,B,C' && graph[0].distance === 321 && graph[0].distanceSource === 'sampled' && graph[3].distanceSource === 'haversine_fallback', '2.7.0: only A, B, C downloaded; their edges get exact distances, D->E keeps the estimate');
    ok(f2.departureAirports(graph, 'A', null).length === 5, '2.7.0: no hop limit = every airport that has routes');
  }
  // 0.3.18 Settings: kg display converter + margin
  {
    const code = grab('  const SETTINGS_DEFAULT', '  const origText');
    const fmt = (n) => Number(n).toLocaleString('en-US');
    const mkS = (kg, margin) => new Function('fmtNum', code + '; SET.kg = ' + kg + '; SET.margin = ' + margin + '; return { toDisp, fromDisp, fuelMarginX, marginPct };')(fmt);
    const a = mkS(true, 20), b = mkS(false, 35);
    ok(a.toDisp(1000) === 454 && Math.abs(a.fromDisp(454) - 1000) <= 1, 'kg: 1000 lbs shows 454 kg, and back');
    ok(b.toDisp(1000) === 1000 && b.fromDisp(1234) === 1234, 'lbs mode: values unchanged');
    ok(Math.abs(a.fuelMarginX() - 1.2) < 1e-9 && a.marginPct() === 20 && Math.abs(b.fuelMarginX() - 1.35) < 1e-9, 'margin setting: 20% = x1.2, 35% = x1.35');
    const conv = new Function('fmtNum', code + grab('  const origText', '  function convertTextNode') + '; return toKgText;')(fmt);
    ok(conv('Total 1,076 lbs of cargo') === 'Total 488 kg of cargo', 'toKgText converts "1,076 lbs"');
    ok(conv('P$ 2.50/lb') === 'P$ 5.51/kg', 'toKgText converts price per lb to per kg');
    ok(conv('12 pax, 5 jobs') === '12 pax, 5 jobs', 'toKgText leaves other text alone');
  }
  // 0.4.0: SimBrief from the Route Planner gets the first leg only
  {
    const code = grab('  function simbriefFields', '  // Splits a Pilops route code');
    const mkF = (dest) => new Function('state', code + '; return simbriefFields;')({ simbriefDest: dest });
    const flight = { from: 'KSFB', goods: [{ destination: 'KMCO', type: 'PASSENGER', quantity: 4, price: 100, weight: 600 }, { destination: 'KBOS', type: 'CARGO', weight: 2000, price: 900 }] };
    const ac = { type: { simbriefAirframe: 'C750' }, companyIcao: 'TNE' };
    const a = mkF(null)(flight, ac), b = mkF('KMCO')(flight, ac);
    ok(a.dest === 'KBOS', 'single load: SimBrief destination = best paying (KBOS)');
    ok(b.dest === 'KMCO' && b.pax === 4 && b.cargoK === '' && b.destGoods.length === 1, 'route planner: SimBrief uses the first leg only (KMCO, 4 pax, no later-stop cargo)');
  }
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
