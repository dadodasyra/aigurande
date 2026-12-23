# AI Agent Instructions for Cadastre

## Big Picture Architecture
One mobile-first, offline-tolerant website with several maps, called projects (Aigurande, Heissenstein, and any other created from the site).
- **Frontend**: Vanilla HTML/JS/CSS using Leaflet.js. There are no build steps or frontend frameworks (No React/Vue/Webpack). Two pages share `public/common.js` (session, `apiFetch`, escaping):
  - `home.html` + `home.js` at `/`: login, project list, project creation, accounts and access.
  - `map.html` at `/<project>/`: global state and map in `app.js`, network lines, zones and lieux-dits in `drawing.js`, parcel notes in `notes.js`, 3D view in `view3d.js` (loaded on demand).
- **Backend**: `server.js` (Express routes), `db.js` (SQLite schema and helpers) and `project-data.js`, a separate process that downloads the map data of a new project.
- **Nothing is project-specific in the code.** Name, centre, marker and violet parcels are in the database; the cadastre, slopes and 3D files are in `data/<project>/`, which is not in git.

## Projects
- Creating a project (admin, from the home page) inserts a row and queues `project-data.js`: Etalab cadastre within the radius, IGN relief, aerial photo, BD TOPO and LiDAR trees. It takes well under a minute. Outside of IGN's coverage there are no slopes and no 3D, and the map still works.
- Existing files are kept: to rebuild one, delete it and run `node project-data.js data/<slug> '{"lat":..,"lng":..,"radius":..}'`.
- Two projects have files made another way, so don't rebuild those: Heissenstein's slopes and 3D (`scripts/topoexport`) and Aigurande's cadastre (both whole communes).
- "Retirer" only sets `archived`, nothing is erased.

## Access
- **Nothing can be read without logging in**: pages and scripts are public, but every `/api` route and every data file needs a token. Never put project data in `public/` or `assets/`.
- The account called `admin` sees and manages everything. The others only reach the projects listed in `project_members`.
- Project routes live on the `project` router (`/<slug>/api/...`), where `req.project` is already checked. **Every query there must filter on `project_id`.** `npm run check` tests that two projects don't see each other's data: extend it when you add a table.

## Deployment
- **Pushing to `master` deploys to production** (`.github/workflows/deploy.yml`): `npm run check`, then `deploy/server-deploy.sh` on the server. Pull requests are only checked.
- **Never edit files on the server.** Its folder is a git checkout that only fast-forwards, and a deploy fails if it finds local changes there. Change the code here and push. To undo a release, push a `git revert`.
- The deploy script that runs is the one of the release already in place, so a change to it applies from the *next* deploy.
- **Production setup**: one Node process under pm2 (`cadastre`) with its own port, folder, `.env`, `database.sqlite` and `data/`. An nginx on another machine serves it under `/cadastre/`, strips that prefix, and redirects the two former addresses (`/aigurande/`, `/heissenstein/`). The nginx config is not in this repo.
- A deploy copies the database to `backups/deploy/` first (last 10 kept), and rolls the code back if the app stops answering.
- `.env`, `*.sqlite` and `data/` exist only on each machine. **This repo is public**: never commit them, nor the server's address or domain. The CI reads where to deploy from the `DEPLOY_SSH_*` repository secrets.
- The `heissenstein` branch is the former separate site. It is no longer deployed.

## Core Patterns & Conventions

### Sub-path URLs
The site is not at the root of its domain, and it doesn't know its own prefix. Call the API with `apiFetch('/api/...')`, which adds `window.BASE_PATH` and the login token (on a map page that is the project's own API). Links in the HTML must be relative. `npm run check` rejects absolute ones.

### Browser storage
All the projects share one origin. Use `appStorage` (keys prefixed with the site's folder and the project's slug) for anything about a project; only the session is common (`siteStorage` in `common.js`). A copy served from a folder ending in `-test` has its own storage and shows a banner.

### Escaping
Anything typed by a user goes through `escapeHtml()` before `innerHTML`, and through `jsArg()` in an inline handler: `onclick="edit(${jsArg(name)})"`.

### Offline-First Resilience
Many features (notes, line drawing) implement offline caching. When network requests fail or `navigator.onLine` is false, data is pushed to `localStorage` (e.g., `offlineLinesQueue`, `offlineNotesQueue`). It automatically syncs back to the server when the `window.addEventListener('online')` event triggers. When building new entities, remember to implement this fallback.

### Global Scope for Modules
Since there is no bundler, cross-file functions are attached directly to the global window object (e.g., `window.undoDrawPoint = function() {...}`) so they can be called from inline handlers.

### Custom Modals & Event Cleanup
Avoid using native `alert()` or `prompt()`. Use `window.customConfirm`, `window.customPrompt`, or `window.customLieuPrompt` (defined in `app.js`). These custom modal functions recreate their action buttons on the fly using `oldBtn.cloneNode(true)` to safely strip legacy event listeners before appending new callbacks.

### Leaflet Hitboxes
When rendering drawn lines, always group a visible thin polyline with an invisible thick polyline (`weight: 20, opacity: 0`, `weight: 25` for mobile) in a `L.featureGroup()`. This pattern drastically improves touchscreen tap detection for editing/deleting traces (see `drawing.js` -> `window.renderLineLocally`).

### Timezones
Always force the `Europe/Paris` timezone when parsing and displaying dates on the client side using the shared `formatTime()` function in `app.js`.

## Critical Developer Workflows
- **Database Modding**: the schema is in `db.js` and runs on every start (`CREATE TABLE IF NOT EXISTS`). To alter an existing table, add an `ALTER TABLE` after it, guarded by `PRAGMA table_info`.
- **Before pushing**: `npm run check` checks the syntax of every file, URLs and assets, then boots the server on a new database and calls the API. It takes a few seconds.
- **Running & Testing**: Copy `.env.example` to `.env`, run `npm ci`, then start the server with `npm start` (or `node server.js`). There is no hot-reloading for the backend unless `nodemon` is used manually. Frontend changes only require a hard browser refresh.

