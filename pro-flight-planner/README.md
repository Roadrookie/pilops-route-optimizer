# PRO Flight Planner

A free, open source Chrome extension for [Pilops](https://pilops.com): find the best cargo and passenger load for a plane, plan multi-stop company routes, and see maps. Runs as a floating panel on pilops.com or in Chrome's side panel.

Not affiliated with Pilops. Licensed under the GNU AGPL v3 (see `LICENSE`).

## Features
- Find Best Load: an exact knapsack solver (weight and seats) picks the most valuable load that fits, after fuel.
- Planned fuel: the fuel slider stores a plan when it stops moving (live fuel + fuel to add). Nothing is bought until "Fuel Plane and Load Cargo", which adds the fuel, loads the cargo and checks the plane is at or under 100%.
- Route Planner (company routes only) and Free Route planner, with fuel and time estimates from your own flight history.
- Aircraft class dots (Props, Turboprops, Jets, Airliners; filled = large, ring = small).
- Destination markers: suggested next (star), next stop on a one-way route (arrow), where you just came from (return arrow).
- Maps with street and satellite views.

## Hosted server, and why the code is public
Airline rules and the admin screens need a server. There is one live server, `https://profp.roadrookie.com`, run only by the maintainer. Its address is fixed in the extension. The server code is public in `server/` so anyone can check the claim that matters most: the Pilops sign-in token is used once to check who you are, then dropped. It is not stored and not logged. See `PRIVACY.md` for everything the server keeps.

You may run your own copy of the server for your own airline (see `server/README.md`). The extension has no setting for another address, so a fork must change the address in `src/background.js` and `src/beta.js` and use its own name.

## Name
The code is AGPL-3.0. The name "PRO Flight Planner" and the server address are not part of that license. Please use another name for a fork. Secrets (the server signing key, the database) are never in this repository; the server reads them from its data folder or the environment.

## Build
`python3 build.py` builds `ext/` (load unpacked at chrome://extensions) and `pro-flight-planner-beta-<version>.zip`. Needs Python 3 and Chrome 116+. Sources are in `src/` and `vendor/`.

## Tests
Run from this folder: `node tests/test-units.js`, `test-bridge.js`, `test-rules.js`, `test-server.js` (Node 22), `node tests/legacy/*.js`, and the browser tests `tests/e2e-beta.js` and `tests/e2e-floating.js` (need playwright and Google Chrome; they use a mocked Pilops API and never the real one). Nothing here has been tested against live Pilops yet.

## Third-party
Leaflet 1.9.4 (BSD-2-Clause) is bundled in `vendor/leaflet/`.
