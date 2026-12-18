// PRO Flight Planner beta: rules engine checks (pure, no browser).
const R = require('../src/rules.js');
let pass = 0, fail = 0; const ok = (c, m) => { if (c) { pass++; console.log('ok  ', m); } else { fail++; console.log('FAIL', m); } };
const cls = (...k) => { const o = {}; k.forEach((x) => (o[x] = 1)); return o; };
const rules = R.normalizeRules({ companyId: 'c1', routes: [
  { id: 'nl', name: 'Northern Lights', badge: 'nl', color: '#2dd4bf', dir: 'one', stops: ['kmsp', 'KDEN', 'KBOI', 'KSEA'], cls: cls('T1', 'J0', 'J1', 'A0'), level: 'Require', orderLevel: 'Warn' },
  { id: 'sun', name: 'Sunbelt', badge: 'SUN', dir: 'multi', stops: ['KMSP', 'KOMA', 'KDSM'], cls: cls('P0', 'P1', 'T0'), level: 'Warn', orderLevel: 'Require' },
  { id: 'twc', name: 'Trade Wind', dir: 'multi', stops: ['KMSP', 'KFAR'], cls: {}, level: 'Suggest' } ],
  noFree: { J1: true } });
ok(rules.routes[0].stops[0] === 'KMSP' && rules.routes[0].badge === 'NL', 'normalize: ICAO and badge upper-cased');
ok(rules.routes[1].orderLevel === 'None', 'normalize: Multi-Path has no order level');
ok(R.normalizeRules({ routes: [{ stops: ['<b>', 'KMSP'], name: '<script>x' }] }).routes[0].stops.length === 1, 'normalize: bad ICAO dropped');
ok(!/[<>]/.test(R.normalizeRules({ routes: [{ name: '<script>x</script>' }] }).routes[0].name), 'normalize: angle brackets stripped');
ok(R.normalizeRules(null).routes.length === 0 && R.normalizeRules('x').routes.length === 0, 'normalize: junk input is safe');
ok(R.classKeyOf({ key: 'TURBOPROPS', size: 'Large' }) === 'T1' && R.classKeyOf({ key: 'JETS', size: null }) === null, 'classKeyOf');
ok(R.classListText(rules.routes[0].cls) === 'Large Turboprop, Jets, Small Airliner', 'class list text: ' + R.classListText(rules.routes[0].cls));
ok(R.classListText({}) === 'any plane', 'empty class list = any plane');
// evaluate: plane not suggested -> Require box + tick
let e = R.evaluate({ rules, ck: 'P0', planeName: 'Diamond DA62', from: 'KMSP', dest: 'KDEN' });
ok(e.groups.length === 1 && e.groups[0].level === 'Require' && e.needsTick, 'DA62 KMSP>KDEN: Require (class), it is the next stop');
e = R.evaluate({ rules, ck: 'P0', planeName: 'Diamond DA62', from: 'KMSP', dest: 'KBOI' });
ok(e.groups.length === 2 && e.groups[1].level === 'Warn' && e.groups.some((g) => g.items.some((t) => /Next stop from KMSP is KDEN/.test(t))), 'DA62 KMSP>KBOI: Require + Warn, order message names the next stop');
e = R.evaluate({ rules, ck: 'J0', planeName: 'Citation X', from: 'KMSP', dest: 'KDEN' });
ok(e.groups.length === 0 && e.record === null && !e.needsTick, 'matching class and next stop: nothing shown, no record');
e = R.evaluate({ rules, ck: 'J0', planeName: 'Citation X', from: 'KMSP', dest: 'KBOI' });
ok(e.groups.length === 1 && e.groups[0].level === 'Warn' && !e.needsTick, 'order issue only: Warn, no tick');
e = R.evaluate({ rules, ck: 'J1', planeName: 'X', from: 'KMSP', dest: 'KOMA' });
ok(e.groups.length === 1 && e.groups[0].level === 'Warn' && /Sunbelt/.test(e.groups[0].items[0]), 'Multi-Path route Warn');
const none = R.normalizeRules({ routes: [{ id: 'n', name: 'Quiet', dir: 'multi', stops: ['KMSP', 'KFAR'], cls: cls('T0'), level: 'None' }] });
e = R.evaluate({ rules: none, ck: 'A1', planeName: 'B747', from: 'KMSP', dest: 'KFAR' });
ok(e.groups.length === 0 && e.record && e.record.level === 'None', 'level None: nothing on screen, quietly recorded');
e = R.evaluate({ rules, ck: 'P0', planeName: 'DA62', routeId: 'nl' });
ok(e.groups.length === 1 && e.groups[0].level === 'Require' && e.route.id === 'nl', 'chosen route: class check only (no order check)');
e = R.evaluate({ rules, ck: 'P0', planeName: 'DA62', from: 'KXXX', dest: 'KYYY' });
ok(e.groups.length === 0 && e.route === null, 'no rules route for this leg: nothing');
ok(R.freeRouteBlocked(rules, 'J1') && !R.freeRouteBlocked(rules, 'J0') && !R.freeRouteBlocked(rules, null), 'free route block per class');
// legs (Network / legs-based Circuit)
const L = (code, from, to) => ({ code, from, to });
const nl = R.normalizeRules({ routes: [{ id: 'n1', name: 'Northern Lights', badge: 'NL', dir: 'net', level: 'Warn', orderLevel: 'Require', cls: { J1: 1 }, legs: [
  L('TNE1101', 'KMSP', 'KDEN'), L('TNE1102', 'KDEN', 'CYYZ'), L('TNE1103', 'CYYZ', 'KLIT'), L('TNE1104', 'KLIT', 'KOPF'), L('TNE1105', 'KOPF', 'TJSJ'),
  L('TNE1106', 'TJSJ', 'KSFB'), L('TNE1107', 'KSFB', 'KBOS'), L('TNE1108', 'KBOS', 'KMSP'), L('TNE1151', 'KSFB', 'TJSJ'), L('TNE1154', 'KLIT', 'KSFB'), L('bad', 'x', 'KSFB')] }] }).routes[0];
