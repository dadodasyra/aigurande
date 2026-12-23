# AI Agent Instructions for Aigurande Cadastre

## Big Picture Architecture
This is a mobile-first, offline-capable mapping application. 
- **Frontend**: Vanilla HTML/JS/CSS using Leaflet.js. There are no build steps or frontend frameworks (No React/Vue/Webpack). Global state and map initialization live in `public/app.js`. Domain logic is split into `public/drawing.js` (network lines and points of interest/lieux-dits), `public/notes.js` (parcel notes), and `public/auth.js`.
- **Backend**: A single-file Express.js monolith (`server.js`) connected to a local SQLite database (`database.sqlite`). 
- **Data Flow**: Base parcel geometry is loaded statically on the client from a GeoJSON file in `/assets/` (`merged_crozon_aigurande_pdb.json` on `master`, `cadastre_heissenstein_500m.json` on `heissenstein`). User-generated content (notes, lines, lieux-dits) routes through JSON fetches to `/api/*` endpoints.

## Branches and Deployment
The same codebase serves two maps, one branch each:

| Branch | App | Map |
|---|---|---|
| `master` | `aigurande` | Aigurande / Crozon |
| `heissenstein` | `heissenstein` | Heissenstein scout camp: own cadastre and centre, plus the slope layer and the 3D view (`public/view3d.js`) |

- **Pushing to a branch deploys it to production** (`.github/workflows/deploy.yml`): `npm run check`, then `deploy/server-deploy.sh` on the server. Pull requests are only checked.
- **Never edit files on the server.** Its app folders are git checkouts that only fast-forward, and a deploy fails if it finds local changes there. Change the code here and push. To undo a release, push a `git revert`.
- A change meant for both maps goes on `master` first, then `git merge master` into `heissenstein`. Never merge `heissenstein` into `master`.
- **Production setup**: one Node process per app under pm2 (named after the app), each with its own port, folder, `.env` and `database.sqlite`. An nginx on another machine serves each one under `/<app>/` and strips that prefix. The nginx config is not in this repo.
- A deploy copies the database to `backups/deploy/` first (last 10 kept), and rolls the code back if the app stops answering.
- `.env` and `*.sqlite` exist only on each machine. **This repo is public**: never commit them, nor the server's address or domain. The CI reads where to deploy from the `DEPLOY_SSH_*` repository secrets.
- Both apps are meant to be merged later into one site with several projects, so prefer changes that keep the two branches close.

## Core Patterns & Conventions

### Sub-path URLs
The app is served under `/<app>/`, not at the root of the domain. Every request must start with `window.BASE_PATH` (`fetch(window.BASE_PATH + '/api/lines')`), and links in the HTML must be relative. `npm run check` rejects absolute ones.

### Offline-First Resilience
Many features (notes, line drawing) implement offline caching. When network requests fail or `navigator.onLine` is false, data is pushed to `localStorage` (e.g., `offlineLinesQueue`, `offlineNotesQueue`). It automatically syncs back to the server when the `window.addEventListener('online')` event triggers. When building new entities, remember to implement this fallback.

### Global Scope for Modules
Since there is no bundler, cross-file functions are attached directly to the global window object (e.g., `window.undoDrawPoint = function() {...}`) so they can be called from `index.html` inline handlers.

### Custom Modals & Event Cleanup
Avoid using native `alert()` or `prompt()`. Use `window.customConfirm`, `window.customPrompt`, or `window.customLieuPrompt` (defined in `app.js`). These custom modal functions recreate their action buttons on the fly using `oldBtn.cloneNode(true)` to safely strip legacy event listeners before appending new callbacks.

### Leaflet Hitboxes
When rendering drawn lines, always group a visible thin polyline with an invisible thick polyline (`weight: 20, opacity: 0`, `weight: 25` for mobile) in a `L.featureGroup()`. This pattern drastically improves touchscreen tap detection for editing/deleting traces (see `drawing.js` -> `window.renderLineLocally`).

### Timezones
Always force the `Europe/Paris` timezone when parsing and displaying dates on the client side using the shared `formatTime()` function in `app.js`.

## Critical Developer Workflows
- **Database Modding**: `server.js` uses `.serialize()` and runs `CREATE TABLE IF NOT EXISTS` on boot. If altering existing schemas, you must use `ALTER TABLE` inside a safe callback (as seen with `public_notes.user_id` and `lieux_dits.icon`), since SQLite `ALTER` support is limited.
- **Before pushing**: `npm run check` checks the syntax of every file, URLs and assets, then boots the server on an empty database and calls the API. It takes a few seconds.
- **Running & Testing**: Copy `.env.example` to `.env`, run `npm ci`, then start the server with `npm start` (or `node server.js`). There is no hot-reloading for the backend unless `nodemon` is used manually. Frontend changes only require a hard browser refresh.

