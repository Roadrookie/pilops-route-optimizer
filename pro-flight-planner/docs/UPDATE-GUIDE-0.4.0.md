# PRO Flight Planner BETA: what is new

**Build 0.4.0-beta.1** for beta testers. This guide shows what is different from the stable tool.

> This is a beta. Things can break. Nothing here has been checked on the live Pilops site by the builder. Your tests are the live check.

## 1. Read this first

- **Find Best Load** and **Plan Route** cost nothing. They only search.
- **Fuel Plane and Load Cargo** buys fuel and loads jobs. It spends P$. Start with a small test flight.
- You cannot run the stable tool and the beta at the same time. Turn one off.
- The panel header shows the build number, for example `BETA 0.4.0 b1`. Put it in every report.

## 2. Install or update

1. Unzip the new file. Put the folder where it will stay.
2. Open `chrome://extensions`. Turn on **Developer mode**.
3. First time: press **Load unpacked** and pick the folder. Update: press **Reload** on the extension.
4. Open pilops.com and sign in. Click around once so the tool can see your sign-in.
5. Press the **PRO Flight Planner** button. Check the build number in the header.

## 3. What is new

### New layout

| What | How it works |
|---|---|
| **Bottom nav** | Single Load, Route Planner and Current Flight are tabs at the very bottom, like Admin. |
| **Top bar** | Title, **Settings**, and **Admin** (gold button). |
| **Action bar** | One big button above the nav. It never scrolls away. |
| **One stage at a time** | The bar shows only the next step. Single Load: Find Best Load, then Fuel Plane and Load Cargo, then Go Back + SimBrief. Route Planner: Plan Route, then Fuel Plane and Load Cargo, then Go Back + SimBrief. |
| **Plan again** | Each result has a "Plan again" link. Changing any setting also brings the search button back. |
| **Tiles** | Flight time, Fuel and Cargo room. Cargo room also shows seats free. |
| **Airline** | The old "Company" selector is now called **Airline**. |
| **Current Flight tab** | No Airline or Aircraft selectors. It shows **Cargo On Board** (passengers, cargo, fuel) and the estimated pay. |
| **Beta badge** | Shows in the floating panel and in the side panel. It moves under the title when the panel is narrow. |

### Settings page (press ⚙ Settings)

- **Weights in kg.** Tick the box to see kg instead of lbs. This only changes what you see. Pilops still uses lbs.
- **Fuel margin.** A slider from 0% to 50%. Default is 20%. It adds fuel on top of the estimate for taxi, route changes and weather.
- **Toasty View.** Moved here from the search page.
- **Reset to defaults.** Puts all three back.
- Your choices are saved in your browser only.

### Fuel card

- One card: **Fuel for this flight**.
- The slider starts at the **Suggested fuel**. It follows the suggestion until you move it.
- The slider can only add fuel. You cannot go below the fuel on board.
- The suggestion box says which margin it used. The word **Settings** in it opens the Settings page.
- The box **Add this fuel automatically when I press Fuel Plane and Load Cargo** is still there.

### Planning

- **Cargo type** (Options tab): All, Passengers only, or Cargo only.
- **Prefer hopping** (Route Planner): drops a direct leg when you can fly it as two shorter legs. Example: A to B to C instead of A to C.
- **Next stop only** is still there.
- **Route dropdown** in Company Routes: pick one airline route, a pattern like TNE11, or a network of legs.
- **SimBrief (first leg)** in Route Planner sends the first leg only.
- **Destination list:** sorted by distance. Airline routes come first, with their badges. The legend (star, arrow, route badge) sits on one row when there is room.
- **Job check after loading.** The tool reads the flight again after it loads jobs. The message counts only the jobs Pilops kept. It names any job Pilops refused.

### Airline rules and Admin

These need an airline that uses the tool.

- **Rule window.** Before a search, a "Before you continue" window can show. Warn and Suggest levels say what the airline wants. A Require level asks you to tick "Continue anyway".
- **Free Route off.** Your airline can switch Free Route off for some plane classes.
- **Admin button (gold).** Admins and managers see it. Tabs: Routes, Team, Reports, **Airline**.
- **Several airlines.** If you are staff in more than one airline, Admin shows a picker.
- **Publish.** The Publish button sits in a bar above the nav.
- **Reports.** The airline sees when a pilot continued past a Require rule, or set up a flight outside the tool.
- **Server.** The tool talks to one airline server: profp.roadrookie.com. It receives your sign-in token once, to check your airline. It does not store the token.

## 4. Please try this

1. Open Settings. Switch to kg. Look at Fuel, Cargo room, the job list and the messages. Check that **every** weight shows kg. Switch back.
2. Move the margin slider. Check that the Suggested fuel changes.
3. Pick a plane and a destination. Press Find Best Load. Check that the bar shows only Fuel Plane and Load Cargo. Press **Plan again**.
4. Load a small flight. Check that Go Back and SimBrief show. Check Pilops has the same jobs.
5. Open Route Planner. Plan a route. Press Fuel Plane and Load Cargo. Press **SimBrief (first leg)**. Check it uses the first leg.
6. Try **Prefer hopping** with a route that has a direct leg and a two-hop option.
7. Open Current Flight. Check the Cargo On Board list and the pay line. Check the numbers against Pilops.
8. Make the window small. Check that the nav stays at the bottom and the beta badge is not cut off.
9. Admins: open Admin. Check the Airline tab, the picker, and Publish.

## 5. Known gaps

- **Executives passenger jobs.** On some planes (for example a P180) Pilops refuses an Executives job when you load it. The tool does not know the rule yet. It will list the refused job after loading.
- **"Leave out jobs that expire before I arrive"** is not built yet.
- **kg display** works by converting text. It may miss a spot. Report any weight that still shows lbs.
- Single Load with **Allow Multi-Stop Search** and destination **Any** is not checked against airline rules.
- Airline rules guide pilots. Pilops does not enforce them.
- The planner is not tested with every aircraft type.

## 6. How to report a problem

Send these four things:

1. The build number from the header.
2. What you pressed.
3. What you expected.
4. What happened. Add a screenshot.

If the panel shows a red or yellow message, copy its words.
