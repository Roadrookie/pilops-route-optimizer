// 2.2.1: a job is flown and paid only once, even when the Route Planner revisits an airport.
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
  const GOODS = {
    KMSP: [{ id: 'm1', routeId: 'r1', destination: 'KBOI', weight: 1000, price: 1000, type: 'CARGO' },
           { id: 'm2', routeId: 'r1', destination: 'KBOI', weight: 1000, price: 800, type: 'CARGO' }],
    KBOI: [{ id: 'b1', routeId: 'r2', destination: 'KMSP', weight: 1000, price: 900, type: 'CARGO' }],
  };
  const code = [grab('searchBestRoute', 'async '), grab('buildItinerary', 'async '), grab('frontierKey')].join('\n');
  const P = new Function('fetchAllGoodsCached', 'buildFrontier', 'queryFrontier', 'optimizeLoad', code + '\nreturn { searchBestRoute, buildItinerary };')(
    async (icao) => (GOODS[icao] || []).slice(),
    async (items, cap, seats) => ({ tableId: worker('buildFrontier', { items, maxWeightCap: cap, maxSeatsCap: seats }).tableId, items }),
    async (f, w, s) => worker('queryFrontier', { tableId: f.tableId, maxWeight: w, maxSeats: s }),
    async (items, w, s) => worker('optimizeLoad', { items, maxWeight: w, maxSeats: s })
  );
  const graph = [{ routeId: 'r1', from: 'KMSP', to: 'KBOI', distance: 100 }, { routeId: 'r2', from: 'KBOI', to: 'KMSP', distance: 100 }];
  const aircraft = { fuel: 500, type: { cargo: 10000, pax: 0, fuelCapacity: 2000 } };
  const burnModel = { fuelA: 0, fuelB: 1, timeA: 0, timeB: 0.01 };
  await t('ping-pong KMSP>KBOI>KMSP>KBOI never earns the same job twice', async () => {
    const frontierCache = {}, goodsById = {};
    const args = { graph, startAirport: 'KMSP', budget: { maxHops: 4, maxHours: null, maxDistance: null }, aircraft, burnModel,
      sampleFlightId: 'f', fuelPricePerLb: 0, frontierCache, goodsById, existingGoods: [], nextStopOnly: false };
    const { best } = await P.searchBestRoute(args);
    const it = await P.buildItinerary({ path: best.path, startAirport: 'KMSP', aircraft, burnModel, fuelPricePerLb: 0, frontierCache, goodsById, existingGoods: [], nextStopOnly: false });
    const all = [].concat(...it.stops.map((s) => s.pickedUp.map((g) => g.id)));
    assert.strictEqual(new Set(all).size, all.length, 'a job id was picked up twice: ' + all.join(','));
    assert.ok(best.profit <= 1000 + 800 + 900 + 1e-6, 'search profit counts each job once, got ' + best.profit);
    assert.ok(it.totalProfit <= 2700 + 1e-6, 'itinerary profit counts each job once, got ' + it.totalProfit);
  });
  await t('onBest reports growing profit with a trail (live job board feed)', async () => {
    const seen = [];
    const args = { graph, startAirport: 'KMSP', budget: { maxHops: 3, maxHours: null, maxDistance: null }, aircraft, burnModel,
      sampleFlightId: 'f', fuelPricePerLb: 0, frontierCache: {}, goodsById: {}, existingGoods: [], nextStopOnly: false,
      onBest: (b, last) => seen.push({ profit: b.profit, trail: b.trail.length, pathLen: b.path.length, last }) };
    const { best } = await P.searchBestRoute(args);
    assert.ok(seen.length >= 2, 'board got updates');
    for (let i = 1; i < seen.length; i++) assert.ok(seen[i].profit > seen[i - 1].profit, 'profit only grows');
    assert.ok(seen.every((x) => x.trail === x.pathLen), 'trail has one entry per hop');
    assert.strictEqual(seen[seen.length - 1].profit, best.profit);
  });
  console.log(`${pass} passed`);
})();
