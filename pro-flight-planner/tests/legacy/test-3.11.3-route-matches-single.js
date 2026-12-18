// Isolated tests for 3.11.3: Route Planner stop loads are solved with Single Load's solver.
// Real worker + real searchBestRoute/buildItinerary, stubbed network. No DOM.
// Run: node tests/test-3.11.3-route-matches-single.js   (from /mnt/project-files)
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'planner.js'), 'utf8');
function grab(name, prefix) {
  const start = src.indexOf(`  ${prefix || ''}function ${name}(`);
  assert.ok(start >= 0, 'missing ' + name);
  return src.slice(start, src.indexOf('\n  }\n', start) + 4);
}
const wsrc = src.match(/const WORKER_SOURCE = `([\s\S]*?)`;/)[1];
let last;
const self = { postMessage: (m) => { if (m.type === 'done') last = m; } };
new Function('self', wsrc)(self);
const worker = (type, payload) => { self.onmessage({ data: { id: 1, type, payload } }); if (!last.ok) throw new Error(last.error); return last.result; };

// Shaped like the live KNBG > SKRG listing of 2026-12-05: mostly small passenger jobs.
let seed = 11;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const toSKRG = [];
for (let i = 0; i < 300; i++) {
  if (rnd() < 0.75) { const q = 1 + Math.floor(rnd() * 5); toSKRG.push({ id: 'p' + i, routeId: 'r1', destination: 'SKRG', type: 'PASSENGER', quantity: q, weight: q * (120 + Math.round(rnd() * 80)), price: q * (6000 + rnd() * 9000) }); }
  else { const w = Math.round(50 + rnd() * 1250); toSKRG.push({ id: 'c' + i, routeId: 'r1', destination: 'SKRG', type: 'CARGO', quantity: 1, weight: w, price: w * (20 + rnd() * 15) }); }
}
const offPath = [{ id: 'x1', routeId: 'r9', destination: 'KPUB', type: 'CARGO', quantity: 1, weight: 500, price: 900000 }];
const GOODS = { KNBG: toSKRG.concat(offPath), SKRG: [], KPUB: [] };

const code = [grab('searchBestRoute', 'async '), grab('buildItinerary', 'async '), grab('frontierKey')].join('\n');
const P = new Function('fetchAllGoodsCached', 'buildFrontier', 'queryFrontier', 'optimizeLoad', code + '\nreturn { searchBestRoute, buildItinerary };')(
  async (icao) => (GOODS[icao] || []).slice(),
  async (items, cap, seats) => ({ tableId: worker('buildFrontier', { items, maxWeightCap: cap, maxSeatsCap: seats }).tableId, items }),
  async (f, w, s) => worker('queryFrontier', { tableId: f.tableId, maxWeight: w, maxSeats: s }),
  async (items, w, s) => worker('optimizeLoad', { items, maxWeight: w, maxSeats: s })
);
const aircraft = { fuel: 52556, type: { cargo: 153889, pax: 240, fuelCapacity: 120000 } };
const burnModel = { fuelA: 0, fuelB: 1, timeA: 0, timeB: 0.0027 };
const graph = [
  { routeId: 'r1', from: 'KNBG', to: 'SKRG', distance: 1643 },
  { routeId: 'r9', from: 'KNBG', to: 'KPUB', distance: 880 },
];
const ROOM = aircraft.type.cargo - aircraft.fuel;

let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };

(async () => {
  for (const nextStopOnly of [true, false]) {
    await t(`1 hop KNBG>SKRG equals Single Load (next stop only = ${nextStopOnly})`, async () => {
      const frontierCache = {}, goodsById = {};
      const budget = { maxHops: 1, maxHours: null, maxDistance: null };
      // Force the SKRG leg (the off-path KPUB job would otherwise win the path search).
      const g = graph.filter((e) => e.to === 'SKRG');
      const { best } = await P.searchBestRoute({ graph: g, startAirport: 'KNBG', budget, aircraft, burnModel, sampleFlightId: 'f', fuelPricePerLb: 0, frontierCache, goodsById, existingGoods: [], nextStopOnly });
      const it = await P.buildItinerary({ path: best.path, startAirport: 'KNBG', aircraft, burnModel, fuelPricePerLb: 0, frontierCache, goodsById, existingGoods: [], nextStopOnly });
      const single = worker('optimizeLoad', { items: toSKRG, maxWeight: ROOM, maxSeats: 240 });
      const st = it.stops[0];
      assert.ok(Math.abs(st.pickedValue - single.value) < 1e-6, `route ${st.pickedValue} vs single ${single.value}`);
      assert.ok(Math.abs(it.totalProfit - single.value) < 1e-6);
      assert.ok(st.weightUsed + st.departFuelLbs <= aircraft.type.cargo, 'over capacity');
      assert.ok(st.departLoadPct <= 100);
      assert.ok(!st.pickedUp.some((x) => x.id === 'x1'), 'picked a job for an airport the route never reaches');
    });
  }
  console.log(`${pass} passed`);
})();