ok(nl.dir === 'net' && nl.legs.length === 10 && nl.stops.length === 8 && nl.stops[0] === 'KMSP', 'legs: normalised (bad leg dropped), stops derived');
ok(R.allowedNext(nl, 'KLIT').join() === 'KOPF,KSFB' && R.allowedNext(nl, 'KSFB').join() === 'KBOS,TJSJ'.split(',').reverse().join() || R.allowedNext(nl, 'KSFB').slice().sort().join() === 'KBOS,TJSJ', 'legs: KLIT -> KOPF or KSFB; KSFB -> KBOS or TJSJ');
const rl = { routes: [nl], noFree: {} };
let e2 = R.evaluate({ rules: rl, ck: 'J1', planeName: 'X', from: 'KLIT', dest: 'KSFB' });
ok(e2.groups.length === 0, 'legs: the cut-corner leg KLIT -> KSFB is allowed, no message');
e2 = R.evaluate({ rules: rl, ck: 'J1', planeName: 'X', from: 'KLIT', dest: 'KBOS' });
ok(e2.groups.length === 1 && e2.groups[0].level === 'Require' && /KOPF, KSFB/.test(e2.groups[0].items[0]), 'legs: off-route winner gets the order message with allowed stops');
e2 = R.evaluate({ rules: rl, ck: 'J1', planeName: 'X', from: 'KLIT', dest: 'KXYZ' });
ok(e2.groups.length === 1, 'legs: airport outside the route also flagged (from is on the route)');
ok(R.filterGraphForRoute([{ from: 'KLIT', to: 'KSFB' }, { from: 'KLIT', to: 'KBOS' }, { from: 'KSFB', to: 'KMSP' }], nl).length === 1, 'legs: graph keeps only listed legs');
ok(R.codePrefix('TNE1154') === 'TNE11' && R.codePrefix('TNE2151') === 'TNE21', 'pattern: code minus last two digits');
// two airline routes at one airport (hub)
const hub = R.normalizeRules({ routes: [
  { id: 'A', name: 'Route A', badge: 'A', dir: 'net', level: 'Require', orderLevel: 'Require', cls: { A1: 1 }, legs: [{ code: 'A1', from: 'KHUB', to: 'KAAA' }, { code: 'A2', from: 'KHUB', to: 'KBBB' }] },
  { id: 'B', name: 'Route B', badge: 'B', dir: 'net', level: 'Suggest', orderLevel: 'Suggest', cls: { J1: 1 }, legs: [{ code: 'B1', from: 'KHUB', to: 'KBBB' }, { code: 'B2', from: 'KHUB', to: 'KCCC' }] },
  { id: 'M', name: 'Route M', badge: 'M', dir: 'multi', level: 'Warn', cls: { P0: 1 }, legs: [{ code: 'M1', from: 'KHUB', to: 'KDDD' }, { code: 'M2', from: 'KDDD', to: 'KHUB' }] }] });
