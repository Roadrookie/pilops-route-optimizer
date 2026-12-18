# PRO Flight Planner: Privacy Policy

Last updated: 2026-12-12

PRO Flight Planner is a free, open source (AGPL-3.0) Chrome extension for the flight sim career site Pilops (pilops.com). It is not made by Pilops.

## What the extension does with your data
- **Sign-in token.** The extension reads the Pilops sign-in token from the requests that pilops.com itself makes, and uses it only to call `https://apiv2.pilops.com` (the same calls the Pilops site makes) on your behalf. The token is kept in memory while the page is open and handed to the side panel through Chrome's session storage, which is memory only and cleared when Chrome closes. It is never written to disk or logged. It is not sent anywhere else, with one beta exception: the token is sent once to the airline server at https://profp.roadrookie.com, when you sign in, so the server can check with Pilops that you are a member of the company. The server does not store it. The server then gives the extension its own short session token (kept for 1 hour).
- **Your Pilops data** (aircraft, jobs, routes, flight history) is fetched from Pilops, processed on your computer, and shown to you. It is not sent to the developer or to any third party, except the airline-server items listed below.
- **Settings and picks** (selected aircraft, destination, options, display mode) are stored in `chrome.storage.local` on your computer so the floating panel and side panel can match.
- **Airport list.** A public airport list (city, state, coordinates) is downloaded from `raw.githubusercontent.com` (GitHub) and cached in the extension's storage for 30 days. No personal data is sent with this request.
- **Map tiles.** When you view a map, your browser loads map images from the tile providers (Esri ArcGIS, OpenStreetMap). They see your IP address and the map area, like any web map.
- **SimBrief.** Only when you click "Generate SimBrief Flightplan" does the extension open a SimBrief page with the flight details in the link.

## What it does not do
No analytics, no tracking, no advertising, no remote code. Nothing is sold or shared. The extension has no accounts of its own: it uses your Pilops sign-in.

## Actions that change your Pilops account
The extension can add fuel (costs in-game money) and load or remove jobs on your current flight, but only when you press "Fuel Plane and Load Cargo" (or "Only Load Cargo") in Single Load or Route Planner. The button says what it will do. The result message shows the fuel cost afterwards.

## The airline server (beta and release)
The extension talks to one server, `https://profp.roadrookie.com`, which is run only by the developer. Its code is public in this repository (`server/`), so you can check what it does.
- **Sign-in token.** Sent once, when you sign in to the server (`POST /v1/login`), and only after you press "I Understand, Continue" in the first-launch notice. The server uses it for two read-only calls to Pilops (who you are, which airline you belong to and your role). It then drops it. It is **not stored** and **not logged**.
- **Session.** The server gives the extension a short-lived session code. It is kept in your browser, not in a database.
- **What the server stores:** (1) each airline's route rules, as published by that airline's admins; (2) the list of managers an airline admin named (Pilops user id and name); (3) override reports: when a pilot continued past a "Require" rule, or set up a flight outside the tool. A report holds the pilot's name and Pilops user id, the time, plane, plane class, route, a short text and the flight id. Reports are deleted after 30 days.
- **Who can see it:** admins and managers of that airline see their own airline's reports and team. Pilops members of the airline get the rules for their own airline.
- **Logs.** The server writes no request logs by default. An optional IP log exists for fixing abuse. It is off unless the developer turns it on, and it never contains the token.
- **Not collected:** no analytics, no advertising, no sale or sharing of data.
- **Your choice:** if you do not accept the first-launch notice, nothing is sent to the server.

## Contact
Questions: open an issue in the project's GitHub repository (link to be added when it is published). The developer runs the server and answers for it.


## Problem log (beta)
The beta keeps the last 100 actions in your browser (chrome.storage.local). It holds airport codes, aircraft type, job counts, weights and error text. It does not hold your sign-in token, your name or job ids. It never leaves your computer unless you press Copy log and paste it yourself. Settings has Clear log.

## First-launch notice (beta)
The tool shows a notice before it sends your Pilops sign-in token to the airline server for the first time. You must press "I Understand, Continue".
