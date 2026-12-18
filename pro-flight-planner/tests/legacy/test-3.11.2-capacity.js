// Isolated tests for 3.11.2: planned loads never exceed real capacity, on any seat count.
// Runs the script's real worker code in-process. No DOM, no network.
// Run: node tests/test-3.11.2-capacity.js   (from /mnt/project-files)
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'planner.js'), 'utf8');
const wsrc = src.match(/const WORKER_SOURCE = `([\s\S]*?)`;/)[1];
let last;
const self = { postMessage: (m) => { if (m.type === 'done') last = m; } };
new Function('self', wsrc)(self);
const send = (type, payload) => { self.onmessage({ data: { id: 1, type, payload } }); if (!last.ok) throw new Error(last.error); return last.result; };

let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const cargo = [];
for (let i = 0; i < 450; i++) { const w = Math.round(51 + rnd() * 1250); cargo.push({ id: 'c' + i, weight: w, price: w * (25 + rnd() * 15), type: 'CARGO' }); }
const pax = [];
for (let i = 0; i < 60; i++) { const q = 1 + Math.floor(rnd() * 6); pax.push({ id: 'p' + i, weight: q * 190, quantity: q, price: q * 900 * (1 + rnd()), type: 'PASSENGER' }); }

// A310-like: capacity 153,500 lbs, 52,195 lbs fuel aboard (from a user's screenshot).
const CAP = 153500, ROOM = CAP - 52195;
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };
const sum = (items, ids, k) => ids.reduce((s, id) => s + items.find((x) => x.id === id)[k], 0);

for (const S of [0, 50, 150, 250]) {
  const items = S ? cargo.concat(pax) : cargo;
  t(`Single Load stays within capacity, ${S} seats`, () => {
    const r = send('optimizeLoad', { items, maxWeight: ROOM, maxSeats: S });
    assert.ok(r.weight <= ROOM, `${r.weight} > ${ROOM}`);
    assert.ok(r.weight >= ROOM * 0.98, `only ${r.weight} of ${ROOM} used`);
    const seats = r.ids.reduce((n, id) => { const it = items.find((x) => x.id === id); return n + (it.type === 'PASSENGER' ? it.quantity : 0); }, 0);
    assert.ok(seats <= S, `${seats} seats > ${S}`);
    assert.ok(Math.abs(r.value - sum(items, r.ids, 'price')) < 1e-6, 'value must be the real price sum');
    assert.strictEqual(new Set(r.ids).size, r.ids.length, 'no duplicate jobs');
  });
  t(`Route Planner stays within capacity, ${S} seats`, () => {
    const { tableId } = send('buildFrontier', { items, maxWeightCap: CAP, maxSeatsCap: S });
    for (const room of [ROOM, 60000, 5000, 0]) {
      const r = send('queryFrontier', { tableId, maxWeight: room, maxSeats: S });
      assert.ok(r.weight <= room, `${r.weight} > ${room}`);
      if (room > 0) assert.ok(r.weight >= room * 0.97, `only ${r.weight} of ${room} used`);
      assert.ok(Math.abs(r.value - sum(items, r.ids, 'price')) < 1e-6);
      const seats = r.ids.reduce((n, id) => { const it = items.find((x) => x.id === id); return n + (it.type === 'PASSENGER' ? it.quantity : 0); }, 0);
      assert.ok(seats <= S, `${seats} seats > ${S}`);
      assert.strictEqual(new Set(r.ids).size, r.ids.length);
    }
    send('clearTables', {});
  });
}
console.log(`${pass} passed`);