const ev = (ck, dest) => R.evaluate({ rules: hub, ck, planeName: 'Plane', from: 'KHUB', dest });
ok(ev('J1', 'KBBB').groups.length === 0 && ev('A1', 'KBBB').groups.length === 0, 'hub: leg on A and B: fine if ANY of them suggests the class (J1 fits B, A1 fits A)');
ok(ev('J1', 'KAAA').groups.length === 1 && ev('J1', 'KAAA').groups[0].level === 'Require', 'hub: leg only on A, class J1 not suggested: A message (Require)');
let h2 = ev('P1', 'KBBB');
ok(h2.groups.length === 1 && h2.groups[0].level === 'Suggest' && /Route A or Route B/.test(h2.groups[0].items[0]) && /Airliner/.test(h2.groups[0].items[0]) && /Jet/.test(h2.groups[0].items[0]), 'hub: no route with the leg suggests P1: ONE message, most lenient level (Suggest), names both routes and both suggested classes');
h2 = ev('J1', 'KZZZ');
ok(h2.groups.length === 1 && h2.groups[0].level === 'Suggest' && /Route A or Route B/.test(h2.groups[0].items[0]) && /KAAA/.test(h2.groups[0].items[0]) && /KCCC/.test(h2.groups[0].items[0]) && !/KDDD/.test(h2.groups[0].items[0]), 'hub: off-route winner: lowest order level (Suggest not Require), allowed stops of both routes, Multi-Path route is not enforcing');
ok(ev('P0', 'KDDD').groups.length === 0, 'hub: Multi-Path leg KHUB-KDDD with a fitting class: no message');
ok(h2.record && h2.record.routeName === 'Route A or Route B', 'hub: record names both routes');
// graph filter
const g = [{ from: 'KMSP', to: 'KDEN' }, { from: 'KDEN', to: 'KBOI' }, { from: 'KMSP', to: 'KBOI' }, { from: 'KDEN', to: 'KMSP' }, { from: 'KMSP', to: 'KABC' }];
ok(R.filterGraphForRoute(g, rules.routes[0]).length === 2, 'Circuit: only consecutive legs in order');
ok(R.filterGraphForRoute(g, rules.routes[1]).length === 0, 'Multi-Path: legs outside its stops dropped');
ok(R.filterGraphForRoute([{ from: 'KMSP', to: 'KOMA' }, { from: 'KOMA', to: 'KMSP' }, { from: 'KDSM', to: 'KMSP' }], rules.routes[1]).length === 3, 'Multi-Path: any order');
ok(R.filterGraphForRoute(g, null) === g, 'no route chosen: graph unchanged');
// badge
ok(R.countsTowardBadge({ level: 'Require' }, rules) && !R.countsTowardBadge({ level: 'Warn' }, rules), 'badge: Require counts, Warn does not');
ok(R.countsTowardBadge({ level: 'Outside', classKey: 'J1' }, rules) && !R.countsTowardBadge({ level: 'Outside', classKey: 'J0' }, rules), 'badge: Outside counts only for a Free-Route-blocked class');
console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
