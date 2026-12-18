# Chrome Web Store listing: PRO Flight Planner (BETA branch)

Status: BETA branch, NOT for the store yet. Forked from stable 2.16.1 on 2026-12-15. Stable lives with the PRO Agent in ../pro-flight-planner/ and is not changed from here. Store listing text below is copied from stable and will be reworked at release. Keep this file in step with the extension (manifest, permissions, privacy).

## Basics
- Name: PRO Flight Planner Beta (becomes PRO Flight Planner at release)
- Version: 0.1.0 (manifest `version`), shown as 0.1.0-beta.1 (`version_name`). Bump for every build handed over.
- Category: Games (alternative: Productivity)
- Language: English
- Package: `pro-flight-planner-beta-<version_name>.zip` (built by `python3 build.py`)
- License: AGPL-3.0 (source: GitHub repository, link to add)
- Single purpose: helps Pilops players choose the best cargo and passenger loads and plan routes on pilops.com.

## Short description (max 132 characters)
Best-load optimizer and route planner for Pilops: pick the most profitable cargo and passengers, plan routes, view maps.

## Detailed description
PRO Flight Planner adds a load optimizer and route planner to pilops.com. Use it as a floating panel or in Chrome's side panel.

- Find Best Load: an exact solver picks the most valuable jobs that fit your plane's weight and seats, after fuel.
- Planned fuel: set the fuel level you want, see the best load for it, then "Fuel Plane and Load Cargo" adds the fuel and loads the cargo, checking the plane stays at or under 100%.
- Route Planner for company routes and a Free Route planner, using fuel and time models fitted from your own flight history.
- Aircraft class markers and next-stop markers on the destination list.
- Street and satellite maps of your load and route.

Free and open source (AGPL-3.0). Not affiliated with Pilops.

## Permission justifications
- `storage`: remembers your display mode and picks, caches the public airport list for 30 days, and keeps the sign-in token in memory-only session storage for the side panel.
- `sidePanel`: lets you use the tool in Chrome's side panel.
- Host `https://pilops.com/*` (content scripts): adds the panel to the Pilops site.
- Host `https://apiv2.pilops.com/*`: reads your Pilops aircraft, jobs and routes, and (only on your confirmed click) adds fuel and loads cargo on your flight.
- Host `https://raw.githubusercontent.com/*`: downloads the public airport list (city, coordinates).
- No remote code. All scripts are packaged in the extension.

## Privacy practices (dashboard answers)
- Collects: authentication information (the Pilops sign-in token), used only to call Pilops; website content (your Pilops game data), processed locally.
- Does not sell data, use it for unrelated purposes, or use it for creditworthiness or lending.
- Privacy policy: `PRIVACY.md` (host the text at a public URL, for example the GitHub repository, and enter that URL).

## Store assets still needed
- Icon 128x128 (generated placeholder in the build: replace with real artwork).
- At least 1 screenshot, 1280x800 or 640x400. Promo tile 440x280 (small) is optional but recommended.
- Support/contact URL (GitHub issues) and the repository link.

## Open items for the owner
- Developer account and its one-time registration fee.
- Confirm the name "PRO Flight Planner" is acceptable to Pilops and not misleading (Pilops says it is aware).
- Replace the generated icon.
- Real GitHub URL in README, PRIVACY and this file.
- The extension reads the sign-in token from the page's own requests. Reviewers may ask about this: answer in the permission/privacy notes above.

## Beta 1 (0.2.0-beta.1) notes
- BETA: not for the store. Adds airline rules, admin screens, and an optional airline server.
- Permission use: the service worker calls only the fixed airline server https://profp.roadrookie.com, /v1/ paths only.
- Privacy: the Pilops token goes to the airline server once, at sign-in. See PRIVACY.md.
