## 0.4.0-beta.1
- Tabs (Single Load, Route Planner, Current Flight) are now a bottom nav, same style as Admin. Settings and Admin stay at the top.
- Action bar sits above the nav and never scrolls. One stage at a time: Find Best Load -> Fuel Plane and Load Cargo (or Only Load Cargo) -> Go Back + SimBrief. Route Planner: Plan Route -> Fuel Plane and Load Cargo -> Go Back + SimBrief.
- "Plan again" link in the results brings the search button back. Changing a setting does the same.
- Route Planner SimBrief button ("SimBrief (first leg)") sends the first leg only.
- Removed the "Planned fuel: ... onboard + ... to add" status line. The "This slider can only add fuel" note is now inside the Suggested fuel box.
- Current Flight view: "Cargo On Board" list (passengers, cargo, fuel) and "Pay for this flight is estimated P$ ...".
- Destination legend (star, arrow, route badge) sits on one row when there is room and stacks when narrow. Cargo On Board list shows real bullets.
- Beta badge: wraps under the title in a narrow floating window instead of being cut off; now also shown in the side panel header.
- First launch: a privacy notice explains the sign-in token goes to the server, is not stored and is not logged. The pilot must press "I Understand, Continue". Nothing is sent to the server before that. Settings has a "Privacy notice" link.
- Problem log: the last 100 actions (aircraft picked, searches, loads, plans, errors, jobs Pilops refused) are kept in the browser. Settings has Copy log and Clear log. No token, names or job ids.
- Tiles are the same height with centred text. Cargo room tile shows "N / M seats free".

## 0.3.19-beta.1
- Current Flight tab: Airline and Aircraft selectors hidden.
- "Company" label is now "Airline".
- Removed the "Flight ready at ... Weight room ... Seats free" line.
- Cargo room tile label shows its unit (lbs or kg), like the Fuel tile.

## 0.3.18-beta.1
- New Settings page (header button): kg display switch (display only, Pilops stays lbs), fuel margin slider 0-50% (default 20%), Toasty View, Reset to defaults. Saved in this browser.
- Fuel card merged: one "Fuel for this flight" card, slider starts at the suggestion, message ends with "Includes your N% margin. Change it in Settings" (link). Checkbox for adding fuel kept.
- Admin button: gold border, no red count. Admin tab "Settings" renamed "Airline".
- Not built: "Leave out jobs that expire before I arrive".

## 0.2.1-beta.1
- Airline server address is FIXED in the extension: https://profp.roadrookie.com (no setting, no custom server). Settings shows "Test connection".
- Server zip with Docker files added (profp-server-docker.zip).

# Changelog (beta branch)

Versioning: 0.x.y-beta.N until a full release is approved.

## 0.2.0-beta.1
Beta 1 feature merge (stable 2.16.1 is NOT changed).
- Pilot screen: Pilot B layout (pinned card, segmented sections, bottom bar), Route dropdown on Company Route Planner, narrow-width fix.
- Rules engine (src/rules.js, local JSON): route rules with Suggest/Warn/Require, Circuit stop order, class suggestions, "Before you continue" window (Find Best Load and Plan Route), override recorded on Fuel Plane and Load Cargo.
- Free Route block per plane class; flights set up outside the tool logged as "Outside tool".
- Admin screens (Routes, Team, Reports, Settings), CSV and JSON export/import, local mode without a server.
- Airline server (server/): Node + SQLite, token passthrough login, rules, managers, reports, 30-day purge, Docker files.
- Props "Large" cut-off changed from 5 to 4 pax (approved splits).
- Tests: units 28, bridge 13, rules 23, server 29, beta e2e 16 (mock Pilops). NOT tested live.

## 0.1.0-beta.1 (2026-12-15)
- Branch created from stable 2.16.1. Code is identical; only the name ("PRO Flight Planner Beta"), version and zip name changed.
- Stable is not touched. Do not copy changes back without the maintainer asking.
- Tests copied and passing (units 28, bridge 13).

## Server hardening (no extension change, still 0.2.1-beta.1)
Rate limits, health check tests the database, hostile-input tests, SECURITY.md.

