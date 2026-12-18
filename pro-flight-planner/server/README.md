# PRO Flight Planner airline server (beta)
Zero dependencies. Node 22+. SQLite (node:sqlite).

## Run
1. In the beta root: `cd server && docker compose up -d --build`
2. Point Pangolin at port 8080. Pangolin handles TLS.
3. Public name: https://profp.roadrookie.com (fixed inside the extension). In the extension: Admin > Settings > Test connection.

## Data
Stored in the Docker volume `profp-data` (`/data/airline.db`, `/data/jwt.secret`).
Backup: `docker run --rm -v server_profp-data:/d -v $PWD:/b alpine tar czf /b/profp-backup.tgz -C /d .` (volume name = folder name + `_profp-data`; check with `docker volume ls`).
Reports are deleted after 30 days (`RETENTION_DAYS`).

## Token
The Pilops token is sent only on `POST /v1/login`. The server uses it for two GET calls to Pilops and drops it. Never stored. Never logged.

## API
POST /v1/login, GET/PUT /v1/rules, GET /v1/team, PUT /v1/managers, POST/GET /v1/reports, GET /v1/health.
Test: `node ../tests/test-server.js`
