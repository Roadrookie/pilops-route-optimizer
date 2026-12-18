// PRO Flight Planner (beta): airline rules engine. Pure functions, no DOM, no network.
// Loaded in the page, the side panel and the server (Node). Exposes window.PROFP_RULES / module.exports.
// Rules JSON (version 1):
//   { version:1, companyId, updatedAt,
//     routes:[{ id, name, badge, color, dir:'one'|'multi', stops:[ICAO..], cls:{P0,P1,T0,T1,J0,J1,A0,A1: 0|1},
//               level:'None|Suggest|Warn|Require', orderLevel:'None|Suggest|Warn|Require' }],
//     noFree:{ P0..A1: true|false } }          // "Do not allow Free Route" per plane class
// Class keys: letter = P(rops) T(urboprops) J(ets) A(irliners), digit = 0 Small, 1 Large.
(function (root) {
  'use strict';

  const LEVELS = ['None', 'Suggest', 'Warn', 'Require'];
  const RANK = { None: 0, Suggest: 1, Warn: 2, Require: 3 };
  const LEVEL_COLOR = { None: '#6b7488', Suggest: '#4aa3ff', Warn: '#f5c542', Require: '#ff7a7a' };
  const LEVEL_HEAD = { Suggest: 'Suggestion', Warn: 'Heads up', Require: 'Required by your airline' };
  const CLASS_LETTER = { PROPELLERS: 'P', TURBOPROPS: 'T', JETS: 'J', AIRLINERS: 'A' };
  const CLASS_NAME = { P: ['Prop', 'Props'], T: ['Turboprop', 'Turboprops'], J: ['Jet', 'Jets'], A: ['Airliner', 'Airliners'] };
  const ALL_KEYS = ['P0', 'P1', 'T0', 'T1', 'J0', 'J1', 'A0', 'A1'];
  const ICAO_RE = /^[A-Z0-9]{3,5}$/;

  // class info from the planner's aircraftClassOf() ({ key:'JETS', size:'Small'|'Large'|null }) -> 'J0' | null
  function classKeyOf(cls) {
    if (!cls || !cls.size) return null;
    const l = CLASS_LETTER[String(cls.key || '').toUpperCase()];
    return l ? l + (cls.size === 'Large' ? '1' : '0') : null;
  }
  function classLabel(ck) { // 'J0' -> 'Small Jet'
    if (!ck) return 'unknown class';
    return (ck[1] === '1' ? 'Large ' : 'Small ') + CLASS_NAME[ck[0]][0];
  }
  function classListText(cls) { // {T1:1,J0:1,J1:1,A0:1} -> 'Large Turboprop, Jets, Small Airliner'
    const out = [];
    ['P', 'T', 'J', 'A'].forEach((l) => {
      const s = !!(cls && cls[l + '0']), g = !!(cls && cls[l + '1']);
      if (s && g) out.push(CLASS_NAME[l][1]);
      else if (s) out.push('Small ' + CLASS_NAME[l][0]);
      else if (g) out.push('Large ' + CLASS_NAME[l][0]);
    });
    return out.length ? out.join(', ') : 'any plane';
  }

  const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
  const lvl = (v, dflt) => (LEVELS.indexOf(v) >= 0 ? v : dflt);

  // Airports of a legs list, in first-seen order (leg 1 from, leg 1 to, leg 2 to ...).
  function stopsFromLegs(legs) {
    const out = [];
    (legs || []).forEach((l) => { if (out.indexOf(l.from) < 0) out.push(l.from); if (out.indexOf(l.to) < 0) out.push(l.to); });
    return out;
  }
  // Allowed next airports from `from` on this route (array). Legs list wins; otherwise the old stop-order rules.
  function allowedNext(route, from) {
    if (route.legs && route.legs.length) { const o = []; route.legs.forEach((l) => { if (l.from === from && o.indexOf(l.to) < 0) o.push(l.to); }); return o; }
    if (route.dir === 'multi') return route.stops.filter((s) => s !== from);
    const i = route.stops.indexOf(from); return i >= 0 && route.stops[i + 1] ? [route.stops[i + 1]] : [];
  }
  // Pilops route code pattern: TNE1101 -> TNE11 (the last two digits are the leg number).
  function codePrefix(code) { return String(code || '').toUpperCase().replace(/\d{2}$/, ''); }

  // Returns a clean copy. Never throws on bad input: bad parts are dropped. Used by the extension AND the server.
  function normalizeRules(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const routes = [];
    (Array.isArray(r.routes) ? r.routes : []).slice(0, 200).forEach((x, i) => {
      if (!x || typeof x !== 'object') return;
      const stops = (Array.isArray(x.stops) ? x.stops : []).map((s) => String(s || '').toUpperCase().trim()).filter((s) => ICAO_RE.test(s)).slice(0, 60);
      const cls = {};
      ALL_KEYS.forEach((k) => { cls[k] = x.cls && x.cls[k] ? 1 : 0; });
      const legs = [];
      (Array.isArray(x.legs) ? x.legs : []).slice(0, 200).forEach((l) => {
        if (!l || typeof l !== 'object') return;
        const from = String(l.from || '').toUpperCase().trim(), to = String(l.to || '').toUpperCase().trim();
        if (!ICAO_RE.test(from) || !ICAO_RE.test(to)) return;
        const code = str(l.code, 12).toUpperCase();
        if (legs.some((g) => g.code === code && g.from === from && g.to === to)) return;
        legs.push({ code, from, to });
      });
      const stopsFinal = legs.length ? stopsFromLegs(legs) : stops;
      const dir = x.dir === 'multi' ? 'multi' : (x.dir === 'net' ? 'net' : 'one');
      const color = /^#[0-9a-fA-F]{6}$/.test(x.color || '') ? x.color : '#2dd4bf';
      routes.push({
        id: str(x.id, 40) || ('r' + (i + 1)), name: str(x.name, 60) || ('Route ' + (i + 1)), badge: str(x.badge, 4).toUpperCase(), color,
        dir, stops: stopsFinal, legs, cls,
        level: lvl(x.level, 'None'), orderLevel: dir === 'multi' ? 'None' : lvl(x.orderLevel, 'None'),
      });
    });
    const noFree = {};
    ALL_KEYS.forEach((k) => { noFree[k] = !!(r.noFree && r.noFree[k]); });
    return { version: 1, companyId: str(r.companyId, 80), updatedAt: str(r.updatedAt, 40), routes, noFree };
  }
  function emptyRules() { return normalizeRules({}); }

  function freeRouteBlocked(rules, ck) { return !!(rules && ck && rules.noFree && rules.noFree[ck]); }

  // Edges the planner may use while "staying on" one rule route. Circuit (one): consecutive stops in order only.
  // Multi-Path: any leg between two of its stops.
  function filterGraphForRoute(graph, route) {
    if (!route) return graph;
    if (route.legs && route.legs.length) return graph.filter((e) => route.legs.some((l) => l.from === e.from && l.to === e.to));
    const idx = {}; route.stops.forEach((s, i) => { if (!(s in idx)) idx[s] = i; });
    return graph.filter((e) => {
      if (!(e.from in idx) || !(e.to in idx)) return false;
      return route.dir === 'multi' ? true : idx[e.to] === idx[e.from] + 1;
    });
  }

  function worst(list) { return list.reduce((m, i) => (RANK[i.lv] > RANK[m] ? i.lv : m), 'None'); }

  // What the pilot sees before a plan/search. opts: { rules, ck, planeName, from, dest, routeId }
  //  - routeId: pilot chose this route in Route Planner. Otherwise the first rules route that contains from and dest is used.
  // Returns { groups:[{level, head, color, items:[text]}], needsTick, record: {level, route, classMatch, ...} | null }
  function evaluate(opts) {
    const rules = opts.rules, ck = opts.ck;
    const out = { groups: [], needsTick: false, record: null, route: null };
    if (!rules || !rules.routes || !rules.routes.length || !ck) return out;
    let route = null, names = '';
    const issues = [];
    const plane = opts.planeName || 'This plane';
    const noClass = (r) => ALL_KEYS.some((k) => r.cls[k]) && !r.cls[ck]; // true = this plane's class is NOT suggested for r
    const lowest = (lv) => lv.reduce((m, l) => (RANK[l] < RANK[m] ? l : m), lv[0]);
    const union = (list) => { const c = {}; ALL_KEYS.forEach((k) => { c[k] = list.some((r) => r.cls[k]) ? 1 : 0; }); return c; };
    if (opts.routeId) { // the pilot chose this route: class check only
      route = rules.routes.find((r) => r.id === opts.routeId) || null;
      if (!route) return out;
      names = route.name;
      if (noClass(route)) issues.push({ lv: route.level, t: `${plane} (${classLabel(ck)}) is not a suggested class for ${route.name}. Suggested: ${classListText(route.cls)}.` });
    } else if (opts.from && opts.dest) {
      // Every airline route that has this airport is checked, not just the first one.
      const here = rules.routes.filter((r) => r.stops.indexOf(opts.from) >= 0);
      if (!here.length) return out;
      const onLeg = here.filter((r) => allowedNext(r, opts.from).indexOf(opts.dest) >= 0);
      if (onLeg.length) {
        // Fine as soon as ONE route that has this leg suggests the plane's class (or has no class list).
        route = onLeg.find((r) => !noClass(r)) || onLeg[0];
        if (!onLeg.some((r) => !noClass(r))) { // no route with this leg suggests this class: use the most lenient level
          names = onLeg.map((r) => r.name).join(' or ');
          issues.push({ lv: lowest(onLeg.map((r) => r.level)), t: `${plane} (${classLabel(ck)}) is not a suggested class for ${names}. Suggested: ${classListText(onLeg.length === 1 ? onLeg[0].cls : union(onLeg))}.` });
        } else names = route.name;
      } else {
        route = here[0]; names = here.map((r) => r.name).join(' or ');
        const cand = here.filter((r) => r.dir !== 'multi'); const cl = cand.length ? cand : here; // class is judged on the routes whose order is being left
        if (!cl.some((r) => !noClass(r))) issues.push({ lv: lowest(cl.map((r) => r.level)), t: `${plane} (${classLabel(ck)}) is not a suggested class for ${cl.map((r) => r.name).join(' or ')}. Suggested: ${classListText(cl.length === 1 ? cl[0].cls : union(cl))}.` });
        const enforcing = here.filter((r) => r.dir !== 'multi'); // Multi-Path has no order to break
        if (enforcing.length) {
          names = enforcing.map((r) => r.name).join(' or ');
          const next = []; enforcing.forEach((r) => allowedNext(r, opts.from).forEach((n) => { if (next.indexOf(n) < 0) next.push(n); }));
          const legacy = enforcing.length === 1 && !(enforcing[0].legs && enforcing[0].legs.length);
          issues.push({ lv: lowest(enforcing.map((r) => r.orderLevel)), t: legacy
            ? `Not the next stop on this circuit. Next stop from ${opts.from} is ${next[0] || 'none (end of circuit)'}.`
            : `${opts.dest} is not on ${enforcing.map((r) => r.name).join(' or ')} from ${opts.from}. Allowed next stop${next.length === 1 ? '' : 's'}: ${next.join(', ') || 'none (end of route)'}.` });
        }
      }
    }
    if (!route) return out;
    out.route = route;
    const shown = issues.filter((i) => i.lv !== 'None');
    ['Require', 'Warn', 'Suggest'].forEach((l) => {
      const g = shown.filter((i) => i.lv === l);
      if (g.length) out.groups.push({ level: l, head: LEVEL_HEAD[l], color: LEVEL_COLOR[l], items: g.map((i) => i.t) });
    });
    out.needsTick = shown.some((i) => i.lv === 'Require');
    // The record is kept for every issue (also level None: recorded quietly). null when the plane fits.
    out.record = issues.length ? { level: worst(issues), routeId: route.id, routeName: names || route.name, classKey: ck, text: issues.map((i) => i.t).join(' ') } : null;
    return out;
  }

  // Reports: an "Outside tool" row counts toward the red badge only if that class has the Free Route block.
  function countsTowardBadge(entry, rules) {
    if (!entry) return false;
    if (entry.level === 'Require') return true;
    return entry.level === 'Outside' && freeRouteBlocked(rules, entry.classKey);
  }

  const api = { stopsFromLegs, allowedNext, codePrefix, LEVELS, RANK, LEVEL_COLOR, ALL_KEYS, classKeyOf, classLabel, classListText, normalizeRules, emptyRules, freeRouteBlocked, filterGraphForRoute, evaluate, countsTowardBadge };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.PROFP_RULES = api;
})(typeof window !== 'undefined' ? window : globalThis);
