# Security checklist - PRO Flight Planner

## Before EVERY release (about 15 minutes)
- [ ] `node tests/test-server.js`, `test-rules.js`, `test-units.js`, `test-bridge.js`, `e2e-beta.js` all pass.
- [ ] `ext/manifest.json`: permissions and host list are the same as last release, or each new one is explained in CHROMEWEBSTORE.md.
- [ ] Extension only talks to: pilops.com, apiv2.pilops.com, https://profp.roadrookie.com (+ the airport list host). Search the code: `grep -rn "https://" src | grep -v comment`.
- [ ] No token is logged: `grep -rn "console.*[Tt]oken" src server` shows nothing.
- [ ] `PRIVACY.md` matches what the code does.
- [ ] Zip built from a clean `python3 build.py`. Version bumped.
- [ ] Source tagged on GitHub with the same version.
- [ ] Chrome developer account has 2-step sign-in ON.

## Server (monthly, and after any change)
- [ ] Rebuild image to get the newest Node patch: `docker compose build --pull && docker compose up -d`.
- [ ] Only Pangolin reaches port 8080. TLS only.
- [ ] the `profp-data` Docker volume is backed up nightly. Restore tested once.
- [ ] Logs hold no Pilops token and no session token.
- [ ] Rate limits on (login 20/min, writes 60/min, reads 300/min per IP).

## Built-in protections
- Pilops token: used once at login for two GET calls to Pilops. Not stored. Not logged.
- Session: signed (HS256), 1 hour. Secret in `data/jwt.secret` (mode 600).
- Roles: admin comes from Pilops. Manager is set by an admin and stored on the server. Role is re-read on every request.
- All text from users is stripped of `<` and `>` on the server and escaped again in the panel.
- Body limit 512 KB. Report records deleted after 30 days.
- Extension can call only `/v1/...` paths on the one fixed server.

## Known limits (accepted for beta)
- Reports are written by the pilot's own extension. A pilot who edits the extension can send false rows. Reports are advisory.
- Rules are advice. Pilops does not enforce them.
- Pilops `/user` and `/company/{id}` field names are not yet confirmed live.

## Uptime monitor
Monitor `GET https://profp.roadrookie.com/v1/health`. Healthy = HTTP 200 and body `{"ok":true}`. Broken database = 503. Down = no answer. Use a check every 1-5 minutes and alert after 2 failures.
