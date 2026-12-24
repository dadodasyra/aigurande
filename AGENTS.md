# AI Agent Instructions for Cadastre

## Big Picture Architecture
One mobile-first, offline-tolerant website with several maps, called projects (Aigurande, Heissenstein, and any other created from the site).
- **Frontend**: plain HTML/CSS and ES modules in `public/`, with Leaflet and three.js. No build step, no framework, and nothing loaded from a CDN: libraries are in `public/vendor/` (see its README).
  - `/` is `home.html` + `home.js`: project list, project creation, people and access.
  - `/<project>/` is `map.html`, started by `map.js`. `store.js` holds the data, `mapview.js` the Leaflet map, `panels.js` everything the side panel shows, `draw.js` the drawing tool, `table.js` + `xlsx.js` the table and its Excel file, `slope.js` the slope overlay, `zoom.js` the zoom of the wheel and the buttons, `vectors.js` the parcels' canvas and the SVG of the drawings (both not Leaflet's own, so that lines stay sharp during a zoom), `geo.js` measures.
  - `view3d.js` (loaded on demand) has three quality levels. Every device starts with the full one, phones included: don't guess from the type of device. When the 3D is slow, stops, or took the page down the last time, it asks whether to go one level down, and never does it alone. The only exception is the lowest level, `view3d-lite.js`, opened directly when there is no WebGL. Failures go to the server log (`[REPORT]`).
  - `common.js` is shared by both pages: session, `api()`, dialogs, dates, escaping.
  - `sw.js` is the service worker, which opens the site without network (see "Without network").
- **Backend**: `server.js` (Express routes), `db.js` (SQLite schema and helpers) and `project-data.js`, a separate process that downloads the map data of a new project.
- **Nothing is project-specific in the code.** Name, centre, marker and project parcels are in the database; the cadastre, slopes and 3D files are in `data/<project>/`, which is not in git.

## Data model
- A project has one or more **scenarios**. Lines, zones and places are rows of `drawings` and belong to one scenario; copying a scenario copies them. What is known about parcels (project parcels, shared notes, ratings, messages) is common to all scenarios.
- Every drawing has a free-text `category`, which is what "Couches" shows or hides (`groupOf` in `mapview.js`). For places it is optional: without one they are grouped by symbol.
- A place without a `color` has the one of its symbol (`placeColor` in `icons.js`), on the map, in the lists and in 3D.
- Shapes never have two points at the same place, and zones don't repeat their first point (`withoutDoubles` in `db.js`). Corrections of existing data go in `correct()`, once each, counted by `user_version`.
- Messages and ratings point to `parcel:<id>` or `drawing:<id>`.
- **Nothing is erased**: deleting sets `hidden` or `archived`, and editing a drawing keeps its previous version as a hidden row.
- `projects.revision` grows with every change. Open maps poll `/state` every 4 seconds with the revision they have. Declare routes that change something with `change()` in `server.js`, which does that.
- "Montrer à tout le monde" increments `shown_count`, and every open map then switches to `shown_scenario`.

## Projects
- Creating a project (admin, from the home page) inserts a row and queues `project-data.js`: Etalab cadastre within the radius, IGN relief, aerial photo, BD TOPO and LiDAR trees. It takes well under a minute. Outside of IGN's coverage there are no slopes and no 3D, and the map still works.
- Existing files are kept: to rebuild one, delete it and run `node project-data.js data/<slug> '{"lat":..,"lng":..,"radius":..}'`.
- Two projects have files made another way, so don't rebuild those: Heissenstein's slopes and 3D (`scripts/topoexport`) and Aigurande's cadastre (whole communes).
- "Ajouter ou retirer des parcelles" (admin, project's menu) works on a circle: `changeArea` in `server.js` and `project-data.js`. Mode `keep` removes the parcels outside of it, except those in use (project parcels, notes, ratings, messages); mode `add` downloads those missing inside and removes nothing. Slopes and 3D don't change, and the first file stays as `cadastre.first.json`. The project is `updating` meanwhile and stays usable.
- "Renommer" changes the name but never the address (`slug`), so that shared links keep working.
- "Retirer" only sets `archived`, nothing is erased.

## Access
- **Nothing can be read without logging in**: pages and scripts are public, but every `/api` route and every data file needs a token. Never put project data in `public/` or `assets/`.
- The first account (id 1, `admin`) sees and manages everything. The others only reach the projects listed in `project_members`. In those, everybody can add and edit; deleting is for the author, the scenario's creator or the admin.
- Changing a password closes the sessions opened before (`users.valid_from`). Ten wrong passwords in a row block that account from that address for 15 minutes; it relies on the `X-Real-IP` header set by nginx.
- Project routes live on the `project` router (`/<slug>/api/...`), where `req.project` is already checked. **Every query there must filter on `project_id`.** `tests/access.test.js` calls every route of `server.js` without a login and as someone from another project, and tests that two projects don't see each other's data: extend it when you add a table.

## Deployment
- **Pushing to `master` deploys to production** (`.github/workflows/deploy.yml`): `npm run check` and `npm run test:browser`, then `deploy/server-deploy.sh` on the server. Pull requests are only checked.
- **After a push to `master`, wait for the result**: `gh run watch <id> --exit-status` (about 2 minutes, `gh run list -L 1` gives the id). The work is done when the deploy job is green. If a test fails, nothing is deployed: fix it and push again, don't leave `master` red. The screenshots of the browser tests are in the artifacts of the run (`gh run download <id>`).
- **Never edit files on the server.** Its folder is a git checkout that only fast-forwards, and a deploy fails if it finds local changes there. Change the code here and push. To undo a release, push a `git revert`.
- The deploy script that runs is the one of the release already in place, so a change to it applies from the *next* deploy.
- **Production setup**: one Node process under pm2 (`cadastre`) with its own port, folder, `.env`, `database.sqlite` and `data/`. An nginx on another machine serves it under `/cadastre/`, strips that prefix, and redirects the two former addresses (`/aigurande/`, `/heissenstein/`). The nginx config is not in this repo.
- A deploy copies the database to `backups/deploy/` first (last 10 kept), and rolls the code back if the app stops answering.
- `.env`, `*.sqlite` and `data/` exist only on each machine. **This repo is public**: never commit them, nor the server's address or domain. The CI reads where to deploy from the `DEPLOY_SSH_*` repository secrets.

## Core Patterns & Conventions

### Sub-path URLs
The site is not at the root of its domain, and it doesn't know its own prefix. Call the server with `api('/...')` or `apiFetch('/...')` from `common.js`, which add the prefix and the login token (on a map page that is the project's own API). Links in the HTML must be relative. `npm run check` rejects absolute ones.

