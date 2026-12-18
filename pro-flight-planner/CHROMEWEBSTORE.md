# Chrome Web Store listing: PRO Flight Planner 1.0.0

Copy each block into the matching field in the Chrome Web Store dashboard. Keep this file in step with the extension (manifest, permissions, privacy). Build the store zip with `python3 build.py --release` (gives `pro-flight-planner-1.0.0.zip`).

Not live-tested on real Pilops yet. Do the live test (release checklist, Phase 3) before you submit.

## Basics
- Name: PRO Flight Planner
- Version: 1.0.0
- Category: Games
- Language: English
- Distribution: Unlisted first (only people with the link can install). Public later.
- License: AGPL-3.0
- Source code: https://github.com/roadrookie/pilops-route-optimizer (folder `pro-flight-planner/`)
- Support URL: https://github.com/roadrookie/pilops-route-optimizer/issues
- Privacy policy URL: https://github.com/roadrookie/pilops-route-optimizer/blob/main/pro-flight-planner/PRIVACY.md
- Single purpose: Helps Pilops players choose the best cargo and passenger loads and plan routes on pilops.com.

## Short description (max 132 characters)
Best-load optimizer and route planner for Pilops. Pick the most profitable cargo and passengers, plan routes, follow airline rules.

## Detailed description
PRO Flight Planner adds a load optimizer and a route planner to pilops.com. Use it as a floating panel on the site or in Chrome's side panel.

FIND THE BEST LOAD
- Pick a plane and a destination. An exact solver picks the most valuable jobs that fit your plane's weight and seats, after fuel.
- A fuel suggestion with a margin you choose in Settings (default 20%).
- "Fuel Plane and Load Cargo" adds the fuel, loads the cargo, and checks the plane stays at or under 100%. You press the button; nothing is bought before that.

PLAN ROUTES
- Route Planner for your airline's routes: it finds the best multi-stop plan and shows every stop, the load and the fuel.
- Free Route planner for flights outside company routes.
- Fuel and flight time estimates come from your own flight history. If you have no history for a plane, the tool says it is an estimate.

SEE WHERE TO FLY NEXT
- Plane class markers (Props, Turboprops, Jets, Airliners).
- Destination list markers: a star for a suggested next stop, an arrow for the next stop on a one-way route, a return arrow for where you came from, and airline route badges.

AIRLINE RULES (OPTIONAL)
- Airline admins and managers can set which plane class suits each route, and publish the rules to their pilots.
- Pilots see a clear "Before you continue" message. An airline can choose to only suggest, to warn, or to require a choice.
- Rules apply to members of that airline only.

OTHER
- Show weights in kg or lbs (display only; Pilops always uses lbs).
- A local problem log you can copy into a bug report. It has no sign-in token, no names and no job ids.
- SimBrief hand-off.

PRIVACY
- The tool uses your Pilops sign-in from the page. It sends that sign-in to the airline server once, at login, only to confirm who you are. The server does not store it and does not log it. A notice explains this on first launch and you must accept it first.
- Free and open source (AGPL-3.0). The extension and the server code are public.

PRO Flight Planner is not affiliated with Pilops.

## Permission justifications (Privacy practices tab)
- `storage`: remembers your settings and picks, caches the public airport list for 30 days, and keeps the sign-in in memory-only session storage for the side panel.
- `sidePanel`: lets you use the tool in Chrome's side panel.
- Host `https://pilops.com/*` (content scripts): adds the panel to the Pilops site.
- Host `https://apiv2.pilops.com/*`: reads your Pilops aircraft, jobs and routes. Only when you press the load button, it adds fuel and loads cargo on your flight.
- Host `https://raw.githubusercontent.com/*`: downloads the public airport list (city and coordinates).
- Remote code: none. All scripts are packaged in the extension.

## Remote server (explain in the dashboard)
The extension talks to one fixed server, https://profp.roadrookie.com, only through its background worker and only on `/v1/` paths. It is run only by the developer. It is used for airline rules, the manager list and override reports. See the privacy policy for what it stores.

## Data collected (Privacy practices tab)
- Authentication information: the Pilops sign-in token. Sent once to the airline server at login, to confirm who you are. Not stored and not logged on the server.
- Website content: your Pilops game data (aircraft, jobs, routes). Processed in your browser.
- Personally identifiable information: the airline server keeps the pilot's Pilops name and user id on override reports for 30 days, and the Pilops id and name of managers. Check this against `PRIVACY.md` before you answer the dashboard question.
- Certify: no sale of data, no use or transfer for unrelated purposes, no use for creditworthiness or lending.

## Test instructions (Test instructions tab)
Reviewers cannot sign in to Pilops, which is a separate game website. Use this text, and add a test account if Pilops gives you one:

"PRO Flight Planner works only on pilops.com after you sign in to a Pilops account. We cannot give a Pilops login. If you have no Pilops account, please review the screenshots, which show every main screen. The extension adds a panel to pilops.com and a side panel. On first launch it shows a privacy notice with one button, I Understand, Continue. The extension calls only apiv2.pilops.com, raw.githubusercontent.com (airport list) and https://profp.roadrookie.com (airline rules). The source code is public: https://github.com/roadrookie/pilops-route-optimizer"

## Store assets
- Icon 128x128: `src/icons/icon128.png` (inside the zip).
- Screenshots 1280x800: five files, `01-find-best-load.png`, `02-route-planner.png`, `03-destinations.png`, `04-airline-rules.png`, `05-admin.png`. They use made-up sample data.
- Small promo tile 440x280: optional, not made.

## Open items for the owner
- Developer account is a non-trader account (EEA declaration).
- Written OK from Pilops on the name and API use: asked, no answer yet.
- Live test on real Pilops before you submit.
- Release 1.0.0 on GitHub with the zip attached.