## 0.2.2-beta.1
- Pinned plane/destination card is taller (max 56% of the panel height, was 42%). While the Aircraft or Destination list is open, it can use up to 88%, and the list is up to 340 px tall, so it is no longer cut off.
- Colour swatches in the route editor are now fixed 28x28 round buttons (were squeezed into ovals).
- Team list: reads the pilot list from any array in the Pilops answer, and finds id and name inside a nested user object. If Pilops still sends nothing usable, the screen says which keys it received. Real Pilops shape still UNVERIFIED.

## 0.2.3-beta.1
- Settings: no server name. Green "Securely connected" badge. Text "Seeing you as admin of X airline." (bulleted list when several airlines; same for manager). Signs in to each of the pilot's airlines to find the roles.
- Settings cards no longer run off the right edge (box-sizing).

## 0.2.4-beta.1
- Open Aircraft/Destination lists now float over the screen below (were cut off by the pinned card).
- Team: if Pilops sends entries without a user id, the screen shows the entry keys, so the real field names can be mapped.

## 0.2.5-beta.1
- Status line under the pilot card says how many destinations Pilops listed (and the answer keys), to debug the short Single Load list.

## 0.2.6-beta.1
- Single Load destinations: airline-route destinations first, then the rest; each group shortest distance first.
- Team list: Pilops sends the user id as a plain string in `user` (also nickname, userRole, companyId). Now read correctly.
- Removed the "Pilops listed N destinations" status line (kept as a console message only).

## 0.3.0-beta.1
- New route type **Network (by legs)**. Routes (Circuit, Network, Multi-Path) are now built from Pilops routes picked from a list; the chosen one is added next. Rules JSON: `legs:[{code,from,to}]`, `dir:'net'`; old stop-only rules still work.
- Pattern suggestion: routes whose code differs only in the last two digits (TNE1101, TNE1151 ...) are offered as a group ("Add all"), or as chips when the route has no legs yet.
- Allowed next stops = listed legs that leave the airport the plane is at (shortcuts like KLIT -> KSFB are fine). Off-route destination gets the route-enforcement message (also for a destination picked by hand).
- Single Load with destination "Any": the search compares everything as before; if the WINNER is off-route or the wrong class, the "Before you continue" window shows. Cancel stops the search.
- Route Planner on a chosen route uses only the listed legs.
- Tests: rules 30, e2e-beta 28.

## 0.3.1-beta.1
- Route Planner "Route" dropdown now floats over the screen below (same fix as Aircraft and Destination).
- Destination list shows the badge of every airline route (rules) that has a leg from here to that airport. These count as "airline destinations" for the sort order.

## 0.3.2-beta.1
- Rules: an airport on several airline routes. evaluate() now checks EVERY route at the airport, not the first.
  - Leg on one or more routes: no message if any of them suggests the plane's class. If none does: one message naming all those routes, listing the union of suggested classes, at the most lenient level among them.
  - Leg on no route (off-route): one message naming the enforcing routes (Circuit/Network), allowed next stops of all of them, at the lowest route-enforcement level. Multi-Path routes do not enforce order.
- Tests: rules 36.

## 0.3.3-beta.1
- Build number shown in the panel header (BETA 0.3.3 b1) so testers can quote it. No other change.
- Server: optional LOG_IP=1 logs client IP per request (default in compose for now).

## 0.3.4-beta.1
- Publish now checks the server's answer. If the server drops route legs or the Network type (old server rules.js), the admin sees "The airline server is out of date" and nothing is shown as saved.
- Server: /v1/health says `legs:true` when its rules.js supports legs. Test added (server 37).

## 0.3.5-beta.1
- After a load is applied (Single Load and Route Planner first leg): the search button is replaced by a red **Go Back** and **Generate SimBrief Flightplan**, both locked in the bottom bar. Go Back returns to the search button. Switching tab or plane also resets it.
- New Applied message (bigger text): fuel line (white) when fuel was bought, "Cargo Loaded Successfully!" (green), jobs / lbs / % loaded / airport (white), "You can now start your flight in MSFS, fly safe!" The old "Finish fuel/confirm in the Pilops app" line is gone. SimBrief notes no longer erase it.

