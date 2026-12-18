// PRO Flight Planner - Chrome extension for Pilops (https://pilops.com).
// Copyright (C) 2026 PRO Flight Planner contributors. Licensed under the GNU Affero General Public License v3.0 or later
// (see LICENSE). Originally forked from the "Pilops Load Optimizer" userscript, which is frozen at 3.14.1 FINAL.
// Single source file for the page script (floating panel on pilops.com) and the side panel; build.py packages it.

(function () {
  'use strict';

  const API_BASE = 'https://apiv2.pilops.com';
  const win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  // 'page' = runs inside pilops.com (floating panel); 'panel' = runs in the extension's side panel.
  const PRO_MODE = window.__PILOPS_PRO_MODE === 'panel' ? 'panel' : 'page';

  // Leaflet's JS (@require above) is fetched by the userscript manager
  // itself at install/update time, so it isn't subject to pilops.com's
  // Content-Security-Policy. Its CSS needs the same treatment — a normal
  // <link>/@import would be blocked by style-src — so it's pulled in as a
  // packaged @resource and injected as an inline <style> tag instead, the
  // same trick GM_addStyle uses internally. If this fails for any reason
  // (resource didn't load, GM_getResourceText not granted by the manager),
  // maps just fall back to the built-in schematic view — see
  // renderInteractiveMap() further down.
  try {
    if (typeof GM_getResourceText === 'function') {
      const leafletCss = document.createElement('style');
      leafletCss.textContent = GM_getResourceText('LEAFLET_CSS');
      document.documentElement.appendChild(leafletCss);
    }
  } catch (e) {
    console.warn('[PRO Flight Planner] Could not load Leaflet CSS \u2014 maps will use the built-in schematic view:', e.message);
  }

  /* ======================================================================
   * 1. AUTH TOKEN SNIFFING
   * Pilops attaches an Auth0 Bearer token to every apiv2.pilops.com call
   * the app itself makes. We patch fetch (before the app's own JS runs,
   * thanks to @run-at document-start) to catch that header the first time
   * any real request fires, and reuse it for our own calls. If the token
   * ever expires, just click around the real app once (e.g. open the
   * sidebar) to force a fresh request and re-sniff it.
   * ==================================================================== */
  let bearerToken = null;
  // Side panel has no Pilops app to sniff, so panel-boot.js hands the token over with this event.
  if (PRO_MODE === 'panel') window.addEventListener('pilops-pro-token', (e) => { bearerToken = e.detail || null; });
  const origFetch = win.fetch.bind(win);

  win.fetch = function (...args) {
    try {
      const input = args[0];
      const init = args[1] || {};
      const url = typeof input === 'string' ? input : input.url;
      if (url && url.includes('apiv2.pilops.com')) {
        let auth = null;
        if (init.headers instanceof Headers) {
          auth = init.headers.get('authorization') || init.headers.get('Authorization');
        } else if (init.headers) {
          auth = init.headers['Authorization'] || init.headers['authorization'];
        } else if (input instanceof Request) {
          auth = input.headers.get('authorization');
        }
        if (auth) {
          // pass a fresh token to the extension (same browser, same extension only) for the side panel.
          if (auth !== bearerToken && PRO_MODE === 'page') window.postMessage({ __pilopsPro: 'token', token: auth }, window.location.origin);
          bearerToken = auth;
        }
      }
    } catch (e) { /* never let sniffing break the real app */ }
    return origFetch(...args);
  };

  /* ======================================================================
   * 2. API CLIENT
   * ==================================================================== */
  async function api(method, path, { params, body } = {}) {
    if (!bearerToken) {
      throw new Error('No auth token yet — click around the Pilops app once (e.g. open "Start a flight") so the token can be captured, then try again.');
    }
    let url = API_BASE + path;
    if (params) {
      const qs = new URLSearchParams(
        Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined && v !== null))
      ).toString();
      if (qs) url += '?' + qs;
    }
    // R5: every request has a timeout (reads 30 s, writes 60 s). R4: reads are retried up to 2 times
    // (network errors, timeouts, 429/5xx); writes are NEVER retried automatically.
    const isRead = method === 'GET';
    const timeoutMs = isRead ? 30000 : 60000;
    let resp = null, lastErr = null;
    for (let attempt = 0; attempt <= (isRead ? 2 : 0); attempt++) {
      if (attempt) await new Promise((r) => setTimeout(r, 400 * attempt));
      const ctl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctl ? setTimeout(() => ctl.abort(), timeoutMs) : null;
      try {
        resp = await origFetch(url, {
          method,
          headers: {
            'Authorization': bearerToken,
            'Content-Type': 'application/json',
          },
          body: body ? JSON.stringify(body) : undefined,
          signal: ctl ? ctl.signal : undefined,
        });
        lastErr = null;
        if (isRead && (resp.status === 429 || resp.status >= 500) && attempt < 2) { resp = null; lastErr = new Error(`${method} ${path} -> temporary error`); continue; }
        break;
      } catch (e) {
        resp = null;
        lastErr = (e && e.name === 'AbortError') ? new Error(`${method} ${path} timed out after ${timeoutMs / 1000}s`) : e;
      } finally { if (timer) clearTimeout(timer); }
    }
    if (!resp) throw lastErr || new Error(`${method} ${path} failed`);
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      if (resp.status === 401) {
        bearerToken = null; // stop reusing a dead token
        throw new Error('Your session token expired — click anywhere in the Pilops app (e.g. the sidebar) to refresh it, then try again.');
      }
      throw new Error(`${method} ${path} -> ${resp.status}: ${text}`);
    }
    return resp.status === 204 ? null : resp.json();
  }

  const Api = {
    listAircraft: () => api('GET', '/aircraft/list/user'),
    currentFlight: () => api('GET', '/flight/current'),
    createFlight: (aircraftId, companyId) =>
      api('POST', '/flight', { body: { aircraftId, companyId: companyId || '' } }),
    cancelFlight: (flightId) => api('DELETE', `/flight/${flightId}`),
    goodsFilter: (icao, flightId) =>
      api('GET', `/goods/${icao}/filter`, { params: { flightId } }),
    goodsPage: (icao, flightId, page, limit, sortBy, sortOrder, destination) =>
      api('GET', `/goods/${icao}`, { params: { flightId, page, limit, sortBy, sortOrder, destination } }),
    syncGoods: (flightId, goods) =>
      api('POST', '/goods/flight/sync', { body: { flightId, goods } }),
    // Same call Pilops' own refuel dialog makes (found in its app bundle). `fuel` is the CHANGE in lbs
    // (positive = add; Pilops' dialog sends a negative value to remove). Adding fuel costs P$; for company
    // aircraft the app charges the company account by default, which is what sending companyId does.
    refuel: (aircraftId, deltaLbs, companyId) =>
      api('POST', '/aircraft/refuel', { body: { aircraftId, fuel: deltaLbs, ...(companyId ? { companyId } : {}) } }),
    listRoutes: (companyId) =>
      api('GET', '/route/list', { params: { companyId } }),
    flightHistory: (page, pageSize) =>
      api('GET', '/flight/history', { params: { page, pageSize } }),
  };

  // Cancels a flight with the one endpoint that is known to work: DELETE /flight/{id}. (The old guessed
  // POST /flight/{id}/cancel fallback was removed so nothing writes to an endpoint nobody has seen.)
  function cancelFlightResilient(flightId) {
    return Api.cancelFlight(flightId);
  }

  /* ======================================================================
   * 2.5. AIRPORT DATABASE — used only to label the destination dropdown
   * with distance (mi), compass direction, and city/state. Pilops' own
   * API never hands us airport coordinates or municipality for an
   * arbitrary ICAO (only for airports that appear in a company's route
   * network, via /route/list), so this pulls a public, static ICAO
   * airport dataset (mwgg/Airports on GitHub — city/state/lat/lon per
   * ICAO, no API key, no rate limit) once per browser and caches it in
   * localStorage for 30 days. If the fetch fails for any reason (offline,
   * CSP, GitHub down), destination labels just fall back to plain ICAO —
   * this never blocks or breaks the rest of the tool.
   *
   * Fetching goes through GM_xmlhttpRequest (when the userscript manager
   * grants it) rather than plain fetch, since a plain fetch from page
   * context is bound by pilops.com's own CSP, which has no reason to
   * allow raw.githubusercontent.com. GM_xmlhttpRequest runs outside that
   * CSP. Falls back to plain fetch if GM_xmlhttpRequest isn't available,
   * which will simply fail quietly under a strict CSP.
   * ==================================================================== */
  const AIRPORTS_URL = 'https://raw.githubusercontent.com/mwgg/Airports/master/airports.json';
  const AIRPORT_DB_CACHE_KEY = 'plo_airport_db_v2';
  const AIRPORT_DB_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days — airport metadata rarely changes
  const DEST_LABEL_MAX_LEN = 72; // "length permitting" cutoff for appending city/state

  const gmRequest = typeof GM_xmlhttpRequest !== 'undefined'
    ? GM_xmlhttpRequest
    : (typeof GM !== 'undefined' && GM.xmlHttpRequest ? GM.xmlHttpRequest.bind(GM) : null);

  function crossOriginGet(url) {
    return new Promise((resolve, reject) => {
      if (gmRequest) {
        gmRequest({
          method: 'GET',
          url,
          timeout: 20000,
          onload: (r) => (r.status >= 200 && r.status < 300)
            ? resolve(r.responseText)
            : reject(new Error(`HTTP ${r.status}`)),
          onerror: () => reject(new Error('network error')),
          ontimeout: () => reject(new Error('timeout')),
        });
      } else {
        // Fallback: subject to pilops.com's CSP, may simply fail — that's fine.
        origFetch(url).then((r) => {
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          return r.text();
        }).then(resolve, reject);
      }
    });
  }

  // the full airport file is ~9 MB. That never fits in localStorage (about 5 MB), so the old cache never saved
  // and every page load / side panel open downloaded and parsed all 9 MB again. Keep only the 4 fields the tool uses (~2.5 MB).
  function slimAirportDb(db) {
    const out = {};
    for (const k in db) {
      const a = db[k];
      if (!a || typeof a.lat !== 'number' || typeof a.lon !== 'number') continue;
      out[k] = { city: a.city || '', state: a.state || '', lat: Math.round(a.lat * 1e4) / 1e4, lon: Math.round(a.lon * 1e4) / 1e4 };
    }
    return out;
  }

  let airportDbPromise = null;
  function loadAirportDb() {
    if (airportDbPromise) return airportDbPromise;
    airportDbPromise = (async () => {
      const t0 = performance.now();
      const done = (src) => console.info('[PRO Flight Planner] airport database: ' + src + ' in ' + Math.round(performance.now() - t0) + ' ms');
      // R2: nothing is stored in pilops.com's own localStorage any more. The extension's background worker (page)
      // or the side panel keeps the slimmed file in the extension's own storage for 30 days. Clean up older copies.
      try { localStorage.removeItem('plo_airport_db_v1'); localStorage.removeItem('plo_airport_db_v2'); } catch (e) { /* ignore */ }
      try {
        const text = await crossOriginGet(AIRPORTS_URL);
        const data = slimAirportDb(JSON.parse(text));
        done('extension cache or network');
        return data;
      } catch (e) {
        console.warn('[PRO Flight Planner] Airport DB unavailable \u2014 destination labels will be ICAO-only:', e.message);
        return null;
      }
    })();
    return airportDbPromise;
  }

  function getAirport(db, icao) {
    if (!db || !icao) return null;
    // Normalize case/whitespace before the lookup — the airport DB is keyed
    // by uppercase ICAO (e.g. "KJFK"), but different Pilops endpoints don't
    // necessarily return ICAO codes the same way. flight.from and job
    // destinations (used by the maps) happen to come back clean; the
    // /goods/{icao}/filter endpoint (used only by the Single Load dropdown)
    // apparently doesn't always, which silently broke distance/direction
    // there via a case-sensitive object-key miss, even though the DB itself
    // loaded fine.
    return db[String(icao).trim().toUpperCase()] || null;
  }

  function toRad(d) { return d * Math.PI / 180; }
  function toDeg(r) { return r * 180 / Math.PI; }

  function haversineMiles(lat1, lon1, lat2, lon2) {
    const R = 3958.8; // Earth radius, miles
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  // Nautical-mile sibling of haversineMiles above — the route planner's
  // burn models and Pilops' own job `.distance` fields are in nm, not
  // miles, so this (not haversineMiles) is what the free route planner's
  // haversine fallback uses.
  function haversineNm(lat1, lon1, lat2, lon2) {
    const R = 3440.065; // Earth radius, nm
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function initialBearingDeg(lat1, lon1, lat2, lon2) {
    const y = Math.sin(toRad(lon2 - lon1)) * Math.cos(toRad(lat2));
    const x = Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
      Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(toRad(lon2 - lon1));
    return (toDeg(Math.atan2(y, x)) + 360) % 360;
  }

  const COMPASS_8 = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
  function bearingToCompass8(deg) {
    return COMPASS_8[Math.round(deg / 45) % 8];
  }

  function formatCityState(ap) {
    if (!ap) return null;
    const parts = [];
    if (ap.city) parts.push(ap.city);
    if (ap.state) parts.push(ap.state);
    return parts.length ? parts.join(', ') : null;
  }

  /**
   * Builds a destination <option> label like:
   *   "KLAX | 2,469 mi | W | Los Angeles, California"
   * Distance/direction are omitted if either airport is missing from the
   * DB; city/state is appended only if the whole label still fits under
   * DEST_LABEL_MAX_LEN ("length permitting"), and omitted entirely if
   * unknown.
   */
  function formatDestinationLabel(icao, originAp, destAp) {
    const parts = [icao];
    if (originAp && destAp && isFinite(originAp.lat) && isFinite(destAp.lat)) {
      const miles = haversineMiles(originAp.lat, originAp.lon, destAp.lat, destAp.lon);
      const dir = bearingToCompass8(initialBearingDeg(originAp.lat, originAp.lon, destAp.lat, destAp.lon));
      parts.push(`${Math.round(miles).toLocaleString()} mi`);
      parts.push(dir);
    }
    const place = formatCityState(destAp);
    if (place) {
      const candidate = parts.concat([place]).join(' | ');
      if (candidate.length <= DEST_LABEL_MAX_LEN) parts.push(place);
    }
    return parts.join(' | ');
  }

  // Rows per page. 1,000 is the most Pilops accepts; if it refuses, or returns fewer jobs than it says exist,
  // the same download is redone at 100 per page.
  const GOODS_PAGE_LIMITS = [1000, 100]; // live test 2026-12-12: Pilops rejects limit above 1000 (HTTP 400 at 1250, 2000, 3000, 4000, 5000)
  const GOODS_CONCURRENCY = 2; // tested live: more parallel requests were slower
  // Cargo type setting (All / Passengers only / Cargo only). One setting: both selects (Single Load, Route Planner) mirror each other.
  const cargoTypeValue = () => { const e = document.getElementById('plo-cargo-type') || document.getElementById('plo-rt-cargo-type'); return e && /^(pax|cargo)$/.test(e.value) ? e.value : 'all'; };
  const byCargoType = (list) => { const v = cargoTypeValue(); return v === 'all' ? list : list.filter((g) => (v === 'pax') === (g.type === 'PASSENGER')); };
  async function fetchAllGoods(icao, flightId, destination) {
    return byCargoType(await fetchAllGoodsRaw(icao, flightId, destination));
  }
  async function fetchAllGoodsRaw(icao, flightId, destination) {
    const tries = GOODS_PAGE_LIMITS;
    let lastErr = null;
    for (const limit of tries) {
      try {
        const all = await fetchAllGoodsAt(icao, flightId, destination, limit);
        if (all) return all;
      } catch (e) {
        lastErr = e;
        if (/401|expired/.test(e.message || '')) throw e; // not a size problem
        console.warn(`[PRO Flight Planner] download at ${limit} per page failed (${e.message}); trying a smaller page size`);
      }
    }
    throw lastErr || new Error('Could not download the job list');
  }

  // Short-lived job-list cache for the route planners (2.5.0): re-planning within 2 minutes reuses the lists instead of
  // downloading them again. Keyed by airport + flight + destination. Find Best Load and Apply never use it (they need fresh jobs).
  const GOODS_CACHE_MS = 2 * 60 * 1000;
  const goodsCache = new Map();
  async function fetchAllGoodsCached(icao, flightId, destination) {
    const key = `${icao}|${flightId}|${destination || 'ANY'}`; // the cache holds ALL jobs; the cargo type is applied after
    const hit = goodsCache.get(key);
    if (hit && Date.now() - hit.at < GOODS_CACHE_MS) return byCargoType((await hit.p).slice());
    const p = fetchAllGoodsRaw(icao, flightId, destination);
    goodsCache.set(key, { at: Date.now(), p }); // the promise is stored, so a download already running is shared
    try { return byCargoType((await p).slice()); } catch (e) { goodsCache.delete(key); throw e; }
    finally { if (goodsCache.size > 60) { for (const [k, v] of goodsCache) { if (Date.now() - v.at >= GOODS_CACHE_MS) goodsCache.delete(k); } } }
  }
  // Background downloads one hop ahead (2.6.0): one at a time, so the main search is never slowed by a crowd of requests.
  let prefetchChain = Promise.resolve();
  function prefetchGoods(icao, flightId) {
    const hit = goodsCache.get(`${icao}|${flightId}|ANY`);
    if (hit && Date.now() - hit.at < GOODS_CACHE_MS) return;
    prefetchChain = prefetchChain.then(() => fetchAllGoodsCached(icao, flightId, 'ANY')).catch(() => {});
  }

  async function fetchAllGoodsAt(icao, flightId, destination, limit) {
    // A specific destination is asked of Pilops directly (the same `destination` filter Pilops' own list uses),
    // so only that airport's jobs are downloaded. The client-side filter below stays as a safety net.
    const serverDest = destination && destination !== 'ANY' ? destination : undefined;
    const first = await Api.goodsPage(icao, flightId, 1, limit, 'weight', 'asc', serverDest);
    let all = first.data.slice();
    const totalPages = (first.pagination && first.pagination.totalPages) || 1;
    const total = first.pagination && first.pagination.total;
    console.info(`[PRO Flight Planner] page size: asked ${limit}, first page returned ${first.data.length} rows, ${totalPages} page(s), pagination: ${JSON.stringify(first.pagination || null).slice(0, 160)}`);
    // at most GOODS_CONCURRENCY requests at a time
    const pages = [];
    for (let page = 2; page <= totalPages; page++) pages.push(page);
    const results = {};
    let next = 0;
    const conc = Math.min(8, Math.max(1, GOODS_CONCURRENCY));
    await Promise.all(Array.from({ length: conc }, async () => {
      while (next < pages.length) {
        const pg = pages[next++];
        results[pg] = await Api.goodsPage(icao, flightId, pg, limit, 'weight', 'asc', serverDest);
      }
    }));
    pages.forEach((pg) => { all = all.concat(results[pg].data); });
    // Pilops says how many jobs exist; if we got fewer, this page size did not work as expected: let the caller retry smaller.
    if (isFinite(total) && all.length < total) {
      console.warn(`[PRO Flight Planner] got ${all.length} of ${total} jobs at ${limit} per page`);
      return null;
    }
    if (destination && destination !== 'ANY') {
      all = all.filter((g) => g.destination === destination);
    }
    return all;
  }

  /* ======================================================================
   * 3. KNAPSACK — exact 0/1 optimization over two constraints:
   *      - remaining weight budget (lbs), shared by cargo + passengers
   *      - remaining seat count, consumed only by passenger jobs
   *
   * Two flavors:
   *   - optimizeLoad: one-shot version used by the single-stop tab.
   *   - buildFrontier/queryFrontier: split version used by the route
   *     planner, where the SAME airport's item list gets queried many
   *     times (once per path that passes through it) with DIFFERENT
   *     remaining-capacity budgets. Building the table is the expensive
   *     part; querying it for a given budget is a cheap O(1) lookup plus
   *     a short backtrack. Splitting these means we solve each airport's
   *     knapsack once no matter how many candidate routes visit it.
   *
   * Both the one-shot and table-building versions run inside a Web
   * Worker (WORKER_SOURCE below), not on the main thread.
   *
   * IMPORTANT: this used to be a sparse Pareto-frontier method (kept for
   * a while since it was fast for small/medium aircraft), but real-world
   * testing on a 186-seat, 76,414 lb airliner against ~293 real items
   * found it wasn't just slow — the frontier grew to 1.2M+ points after
   * only 95 items (doubling roughly every 20 items) and crashed the tab
   * outright ("Aw, Snap!") well before finishing. That's unbounded memory
   * growth, not a speed problem, so no amount of "run it in a worker"
   * fixes it — the algorithm itself had to change.
   *
   * Replaced with a dense, fixed-size DP table instead: dp[seats][weight]
   * = best value achievable using at most that many seats and that much
   * weight, built with the classic reverse-iteration 0/1 knapsack update
   * (in place, no per-item cloning) and a parallel `chosen` table for
   * backtracking which items were picked. Since item weights are already
   * integer lbs, this is fully EXACT (granularity 1) as long as the table
   * (seats+1) x (weight+1) stays under a memory budget; only if an
   * aircraft is big enough to exceed that budget do we coarsen the
   * weight buckets slightly (rounding to the nearest few lbs), which
   * trades a negligible sliver of precision for a hard bound on memory —
   * confirmed empirically against the sparse method on real data (values
   * matched exactly on every test case) and against the exact case that
   * used to crash (293 items, 186 seats: 4.8s, no crash, exact answer).
   * The table is also confirmed monotonic (dp[s][w] never decreases as s
   * or w increase — verified against 164,020 real cells with zero
   * violations), which is what lets the route planner build a table once
   * per airport and then cheaply query it at many different remaining
   * capacities as different candidate paths reach that airport.
   * ==================================================================== */
  const WORKER_SOURCE = `
    // Correct 0/1 knapsack reconstruction requires knowing, for the exact
    // (seats, weight) cell we care about, whether EACH item improved that
    // specific cell at the moment it was processed — which a single
    // "last item that touched this cell" pointer cannot answer once LATER
    // items also touch cells upstream of it (confirmed with real data:
    // that approach produced a backtrack with duplicate item ids, and a
    // reported value that didn't match the actual sum of those items —
    // exactly the source of a real payout mismatch a user hit in
    // production). The correct, standard technique: keep the full dp
    // table AFTER EACH item (a "snapshot"), then reconstruct by walking
    // items backward, comparing consecutive snapshots at the specific
    // cell being queried — if the value increased, that item was used.
    // This works for ANY (seats, weight) query, not just the global max,
    // which is exactly what the route planner needs (build once per
    // airport, query at whatever capacity remains along a given path).
    function chooseGranularity(itemsCount, maxWeightCap, maxSeatsCap, targetBytes) {
      const perItemCells = (maxSeatsCap + 1);
      const availableWBuckets = targetBytes / (4 * itemsCount * perItemCells);
      const cellsAtG1 = Math.floor(maxWeightCap) + 1;
      if (cellsAtG1 <= availableWBuckets) return 1;
      return Math.ceil((maxWeightCap + 1) / availableWBuckets);
    }

    function buildSnapshots(items, maxWeightCap, maxSeatsCap, targetBytes, id, reportProgress) {
      const n = items.length;
      const granularity = chooseGranularity(n, maxWeightCap, maxSeatsCap, targetBytes);
      const W = Math.floor(maxWeightCap / granularity);
      const S = maxSeatsCap;
      const rowSize = W + 1;
      const cellsPerSnap = (S + 1) * rowSize;
      const reportEvery = Math.max(1, Math.floor(n / 50));

      const snapshots = new Array(n);
      let dp = new Float32Array(cellsPerSnap);

      for (let i = 0; i < n; i++) {
        const item = items[i];
        const wt = Math.ceil(item.weight / granularity);
        const val = item.price;
        const k = item.type === 'PASSENGER' ? item.quantity : 0;
        if (wt <= W) {
          if (k === 0) {
            for (let s = 0; s <= S; s++) {
              const base = s * rowSize;
              for (let w = W; w >= wt; w--) {
                const cand = dp[base + w - wt] + val;
                if (cand > dp[base + w]) dp[base + w] = cand;
              }
            }
          } else {
            for (let s = S; s >= k; s--) {
              const base = s * rowSize, srcBase = (s - k) * rowSize;
              for (let w = W; w >= wt; w--) {
                const cand = dp[srcBase + w - wt] + val;
                if (cand > dp[base + w]) dp[base + w] = cand;
              }
            }
          }
        }
        snapshots[i] = dp.slice();
        if (reportProgress && (i % reportEvery === 0 || i === n - 1)) {
          self.postMessage({ id, type: 'progress', processed: i + 1, total: n });
        }
      }
      return { snapshots, rowSize, S, W, granularity, items };
    }

    function backtrack(snapshots, rowSize, targetS, targetW, items, granularity) {
      let bestVal, bestS = targetS, bestW = targetW;
      // 3.11.1: an airport with no eligible jobs builds zero snapshots — that
      // just means "nothing to pick up", not an error.
      if (!snapshots.length || targetS < 0 || targetW < 0) return { weight: 0, value: 0, ids: [] };
      bestVal = snapshots[snapshots.length - 1][targetS * rowSize + targetW];
      const ids = [];
      let cs = bestS, cw = bestW;
      for (let i = snapshots.length - 1; i >= 0; i--) {
        const curVal = snapshots[i][cs * rowSize + cw];
        const prevVal = i > 0 ? snapshots[i - 1][cs * rowSize + cw] : 0;
        if (curVal > prevVal + 1e-6) {
          const item = items[i];
          ids.push(item.id);
          cw -= Math.ceil(item.weight / granularity);
          cs -= (item.type === 'PASSENGER' ? item.quantity : 0);
        }
      }
      const byId = new Map(items.map((it) => [it.id, it])); // P5: Map lookup, not items.find
      const weight = ids.reduce((sum, iid) => sum + byId.get(iid).weight, 0);
      return { weight, value: bestVal, ids };
    }

    // Weights are rounded UP into buckets so a pick can never exceed the real
    // capacity; this then tops the load up with exact weights to use the room
    // that rounding left over. value is always the real sum of prices.
    function topUp(pick, items, maxWeight, maxSeats) {
      const used = new Set(pick.ids);
      const byId = new Map(items.map((x) => [x.id, x]));
      let weight = pick.weight;
      let seats = pick.ids.reduce((s, iid) => { const it = byId.get(iid); return s + (it.type === 'PASSENGER' ? it.quantity : 0); }, 0);
      const rest = items.filter((it) => !used.has(it.id)).sort((x, y) => (y.price / Math.max(1, y.weight)) - (x.price / Math.max(1, x.weight)));
      const ids = pick.ids.slice();
      for (const it of rest) {
        const k = it.type === 'PASSENGER' ? it.quantity : 0;
        if (weight + it.weight <= maxWeight && seats + k <= maxSeats) { ids.push(it.id); weight += it.weight; seats += k; }
      }
      const value = ids.reduce((s, iid) => s + byId.get(iid).price, 0);
      return { weight, value, ids };
    }

    // P4: scale the memory budgets to the computer (navigator.deviceMemory is GB, capped at 8 by Chrome).
    // A smaller budget only means coarser weight buckets; a pick can never exceed capacity.
    const DEVICE_GB = (self.navigator && self.navigator.deviceMemory) || 8;
    const MEM_SCALE = DEVICE_GB >= 8 ? 1 : DEVICE_GB >= 4 ? 0.5 : 0.25;
    const tableStore = new Map(); // tableId -> built snapshot table, for repeated route-planner queries
    let tableIdCounter = 0;

    self.onmessage = function (e) {
      const { id, type, payload } = e.data;
      try {
        if (type === 'optimizeLoad' && (!payload.items || payload.items.length === 0)) {
          // 3.11.1: no jobs to choose from -> empty load instead of a crash.
          self.postMessage({ id, type: 'done', ok: true, result: { weight: 0, value: 0, ids: [] } });
        } else if (type === 'optimizeLoad') {
          // One-shot: generous memory budget since it's used once and freed immediately.
          const built = buildSnapshots(payload.items, payload.maxWeight, payload.maxSeats, 400 * 1024 * 1024 * MEM_SCALE, id, true);
          const n = built.snapshots.length;
          const finalDp = built.snapshots[n - 1];
          let bestVal = 0, bestS = 0, bestW = 0;
          for (let s = 0; s <= built.S; s++) {
            const base = s * built.rowSize;
            for (let w = 0; w <= built.W; w++) {
              if (finalDp[base + w] > bestVal) { bestVal = finalDp[base + w]; bestS = s; bestW = w; }
            }
          }
          const result = topUp(backtrack(built.snapshots, built.rowSize, bestS, bestW, built.items, built.granularity), built.items, payload.maxWeight, payload.maxSeats);
          self.postMessage({ id, type: 'done', ok: true, result });
        } else if (type === 'buildFrontier') {
          // Kept IN THE WORKER (not transferred back) and referenced by a
          // handle — a route search queries the same airport's table many
          // times at different remaining capacities as it explores
          // different paths, and repeatedly transferring a sizeable table
          // back and forth would mean re-cloning it every query (transfer
          // is a one-way move, not reusable). Tighter memory budget than
          // the one-shot case since several airports' tables can be held
          // at once during a single route search.
          const built = buildSnapshots(payload.items, payload.maxWeightCap, payload.maxSeatsCap, 150 * 1024 * 1024 * MEM_SCALE, id, true);
          const tableId = 'tbl' + (++tableIdCounter);
          tableStore.set(tableId, built);
          self.postMessage({ id, type: 'done', ok: true, result: { tableId } });
        } else if (type === 'queryFrontier') {
          const built = tableStore.get(payload.tableId);
          if (!built) throw new Error('Unknown frontier table (worker may have been reset)');
          const s = Math.max(0, Math.min(Math.floor(payload.maxSeats), built.S));
          const w = Math.max(0, Math.min(Math.floor(payload.maxWeight / built.granularity), built.W));
          const result = topUp(backtrack(built.snapshots, built.rowSize, s, w, built.items, built.granularity), built.items, payload.maxWeight, payload.maxSeats);
          self.postMessage({ id, type: 'done', ok: true, result });
        } else if (type === 'clearTables') {
          tableStore.clear();
          self.postMessage({ id, type: 'done', ok: true, result: null });
        } else {
          throw new Error('Unknown worker task: ' + type);
        }
      } catch (err) {
        self.postMessage({ id, type: 'done', ok: false, error: err.message });
      }
    };
  `;

  let knapsackWorker = null;
  let workerMsgId = 0;
  const pendingWorkerCalls = new Map(); // id -> { resolve, reject, onProgress }

  function makeFreshWorker() {
    let w;
    if (PRO_MODE === 'panel') {
      // Extension pages cannot start blob: workers, so the same worker code ships as a file (made by build.py).
      w = new Worker(chrome.runtime.getURL('src/knapsack-worker.js'));
    } else {
      const blob = new Blob([WORKER_SOURCE], { type: 'application/javascript' });
      w = new Worker(URL.createObjectURL(blob));
    }
    w.onmessage = (e) => {
      const { id, type, ok, result, error, processed, total } = e.data;
      const p = pendingWorkerCalls.get(id);
      if (!p) return;
      if (type === 'progress') { if (p.onProgress) p.onProgress(processed, total); return; }
      pendingWorkerCalls.delete(id);
      if (ok) p.resolve(result); else p.reject(new Error(error));
    };
    w.onerror = (e) => {
      for (const [, p] of pendingWorkerCalls) p.reject(new Error('Worker error: ' + e.message));
      pendingWorkerCalls.clear();
    };
    return w;
  }

  function getKnapsackWorker() {
    if (!knapsackWorker) knapsackWorker = makeFreshWorker();
    return knapsackWorker;
  }

  // Killing and replacing the worker is the only reliable way to actually
  // stop mid-computation (there's no cooperative-cancellation hook inside
  // a synchronous loop) — fine here since each task is independent.
  function cancelCurrentWorkerTask() {
    if (knapsackWorker) knapsackWorker.terminate();
    for (const [, p] of pendingWorkerCalls) p.reject(new Error('__CANCELLED__'));
    pendingWorkerCalls.clear();
    knapsackWorker = makeFreshWorker();
  }

  function runInWorker(type, payload, onProgress) {
    return new Promise((resolve, reject) => {
      const id = ++workerMsgId;
      pendingWorkerCalls.set(id, { resolve, reject, onProgress });
      getKnapsackWorker().postMessage({ id, type, payload });
    });
  }

  function optimizeLoad(items, maxWeight, maxSeats, onProgress) {
    return runInWorker('optimizeLoad', { items, maxWeight, maxSeats }, onProgress);
  }

  const MAX_SAME_DEST_CANDIDATES = 40; // cap distinct destinations evaluated, for responsiveness at busy airports

  /**
   * For the Single Load "same destination only" checkbox: groups available
   * jobs by destination, runs a full knapsack solve per destination against
   * the SAME weight/seat budget (within one destination there's no reason
   * to prefer anything but the highest raw payout — you're flying that
   * distance regardless of exactly which jobs you carry), and returns
   * whichever destination comes out on top by `scoreMode`: 'total' (raw
   * dollars) or 'per-distance' (dollars per nm to that destination — so a
   * closer, somewhat-less-lucrative destination can beat a distant big
   * payout). Capped to the top MAX_SAME_DEST_CANDIDATES destinations,
   * pre-ranked by the SAME scoreMode, so a busy airport with dozens of
   * distinct destinations doesn't mean dozens of full solves, and the cap
   * doesn't quietly favor raw totals even when per-distance was asked for.
   */
  async function findBestSingleDestinationLoad(items, maxWeight, maxSeats, onProgress, scoreMode, roomFor) {
    const byDest = new Map();
    for (const it of items) {
      if (!byDest.has(it.destination)) byDest.set(it.destination, []);
      byDest.get(it.destination).push(it);
    }

    // Dollars for 'total'; dollars-per-nm for 'per-distance' (using the
    // group's own first known-distance item — same distance for every item
    // to the same destination in practice). Falls back to raw dollars if no
    // item in the group has a usable distance, rather than dividing by zero
    // or excluding the destination outright.
    function densityScore(groupItems, value) {
      if (scoreMode !== 'per-distance') return value;
      const distItem = groupItems.find((it) => isFinite(it.distance) && it.distance > 0);
      return distItem ? value / distItem.distance : value;
    }

    const groups = Array.from(byDest.entries())
      .map(([dest, groupItems]) => ({ dest, items: groupItems, totalValue: groupItems.reduce((s, it) => s + it.price, 0) }))
      .sort((a, b) => densityScore(b.items, b.totalValue) - densityScore(a.items, a.totalValue))
      .slice(0, MAX_SAME_DEST_CANDIDATES);

    let best = null, bestScore = -Infinity;
    for (let i = 0; i < groups.length; i++) {
      if (onProgress) onProgress(i, groups.length);
      const g = groups[i];
      let pick;
      const room = roomFor ? roomFor(g.dest) : maxWeight; // 2.16.0: each destination can have its own room (fuel differs per trip)
      if (room == null || room <= 0) continue; // out of range for this plane, or no room left after its fuel
      try {
        pick = await optimizeLoad(g.items, room, maxSeats);
      } catch (e) { continue; } // skip a destination the worker couldn't solve rather than aborting the whole comparison
      const score = densityScore(g.items, pick.value);
      if (!best || score > bestScore) { best = { dest: g.dest, result: pick, items: g.items }; bestScore = score; }
    }
    return best; // { dest, result: {weight, value, ids}, items } | null — result.value is always real dollars
  }

  // Returns a small handle ({tableId, items}) — the actual snapshot table
  // stays IN THE WORKER, since a route search queries the same airport's
  // table many times at different remaining capacities as it explores
  // different paths, and a transfer is a one-way move: we'd have to
  // re-clone a sizeable table on every single query if we handed it back
  // and forth each time instead.
  async function buildFrontier(items, maxWeightCap, maxSeatsCap, onProgress) {
    const { tableId } = await runInWorker('buildFrontier', { items, maxWeightCap, maxSeatsCap }, onProgress);
    return { tableId, items };
  }

  // Clears any per-airport tables held in the worker from a previous route
  // search, so repeated "Plan Route" clicks in one session don't
  // accumulate memory for airports no longer being searched.
  function clearFrontierTables() {
    return runInWorker('clearTables', {});
  }

  // Rough, honestly-labeled estimate — seat count is the strongest signal
  // we've observed (it multiplies the per-item work directly), but actual
  // runtime also depends heavily on the specific price/weight mix (two
  // real ~120-170 item test cases at similar scale took 5s and 85s+
  // respectively), so this is a category guess to set expectations, not a
  // real prediction. The actual progress bar during a run is trustworthy;
  // this note is not.
  function estimateRuntimeLabel(seats) {
    if (seats <= 8) return 'Should be instant.';
    if (seats <= 25) return 'Usually a few seconds.';
    if (seats <= 50) return 'Could take up to 30 seconds or so.';
    return 'Large aircraft \u2014 finding the exact optimal load can take a while (seconds to around a minute).';
  }

  // Round-trips to the worker (cheap — O(items) backtrack against the
  // table it's already holding for this tableId).
  function queryFrontier(frontier, maxWeight, maxSeats) {
    return runInWorker('queryFrontier', { tableId: frontier.tableId, maxWeight, maxSeats });
  }

  /* ======================================================================
   * 4. ROUTE GRAPH — your company's defined route network as a small,
   * fixed directed graph (edges = routes from /route/list). Distance for
   * each edge comes straight from a live job's own `distance` field
   * (exact, not computed) whenever one exists; only falls back to a
   * haversine estimate for a route that has literally never had cargo
   * posted, and that fallback is flagged so it's never silently mixed in
   * as authoritative.
   * ==================================================================== */
  // 2.7.0: building the graph is now cheap (one request). Distances start as straight-line estimates; exact distances
  // from live jobs are filled in later by sampleGraphDistances, and only for airports a plan can actually depart from.
  // Prefer hopping: drop a direct edge X->Z when the company also has X->Y and Y->Z (Y is neither X nor Z).
  function dropShortcuts(graph) {
    const out = new Map();
    graph.forEach((e) => { if (!out.has(e.from)) out.set(e.from, new Set()); out.get(e.from).add(e.to); });
    return graph.filter((e) => {
      for (const y of (out.get(e.from) || [])) { if (y !== e.from && y !== e.to && out.get(y) && out.get(y).has(e.to)) return false; }
      return true;
    });
  }
  const preferHopOn = () => !!(document.getElementById('plo-prefer-hop') || {}).checked;
  const routeShape = (g) => { const f = betaFilterGraph(g); return preferHopOn() ? dropShortcuts(f) : f; };

  async function buildRouteGraph(companyId, sampleFlightId) {
    const routes = await Api.listRoutes(companyId);
    const graph = [];
    for (const r of routes) {
      const toRad = (d) => d * Math.PI / 180;
      const R = 3440.065; // nm
      const lat1 = Number(r.origin.latitude), lon1 = Number(r.origin.longitude);
      const lat2 = Number(r.destination.latitude), lon2 = Number(r.destination.longitude);
      const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
      const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
      graph.push({
        routeId: r.id, icao: r.icao, from: r.origin.locationIcao, to: r.destination.locationIcao,
        distance: Math.round(R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))), distanceSource: 'haversine_fallback',
        hasJobs: (r.availableCargo > 0 || r.availablePassengers > 0),
      });
    }
    return graph;
  }

  // Airports a plan can depart from: the start, plus everything reachable in fewer than maxHops hops (the last airport
  // only receives jobs). No hop limit = every airport in the network.
  function departureAirports(graph, startAirport, maxHops) {
    const out = {};
    graph.forEach((e) => { (out[e.from] = out[e.from] || []).push(e.to); });
    const seen = new Set([startAirport]);
    let frontier = [startAirport];
    if (maxHops == null) {
      graph.forEach((e) => { seen.add(e.from); seen.add(e.to); });
      return Array.from(seen).filter((a) => out[a]);
    }
    for (let depth = 1; depth < maxHops; depth++) {
      const next = [];
      frontier.forEach((a) => (out[a] || []).forEach((b) => { if (!seen.has(b)) { seen.add(b); next.push(b); } }));
      frontier = next;
    }
    return Array.from(seen).filter((a) => out[a]);
  }

  // Downloads (2 airports at a time, into the job cache) the airports in departureAirports and takes the exact route
  // distance from a live job. Edges that already have an exact distance are left alone, so the cached graph improves over time.
  async function sampleGraphDistances(graph, startAirport, maxHops, flightId) {
    const todo = departureAirports(graph, startAirport, maxHops)
      .filter((o) => graph.some((e) => e.from === o && e.hasJobs && e.distanceSource !== 'sampled'));
    let next = 0;
    const gconc = 2;
    await Promise.all(Array.from({ length: gconc }, async () => {
      while (next < todo.length) {
        const o = todo[next++];
        let goods = [];
        try { goods = await fetchAllGoodsCached(o, flightId, 'ANY'); }
        catch (e) { if (/401|expired/.test(e.message || '')) throw e; continue; /* keep the estimate */ }
        graph.forEach((e) => {
          if (e.from !== o || !e.hasJobs) return;
          const match = goods.find((g) => g.routeId === e.routeId);
          if (match && match.distance != null) { e.distance = match.distance; e.distanceSource = 'sampled'; }
        });
      }
    }));
    return todo.length;
  }

  /* ======================================================================
   * 5. FUEL/TIME BURN MODELS — fit per aircraft type from your own real
   * flight history (usedFuel, distance, startedAt/finishedAt). Burn-per-nm
   * isn't constant — climb/descent eats a fixed chunk of fuel and time
   * regardless of distance, so short hops burn more per nm than long ones.
   * We fit fuel ≈ A + B*distance and time(hrs) ≈ C + D*distance by linear
   * regression when there's enough history (>=8 flights) to trust a
   * 2-parameter fit; below that a small sample can produce physically
   * nonsensical results (a negative time intercept was observed with only
   * 4 samples during testing), so we fall back to a flat ratio instead,
   * and clamp regression outputs to be non-negative either way.
   * ==================================================================== */
  const MIN_SAMPLES_FOR_REGRESSION = 8;

  function linreg(points) {
    const n = points.length;
    const sumX = points.reduce((s, p) => s + p[0], 0);
    const sumY = points.reduce((s, p) => s + p[1], 0);
    const sumXY = points.reduce((s, p) => s + p[0] * p[1], 0);
    const sumXX = points.reduce((s, p) => s + p[0] * p[0], 0);
    const den = n * sumXX - sumX * sumX;
    if (!(n >= 2) || !isFinite(den) || Math.abs(den) < 1e-9) return null; // all distances equal: no line can be fitted
    const b = (n * sumXY - sumX * sumY) / den;
    const a = (sumY - b * sumX) / n;
    return (isFinite(a) && isFinite(b)) ? { a, b } : null;
  }

  function flatAvg(points) {
    const ratios = points.map((p) => p[1] / p[0]).filter((r) => isFinite(r));
    return ratios.length ? ratios.reduce((s, r) => s + r, 0) / ratios.length : 0;
  }

  async function fitBurnModels() {
    const history = await Api.flightHistory(1, 100);
    const byType = {};
    const byCategory = {};
    (history.flightHistoryInfo || []).forEach((f) => {
      const typeName = f.aircraft && f.aircraft.type && f.aircraft.type.name;
      const category = f.aircraft && f.aircraft.type && f.aircraft.type.category;
      if (!typeName || !f.distance || !f.startedAt || !f.finishedAt) return;
      const hours = (new Date(f.finishedAt) - new Date(f.startedAt)) / 3600000;
      const point = { distance: f.distance, usedFuel: f.usedFuel, hours };
      (byType[typeName] = byType[typeName] || []).push(point);
      if (category) (byCategory[category] = byCategory[category] || []).push(point);
    });

    function fit(flights) {
      flights = flights.filter((f) => isFinite(f.distance) && f.distance > 0 && isFinite(f.usedFuel) && f.usedFuel >= 0 && isFinite(f.hours) && f.hours >= 0);
      const fuelPoints = flights.map((f) => [f.distance, f.usedFuel]);
      const timePoints = flights.map((f) => [f.distance, f.hours]);
      const fm = flights.length >= MIN_SAMPLES_FOR_REGRESSION ? linreg(fuelPoints) : null;
      const tm = fm ? linreg(timePoints) : null;
      if (fm && tm) {
        return {
          count: flights.length, method: 'regression',
          fuelA: Math.max(0, fm.a), fuelB: Math.max(0.01, fm.b),
          timeA: Math.max(0, tm.a), timeB: Math.max(0.001, tm.b),
        };
      }
      return {
        count: flights.length, method: 'flat_average',
        fuelA: 0, fuelB: flatAvg(fuelPoints), timeA: 0, timeB: flatAvg(timePoints),
      };
    }

    const models = {};
    Object.entries(byType).forEach(([type, flights]) => { const m = fit(flights); if (m.count) models[type] = m; });
    const categoryModels = {};
    Object.entries(byCategory).forEach(([cat, flights]) => { const m = fit(flights); if (m.count) categoryModels[cat] = m; });
    return { byType: models, byCategory: categoryModels };
  }

  function getBurnModel(burnModels, aircraftType) {
    if (burnModels.byType[aircraftType.name]) return { model: burnModels.byType[aircraftType.name], source: aircraftType.name };
    if (burnModels.byCategory[aircraftType.category]) return { model: burnModels.byCategory[aircraftType.category], source: `${aircraftType.category} average (no history for this exact type)` };
    return null;
  }

  /* ======================================================================
   * 6. ROUTE SEARCH — branch-and-bound over the (small, fixed) company
   * route graph. Exhaustive rather than heuristic: with ~14 edges the
   * branching factor is tiny, so exact search stays fast even at 10 hops
   * (confirmed under a few ms once each airport's frontier is cached).
   * A stop's manifest carries forward hop to hop; items only get counted
   * as profit once delivered at their actual destination, matching how
   * cargo really persists on the aircraft in Pilops. Fuel is topped up
   * exactly enough for each leg as needed (refueling is available almost
   * anywhere), and its cost is deducted from running profit immediately.
   * ==================================================================== */
  async function searchBestRoute({ graph, startAirport, budget, aircraft, burnModel, sampleFlightId, fuelPricePerLb, frontierCache, goodsById, onProgress, onBest, existingGoods, nextStopOnly }) {
    const validRouteIds = new Set(graph.map((e) => e.routeId));
    const edgesByOrigin = {};
    graph.forEach((e) => { (edgesByOrigin[e.from] = edgesByOrigin[e.from] || []).push(e); });
    const existingIds = new Set((existingGoods || []).map((g) => g.id));
    const routeGoodsCache = {}; // icao -> eligible route jobs there (fetched once, filtered per next stop if needed)

    // 3.11.1 "Next stop only": the table for an airport is built per next
    // destination (key "KDEN>KMSP"), holding only jobs going to that next
    // stop, so nothing is picked up for a later stop on the route.
    async function getFrontierAt(icao, nextIcao) {
      const key = frontierKey(icao, nextIcao, nextStopOnly);
      if (frontierCache[key]) return frontierCache[key];
      if (!routeGoodsCache[icao]) {
        const goods = await fetchAllGoodsCached(icao, sampleFlightId, 'ANY');
        // Same reasoning as the single-load tab: Pilops' availability listing
        // still includes items already staged on this flight, so exclude
        // them at the starting airport or the optimizer could double-count
        // their weight/seats against capacity that's already spoken for.
        routeGoodsCache[icao] = goods.filter((g) => g.routeId && validRouteIds.has(g.routeId) && !existingIds.has(g.id));
      }
      const items = nextStopOnly ? routeGoodsCache[icao].filter((g) => g.destination === nextIcao) : routeGoodsCache[icao];
      goodsById[key] = new Map(items.map((g) => [g.id, g]));
      frontierCache[key] = await buildFrontier(
        items, aircraft.type.cargo, aircraft.type.pax,
        onProgress ? (processed, total) => onProgress(icao, processed, total) : null
      );
      return frontierCache[key];
    }

    let best = { profit: -Infinity, path: [] };
    let nodesExplored = 0;
    const pickMemo = new Map(); // `${airport}|${remWeight}|${remSeats}` -> frontier query result

    async function dfs(airport, hoursUsed, hopsUsed, distUsed, onboard, weightUsed, seatsUsed, profit, path, fuelOnboard, takenAt, trail) {
      nodesExplored++;
      let newOnboard = [];
      for (const item of onboard) {
        if (item.destination === airport) {
          profit += item.price; weightUsed -= item.weight;
          if (item.type === 'PASSENGER') seatsUsed -= item.quantity;
        } else newOnboard.push(item);
      }
      onboard = newOnboard;
      if (profit > best.profit) { best = { profit, path: path.slice(), trail: trail.slice() }; if (onBest) onBest(best, airport); }

      const budgetExceeded = (budget.maxHops != null && hopsUsed >= budget.maxHops) ||
        (budget.maxHours != null && hoursUsed >= budget.maxHours) ||
        (budget.maxDistance != null && distUsed >= budget.maxDistance);
      if (budgetExceeded) return;

      const remSeats = Math.max(0, aircraft.type.pax - seatsUsed);

      const edges = edgesByOrigin[airport] || [];
      if (typeof prefetchGoods === 'function') edges.forEach((e) => prefetchGoods(e.to, sampleFlightId)); // warm the next hop in the background
      for (const edge of edges) {
        const frontier = await getFrontierAt(airport, edge.to);
        const fKey = frontierKey(airport, edge.to, nextStopOnly);
        const byId = goodsById[fKey];
        const requiredFuel = burnModel.fuelA + burnModel.fuelB * edge.distance;
        const requiredTime = burnModel.timeA + burnModel.timeB * edge.distance;
        if (requiredFuel > aircraft.type.fuelCapacity) continue; // impossible even with a full tank
        const delta = Math.max(0, requiredFuel - fuelOnboard);
        const fuelCost = delta * fuelPricePerLb;
        const newHours = hoursUsed + requiredTime;
        const newHops = hopsUsed + 1;
        const newDist = distUsed + edge.distance;
        if (budget.maxHops != null && newHops > budget.maxHops) continue;
        if (budget.maxHours != null && newHours > budget.maxHours) continue;
        if (budget.maxDistance != null && newDist > budget.maxDistance) continue;

        // Fuel weighs against the same 100% as cargo, so room for cargo is
        // whatever's left after the fuel this aircraft will actually be
        // carrying when it takes off on THIS leg (what's onboard, topped up
        // to what the leg needs). That depends on which leg is chosen, so the
        // pick happens per-edge rather than once per airport. The frontier
        // is already built per airport, so this is just an extra table
        // lookup — memoized below since different DFS branches reach the
        // same (airport, room, seats) state constantly.
        const fuelAtDeparture = fuelOnboard + delta;
        const remWeight = Math.max(0, aircraft.type.cargo - fuelAtDeparture - weightUsed);
        // A job can only be flown (and paid) once. When this airport was already visited earlier on this path, the
        // jobs picked up then are gone, so they are left out here (exact one-shot solve over what remains).
        // The first visit uses the shared table as before.
        const prior = takenAt[airport];
        let pick;
        if (prior && prior.size) {
          const sig = Array.from(prior).sort().join(',');
          const memoKeyX = `${fKey}|x|${sig}|${remWeight.toFixed(2)}|${remSeats}`;
          pick = pickMemo.get(memoKeyX);
          if (!pick) {
            const left = Array.from(byId.values()).filter((g) => !prior.has(g.id));
            pick = left.length ? await optimizeLoad(left, remWeight, remSeats) : { weight: 0, value: 0, ids: [] };
            pickMemo.set(memoKeyX, pick);
          }
        } else {
          const memoKey = `${fKey}|${remWeight.toFixed(2)}|${remSeats}`;
          pick = pickMemo.get(memoKey);
          if (!pick) { pick = await queryFrontier(frontier, remWeight, remSeats); pickMemo.set(memoKey, pick); }
        }

        const pickedItems = pick.ids.map((id) => byId.get(id));
        const onboardAfterPickup = onboard.concat(pickedItems);
        const weightAfterPickup = weightUsed + pick.weight;
        const seatsAfterPickup = seatsUsed + pickedItems.filter((g) => g.type === 'PASSENGER').reduce((s, g) => s + g.quantity, 0);

        const takenNext = pick.ids.length ? Object.assign({}, takenAt, { [airport]: new Set([...(prior || []), ...pick.ids]) }) : takenAt;
        await dfs(edge.to, newHours, newHops, newDist, onboardAfterPickup, weightAfterPickup, seatsAfterPickup, profit - fuelCost, path.concat([edge]), fuelAtDeparture - requiredFuel, takenNext,
          trail.concat([{ airport, to: edge.to, distance: edge.distance, picked: pick.ids.length, pickedValue: pick.value || 0, pickedWeight: pick.weight || 0 }]));
      }
    }

    const initialWeight = (existingGoods || []).reduce((s, g) => s + g.weight, 0);
    const initialSeats = (existingGoods || []).filter((g) => g.type === 'PASSENGER').reduce((s, g) => s + g.quantity, 0);
    await dfs(startAirport, 0, 0, 0, (existingGoods || []).slice(), initialWeight, initialSeats, 0, [], aircraft.fuel, {}, []);
    return { best, nodesExplored };
  }

  // Replays the single winning path (cheap — one path, not the whole search
  // tree) to produce a stop-by-stop itinerary for display: what's delivered
  // and picked up at each airport, and each leg's fuel cost/time.
  // Cache key for an airport's job table: per airport normally, per
  // airport + next stop when the Route Planner's "Next stop only" is on.
  function frontierKey(icao, nextIcao, nextStopOnly) {
    return nextStopOnly ? `${icao}>${nextIcao}` : icao;
  }

  async function buildItinerary({ path, startAirport, aircraft, burnModel, fuelPricePerLb, frontierCache, goodsById, existingGoods, nextStopOnly }) {
    let airport = startAirport;
    let onboard = (existingGoods || []).slice();
    let weightUsed = onboard.reduce((s, g) => s + g.weight, 0);
    let seatsUsed = onboard.filter((g) => g.type === 'PASSENGER').reduce((s, g) => s + g.quantity, 0);
    let fuelOnboard = aircraft.fuel, profit = 0;
    const stops = [];
    const takenAt = {}; // icao -> ids already picked up there earlier in this itinerary (a job is flown and paid only once)

    // `departEdge` is the leg this stop is about to fly (null for the final
    // stop). The pickup depends on it: cargo room is whatever's left of the
    // 100% after the fuel the aircraft will be carrying at takeoff on that leg
    // — same math as searchBestRoute's DFS, so what's displayed matches what
    // was searched. The final stop only delivers; nothing picked up there
    // would ever be flown anywhere, so it no longer lists a pointless pickup.
    async function processStop(atAirport, departEdge, laterStops) {
      const delivered = onboard.filter((i) => i.destination === atAirport);
      onboard = onboard.filter((i) => i.destination !== atAirport);
      const deliveredProfit = delivered.reduce((s, i) => s + i.price, 0);
      profit += deliveredProfit;
      weightUsed -= delivered.reduce((s, i) => s + i.weight, 0);
      seatsUsed -= delivered.filter((i) => i.type === 'PASSENGER').reduce((s, i) => s + i.quantity, 0);

      let pickedItems = [], pickedValue = 0, fuelAtDeparture = fuelOnboard;
      if (departEdge) {
        const requiredFuel = burnModel.fuelA + burnModel.fuelB * departEdge.distance;
        fuelAtDeparture = fuelOnboard + Math.max(0, requiredFuel - fuelOnboard);
        const fKey = frontierKey(atAirport, departEdge.to, nextStopOnly);
        const frontier = frontierCache[fKey];
        const byId = goodsById[fKey];
        const remWeight = Math.max(0, aircraft.type.cargo - fuelAtDeparture - weightUsed);
        const remSeats = Math.max(0, aircraft.type.pax - seatsUsed);
        // 3.11.3: the search above uses each airport's shared table (coarse
        // weight buckets, built once and queried many times) only to CHOOSE
        // the path. The load actually shown for each stop is then solved
        // with the same one-shot solver Single Load uses, at this stop's exact
        // remaining room, and only over jobs bound for a later stop on the
        // chosen path (a job to an airport this route never reaches would
        // never pay out).
        const gone = takenAt[atAirport];
        const eligible = byId ? Array.from(byId.values()).filter((g) => laterStops.has(g.destination) && !(gone && gone.has(g.id))) : [];
        const pick = (frontier && eligible.length) ? await optimizeLoad(eligible, remWeight, remSeats) : { weight: 0, value: 0, ids: [] };
        pickedItems = pick.ids.map((id) => byId.get(id));
        pickedValue = pick.value;
        takenAt[atAirport] = new Set([...(gone || []), ...pick.ids]);
        onboard = onboard.concat(pickedItems);
        weightUsed += pick.weight;
        seatsUsed += pickedItems.filter((i) => i.type === 'PASSENGER').reduce((s, i) => s + i.quantity, 0);
      }

      stops.push({
        airport: atAirport, delivered, deliveredProfit, pickedUp: pickedItems, pickedValue, weightUsed, seatsUsed,
        // Takeoff weight as a share of the aircraft's capacity (cargo + fuel) — shown in the route summary.
        departFuelLbs: fuelAtDeparture,
        departLoadPct: aircraft.type.cargo > 0 ? Math.round(((weightUsed + fuelAtDeparture) / aircraft.type.cargo) * 100) : null,
      });
    }

    for (let k = 0; k < path.length; k++) {
      const edge = path[k];
      await processStop(airport, edge, new Set(path.slice(k).map((e) => e.to)));
      const requiredFuel = burnModel.fuelA + burnModel.fuelB * edge.distance;
      const requiredTime = burnModel.timeA + burnModel.timeB * edge.distance;
      const delta = Math.max(0, requiredFuel - fuelOnboard);
      const fuelCost = delta * fuelPricePerLb;
      profit -= fuelCost;
      fuelOnboard = fuelOnboard - requiredFuel + delta;
      const departing = stops[stops.length - 1];
      departing.departEdge = edge;
      departing.departFuelBought = delta;
      departing.departFuelCost = fuelCost;
      departing.departHours = requiredTime;
      airport = edge.to;
    }
    await processStop(airport, null);
    return { stops, totalProfit: profit };
  }

  /* ======================================================================
   * 6.5 FREE ROUTE SEARCH — same stop-by-stop itinerary shape as the
   * company route planner above ({stops, totalProfit}, reusing the exact
   * same renderRouteSummary/renderRouteMap/applyFirstLeg), but with no
   * company route network required.
   *
   * The company planner's exhaustive branch-and-bound (searchBestRoute)
   * only works because the company graph is small and fixed (~14 edges).
   * Here there's no graph up front at all — "reachable destinations" are
   * whatever cargo/passenger jobs are actually posted at each airport
   * right now, discovered live, and that branching factor can be dozens
   * of distinct destinations at a busy field. Exhaustively searching that
   * several hops deep isn't tractable, so this makes a GREEDY,
   * one-hop-lookahead choice at every stop instead: evaluate the best
   * knapsack-optimized load to each candidate destination (capped to the
   * top MAX_FREE_ROUTE_CANDIDATES by total value, for responsiveness),
   * pick whichever nets the most profit for that single hop, and commit
   * to it before moving on. This is a locally-greedy approximation, NOT
   * guaranteed globally optimal like the company planner's exhaustive
   * search — flagged as such in the UI, not just here.
   *
   * Fuel reserve: `reserveFuelLbs` is a DEPARTURE floor re-applied at
   * every stop — top up to at least this much before each leg (more if
   * the leg itself needs more fuel than that), not a continuous
   * mid-flight constraint, since refueling only happens on the ground
   * between legs. That reserved weight is subtracted from the aircraft's
   * weight budget before evaluating cargo at each stop, so a higher
   * reserve directly means less room for cargo — the "taken into the
   * calculation" part of the ask.
   * ==================================================================== */
  const MAX_FREE_ROUTE_CANDIDATES = 20; // cap per-stop candidate destinations evaluated with a full knapsack solve
  const DIRECTION_ALIGNMENT_THRESHOLD = 0.3; // cos(angle) cutoff \u2248 within \u00b172\u00b0 of the desired heading
  const NEAR_TARGET_THRESHOLD_NM = 25; // "near" the target airport, for goalMode 'target'

  // Alignment of the great-circle bearing from `fromIcao` to `toIcao` with
  // `desiredHeadingDeg`, as cos(angleDiff): 1 = exact match, 0 =
  // perpendicular, -1 = opposite direction. Returns null (not 0!) when
  // either airport's coordinates aren't in the airport DB, so a coverage
  // gap doesn't get silently treated as "directly opposite" — callers
  // treat null as "can't confirm alignment" rather than "misaligned".
  function headingAlignment(airportDb, fromIcao, toIcao, desiredHeadingDeg) {
    const from = getAirport(airportDb, fromIcao), to = getAirport(airportDb, toIcao);
    if (!from || !to) return null;
    const bearing = initialBearingDeg(from.lat, from.lon, to.lat, to.lon);
    let diff = Math.abs(bearing - desiredHeadingDeg) % 360;
    if (diff > 180) diff = 360 - diff;
    return Math.cos(toRad(diff));
  }

  /**
   * goalMode: 'none' (pure profit-greedy, as before), 'direction' (bias
   * toward a compass heading, via desiredHeadingDeg in degrees), or
   * 'target' (steer toward — and stop at/near — a specific ICAO, via
   * targetIcao). Steering is a FILTER, not a dollar-blended score: among
   * this stop's candidate destinations, narrow to the ones that are
   * either aligned with the desired heading or make progress toward the
   * target, THEN pick the most profitable of those — money stays the
   * tiebreaker, direction decides which candidates are even in play. If
   * NOTHING lines up (every candidate points the wrong way), it falls
   * back to considering all of them rather than dead-ending the route.
   */
  async function searchFreeRoute({ startAirport, aircraft, burnModel, fuelPricePerLb, reserveFuelLbs, maxHops, existingGoods, sampleFlightId, onProgress, goalMode, desiredHeadingDeg, targetIcao }) {
    const airportDb = await loadAirportDb();
    const targetAp = (goalMode === 'target' && targetIcao) ? getAirport(airportDb, targetIcao) : null;
    let airport = startAirport;
    let onboard = (existingGoods || []).slice();
    let weightUsed = onboard.reduce((s, g) => s + g.weight, 0);
    let seatsUsed = onboard.filter((g) => g.type === 'PASSENGER').reduce((s, g) => s + g.quantity, 0);
    let fuelOnboard = aircraft.fuel;
    let profit = 0;
    const stops = [];
    const existingIds = new Set((existingGoods || []).map((g) => g.id));
    const takenIds = new Set(); // jobs already picked up on an earlier stop of this route (a job is flown and paid only once)
    let stoppedEarly = false, stopReason = '', hopsTaken = 0, reachedGoal = false;

    function deliverAt(atAirport) {
      const delivered = onboard.filter((i) => i.destination === atAirport);
      onboard = onboard.filter((i) => i.destination !== atAirport);
      const deliveredProfit = delivered.reduce((s, i) => s + i.price, 0);
      profit += deliveredProfit;
      weightUsed -= delivered.reduce((s, i) => s + i.weight, 0);
      seatsUsed -= delivered.filter((i) => i.type === 'PASSENGER').reduce((s, i) => s + i.quantity, 0);
      return { delivered, deliveredProfit };
    }

    for (let hop = 0; ; hop++) {
      if (onProgress) onProgress(hop, maxHops);
      const { delivered, deliveredProfit } = deliverAt(airport);

      // Target reached (exact ICAO match always counts; "near" only when
      // both airports' coordinates are known) — stop here, the goal was to
      // end the flight at/near this airport, not to keep burning hops.
      if (goalMode === 'target' && targetIcao) {
        const exact = airport.toUpperCase() === targetIcao.toUpperCase();
        const currentAp = getAirport(airportDb, airport);
        const near = !exact && targetAp && currentAp && haversineNm(currentAp.lat, currentAp.lon, targetAp.lat, targetAp.lon) <= NEAR_TARGET_THRESHOLD_NM;
        if (exact || near) {
          reachedGoal = true;
          stopReason = exact ? `Reached target airport ${airport}.` : `Reached ${airport}, within ${NEAR_TARGET_THRESHOLD_NM} nm of target ${targetIcao}.`;
          stops.push({ airport, delivered, deliveredProfit, pickedUp: [], pickedValue: 0, weightUsed, seatsUsed, departEdge: null });
          break;
        }
      }

      if (hop >= maxHops) {
        stops.push({ airport, delivered, deliveredProfit, pickedUp: [], pickedValue: 0, weightUsed, seatsUsed, departEdge: null });
        break;
      }

      let allGoods = [];
      try {
        allGoods = await fetchAllGoodsCached(airport, sampleFlightId, 'ANY');
      } catch (e) { /* nothing currently posted here — treated as zero candidates below */ }
      allGoods = allGoods.filter((g) => !existingIds.has(g.id) && !takenIds.has(g.id)); // existing: the starting airport; taken: revisited airports

      const byDest = new Map();
      for (const g of allGoods) {
        if (!byDest.has(g.destination)) byDest.set(g.destination, []);
        byDest.get(g.destination).push(g);
      }
      const candidates = Array.from(byDest.entries())
        .map(([dest, items]) => ({ dest, items, totalValue: items.reduce((s, it) => s + it.price, 0) }))
        .sort((a, b) => b.totalValue - a.totalValue)
        .slice(0, MAX_FREE_ROUTE_CANDIDATES);

      // Cheap first pass: distance/fuel feasibility only, no knapsack yet.
      const currentAp = getAirport(airportDb, airport);
      const distFromHereToTarget = (targetAp && currentAp) ? haversineNm(currentAp.lat, currentAp.lon, targetAp.lat, targetAp.lon) : null;
      const evaluated = [];
      for (const cand of candidates) {
        const liveDistanceItem = cand.items.find((it) => isFinite(it.distance));
        let distance = liveDistanceItem ? liveDistanceItem.distance : null;
        let distanceSource = 'live';
        if (distance == null) {
          const originAp = currentAp, destAp = getAirport(airportDb, cand.dest);
          if (originAp && destAp) {
            distance = haversineNm(originAp.lat, originAp.lon, destAp.lat, destAp.lon);
            distanceSource = 'haversine_fallback';
          } else {
            continue; // no distance available from any source — can't evaluate fuel/feasibility
          }
        }
        const requiredFuel = burnModel.fuelA + burnModel.fuelB * distance;
        if (requiredFuel > aircraft.type.fuelCapacity) continue; // impossible even with a full tank
        evaluated.push({ cand, distance, distanceSource, requiredFuel });
      }

      // Narrow to steering-aligned candidates when a goal is set, falling
      // back to the full evaluated set if nothing lines up.
      let inPlay = evaluated;
      if (goalMode === 'direction' && evaluated.length) {
        const aligned = evaluated.filter((e) => {
          const a = headingAlignment(airportDb, airport, e.cand.dest, desiredHeadingDeg);
          return a !== null && a >= DIRECTION_ALIGNMENT_THRESHOLD;
        });
        if (aligned.length) inPlay = aligned;
      } else if (goalMode === 'target' && evaluated.length && targetAp) {
        const closer = evaluated.filter((e) => {
          const destAp = getAirport(airportDb, e.cand.dest);
          if (!destAp) return false;
          const d = haversineNm(destAp.lat, destAp.lon, targetAp.lat, targetAp.lon);
          return distFromHereToTarget == null || d < distFromHereToTarget;
        });
        if (closer.length) inPlay = closer;
      }

      let bestCandidate = null;
      for (const e of inPlay) {
        const { cand, distance, distanceSource, requiredFuel } = e;
        const targetFuel = Math.min(aircraft.type.fuelCapacity, Math.max(reserveFuelLbs, requiredFuel));
        const fuelCarried = Math.min(aircraft.type.fuelCapacity, Math.max(fuelOnboard, targetFuel));
        const fuelToBuy = Math.max(0, fuelCarried - fuelOnboard);
        const fuelCost = fuelToBuy * fuelPricePerLb;

        const cargoWeightBudget = Math.max(0, aircraft.type.cargo - fuelCarried - weightUsed);
        const remSeats = Math.max(0, aircraft.type.pax - seatsUsed);

        let pick;
        try {
          pick = await optimizeLoad(cand.items, cargoWeightBudget, remSeats);
        } catch (err) {
          continue; // skip a candidate the worker couldn't solve rather than aborting the whole route
        }
        const netScore = pick.value - fuelCost;
        if (!bestCandidate || netScore > bestCandidate.netScore) {
          bestCandidate = { dest: cand.dest, items: cand.items, distance, distanceSource, requiredFuel, fuelCarried, fuelToBuy, fuelCost, pick, netScore };
        }
      }

      if (!bestCandidate) {
        stoppedEarly = true;
        stopReason = `No reachable destination with available cargo/passengers found at ${airport}.`;
        stops.push({ airport, delivered, deliveredProfit, pickedUp: [], pickedValue: 0, weightUsed, seatsUsed, departEdge: null });
        break;
      }

      const winningById = new Map(bestCandidate.items.map((it) => [it.id, it]));
      const pickedItems = bestCandidate.pick.ids.map((id) => winningById.get(id)).filter(Boolean);
      onboard = onboard.concat(pickedItems);
      pickedItems.forEach((g) => takenIds.add(g.id));
      weightUsed += bestCandidate.pick.weight;
      seatsUsed += pickedItems.filter((i) => i.type === 'PASSENGER').reduce((s, i) => s + i.quantity, 0);
      // Profit is realized on DELIVERY (via deliverAt() at the top of the
      // loop next time this destination is reached), matching the company
      // route planner's model exactly — pick.value is NOT added here, only
      // stored for display (pickedValue below). Only fuel cost hits the
      // running total immediately, since that's paid right away.
      profit -= bestCandidate.fuelCost;
      fuelOnboard = bestCandidate.fuelCarried - bestCandidate.requiredFuel;
      hopsTaken++;

      stops.push({
        airport, delivered, deliveredProfit,
        pickedUp: pickedItems, pickedValue: bestCandidate.pick.value,
        weightUsed, seatsUsed,
        departEdge: { distance: Math.round(bestCandidate.distance), to: bestCandidate.dest, distanceSource: bestCandidate.distanceSource },
        departFuelBought: bestCandidate.fuelToBuy,
        departFuelCost: bestCandidate.fuelCost,
        departHours: burnModel.timeA + burnModel.timeB * bestCandidate.distance,
        departFuelLbs: bestCandidate.fuelCarried,
        departLoadPct: aircraft.type.cargo > 0 ? Math.round(((weightUsed + bestCandidate.fuelCarried) / aircraft.type.cargo) * 100) : null,
      });

      airport = bestCandidate.dest;
    }

    return { itinerary: { stops, totalProfit: profit }, stoppedEarly, stopReason, hopsTaken, reachedGoal };
  }

  /* ======================================================================
   * 7. UI
   * ==================================================================== */
  const state = {
    reopen: { single: true, route: true }, // true = show the search button (Find Best Load / Plan Route) even if results are on screen
    aircraftOptions: [],     // EVERY aircraft; the company filter only changes which are shown
    companies: [],           // [{id, name}] the pilot belongs to
    selectedCompany: 'all',  // 'all' | 'personal' | 'co:<companyId>'
    aircraftSearch: '',      // text typed in the aircraft combobox while searching
    createdFlightId: null,   // flight THIS script opened and hasn't committed any cargo to yet (released if abandoned)
    ownFlightAircraftId: null, // aircraft of the pilot's own active flight, if any (that plane is IN_USE by you, not locked)
    lockedIds: new Set(),    // aircraft ids Pilops refused with 'aircraft_locked'
    comboOpen: false,        // aircraft combobox list visible
    comboTyping: false,      // user is typing (field shows their query, not the selected plane)
    comboActive: 0,          // highlighted row in the combobox list
    selectedAircraftIdx: '', // last successfully-applied dropdown selection, for reverting on cancel
    flight: null,
    lastResult: null,
    lastItemsById: null,
    existingGoodIds: [],
    burnModels: null,        // {byType, byCategory} — fetched once, cached
    routeGraphs: {},         // companyId -> graph, fetched once per company
    routeItinerary: null,    // last planned route's stop-by-stop detail
    viewedFlight: null,      // last flight shown by the read-only Current Flight tab
  };

  function fmtMoney(n) { return 'P$ ' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function fmtNum(n) { return Number(n).toLocaleString(); }

  // Job expiry (goods.expirationDate). Pure: pass nowMs for testing.
  // Under 3h left = urgent (red), under 12h = soon (amber). Unknown date = em dash.
  function expiryInfo(expirationDate, nowMs = Date.now()) {
    const t = expirationDate ? new Date(expirationDate).getTime() : NaN;
    if (!Number.isFinite(t)) return { text: '\u2014', cls: '', title: 'No expiry time from Pilops', hoursLeft: null };
    const mins = Math.floor((t - nowMs) / 60000);
    const title = 'Expires ' + new Date(t).toLocaleString();
    if (mins <= 0) return { text: 'Expired', cls: 'plo-exp-urgent', title, hoursLeft: 0 };
    const d = Math.floor(mins / 1440), h = Math.floor((mins % 1440) / 60), m = mins % 60;
    const text = d > 0 ? `${d}d ${h}h` : (h > 0 ? `${h}h ${m}m` : `${m}m`);
    const cls = mins < 180 ? 'plo-exp-urgent' : (mins < 720 ? 'plo-exp-soon' : '');
    return { text, cls, title, hoursLeft: mins / 60 };
  }
  // <td> for the Expires column. etaHours (optional) flags jobs that would expire before delivery.
  function expiryCell(g, etaHours, nowMs) {
    const e = expiryInfo(g && g.expirationDate, nowMs);
    const late = etaHours != null && e.hoursLeft != null && e.hoursLeft < etaHours;
    const title = late ? `${e.title} \u2014 before the planned delivery (~${etaHours.toFixed(1)}h from now)` : e.title;
    return `<td class="plo-exp ${late ? 'plo-exp-late' : e.cls}" title="${title}">${late ? '\u26a0 ' : ''}${e.text}</td>`;
  }
  // Soonest expiry among jobs, as a short " (soonest expires in X)" note, or '' if none known.
  function soonestExpiryNote(jobs, nowMs) {
    const times = (jobs || []).map((g) => new Date(g && g.expirationDate).getTime()).filter(Number.isFinite);
    if (!times.length) return '';
    const e = expiryInfo(new Date(Math.min(...times)).toISOString(), nowMs);
    return ` <span class="plo-exp ${e.cls}" title="${e.title}">(soonest expires ${e.text === 'Expired' ? 'now' : 'in ' + e.text})</span>`;
  }

  const style = document.createElement('style');
  style.textContent = `
    /* PRO Flight Planner look (2.9.0): tokens and rules from the Design Agent. Every panel rule is prefixed with #plo-panel so it
       beats the broad "#plo-panel button/input/select" rule. */
    #plo-panel, #plo-toggle {
      --plo-bg: #14181f; --plo-surface: #1c2230; --plo-raised: #26324a; --plo-border: #2a3040; --plo-border-hover: #3a4560;
      --plo-text: #e6e9ef; --plo-muted: #9aa4b8; --plo-accent: #1479d1; --plo-selected: #17314f; --plo-info: #4aa3ff;
      --plo-success: #2ecc71; --plo-warn: #f5c542; --plo-danger: #ff7a7a; --plo-none: #6b7488; --plo-focus: #6fb4ff;
      --plo-ease: cubic-bezier(.23, 1, .32, 1);
    }
    #plo-toggle {
      position: fixed; right: 20px; bottom: 8px; z-index: 1000000;
      background: var(--plo-accent); color: #fff; border: none; border-radius: 999px;
      padding: 10px 18px; min-height: 36px; font: 600 14px system-ui, sans-serif; cursor: grab;
      box-shadow: 0 4px 14px rgba(0,0,0,.35);
      touch-action: none; user-select: none; -webkit-user-select: none;
      transition: transform 140ms var(--plo-ease), opacity 140ms var(--plo-ease), box-shadow 140ms var(--plo-ease);
    }
    #plo-toggle.plo-dragging { cursor: grabbing; opacity: 0.85; box-shadow: 0 8px 22px rgba(0,0,0,.5); }
    #plo-panel {
      position: fixed; z-index: 999999;
      width: 400px; max-height: 82vh; overflow: hidden;
      background: var(--plo-bg); color: var(--plo-text); border: 1px solid var(--plo-border);
      border-radius: 12px; padding: 0; font: 13px/1.4 system-ui, sans-serif;
      font-variant-numeric: tabular-nums;
      box-shadow: 0 8px 30px rgba(0,0,0,.5); display: none;
    }
    #plo-panel-header {
      margin: 0 0 8px; font-size: 15px; font-weight: 700; color: #fff; cursor: move;
      touch-action: none; user-select: none; -webkit-user-select: none;
      padding: 2px 0; border-radius: 4px;
    }
    #plo-panel-header.plo-dragging { cursor: grabbing; color: var(--plo-focus); }
    /* section labels */
    #plo-panel label { display: block; margin: 10px 0 4px; color: var(--plo-muted); font-size: 11px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase; }
    #plo-panel #plo-own > label, #plo-panel #plo-rt-own > label { text-transform: none; letter-spacing: 0; font-size: 12px; font-weight: 400; }
    #plo-panel select, #plo-panel button, #plo-panel input {
      width: 100%; box-sizing: border-box; padding: 8px 10px; border-radius: 8px; min-height: 32px;
      border: 1px solid var(--plo-border); background: var(--plo-surface); color: var(--plo-text); font: inherit;
      transition: transform 140ms var(--plo-ease), background-color 140ms var(--plo-ease), border-color 140ms var(--plo-ease), opacity 140ms var(--plo-ease), box-shadow 140ms var(--plo-ease);
    }
    #plo-panel button { cursor: pointer; margin-top: 10px; font-weight: 600; }
    #plo-panel :disabled { opacity: .4; cursor: not-allowed; }
    #plo-panel :focus-visible, #plo-toggle:focus-visible { outline: 2px solid var(--plo-focus); outline-offset: 2px; }
    @media (hover: hover) and (pointer: fine) {
      #plo-panel button:not(:disabled):hover, #plo-panel select:hover, #plo-panel input:not([type=range]):not(:disabled):hover { border-color: var(--plo-border-hover); }
      #plo-panel .plo-combo-item:hover { background: var(--plo-raised); }
      #plo-toggle:hover { box-shadow: 0 6px 18px rgba(0,0,0,.45); }
    }
    #plo-panel .plo-tab:not(:disabled):active, #plo-panel .plo-subtab:not(:disabled):active, #plo-panel .plo-map-style-btn:active,
    #plo-run:not(:disabled):active, #plo-plan-route:not(:disabled):active, #plo-plan-free-route:not(:disabled):active, #plo-apply:not(:disabled):active,
    #plo-apply-first-leg:not(:disabled):active, #plo-view-current:active, #plo-panel #plo-simbrief:active, #plo-panel .plo-cancel-btn:active,
    #plo-toggle:active { transform: scale(.97); }
    /* buttons: primary = accent, secondary = surface */
    #plo-panel #plo-run, #plo-panel #plo-plan-route, #plo-panel #plo-plan-free-route { background: var(--plo-accent); border-color: var(--plo-accent); color: #fff; }
    #plo-panel #plo-apply, #plo-panel #plo-apply-first-leg { background: var(--plo-success); border-color: var(--plo-success); color: #0b1220; }
    #plo-panel #plo-simbrief { background: #7a4fd6; border-color: #7a4fd6; color: #fff; }
    .plo-hint { font-size: 12px; color: #b4bdd0; margin-top: 4px; }
    /* message boxes (Design Agent): card + border and heading in the level colour. Used for important notes only. */
    #plo-panel a { color: var(--plo-info); }
    #plo-panel .plo-msg { --c: var(--plo-info); margin-top: 8px; padding: 10px 12px; background: var(--plo-surface); border: 1px solid var(--c); border-radius: 10px; font-size: 12px; color: var(--plo-text); white-space: normal; }
    #plo-panel .plo-msg b { display: block; color: var(--c); font-size: 13px; margin-bottom: 2px; }
    #plo-panel .plo-msg-list { list-style: none; margin: 0; padding: 0; }
    #plo-panel .plo-bullets { list-style: disc; margin: 4px 0 8px; padding-left: 22px; }
    #plo-panel .plo-bullets li { margin: 0 0 3px; }
    #plo-panel .plo-msg-list li { margin: 0 0 6px; }
    #plo-panel .plo-msg-list li:last-child { margin-bottom: 0; }
    #plo-panel .plo-msg-warn { --c: var(--plo-warn); }
    #plo-panel .plo-msg-danger { --c: var(--plo-danger); }
    #plo-panel .plo-msg-ok { --c: var(--plo-success); }
    #plo-fuel-box { margin-top: 4px; }
    #plo-panel.plo-view-current #plo-company-row, #plo-panel.plo-view-current #plo-aircraft-label, #plo-panel.plo-view-current #plo-aircraft-class, #plo-panel.plo-view-current #plo-pin .plo-combo { display: none !important; }
    .plo-fuel-row { display: flex; align-items: center; gap: 6px; }
    #plo-panel #plo-settings { position: absolute; inset: 0; z-index: 35; flex-direction: column; background: var(--plo-bg); }
    #plo-panel .plo-msg-foot { margin-top: 6px; font-size: 12px; color: var(--plo-muted); }
    #plo-panel .plo-unit-box { min-width: 44px; text-align: right; }
    #plo-panel .plo-unit-w { color: var(--plo-muted); }
    #plo-panel #plo-toasty-row { display: none !important; }
    #plo-panel .plo-fuel-row input[type=range] { flex: 1; width: auto; min-width: 0; }
    #plo-panel .plo-fuel-row input.plo-fuel-num { flex: none; width: 76px; padding: 4px 8px; text-align: right; }
    #plo-panel .plo-fuel-row span { flex: none; font-size: 12px; color: var(--plo-muted); }
    #plo-rt-fuel-box { margin-top: 8px; }
    #plo-status { font-size: 12px; color: #c7cede; margin-top: 8px; white-space: pre-wrap; }
    #plo-summary, #plo-route-summary, #plo-current-summary { margin-top: 12px; border-top: 1px solid var(--plo-border); padding-top: 10px; }
    #plo-summary table, #plo-route-summary table, #plo-current-summary table { width: 100%; border-collapse: collapse; font-size: 12px; }
    #plo-summary th, #plo-summary td, #plo-route-summary th, #plo-route-summary td, #plo-current-summary th, #plo-current-summary td {
      text-align: left; padding: 6px 4px; border-bottom: 1px solid #232838;
    }
    #plo-summary th, #plo-route-summary th, #plo-current-summary th { color: var(--plo-muted); font-size: 11px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase; }
    /* pickers */
    .plo-combo { position: relative; }
    #plo-panel .plo-combo input { padding-right: 52px; text-overflow: ellipsis; }
    .plo-combo-chevron { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); color: var(--plo-muted); pointer-events: none; font-size: 12px; }
    #plo-panel .plo-combo-clear {
      position: absolute; right: 28px; top: 50%; transform: translateY(-50%); margin: 0; width: 24px; height: 24px; min-height: 0;
      padding: 0; line-height: 18px; text-align: center; border: none; background: transparent; color: var(--plo-muted); font-size: 16px; font-weight: 400; cursor: pointer;
    }
    #plo-panel .plo-combo-clear:hover { color: #fff; }
    #plo-aircraft-list {
      position: absolute; left: 0; right: 0; top: calc(100% + 2px); z-index: 10; margin: 0; padding: 4px 0; list-style: none;
      max-height: 220px; overflow-y: auto; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.5);
    }
    .plo-combo-item { padding: 8px 10px; min-height: 32px; box-sizing: border-box; font-size: 12px; cursor: pointer; color: var(--plo-text); }
    .plo-combo-item.active { background: var(--plo-raised); }
    .plo-combo-item.locked { color: var(--plo-none); cursor: not-allowed; }
    .plo-combo-item.selected { background: var(--plo-selected); color: var(--plo-focus); font-weight: 600; }
    .plo-combo-empty { padding: 8px 10px; font-size: 12px; color: var(--plo-muted); }
    .plo-dot { display: inline-block; width: 12px; height: 12px; border-radius: 50%; box-sizing: border-box; background: var(--plo-dot); border: 2px solid var(--plo-dot); margin-right: 7px; vertical-align: -1px; }
    .plo-dot.small { background: transparent; }
    #plo-aircraft-class { margin: 2px 0 6px; font-size: 12px; color: var(--plo-text); }
    .plo-info { color: var(--plo-muted); cursor: help; font-size: 12px; margin-left: 4px; }
    .plo-badge { display: inline-block; padding: 1px 6px; border-radius: 6px; background: var(--plo-badge); color: #0b1220; font: 700 10px/16px system-ui, sans-serif; letter-spacing: .4px; margin-left: 5px; vertical-align: 1px; cursor: help; }
    .plo-dest { position: relative; }
    #plo-dest-class { margin: 2px 0 6px; font-size: 12px; color: var(--plo-text); line-height: 20px; text-align: right; display: flex; flex-wrap: wrap; justify-content: flex-end; column-gap: 14px; }
    #plo-dest-class .plo-badge { margin: 0 0 0 5px; }
    .plo-mark { font-size: 14px; line-height: 16px; font-weight: 700; margin-left: 5px; vertical-align: -1px; cursor: help; }
    #plo-dest-class .plo-dest-circuit { display: block; margin-left: 0; }
    #plo-dest-class .plo-mark-row { display: block; margin-left: 0; }
    #plo-dest-class .plo-mark-warn { color: #ff4d4f; font-weight: 700; }
    #plo-dest-class .plo-dest-circuit { margin-left: 0; white-space: nowrap; }
    #plo-panel .plo-dest-btn { display: flex; align-items: center; justify-content: space-between; gap: 6px; margin-top: 0; padding-right: 28px; text-align: left; font-weight: 400; cursor: pointer; }
    #plo-dest-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #plo-dest-list { position: absolute; left: 0; right: 0; top: 100%; z-index: 5; margin: 2px 0 0; padding: 4px 0; list-style: none; max-height: 260px; overflow-y: auto; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.5); }
    #plo-dest-list .plo-combo-item { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    #plo-dest-list .plo-dest-badges { flex: none; white-space: nowrap; }
    .plo-total { font-weight: 700; color: #fff; margin-top: 6px; }
    /* tabs and one-choice-per-line buttons: the open one is accent blue */
    .plo-tabs { display: flex; gap: 6px; margin-top: 12px; }
    #plo-panel .plo-tab { flex: 1; padding: 6px; border-radius: 8px; border: 1px solid var(--plo-border); background: var(--plo-surface); color: var(--plo-muted); cursor: pointer; font-size: 12px; font-weight: 600; margin-top: 0; }
    #plo-panel .plo-tab.active, #plo-panel .plo-subtab.active, #plo-panel .plo-map-style-btn.active { background: var(--plo-accent); border-color: var(--plo-accent); color: #fff; }
    .plo-subtabs { display: flex; gap: 6px; margin-top: 4px; }
    #plo-panel .plo-subtab { flex: 1; margin-top: 0; padding: 6px; border-radius: 8px; border: 1px solid var(--plo-border); background: var(--plo-surface); color: var(--plo-muted); cursor: pointer; font-size: 11px; font-weight: 600; }
    #plo-panel input[type="range"] { padding: 0; height: 22px; min-height: 0; background: transparent; border: none; accent-color: var(--plo-accent); }
    #plo-panel input[type="checkbox"] {
      -webkit-appearance: none; appearance: none; flex: none; width: 22px; height: 22px; min-height: 0; padding: 0; margin: 0;
      border: 2px solid var(--plo-border-hover); border-radius: 5px; background: var(--plo-bg); display: inline-grid; place-items: center; cursor: pointer;
    }
    #plo-panel input[type="checkbox"]:checked { background: var(--plo-accent); border-color: var(--plo-accent); }
    #plo-panel input[type="checkbox"]:checked::after { content: '\\2713'; color: #fff; font-size: 14px; font-weight: 700; line-height: 1; }
    #plo-panel input.plo-job-check { width: 18px; height: 18px; }
    #plo-panel input.plo-job-check:checked::after { font-size: 12px; }
    #plo-panel .plo-checkbox-row {
      display: flex; align-items: center; gap: 8px; margin: 8px 0 4px; padding: 8px 10px; min-height: 32px; box-sizing: border-box;
      background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 8px;
      font-size: 12px; font-weight: 400; letter-spacing: 0; text-transform: none; color: var(--plo-text); cursor: pointer;
      transition: background-color 140ms var(--plo-ease), border-color 140ms var(--plo-ease);
    }
    #plo-panel .plo-checkbox-row:has(input:checked) { background: var(--plo-selected); border-color: var(--plo-accent); }
    @media (hover: hover) and (pointer: fine) { #plo-panel .plo-checkbox-row:hover { border-color: var(--plo-border-hover); } }
    /* disabled boxes stay readable: no fading of the text */
    #plo-panel input:disabled, #plo-panel select:disabled { opacity: 1; color: var(--plo-muted); background: var(--plo-bg); cursor: not-allowed; }
    #plo-panel input[type="range"]:disabled { opacity: .5; }
    #plo-panel .plo-subtab:disabled { opacity: .6; }
    .plo-job-check-col { width: 22px; text-align: center; }
    .plo-exp { white-space: nowrap; }
    .plo-exp-soon { color: var(--plo-warn); }
    .plo-exp-urgent { color: var(--plo-danger); font-weight: 600; }
    .plo-exp-late { color: var(--plo-danger); font-weight: 600; }
    .plo-budget-row { display: flex; gap: 6px; }
    .plo-budget-row > div { flex: 1; }
    /* cards */
    .plo-stop { margin-top: 8px; padding: 10px 12px; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; font-size: 12px; }
    .plo-stop-header { font-weight: 700; font-size: 13px; color: #fff; margin-bottom: 4px; }
    .plo-stop-line { color: var(--plo-muted); }
    .plo-note { font-size: 12px; color: #c7cede; margin-top: 10px; padding: 10px 12px; background: var(--plo-surface); border: 1px solid var(--plo-border); border-left: 3px solid var(--plo-info); border-radius: 10px; }
    .plo-note.plo-note-warn { border-left-color: var(--plo-warn); }
    #plo-route-map { margin-top: 10px; }
    .plo-map-legend { margin-top: 4px; font-size: 11px; color: var(--plo-muted); }
    .plo-map-note { margin-top: 8px; padding: 10px 12px; font-size: 12px; color: var(--plo-muted); font-style: italic; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; }
    .plo-map-toggle { display: flex; gap: 6px; margin-top: 8px; }
    #plo-panel .plo-map-style-btn { flex: 1; margin-top: 0; padding: 4px 8px; font-size: 11px; font-weight: 600; border-radius: 8px; border: 1px solid var(--plo-border); background: var(--plo-surface); color: var(--plo-muted); }
    .plo-leaflet-map { height: 220px; width: 100%; margin-top: 6px; border-radius: 10px; border: 1px solid var(--plo-border); background: #0b0e13; }
    .plo-leaflet-tooltip.leaflet-tooltip { background: var(--plo-bg); color: var(--plo-text); border: 1px solid var(--plo-border); font-size: 10px; box-shadow: none; }
    .plo-leaflet-tooltip.leaflet-tooltip-top:before { border-top-color: var(--plo-border); }
    /* planning board and loading */
    .plo-board-wrap { position: relative; min-height: 90px; }
    .plo-board-cover { position: absolute; inset: 0; background: rgba(12,16,24,0.68); display: flex; align-items: center; justify-content: center; border-radius: 10px; z-index: 2; animation: plo-fade-in 300ms var(--plo-ease); }
    .plo-board-cover-box { text-align: center; }
    .plo-board-cover-text { font-size: 15px; font-weight: 600; color: #e8ecf4; margin-bottom: 8px; }
    .plo-loading-strip { margin-top: 12px; padding: 10px 12px; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; }
    .plo-loading-label { font-size: 12px; color: var(--plo-text); font-weight: 600; margin-bottom: 6px; }
    .plo-progress-track { width: 100%; height: 8px; background: #0e1218; border-radius: 999px; overflow: hidden; }
    .plo-progress-fill { height: 100%; background: var(--plo-accent); width: 0%; transition: width 0.2s var(--plo-ease); }
    .plo-progress-text { font-size: 11px; color: var(--plo-muted); margin-top: 6px; }
    .plo-conveyor { display: flex; gap: 10px; justify-content: center; margin-top: 10px; overflow: hidden; height: 30px; }
    .plo-conveyor-icon { font-size: 20px; animation: plo-bounce 1.1s ease-in-out infinite; opacity: 0.85; }
    .plo-conveyor-icon:nth-child(1) { animation-delay: 0s; }
    .plo-conveyor-icon:nth-child(2) { animation-delay: 0.15s; }
    .plo-conveyor-icon:nth-child(3) { animation-delay: 0.3s; }
    .plo-conveyor-icon:nth-child(4) { animation-delay: 0.45s; }
    .plo-conveyor-icon:nth-child(5) { animation-delay: 0.6s; }
    @keyframes plo-bounce {
      0%, 100% { transform: translateY(0) scale(1); }
      50% { transform: translateY(-8px) scale(1.15); }
    }
    @keyframes plo-fade-in { from { opacity: 0; } to { opacity: 1; } }
    #plo-panel .plo-cancel-btn { background: #3a2230; border-color: var(--plo-danger); color: var(--plo-danger); margin-top: 10px; }

    /* beta 0.1.0: Pilot B layout (Design Agent board 0c). Shell = header, tabs, pinned card, scrolling content, pinned bottom bar. */
    #plo-resize, #plo-resize-l { position: absolute; right: 0; bottom: 0; width: 24px; height: 24px; z-index: 50; cursor: nwse-resize; touch-action: none; border-bottom-right-radius: 12px;
      background: linear-gradient(135deg, transparent 52%, #6b7488 52%, #6b7488 60%, transparent 60%, transparent 72%, #6b7488 72%, #6b7488 80%, transparent 80%); opacity: .8; }
    #plo-resize-l { right: auto; left: 0; border-bottom-right-radius: 0; border-bottom-left-radius: 12px; cursor: nesw-resize; transform: scaleX(-1); }
    #plo-resize:hover, #plo-resize-l:hover { opacity: 1; }
    #plo-panel.plo-sized { max-height: none; box-sizing: border-box; }
    #plo-panel.plo-sized #plo-shell { max-height: none; height: 100%; }
    #plo-shell { display: flex; flex-direction: column; max-height: 82vh; min-height: 0; height: 100%; position: relative; }
    #plo-head { flex: none; display: flex; align-items: center; gap: 8px; padding: 12px 12px 0; }
    #plo-head #plo-panel-header { flex: 1; margin: 0; min-width: 0; }
    #plo-head #plo-panel-header { display: flex; flex-wrap: wrap; align-items: center; column-gap: 8px; row-gap: 2px; white-space: nowrap; }
    #plo-panel #plo-head button { width: auto; margin: 0; padding: 4px 10px; font-size: 12px; min-height: 28px; white-space: nowrap; }
    .plo-beta-tag { font-size: 10px; font-weight: 700; letter-spacing: .6px; padding: 1px 6px; border-radius: 999px; background: var(--plo-warn); color: #14181f; vertical-align: 2px; white-space: nowrap; }
    #plo-shell > .plo-tabs { flex: none; margin: 0; gap: 0; border-top: 1px solid var(--plo-border); background: #10141b; }
    #plo-panel #plo-shell > .plo-tabs .plo-tab { border: 0; border-radius: 0; background: none; padding: 10px 4px 12px; }
    #plo-panel #plo-shell > .plo-tabs .plo-tab.active { background: none; color: #fff; box-shadow: inset 0 2px 0 var(--plo-accent); }
    #plo-panel .plo-again { margin-top: 8px; font-size: 12px; }
    #plo-pin { flex: none; max-height: 56vh; overflow: auto; padding: 0 12px 10px; border-bottom: 1px solid var(--plo-border); }
    /* an open Aircraft or Destination list floats over the screen below it instead of being cut off by the pinned card */
    #plo-pin:has(#plo-aircraft-list[style*="block"]), #plo-pin:has(#plo-dest-list[style*="block"]), #plo-pin:has(#plo-route-list:not([style*="none"])) { overflow: visible; position: relative; z-index: 20; }
    #plo-aircraft-list, #plo-dest-list, #plo-route-list { max-height: min(340px, 45vh); }
    #plo-content { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 12px; }
    #plo-bar { flex: none; display: flex; gap: 8px; padding: 10px 12px; background: #10141b; border-top: 1px solid var(--plo-border); }
    #plo-panel #plo-bar button { display: none; flex: 1; margin-top: 0; padding: 11px 10px; }
    #plo-panel #plo-bar #plo-back { background: #c0392b; border-color: #c0392b; color: #fff; font-weight: 700; }
    #plo-panel #plo-bar #plo-back:hover { background: #d94b3b; }
    #plo-panel #plo-bar #plo-cancel-flight { background: #c0392b; border-color: #c0392b; color: #fff; font-weight: 700; }
    #plo-panel #plo-bar #plo-cancel-flight:hover { background: #d94b3b; }
    .plo-blocked #plo-tab-btn-single, .plo-blocked #plo-tab-btn-route { display: none; }
    .plo-blocked #plo-tab-btn-current { flex: 1 1 100%; }
    #plo-status.plo-started { font-size: 15px; color: #fff; font-weight: 600; }
    #plo-status.plo-applied { font-size: 15px; line-height: 1.5; color: #fff; }
    #plo-status.plo-applied .ok { color: #2ecc71; font-weight: 700; font-size: 16px; }
    #plo-status.plo-applied div { margin: 0 0 8px; }
    #plo-status.plo-applied .note { font-size: 12px; color: #b4bdd0; }
    .plo-seg { display: flex; gap: 4px; padding: 3px; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; margin-bottom: 10px; }
    #plo-panel .plo-seg button { flex: 1; margin: 0; border: 0; border-radius: 7px; background: transparent; color: var(--plo-muted); padding: 7px 4px; font-size: 12px; min-height: 30px; }
    #plo-panel .plo-seg button.active { background: var(--plo-accent); color: #fff; }
    .plo-tiles { display: flex; gap: 8px; margin-top: 10px; }
    .plo-tile { flex: 1; min-width: 0; min-height: 62px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; gap: 2px; padding: 7px 6px; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; }
    .plo-tile span { display: block; font-size: 10px; font-weight: 700; letter-spacing: .6px; text-transform: uppercase; color: var(--plo-muted); }
    .plo-tile small { display: block; font-size: 11.5px; color: var(--plo-muted); }
    .plo-tile b { display: block; font-size: 14px; color: #fff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    #plo-route-list { position: absolute; left: 0; right: 0; top: 100%; z-index: 5; margin: 2px 0 0; padding: 4px 0; list-style: none; max-height: 240px; overflow-y: auto; background: var(--plo-surface); border: 1px solid var(--plo-border); border-radius: 10px; box-shadow: 0 6px 20px rgba(0,0,0,.5); }
    #plo-route-list .plo-combo-item small { display: block; color: var(--plo-muted); font-size: 11px; }
    #plo-panel .plo-count { display: inline-block; margin-left: 6px; padding: 0 6px; border-radius: 999px; background: #d92d3a; color: #fff; font-size: 11px; font-weight: 700; line-height: 18px; min-width: 18px; text-align: center; }
    #plo-panel #plo-modal-host .plo-ovl { position: absolute; inset: 0; z-index: 40; background: rgba(8,10,14,.72); display: flex; align-items: center; justify-content: center; padding: 12px; animation: plo-fade-in 160ms var(--plo-ease); }
    #plo-panel .plo-bdrop { position: absolute; inset: 0; }
    #plo-panel .plo-modal { position: relative; z-index: 1; width: 100%; max-width: 440px; max-height: 100%; overflow: auto; background: var(--plo-surface); border: 1px solid var(--plo-border-hover); border-radius: 14px; padding: 16px; box-shadow: 0 20px 50px rgba(0,0,0,.6); animation: plo-modal-in 240ms var(--plo-ease); }
    @keyframes plo-modal-in { from { opacity: 0; transform: translateY(8px) scale(.96); } to { opacity: 1; transform: none; } }
    @media (prefers-reduced-motion: reduce) {
      #plo-panel, #plo-panel *, #plo-toggle { transition: none !important; animation: none !important; }
    }
  `;
  document.documentElement.appendChild(style);

  function el(tag, props = {}) {
    const e = document.createElement(tag);
    Object.assign(e, props);
    return e;
  }

  // R8: while a long action runs, the action buttons are disabled so a second click can't start it twice.
  const BUSY_BUTTONS = ['plo-run', 'plo-plan-route', 'plo-plan-free-route', 'plo-apply', 'plo-apply-first-leg'];
  function busy(fn) {
    let running = false;
    return async function () {
      if (running) return;
      running = true;
      // a search leaves the Apply buttons alone (the new results set them); an apply disables everything while it runs
      const ids = (fn === applyLoad || fn === applyFirstLeg) ? BUSY_BUTTONS : BUSY_BUTTONS.filter((id) => id !== 'plo-apply' && id !== 'plo-apply-first-leg');
      const saved = ids.map((id) => { const b = document.getElementById(id); return b ? [b, b.disabled] : null; }).filter(Boolean);
      saved.forEach(([b]) => { b.disabled = true; });
      try { return await fn.apply(this, arguments); }
      finally { saved.forEach(([b, was]) => { if (b.isConnected) b.disabled = was; }); running = false; }
    };
  }

  function setStatus(msg, isError) {
    const s = document.getElementById('plo-status');
    if (s) { s.textContent = msg; s.style.color = ''; s.className = isError ? 'plo-msg plo-msg-danger' : ''; }
    if (isError && msg) logEvent('error', { msg: String(msg) });
  }

  // Real progress (percentage + item counts), tied to actual worker
  // messages, plus a continuously-looping cargo/passenger animation that
  // signals "still actively working" between progress ticks. The bar and
  // counts are the trustworthy part; the bouncing icons are flavor.
  function renderLoadingStrip(containerId, label) {
    const container = document.getElementById(containerId);
    if (!container) return;
    container.innerHTML = `
      <div class="plo-loading-strip">
        <div class="plo-loading-label" id="${containerId}-label">${label}</div>
        <div class="plo-progress-track"><div class="plo-progress-fill" id="${containerId}-fill"></div></div>
        <div class="plo-progress-text" id="${containerId}-text">Starting\u2026</div>
        <div class="plo-conveyor">
          <div class="plo-conveyor-icon">\u{1F4E6}</div>
          <div class="plo-conveyor-icon">\u{1F9D1}</div>
          <div class="plo-conveyor-icon">\u{1F4E6}</div>
          <div class="plo-conveyor-icon">\u{1F9D1}</div>
          <div class="plo-conveyor-icon">\u{1F4E6}</div>
        </div>
        <button class="plo-cancel-btn" id="${containerId}-cancel">Cancel</button>
      </div>
    `;
    document.getElementById(`${containerId}-cancel`).addEventListener('click', cancelCurrentWorkerTask);
  }

  function updateLoadingProgress(containerId, label, processed, total) {
    const fill = document.getElementById(`${containerId}-fill`);
    const text = document.getElementById(`${containerId}-text`);
    const labelEl = document.getElementById(`${containerId}-label`);
    if (!fill || !text) return; // strip already replaced (done, cancelled, or a new run started)
    if (labelEl) labelEl.textContent = label;
    const pct = total ? Math.round((processed / total) * 100) : 0;
    fill.style.width = pct + '%';
    text.textContent = `${fmtNum(processed)} / ${fmtNum(total)} jobs (${pct}%)`;
  }

  function clearLoadingStrip(containerId) {
    const container = document.getElementById(containerId);
    if (container) container.innerHTML = '';
  }

  /* ======================================================================
   * DRAGGABLE LAUNCHER BUTTON — lets #plo-toggle be picked up and moved
   * anywhere on screen. Uses Pointer Events (covers mouse, touch, and pen
   * with one code path) with pointer capture so the drag keeps tracking
   * even if the pointer leaves the button's bounds mid-drag. A small
   * movement threshold distinguishes a drag from a plain click, so
   * clicking still opens/closes the panel normally. Position persists in
   * localStorage so it survives page reloads.
   * ==================================================================== */
  const TOGGLE_POS_KEY = 'plo_toggle_pos_v1';

  function clampNum(v, min, max) { return Math.max(min, Math.min(v, max)); }

  function applyTogglePosition(toggle, left, top) {
    const rect = toggle.getBoundingClientRect();
    const w = rect.width || 160, h = rect.height || 42;
    left = clampNum(left, 4, window.innerWidth - w - 4);
    top = clampNum(top, 4, window.innerHeight - h - 4);
    toggle.style.left = `${left}px`;
    toggle.style.top = `${top}px`;
    // Explicit 'auto' — NOT '' — is required here. Setting an inline style
    // to '' just removes any inline override, which means the cascade falls
    // straight through to the stylesheet's `#plo-toggle { right: 20px;
    // bottom: 8px; }`. With both left AND right then pinned simultaneously
    // on a width:auto element, the browser stretches the button to fill the
    // gap between them instead of moving it — which is exactly the
    // "resizes instead of repositioning" bug. Explicit 'auto' actually wins
    // over the stylesheet value, so the button sizes to its content again
    // and just follows left/top.
    toggle.style.right = 'auto';
    toggle.style.bottom = 'auto';
  }

  // Default spot (nothing saved yet): the top bar, just left of the P$ balance badge. Pilops draws its header
  // after our script runs, so this polls for up to 15 s; if the badge never shows, the CSS corner position stays.
  function placeToggleByMoneyBadge(toggle) {
    let tries = 0;
    const timer = setInterval(() => {
      if (++tries > 60) { clearInterval(timer); return; }
      const tr = toggle.getBoundingClientRect();
      if (!tr.width) return; // hidden right now (side panel mode): try again later
      const badge = Array.from(document.querySelectorAll('header *, div, a, button, span'))
        .filter((e) => e.children.length <= 3 && /^P\$\s*[\d,.]+$/.test((e.textContent || '').trim()))
        .map((e) => { let n = e; while (n.parentElement && n.parentElement.getBoundingClientRect().height < 48 && n.parentElement.getBoundingClientRect().top < 120 && n.parentElement.textContent.trim() === e.textContent.trim()) n = n.parentElement; return n.getBoundingClientRect(); })
        .find((r) => r.width > 20 && r.top >= 0 && r.top < 120);
      if (!badge) return;
      clearInterval(timer);
      applyTogglePosition(toggle, badge.left - tr.width - 12, badge.top + (badge.height - tr.height) / 2);
    }, 250);
  }

  function restoreTogglePosition(toggle) {
    try {
      const saved = JSON.parse(localStorage.getItem(TOGGLE_POS_KEY) || 'null');
      if (saved && isFinite(saved.left) && isFinite(saved.top) && (saved.left > 0 || saved.top > 0)) {
        applyTogglePosition(toggle, saved.left, saved.top);
        return;
      }
    } catch (e) { /* corrupt/missing */ }
    placeToggleByMoneyBadge(toggle);
  }

  function saveTogglePosition(toggle) {
    const rect = toggle.getBoundingClientRect();
    if (!rect.width) return; // never save a hidden button's 0,0
    try {
      localStorage.setItem(TOGGLE_POS_KEY, JSON.stringify({ left: rect.left, top: rect.top }));
    } catch (e) { /* localStorage full/blocked — position just won't persist across reloads */ }
  }

  // Anchors the panel to wherever the toggle button currently is, flipping
  // to whichever side of the button still has room so the panel never gets
  // clipped off-screen after the button's been dragged to an edge.
  function positionPanel(toggle, panel) {
    const rect = toggle.getBoundingClientRect();
    const panelWidth = parseInt(panel.style.width, 10) || 400; // 400 px unless the pilot resized it
    const estPanelHeight = parseInt(panel.style.height, 10) || window.innerHeight * 0.82; // 82vh unless resized
    const gap = 10;

    let left = rect.right - panelWidth;
    if (left < 8) left = rect.left;
    left = clampNum(left, 8, window.innerWidth - panelWidth - 8);

    let top = rect.top - estPanelHeight - gap;
    if (top < 8) top = rect.bottom + gap;
    top = clampNum(top, 8, window.innerHeight - 40);

    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    // Same 'auto' vs '' reasoning as applyTogglePosition() above — belt
    // and suspenders here since #plo-panel doesn't currently set right/
    // bottom in its stylesheet rule, but explicit 'auto' keeps it correct
    // even if that ever changes.
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }

  // Directly places the panel at a given viewport position, clamped so it
  // can't be dragged off-screen. Used while actively dragging the panel by
  // its header (as opposed to positionPanel(), which picks a good spot
  // relative to the button when the panel first opens).
  function applyPanelPosition(panel, left, top) {
    const rect = panel.getBoundingClientRect();
    const w = rect.width || 400, h = rect.height || 300;
    left = clampNum(left, 4, window.innerWidth - w - 4);
    top = clampNum(top, 4, window.innerHeight - h - 4);
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
  }

  /**
   * Wires up dragging on the panel's header — moves the panel AND the
   * toggle button together (by the same delta) so they stay glued and the
   * button doesn't end up stranded away from the reopened panel next time.
   */
  function makePanelDraggable(panel, toggle, handle) {
    const DRAG_THRESHOLD = 4;
    let pointerId = null;
    let startX = 0, startY = 0;
    let panelStartLeft = 0, panelStartTop = 0;
    let toggleStartLeft = 0, toggleStartTop = 0;
    let dragging = false;

    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      pointerId = e.pointerId;
      const pRect = panel.getBoundingClientRect();
      const tRect = toggle.getBoundingClientRect();
      startX = e.clientX; startY = e.clientY;
      panelStartLeft = pRect.left; panelStartTop = pRect.top;
      toggleStartLeft = tRect.left; toggleStartTop = tRect.top;
      dragging = false;
      handle.setPointerCapture(pointerId);
    });

    handle.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      dragging = true;
      handle.classList.add('plo-dragging');
      applyPanelPosition(panel, panelStartLeft + dx, panelStartTop + dy);
      applyTogglePosition(toggle, toggleStartLeft + dx, toggleStartTop + dy); // keep the button glued to the panel
    });

    function endDrag(e) {
      if (e.pointerId !== pointerId) return;
      pointerId = null;
      handle.classList.remove('plo-dragging');
      if (dragging) saveTogglePosition(toggle); // the button's position is the persisted source of truth
      dragging = false;
    }
    handle.addEventListener('pointerup', endDrag);
    handle.addEventListener('pointercancel', endDrag);
  }

  /**
   * Wires up dragging on `toggle`. Returns a function that reports whether
   * the most recent pointer interaction was a drag (vs. a click) so the
   * caller's click handler can ignore the click that follows a drag.
   */
  function makeToggleDraggable(toggle, panel) {
    const DRAG_THRESHOLD = 4; // px of movement before a press counts as a drag
    let pointerId = null;
    let startX = 0, startY = 0, startLeft = 0, startTop = 0;
    let dragging = false;
    let wasDragged = false;

    toggle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return; // primary button only
      pointerId = e.pointerId;
      const rect = toggle.getBoundingClientRect();
      startX = e.clientX; startY = e.clientY;
      startLeft = rect.left; startTop = rect.top;
      dragging = false;
      toggle.setPointerCapture(pointerId);
    });

    toggle.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointerId) return;
      const dx = e.clientX - startX, dy = e.clientY - startY;
      if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
      dragging = true;
      toggle.classList.add('plo-dragging');
      applyTogglePosition(toggle, startLeft + dx, startTop + dy);
      if (panel.style.display === 'block') positionPanel(toggle, panel); // stay glued to the button while open
    });

    function endDrag(e) {
      if (e.pointerId !== pointerId) return;
      pointerId = null;
      toggle.classList.remove('plo-dragging');
      if (dragging) {
        saveTogglePosition(toggle);
        wasDragged = true; // consumed by the caller's click handler, once
      }
      dragging = false;
    }
    toggle.addEventListener('pointerup', endDrag);
    toggle.addEventListener('pointercancel', endDrag);

    // Keep the button (and panel, if open) on-screen if the window is resized.
    window.addEventListener('resize', () => {
      const rect = toggle.getBoundingClientRect();
      if (!rect.width) return; // hidden (side panel mode): its rect is 0, so do not move it to the corner
      applyTogglePosition(toggle, rect.left, rect.top);
      if (panel.style.display === 'block') positionPanel(toggle, panel);
    });

    return () => {
      if (wasDragged) { wasDragged = false; return true; }
      return false;
    };
  }

  function buildPanel() {
    const toggle = el('button', { id: 'plo-toggle', textContent: '\u2708\uFE0F PRO Flight Planner' });
    const panel = el('div', { id: 'plo-panel' });
    panel.innerHTML = `
      <div id="plo-shell">
      <div id="plo-head">
        <h3 id="plo-panel-header" title="Drag to move">\u283F PRO Flight Planner <span class="plo-beta-tag">BETA</span></h3>
        <button id="plo-settings-btn" type="button" title="Settings: units, fuel margin, display">\u2699 Settings</button>
        <button id="plo-admin-btn" type="button" style="display:none" title="Airline admin tools"><span id="plo-admin-label">Admin</span><span id="plo-admin-badge" class="plo-count" style="display:none"></span></button>
        <button id="plo-to-sidepanel" type="button" title="Move PRO Flight Planner into Chrome's side panel">\u21E5 Side panel</button>
      </div>

      
      <div id="plo-pin">
      <div id="plo-company-row" style="display:none">
        <label>Airline</label>
        <select id="plo-company"><option value="all">All aircraft</option></select>
      </div>
      
      <label id="plo-aircraft-label">Aircraft <span id="plo-class-info" class="plo-info" title="">\u24D8</span></label>
      <div id="plo-aircraft-class" style="display:none"></div>
      <div class="plo-combo">
        <input id="plo-aircraft-input" type="text" role="combobox" aria-expanded="false" aria-controls="plo-aircraft-list" placeholder="Loading aircraft\u2026" autocomplete="off" spellcheck="false" />
        <button type="button" id="plo-aircraft-clear" class="plo-combo-clear" title="Clear aircraft" aria-label="Clear aircraft" style="display:none">\u00d7</button>
        <span class="plo-combo-chevron" aria-hidden="true">\u25be</span>
        <ul id="plo-aircraft-list" role="listbox" style="display:none"></ul>
      </div>
      <select id="plo-aircraft" style="display:none"><option value="">Loading aircraft\u2026</option></select>


      
      <div id="plo-pin-single">
        <label>Destination <span id="plo-dest-info" class="plo-info" title="">\u24D8</span></label>
        <div id="plo-dest-class" style="display:none"></div>
        <select id="plo-destination" style="display:none"><option value="ANY">Any (most lucrative overall)</option></select>
        <div class="plo-combo plo-dest">
          <button type="button" id="plo-dest-btn" class="plo-dest-btn" aria-haspopup="listbox" aria-expanded="false"><span id="plo-dest-text">Any (most lucrative overall)</span><span id="plo-dest-badges"></span></button>
          <span class="plo-combo-chevron" aria-hidden="true">▾</span>
          <ul id="plo-dest-list" role="listbox" style="display:none"></ul>
        </div>
        <div id="plo-time-box" style="display:none"></div>
        
      </div>
      <div id="plo-pin-route" style="display:none">
        <div class="plo-subtabs">
          <button type="button" class="plo-subtab active" data-submode="company" id="plo-submode-company">Company Routes</button>
          <button type="button" class="plo-subtab" data-submode="free" id="plo-submode-free">Free Route</button>
        </div>

        
        <div id="plo-route-pick-row">
          <label>Route</label>
          <div class="plo-combo plo-dest">
            <button type="button" id="plo-route-btn" class="plo-dest-btn" aria-haspopup="listbox" aria-expanded="false"><span id="plo-route-text">Any company route</span></button>
            <span class="plo-combo-chevron" aria-hidden="true">\u25be</span>
            <ul id="plo-route-list" role="listbox" style="display:none"></ul>
          </div>
        </div>
        <div id="plo-free-blocked" class="plo-msg plo-msg-warn" style="display:none"><b>Free Route is off</b><span id="plo-free-blocked-text"></span></div>
      </div>
      <div class="plo-tiles" id="plo-tiles">
        <div class="plo-tile"><span>Flight time</span><b id="plo-tile-time">\u2014</b></div>
        <div class="plo-tile"><span id="plo-tile-fuel-label">Fuel lbs</span><b id="plo-tile-fuel">\u2014</b></div>
        <div class="plo-tile"><span id="plo-tile-room-label">Cargo room lbs</span><b id="plo-tile-room">\u2014</b><small id="plo-tile-seats"></small></div>
      </div>
      </div>
      <div id="plo-content">
      <div id="plo-tab-single">
        <div class="plo-seg" id="plo-seg-single" role="tablist"><button type="button" data-seg="fuel">Fuel</button><button type="button" data-seg="load">Load</button><button type="button" data-seg="options">Options</button></div>
        <div data-group="single" data-name="fuel"><div id="plo-fuel-box">
          <div id="plo-own">
            <label>Fuel for this flight: <span id="plo-fuel-value">\u2014</span></label>
            <div class="plo-fuel-row"><input id="plo-fuel-slider" type="range" min="0" max="0" step="50" value="0" disabled />
              <input id="plo-fuel-input" class="plo-fuel-num" type="number" min="0" max="0" step="1" value="0" disabled aria-label="Fuel in lbs" /> <span class="plo-unit-w">lbs</span></div>
            <div id="plo-fuel-suggest" class="plo-hint">Pick a specific destination to get a fuel suggestion.</div>
            <label class="plo-checkbox-row" title="Find Best Load uses this fuel level. Nothing is bought until you press the button, and only if this box is ticked."><input type="checkbox" id="plo-autoload" /> Add this fuel automatically when I press Fuel Plane and Load Cargo</label>
          </div>
        </div>
        </div>
        <div data-group="single" data-name="load" style="display:none"><label class="plo-checkbox-row" id="plo-toasty-row" style="display:none" title="Changes how jobs are listed, not which jobs are picked. Passengers first (most to fewest), then cargo (heaviest to lightest)."><input type="checkbox" id="plo-toasty" /> Toasty View</label>
        <div id="plo-summary"></div></div>
        <div data-group="single" data-name="options" style="display:none"><label>Cargo type</label><select id="plo-cargo-type"><option value="all">All (cargo and passengers)</option><option value="pax">Passengers only</option><option value="cargo">Cargo only</option></select><label>Optimization Method</label>
        <select id="plo-sort-mode">
          <option value="total">Highest total payout</option>
          <option value="per-distance">Highest payout per nm flown</option>
        </select>
        <label class="plo-checkbox-row" id="plo-same-dest-row" title="Off: every airport is compared on its own and the single best destination wins. On: the load can mix jobs for several destinations (multi-stop)."><input type="checkbox" id="plo-multi-stop" /> Allow Multi-Stop Search</label>
        </div>
      </div>

      <div id="plo-tab-route" style="display:none">
        <div class="plo-seg" id="plo-seg-route" role="tablist"><button type="button" data-seg="limits">Limits</button><button type="button" data-seg="fuel">Fuel</button><button type="button" data-seg="route">Route</button></div>
        <div data-group="route" data-name="limits">
          <div id="plo-route-company-controls">
            <div class="plo-budget-row">
            <div>
              <label>Max hops</label>
              <input id="plo-max-hops" type="number" value="5" min="1" max="15" />
            </div>
            <div>
              <label>Max hours</label>
              <input id="plo-max-hours" type="number" placeholder="no limit" min="0" step="0.5" />
            </div>
            <div>
              <label>Max nm</label>
              <input id="plo-max-distance" type="number" placeholder="no limit" min="0" />
            </div>
          </div>
          <label>Cargo type</label><select id="plo-rt-cargo-type"><option value="all">All (cargo and passengers)</option><option value="pax">Passengers only</option><option value="cargo">Cargo only</option></select>
          <label class="plo-checkbox-row"><input type="checkbox" id="plo-next-stop-only" /> Next stop only \u2014 at each stop, load only jobs going to the very next airport on the route (nothing carried through to a later stop)</label>
          <label class="plo-checkbox-row"><input type="checkbox" id="plo-prefer-hop" /> Prefer hopping \u2014 if routes A \u2192 B and B \u2192 C exist, do not use the direct A \u2192 C route (the plan goes through B)</label>
          
          </div>
          <div id="plo-route-free-controls" style="display:none">
          <label>Max hops</label>
          <input id="plo-free-max-hops" type="number" value="5" min="1" max="15" />
          <label>Minimum fuel to keep at each stop: <span id="plo-fuel-reserve-value">50%</span></label>
          <input id="plo-fuel-reserve" type="range" min="0" max="100" step="5" value="50" />
          <label>Route toward</label>
          <select id="plo-free-goal-mode">
            <option value="none" selected>No preference \u2014 most profitable</option>
            <option value="direction">A general direction\u2026</option>
            <option value="target">A specific airport (end near/at it)\u2026</option>
          </select>
          <div id="plo-free-direction-row" style="display:none">
            <label>Direction</label>
            <select id="plo-free-direction">
              <option value="0">N</option>
              <option value="45">NE</option>
              <option value="90">E</option>
              <option value="135">SE</option>
              <option value="180">S</option>
              <option value="225">SW</option>
              <option value="270">W</option>
              <option value="315">NW</option>
            </select>
          </div>
          <div id="plo-free-target-row" style="display:none">
            <label>Target ICAO</label>
            <input id="plo-free-target-icao" type="text" placeholder="e.g. KJFK" maxlength="10" style="text-transform:uppercase" />
          </div>
          
          <div class="plo-note">No company route network needed — at each stop this looks at every job actually posted there right now (any destination) and greedily picks whichever next stop nets the most profit, one hop at a time. That's different from Company Routes' exhaustive search (only tractable there because the route network is small and fixed) — this is a locally-greedy approximation, not guaranteed globally optimal. A direction/target preference narrows which stops are considered before profit breaks the tie; if nothing available lines up, it falls back to the most profitable option rather than dead-ending.</div>
        </div>

        
        </div>
        <div data-group="route" data-name="fuel" style="display:none"><div id="plo-rt-fuel-box">
            <div id="plo-rt-own">
              <label>Fuel for this flight: <span id="plo-rt-fuel-value">\u2014</span></label>
              <div class="plo-fuel-row"><input id="plo-rt-fuel-slider" type="range" min="0" max="0" step="50" value="0" disabled />
                <input id="plo-rt-fuel-input" class="plo-fuel-num" type="number" min="0" max="0" step="1" value="0" disabled aria-label="Fuel in lbs" /> <span class="plo-unit-w">lbs</span></div>
              <div id="plo-rt-fuel-suggest" class="plo-hint">Plan the route to get a fuel suggestion for the first leg.</div>
              <label class="plo-checkbox-row" title="Plan Route uses this fuel level. Nothing is bought until you press the button, and only if this box is ticked."><input type="checkbox" id="plo-rt-autoload" /> Add this fuel automatically when I press Fuel Plane and Load Cargo</label>
            </div>
          </div>
          </div>
        <div data-group="route" data-name="route" style="display:none">
        <label>Fuel price ($/lb)</label>
        <input id="plo-fuel-price" type="number" value="3.00" min="0" step="0.01" />
        <div id="plo-route-summary"></div>
        <div class="plo-note plo-note-warn">Estimate based on live data at planning time. Cargo is shared with other pilots — jobs on later stops may be taken before you arrive. Re-run "Find Best Load" at each real stop for up-to-date picks.</div>
      
        </div>
      </div>

      <div id="plo-tab-current" style="display:none">
        <div class="plo-note">Read-only — just looks up whatever flight is currently active in Pilops. Never creates, changes, or cancels anything.</div>
        <button id="plo-view-current">Refresh</button>
        <div id="plo-current-summary"></div>
      </div>

      
      <div id="plo-status"></div>
      </div>
      <div id="plo-bar"><button id="plo-run">Find Best Load</button><button id="plo-apply" type="button" disabled>Fuel Plane and Load Cargo</button><button id="plo-apply-first-leg" type="button">Fuel Plane and Load Cargo</button><button id="plo-plan-route">Plan Route (Company Routes Only)</button><button id="plo-plan-free-route">Plan Free Route</button><button id="plo-back" type="button">Go Back</button><button id="plo-simbrief" type="button">Generate SimBrief Flightplan</button><button id="plo-cancel-flight" type="button">Cancel Flight</button></div>
      <div class="plo-tabs">
        <button class="plo-tab active" data-tab="single" id="plo-tab-btn-single">Single Load</button>
        <button class="plo-tab" data-tab="route" id="plo-tab-btn-route">Route Planner</button>
        <button class="plo-tab" data-tab="current" id="plo-tab-btn-current">Current Flight</button>
      </div>
      <div id="plo-modal-host"></div>
      <div id="plo-settings" style="display:none"></div>
      <div id="plo-admin" style="display:none"></div>
      </div>
    `;
    document.body.appendChild(toggle);
    document.body.appendChild(panel);
    const destInfo = document.getElementById('plo-dest-info');
    if (destInfo) destInfo.title = routeCircuitLegend();
    const classInfo = document.getElementById('plo-class-info');
    if (classInfo) classInfo.title = aircraftClassLegend();

    restoreTogglePosition(toggle);
    // coming back from the side panel: put the button where it was saved (or by the money badge)
    new MutationObserver(() => { if (!document.documentElement.classList.contains('plo-sidepanel-mode')) setTimeout(() => restoreTogglePosition(toggle), 50); })
      .observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    const consumeDragFlag = makeToggleDraggable(toggle, panel);
    makePanelDraggable(panel, toggle, panel.querySelector('#plo-panel-header'));
    const spBtn = document.getElementById('plo-to-sidepanel');
    if (spBtn) spBtn.addEventListener('click', () => window.postMessage({ __pilopsPro: 'setMode', mode: 'sidepanel' }, window.location.origin));

    toggle.addEventListener('click', () => {
      if (consumeDragFlag()) return; // this click was the tail end of a drag — ignore it
      const visible = panel.style.display === 'block';
      if (visible) {
        closeCombo();
        panel.style.display = 'none';
      } else {
        positionPanel(toggle, panel);
        panel.style.display = 'block';
        loadAircraft();
      }
    });

    const comboInput = document.getElementById('plo-aircraft-input');
    comboInput.addEventListener('focus', openCombo);
    comboInput.addEventListener('click', openCombo);
    comboInput.addEventListener('input', onComboInput); // live: re-filters on every keystroke
    comboInput.addEventListener('blur', closeCombo);
    comboInput.addEventListener('keydown', onComboKeydown);
    // Keep keystrokes inside the field so Pilops' own page hotkeys can't swallow them.
    ['keydown', 'keyup', 'keypress'].forEach((evt) => comboInput.addEventListener(evt, (e) => e.stopPropagation()));
    document.getElementById('plo-aircraft-list').addEventListener('mousedown', onComboListMouseDown);
    document.getElementById('plo-aircraft-clear').addEventListener('mousedown', (e) => { e.preventDefault(); clearAircraft(); });
    document.getElementById('plo-company').addEventListener('change', onCompanyChange);
    document.getElementById('plo-aircraft').addEventListener('change', onAircraftChange);
    document.getElementById('plo-toasty').addEventListener('change', onToastyToggle);
    { // Toasty View only shows while a job list is on screen, right above it
      const sum = document.getElementById('plo-summary'), row = document.getElementById('plo-toasty-row');
      const sync = () => { row.style.display = sum.querySelector('.plo-job-check') ? '' : 'none'; };
      new MutationObserver(sync).observe(sum, { childList: true, subtree: true });
    }
    document.getElementById('plo-destination').addEventListener('change', updateFuelBox);
    wireDestCombo();
    wireFuelControls();
    wireSegments();
    wireSettings();
    loadSettings(); setTimeout(loadSettings, 1500);
    syncBar();
    // floating window: drag the bottom-right corner to resize; size is remembered; double-click the corner to reset
    if (PRO_MODE !== 'panel') {
      const SIZE_KEY = 'plo_panel_size_v1';
      const setSize = (w, h) => { panel.style.width = clampNum(w, 320, Math.max(320, window.innerWidth - 16)) + 'px'; panel.style.height = clampNum(h, 360, Math.max(360, window.innerHeight - 16)) + 'px'; panel.classList.add('plo-sized'); };
      try { const sv = JSON.parse(localStorage.getItem(SIZE_KEY) || 'null'); if (sv && sv.w && sv.h) setSize(sv.w, sv.h); } catch (e) { /* ignore */ }
      // two grips on the bottom edge: the right one grows the window to the right, the left one to the left (so it also works at the screen edge)
      ['br', 'bl'].forEach((corner) => {
        const grip = document.createElement('div'); grip.id = corner === 'br' ? 'plo-resize' : 'plo-resize-l'; grip.className = corner === 'bl' ? 'bl' : '';
        if (corner === 'bl') grip.setAttribute('style', ''); grip.title = 'Drag to resize. Double-click to reset.'; panel.appendChild(grip);
        grip.addEventListener('pointerdown', (e) => {
          e.preventDefault(); grip.setPointerCapture(e.pointerId);
          const r0 = panel.getBoundingClientRect(), w0 = r0.width, h0 = r0.height, x0 = e.clientX, y0 = e.clientY;
          const mv = (ev) => {
            const dx = ev.clientX - x0, dy = ev.clientY - y0;
            const w = corner === 'br' ? Math.min(w0 + dx, window.innerWidth - r0.left - 8) : Math.min(w0 - dx, r0.right - 8);
            setSize(w, Math.min(h0 + dy, window.innerHeight - r0.top - 8));
            if (corner === 'bl') panel.style.left = Math.max(8, r0.right - panel.getBoundingClientRect().width) + 'px';
          };
          const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); try { localStorage.setItem(SIZE_KEY, JSON.stringify({ w: panel.offsetWidth, h: panel.offsetHeight })); } catch (er) { /* ignore */ } };
          grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', up);
        });
        grip.addEventListener('dblclick', () => { panel.style.width = ''; panel.style.height = ''; panel.classList.remove('plo-sized'); try { localStorage.removeItem(SIZE_KEY); } catch (e) { /* ignore */ } });
      });
    }
    betaWire();
    ['plo-cargo-type', 'plo-rt-cargo-type'].forEach((id) => { const e = document.getElementById(id); if (e) e.addEventListener('change', () => { ['plo-cargo-type', 'plo-rt-cargo-type'].forEach((o) => { const x = document.getElementById(o); if (x && x !== e) x.value = e.value; }); }); });
    document.getElementById('plo-run').addEventListener('click', busy(runOptimizer));
    document.getElementById('plo-apply').addEventListener('click', busy(applyLoad));
    document.getElementById('plo-apply-first-leg').addEventListener('click', busy(applyFirstLeg));
    // "Plan again" link, and any change the pilot makes to a setting, bring the search button back
    document.getElementById('plo-panel').addEventListener('click', (e) => { const a = e.target.closest && e.target.closest('[data-plan-again]'); if (a) { e.preventDefault(); state.reopen[a.dataset.planAgain] = true; syncBar(); } });
    ['plo-pin', 'plo-content'].forEach((id) => { const n = document.getElementById(id); if (n) n.addEventListener('change', (e) => {
      if (!e.isTrusted || (e.target.classList && e.target.classList.contains('plo-job-check'))) return;
      const tb = (document.querySelector('.plo-tab.active') || {}).dataset; if (tb && state.reopen[tb.tab] === false) { state.reopen[tb.tab] = true; syncBar(); } }); });
    document.getElementById('plo-back').addEventListener('click', goBackToSearch);
    document.getElementById('plo-cancel-flight').addEventListener('click', cancelBlockedFlight);
    setTimeout(checkBlock, 1500); setInterval(checkBlock, 45000);
    document.getElementById('plo-simbrief').addEventListener('click', openSimbrief);
    document.getElementById('plo-plan-route').addEventListener('click', busy(planRoute));
    document.getElementById('plo-plan-free-route').addEventListener('click', busy(planFreeRoute));
    document.getElementById('plo-free-goal-mode').addEventListener('change', (e) => {
      document.getElementById('plo-free-direction-row').style.display = e.target.value === 'direction' ? 'block' : 'none';
      document.getElementById('plo-free-target-row').style.display = e.target.value === 'target' ? 'block' : 'none';
    });
    document.getElementById('plo-view-current').addEventListener('click', viewCurrentFlight);
    document.getElementById('plo-tab-btn-single').addEventListener('click', () => switchTab('single'));
    document.getElementById('plo-tab-btn-route').addEventListener('click', () => switchTab('route'));
    document.getElementById('plo-tab-btn-current').addEventListener('click', () => switchTab('current'));
    document.getElementById('plo-submode-company').addEventListener('click', () => switchRouteSubmode('company'));
    document.getElementById('plo-submode-free').addEventListener('click', () => switchRouteSubmode('free'));
    document.getElementById('plo-fuel-reserve').addEventListener('input', (e) => {
      document.getElementById('plo-fuel-reserve-value').textContent = `${e.target.value}%`;
    });
  }

  function setSeg(group, name) {
    document.querySelectorAll('[data-group="' + group + '"]').forEach((e) => { e.style.display = e.dataset.name === name ? '' : 'none'; });
    document.querySelectorAll('#plo-seg-' + group + ' button').forEach((b) => b.classList.toggle('active', b.dataset.seg === name));
  }
  function wireSegments() {
    ['single', 'route'].forEach((g) => {
      const bar = document.getElementById('plo-seg-' + g);
      if (bar) bar.addEventListener('click', (e) => { const b = e.target.closest('button[data-seg]'); if (b) setSeg(g, b.dataset.seg); });
    });
    setSeg('single', 'fuel'); setSeg('route', 'limits');
  }
  // bottom bar: one primary button per screen
  function syncBar() {
    const tab = (document.querySelector('.plo-tab.active') || {}).dataset ? document.querySelector('.plo-tab.active').dataset.tab : 'single';
    const sub = (document.querySelector('.plo-subtab.active') || {}).dataset ? document.querySelector('.plo-subtab.active').dataset.submode : 'company';
    const show = (id, on) => { const b = document.getElementById(id); if (b) b.style.display = on ? 'block' : 'none'; };
    const ap = !!state.applied && tab !== 'current'; // a load was just applied: Go Back + SimBrief replace the search buttons
    const hasS = !!document.getElementById('plo-summary-total'), hasR = !!document.querySelector('#plo-route-summary #plo-route-map');
    const readyS = tab === 'single' && hasS && !state.reopen.single && !ap, readyR = tab === 'route' && hasR && !state.reopen.route && !ap;
    show('plo-run', tab === 'single' && !ap && !readyS); show('plo-plan-route', tab === 'route' && sub === 'company' && !ap && !readyR); show('plo-plan-free-route', tab === 'route' && sub === 'free' && !ap && !readyR);
    show('plo-apply', readyS); show('plo-apply-first-leg', readyR);
    show('plo-back', ap); show('plo-simbrief', ap);
    const sbb = document.getElementById('plo-simbrief'); if (sbb) sbb.textContent = tab === 'route' ? 'SimBrief (first leg)' : 'SimBrief';
    const blk = !!state.blocked;
    ['plo-run', 'plo-apply', 'plo-apply-first-leg', 'plo-plan-route', 'plo-plan-free-route', 'plo-back', 'plo-simbrief'].forEach((id) => { if (blk) show(id, false); });
    show('plo-cancel-flight', blk);
    const bar = document.getElementById('plo-bar'); if (bar) bar.style.display = (tab === 'current' && !blk) ? 'none' : '';
    const ps = document.getElementById('plo-pin-single'), pr = document.getElementById('plo-pin-route'), tl = document.getElementById('plo-tiles');
    if (ps) ps.style.display = tab === 'single' ? '' : 'none';
    if (pr) pr.style.display = tab === 'route' ? '' : 'none';
    if (tl) tl.style.display = tab === 'current' ? 'none' : '';
    const rp = document.getElementById('plo-route-pick-row'); if (rp) rp.style.display = (sub === 'company' && rp.dataset.empty !== '1') ? '' : 'none';
  }
  function switchRouteSubmode(mode) {
    if (mode === 'free' && betaFreeBlocked()) mode = 'company'; // the airline switched Free Route off for this plane class
    document.getElementById('plo-route-company-controls').style.display = mode === 'company' ? 'block' : 'none';
    document.getElementById('plo-route-free-controls').style.display = mode === 'free' ? 'block' : 'none';
    document.getElementById('plo-submode-company').classList.toggle('active', mode === 'company');
    document.getElementById('plo-submode-free').classList.toggle('active', mode === 'free');
    syncBar();
  }

  function switchTab(tab) {
    if (state.applied) { state.applied = false; const st = document.getElementById('plo-status'); if (st && st.classList.contains('plo-applied')) setStatus(''); }
    document.getElementById('plo-tab-single').style.display = tab === 'single' ? 'block' : 'none';
    document.getElementById('plo-tab-route').style.display = tab === 'route' ? 'block' : 'none';
    document.getElementById('plo-tab-current').style.display = tab === 'current' ? 'block' : 'none';
    document.getElementById('plo-tab-btn-single').classList.toggle('active', tab === 'single');
    document.getElementById('plo-tab-btn-route').classList.toggle('active', tab === 'route');
    document.getElementById('plo-tab-btn-current').classList.toggle('active', tab === 'current');
    document.getElementById('plo-panel').classList.toggle('plo-view-current', tab === 'current');
    syncBar();
    if (tab === 'current') { const st = document.getElementById('plo-status'); if (st && st.classList.contains('plo-applied')) setStatus(''); }
    if (tab === 'current') viewCurrentFlight(); // always shows fresh data — cheap read-only GET
  }

  // tiles under the pinned card: estimated time (set by the time box), fuel plan, cargo room
  function refreshTiles() {
    const set = (id, v) => { const e = document.getElementById(id); if (e && e.textContent !== v) e.textContent = v; };
    const idxEl = document.getElementById('plo-aircraft');
    const aircraft = idxEl && idxEl.value !== '' ? state.aircraftOptions[idxEl.value] : null;
    if (!aircraft || !state.flight) { set('plo-tile-time', '—'); set('plo-tile-fuel', '—'); set('plo-tile-room', '—'); set('plo-tile-seats', ''); return; }
    const dest = (document.getElementById('plo-destination') || {}).value;
    set('plo-tile-time', dest && dest !== 'ANY' && state.tileTime ? state.tileTime : '—');
    const fuel = plannedFuelFor(aircraft);
    const staged = (state.flight.goods || []).reduce((s, g) => s + g.weight, 0);
    set('plo-tile-fuel', fmtNum(toDisp(fuel)));
    set('plo-tile-room', fmtNum(toDisp(Math.max(0, aircraft.type.cargo - fuel - staged))));
    const usedSeats = (state.flight.goods || []).filter((g) => g.type === 'PASSENGER').reduce((t, g) => t + g.quantity, 0);
    set('plo-tile-seats', aircraft.type.pax > 0 ? `${Math.max(0, aircraft.type.pax - usedSeats)} / ${aircraft.type.pax} seats free` : '');
  }
  setInterval(() => { try { refreshTiles(); } catch (e) { /* panel not built yet */ } }, 600);

  /**
   * Read-only viewer for whatever flight is currently active in Pilops —
   * calls Api.currentFlight() (a GET) and nothing else. Deliberately kept
   * separate from state.flight/onAircraftChange's create-or-cancel flow:
   * this never creates, syncs, or cancels anything, so it's safe to use
   * just to check status without risking the confirm-and-cancel prompt.
   */
  async function viewCurrentFlight() {
    const container = document.getElementById('plo-current-summary');
    if (!container) return;
    container.innerHTML = '<div class="plo-map-note">Loading current flight\u2026</div>';
    try {
      const flight = await Api.currentFlight();
      state.viewedFlight = flight;
      renderCurrentFlight(flight);
    } catch (e) {
      container.innerHTML = `<div class="plo-map-note">Could not load current flight: ${escHtml(e.message)}</div>`;
    }
  }

  // Toasty View (Single Load results only): passengers first (most passengers on top), then cargo (heaviest first).
  // Ties fall back to weight so the order is stable. Pure and non-mutating; display order only.
  function toastySort(jobs) {
    const pax = jobs.filter((g) => g.type === 'PASSENGER')
      .sort((a, b) => (b.quantity - a.quantity) || (b.weight - a.weight));
    const cargo = jobs.filter((g) => g.type !== 'PASSENGER').sort((a, b) => b.weight - a.weight);
    return pax.concat(cargo);
  }
  const toastyOn = () => { const cb = document.getElementById('plo-toasty'); return !!(cb && cb.checked); };

  function renderCurrentFlight(flight) {
    const container = document.getElementById('plo-current-summary');
    if (!container) return;

    if (!flight || !flight.id) {
      container.innerHTML = '<div class="plo-map-note">No active flight right now.</div>';
      return;
    }

    state.lastCurrentFlight = flight;
    const goods = flight.goods || [];
    const aircraft = state.aircraftOptions.find((a) => a.id === flight.aircraftId);
    const aircraftLabel = (aircraft && aircraft.type && aircraft.type.name)
      ? aircraft.type.name // make/model, e.g. "Pilatus PC-12" — no need for the raw registration/id
      : (aircraft && aircraft.registration) || flight.aircraftId; // fall back only if type name is unknown
    const usedWeight = goods.reduce((s, g) => s + g.weight, 0);
    const usedSeats = goods.filter((g) => g.type === 'PASSENGER').reduce((s, g) => s + g.quantity, 0);
    const cargoLbs = goods.filter((g) => g.type !== 'PASSENGER').reduce((s, g) => s + g.weight, 0);
    const totalValue = goods.reduce((s, g) => s + (g.price || 0), 0);

    const rowsHtml = goods.length
      ? goods.map((g) => `
          <tr>
            <td>${g.type === 'PASSENGER' ? g.quantity + ' pax' : 'Cargo'}</td>
            <td>${escHtml(g.destination)}</td>
            <td>${fmtNum(g.weight)} lbs</td>
            <td>${fmtMoney(g.price || 0)}</td>
            ${expiryCell(g)}
          </tr>
        `).join('')
      : '<tr><td colspan="5">Nothing loaded yet.</td></tr>';

    container.innerHTML = `
      <div class="plo-stop">
        <div class="plo-stop-header">Currently at ${escHtml(flight.from)}</div>
        <div class="plo-stop-line">Aircraft: ${escHtml(aircraftLabel)}</div>
        <div class="plo-stop-line"><b>Cargo On Board:</b></div>
        <ul class="plo-bullets">
          <li>${usedSeats} / ${aircraft && aircraft.type ? aircraft.type.pax : usedSeats} passengers</li>
          <li>${fmtNum(Math.round(cargoLbs))} lbs of cargo</li>
          <li>${aircraft ? fmtNum(Math.round(aircraft.fuel)) : '\u2014'} lbs of fuel</li>
        </ul>
        <div class="plo-stop-line">Pay for this flight is estimated <b>${fmtMoney(totalValue)}</b></div>
      </div>
      <table>
        <thead><tr><th>Type</th><th>Destination</th><th>Weight</th><th>Value</th><th>Expires</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div id="plo-current-map">Loading map\u2026</div>
    `;
    renderCurrentFlightMap(flight);
  }

  /** Star-pattern map: current airport in the middle, lines out to each distinct loaded-job destination. */
  async function renderCurrentFlightMap(flight) {
    if (!document.getElementById('plo-current-map')) return;
    const db = await loadAirportDb();

    // Guard against a Refresh click (or tab re-entry) superseding this render mid-fetch.
    if (state.viewedFlight !== flight) return;
    const mapEl = document.getElementById('plo-current-map');
    if (!mapEl) return;

    if (!db) {
      mapEl.innerHTML = '<div class="plo-map-note">Map unavailable — airport database failed to load.</div>';
      return;
    }

    const originAp = getAirport(db, flight.from);
    if (!originAp || !isFinite(originAp.lat)) {
      mapEl.innerHTML = '<div class="plo-map-note">Current airport not found in the airport database.</div>';
      return;
    }

    const destIcaos = Array.from(new Set((flight.goods || []).map((g) => g.destination)));
    const destPoints = destIcaos
      .map((icao) => ({ icao, ap: getAirport(db, icao) }))
      .filter((p) => p.ap && isFinite(p.ap.lat));

    if (destPoints.length === 0) {
      mapEl.innerHTML = '<div class="plo-map-note">No loaded job destinations with known coordinates to plot yet.</div>';
      return;
    }

    const points = [{ icao: flight.from, ap: originAp }, ...destPoints];
    const edges = destPoints.map((_, i) => [0, i + 1]); // every destination connects back to the origin

    renderInteractiveMap(mapEl, points, {
      edges,
      colorFor: (i) => (i === 0 ? '#2ecc71' : '#f0a020'),
      legend: `
        <div class="plo-map-legend">
          <span style="color:#2ecc71">\u25CF</span> Current location
          &nbsp;&nbsp;<span style="color:#f0a020">\u25CF</span> Loaded job destination
        </div>
      `,
    });
  }

  /* ======================================================================
   * COMPANY FILTER \u2014 narrows which aircraft the Aircraft dropdown lists.
   * state.aircraftOptions always holds EVERY aircraft, and each dropdown
   * option's value stays its index into that full list, so the planners,
   * Apply buttons, and Current Flight tab (which all look aircraft up by
   * that index or by id) are unaffected \u2014 only the visible options change.
   * Filter values: 'all', 'personal', or 'co:<companyId>'.
   * ==================================================================== */
  function aircraftMatchesFilter(a, filter) {
    if (filter === 'all') return true;
    if (filter === 'personal') return !a.companyId;
    return a.companyId === filter.slice(3);
  }

  // The id of the aircraft currently applied in the dropdown, if any.
  function currentAircraftId() {
    const a = state.selectedAircraftIdx !== '' ? state.aircraftOptions[state.selectedAircraftIdx] : null;
    return a ? a.id : null;
  }

  function renderCompanyDropdown() {
    const row = document.getElementById('plo-company-row');
    const sel = document.getElementById('plo-company');
    // Only worth showing if the pilot actually belongs to a company.
    row.style.display = state.companies.length ? 'block' : 'none';
    sel.innerHTML = '<option value="all">All aircraft</option><option value="personal">Personal</option>' +
      state.companies.map((c) => `<option value="co:${escHtml(c.id)}">${escHtml(c.name)}</option>`).join('');
    // A company that no longer exists (left it, or the list changed) falls back to All.
    const stillValid = state.selectedCompany === 'all' || state.selectedCompany === 'personal' ||
      state.companies.some((c) => `co:${c.id}` === state.selectedCompany);
    if (!stillValid) state.selectedCompany = 'all';
    sel.value = state.selectedCompany;
  }

  // Search match on tail number OR model/type name. Case-insensitive and
  // ignores punctuation/spacing, so "pc12", "PC-12" and "pc 12" all find a
  // "Pilatus PC-12", and "n123ab" finds "N-123AB". Several words must ALL
  // match (e.g. "pilatus n123"), in any order.
  const searchNorm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  function aircraftMatchesSearch(a, term) {
    const tokens = String(term || '').split(/\s+/).map(searchNorm).filter(Boolean);
    if (!tokens.length) return true;
    const hay = `${searchNorm(a.registration)} ${searchNorm(a.type && a.type.name)}`;
    return tokens.every((t) => hay.includes(t));
  }

  const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  // Rebuilds the HIDDEN <select id="plo-aircraft">, which stays the source of
  // truth for the selected aircraft (the planners, Apply buttons and
  // onAircraftChange all read it, so none of them had to change). It holds
  // every aircraft in the chosen company; the visible field in front of it
  // (the combobox below) shows the selected plane and does the searching.
  //
  // Keeps the selected aircraft if it's still listed (by id, since indices can
  // shift on a reload); if it isn't, the selection is cleared — locally
  // only. Nothing here touches the active flight on Pilops; only picking a
  // different aircraft (onAircraftChange) ever cancels one.
  function renderAircraftDropdown(prevAircraftId) {
    const sel = document.getElementById('plo-aircraft');
    const inCompany = state.aircraftOptions
      .map((o, i) => ({ o, i }))
      .filter(({ o }) => aircraftMatchesFilter(o, state.selectedCompany));

    sel.innerHTML = '<option value="">Select an aircraft…</option>' +
      inCompany.map(({ o, i }) => `<option value="${i}">${escHtml(o.label)}</option>`).join('');

    const keep = prevAircraftId ? inCompany.find(({ o }) => o.id === prevAircraftId) : null;
    if (keep) {
      sel.value = String(keep.i);
      state.selectedAircraftIdx = String(keep.i); // index may have shifted on reload
    } else {
      sel.value = '';
      if (prevAircraftId) {
        // The aircraft that was selected is no longer in view — drop everything
        // derived from it, same as clearing the field.
        state.selectedAircraftIdx = '';
        state.flight = null;
        state.existingGoodIds = [];
        state.routeItinerary = null;
        document.getElementById('plo-summary').innerHTML = '';
        document.getElementById('plo-route-summary').innerHTML = '';
      }
    }
    syncAircraftInput();
    if (state.comboOpen) renderComboList();
  }

  /* ======================================================================
   * AIRCRAFT COMBOBOX — one field that is both the dropdown and the search.
   * Click it to see the list; type to narrow it by tail number or model as
   * you go; pick a plane with a click, or Arrow keys + Enter. When you're not
   * typing, the field shows the selected plane. Choosing a plane sets the
   * hidden select and fires its 'change' event, so onAircraftChange (flight
   * create / cancel-confirm) runs exactly as it did with the native dropdown.
   * ==================================================================== */

  // Text shown in the field when the user isn't mid-search: the selected plane.
  // <<route-badges
  /* ======================================================================
   * DESTINATION BADGES (3.12.0)
   * Each destination in the Destination list gets a colored badge with the short code of the route circuit that leads
   * there from the current airport (hover = route number). Two circuits on the same leg = two badges.
   * Circuits are recognised by the start of the route code (route.icao). EDIT THIS TABLE to rename, recolor or add
   * circuits; routes that match no row simply get no badge.
   * ==================================================================== */
  // Route circuits are airline-specific data. They were removed for the public release and will come back as a general,
  // per-airline feature. With an empty table no badges are shown; the next-stop markers below do not depend on it.
  const ROUTE_CIRCUITS = [];
  function routeCircuitOf(code) {
    const c = String(code || '').toUpperCase();
    return ROUTE_CIRCUITS.find((x) => c.startsWith(x.prefix.toUpperCase())) || null;
  }
  function routeBadgesFor(routes, fromIcao, toIcao) {
    const from = String(fromIcao || '').trim().toUpperCase();
    const to = String(toIcao || '').trim().toUpperCase();
    const groups = new Map();
    for (const r of routes || []) {
      if (!r || !r.origin || !r.destination) continue;
      if (r.status && r.status !== 'ACTIVE') continue;
      if (String(r.origin.locationIcao || '').trim().toUpperCase() !== from) continue;
      if (String(r.destination.locationIcao || '').trim().toUpperCase() !== to) continue;
      const circ = routeCircuitOf(r.icao);
      if (!circ) continue;
      if (!groups.has(circ.short)) groups.set(circ.short, { short: circ.short, name: circ.name, color: circ.color, codes: [] });
      groups.get(circ.short).codes.push(String(r.icao));
    }
    return Array.from(groups.values()).map((g) => Object.assign(g, { codes: g.codes.sort() }));
  }
  function routeBadgesHtml(badges) {
    return (badges || []).map((b) =>
      `<span class="plo-badge" style="--plo-badge:${b.color}" title="${escHtml(b.codes.join(', ') + ' — ' + b.name)}">${escHtml(b.short)}</span>`
    ).join('');
  }
  // The line above the Destination field: for the picked destination, each circuit as a badge plus its name.
  function routeBadgeLineHtml(badges) {
    return (badges || []).map((b) =>
      `<span class="plo-dest-circuit">${escHtml(b.name)} – ${routeBadgesHtml([b])}</span>`
    ).join('');
  }
  // Legend tooltip text: every circuit, its badge code and which route numbers belong to it.
  function routeCircuitLegend() {
    return (ROUTE_CIRCUITS.length ? 'Badge = route circuit that leads to the destination from here (hover a badge for the route number).\n' +
      ROUTE_CIRCUITS.map((c) => `${c.name} – ${c.short} (${c.prefix}xx)`).join('\n') + '\n' : '') +
      Object.values(ROUTE_MARKS).map((m) => `${m.ch} ${m.text}`).join('\n');
  }
  // Next-stop markers (3.13.0), shown just left of the route badge:
  //   arrow (oneway)  = the destination is reached by a ONE-WAY company route from here (no company route runs back), i.e. the next stop;
  //   star (suggest)  = the single highest-earning company destination from here (see routeMarksFor);
  //   back  = the airport this plane just flew in from (so you don't ping-pong).
  const ROUTE_MARKS = {
    oneway: { ch: '➜', color: '#4aa3ff', text: 'Next stop on route' },
    suggest: { ch: '★', color: '#f5c542', text: 'Suggested next' },
    back: { ch: '↩', color: '#ff4d4f', text: 'This is where you just came from' },
  };
  // The ★ goes on exactly ONE destination: the one whose company routes from here have earned the most money
  // (sum of the routes' `revenue` = the P$ shown as REVENUE on each route's page in Pilops). Ties: a one-way
  // destination first, then the lowest route number. If exactly one destination is a one-way next stop (the arrow),
  // that one wins instead, whatever it earned. The airport you just came from is never starred.
  // kinds: 'back', 'oneway' (arrow only), 'suggest' (star only), 'both' (star + arrow).
  function routeMarksFor(routes, fromIcao, destinations, prevIcao) {
    const up = (v) => String(v || '').trim().toUpperCase();
    const from = up(fromIcao), prev = up(prevIcao);
    const out = {};
    const active = (routes || []).filter((r) => r && r.origin && r.destination && (!r.status || r.status === 'ACTIVE'));
    const has = (a, b) => active.some((r) => up(r.origin.locationIcao) === a && up(r.destination.locationIcao) === b);
    const cands = [];
    for (const d of destinations || []) {
      const D = up(d);
      if (!D || D === from) continue;
      if (prev && D === prev) { out[D] = 'back'; continue; }
      const rs = active.filter((r) => up(r.origin.locationIcao) === from && up(r.destination.locationIcao) === D);
      if (!rs.length) continue;
      const oneWay = !has(D, from);
      if (oneWay) out[D] = 'oneway';
      cands.push({
        D, oneWay,
        rev: rs.reduce((t, r) => t + (Number(r.revenue) || 0), 0),
        code: rs.map((r) => String(r.icao || '')).sort()[0] || '',
      });
    }
    // If exactly ONE destination continues the circuit (the one-way next stop, arrow), it gets the star whatever it earned.
    // With several destinations, or several one-way ones, the star goes by revenue.
    const onlyOneWay = cands.filter((c) => c.oneWay);
    cands.sort((x, y) => (y.rev - x.rev) || ((y.oneWay ? 1 : 0) - (x.oneWay ? 1 : 0)) || x.code.localeCompare(y.code));
    const win = onlyOneWay.length === 1 ? onlyOneWay[0] : cands[0];
    if (win) out[win.D] = out[win.D] === 'oneway' ? 'both' : 'suggest';
    return out;
  }
  // A one-way next stop that is also the suggested stop shows the star AND the arrow.
  const markKindsOf = (kind) => (kind === 'both' ? ['suggest', 'oneway'] : kind ? [kind] : []);
  function routeMarkOneHtml(k) {
    const m = ROUTE_MARKS[k];
    return m ? `<span class="plo-mark" style="color:${m.color}" title="${escHtml(m.text)}">${m.ch}</span>` : '';
  }
  const routeMarkHtml = (kind) => markKindsOf(kind).map(routeMarkOneHtml).join('');
  // Legend row above the badge rows for the picked destination.
  function routeMarkLineHtml(kind) {
    return markKindsOf(kind).map((k) => {
      const m = ROUTE_MARKS[k];
      return m ? `<div class="plo-dest-circuit plo-mark-row${k === 'back' ? ' plo-mark-warn' : ''}">${escHtml(m.text)} ${routeMarkOneHtml(k)}</div>` : '';
    }).join('');
  }
  // route-badges>>

  // Looks up the company's routes (cached for 5 minutes) and works out the badges for each destination. Best effort:
  // if anything fails the list just shows no badges.
  // Where this plane just came from: the newest finished flight of this plane that ended here (from /flight/history,
  // which only lists the signed-in pilot's own flights; if none is found there is simply no return marker).
  async function previousAirportOf(aircraftId, hereIcao) {
    try {
      const c = state.histCache;
      if (!c || Date.now() - c.at > 60 * 1000) state.histCache = { at: Date.now(), rows: (await Api.flightHistory(1, 100)).flightHistoryInfo || [] };
      const here = String(hereIcao || '').toUpperCase();
      const rows = state.histCache.rows
        .filter((f) => f && f.aircraftId === aircraftId && f.finishedAt && String(f.to || '').toUpperCase() === here)
        .sort((a, b) => new Date(b.finishedAt) - new Date(a.finishedAt));
      return rows.length ? String(rows[0].from || '').toUpperCase() : null;
    } catch (e) { return null; }
  }
  async function loadDestBadges(companyId, fromIcao, destinations, aircraftId) {
    state.destBadges = {};
    state.destMarks = {};
    let routes = [];
    try {
      if (companyId) {
        const cache = state.routeCache || (state.routeCache = {});
        let hit = cache[companyId];
        if (!hit || Date.now() - hit.at > 5 * 60 * 1000) { hit = { at: Date.now(), routes: await Api.listRoutes(companyId) }; cache[companyId] = hit; }
        routes = hit.routes;
        for (const d of destinations) {
          const b = routeBadgesFor(routes, fromIcao, d);
          if (b.length) state.destBadges[String(d).toUpperCase()] = b;
        }
      }
    } catch (e) { console.info('[PRO Flight Planner] route badges unavailable:', e.message); }
    try { // airline rules (beta): the badge of every airline route that has a leg from here to the destination
      const b = betaApi(); const extra = b && b.destBadges && companyId ? await b.destBadges(companyId, fromIcao, destinations) : null;
      if (extra) for (const d of Object.keys(extra)) { const k = String(d).toUpperCase(); state.destBadges[k] = (state.destBadges[k] || []).concat(extra[d]); }
    } catch (e) { console.info('[PRO Flight Planner] airline badges unavailable:', e.message); }
    try {
      const prev = aircraftId ? await previousAirportOf(aircraftId, fromIcao) : null;
      state.destMarks = routeMarksFor(routes, fromIcao, destinations, prev);
    } catch (e) { console.info('[PRO Flight Planner] next-stop markers unavailable:', e.message); }
  }
  const destMarkOf = (v) => (state.destMarks || {})[String(v || '').toUpperCase()] || '';
  const destTrailHtml = (v) => routeMarkHtml(destMarkOf(v)) + routeBadgesHtml(destBadgesOf(v));
  const destBadgesOf = (v) => (state.destBadges || {})[String(v || '').toUpperCase()] || [];

  // The Destination list is a custom dropdown (so it can show badges and tooltips) that mirrors the hidden
  // <select id="plo-destination">, which stays the single source of truth for the rest of the tool.
  function destOpts() { return Array.from(document.getElementById('plo-destination').options); }
  function syncDestButton() {
    const sel = document.getElementById('plo-destination');
    const opt = sel.options[sel.selectedIndex];
    document.getElementById('plo-dest-text').textContent = opt ? opt.textContent : '';
    document.getElementById('plo-dest-badges').innerHTML = opt ? destTrailHtml(opt.value) : '';
    const line = document.getElementById('plo-dest-class');
    if (line) {
      const b = opt ? destBadgesOf(opt.value) : [];
      const mk = opt ? destMarkOf(opt.value) : '';
      line.innerHTML = routeMarkLineHtml(mk) + routeBadgeLineHtml(b);
      line.style.display = (b.length || mk) ? '' : 'none';
    }
  }
  function renderDestList() {
    const sel = document.getElementById('plo-destination');
    const list = document.getElementById('plo-dest-list');
    state.destActive = Math.max(0, Math.min(state.destActive || 0, sel.options.length - 1));
    list.innerHTML = destOpts().map((o, n) =>
      `<li role="option" data-v="${escHtml(o.value)}" class="plo-combo-item${n === state.destActive ? ' active' : ''}${o.value === sel.value ? ' selected' : ''}"><span>${escHtml(o.textContent)}</span><span class="plo-dest-badges">${destTrailHtml(o.value)}</span></li>`
    ).join('');
    const act = list.querySelector('.plo-combo-item.active');
    if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
  }
  function openDest() {
    const sel = document.getElementById('plo-destination');
    state.destOpen = true; state.destActive = Math.max(0, sel.selectedIndex);
    document.getElementById('plo-dest-list').style.display = 'block';
    document.getElementById('plo-dest-btn').setAttribute('aria-expanded', 'true');
    renderDestList();
  }
  function closeDest() {
    state.destOpen = false;
    const list = document.getElementById('plo-dest-list'); if (list) list.style.display = 'none';
    const btn = document.getElementById('plo-dest-btn'); if (btn) btn.setAttribute('aria-expanded', 'false');
  }
  function pickDest(value) {
    const sel = document.getElementById('plo-destination');
    const changed = sel.value !== value;
    sel.value = value;
    closeDest(); syncDestButton();
    if (changed) sel.dispatchEvent(new Event('change')); // -> updateFuelBox
  }
  function refreshDestCombo() { syncDestButton(); if (state.destOpen) renderDestList(); }
  function wireDestCombo() {
    const btn = document.getElementById('plo-dest-btn');
    const list = document.getElementById('plo-dest-list');
    btn.addEventListener('click', () => (state.destOpen ? closeDest() : openDest()));
    list.addEventListener('mousedown', (e) => {
      e.preventDefault();
      const li = e.target.closest ? e.target.closest('.plo-combo-item') : null;
      if (li) pickDest(li.dataset.v);
    });
    btn.addEventListener('keydown', (e) => {
      e.stopPropagation(); // keep keystrokes away from Pilops' page hotkeys
      const n = document.getElementById('plo-destination').options.length;
      if (e.key === 'Escape') { closeDest(); return; }
      if (!state.destOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); openDest(); return; }
      if (!state.destOpen) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); state.destActive = Math.min(n - 1, (state.destActive || 0) + 1); renderDestList(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); state.destActive = Math.max(0, (state.destActive || 0) - 1); renderDestList(); }
      else if (e.key === 'Enter') { e.preventDefault(); const o = destOpts()[state.destActive || 0]; if (o) pickDest(o.value); }
    });
    document.addEventListener('mousedown', (e) => {
      if (state.destOpen && e.target.closest && !e.target.closest('.plo-dest')) closeDest();
    }, true);
  }

  // <<aircraft-class
  /* ======================================================================
   * AIRCRAFT CLASS DOTS (3.12.0)
   * Every plane gets a colored dot for its class: the COLOR is the category (Props / Turboprops / Jets / Airliners),
   * a FILLED dot means Large and a RING means Small. Large = passengers (pax) at or above `largeFrom`.
   * EDIT THIS TABLE to change names, colors or cut-offs (the cut-offs are proposed and not yet approved by the owner).
   * Pilops' own category is used exactly as the Pilops site lists it (no corrections; 3.12.2).
   * ==================================================================== */
  const AIRCRAFT_CLASSES = {
    PROPELLERS: { name: 'Props', color: '#f5a623', colorName: 'amber', largeFrom: 4 },
    TURBOPROPS: { name: 'Turboprops', color: '#4aa3ff', colorName: 'blue', largeFrom: 15 },
    JETS: { name: 'Jets', color: '#2ecc71', colorName: 'green', largeFrom: 9 },
    AIRLINERS: { name: 'Airliners', color: '#b77bff', colorName: 'purple', largeFrom: 151 },
  };
  function aircraftClassOf(type) {
    if (!type) return null;
    let key = String(type.category || '').toUpperCase();
    const cfg = AIRCRAFT_CLASSES[key];
    if (!cfg) return null;
    const pax = Number(type.pax != null ? type.pax : type.seats);
    const known = type.pax != null || type.seats != null ? isFinite(pax) : false;
    const size = known ? (pax >= cfg.largeFrom ? 'Large' : 'Small') : null;
    return {
      key, name: cfg.name, color: cfg.color, size, pax: known ? pax : null,
      text: cfg.name + (size ? ' – ' + size : '') + (known ? ' (' + pax + ' pax)' : ''),
    };
  }
  function classDotHtml(cls) {
    if (!cls) return '';
    return `<span class="plo-dot${cls.size === 'Small' ? ' small' : ''}" style="--plo-dot:${cls.color}"></span>`;
  }
  function aircraftClassLegend() {
    const rows = Object.values(AIRCRAFT_CLASSES).map((c) => `${c.name} (${c.colorName}): Large = ${c.largeFrom}+ pax`);
    return 'Dot color = aircraft class. Filled dot = Large, ring = Small.\n' + rows.join('\n') +
      '\nCategories are the ones Pilops lists for each plane.';
  }
  // aircraft-class>>

  const aircraftLabel = (o) => (o.locked ? '\uD83D\uDD12 ' : '') + o.label + (o.locked ? ' \u2014 in use' : '');

  function syncAircraftInput() {
    const input = document.getElementById('plo-aircraft-input');
    if (!input) return;
    const sel = document.getElementById('plo-aircraft');
    const a = sel.value !== '' ? state.aircraftOptions[sel.value] : null;
    if (!state.comboTyping) input.value = a ? aircraftLabel(a) : '';
    const cls = a ? aircraftClassOf(a.type) : null;
    input.title = cls ? cls.text : '';
    const classBox = document.getElementById('plo-aircraft-class');
    if (classBox) {
      if (cls) { classBox.innerHTML = classDotHtml(cls) + escHtml(cls.text); classBox.style.display = 'block'; }
      else { classBox.innerHTML = ''; classBox.style.display = 'none'; }
    }
    const anyInCompany = state.aircraftOptions.some((o) => aircraftMatchesFilter(o, state.selectedCompany));
    input.placeholder = state.aircraftOptions.length === 0 ? 'Loading aircraft…'
      : anyInCompany ? 'Select an aircraft… (type to search)' : 'No aircraft for this selection';
    document.getElementById('plo-aircraft-clear').style.display = a ? 'block' : 'none';
  }

  // Planes in the chosen company that match what's been typed (everything if nothing typed).
  function comboItems() {
    const term = state.comboTyping ? state.aircraftSearch : '';
    return state.aircraftOptions
      .map((o, i) => ({ o, i }))
      .filter(({ o }) => aircraftMatchesFilter(o, state.selectedCompany) && aircraftMatchesSearch(o, term));
  }

  function renderComboList() {
    const list = document.getElementById('plo-aircraft-list');
    const items = comboItems();
    if (!items.length) {
      const term = state.comboTyping ? state.aircraftSearch.trim() : '';
      list.innerHTML = `<li class="plo-combo-empty">${term ? `No aircraft match “${escHtml(term)}”` : 'No aircraft for this selection'}</li>`;
      return;
    }
    state.comboActive = Math.max(0, Math.min(state.comboActive, items.length - 1));
    const selVal = document.getElementById('plo-aircraft').value;
    list.innerHTML = items.map(({ o, i }, n) => {
      const cls = aircraftClassOf(o.type);
      return `<li role="option" data-i="${i}"${cls ? ` title="${escHtml(cls.text)}"` : ''} class="plo-combo-item${o.locked ? ' locked' : ''}${n === state.comboActive ? ' active' : ''}${String(i) === selVal ? ' selected' : ''}">${classDotHtml(cls)}${escHtml(aircraftLabel(o))}</li>`;
    }).join('');
    const act = list.querySelector('.plo-combo-item.active');
    if (act && act.scrollIntoView) act.scrollIntoView({ block: 'nearest' });
  }

  function openCombo() {
    if (state.comboOpen) return;
    state.comboOpen = true;
    state.comboTyping = false;
    state.aircraftSearch = '';
    // Start the highlight on the selected plane so Arrow keys continue from it.
    const sel = document.getElementById('plo-aircraft');
    const at = comboItems().findIndex(({ i }) => String(i) === sel.value);
    state.comboActive = at >= 0 ? at : 0;
    document.getElementById('plo-aircraft-list').style.display = 'block';
    document.getElementById('plo-aircraft-input').setAttribute('aria-expanded', 'true');
    renderComboList();
  }

  // Closing always puts the selected plane's label back in the field, so
  // abandoning a half-typed search never leaves stray text behind.
  function closeCombo() {
    state.comboOpen = false;
    state.comboTyping = false;
    state.aircraftSearch = '';
    const list = document.getElementById('plo-aircraft-list');
    if (list) list.style.display = 'none';
    const input = document.getElementById('plo-aircraft-input');
    if (input) input.setAttribute('aria-expanded', 'false');
    syncAircraftInput();
  }

  function chooseAircraft(index) {
    const sel = document.getElementById('plo-aircraft');
    const picked = state.aircraftOptions[index];
    if (picked && picked.locked) {
      // Another flight holds this plane — Pilops would refuse (aircraft_locked), so don't even try.
      closeCombo();
      document.getElementById('plo-aircraft-input').blur();
      setStatus(`${picked.registration} is in use by another flight right now (Pilops status IN_USE), so it can't be selected. It frees up when that flight finishes.`, true);
      return;
    }
    const changed = sel.value !== String(index);
    sel.value = String(index);
    closeCombo();
    document.getElementById('plo-aircraft-input').blur();
    if (changed) sel.dispatchEvent(new Event('change')); // -> onAircraftChange; picking the same plane again is a no-op
  }

  // If the selected plane has an empty flight (nothing loaded onto it),
  // cancel it so the plane isn't left IN_USE (locked for company mates) just because it was browsed.
  async function releaseScriptFlight() {
    const f = state.flight;
    // Any EMPTY flight on the selected plane counts, including one left over from an earlier page load
    // (which is why this doesn't require the flight to have been created in this session). Flights with
    // cargo loaded are never touched.
    if (!f || !f.id || (f.goods || []).length > 0 || flightStarted(f)) return;
    try {
      await cancelFlightResilient(f.id);
      state.createdFlightId = null;
      setStatus('Released the aircraft \u2014 the empty flight this tool opened was cancelled.');
      loadAircraft(); // refresh IN_USE statuses
    } catch (e) {
      setStatus(`Couldn't release the aircraft automatically: ${e.message}`, true);
    }
  }

  async function clearAircraft() {
    const sel = document.getElementById('plo-aircraft');
    const changed = sel.value !== '';
    if (changed) await releaseScriptFlight();
    sel.value = '';
    closeCombo();
    if (changed) sel.dispatchEvent(new Event('change')); // onAircraftChange's blank branch resets the tool's state
  }

  function onComboInput(e) {
    openCombo(); // no-op if already open; reopens after Escape
    state.comboTyping = true;
    state.aircraftSearch = e.target.value;
    state.comboActive = 0; // best match first
    renderComboList();
  }

  function onComboKeydown(e) {
    const items = comboItems();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!state.comboOpen) { openCombo(); return; }
      if (!items.length) return;
      state.comboActive = (state.comboActive + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      renderComboList();
    } else if (e.key === 'Enter') {
      if (state.comboOpen && items[state.comboActive]) { e.preventDefault(); chooseAircraft(items[state.comboActive].i); }
    } else if (e.key === 'Escape') {
      if (state.comboOpen) { e.preventDefault(); closeCombo(); }
    }
  }

  // mousedown (not click) so it lands before the field's blur would close the
  // list; preventDefault keeps focus in the field.
  function onComboListMouseDown(e) {
    e.preventDefault();
    const li = e.target.closest ? e.target.closest('.plo-combo-item') : null;
    if (li) chooseAircraft(parseInt(li.dataset.i, 10));
  }

  function onCompanyChange() {
    state.selectedCompany = document.getElementById('plo-company').value;
    renderAircraftDropdown(currentAircraftId());
    const shown = state.aircraftOptions.filter((a) => aircraftMatchesFilter(a, state.selectedCompany)).length;
    setStatus(shown ? `Showing ${shown} aircraft.` : 'No aircraft for this selection.');
  }

  async function loadAircraft() {
    try {
      checkBlock();
      setStatus('Loading your aircraft\u2026');
      const data = await Api.listAircraft();
      const prevAircraftId = currentAircraftId(); // capture before the list is replaced
      const opts = [];
      // If the aircraft list carries a lock flag, pick it up. Otherwise planes get marked
      // the first time Pilops answers 'aircraft_locked' (see onAircraftChange).
      // Observed on the live API: every aircraft has status 'AVAILABLE' | 'IN_USE'. IN_USE means an
      // unfinished flight holds it (flightHistory[0].finishedAt === null) and POST /flight answers
      // 400 aircraft_locked. The pilot's OWN active flight also makes its plane IN_USE, and that one
      // must stay selectable (the script reuses that flight).
      let ownAircraftId = null;
      try { const cf = await Api.currentFlight(); ownAircraftId = (cf && cf.id && cf.aircraftId) || null; } catch (e) { /* none */ }
      state.ownFlightAircraftId = ownAircraftId;
      const lockedFlag = (a) => a.status === 'IN_USE' && a.id !== ownAircraftId;
      let loggedKeys = false;
      const logKeys = (a) => { if (!loggedKeys) { loggedKeys = true; console.info('[PRO Flight Planner] aircraft fields:', Object.keys(a || {})); } };
      for (const a of (data.private || [])) {
        logKeys(a);
        opts.push({
          locked: lockedFlag(a),
          id: a.id, companyId: '', companyName: null, companyIcao: '', currentLocation: a.currentLocation,
          registration: a.registration || '', type: a.type, fuel: a.fuel,
          label: `${a.registration} \u2014 ${a.type.name} \u2014 ${a.currentLocation} (personal)`,
        });
      }
      for (const co of (data.company || [])) {
        for (const a of (co.aircrafts || [])) {
          logKeys(a);
          opts.push({
            locked: lockedFlag(a),
            id: a.id, companyId: co.id, companyName: co.name, companyIcao: co.icao || '', currentLocation: a.currentLocation,
            registration: a.registration || '', type: a.type, fuel: a.fuel,
            label: `${a.registration} \u2014 ${a.type.name} \u2014 ${a.currentLocation} (${co.name})`,
          });
        }
      }
      state.aircraftOptions = opts;
      state.companies = (data.company || []).map((co) => ({ id: co.id, name: co.name }));
      renderCompanyDropdown();
      renderAircraftDropdown(prevAircraftId);
      setStatus(opts.length ? `Loaded ${opts.length} aircraft.` : 'No aircraft found.');
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  // Blocked mode: the pilot has a STARTED flight. Only the Current Flight tab (full width) and a red Cancel Flight button remain.
  async function checkBlock() {
    try {
      if (!bearerToken || state.blockBusy) return;
      const f = await Api.currentFlight();
      const started = !!(f && f.id && flightStarted(f));
      if (started) { state.blocked = f; } else if (state.blocked) { state.blocked = null; }
      applyBlock();
    } catch (e) { /* not signed in yet, or offline: try again at the next check */ }
  }
  function applyBlock() {
    const panel = document.getElementById('plo-panel'); if (!panel) return;
    const was = panel.classList.contains('plo-blocked'), now = !!state.blocked;
    panel.classList.toggle('plo-blocked', now);
    if (now && !was) { state.applied = false; switchTab('current'); }
    else if (!now && was) switchTab('single');
    else syncBar();
    const st = document.getElementById('plo-status');
    if (now && st) { // the space under the flight shows when Pilops says the flight started
      const t = state.blocked.startedAt ? new Date(state.blocked.startedAt) : null;
      if (t && !isNaN(t)) { st.textContent = 'Flight started: ' + t.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); st.className = 'plo-started'; st.style.color = ''; }
      else if (st.classList.contains('plo-applied') || st.classList.contains('plo-started')) setStatus('');
    } else if (st && st.classList.contains('plo-started')) setStatus('');
  }
  async function cancelBlockedFlight() {
    const f = state.blocked; if (!f) return;
    const ok = await betaConfirmCancel({ from: f.from, jobs: (f.goods || []).length, started: true });
    if (!ok) return;
    try {
      setStatus(`Cancelling your flight from ${f.from}\u2026`);
      state.blockBusy = true;
      await cancelFlightResilient(f.id);
      state.blocked = null; state.flight = null; state.existingGoodIds = []; state.createdFlightId = null;
      state.blockBusy = false;
      applyBlock(); setStatus('Your flight was cancelled. You can plan a new one now.');
      loadAircraft();
    } catch (e) { state.blockBusy = false; setStatus(`Could not cancel the flight: ${e.message}`, true); }
  }
  // A flight is "started" once the pilot is flying it. Field names are NOT verified on the live API: startedAt, or a status that says so.
  function flightStarted(f) { return !!(f && (f.startedAt || /STARTED|IN_PROGRESS|IN_FLIGHT|FLYING|AIRBORNE/i.test(String(f.status || '')))); }
  async function betaConfirmCancel(info) { const b = betaApi(); try { if (b && b.confirmCancel) return await b.confirmCancel(info); } catch (e) { /* fall through */ } return window.confirm(`Your flight from ${info.from} with ${info.jobs} job(s) loaded will be cancelled. Continue?`); }
  async function onAircraftChange() {
    state.applied = false; syncBar();
    const sel = document.getElementById('plo-aircraft');
    const idx = sel.value;
    const destSel = document.getElementById('plo-destination');
    document.getElementById('plo-summary').innerHTML = '';
    document.getElementById('plo-route-summary').innerHTML = '';
    state.flight = null;
    state.existingGoodIds = [];
    state.routeItinerary = null;
    if (idx === '') { state.selectedAircraftIdx = ''; syncAircraftInput(); updateFuelBox(); return; }
    const aircraft = state.aircraftOptions[idx];
    try {
      setStatus('Checking for an existing flight on this aircraft\u2026');
      let flight = await Api.currentFlight();

      if (flight && flight.id && flight.aircraftId !== aircraft.id) {
        // Pilops only allows one active flight at a time — switching
        // aircraft while a different flight is in progress errors out
        // unless that flight is cancelled first.
        const loadedJobs = flight.goods || [];
        if (flightStarted(flight)) { // never cancel a flight the pilot has started
          sel.value = state.selectedAircraftIdx; syncAircraftInput(); state.flight = flight; state.existingGoodIds = loadedJobs.map((g) => g.id);
          state.blocked = flight; applyBlock();
          setStatus(`Your flight from ${flight.from} has started, so it cannot be cancelled or switched here. Finish it in MSFS first.`, true);
          return;
        }
        const confirmMsg = loadedJobs.length > 0
          ? `You have an active flight from ${flight.from} with ${loadedJobs.length} job(s) already loaded ` +
            `(cargo/passengers). Switching aircraft will cancel that flight and lose the loaded load. Continue?`
          : `You have an active flight from ${flight.from} on a different aircraft. ` +
            `Switching aircraft will cancel that flight. Continue?`;

        // Only interrupt the pilot when something would actually be lost. An empty flight (no cargo/pax
        // loaded) is cancelled silently, so switching planes while browsing never throws up a popup.
        if (loadedJobs.length > 0 && !(await betaConfirmCancel({ from: flight.from, jobs: loadedJobs.length }))) {
          sel.value = state.selectedAircraftIdx; // revert — that flight is still active/untouched
          syncAircraftInput();
          state.flight = flight;
          state.existingGoodIds = loadedJobs.map((g) => g.id);
          setStatus('Kept the existing flight — aircraft selection unchanged.');
          return;
        }

        setStatus(`Cancelling previous flight from ${flight.from}\u2026`);
        try {
          await cancelFlightResilient(flight.id);
        } catch (e) {
          // Cancel failed, so the old flight is still active server-side —
          // revert the dropdown and restore state to match, rather than
          // leaving the UI pointed at an aircraft with no matching flight.
          sel.value = state.selectedAircraftIdx;
          syncAircraftInput();
          state.flight = flight;
          state.existingGoodIds = loadedJobs.map((g) => g.id);
          setStatus(`Could not cancel the previous flight, so the aircraft switch was aborted: ${e.message}`, true);
          return;
        }
        flight = null; // force createFlight below
      }

      if (!flight || !flight.id || flight.aircraftId !== aircraft.id) {
        setStatus('Creating a new flight for this aircraft\u2026');
        try {
          flight = await Api.createFlight(aircraft.id, aircraft.companyId);
          state.createdFlightId = flight && flight.id ? flight.id : null;
        } catch (e) {
          // Flight couldn't be created, so don't leave the UI pointed at this plane.
          sel.value = state.selectedAircraftIdx;
          syncAircraftInput();
          if (/aircraft_locked/.test(e.message)) {
            state.lockedIds.add(aircraft.id);
            aircraft.locked = true; // status was stale — taken since the list loaded
            if (state.comboOpen) renderComboList();
            setStatus(
              `${aircraft.registration} is locked by Pilops right now (aircraft_locked), so a flight can't be started on it. ` +
              `It's usually mid-flight, in maintenance, or in use by someone else. Selection unchanged.`, true);
          } else {
            setStatus(e.message, true);
          }
          // The earlier plane's flight state was reset at the top of this handler; reload it.
          if (state.selectedAircraftIdx !== '' && state.selectedAircraftIdx !== idx) {
            const msg = document.getElementById('plo-status').textContent;
            await onAircraftChange();
            setStatus(msg + '\n' + document.getElementById('plo-status').textContent, true);
          }
          return;
        }
      }
      state.flight = flight;
      state.selectedAircraftIdx = idx;
      state.existingGoodIds = (flight.goods || []).map((g) => g.id);
      const usedWeight = (flight.goods || []).reduce((s, g) => s + g.weight, 0);
      const usedSeats = (flight.goods || [])
        .filter((g) => g.type === 'PASSENGER')
        .reduce((s, g) => s + g.quantity, 0);
      const weightRoom = Math.max(0, aircraft.type.cargo - plannedFuelFor(aircraft) - usedWeight);
      setStatus('');
      logEvent('aircraft', Object.assign(logCtx(), { jobsOnFlight: (flight.goods || []).length, usedSeats }));

      const statusBeforeDest = document.getElementById('plo-status').textContent;
      setStatus(statusBeforeDest + '\nLoading destinations\u2026');
      let destinations = [];
      try {
        const filter = await Api.goodsFilter(flight.from, flight.id);
        destinations = filter.destinations || [];
        console.info(`[PRO Flight Planner] Pilops listed ${destinations.length} destination(s) from ${flight.from}.`);
      } catch (e) { /* filter endpoint can come back empty on brand-new flights; that's fine */ }

      // Best-effort enrichment: if the airport DB hasn't loaded yet (still
      // fetching, blocked by CSP, or GitHub unreachable), labels just fall
      // back to plain ICAO — the dropdown is never blocked on this.
      const airportDb = await loadAirportDb();
      const originAp = getAirport(airportDb, flight.from);
      await loadDestBadges(aircraft.companyId, flight.from, destinations, aircraft.id);
      // Order: airline-route destinations first, then the rest; each group shortest distance first.
      const miles = (d) => { const a = getAirport(airportDb, d); return originAp && a && isFinite(originAp.lat) && isFinite(a.lat) ? haversineMiles(originAp.lat, originAp.lon, a.lat, a.lon) : Infinity; };
      const isCo = (d) => !!(destBadgesOf(d).length || destMarkOf(d));
      destinations = destinations.map((d) => ({ d, co: isCo(d) ? 0 : 1, mi: miles(d) })).sort((x, y) => x.co - y.co || x.mi - y.mi || String(x.d).localeCompare(String(y.d))).map((x) => x.d);
      destSel.innerHTML = '<option value="ANY">Any (most lucrative overall)</option>' +
        destinations
          .map((d) => `<option value="${escHtml(d)}">${escHtml(formatDestinationLabel(d, originAp, getAirport(airportDb, d)))}</option>`)
          .join('');
      refreshDestCombo();
      setStatus(statusBeforeDest); // destinations are loaded: drop the "Loading destinations..." line
      updateFuelBox();

      // Diagnostic: if the DB loaded and there ARE destinations, but not a
      // single one enriched with distance/direction, something's mismatched
      // between what /goods/{icao}/filter returns and the airport DB's key
      // format — this makes that visible instead of silently degrading.
      if (airportDb && originAp && destinations.length > 0) {
        const matched = destinations.filter((d) => getAirport(airportDb, d)).length;
        if (matched === 0) {
          console.warn(
            '[PRO Flight Planner] None of the destinations from /goods/{icao}/filter matched the airport ' +
            'database, so distance/direction is missing for all of them. Sample raw destination values:',
            destinations.slice(0, 5)
          );
        }
      }
    } catch (e) {
      setStatus(e.message, true);
    }
  }

  // Re-renders what's already on screen in the new order, keeping any rows the pilot has unchecked.
  function onToastyToggle() {
    if (state.lastResult && state.lastItemsById && document.querySelector('#plo-summary .plo-job-check')) {
      const unchecked = Array.from(document.querySelectorAll('#plo-summary .plo-job-check:not(:checked)')).map((cb) => cb.dataset.id);
      renderSummary(state.lastResult, Array.from(state.lastItemsById.values()));
      let touched = false;
      document.querySelectorAll('#plo-summary .plo-job-check').forEach((cb) => {
        if (unchecked.includes(cb.dataset.id)) { cb.checked = false; touched = true; }
      });
      if (touched) document.querySelector('#plo-summary .plo-job-check').dispatchEvent(new Event('change'));
    }
  }

  // 2.16.0: fuel needed to depart for each destination (estimate + margin, never below what is onboard).
  // null = no estimate possible; 'FAR' = more than the tank holds.
  async function fuelByDestination(aircraft, from, dests) {
    const min = Math.ceil(aircraft.fuel), tank = aircraft.type.fuelCapacity || Infinity;
    const map = new Map();
    for (const d of dests) {
      let lbs = null;
      try { const sug = await computeFuelSuggestion(aircraft, from, d); if (sug && sug.lbs != null) lbs = Math.max(min, sug.lbs); } catch (e) { /* no estimate */ }
      map.set(d, lbs != null && lbs > tank ? 'FAR' : lbs);
    }
    return map;
  }
  // Puts a fuel level on the slider (within the plane's limits) and stores it as the planned fuel.
  function setAutoFuelLevel(aircraft, lbs, dest, why) {
    const lim = fuelLimits(aircraft);
    const v = Math.min(Math.max(Math.round(lbs), lim.min), Math.max(lim.max, lim.min));
    setFuelUiValue(v); storePlannedFuel(true);
    renderFuelSuggestion('plo-fuel-suggest', v, [`Set automatically for ${dest}, ${why}. `]);
    return v;
  }

  async function runOptimizer() {
    if (!(await revalidateFlight())) return;
    const idx = document.getElementById('plo-aircraft').value;
    if (idx === '' || !state.flight) { setStatus('Pick an aircraft first.', true); return; }
    const aircraft = state.aircraftOptions[idx];
    const destination = document.getElementById('plo-destination').value;
    if (!(await betaGate('single'))) return;
    setSeg('single', 'load');
    try {
      setStatus(`Fetching jobs at ${state.flight.from}${destination !== 'ANY' ? ' \u2192 ' + destination : ' (all destinations)'}\u2026`);
      const tStart = performance.now();
      const allItems = await fetchAllGoods(state.flight.from, state.flight.id, destination);
      const tFetched = performance.now();
      // Pilops' availability listing still includes items you've already
      // staged on this flight (they don't disappear until actually flown) —
      // exclude them here so the optimizer never reconsiders an item whose
      // weight/seats are already accounted for via the capacity subtraction
      // below, which would otherwise waste budget on a "new" pick that's
      // really the same physical item you already have.
      const existingIds = new Set((state.flight.goods || []).map((g) => g.id));
      const items = allItems.filter((it) => !existingIds.has(it.id));

      const usedWeight = (state.flight.goods || []).reduce((s, g) => s + g.weight, 0);
      const usedSeats = (state.flight.goods || [])
        .filter((g) => g.type === 'PASSENGER')
        .reduce((s, g) => s + g.quantity, 0);
      const maxWeight = Math.max(0, aircraft.type.cargo - plannedFuelFor(aircraft) - usedWeight);
      const maxSeats = Math.max(0, aircraft.type.pax - usedSeats);

      const sameDestOnly = !document.getElementById('plo-multi-stop').checked && destination === 'ANY'; // default: one destination (a specific destination already is); the box allows mixing destinations
      const sortMode = document.getElementById('plo-sort-mode').value; // 'total' | 'per-distance'
      const perDistanceLabel = sortMode === 'per-distance' ? ', ranked by $/nm' : '';
      let result, itemsForResult, fuelNote = '';

      if (sameDestOnly) {
        const destCount = new Set(items.map((it) => it.destination)).size;
        setStatus(`Comparing ${destCount} destination(s) for the single best one${perDistanceLabel}\u2026`);
        renderLoadingStrip('plo-summary', 'Comparing destinations\u2026');
        // 2.16.0: fuel is estimated per destination (a far airport needs more fuel, so less cargo fits), unless the pilot set the slider.
        const fuelMap = state.fuelTouched ? null : await fuelByDestination(aircraft, state.flight.from, Array.from(new Set(items.map((it) => it.destination))));
        const roomFor = (dest) => {
          let f = plannedFuelFor(aircraft);
          if (fuelMap) { const v = fuelMap.get(dest); if (v === 'FAR') return null; if (v != null) f = v; }
          return Math.max(0, aircraft.type.cargo - f - usedWeight);
        };
        const best = await findBestSingleDestinationLoad(items, maxWeight, maxSeats,
          (i, total) => updateLoadingProgress('plo-summary', 'Comparing destinations\u2026', i, total), sortMode, roomFor);
        if (!best) {
          clearLoadingStrip('plo-summary');
          setStatus('No destination had any jobs that fit the remaining capacity.', true);
          return;
        }
        if (destination === 'ANY' && !(await betaGateWinner(best.dest))) { // airline rules: the winner is off-route or the wrong class
          clearLoadingStrip('plo-summary'); setStatus('Cancelled. Pick a destination from the list or change the plane.'); return;
        }
        result = best.result; // real dollars — findBestSingleDestinationLoad only uses $/nm to RANK destinations, not to value items
        itemsForResult = best.items;
        fuelNote = state.fuelTouched ? ` Used your fuel level (${fmtNum(Math.round(plannedFuelFor(aircraft)))} lbs) for every destination.` : '';
        if (fuelMap && typeof fuelMap.get(best.dest) === 'number') {
          const v = setAutoFuelLevel(aircraft, fuelMap.get(best.dest), best.dest, 'the best destination (estimate plus 20% margin)');
          fuelNote = ` Fuel slider set to ${fmtNum(v)} lbs for ${best.dest}.`;
        }
        updateTimeBox(aircraft, state.flight.from, best.dest, state.fuelBoxToken, 'This is the best destination found.'); // flight time for the winner
        setStatus(`Done. Best single destination: ${best.dest} \u2014 ${result.ids.length} job(s) worth ${fmtMoney(result.value)}.${fuelNote}`);
      } else {
        setStatus(`Optimizing ${items.length} available jobs against ${fmtNum(maxWeight)} lbs / ${maxSeats} seats${perDistanceLabel}\u2026 ${estimateRuntimeLabel(maxSeats)}`);
        renderLoadingStrip('plo-summary', 'Optimizing load\u2026');

        // For 'per-distance', the knapsack is run against each item's
        // $/nm instead of its raw price, so it favors jobs that pay well
        // for their OWN distance rather than highest raw payout overall.
        // (There's no single "trip distance" to divide by in mixed-
        // destination mode, so this treats each job's efficiency
        // individually — a deliberate reading of an inherently ambiguous
        // request when destinations differ; see the default (one destination)
        // above for the unambiguous per-destination version.) The knapsack
        // itself never sees real dollars in this mode, so the result is
        // corrected back to real dollars below before display.
        const runMixed = async (maxW) => {
          const optimizeItems = sortMode === 'per-distance'
            ? items.map((it) => (isFinite(it.distance) && it.distance > 0) ? { ...it, price: it.price / it.distance } : it)
            : items;
          let r = await optimizeLoad(optimizeItems, maxW, maxSeats,
            (processed, total) => updateLoadingProgress('plo-summary', 'Optimizing load\u2026', processed, total));
          if (sortMode === 'per-distance') {
            const byId = new Map(items.map((it) => [it.id, it]));
            const realValue = r.ids.reduce((s, id) => s + (byId.get(id)?.price || 0), 0);
            r = { ...r, value: realValue }; // ids/weight are unaffected by the value substitution; only value needs correcting
          }
          return r;
        };
        result = await runMixed(maxWeight);

        // 2.16.0: with "Allow Multi-Stop Search" the fuel slider is set for the CLOSEST destination in the load (the first leg), unless the
        // pilot set the slider. The room is re-checked with that fuel, so the cargo always fits with the fuel on board.
        if (!state.fuelTouched && destination === 'ANY') {
          const fuelMap = await fuelByDestination(aircraft, state.flight.from, Array.from(new Set(items.map((it) => it.destination))));
          const byId = new Map(items.map((it) => [it.id, it]));
          let F = plannedFuelFor(aircraft), settled = false, closestDest = null;
          for (let pass = 0; pass < 4; pass++) {
            const picks = result.ids.map((id) => byId.get(id)).filter(Boolean);
            if (!picks.length) break;
            const nearest = new Map();
            picks.forEach((pk) => { const d = isFinite(pk.distance) && pk.distance > 0 ? pk.distance : Infinity; if (!nearest.has(pk.destination) || d < nearest.get(pk.destination)) nearest.set(pk.destination, d); });
            closestDest = Array.from(nearest.entries()).sort((a, b) => a[1] - b[1])[0][0];
            const need = fuelMap.get(closestDest);
            if (typeof need !== 'number') break;
            if (need <= F + 1) { F = need; settled = true; break; }
            F = need; // not enough fuel assumed: search again with the room this fuel leaves
            result = await runMixed(Math.max(0, aircraft.type.cargo - F - usedWeight));
          }
          if (closestDest && typeof fuelMap.get(closestDest) === 'number') {
            const v = setAutoFuelLevel(aircraft, F, closestDest, 'the closest stop in this load (estimate plus 20% margin)');
            updateTimeBox(aircraft, state.flight.from, closestDest, state.fuelBoxToken, 'This is the closest stop in the load (the first leg).');
            fuelNote = ` Fuel slider set to ${fmtNum(v)} lbs for the closest stop, ${closestDest}.` + (settled ? '' : ' The cargo may not fit exactly with this fuel; check the weight.');
          }
        } else if (state.fuelTouched) {
          fuelNote = ` Used your fuel level (${fmtNum(Math.round(plannedFuelFor(aircraft)))} lbs).`;
        }

        itemsForResult = items;
        setStatus(`Done. Found ${result.ids.length} job(s) worth ${fmtMoney(result.value)}.${fuelNote}`);
      }

      console.info(`[PRO Flight Planner] Find Best Load: download ${Math.round(tFetched - tStart)} ms (${allItems.length} jobs), solve ${Math.round(performance.now() - tFetched)} ms`);
      logEvent('search', Object.assign(logCtx(), { dest: (document.getElementById('plo-destination') || {}).value, jobsDownloaded: allItems.length, picked: result.ids.length, value: Math.round(result.value), weight: Math.round(result.weight), downloadMs: Math.round(tFetched - tStart), solveMs: Math.round(performance.now() - tFetched) }));
      state.lastResult = result;
      state.lastItemsById = new Map(itemsForResult.map((it) => [it.id, it]));
      renderSummary(result, itemsForResult);
    } catch (e) {
      clearLoadingStrip('plo-summary');
      setStatus(e.message === '__CANCELLED__' ? 'Cancelled.' : e.message, true);
    }
  }

  function renderSummary(result, items) {
    const byId = new Map(items.map((it) => [it.id, it]));
    const picked = result.ids.map((id) => byId.get(id)).filter(Boolean);
    const chosen = toastyOn() ? toastySort(picked) : picked;
    const rows = chosen.map((g) => `
      <tr>
        <td class="plo-job-check-col"><input type="checkbox" class="plo-job-check" data-id="${escHtml(g.id)}" checked /></td>
        <td>${g.type === 'PASSENGER' ? g.quantity + ' pax' : 'Cargo'}</td>
        <td>${escHtml(g.destination)}</td>
        <td>${fmtNum(g.weight)} lbs</td>
        <td>${fmtMoney(g.price)}</td>
        ${expiryCell(g)}
      </tr>
    `).join('');
    const container = document.getElementById('plo-summary');
    container.innerHTML = `
      <table>
        <thead><tr><th></th><th>Load</th><th>To</th><th>Weight</th><th>Payout</th><th>Expires</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="6">No jobs fit the remaining capacity.</td></tr>'}</tbody>
      </table>
      <div class="plo-total" id="plo-summary-total">Total: ${fmtMoney(result.value)} \u2014 ${fmtNum(result.weight)} lbs</div>
      <div class="plo-again"><a href="#" data-plan-again="single">Plan again</a></div>
      <div id="plo-single-map">Loading map\u2026</div>
    `;
    { const ab = document.getElementById('plo-apply'); if (ab) { ab.disabled = !chosen.length; ab.textContent = applyLabel(); } }
    state.reopen.single = false; syncBar();

    // Unchecking a row live-updates the total and the map, so what's shown
    // always matches what Apply This Load would actually send — not just
    // the original full result.
    const checkboxes = Array.from(container.querySelectorAll('.plo-job-check'));
    function checkedJobs() {
      const checkedIds = new Set(checkboxes.filter((cb) => cb.checked).map((cb) => cb.dataset.id));
      return chosen.filter((g) => checkedIds.has(g.id));
    }
    function refreshFromCheckboxes() {
      const included = checkedJobs();
      const totalWeight = included.reduce((s, g) => s + g.weight, 0);
      const totalValue = included.reduce((s, g) => s + g.price, 0);
      const totalEl = document.getElementById('plo-summary-total');
      if (totalEl) {
        totalEl.textContent = included.length === chosen.length
          ? `Total: ${fmtMoney(totalValue)} \u2014 ${fmtNum(totalWeight)} lbs`
          : `Total: ${fmtMoney(totalValue)} \u2014 ${fmtNum(totalWeight)} lbs (${included.length} of ${chosen.length} job(s) selected)`;
      }
      const applyBtn = document.getElementById('plo-apply');
      if (applyBtn) applyBtn.disabled = included.length === 0;
      if (state.flight) {
        const mapEl = document.getElementById('plo-single-map');
        if (included.length) renderSingleLoadMap(state.flight.from, included);
        else if (mapEl) mapEl.innerHTML = '';
      }
    }
    checkboxes.forEach((cb) => cb.addEventListener('change', refreshFromCheckboxes));

    if (state.flight && chosen.length) renderSingleLoadMap(state.flight.from, chosen);
    else document.getElementById('plo-single-map').innerHTML = '';
  }

  /** Star-pattern map: departure airport in the middle, lines out to each distinct destination among the picked jobs. */
  async function renderSingleLoadMap(originIcao, chosenJobs) {
    if (!document.getElementById('plo-single-map')) return;
    const db = await loadAirportDb();

    // The user may have re-run the optimizer (or switched aircraft) while
    // we were waiting on the airport DB — don't paint a stale load over a newer one.
    if (!state.flight || state.flight.from !== originIcao) return;
    const mapEl = document.getElementById('plo-single-map');
    if (!mapEl) return;

    if (!db) {
      mapEl.innerHTML = '<div class="plo-map-note">Map unavailable \u2014 airport database failed to load.</div>';
      return;
    }

    const originAp = getAirport(db, originIcao);
    if (!originAp || !isFinite(originAp.lat)) {
      mapEl.innerHTML = '<div class="plo-map-note">Departure airport not found in the airport database.</div>';
      return;
    }

    const destIcaos = Array.from(new Set(chosenJobs.map((g) => g.destination)));
    const destPoints = destIcaos
      .map((icao) => ({ icao, ap: getAirport(db, icao) }))
      .filter((p) => p.ap && isFinite(p.ap.lat));

    if (destPoints.length === 0) {
      mapEl.innerHTML = '<div class="plo-map-note">No known coordinates for this load\u2019s destination(s).</div>';
      return;
    }

    const points = [{ icao: originIcao, ap: originAp }, ...destPoints];
    const edges = destPoints.map((_, i) => [0, i + 1]);

    renderInteractiveMap(mapEl, points, {
      edges,
      colorFor: (i) => (i === 0 ? '#2ecc71' : '#ff6b6b'),
      legend: `
        <div class="plo-map-legend">
          <span style="color:#2ecc71">\u25CF</span> Start (${escHtml(originIcao)})
          &nbsp;&nbsp;<span style="color:#ff6b6b">\u25CF</span> End
        </div>
      `,
    });
  }

  /* ======================================================================
   * 100% LOAD GUARD — applied right before jobs are synced to the flight.
   * Fuel and cargo share the same capacity (aircraft.type.cargo), so
   * fuel + already-staged cargo + new jobs must come to <= 100%. The
   * planners already budget for this, but their numbers can be stale by
   * the time Apply is clicked (refueled in the Pilops app, a different
   * flight burned fuel, etc.), so this re-checks against the aircraft's
   * real current fuel and trims if needed rather than trusting the plan.
   * ==================================================================== */

  // Current onboard fuel straight from Pilops. state.aircraftOptions is a
  // snapshot from when the panel opened; falls back to it if the lookup fails.
  async function getFreshFuel(aircraft) {
    try {
      const data = await Api.listAircraft();
      const all = (data.private || []).concat((data.company || []).flatMap((co) => co.aircrafts || []));
      const match = all.find((a) => a.id === aircraft.id);
      if (match && isFinite(match.fuel)) aircraft.fuel = match.fuel; // keep the cached copy current too
    } catch (e) { /* use the cached value */ }
    return aircraft.fuel;
  }

  // R3: re-read what is staged on the flight right now (jobs added or removed in Pilops since the plane was picked),
  // so the sync below never drops jobs it did not know about.
  // A flight can be cancelled or replaced in the Pilops web app while this panel stays open. Before a search, check that the
  // flight the tool holds is still the active one; if not, set the aircraft up again (a new empty flight), so old staged jobs do not
  // keep blocking the weight room.
  async function revalidateFlight() {
    const idx = document.getElementById('plo-aircraft').value;
    if (idx === '' || !state.flight) { setStatus('Pick an aircraft first.', true); return false; }
    try {
      const cf = await Api.currentFlight();
      if (cf && cf.id && cf.id === state.flight.id) {
        state.flight.goods = cf.goods || [];
        state.existingGoodIds = state.flight.goods.map((g) => g.id);
        return true;
      }
    } catch (e) { return true; /* cannot check right now: carry on with what we have */ }
    const dest = document.getElementById('plo-destination').value;
    setStatus('The flight was changed or cancelled in Pilops. Setting it up again\u2026');
    await onAircraftChange();
    if (!state.flight) return false;
    const d = document.getElementById('plo-destination');
    if (dest && [...d.options].some((o) => o.value === dest)) { d.value = dest; d.dispatchEvent(new Event('change')); refreshDestCombo(); }
    return true;
  }

  async function refreshFlightGoods() {
    const cf = await Api.currentFlight();
    if (cf && cf.id && state.flight && cf.id === state.flight.id) {
      state.flight.goods = cf.goods || [];
      state.existingGoodIds = state.flight.goods.map((g) => g.id);
      return true;
    }
    return false;
  }

  // After a sync, ask Pilops what the flight really holds. Returns the picked jobs Pilops kept and the ones it did not.
  async function verifySynced(picked) {
    let fresh = false; try { fresh = await refreshFlightGoods(); } catch (e) { fresh = false; }
    if (!fresh) return { kept: picked, rejected: [], note: '' };
    const have = new Set((state.flight.goods || []).map((g) => g.id));
    const kept = picked.filter((g) => have.has(g.id)), rejected = picked.filter((g) => !have.has(g.id));
    const jobText = (g) => (g.type === 'PASSENGER' ? g.quantity + ' passenger(s)' : 'cargo') + ' ' + fmtNum(Math.round(g.weight)) + ' lbs';
    const note = rejected.length ? `Pilops did not keep ${rejected.length} job(s): ${rejected.map(jobText).join(', ')}. They are not on your flight. Search again to fill the room.` : '';
    return { kept, rejected, note };
  }

  // Planned fuel (temporary, nothing bought yet): set by the fuel slider (live fuel + the lbs to add).
  // Used instead of the live fuel for every Single Load fuel consideration; bought at "Fuel Plane and Load Cargo".
  function plannedFuelFor(aircraft) {
    const p = state.plannedFuel;
    return p && p.id === aircraft.id && p.lbs > aircraft.fuel ? p.lbs : aircraft.fuel;
  }

  // Drops the lowest value-per-lb jobs until fuel + staged + kept <= capacity.
  function trimToCapacity(jobs, stagedWeight, fuelLbs, capacity) {
    const room = capacity - fuelLbs - stagedWeight;
    let total = jobs.reduce((s, j) => s + j.weight, 0);
    if (total <= room) return { kept: jobs, dropped: [] };
    const worstFirst = jobs.slice().sort((a, b) => (a.price / Math.max(1, a.weight)) - (b.price / Math.max(1, b.weight)));
    const droppedIds = new Set();
    for (const j of worstFirst) {
      if (total <= room) break;
      droppedIds.add(j.id);
      total -= j.weight;
    }
    return { kept: jobs.filter((j) => !droppedIds.has(j.id)), dropped: jobs.filter((j) => droppedIds.has(j.id)) };
  }

  const loadPct = (fuelLbs, cargoLbs, capacity) => (capacity > 0 ? Math.round(((fuelLbs + cargoLbs) / capacity) * 100) : 0);

  async function applyLoad() {
    if (!state.lastResult || !state.flight) return;
    try {
      // Only the currently-CHECKED rows in the result table — a box
      // unchecked before clicking Apply is excluded from what gets synced,
      // even though optimizeLoad originally picked it.
      const checkedIds = Array.from(document.querySelectorAll('#plo-summary .plo-job-check:checked')).map((cb) => cb.dataset.id);
      if (checkedIds.length === 0) {
        setStatus('No jobs are checked \u2014 nothing to apply.', true);
        return;
      }
      const aircraft = state.aircraftOptions[document.getElementById('plo-aircraft').value];
      if (!aircraft) { setStatus('Pick an aircraft first.', true); return; }

      setStatus('Checking aircraft load\u2026');
      const liveFuel = await getFreshFuel(aircraft);
      await refreshFlightGoods();
      const fuel = Math.max(liveFuel, plannedFuelFor(aircraft)); // planned fuel total (>= what is onboard now); counts in the weight check
      // Auto: the planned fuel is bought. Own: only when "Add this fuel automatically" is ticked.
      const wantBuy = autoLoadOn();
      const addLbs = wantBuy ? Math.max(0, Math.round(fuel - liveFuel)) : 0;
      const capacity = aircraft.type.cargo;
      const stagedWeight = (state.flight.goods || []).reduce((s, g) => s + g.weight, 0);
      const candidates = checkedIds.map((id) => state.lastItemsById.get(id)).filter(Boolean);
      const { kept: newlyChosen, dropped } = trimToCapacity(candidates, stagedWeight, fuel, capacity);
      if (newlyChosen.length === 0) {
        setStatus(`Nothing can be added \u2014 fuel (${fmtNum(Math.round(fuel))} lbs) plus what's already staged (${fmtNum(Math.round(stagedWeight))} lbs) already uses ${loadPct(fuel, stagedWeight, capacity)}% of the aircraft's ${fmtNum(capacity)} lbs.`, true);
        return;
      }

      // Weight check passed (nothing bought yet). Fuel is bought without a confirm box (the button label says so); the cost is shown afterwards.
      if (addLbs > 0) {
        setStatus(`Adding ${fmtNum(addLbs)} lbs of fuel\u2026`);
        try { await Api.refuel(aircraft.id, addLbs, aircraft.companyId); }
        catch (e) { setStatus(`Refuel failed, so no cargo was loaded: ${e.message}`, true); return; }
        await getFreshFuel(aircraft);
        state.plannedFuel = null; // the plan is now real fuel
      }

      setStatus('Committing selection to your flight\u2026');
      const keptIds = newlyChosen.map((g) => g.id);
      const allIds = Array.from(new Set(state.existingGoodIds.concat(keptIds)));
      await Api.syncGoods(state.flight.id, allIds);
      state.createdFlightId = null; // cargo committed — this is now a real flight, keep it
      betaRecord();
      const ver = await verifySynced(newlyChosen);
      const done = ver.kept;
      state.existingGoodIds = (state.flight.goods || []).map((g) => g.id);
      state.lastResult = null;
      const finalPct = loadPct(fuel, stagedWeight + done.reduce((s, g) => s + g.weight, 0), capacity);
      logEvent('apply', Object.assign(logCtx(), { kind: 'single', sent: newlyChosen.length, kept: done.length, weight: Math.round(done.reduce((t, g) => t + g.weight, 0)), fuelAdded: addLbs, loadPct: finalPct, rejected: ver.rejected.map(logJob) }));
      setAppliedStatus({
        fuelLbs: addLbs, companyName: aircraft.companyId ? aircraft.companyName : '', jobs: done.length,
        weight: done.reduce((t, g) => t + g.weight, 0), pct: finalPct, icao: state.flight.from,
        notes: [
          ver.note,
          dropped.length ? `${dropped.length} lowest-value-per-lb job(s) left off to stay within 100% of current fuel.` : '',
          !wantBuy && fuel > liveFuel + 1 ? `No fuel was added (the "Add this fuel automatically" box is not ticked); ${fmtNum(Math.round(fuel))} lbs of fuel counted in the weight check.` : '',
        ].filter(Boolean),
      });
      document.getElementById('plo-summary').innerHTML = '';
      state.simbriefDest = null;
      showSimbriefButton();
    } catch (e) {
      setStatus(e.message, true);
    }
  }


  /* ======================================================================
   * SIMBRIEF — shown after a load is applied. Builds SimBrief's "dispatch
   * redirect" URL (https://dispatch.simbrief.com/options/custom?...), which
   * prefills the planner; the pilot still presses Generate on SimBrief and
   * must be logged in there. Block fuel has no URL parameter, so fuel is
   * deliberately left to SimBrief.
   *   orig/dest   flight's departure; the HIGHEST-PAYING destination among the loaded jobs
   *   type        the aircraft type's simbriefAirframe from Pilops (e.g. E190)
   *   airline     ICAO of the company that owns the plane (blank for personal planes)
   *   fltnum /    from the route number of the jobs going to that destination
   *   callsign    (route.icao, e.g. ABC1234 -> fltnum 1234, callsign ABC1234); blank if no route
   *   pax/cargo   totals of everything loaded; cargo is in thousands of lbs (units=LBS)
   * ==================================================================== */
  function buildSimbriefUrl(f) {
    const q = new URLSearchParams();
    const put = (k, v) => { if (v !== '' && v != null) q.set(k, String(v)); };
    put('orig', f.orig); put('dest', f.dest); put('type', f.type);
    put('airline', f.airline); put('fltnum', f.fltnum); put('callsign', f.callsign);
    put('pax', f.pax); put('cargo', f.cargoK);
    q.set('units', 'LBS');
    return 'https://dispatch.simbrief.com/options/custom?' + q.toString();
  }

  // Pure: derives everything except the route code from the flight + aircraft.
  function simbriefFields(flight, aircraft) {
    let goods = flight.goods || [];
    // Route Planner: SimBrief gets the FIRST leg only (jobs bound for later stops stay out of the plan)
    if (state.simbriefDest && goods.some((g) => g.destination === state.simbriefDest)) goods = goods.filter((g) => g.destination === state.simbriefDest);
    const payByDest = new Map();
    for (const g of goods) payByDest.set(g.destination, (payByDest.get(g.destination) || 0) + (g.price || 0));
    let dest = '', best = -1;
    for (const [d, pay] of payByDest) if (pay > best) { best = pay; dest = d; }
    const pax = goods.filter((g) => g.type === 'PASSENGER').reduce((sum, g) => sum + (g.quantity || 0), 0);
    const cargoLbs = goods.filter((g) => g.type !== 'PASSENGER').reduce((sum, g) => sum + (g.weight || 0), 0);
    return {
      orig: flight.from, dest,
      type: (aircraft.type && aircraft.type.simbriefAirframe) || '',
      airline: aircraft.companyIcao || '',
      pax: pax || '', cargoK: cargoLbs ? (cargoLbs / 1000).toFixed(1) : '',
      destGoods: goods.filter((g) => g.destination === dest),
    };
  }

  // Splits a Pilops route code. Prefix letters (usually the airline ICAO) are dropped from the flight number.
  function routeCodeParts(code) {
    code = String(code || '').trim();
    if (!code) return { fltnum: '', callsign: '' };
    return { fltnum: code.replace(/^[A-Za-z]+/, ''), callsign: code };
  }

  // After a load is applied the bottom bar shows "Go Back" (red) and "Generate SimBrief Flightplan" instead of the search button.
  function showSimbriefButton() { state.applied = true; syncBar(); }
  function goBackToSearch() { state.applied = false; state.reopen.single = true; state.reopen.route = true; setStatus(''); syncBar(); }
  // The "Applied" message: big, plain lines. fuelLbs 0 = no fuel bought.
  function setAppliedStatus(o) {
    const s = document.getElementById('plo-status'); if (!s) return;
    const jobs = o.jobs, n = (x) => fmtNum(Math.round(x));
    const acct = o.companyName ? 'company account' : 'your account';
    const rows = [];
    if (o.fuelLbs > 0) rows.push(`<div>${n(o.fuelLbs)} lbs of fuel added, billed to ${acct}</div>`);
    rows.push('<div class="ok">Cargo Loaded Successfully!</div>');
    rows.push(`<div>${jobs} ${jobs === 1 ? 'job was' : 'jobs were'} added totaling ${n(o.weight)} lbs, the plane is ${o.pct}% loaded and waiting at ${escHtml(o.icao)} for your departure</div>`);
    rows.push('<div>You can now start your flight in MSFS, fly safe!</div>');
    (o.notes || []).forEach((t) => rows.push(`<div class="note">${escHtml(t)}</div>`));
    s.innerHTML = rows.join(''); s.className = 'plo-applied'; s.style.color = '';
  }
  function simNote(msg, isErr) { // SimBrief messages must not wipe the Applied message
    const s = document.getElementById('plo-status');
    if (state.applied && s && s.classList.contains('plo-applied')) { const old = s.querySelector('.sbnote'); if (old) old.remove(); const d = document.createElement('div'); d.className = 'note sbnote'; d.textContent = msg; s.appendChild(d); }
    else setStatus(msg, isErr);
  }

  async function openSimbrief() {
    try {
      const aircraft = state.aircraftOptions[document.getElementById('plo-aircraft').value];
      if (!aircraft || !state.flight) { simNote('Pick an aircraft and apply a load first.', true); return; }
      const f = simbriefFields(state.flight, aircraft);
      if (!f.dest) { simNote('No loaded jobs to take a destination from.', true); return; }
      if (!f.type) simNote(`Pilops has no SimBrief airframe for ${aircraft.type.name}; pick the aircraft type on SimBrief.`);

      // Route number: only when the jobs going to the chosen destination belong to a company route.
      let code = '';
      const routeIds = f.destGoods.map((g) => g.routeId).filter(Boolean);
      if (routeIds.length && aircraft.companyId) {
        try {
          const routes = await Api.listRoutes(aircraft.companyId);
          const hit = routes.find((r) => routeIds.includes(r.id));
          if (hit) code = hit.icao || '';
        } catch (e) { /* no route info available — leave flight number/callsign blank */ }
      }
      const { fltnum, callsign } = routeCodeParts(code);
      const url = buildSimbriefUrl({ ...f, fltnum, callsign });
      window.open(url, '_blank', 'noopener');
      simNote(`Opened SimBrief: ${f.orig} → ${f.dest}${callsign ? ' as ' + callsign : ''}. Check the details and press Generate there (you need to be logged in to SimBrief).`);
    } catch (e) {
      simNote(e.message, true);
    }
  }


  /* ======================================================================
   * FUEL SLIDER — set the fuel onboard BEFORE finding/applying a load.
   * Suggestion (needs a specific destination): the HIGHEST fuel burned on past flights of this same
   * route in this aircraft type; with no history on the route, the fitted burn for the type over the
   * route's distance plus a 20% margin. The slider only ADDS fuel (removing is deliberately left to
   * the Start a Flight tab in Pilops). Nothing is bought until the cargo is loaded.
   * ==================================================================== */
  // The fuel margin is a pilot setting (Settings page, default 20%).
  const FUEL_SLIDER_STEP = 50;

  // Pure: picks the suggestion from history rows (flightHistoryInfo), or null if the route has none.
  function suggestFromRouteHistory(rows, from, to, typeName) {
    const F = String(from).trim().toUpperCase(), T = String(to).trim().toUpperCase();
    const hits = (rows || []).filter((r) =>
      String(r.from || '').trim().toUpperCase() === F && String(r.to || '').trim().toUpperCase() === T &&
      r.aircraft && r.aircraft.type && r.aircraft.type.name === typeName && r.usedFuel > 0);
    if (!hits.length) return null;
    return { lbs: Math.ceil(Math.max(...hits.map((r) => r.usedFuel))), flights: hits.length };
  }

  async function getFuelHistory() {
    const now = Date.now();
    if (!state.fuelHistory || now - state.fuelHistory.at > 10 * 60 * 1000) {
      const h = await Api.flightHistory(1, 100);
      state.fuelHistory = { at: now, rows: h.flightHistoryInfo || [] };
    }
    return state.fuelHistory.rows;
  }

  // Real-world fallback (2.14.0): typical cruise speed (kt) and fuel burn (lb/hr) per aircraft type, used when the pilot has no
  // flights with that type. Approximate values from public sources. Types not listed get a rough guess from the tank size.
  const REAL_WORLD_PERF = {
    'Cessna 152': [95, 35], 'Cessna 172 Skyhawk': [110, 55], 'Cessna 182': [140, 85], 'Beechcraft Bonanza G36': [165, 90], 'Beechcraft Bonanza A36 (Black Square)': [165, 90],
    'Beechcraft Bonanza F33A': [160, 85], 'Beechcraft Bonanza V35': [150, 85], 'Cirrus SR22T G6': [170, 105], 'Diamond DA40NG': [125, 55], 'Diamond DA42': [150, 75],
    'Diamond DA62': [175, 110], 'Beechcraft B58 Baron': [190, 170], 'Beechcraft Baron B55': [175, 150], 'Cessna 310R': [180, 170], 'PA-34 Seneca': [165, 110],
    'Piper PA-44 Seminole': [145, 85], 'Mooney M20R': [165, 80], 'Beechcraft B60 Duke': [215, 200], 'Cessna 414A': [195, 190], 'Cessna 404 Titan': [185, 250],
    'De Havilland DHC-2 Beaver': [105, 95],
    'Pilatus PC-12': [270, 470], 'Socata TBM 850': [290, 350], 'Daher TBM 930': [300, 380], 'King Air C90GTX': [225, 500], 'Beechcraft King Air B200': [280, 600],
    'Beechcraft King Air 350i': [300, 700], 'Cessna 208 B Grand Caravan EX': [165, 420], 'Piper M600': [260, 330], 'Piaggio P180 Avanti': [330, 560],
    'DHC-6 Twin Otter': [150, 640], 'Dornier 228-212': [200, 600], 'ATR 42-600': [270, 1000], 'Saab 340B': [270, 1000], 'Cessna 408 Skycourier': [190, 520],
    'Sws Kodiak 100': [170, 330], 'Fokker F50': [250, 1300], 'ATR 72-600': [275, 1100],
    'Cessna 750 Citation X': [450, 1850], 'Cessna Citation Sovereign': [430, 1300], 'Embraer Phenom 300E': [440, 1050], 'Embraer Phenom 100': [370, 600],
    'Cessna Citation Mustang': [340, 500], 'Cessna Citation CJ4': [400, 1000], 'Pilatus PC-24': [400, 1000], 'Bombardier 35A Learjet': [400, 1200],
    'Hawker 800XP': [420, 1500], 'Dassault Falcon 50': [430, 1500], 'Cessna Citation Longitude': [440, 1700], 'HondaJet HA-420': [400, 650],
    'Embraer E170': [430, 3200], 'Embraer E175': [430, 3200], 'Embraer E190': [430, 3500], 'Embraer E195': [430, 3600],
    'Bombardier CRJ 550': [430, 2900], 'Bombardier CRJ 700': [430, 2900], 'Bombardier CRJ 900': [430, 3100], 'Bombardier CRJ 1000': [430, 3300],
    'Airbus A319': [450, 5200], 'Airbus A320 Fenix (ceo)': [450, 5500], 'Airbus A320neo': [450, 4800], 'Airbus A321': [450, 5800],
    'Boeing 737-600': [450, 5000], 'Boeing 737-700': [450, 5100], 'Boeing 737-800': [450, 5400], 'Boeing 737-900ER': [450, 5600], 'Boeing 737 MAX': [450, 5000],
    'Airbus A220-100': [450, 4200], 'Airbus A220-300': [450, 4500], 'Boeing 757-200': [450, 6500], 'Boeing 717': [430, 3800], 'Douglas MD-82': [440, 6300],
    'Fokker 100': [430, 4200], 'Airbus A330': [470, 12000], 'Boeing 777': [490, 15000], 'Boeing 787-10 Dreamliner': [490, 10000], 'Airbus A350-900': [490, 10500],
    'Airbus A350-1000': [490, 11500], 'Boeing 747-8': [490, 15500], 'Airbus A380': [490, 24000],
  };
  const ROUGH_SPEED_KT = { PROPELLERS: 130, TURBOPROPS: 230, JETS: 420, AIRLINERS: 440 };
  const ROUGH_ENDURANCE_H = 6.8; // tank size / hourly burn was 5.3-7.6 h for the nine aircraft types tested
  function realWorldEstimate(type, nm) {
    const cat = String((type && type.category) || '').toUpperCase();
    const slow = cat === 'PROPELLERS' || cat === 'TURBOPROPS';
    const overhead = slow ? 0.15 : 0.3; // climb, descent and taxi, in hours
    const hit = REAL_WORLD_PERF[type && type.name];
    let kt, lbPerHr, rough = false;
    if (hit) { kt = hit[0]; lbPerHr = hit[1]; }
    else if (type && type.fuelCapacity && ROUGH_SPEED_KT[cat]) { kt = ROUGH_SPEED_KT[cat]; lbPerHr = type.fuelCapacity / ROUGH_ENDURANCE_H; rough = true; }
    else return null;
    const hours = nm / kt + overhead;
    return { hours, lbs: hours * lbPerHr, rough, kt, lbPerHr };
  }
  function fmtDuration(hours) {
    const m = Math.max(1, Math.round(hours * 60 / 5) * 5); // rounded to 5 minutes
    return `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`;
  }

  async function computeFuelSuggestion(aircraft, from, to) {
    const rows = await getFuelHistory();
    const hit = suggestFromRouteHistory(rows, from, to, aircraft.type.name);
    if (hit) {
      const withMargin = Math.ceil(hit.lbs * fuelMarginX());
      return { lbs: withMargin, text: `Suggested: ${fmtNum(withMargin)} lbs — the most fuel burned on ${hit.flights} past ${from}\u2192${to} flight(s) in this aircraft type (${fmtNum(hit.lbs)} lbs) plus ${marginPct()}%.` };
    }
    const db = await loadAirportDb();
    const a = getAirport(db, from), b = getAirport(db, to);
    if (!a || !b) return { lbs: null, text: 'No past flights on this route and the airport distance is unavailable, so there is no suggestion.' };
    if (!state.burnModels) state.burnModels = await fitBurnModels();
    const bm = getBurnModel(state.burnModels, aircraft.type);
    const nm = haversineNm(a.lat, a.lon, b.lat, b.lon);
    if (!bm || bm.source !== aircraft.type.name) {
      const rw = realWorldEstimate(aircraft.type, nm);
      if (rw) {
        const lbs = Math.ceil(rw.lbs * fuelMarginX());
        return { lbs, text: rw.rough
          ? `No flights with the ${aircraft.type.name} yet. This is a rough guess from its tank size over ${fmtNum(Math.round(nm))} nm, plus ${marginPct()}%.`
          : `No flights with the ${aircraft.type.name} yet. This uses typical real-world burn for it over ${fmtNum(Math.round(nm))} nm, plus ${marginPct()}%.` };
      }
    }
    if (!bm) return { lbs: null, text: 'No past flights on this route or aircraft type to base a suggestion on.' };
    const lbs = Math.ceil((bm.model.fuelA + bm.model.fuelB * nm) * fuelMarginX());
    return { lbs, text: `Suggested: ${fmtNum(lbs)} lbs — no past flights on this route, so this is your average burn for ${bm.source} over ${fmtNum(Math.round(nm))} nm plus ${marginPct()}%.` };
  }

  function fuelLimits(aircraft) {
    // Fuel and cargo share the aircraft's payload capacity (type.cargo), and the tank has its own limit.
    const staged = ((state.flight && state.flight.goods) || []).reduce((sum, g) => sum + g.weight, 0);
    const max = Math.floor(Math.min(aircraft.type.fuelCapacity || Infinity, aircraft.type.cargo - staged));
    return { min: Math.ceil(aircraft.fuel), max };
  }

  // Pilops' fixed fuel prices (P$ per lb): Jet A-1 is 5.00, AvGas is 3.00.
  const FUEL_PRICE_JET = 5.00, FUEL_PRICE_AVGAS = 3.00;
  function fuelPriceFor(aircraft) {
    const jet = /JET/i.test((aircraft && aircraft.type && aircraft.type.fuelType) || '');
    const name = jet ? 'Jet A-1' : 'AvGas';
    // R11: use the price Pilops reports for this aircraft type when it looks sane, else the fixed price.
    const live = Number(aircraft && aircraft.type && aircraft.type.refuelCost);
    if (isFinite(live) && live >= 0.5 && live <= 50) return { price: live, name };
    return { price: jet ? FUEL_PRICE_JET : FUEL_PRICE_AVGAS, name };
  }

  function fuelCostText(deltaLbs, aircraft) {
    const { price, name } = fuelPriceFor(aircraft);
    return ` \u2248 ${fmtMoney(Math.round(deltaLbs * price))} at P$ ${price.toFixed(2)}/lb (${name})`;
  }

  // Fuel controls (2.8.0): a slider plus a number box, in the Single Load tab and in the Route Planner. They always show the
  // same value. The number box is the exact value (the slider snaps to 50 lbs); the planned fuel is stored when the slider
  // stops moving or a typed number is confirmed.
  const FUEL_UI = [
    { slider: 'plo-fuel-slider', input: 'plo-fuel-input', label: 'plo-fuel-value' },
    { slider: 'plo-rt-fuel-slider', input: 'plo-rt-fuel-input', label: 'plo-rt-fuel-value' },
  ];
  const fid = (id) => document.getElementById(id);
  function fuelTargetNow() {
    const i = fid('plo-fuel-input'); const v = i ? parseInt(i.value, 10) : NaN;
    return isFinite(v) ? fromDisp(v) : parseInt(fid('plo-fuel-slider').value, 10);
  }
  function setFuelUiValue(lbs, skipInputId) {
    FUEL_UI.forEach((u) => {
      const sl = fid(u.slider), inp = fid(u.input);
      if (sl) sl.value = String(lbs);
      if (inp && inp.id !== skipInputId) inp.value = String(toDisp(lbs));
    });
    onFuelSlider();
  }
  function configureFuelUi(min, max) {
    FUEL_UI.forEach((u) => {
      const sl = fid(u.slider), inp = fid(u.input);
      if (sl) { sl.min = String(min); sl.max = String(Math.max(min, max)); sl.step = String(FUEL_SLIDER_STEP); }
      if (inp) { inp.min = String(toDisp(min)); inp.max = String(toDisp(Math.max(min, max))); inp.step = '1'; }
    });
  }
  function setFuelDisabled(flag) {
    FUEL_UI.forEach((u) => { const sl = fid(u.slider), inp = fid(u.input); if (sl) sl.disabled = flag; if (inp) inp.disabled = flag; });
  }
  function wireFuelControls() {
    FUEL_UI.forEach((u) => {
      const sl = fid(u.slider), inp = fid(u.input);
      if (!sl || !inp) return;
      sl.addEventListener('input', () => setFuelUiValue(Number(sl.value)));
      sl.addEventListener('change', () => { setFuelUiValue(Number(sl.value)); storePlannedFuel(); }); // slider stopped moving
      inp.addEventListener('input', () => { // typing: mirror it while keeping the text exactly as typed
        const v = parseInt(inp.value, 10);
        if (isFinite(v)) setFuelUiValue(fromDisp(v), inp.id);
      });
      inp.addEventListener('change', () => { // confirmed (Enter or leaving the box): keep it inside the allowed range
        const lo = parseInt(inp.min, 10) || 0, hi = parseInt(inp.max, 10) || lo;
        let v = parseInt(inp.value, 10);
        if (!isFinite(v)) v = lo;
        setFuelUiValue(fromDisp(Math.min(hi, Math.max(lo, v))));
        storePlannedFuel();
      });
    });
    LOAD_BOXES.forEach((id) => fid(id).addEventListener('change', () => { state.autoLoadTouched = true; setAutoLoad(fid(id).checked); }));
  }



  /* ====================================================================
   * LOCAL LOG: the last 100 things the tool did, kept in this browser so a pilot can copy it into a bug report.
   * Safe to share: no sign-in token, no pilot name or id, no job ids. Strings are scrubbed and cut short.
   * ==================================================================== */
  const LOG_MAX = 100;
  let logPending = [], logTimer = null;
  function logClean(v, depth) {
    if (v == null) return v;
    if (typeof v === 'number') return isFinite(v) ? Math.round(v * 100) / 100 : null;
    if (typeof v === 'boolean') return v;
    if (typeof v === 'string') return v.replace(/Bearer\s+\S+/gi, 'Bearer [removed]').replace(/eyJ[\w-]{8,}\.[\w.-]+/g, '[removed]').replace(/auth0\|\w+/g, '[id]').replace(/\bc[a-z0-9]{20,}\b/g, '[id]').slice(0, 240);
    if (Array.isArray(v)) return depth > 2 ? '[list]' : v.slice(0, 12).map((x) => logClean(x, (depth || 0) + 1));
    if (typeof v === 'object') {
      if (depth > 2) return '[object]';
      const o = {};
      Object.keys(v).slice(0, 30).forEach((k) => { if (!/token|authorization|password|secret|cookie|user|pilot|email|(^|_)id$|Id$|name$/i.test(k) || k === 'planeName') o[k] = logClean(v[k], (depth || 0) + 1); });
      return o;
    }
    return String(v).slice(0, 60);
  }
  // a refused job: every plain field except ids and names (the cause of a refusal can be any field, e.g. a category)
  const logJob = (g) => { const o = {}; Object.keys(g || {}).forEach((k) => { const v = g[k]; if ((typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') && !/id$|Id$|name|user|pilot|email|token/i.test(k)) o[k] = v; }); return logClean(o, 0); };
  function logCtx() {
    try {
      const sel = document.getElementById('plo-aircraft'); const a = sel && state.aircraftOptions[sel.value];
      return a ? { plane: a.type && a.type.name, from: state.flight && state.flight.from, fuelOnBoard: Math.round(a.fuel), capacity: a.type && a.type.cargo, seats: a.type && a.type.pax } : {};
    } catch (e) { return {}; }
  }
  function logEvent(ev, data) {
    try {
      logPending.push(Object.assign({ t: new Date().toISOString(), ev, mode: PRO_MODE === 'panel' ? 'side' : 'float' }, logClean(data || {}, 0)));
      if (logPending.length > LOG_MAX) logPending.shift();
      if (!logTimer) logTimer = setTimeout(flushLog, 1500);
    } catch (e) { /* the log must never break the tool */ }
  }
  async function readLog() {
    const b = betaApi(); if (!b || !b._ext) return [];
    try { const r = await b._ext('kvGet', { key: 'proLog' }); return r && !r.error && Array.isArray(r.value) ? r.value : []; } catch (e) { return []; }
  }
  async function flushLog() {
    logTimer = null; if (!logPending.length) return;
    const b = betaApi(); if (!b || !b._ext) { logTimer = setTimeout(flushLog, 3000); return; }
    const mine = logPending; logPending = [];
    try { const all = (await readLog()).concat(mine).slice(-LOG_MAX); await b._ext('kvSet', { key: 'proLog', value: all }); } catch (e) { logPending = mine.concat(logPending).slice(-LOG_MAX); }
  }
  async function logText() {
    await flushLog();
    const tag = document.querySelector('#plo-panel-header .plo-beta-tag, #pro-title .plo-beta-tag');
    const lines = (await readLog()).map((e) => JSON.stringify(e));
    return ['PRO Flight Planner log', 'build: ' + (tag ? tag.textContent.trim() : 'unknown'), 'browser: ' + navigator.userAgent.replace(/\s+/g, ' ').slice(0, 160), 'copied: ' + new Date().toISOString(), 'No sign-in token, pilot name or job ids are in this log.', ''].concat(lines.length ? lines : ['(no entries yet)']).join('\n');
  }
  async function copyLog() {
    const text = await logText();
    try { await navigator.clipboard.writeText(text); return true; } catch (e) { /* fall back below */ }
    try { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;left:-9999px'; document.body.appendChild(t); t.select(); const ok = document.execCommand('copy'); t.remove(); return ok; } catch (e) { return false; }
  }
  async function clearLog() { logPending = []; const b = betaApi(); if (b && b._ext) await b._ext('kvSet', { key: 'proLog', value: [] }); }

  /* ======================================================================
   * SETTINGS (pilot, saved on this computer): weight units, fuel margin, Toasty View.
   * kg is display only: Pilops and every calculation stay in lbs. Text that shows "N lbs" is converted as it is drawn
   * (a text-node pass over the panel); the fuel number boxes and tiles are converted where they are set.
   * ==================================================================== */
  const SETTINGS_DEFAULT = { kg: false, margin: 20, toasty: false };
  const SET = Object.assign({}, SETTINGS_DEFAULT);
  const LB_TO_KG = 0.45359237;
  const kgOn = () => !!SET.kg;
  const toDisp = (lbs) => (kgOn() ? Math.round(lbs * LB_TO_KG) : Math.round(lbs));
  const fromDisp = (v) => (kgOn() ? Math.round(v / LB_TO_KG) : Math.round(v));
  const fuelMarginX = () => 1 + (Number(SET.margin) || 0) / 100;
  const marginPct = () => Math.round(Number(SET.margin) || 0);
  const origText = new WeakMap();
  const WT_RE = /(\d[\d,]*(?:\.\d+)?)(\s*)lbs\b/gi;
  const PRICE_RE = /(P\$\s?)(\d[\d,]*\.?\d*)\/lb\b/g;
  function toKgText(s) {
    return s.replace(WT_RE, (m, n, sp) => fmtNum(Math.round(parseFloat(n.replace(/,/g, '')) * LB_TO_KG)) + sp + 'kg')
      .replace(PRICE_RE, (m, pre, n) => pre + (parseFloat(n.replace(/,/g, '')) / LB_TO_KG).toFixed(2) + '/kg');
  }
  function convertTextNode(n) {
    if (!kgOn()) return;
    const v = n.nodeValue; if (!v || !/lbs?\b/i.test(v)) return;
    const out = toKgText(v);
    if (out !== v) { origText.set(n, v); n.nodeValue = out; }
  }
  function textNodesOf(root) {
    const out = []; const w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
    let n; while ((n = w.nextNode())) { const pn = n.parentNode && n.parentNode.nodeName; if (pn !== 'SCRIPT' && pn !== 'STYLE' && pn !== 'TEXTAREA') out.push(n); }
    return out;
  }
  let unitObserver = null, unitBusy = false;
  function applyUnits() {
    const root = document.getElementById('plo-panel'); if (!root) return;
    unitBusy = true;
    try {
      if (kgOn()) textNodesOf(root).forEach(convertTextNode);
      else textNodesOf(root).forEach((n) => { if (origText.has(n)) { n.nodeValue = origText.get(n); origText.delete(n); } });
      root.querySelectorAll('.plo-unit-w').forEach((e) => { e.textContent = kgOn() ? 'kg' : 'lbs'; });
      const fl = document.getElementById('plo-tile-fuel-label'); if (fl) fl.textContent = kgOn() ? 'Fuel kg' : 'Fuel lbs';
      const rl = document.getElementById('plo-tile-room-label'); if (rl) rl.textContent = kgOn() ? 'Cargo room kg' : 'Cargo room lbs';
      root.querySelectorAll('.plo-fuel-num').forEach((e) => e.setAttribute('aria-label', kgOn() ? 'Fuel in kg' : 'Fuel in lbs'));
      // fuel number boxes show the unit; their limits and value follow
      const sl = fid('plo-fuel-slider');
      if (sl && sl.max !== '0') { configureFuelUi(parseInt(sl.min, 10) || 0, parseInt(sl.max, 10) || 0); setFuelUiValue(fuelTargetLbs()); }
    } finally { unitBusy = false; }
    if (!unitObserver && window.MutationObserver) {
      unitObserver = new MutationObserver((muts) => {
        if (unitBusy || !kgOn()) return;
        unitBusy = true;
        try {
          muts.forEach((m) => {
            if (m.type === 'characterData') convertTextNode(m.target);
            else m.addedNodes.forEach((nd) => { if (nd.nodeType === 3) convertTextNode(nd); else if (nd.nodeType === 1) textNodesOf(nd).forEach(convertTextNode); });
          });
        } finally { unitBusy = false; }
      });
      unitObserver.observe(root, { childList: true, subtree: true, characterData: true });
    }
  }
  const fuelTargetLbs = () => { const s = fid('plo-fuel-slider'); return s ? parseInt(s.value, 10) || 0 : 0; };
  function applySettings() {
    SET.margin = Math.min(50, Math.max(0, Math.round(Number(SET.margin)) || 0));
    const cb = fid('plo-toasty'); if (cb && cb.checked !== !!SET.toasty) { cb.checked = !!SET.toasty; cb.dispatchEvent(new Event('change')); }
    applyUnits();
  }
  async function loadSettings() {
    try {
      const b = betaApi(); const r = b && b._ext ? await b._ext('kvGet', { key: 'proSettings' }) : null;
      if (r && !r.error && r.value && typeof r.value === 'object') Object.assign(SET, { kg: !!r.value.kg, margin: Number(r.value.margin), toasty: !!r.value.toasty });
      if (!isFinite(SET.margin)) SET.margin = SETTINGS_DEFAULT.margin;
    } catch (e) { /* keep defaults */ }
    applySettings();
  }
  function saveSettings() { try { const b = betaApi(); if (b && b._ext) b._ext('kvSet', { key: 'proSettings', value: { kg: !!SET.kg, margin: SET.margin, toasty: !!SET.toasty } }); } catch (e) { /* ignore */ } }
  function changeSetting(patch) {
    const marginChanged = 'margin' in patch && patch.margin !== SET.margin;
    Object.assign(SET, patch); saveSettings(); applySettings();
    if (marginChanged && !state.fuelTouched && state.flight) updateFuelBox();
  }
  function settingsHtml() {
    const row = (id, on, text) => `<label class="plo-checkbox-row"><input type="checkbox" id="${id}"${on ? ' checked' : ''}> ${text}</label>`;
    return `<div class="plo-ahead"><button type="button" data-sact="close">\u2039 Planner</button><b class="sp" style="text-align:center">Settings</b><span style="width:70px"></span></div>
      <div class="plo-abody">
        <div class="plo-acard" style="display:block;cursor:default"><b>Units</b>${row('plo-set-kg', SET.kg, 'Show weights in kilograms (kg)')}<div class="plo-hint">Pilops always uses lbs. This only changes what you see. Example: 1,076 lbs = ${fmtNum(Math.round(1076 * LB_TO_KG))} kg.</div></div>
        <div class="plo-acard" style="display:block;cursor:default"><b>Fuel margin</b>
          <div class="plo-fuel-row"><input id="plo-set-margin" type="range" min="0" max="50" step="5" value="${SET.margin}"><span id="plo-set-margin-v" class="plo-unit-box">${SET.margin}%</span></div>
          <div class="plo-hint">Extra fuel on top of the estimate. It covers taxi, route changes and weather. 0% = estimate only. Default 20%.</div></div>
        <div class="plo-acard" style="display:block;cursor:default"><b>Display</b>${row('plo-set-toasty', SET.toasty, 'Toasty View (list jobs by the Pilops display order)')}</div>
        <div class="plo-acard" style="display:block;cursor:default"><b>Problem log</b>
          <div class="plo-hint">The tool keeps its last 100 actions in this browser. It has no sign-in token, no names and no job ids, so you can share it. Press Copy and paste it into your bug report.</div>
          <div class="plo-arow" style="margin-top:8px;display:flex;gap:8px"><button type="button" data-sact="copylog" id="plo-log-copy">Copy log</button><button type="button" data-sact="clearlog">Clear log</button></div>
          <div class="plo-hint" id="plo-log-msg" aria-live="polite"></div></div>
        <div class="plo-hint" style="margin-top:6px">Settings are saved on this computer, in this browser. Nothing in this page is sent to the airline server. <a href="#" data-sact="privacy">Privacy notice</a></div>
      </div>
      <div class="plo-pubbar"><button type="button" data-sact="reset">Reset to defaults</button></div>`;
  }
  function openSettings() {
    const root = fid('plo-settings'); if (!root) return;
    loadSettings().then(() => { root.innerHTML = settingsHtml(); root.style.display = 'flex'; });
  }
  function closeSettings() { const root = fid('plo-settings'); if (root) root.style.display = 'none'; }
  function wireSettings() {
    const btn = fid('plo-settings-btn'); if (btn) btn.addEventListener('click', openSettings);
    const root = fid('plo-settings'); if (!root) return;
    root.addEventListener('click', (e) => {
      const b = e.target.closest('[data-sact]'); if (!b) return;
      if (b.dataset.sact === 'close') closeSettings();
      if (b.dataset.sact === 'privacy') { e.preventDefault(); const bb = betaApi(); if (bb && bb.showPrivacy) bb.showPrivacy(); }
      if (b.dataset.sact === 'copylog') copyLog().then((ok) => { const m = fid('plo-log-msg'); if (m) m.textContent = ok ? 'Copied. Paste it into your report.' : 'Could not copy. Try again.'; });
      if (b.dataset.sact === 'clearlog') clearLog().then(() => { const m = fid('plo-log-msg'); if (m) m.textContent = 'Log cleared.'; });
      if (b.dataset.sact === 'reset') { changeSetting(Object.assign({}, SETTINGS_DEFAULT)); root.innerHTML = settingsHtml(); }
    });
    root.addEventListener('change', (e) => {
      if (e.target.id === 'plo-set-kg') changeSetting({ kg: e.target.checked });
      if (e.target.id === 'plo-set-toasty') changeSetting({ toasty: e.target.checked });
    });
    root.addEventListener('input', (e) => {
      if (e.target.id === 'plo-set-margin') { const v = Number(e.target.value); const o = fid('plo-set-margin-v'); if (o) o.textContent = v + '%'; changeSetting({ margin: v }); }
    });
    // "Settings" link inside the fuel suggestion messages
    document.getElementById('plo-panel').addEventListener('click', (e) => { const a = e.target.closest('[data-open-settings]'); if (a) { e.preventDefault(); openSettings(); } });
  }

  function onFuelSlider() {
    const aircraft = state.aircraftOptions[fid('plo-aircraft').value];
    if (!aircraft) return;
    const target = fuelTargetNow();
    const delta = Math.max(0, target - aircraft.fuel);
    const text = `${fmtNum(target)} lbs` + (delta > 0 ? ` (+${fmtNum(Math.round(delta))} lbs${fuelCostText(delta, aircraft)})` : ' (current)');
    FUEL_UI.forEach((u) => { const l = fid(u.label); if (l) l.textContent = text; });
  }

  // Fuel (Single Load and Route Planner look the same). The tool suggests the fuel and sets the slider; the pilot may change it.
  // "Auto" fuel is only trusted with enough history (at least 8 flights with this aircraft type). Without it the suggestion is shown
  // as a yellow estimate box. The tick box decides if the fuel is bought when the load button is pressed; it starts ticked only
  // when Auto fuel is available.
  const MIN_FLIGHTS_FOR_AUTO_FUEL = MIN_SAMPLES_FOR_REGRESSION;
  const LOAD_BOXES = ['plo-autoload', 'plo-rt-autoload'];
  function autoLoadOn() { const c = fid('plo-autoload'); return !!(c && c.checked); }
  function applyLabel() { return autoLoadOn() ? 'Fuel Plane and Load Cargo' : 'Only Load Cargo'; }
  function refreshApplyLabels() { ['plo-apply', 'plo-apply-first-leg'].forEach((id) => { const b = fid(id); if (b) b.textContent = applyLabel(); }); }
  function setAutoLoad(on) { LOAD_BOXES.forEach((id) => { const c = fid(id); if (c) c.checked = on; }); refreshApplyLabels(); }
  // The suggestion box: blue when Auto fuel is available, yellow estimate warning when it is not.
  function renderFuelSuggestion(boxId, lbs, basisText) {
    const box = fid(boxId); if (!box) return;
    const items = (Array.isArray(basisText) ? basisText : [basisText]).map((t) => String(t || '').trim().replace(/^Suggested: [\d,]+ lbs \u2014 /, '')).filter(Boolean);
    const li = (t, bold) => `<li>${bold ? '<strong>' : ''}${escHtml(t)}${bold ? '</strong>' : ''}</li>`;
    const foot = `<div class="plo-msg-foot">Includes your ${marginPct()}% margin. Change it in <a href="#" data-open-settings>Settings</a>.</div><div class="plo-msg-foot">This slider can only add fuel. To remove fuel, use the Start a Flight tab in <a href="https://pilops.com/en/app/newflight" target="_blank" rel="noopener noreferrer">Pilops</a>.</div>`;
    if (state.autoFuelOk) { box.className = 'plo-msg'; box.innerHTML = `<b>Suggested fuel: ${fmtNum(lbs)} lbs</b><ul class="plo-msg-list">${items.map((t) => li(t)).join('')}</ul>${foot}`; return; }
    box.className = 'plo-msg plo-msg-warn';
    const all = items.map((t) => li(t));
    if (state.autoFuelReason) all.push(li(state.autoFuelReason));
    all.push(li('This is only an estimate. Check the fuel yourself before flying.', true));
    box.innerHTML = `<b>Estimated fuel: ${fmtNum(lbs)} lbs \u2014 verify before you fly</b><ul class="plo-msg-list">${all.join('')}</ul>${foot}`;
  }
  async function refreshAutoFuel() {
    const picked = fid('plo-aircraft').value;
    const aircraft = state.aircraftOptions[picked];
    let eligible = false, reason = '';
    if (aircraft) {
      try {
        if (!state.burnModels) state.burnModels = await fitBurnModels();
        const info = getBurnModel(state.burnModels, aircraft.type);
        const own = info && info.source === aircraft.type.name && info.model.method === 'regression';
        const n = state.burnModels.byType[aircraft.type.name] ? state.burnModels.byType[aircraft.type.name].count : 0;
        eligible = !!own && n >= MIN_FLIGHTS_FOR_AUTO_FUEL;
        if (!eligible) reason = `Auto fuel needs at least ${MIN_FLIGHTS_FOR_AUTO_FUEL} flights with the ${aircraft.type.name} (you have ${n}).`;
      } catch (e) { reason = `Auto fuel is not available: could not read your flight history (${e.message}).`; }
    }
    if (fid('plo-aircraft').value !== picked) return state.autoFuelOk; // another aircraft was picked while the history loaded
    state.autoFuelOk = eligible; state.autoFuelReason = reason;
    if (!state.autoLoadTouched) setAutoLoad(eligible); // ticked to start with only when Auto fuel is available
    return eligible;
  }

  // "Allow Multi-Stop Search" only means something for "Any (most lucrative overall)"; hide it for a specific airport.
  function syncSameDestRow() {
    const row = document.getElementById('plo-same-dest-row'), d = document.getElementById('plo-destination');
    if (row && d) row.style.display = (!d.value || d.value === 'ANY') ? '' : 'none';
  }

  // Estimated flight time (2.14.0), shown under the Destination list for a specific destination. Uses the pilot's own flights with
  // this aircraft type when there are any, else the real-world table.
  async function updateTimeBox(aircraft, from, to, token, forWhich) {
    const box = document.getElementById('plo-time-box');
    if (!box) return;
    try {
      const db = await loadAirportDb();
      const a = getAirport(db, from), b = getAirport(db, to);
      if (!a || !b) { box.style.display = 'none'; return; }
      const nm = haversineNm(a.lat, a.lon, b.lat, b.lon);
      if (!state.burnModels) state.burnModels = await fitBurnModels();
      const own = state.burnModels.byType[aircraft.type.name];
      let hours, basis;
      if (own) {
        hours = own.timeA + own.timeB * nm;
        basis = `From your ${own.count} flight${own.count === 1 ? '' : 's'} with the ${aircraft.type.name}, over ${fmtNum(Math.round(nm))} nm.`;
      } else {
        const rw = realWorldEstimate(aircraft.type, nm);
        if (!rw) { box.style.display = 'none'; return; }
        hours = rw.hours;
        basis = rw.rough ? `No flights with the ${aircraft.type.name} yet. Rough guess from typical speed for this class, over ${fmtNum(Math.round(nm))} nm.`
          : `No flights with the ${aircraft.type.name} yet. Uses typical real-world speed, over ${fmtNum(Math.round(nm))} nm.`;
      }
      if (token !== state.fuelBoxToken) return;
      state.tileTime = fmtDuration(hours);
      box.className = 'plo-msg';
      box.style.display = '';
      box.innerHTML = `<b>Estimated flight time${forWhich ? ' to ' + escHtml(to) : ''}: ${fmtDuration(hours)}</b><ul class="plo-msg-list"><li>${escHtml(basis)}</li>${forWhich ? '<li>' + escHtml(forWhich) + '</li>' : ''}<li><strong>This is only an estimate.</strong></li></ul>`;
    } catch (e) { box.style.display = 'none'; }
  }

  async function updateFuelBox() {
    syncSameDestRow();
    const slider = document.getElementById('plo-fuel-slider');
    const hint = document.getElementById('plo-fuel-suggest');
    if (!slider) return;
    const autoReady = refreshAutoFuel(); // not awaited yet: decides whether Auto fuel is available for this aircraft
    hint.className = 'plo-hint'; // plain hint; a suggestion turns it into a message box below
    { const rb = document.getElementById('plo-rt-fuel-suggest'); if (rb) { rb.className = 'plo-hint'; rb.textContent = 'Plan the route to get a fuel suggestion for the first leg.'; } }
    const token = (state.fuelBoxToken = (state.fuelBoxToken || 0) + 1); // ignore stale async results
    const aircraft = state.aircraftOptions[document.getElementById('plo-aircraft').value];
    const dest = document.getElementById('plo-destination').value;
    setFuelDisabled(true);
    state.plannedFuel = null; // new aircraft/destination: plan restarts from the live fuel
    if (!aircraft || !state.flight) {
      document.getElementById('plo-fuel-value').textContent = '—';
      hint.textContent = 'Pick an aircraft first.';
      return;
    }
    // The Route Planner's price field follows the selected plane's fuel type too.
    const priceBox = document.getElementById('plo-fuel-price');
    if (priceBox) priceBox.value = fuelPriceFor(aircraft).price.toFixed(2);
    const { min, max } = fuelLimits(aircraft);
    configureFuelUi(min, max);
    setFuelUiValue(min);
    state.fuelTouched = false;
    { const tb = document.getElementById('plo-time-box'); if (tb) tb.style.display = 'none'; }
    if (dest && dest !== 'ANY') updateTimeBox(aircraft, state.flight.from, dest, token); // same moment as the fuel estimate
    // The fuel controls are usable whenever fuel can be added, with or without a destination (the Route Planner needs them too).
    // A destination only adds a suggestion.
    if (max > min) setFuelDisabled(false);
    if (!dest || dest === 'ANY') {
      hint.textContent = 'Pick a specific destination to get a fuel suggestion.';
      return;
    }
    if (max <= min) {
      hint.textContent = `Already at the most this aircraft can hold with the current load (${fmtNum(min)} lbs).`;
      return;
    }
    hint.textContent = 'Checking your flight history…';
    let sug;
    try { sug = await computeFuelSuggestion(aircraft, state.flight.from, dest); }
    catch (e) { sug = { lbs: null, text: `Couldn't compute a suggestion: ${e.message}` }; }
    await autoReady;
    if (token !== state.fuelBoxToken) return;
    setFuelDisabled(false);
    if (sug.lbs == null) {
      if (state.autoFuelOk) { hint.textContent = sug.text; }
      else { hint.className = 'plo-msg plo-msg-warn'; hint.innerHTML = `<b>No fuel estimate available</b>${escHtml(sug.text)} Set the fuel yourself and verify it before flying.`; }
      return;
    }
    if (state.fuelTouched) { hint.textContent = sug.text + ' (Your own fuel level was kept.)'; return; }
    if (sug.lbs <= min) {
      hint.textContent = `${sug.text} You already have ${fmtNum(min)} lbs onboard, which covers it.`;
      return;
    }
    const clamped = Math.min(sug.lbs, max);
    setFuelUiValue(clamped);
    renderFuelSuggestion('plo-fuel-suggest', clamped, sug.text + (clamped < sug.lbs ? ` Limited to ${fmtNum(max)} lbs by the aircraft's fuel/payload capacity.` : ''));
    onFuelSlider();
    storePlannedFuel(true);
  }

  // The slider's value is the planned fuel total. It is stored when the slider stops moving (and when a suggestion is
  // applied) and used for every fuel consideration. Nothing is bought until "Fuel Plane and Load Cargo" (or "Apply Starting Load").
  function storePlannedFuel(quiet) {
    const aircraft = state.aircraftOptions[document.getElementById('plo-aircraft').value];
    if (!aircraft) return;
    const target = fuelTargetNow();
    const delta = Math.round(target - aircraft.fuel);
    const prev = state.plannedFuel ? state.plannedFuel.lbs : null;
    if (quiet !== true) state.fuelTouched = true; // the pilot chose a level: a late suggestion must not overwrite it
    state.plannedFuel = delta < 1 ? null : { id: aircraft.id, lbs: aircraft.fuel + delta };
    const now = state.plannedFuel ? state.plannedFuel.lbs : null;
    if (quiet === true || prev === now) return;
    // a load found with the previous fuel number is stale now
    state.lastResult = null; state.routeItinerary = null;
    for (const id of ['plo-summary', 'plo-route-summary']) { const e = document.getElementById(id); if (e) e.innerHTML = ''; }
  }

  /* ---- Route Planner ---- */

  async function planRoute() {
    if (!(await revalidateFlight())) return;
    const idx = document.getElementById('plo-aircraft').value;
    if (idx === '' || !state.flight) { setStatus('Pick an aircraft first.', true); return; }
    const aircraftLive = state.aircraftOptions[idx];
    const aircraft = Object.assign({}, aircraftLive, { fuel: plannedFuelFor(aircraftLive) }); // the planned fuel total (the slider), or the fuel onboard now
    if (!aircraft.companyId) {
      setStatus('Route Planner needs a company aircraft — the route network only exists for a company you fly for.', true);
      return;
    }
    if (!(await betaGate('route'))) return;
    setSeg('route', 'route');
    const maxHops = parseInt(document.getElementById('plo-max-hops').value, 10) || null;
    const maxHoursRaw = document.getElementById('plo-max-hours').value;
    const maxDistRaw = document.getElementById('plo-max-distance').value;
    const budget = {
      maxHops,
      maxHours: maxHoursRaw ? parseFloat(maxHoursRaw) : null,
      maxDistance: maxDistRaw ? parseFloat(maxDistRaw) : null,
    };
    const fuelPricePerLb = parseFloat(document.getElementById('plo-fuel-price').value) || 0;
    const nextStopOnly = !!(document.getElementById('plo-next-stop-only') || {}).checked;

    try {
      const gAge = (state.routeGraphTimes || {})[aircraft.companyId];
      if (state.routeGraphs[aircraft.companyId] && (!gAge || Date.now() - gAge > 10 * 60 * 1000)) delete state.routeGraphs[aircraft.companyId]; // R9: refresh after 10 min
      // 2.6.0: the fuel model and the route graph (with its job downloads) are prepared at the same time.
      renderPlanningBoard(state.flight.from);
      const tPrep = performance.now();
      const burnP = state.burnModels ? null : fitBurnModels();
      const graphP = (async () => {
        let g = state.routeGraphs[aircraft.companyId];
        if (!g) {
          g = await buildRouteGraph(aircraft.companyId, state.flight.id);
          state.routeGraphs[aircraft.companyId] = g;
          (state.routeGraphTimes = state.routeGraphTimes || {})[aircraft.companyId] = Date.now();
        }
        return sampleGraphDistances(routeShape(g), state.flight.from, budget.maxHops, state.flight.id);
      })();
      setStatus(`Preparing ${aircraft.companyName}'s route network and fuel model\u2026`);
      const [burnDone, airportsLoaded] = await Promise.all([burnP, graphP]);
      if (burnDone) state.burnModels = burnDone;
      const burnInfo = getBurnModel(state.burnModels, aircraft.type);
      if (!burnInfo) {
        setStatus(`No flight history for "${aircraft.type.name}" or its category yet — fly a couple of routes with a similar aircraft first so fuel/time can be estimated.`, true);
        cancelPlanningBoardTimer(); clearLoadingStrip('plo-route-summary');
        return;
      }
      const graph = routeShape(state.routeGraphs[aircraft.companyId]);
      if (betaRouteChosen() && !graph.some((e) => e.from === state.flight.from)) {
        setStatus(`The plane is at ${state.flight.from}, which is not a starting stop on ${betaRouteChosen().name}. Pick another route or move the plane.`, true);
        cancelPlanningBoardTimer(); clearLoadingStrip('plo-route-summary');
        return;
      }
      await clearFrontierTables();

      setStatus(`Searching routes from ${state.flight.from} (up to ${maxHops || '\u221e'} hops)\u2026 using ${burnInfo.source} burn model. ${estimateRuntimeLabel(aircraft.type.pax)}`);
      const prepMs = Math.round(performance.now() - tPrep);
      const frontierCache = {};
      const goodsById = {};
      const t0 = performance.now();
      const { best, nodesExplored } = await searchBestRoute({
        graph, startAirport: state.flight.from, budget, aircraft,
        burnModel: burnInfo.model, sampleFlightId: state.flight.id, fuelPricePerLb,
        frontierCache, goodsById, existingGoods: state.flight.goods, nextStopOnly,
        onBest: (b, last) => schedulePlanningBoard(state.flight.from, b, last),
      });
      cancelPlanningBoardTimer();
      const t1 = performance.now();

      if (best.path.length === 0 && best.profit <= 0) {
        setStatus(`No profitable route found from ${state.flight.from} within that budget.`);
        document.getElementById('plo-route-summary').innerHTML = '';
        return;
      }

      const itinerary = await buildItinerary({
        path: best.path, startAirport: state.flight.from, aircraft,
        burnModel: burnInfo.model, fuelPricePerLb, frontierCache, goodsById, existingGoods: state.flight.goods, nextStopOnly,
      });
      state.routeItinerary = itinerary;
      renderRouteSummary(itinerary, best.path.length);
      showRouteFuelSuggestion(itinerary, burnInfo.model, aircraftLive);
      logEvent('plan', Object.assign(logCtx(), { hops: best.path.length, prepMs, searchMs: Math.round(t1 - t0), airportLists: airportsLoaded }));
      console.info(`[PRO Flight Planner] Route Planner: prepare ${prepMs} ms (${airportsLoaded} airport lists needed), search ${(t1 - t0).toFixed(0)} ms`);
      setStatus('');
    } catch (e) {
      cancelPlanningBoardTimer();
      clearLoadingStrip('plo-route-summary');
      setStatus(e.message === '__CANCELLED__' ? 'Cancelled.' : e.message, true);
    }
  }

  /* Route Planner live job board (2.4.0): a board of the best route found so far, refreshed while
     the search runs, under a dim "Planning in Progress" cover. No progress bar. The final
     itinerary replaces it when the route is finished. */
  let planningBoardTimer = null;
  let planningBoardPending = null;
  function boardHtml(startAirport, best, last) {
    if (!best || !best.trail || !best.trail.length) {
      return `<div class="plo-stop"><div class="plo-stop-header">Stop 1: ${escHtml(startAirport)}</div><div class="plo-stop-line">Loading jobs…</div></div>`;
    }
    const stops = best.trail.map((t, i) => `
      <div class="plo-stop">
        <div class="plo-stop-header">Stop ${i + 1}: ${escHtml(t.airport)}</div>
        <div class="plo-stop-line">Picked up: ${t.picked ? `${t.picked} job(s) worth ${fmtMoney(t.pickedValue)}` : 'nothing fit'}</div>
        <div class="plo-stop-line">→ Fly ${fmtNum(Math.round(t.distance))} nm to ${escHtml(t.to)}</div>
      </div>`).join('');
    return `${stops}
      <div class="plo-stop"><div class="plo-stop-header">Stop ${best.trail.length + 1}: ${escHtml(last)}</div><div class="plo-stop-line">End of route (so far)</div></div>
      <div class="plo-total">Best so far: ${fmtMoney(best.profit)} net over ${best.trail.length} hop(s)</div>`;
  }
  function paintPlanningBoard(startAirport, best, last) {
    const c = document.getElementById('plo-route-summary');
    if (!c) return;
    let board = document.getElementById('plo-board');
    if (!board) {
      c.innerHTML = `<div class="plo-board-wrap"><div id="plo-board"></div>
        <div class="plo-board-cover"><div class="plo-board-cover-box"><div class="plo-board-cover-text">Planning in Progress</div>
        <button class="plo-cancel-btn" id="plo-board-cancel">Cancel</button></div></div></div>`;
      document.getElementById('plo-board-cancel').addEventListener('click', cancelCurrentWorkerTask);
      board = document.getElementById('plo-board');
    }
    board.innerHTML = boardHtml(startAirport, best, last);
  }
  function renderPlanningBoard(startAirport) { cancelPlanningBoardTimer(); paintPlanningBoard(startAirport, null, startAirport); }
  function schedulePlanningBoard(startAirport, best, last) {
    planningBoardPending = { startAirport, best, last };
    if (planningBoardTimer) return;
    planningBoardTimer = setTimeout(() => {
      planningBoardTimer = null;
      const p = planningBoardPending; planningBoardPending = null;
      if (p && document.getElementById('plo-board')) paintPlanningBoard(p.startAirport, p.best, p.last);
    }, 150);
  }
  function cancelPlanningBoardTimer() { if (planningBoardTimer) clearTimeout(planningBoardTimer); planningBoardTimer = null; planningBoardPending = null; }

  // Route Planner fuel suggestion (after Plan Route): what the first leg burns by the flight-history model, plus the usual 20%.
  // The slider is set to it unless the pilot already chose a level (that choice is kept).
  function showRouteFuelSuggestion(itinerary, model, aircraftLive) {
    const box = document.getElementById('plo-rt-fuel-suggest');
    if (!box) return;
    const s0 = itinerary.stops[0];
    if (!s0 || !s0.departEdge) { box.className = 'plo-hint'; box.textContent = 'The plan has no first leg, so there is no fuel suggestion.'; return; }
    const req = model.fuelA + model.fuelB * s0.departEdge.distance;
    const { min, max } = fuelLimits(aircraftLive);
    const want = Math.ceil(req * fuelMarginX());
    const sugg = Math.min(Math.max(max, min), Math.max(min, want));
    const basis = `The first leg (${fmtNum(Math.round(s0.departEdge.distance))} nm to ${s0.departEdge.to}) burns about ${fmtNum(Math.round(req))} lbs by your flight history, plus ${Math.round((fuelMarginX() - 1) * 100)}%.`
      + (want > sugg && sugg === Math.max(max, min) ? ` Limited to ${fmtNum(sugg)} lbs by the aircraft's fuel/payload capacity.` : '');
    if (state.fuelTouched) {
      const cur = plannedFuelFor(aircraftLive);
      renderFuelSuggestion('plo-rt-fuel-suggest', sugg, `${basis} Your own fuel level (${fmtNum(Math.round(cur))} lbs) was kept.`);
      if (cur + 1 < req) box.className = 'plo-msg plo-msg-warn';
      return;
    }
    renderFuelSuggestion('plo-rt-fuel-suggest', sugg, basis);
    setFuelUiValue(sugg);
    storePlannedFuel(true);
  }

  async function planFreeRoute() {
    if (!(await revalidateFlight())) return;
    const idx = document.getElementById('plo-aircraft').value;
    if (idx === '' || !state.flight) { setStatus('Pick an aircraft first.', true); return; }
    const aircraft = Object.assign({}, state.aircraftOptions[idx], { fuel: plannedFuelFor(state.aircraftOptions[idx]) }); // planned fuel total

    if (betaFreeBlocked()) { setStatus('Your airline does not allow Free Route for this plane. Use Company Routes.', true); return; }
    setSeg('route', 'route');
    if (!aircraft.type.fuelCapacity) {
      setStatus('This aircraft has no known fuel capacity, so a fuel reserve can\u2019t be enforced.', true);
      return;
    }

    const maxHops = parseInt(document.getElementById('plo-free-max-hops').value, 10) || 1;
    const fuelReservePct = parseFloat(document.getElementById('plo-fuel-reserve').value) || 0;
    const fuelPricePerLb = parseFloat(document.getElementById('plo-fuel-price').value) || 0;
    const reserveFuelLbs = (fuelReservePct / 100) * aircraft.type.fuelCapacity;

    const goalMode = document.getElementById('plo-free-goal-mode').value; // 'none' | 'direction' | 'target'
    const desiredHeadingDeg = goalMode === 'direction' ? parseFloat(document.getElementById('plo-free-direction').value) : null;
    const targetIcao = goalMode === 'target' ? document.getElementById('plo-free-target-icao').value.trim().toUpperCase() : '';
    if (goalMode === 'target' && !targetIcao) {
      setStatus('Enter a target ICAO code, or switch "Route toward" back to "No preference".', true);
      return;
    }
    const headingNames = { 0: 'N', 45: 'NE', 90: 'E', 135: 'SE', 180: 'S', 225: 'SW', 270: 'W', 315: 'NW' };
    const goalLabel = goalMode === 'direction' ? `, generally heading ${headingNames[desiredHeadingDeg]}`
      : goalMode === 'target' ? `, aiming to end at/near ${targetIcao}`
      : '';

    try {
      if (!state.burnModels) {
        setStatus('Fitting fuel/time model from your flight history (first time only)\u2026');
        state.burnModels = await fitBurnModels();
      }
      const burnInfo = getBurnModel(state.burnModels, aircraft.type);
      if (!burnInfo) {
        setStatus(`No flight history for "${aircraft.type.name}" or its category yet — fly a couple of routes with a similar aircraft first so fuel/time can be estimated.`, true);
        return;
      }

      setStatus(
        `Planning a free route from ${state.flight.from} (up to ${maxHops} hop(s), keeping \u2265${fuelReservePct}% fuel at each ` +
        `departure${goalLabel}) using ${burnInfo.source} burn model.`
      );
      renderLoadingStrip('plo-route-summary', 'Scouting stop 1\u2026');

      const t0 = performance.now();
      const { itinerary, stoppedEarly, stopReason, hopsTaken, reachedGoal } = await searchFreeRoute({
        startAirport: state.flight.from, aircraft, burnModel: burnInfo.model,
        fuelPricePerLb, reserveFuelLbs, maxHops, existingGoods: state.flight.goods,
        sampleFlightId: state.flight.id, goalMode, desiredHeadingDeg, targetIcao,
        onProgress: (hop) => updateLoadingProgress('plo-route-summary', `Scouting stop ${hop + 1} of up to ${maxHops + 1}\u2026`, hop, maxHops),
      });
      const t1 = performance.now();

      state.routeItinerary = itinerary;
      renderRouteSummary(itinerary, hopsTaken);
      const doneMsg = `Done in ${(t1 - t0).toFixed(0)}ms. ${hopsTaken} hop(s), ${fmtMoney(itinerary.totalProfit)} net.`;
      if (reachedGoal) setStatus(`${doneMsg} ${stopReason}`);
      else setStatus(stoppedEarly ? `${doneMsg} Stopped early: ${stopReason}` : doneMsg);
    } catch (e) {
      clearLoadingStrip('plo-route-summary');
      setStatus(e.message === '__CANCELLED__' ? 'Cancelled.' : e.message, true);
    }
  }

  // Toasty View's per-stop job list (the normal view only shows counts).
  // etaFor (optional): job -> hours from now until it's delivered on this itinerary.
  function toastyJobsHtml(label, jobs, etaFor) {
    if (!jobs || !jobs.length) return '';
    const rows = toastySort(jobs).map((g) => `
      <tr><td>${g.type === 'PASSENGER' ? g.quantity + ' pax' : 'Cargo'}</td><td>${escHtml(g.destination)}</td><td>${fmtNum(g.weight)} lbs</td><td>${fmtMoney(g.price || 0)}</td>${expiryCell(g, etaFor ? etaFor(g) : null)}</tr>`).join('');
    return `<div class="plo-stop-line">${label}:</div>
      <table><thead><tr><th>Load</th><th>To</th><th>Weight</th><th>Payout</th><th>Expires</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  // Hours from departing stop `fromIdx` until reaching the first later stop at `dest`
  // (sum of leg flight times; ground time not included). null if it's never delivered.
  function routeEtaHours(stops, fromIdx, dest) {
    let h = 0;
    for (let i = fromIdx; i < stops.length - 1; i++) {
      h += (stops[i].departHours || 0);
      if (stops[i + 1].airport === dest) return h;
    }
    return null;
  }

  function renderRouteSummary(itinerary, hopCount) {
    state.routeHopCount = hopCount;
    const container = document.getElementById('plo-route-summary');
    const toasty = false; // Toasty View is for the Single Load results only
    // Hours from the start of the route until departure from each stop (flight time only).
    const startOffset = [];
    itinerary.stops.reduce((h, st, idx) => { startOffset[idx] = h; return h + (st.departHours || 0); }, 0);
    const stopsHtml = itinerary.stops.map((stop, i) => {
      const deliveredHtml = stop.delivered.length
        ? `<div class="plo-stop-line">Delivered: ${stop.delivered.length} job(s), ${fmtMoney(stop.deliveredProfit)}</div>`
        : '';
      // Only a stop that's actually departing picks anything up — the final
      // stop just delivers, so "nothing fit" there would be misleading.
      const pickedHtml = stop.pickedUp.length
        ? `<div class="plo-stop-line">Picked up: ${stop.pickedUp.length} job(s) worth ${fmtMoney(stop.pickedValue)}${soonestExpiryNote(stop.pickedUp)}</div>`
        : (stop.departEdge ? '<div class="plo-stop-line">Picked up: nothing fit</div>' : '');
      const loadHtml = (stop.departEdge && stop.departLoadPct != null)
        ? `<div class="plo-stop-line">Takeoff load: ${stop.departLoadPct}% of capacity (${fmtNum(Math.round(stop.weightUsed))} lbs cargo + ${fmtNum(Math.round(stop.departFuelLbs))} lbs fuel)</div>`
        : '';
      const departHtml = stop.departEdge
        ? `<div class="plo-stop-line">\u2192 Fly ${stop.departEdge.distance} nm to ${escHtml(stop.departEdge.to)}` +
          (stop.departFuelBought > 0.5 ? `, buy ${fmtNum(Math.round(stop.departFuelBought))} lbs fuel (${fmtMoney(stop.departFuelCost)})` : '') +
          `, ~${stop.departHours.toFixed(1)}h</div>`
        : '<div class="plo-stop-line">End of route</div>';
      return `
        <div class="plo-stop">
          <div class="plo-stop-header">Stop ${i + 1}: ${escHtml(stop.airport)}</div>
          ${deliveredHtml}
          ${toasty ? toastyJobsHtml('Unloading', stop.delivered) : ''}
          ${pickedHtml}
          ${toasty ? toastyJobsHtml('Loading', stop.pickedUp, (g) => {
            const leg = routeEtaHours(itinerary.stops, i, g.destination);
            return leg == null ? null : startOffset[i] + leg;
          }) : ''}
          ${loadHtml}
          ${departHtml}
        </div>
      `;
    }).join('');
    container.innerHTML = `
      ${stopsHtml}
      <div id="plo-route-map">Loading map\u2026</div>
      <div class="plo-total">Total: ${fmtMoney(itinerary.totalProfit)} net over ${hopCount} hop(s)</div>
      <div class="plo-again"><a href="#" data-plan-again="route">Plan again</a></div>
    `;
    state.reopen.route = false; syncBar();
    renderRouteMap(itinerary);
  }

  /**
   * Draws a simple schematic map of the planned route below the stop list —
   * not a real georeferenced map (no tiles, no network map service), just
   * the stops plotted from the airport DB's lat/lon and connected in order,
   * enough to see the route's shape at a glance. Runs async because the
   * airport DB (see AIRPORT DATABASE section) may still be loading.
   */
  async function renderRouteMap(itinerary) {
    if (!document.getElementById('plo-route-map')) return; // panel closed before this resolved
    const db = await loadAirportDb();

    // The user may have re-planned (or closed the panel) while we were
    // waiting on the airport DB — don't paint a stale route over a newer one.
    if (state.routeItinerary !== itinerary) return;
    const mapEl = document.getElementById('plo-route-map');
    if (!mapEl) return;

    if (!db) {
      mapEl.innerHTML = '<div class="plo-map-note">Map unavailable — airport database failed to load.</div>';
      return;
    }

    const points = itinerary.stops
      .map((s) => ({ icao: s.airport, ap: getAirport(db, s.airport) }))
      .filter((p) => p.ap && isFinite(p.ap.lat) && isFinite(p.ap.lon));

    if (points.length < 2) {
      mapEl.innerHTML = '<div class="plo-map-note">Not enough known airport coordinates to draw a map for this route.</div>';
      return;
    }

    renderInteractiveMap(mapEl, points);
  }

  function buildRouteMapSvg(points, opts = {}) {
    const width = 368, height = 220, pad = 24; // 368 = panel's 400px width minus its 16px side padding

    // Rough equirectangular-style projection: longitude compressed by
    // cos(mean latitude) so east-west distances aren't wildly exaggerated
    // near the poles. This is a schematic sketch of the route's shape, not
    // a navigation-accurate map, and doesn't handle routes crossing the
    // antimeridian (±180°) specially.
    const lats = points.map((p) => p.ap.lat);
    const lons = points.map((p) => p.ap.lon);
    const minLat = Math.min(...lats), maxLat = Math.max(...lats);
    const minLon = Math.min(...lons);
    const meanLatRad = (minLat + maxLat) / 2 * Math.PI / 180;
    const lonScaleFactor = Math.max(Math.cos(meanLatRad), 0.15);

    const projected = points.map((p) => ({
      icao: p.icao,
      x: (p.ap.lon - minLon) * lonScaleFactor,
      y: maxLat - p.ap.lat, // flip so north is up on screen
    }));

    const xs = projected.map((p) => p.x), ys = projected.map((p) => p.y);
    const xSpan = Math.max(Math.max(...xs) - Math.min(...xs), 0.001);
    const ySpan = Math.max(Math.max(...ys) - Math.min(...ys), 0.001);
    const scale = Math.min((width - 2 * pad) / xSpan, (height - 2 * pad) / ySpan);
    const minX = Math.min(...xs), minY = Math.min(...ys);
    const xOffset = pad + (width - 2 * pad - xSpan * scale) / 2;
    const yOffset = pad + (height - 2 * pad - ySpan * scale) / 2;

    const svgPoints = projected.map((p) => ({
      icao: p.icao,
      sx: xOffset + (p.x - minX) * scale,
      sy: yOffset + (p.y - minY) * scale,
    }));

    // Default: a sequential path (0-1, 1-2, 2-3, ...), matching the route
    // planner's stop order. Callers with a different topology (e.g. one
    // origin fanning out to several destinations) pass their own edge list.
    const edges = opts.edges || svgPoints.slice(1).map((_, i) => [i, i + 1]);
    const colorFor = opts.colorFor || ((i) => (i === 0 ? '#2ecc71' : i === svgPoints.length - 1 ? '#ff6b6b' : '#1479d1'));
    const defaultLegend = `
      <div class="plo-map-legend">
        <span style="color:#2ecc71">\u25CF</span> Start
        &nbsp;&nbsp;<span style="color:#1479d1">\u25CF</span> Stop
        &nbsp;&nbsp;<span style="color:#ff6b6b">\u25CF</span> End
      </div>
    `;

    const linesHtml = edges.map(([a, b]) => {
      const pa = svgPoints[a], pb = svgPoints[b];
      if (!pa || !pb) return '';
      return `<line x1="${pa.sx.toFixed(1)}" y1="${pa.sy.toFixed(1)}" x2="${pb.sx.toFixed(1)}" y2="${pb.sy.toFixed(1)}" stroke="#3a4560" stroke-width="2" stroke-dasharray="4 3" />`;
    }).join('');

    const markers = svgPoints.map((p, i) => {
      const fill = colorFor(i);
      return `
        <circle cx="${p.sx.toFixed(1)}" cy="${p.sy.toFixed(1)}" r="5" fill="${fill}" stroke="#0b0e13" stroke-width="1.5" />
        <text x="${p.sx.toFixed(1)}" y="${(p.sy - 9).toFixed(1)}" text-anchor="middle" fill="#e6e9ef" font-size="10" font-family="system-ui, sans-serif">${escHtml(p.icao)}</text>
      `;
    }).join('');

    return `
      <svg viewBox="0 0 ${width} ${height}" width="100%" height="${height}"
           style="display:block; background:#0b0e13; border:1px solid #2a3040; border-radius:8px;">
        ${linesHtml}
        ${markers}
      </svg>
      ${opts.legend || defaultLegend}
    `;
  }

  /* ======================================================================
   * REAL MAP (Leaflet) — a pannable/zoomable map with a Street/Satellite
   * toggle, used everywhere a map is shown. Falls back to the schematic
   * SVG above (buildRouteMapSvg) if Leaflet never loaded, or if its tiles
   * fail to load once running.
   *
   * "OpenStreetMap" itself is a street-style map, not satellite imagery —
   * there's no such thing as "OSM satellite tiles". Street uses OSM's own
   * tile service; Satellite uses Esri World Imagery, a separate free
   * (no API key) aerial-imagery tile service commonly paired with OSM for
   * exactly this kind of toggle.
   *
   * Real risk worth knowing about: unlike the airport DB fetch or the
   * bearer-token sniffing elsewhere in this script, map TILE images are
   * loaded by Leaflet as ordinary <img> tags in the page — that traffic
   * goes through pilops.com's own Content-Security-Policy (img-src),
   * which GM_xmlhttpRequest's CSP bypass does NOT cover (that only
   * applies to explicit xhr/fetch calls, not normal DOM resource
   * loading). If that CSP blocks tile.openstreetmap.org / arcgisonline.com,
   * tiles will fail silently in the console and this falls back to the
   * schematic map automatically (via the tileerror listener below) rather
   * than leaving a blank grey box.
   * ==================================================================== */
  const MAP_STYLE_KEY = 'plo_map_style_v1';
  const TILE_LAYERS = {
    street: {
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      attribution: '\u00A9 <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors',
      maxZoom: 19,
    },
    satellite: {
      url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
      attribution: 'Tiles \u00A9 Esri \u2014 Esri, Maxar, Earthstar Geographics, GIS User Community',
      maxZoom: 19,
    },
  };
  // Same street tiles in the floating panel and the side panel (1.3.0). OpenStreetMap blocks extension pages (403 'Access blocked').
  TILE_LAYERS.street = {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: 'Tiles \u00A9 Esri \u2014 Esri, HERE, Garmin, USGS, OpenStreetMap contributors',
    maxZoom: 19,
  };

  function getMapStylePref() {
    try {
      return localStorage.getItem(MAP_STYLE_KEY) === 'satellite' ? 'satellite' : 'street';
    } catch (e) { return 'street'; }
  }
  function setMapStylePref(styleName) {
    try { localStorage.setItem(MAP_STYLE_KEY, styleName); } catch (e) { /* not persisted this session — fine */ }
  }

  let mapIdCounter = 0;

  /**
   * Renders into `container` (already in the DOM): a real Leaflet map with
   * a Street/Satellite toggle if Leaflet is available and its tiles load,
   * otherwise the lightweight schematic SVG. `points` and `opts` use the
   * same shape as buildRouteMapSvg (points: [{icao, ap:{lat,lon}}], opts:
   * {edges, colorFor, legend}).
   */
  function renderInteractiveMap(container, points, opts = {}) {
    if (typeof window.L === 'undefined') {
      // Leaflet's @require never loaded (offline install, blocked, etc.) —
      // no point even trying.
      container.innerHTML = buildRouteMapSvg(points, opts);
      return;
    }

    // P3: remove the map this container showed before (frees its tiles and listeners)
    if (container._ploMap) { try { container._ploMap.remove(); } catch (e) { /* already gone */ } container._ploMap = null; }
    const mapId = `plo-leaflet-${++mapIdCounter}`;
    const activeStyle = getMapStylePref();
    container.innerHTML = `
      <div class="plo-map-toggle">
        <button type="button" class="plo-map-style-btn" data-style="street">Street</button>
        <button type="button" class="plo-map-style-btn" data-style="satellite">Satellite</button>
      </div>
      <div id="${mapId}" class="plo-leaflet-map"></div>
      ${opts.legend || ''}
    `;
    container.querySelectorAll('.plo-map-style-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.style === activeStyle);
    });

    let map;
    try {
      map = window.L.map(mapId, { attributionControl: true, zoomControl: true, scrollWheelZoom: true });
      container._ploMap = map;
    } catch (e) {
      container.innerHTML = buildRouteMapSvg(points, opts);
      return;
    }

    let fellBack = false;
    function fallBackToSchematic() {
      if (fellBack) return;
      fellBack = true;
      try { map.remove(); } catch (e) { /* already gone — fine */ }
      container.innerHTML = buildRouteMapSvg(points, opts) +
        '<div class="plo-map-note">Live map tiles didn\u2019t load (likely blocked by Pilops\u2019 site security policy) \u2014 showing the built-in map instead.</div>';
    }

    let tileLayer = null;
    function applyTileLayer(styleName) {
      if (tileLayer) { try { map.removeLayer(tileLayer); } catch (e) { /* ignore */ } }
      const cfg = TILE_LAYERS[styleName] || TILE_LAYERS.street;
      tileLayer = window.L.tileLayer(cfg.url, { attribution: cfg.attribution, maxZoom: cfg.maxZoom, crossOrigin: true });
      let errorCount = 0;
      tileLayer.on('tileerror', () => {
        errorCount++;
        if (errorCount >= 3) fallBackToSchematic(); // a couple of edge-tile 404s are normal; a run of them means tiles are blocked
      });
      tileLayer.addTo(map);
    }
    applyTileLayer(activeStyle);

    container.querySelectorAll('.plo-map-style-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const styleName = btn.dataset.style;
        setMapStylePref(styleName);
        container.querySelectorAll('.plo-map-style-btn').forEach((b) => b.classList.toggle('active', b === btn));
        applyTileLayer(styleName);
      });
    });

    const edges = opts.edges || points.slice(1).map((_, i) => [i, i + 1]);
    edges.forEach(([a, b]) => {
      if (!points[a] || !points[b]) return;
      window.L.polyline(
        [[points[a].ap.lat, points[a].ap.lon], [points[b].ap.lat, points[b].ap.lon]],
        { color: '#3a4560', weight: 2, dashArray: '6 4' }
      ).addTo(map);
    });

    const colorFor = opts.colorFor || ((i) => (i === 0 ? '#2ecc71' : i === points.length - 1 ? '#ff6b6b' : '#1479d1'));
    points.forEach((p, i) => {
      window.L.circleMarker([p.ap.lat, p.ap.lon], {
        radius: 7, weight: 1.5, color: '#0b0e13', fillColor: colorFor(i), fillOpacity: 1,
      }).addTo(map).bindTooltip(escHtml(p.icao), {
        permanent: true, direction: 'top', offset: [0, -8], className: 'plo-leaflet-tooltip',
      });
    });

    try {
      map.fitBounds(window.L.latLngBounds(points.map((p) => [p.ap.lat, p.ap.lon])), { padding: [24, 24], maxZoom: 10 });
    } catch (e) { /* e.g. a single point with zero bounds — Leaflet handles that fine without this */ }
  }

  async function applyFirstLeg() {
    if (!state.routeItinerary || !state.flight) return;
    const firstStop = state.routeItinerary.stops[0];
    if (!firstStop || firstStop.pickedUp.length === 0) {
      setStatus('Nothing to apply — no jobs were picked up at the starting airport.', true);
      return;
    }
    try {
      const aircraft = state.aircraftOptions[document.getElementById('plo-aircraft').value];
      if (!aircraft) { setStatus('Pick an aircraft first.', true); return; }

      // Takeoff fuel for this leg: what the plan said it'd carry (onboard,
      // topped up to what the leg needs) — but never less than what's
      // actually onboard right now, in case it's been refueled since planning.
      setStatus('Checking aircraft load\u2026');
      const freshFuel = await getFreshFuel(aircraft);
      await refreshFlightGoods();
      // Takeoff fuel = what the plan carries (it starts from the planned fuel and tops up for the first leg),
      // never less than the planned fuel or what is onboard now.
      // Auto mode: buy what the first leg needs. Own mode: the fuel level the pilot set; it is only bought when the box is ticked,
      // otherwise it still counts in the weight check (the pilot will add it) but nothing is bought.
      // The fuel level is the slider's (the tool sets it to its suggestion, the pilot may change it); it is bought only if the box is ticked.
      const wantBuy = autoLoadOn();
      const fuelAtDeparture = Math.max(freshFuel, plannedFuelFor(aircraft));
      const addLbs = wantBuy ? Math.max(0, Math.round(fuelAtDeparture - freshFuel)) : 0;
      const capacity = aircraft.type.cargo;
      const stagedWeight = (state.flight.goods || []).reduce((s, g) => s + g.weight, 0);
      const { kept, dropped } = trimToCapacity(firstStop.pickedUp, stagedWeight, fuelAtDeparture, capacity);
      if (kept.length === 0) {
        setStatus(`Nothing can be added \u2014 takeoff fuel (${fmtNum(Math.round(fuelAtDeparture))} lbs) plus what's already staged (${fmtNum(Math.round(stagedWeight))} lbs) already uses ${loadPct(fuelAtDeparture, stagedWeight, capacity)}% of the aircraft's ${fmtNum(capacity)} lbs.`, true);
        return;
      }
      // Weight check passed (nothing bought yet): fuel first, then the cargo.
      if (addLbs > 0) {
        setStatus(`Adding ${fmtNum(addLbs)} lbs of fuel\u2026`);
        try { await Api.refuel(aircraft.id, addLbs, aircraft.companyId); }
        catch (e) { setStatus(`Refuel failed, so no cargo was loaded: ${e.message}`, true); return; }
        await getFreshFuel(aircraft);
        state.plannedFuel = null;
      }

      setStatus('Committing starting load to your flight\u2026');
      const pickedIds = kept.map((g) => g.id);
      const allIds = Array.from(new Set(state.existingGoodIds.concat(pickedIds)));
      await Api.syncGoods(state.flight.id, allIds);
      state.createdFlightId = null; // cargo committed — this is now a real flight, keep it
      betaRecord();
      const ver = await verifySynced(kept);
      const done = ver.kept;
      state.existingGoodIds = (state.flight.goods || []).map((g) => g.id);
      const finalPct = loadPct(fuelAtDeparture, stagedWeight + done.reduce((s, g) => s + g.weight, 0), capacity);
      logEvent('apply', Object.assign(logCtx(), { kind: 'route first leg', sent: kept.length, kept: done.length, weight: Math.round(done.reduce((t, g) => t + g.weight, 0)), fuelAdded: addLbs, loadPct: finalPct, rejected: ver.rejected.map(logJob) }));
      setAppliedStatus({
        fuelLbs: addLbs, companyName: aircraft.companyId ? aircraft.companyName : '', jobs: done.length,
        weight: done.reduce((t, g) => t + g.weight, 0), pct: finalPct, icao: state.flight.from,
        notes: [
          ver.note,
          dropped.length ? `${dropped.length} lowest-value-per-lb job(s) left off to stay within 100%. Re-run Plan Route to refresh the later stops.` : '',
          !wantBuy ? `No fuel was added (the "Add this fuel automatically" box is not ticked); ${fmtNum(Math.round(fuelAtDeparture))} lbs of fuel counted in the weight check.` : '',
        ].filter(Boolean),
      });
      state.simbriefDest = (firstStop.departEdge && firstStop.departEdge.to) || null;
      showSimbriefButton();
    } catch (e) {
      setStatus(e.message, true);
    }
  }


  /* ======================================================================
   * keep the same selections when switching between the floating panel and the side panel.
   * Each view writes what is selected (company, aircraft, destination, tab, options) to chrome.storage.local
   * (key proUi, picks only, no token); the other view applies it. Results tables are NOT copied: press the
   * Find / Plan button again in the new view.
   * ==================================================================== */
  const proUi = (function () {
    const CHECKS = ['plo-toasty', 'plo-multi-stop', 'plo-next-stop-only', 'plo-prefer-hop'];
    const VALUES = ['plo-cargo-type', 'plo-rt-cargo-type', 'plo-sort-mode', 'plo-max-hops', 'plo-max-hours', 'plo-max-distance', 'plo-free-max-hops', 'plo-fuel-reserve',
      'plo-free-goal-mode', 'plo-free-direction', 'plo-free-target-icao', 'plo-fuel-price'];
    const FRESH_MS = 60 * 60 * 1000; // at startup, adopt the other view's picks only if they are less than 1 hour old
    let pending = null, applying = false, lastKey = '';
    const $ = (id) => document.getElementById(id);
    const activeData = (sel, attr) => { const e = document.querySelector(sel); return e ? e.getAttribute(attr) : null; };
    function snapshot() {
      const u = { company: state.selectedCompany, aircraftId: currentAircraftId(), dest: ($('plo-destination') || {}).value || null,
        tab: activeData('.plo-tab.active', 'data-tab'), sub: activeData('.plo-subtab.active', 'data-submode'), checks: {}, values: {} };
      CHECKS.forEach((id) => { const e = $(id); if (e) u.checks[id] = !!e.checked; });
      VALUES.forEach((id) => { const e = $(id); if (e) u.values[id] = String(e.value); });
      return u;
    }
    const keyOf = (u) => JSON.stringify([u.company, u.aircraftId, u.dest, u.tab, u.sub, u.checks, u.values]);
    function save(u) {
      u.src = PRO_MODE; u.t = Date.now();
      try {
        if (PRO_MODE === 'panel') chrome.storage.local.set({ proUi: u });
        else window.postMessage({ __pilopsPro: 'uiSet', ui: u }, window.location.origin);
      } catch (e) { /* extension reloaded - ignore */ }
    }
    function applySimple(u) {
      CHECKS.forEach((id) => { const e = $(id); if (e && id in (u.checks || {}) && e.checked !== u.checks[id]) { e.checked = u.checks[id]; e.dispatchEvent(new Event('change')); } });
      VALUES.forEach((id) => { const e = $(id); if (e && id in (u.values || {})) e.value = u.values[id]; });
      const r = $('plo-fuel-reserve'), rv = $('plo-fuel-reserve-value'); if (r && rv) rv.textContent = r.value + '%';
      const g = $('plo-free-goal-mode'); if (g) g.dispatchEvent(new Event('change'));
      if (u.sub && u.sub !== activeData('.plo-subtab.active', 'data-submode')) switchRouteSubmode(u.sub);
      if (u.tab && u.tab !== activeData('.plo-tab.active', 'data-tab')) switchTab(u.tab);
    }
    async function tryApply() {
      const u = pending;
      if (!u || applying || !$('plo-tab-single')) return;
      applying = true;
      try {
        if (!u._simple) { u._simple = true; applySimple(u); }
        if (!state.aircraftOptions.length) return; // aircraft list still loading: try again on the next tick
        const cur = currentAircraftId();
        if (u.company && u.company !== state.selectedCompany &&
            (u.company === 'all' || u.company === 'personal' || state.companies.some((c) => 'co:' + c.id === u.company))) {
          state.selectedCompany = u.company; renderCompanyDropdown(); renderAircraftDropdown(cur);
        }
        if (u.aircraftId && u.aircraftId !== currentAircraftId() && (state.lastResult || state.routeItinerary)) {
          // R10: this view has a load or route that was not applied yet; do not throw it away by switching plane
          console.info('[PRO Flight Planner] kept this view\u2019s unapplied result; not switching aircraft from the other view.');
        } else if (u.aircraftId && u.aircraftId !== currentAircraftId()) {
          const i = state.aircraftOptions.findIndex((o) => o.id === u.aircraftId);
          if (i >= 0 && !state.aircraftOptions[i].locked) {
            if (!aircraftMatchesFilter(state.aircraftOptions[i], state.selectedCompany)) { state.selectedCompany = 'all'; renderCompanyDropdown(); renderAircraftDropdown(currentAircraftId()); }
            $('plo-aircraft').value = String(i);
            await onAircraftChange(); // same plane => Pilops keeps its existing flight, nothing is cancelled
            syncAircraftInput();
          }
        } else if (!u.aircraftId && currentAircraftId() && !u._initial) {
          // cleared in the other view, which already released the plane: reset locally only
          $('plo-aircraft').value = ''; $('plo-aircraft').dispatchEvent(new Event('change')); syncAircraftInput();
        }
        const ds = $('plo-destination');
        if (u.dest && $('plo-aircraft').value !== '' && ds.value !== u.dest && Array.from(ds.options).some((o) => o.value === u.dest)) {
          ds.value = u.dest; syncDestButton(); ds.dispatchEvent(new Event('change'));
        }
        pending = null;
        lastKey = keyOf(snapshot());
      } catch (e) { console.warn('[PRO Flight Planner] could not restore selections:', e && e.message); pending = null; }
      finally { applying = false; }
    }
    // R10: only known fields with the right types are accepted from the other view.
    function cleanUi(u) {
      const str = (v, n) => (typeof v === 'string' && v.length <= n ? v : null);
      const out = { src: u.src === 'panel' ? 'panel' : 'page', t: Number.isFinite(u.t) ? u.t : 0,
        company: str(u.company, 80), aircraftId: str(u.aircraftId, 80), dest: str(u.dest, 16), tab: str(u.tab, 24), sub: str(u.sub, 24), checks: {}, values: {} };
      if (u._initial) out._initial = true;
      CHECKS.forEach((id) => { if (u.checks && typeof u.checks[id] === 'boolean') out.checks[id] = u.checks[id]; });
      VALUES.forEach((id) => { if (u.values && typeof u.values[id] === 'string' && u.values[id].length <= 40) out.values[id] = u.values[id]; });
      return out;
    }
    function onRemote(u, initial) {
      if (!u || typeof u !== 'object' || Array.isArray(u)) return;
      u = cleanUi(u);
      if (u.src === PRO_MODE) return;
      if (initial && Date.now() - (u.t || 0) > FRESH_MS) return;
      pending = initial ? Object.assign({ _initial: true }, u) : u;
    }
    // receive the other view's picks (live) and the stored picks at startup
    if (PRO_MODE === 'panel') {
      try {
        chrome.storage.local.get('proUi', (r) => onRemote(r && r.proUi, true));
        chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.proUi) onRemote(ch.proUi.newValue, false); });
      } catch (e) { /* ignore */ }
    } else {
      window.addEventListener('message', (ev) => {
        if (ev.source !== window || !ev.data || ev.data.__pilopsPro !== 'ui') return;
        onRemote(ev.data.ui, !!ev.data.initial);
      });
      window.postMessage({ __pilopsPro: 'uiGet' }, window.location.origin);
    }
    setInterval(() => {
      if (pending) { tryApply(); return; }
      if (applying || !$('plo-tab-single') || !state.aircraftOptions.length) return;
      const u = snapshot(), k = keyOf(u);
      if (k !== lastKey) { lastKey = k; save(u); }
    }, 700);
    return { snapshot };
  })();


  /* ======================================================================
   * BETA HOOKS (0.1.0): beta.js (loaded after this file) owns airline rules, the admin screens and the server link.
   * Everything here is a thin, safe call: when beta.js is missing, the planner behaves exactly like the stable version.
   * ==================================================================== */
  const betaApi = () => win.PROFP_BETA || null;
  async function betaGate(kind) { const b = betaApi(); if (!b || !b.gate) return true; try { return await b.gate(kind); } catch (e) { console.warn('[PRO Flight Planner] rules check failed:', e && e.message); return true; } }
  function betaFreeBlocked() { const b = betaApi(); try { return !!(b && b.freeBlocked && b.freeBlocked()); } catch (e) { return false; } }
  function betaFilterGraph(g) { const b = betaApi(); try { return b && b.filterGraph ? b.filterGraph(g) : g; } catch (e) { return g; } }
  function betaRouteChosen() { const b = betaApi(); try { return b && b.routeChosen ? b.routeChosen() : null; } catch (e) { return null; } }
  function betaRecord() { const b = betaApi(); try { if (b && b.record) b.record(); } catch (e) { /* never block a load */ } }
  async function betaGateWinner(dest) { const b = betaApi(); try { return b && b.gateWinner ? await b.gateWinner(dest) : true; } catch (e) { return true; } }
  function betaWire() { const b = betaApi(); try { if (b && b.wire) b.wire(); } catch (e) { console.warn('[PRO Flight Planner] beta wiring failed:', e && e.message); } }
  win.PROFP_HOST = {
    checkBlock, logEvent, PRO_MODE, state, Api, escHtml, setStatus, fmtNum, fmtMoney, aircraftClassOf, switchTab, switchRouteSubmode, syncBar, setSeg,
    apiGet: (path, params) => api('GET', path, { params }), token: () => bearerToken, fid: (id) => document.getElementById(id), refreshTiles,
    currentAircraft: () => { const e = document.getElementById('plo-aircraft'); return e && e.value !== '' ? state.aircraftOptions[e.value] || null : null; },
    destination: () => (document.getElementById('plo-destination') || {}).value || '',
    // Pilops routes of a company as plain legs: [{ code:'TNE1101', from, to }] (cached 5 minutes, shared with the destination marks)
    routes: async (companyId) => {
      const cache = state.routeCache || (state.routeCache = {});
      let hit = cache[companyId];
      if (!hit || Date.now() - hit.at > 5 * 60 * 1000) { hit = { at: Date.now(), routes: await Api.listRoutes(companyId) }; cache[companyId] = hit; }
      return (Array.isArray(hit.routes) ? hit.routes : []).map((r) => ({ code: String(r.icao || ''), from: String((r.origin && r.origin.locationIcao) || '').toUpperCase(), to: String((r.destination && r.destination.locationIcao) || '').toUpperCase() })).filter((r) => r.code && r.from && r.to);
    },
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', buildPanel);
  } else {
    buildPanel();
  }
})();
