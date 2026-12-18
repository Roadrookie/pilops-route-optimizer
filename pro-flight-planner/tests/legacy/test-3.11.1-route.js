// Isolated tests for 3.11.1: empty-airport guard + Route Planner "Next stop only".
// Runs the script's real worker code and real searchBestRoute/buildItinerary in-process.
// No DOM, no network. Run: node tests/test-3.11.1-route.js   (from /mnt/project-files)
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'planner.js'), 'utf8');
function grab(name, prefix) {
  const start = src.indexOf(`  ${prefix || ''}function ${name}(`);
  assert.ok(start >= 0, 'missing ' + name);
  const end = src.indexOf('\n  }\n', start);
  return src.slice(start, end + 4);
}

// In-process worker
const wsrc = src.match(/const WORKER_SOURCE = `([\s\S]*?)`;/)[1];
let last;
const self = { postMessage: (m) => { if (m.type === 'done') last = m; } };
new Function('self', wsrc)(self);
function worker(type, payload) {
  last = null; self.onmessage({ data: { id: 1, type, payload } });
  if (!last.ok) throw new Error(last.error);
  return last.result;
}

let pass = 0;
const t = async (name, fn) => { try { await fn(); pass++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };

(async () => {
  await t('optimizeLoad with no jobs returns an empty load (was: reading \'0\')', () => {
    assert.deepStrictEqual(worker('optimizeLoad', { items: [], maxWeight: 5000, maxSeats: 4 }), { weight: 0, value: 0, ids: [] });
  });
  await t('route-planner table with no jobs answers any query with an empty load', () => {
    const { tableId } = worker('buildFrontier', { items: [], maxWeightCap: 20000, maxSeatsCap: 0 });
    for (const w of [0, 5000]) assert.deepStrictEqual(worker('queryFrontier', { tableId, maxWeight: w, maxSeats: 0 }), { weight: 0, value: 0, ids: [] });
  });
  await t('non-empty loads unchanged', () => {
    const items = [{ id: 'x', weight: 100, price: 10, type: 'CARGO' }, { id: 'y', weight: 100, price: 20, type: 'CARGO' }];
    const r = worker('optimizeLoad', { items, maxWeight: 150, maxSeats: 0 });
    assert.deepStrictEqual(r.ids, ['y']); assert.strictEqual(r.value, 20);
  });

  // Real planner functions with stubbed network/worker plumbing.
  const GOODS = {
    KDEN: [
      { id: 'a', routeId: 'r1', destination: 'KMSP', weight: 1000, price: 100, type: 'CARGO' },
      { id: 'b', routeId: 'r3', destination: 'KLIT', weight: 1000, price: 1000, type: 'CARGO' },
    ],
    KMSP: [{ id: 'c', routeId: 'r2', destination: 'KLIT', weight: 1000, price: 50, type: 'CARGO' }],
    KLIT: [], // like KSMF/KBIS right after Phase 3a: no jobs posted yet
  };
  const code = [grab('searchBestRoute', 'async '), grab('buildItinerary', 'async '), grab('frontierKey')].join('\n');
  const P = new Function('fetchAllGoodsCached', 'buildFrontier', 'queryFrontier', 'optimizeLoad', code + '\nreturn { searchBestRoute, buildItinerary };')(
    async (icao) => (GOODS[icao] || []).slice(),
    async (items, cap, seats) => ({ tableId: worker('buildFrontier', { items, maxWeightCap: cap, maxSeatsCap: seats }).tableId, items }),
    async (f, w, s) => worker('queryFrontier', { tableId: f.tableId, maxWeight: w, maxSeats: s }),
    async (items, w, s) => worker('optimizeLoad', { items, maxWeight: w, maxSeats: s })
  );
  const graph = [
    { routeId: 'r1', from: 'KDEN', to: 'KMSP', distance: 100 },
    { routeId: 'r2', from: 'KMSP', to: 'KLIT', distance: 100 },
    { routeId: 'r3', from: 'KDEN', to: 'KLIT', distance: 5000 }, // too far for the tank: only reachable via KMSP
    { routeId: 'r5', from: 'KLIT', to: 'KSMF', distance: 100 },
  ];
  const aircraft = { fuel: 500, type: { cargo: 10000, pax: 0, fuelCapacity: 2000 } };
  const burnModel = { fuelA: 0, fuelB: 1, timeA: 0, timeB: 0.01 };
  async function plan(nextStopOnly) {
    const frontierCache = {}, goodsById = {};
    const args = { graph, startAirport: 'KDEN', budget: { maxHops: 3, maxHours: null, maxDistance: null }, aircraft, burnModel,
      sampleFlightId: 'f', fuelPricePerLb: 0, frontierCache, goodsById, existingGoods: [], nextStopOnly };
    const { best } = await P.searchBestRoute(args);
    const it = await P.buildItinerary({ path: best.path, startAirport: 'KDEN', aircraft, burnModel, fuelPricePerLb: 0, frontierCache, goodsById, existingGoods: [], nextStopOnly });
    return { best, it };
  }

  await t('planner passes through an airport with no jobs without crashing', async () => {
    const { best } = await plan(false);
    assert.ok(best.path.length >= 2);
  });
  await t('checkbox off: carries the KDEN->KLIT job through KMSP (old behaviour)', async () => {
    const { it } = await plan(false);
    assert.deepStrictEqual(it.stops[0].pickedUp.map((g) => g.id).sort(), ['a', 'b']);
    assert.strictEqual(it.totalProfit, 1150);
  });
  await t('checkbox on: every stop loads only jobs for the very next airport', async () => {
    const { it } = await plan(true);
    assert.deepStrictEqual(it.stops[0].pickedUp.map((g) => g.id), ['a']);
    it.stops.forEach((st) => st.pickedUp.forEach((g) => assert.strictEqual(g.destination, st.departEdge.to)));
    assert.strictEqual(it.totalProfit, 150);
  });
  console.log(`${pass} passed`);
})();