## 0.3.6-beta.1
- Switching planes while another flight has cargo loaded: the browser confirm() is replaced by a modal ("Cancel your flight?") with a red warning, a tick "I am not flying this flight right now", and a dimmed "Cancel flight and switch" button.
- A flight that has STARTED (startedAt set, or status says started/in progress/flying) is never cancelled by the tool: the switch is refused with a message. The empty-flight auto-release also skips started flights. The "started" field is NOT verified on the live API.

## 0.3.7-beta.1
- Blocked mode: while the pilot has a STARTED flight (checked at start, on plane change and every 45 s), only the Current Flight tab is shown (full width, with the current cargo) and a red **Cancel Flight** button is locked to the bottom bar. Cancel Flight opens the modal; the pilot must tick "I understand and want to cancel this started flight" before the red button works. After the cancel the normal tabs return.
- Admin stays available in blocked mode (it never touches flights). It finds the airline from the blocked flight's plane.
- "Started" detection (startedAt / status) is NOT verified on the live API.

## 0.3.8-beta.1
- Current Flight (blocked view and tab): the "Cargo Loaded Successfully" message is cleared. The space shows "Flight started: <local date and time>" from Pilops' startedAt (nothing if Pilops gives no start time).

## 0.3.17-beta.1
- Removed the status line "Done in ... ms (... paths explored). Best: ...".
- Removed the pilot ids from Settings ("Signed in as <name>" stays) and from the Team rows.
- The fuel hint "Find Best Load uses this fuel level..." is now a tooltip on the "Add this fuel automatically" box (Single Load and Route Planner).
- "Pilops" in "This slider can only add fuel..." links to https://pilops.com/en/app/newflight (new tab).
- Settings page mock-up made (nothing built yet): kg switch, fuel margin slider, Cargo type and other options moved there.

## 0.3.16-beta.1
- SERVER FIX (redeploy needed): a manager chosen in Team was saved under the pilot-list id (auth0|...), but login reported another id from /user, so the manager still showed "member". Login now also looks up the pilot-list id (by nickname, and any auth0| value in /user) and accepts a manager entry under any of them.
- Admin button no longer disappears after you look at an airline where you are only a member: it stays when you are staff in ANY airline, and Admin forgets the airline picked in the picker when you close it.

## 0.3.15-beta.1
- A pilot whose cached airline role was "member" is checked again when Admin or Settings open (every 20 s at most). Before, the role stayed cached for up to 1 hour, so a new manager still saw "member".
- Diagnostics for role problems: Settings shows "Signed in as <name> (id ...)" and each Team row shows the pilot id. The ids must match for a manager to be recognised.

## 0.3.14-beta.1
- Admin screen: the map from Current Flight no longer shows through it (map layers are boxed in).
- Admin airline picker lists EVERY airline the pilot is signed in to (with role, or "no connection" and the reason), not only staff airlines. Admin opens on the airline chosen in the Single Load company box when you are staff there.

## 0.3.13-beta.1
- New "Cargo type" field: All / Passengers only / Cargo only. One setting, shown in Single Load > Options and in Route Planner; both views mirror each other. Applies to Single Load, Route Planner and Free Route job lists. Jobs already on the flight are not touched.

## 0.3.12-beta.1
- Route Planner: new box "Prefer hopping". Ticked = if the company has routes A->B and B->C, the direct A->C route is not used, so plans go through B. Unticked = as before. "Next stop only" is unchanged and works together with it. The box is remembered between floating and side panel.

## 0.3.11-beta.1
- After Load Cargo, the tool asks Pilops what the flight really holds. The success message now counts only the jobs Pilops kept, and says which job(s) Pilops did not keep. Before, it counted every job it sent (found with a P180: 290 lbs of Executive passengers were reported but not on the flight, so room looked full).

## 0.3.10-beta.1
- Admin now picks its own airline. Before, it followed the selected plane, so a pilot who is admin of one airline and manager of another could miss the manager role. Several staff airlines = an "Airline" picker at the top of Admin.
- Publish is locked in a bar at the bottom (above Delete this route in the route editor, just above the nav).
- Choosing options in Admin no longer scrolls back to the top.

## 0.3.9-beta.1
- Floating window is resizable: drag the bottom-right corner (grows right/down) or the bottom-left corner (grows left/down). Min 320x360, max the browser window. Size is remembered; double-click a corner to reset. Not in the side panel (it follows the browser). Test: tests/e2e-floating.js (8 checks, mock page).
