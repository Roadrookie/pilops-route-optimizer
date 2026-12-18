// Isolated tests for the 3.11.0 job-expiry helpers. No DOM, no network.
// Run: node tests/test-3.11.0-expiry.js   (from /mnt/project-files)
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src', 'planner.js'), 'utf8');
function grab(name) {
  const start = src.indexOf(`  function ${name}(`);
  assert.ok(start >= 0, 'missing ' + name);
  const end = src.indexOf('\n  }\n', start);
  return src.slice(start, end + 4);
}
const code = ['fmtMoney', 'fmtNum', 'toastySort', 'expiryInfo', 'expiryCell', 'soonestExpiryNote', 'toastyJobsHtml', 'routeEtaHours']
  .map(grab).join('\n');
// eslint-disable-next-line no-new-func
const F = new Function('const escHtml = (s) => String(s);\n' + code + '\nreturn { expiryInfo, expiryCell, soonestExpiryNote, toastyJobsHtml, routeEtaHours };')();

const NOW = Date.parse('2026-11-28T12:00:00Z');
const at = (h) => new Date(NOW + h * 3600000).toISOString();
let pass = 0;
const t = (name, fn) => { try { fn(); pass++; console.log('ok  ', name); } catch (e) { console.error('FAIL', name, '\n', e); process.exitCode = 1; } };

t('formats minutes, hours, days', () => {
  assert.strictEqual(F.expiryInfo(at(0.5), NOW).text, '30m');
  assert.strictEqual(F.expiryInfo(at(5.25), NOW).text, '5h 15m');
  assert.strictEqual(F.expiryInfo(at(50), NOW).text, '2d 2h');
});
t('colour bands', () => {
  assert.strictEqual(F.expiryInfo(at(2), NOW).cls, 'plo-exp-urgent');
  assert.strictEqual(F.expiryInfo(at(6), NOW).cls, 'plo-exp-soon');
  assert.strictEqual(F.expiryInfo(at(20), NOW).cls, '');
});
t('expired and missing', () => {
  assert.strictEqual(F.expiryInfo(at(-1), NOW).text, 'Expired');
  assert.strictEqual(F.expiryInfo(null, NOW).text, '—');
  assert.strictEqual(F.expiryInfo('garbage', NOW).hoursLeft, null);
});
t('expiryCell flags late delivery only when ETA exceeds time left', () => {
  const g = { expirationDate: at(4) };
  assert.ok(F.expiryCell(g, 5, NOW).includes('plo-exp-late'));
  assert.ok(F.expiryCell(g, 5, NOW).includes('⚠'));
  assert.ok(!F.expiryCell(g, 3, NOW).includes('plo-exp-late'));
  assert.ok(!F.expiryCell(g, null, NOW).includes('plo-exp-late'));
  assert.ok(F.expiryCell({}, 5, NOW).includes('—'));
});
t('soonestExpiryNote picks the minimum and handles none', () => {
  assert.ok(F.soonestExpiryNote([{ expirationDate: at(30) }, { expirationDate: at(2) }, {}], NOW).includes('in 2h 0m'));
  assert.strictEqual(F.soonestExpiryNote([{}, {}], NOW), '');
  assert.strictEqual(F.soonestExpiryNote([], NOW), '');
});
t('routeEtaHours sums legs until destination', () => {
  const stops = [{ airport: 'A', departHours: 1 }, { airport: 'B', departHours: 2 }, { airport: 'C', departHours: 0.5 }, { airport: 'D' }];
  assert.strictEqual(F.routeEtaHours(stops, 0, 'B'), 1);
  assert.strictEqual(F.routeEtaHours(stops, 0, 'D'), 3.5);
  assert.strictEqual(F.routeEtaHours(stops, 1, 'C'), 2);
  assert.strictEqual(F.routeEtaHours(stops, 0, 'Z'), null);
});
t('toastyJobsHtml has Expires header and one cell per row', () => {
  // toastyJobsHtml uses the real clock, so build dates from Date.now().
  const rel = (h) => new Date(Date.now() + h * 3600000).toISOString();
  const html = F.toastyJobsHtml('Loading', [
    { type: 'PASSENGER', quantity: 3, destination: 'B', weight: 600, price: 100, expirationDate: rel(1) },
    { type: 'CARGO', quantity: 1, destination: 'C', weight: 900, price: 200, expirationDate: rel(40) },
  ], () => 2);
  assert.ok(html.includes('<th>Expires</th>'));
  assert.strictEqual((html.match(/class="plo-exp /g) || []).length, 2);
  assert.strictEqual((html.match(/plo-exp-late/g) || []).length, 1);
  assert.strictEqual(F.toastyJobsHtml('Loading', []), '');
});
t('all three job tables got the column; colspans updated', () => {
  assert.strictEqual((src.match(/<th>Expires<\/th>/g) || []).length, 3);
  assert.ok(src.includes('<td colspan="5">Nothing loaded yet.</td>'));
  assert.ok(src.includes('<td colspan="6">No jobs fit the remaining capacity.</td>'));
});
t('header name/version bumped together', () => {
  const name = src.match(/\/\/ @name\s+Pilops Load Optimizer - Branch (\S+)/)[1];
  const version = src.match(/\/\/ @version\s+(\S+)/)[1];
  assert.strictEqual(name, version);
});
console.log(`\n${pass} passed`);