Scripts and styles are served at `/v/<version>/`, one address for all the projects, that browsers keep for good. `server.js` writes it in the pages (`sendPage`), and the version changes by itself with any file of `public/`. In the HTML, link to `map.js`, not to a versioned address. A page lists every script it imports as `modulepreload`, so that they load at once: `npm run check` tells when the list is wrong.

### Without network
- `sw.js` keeps the scripts, the projects opened on this device (3D included) and the images of the map already seen. Online, pages and data always come from the server: what is kept is only shown when it fails or takes more than 4 seconds. `store.js` keeps the last state of each project.
- Logging out erases all of it (`forgetProjects` in `common.js`), except the changes not sent yet. Anything new that is kept on the device must be erased there too.
- Images are only kept once seen: OpenStreetMap forbids downloading an area in advance. They need `crossorigin`, else the browser counts several MB for each.
- A new data route that must work without network goes in the list of `sw.js`. Never put `/state` there: `store.js` must know when it is offline.

### Every change goes through the queue
Change data with the functions of `store.js` (`addDrawing`, `setNote`...), never with a direct API call. They apply it on screen at once and keep it in the browser until the server has accepted it, which is what makes the site work without network. For a new kind of change, add an entry to `OPERATIONS`. Only scenario actions need to be online.

### Browser storage
All the projects share one origin. Use `projectStorage` (keys prefixed with the site's folder and the project's slug) for anything about a project; only the session is common. A copy served from a folder ending in `-test` has its own storage and shows a banner.

### Escaping
Anything typed by a user goes through `esc()` before `innerHTML`. No inline handlers and no inline scripts: the Content-Security-Policy set in `server.js` blocks them. In panels, put `data-act="name"` on the element and the function in `actions`. A new external image or API host must be added to that policy.

### Interface
- In French, for people who are not technical: buttons say what they do. An icon alone is only for the obvious (close, zoom, undo), with an `aria-label`.
- Icons are SVG shapes in `icons.js`, not emoji. The emoji stored as the symbol of a place is a key into `PLACE_ICONS`, and any other character a user chose is shown as is. The picker (`symbols.js`) offers a short list, what the project already uses, then "Autre…": keep it short.
- Colours, radii and the common controls are at the top of `style.css`. Reuse them.
- Check both a phone (390 px wide, bottom sheet) and a desktop. Touch targets are about 40 px.
- No native `alert()` or `prompt()`: use `ask()`, `toast()` and `openMenu()`.
- Lines are drawn twice, the second time wide and invisible, so that a finger can hit them.

### Dates
The database stores UTC. Show dates with `formatDate()`, which uses the `Europe/Paris` timezone.

## Critical Developer Workflows
- **Database Modding**: the schema is in `db.js` and runs on every start (`CREATE TABLE IF NOT EXISTS`). To alter an existing table, add an `ALTER TABLE` after it, guarded by `PRAGMA table_info`.
- **Before pushing**: `npm run check` (a few seconds), and `npm run test:browser` (about a minute) after a change in `public/`. `npm test` runs both. See below.
- **Running & Testing**: Copy `.env.example` to `.env`, run `npm ci`, then start the server with `npm start` (or `node server.js`). There is no hot-reloading for the backend unless `nodemon` is used manually. Frontend changes only require a hard browser refresh.

## Tests
With Node's own test runner (`node:test`). `playwright-core` is the only development dependency, and the server doesn't install it.
- `tests/*.test.*js` (`npm run check`): the API on a real server with a new database, `db.js`, `project-data.js`, the deploy script, and the logic of the frontend that needs no browser (`store.js`, `sw.js`, `geo.js`, `xlsx.js`, `common.js`). `static.test.js` looks for mistakes in the sources: syntax, absolute URLs, missing files, what the Content-Security-Policy would block.
- `tests/browser/` (`npm run test:browser`): the pages in a real browser, on a computer and on a phone, with several people, without network, and in 3D. The files run **one at a time**: don't make them parallel. A failure leaves a screenshot in `test-failures/` (in the CI, in the artifacts of the run).
- One file only: `node --test tests/content.test.js`, and `--test-name-pattern="..."` for one test. If no browser is found: `npx playwright-core install chromium-headless-shell`.
- **Nothing touches the network or the real data.** `startSite()` (`helpers/site.js`) makes a site in a temporary folder, `helpers/fake-ign.mjs` stands in for the public map services, and `helpers/fixtures.js` is the fictional commune they describe, in metres around `[48, 7]`. A test that needs an empty map creates a project with `site.addProject()`.
- The service worker is blocked in the browser tests, except with `open(address, { offlineReady: true })`: Playwright's routes don't see what it asks for.
- Whatever starts a process or a browser must stop it, even when the tests are interrupted: use `startSite()` and `useBrowser()`, which do.
- A bug that is fixed gets a test that failed before.
