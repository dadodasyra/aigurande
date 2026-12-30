require('dotenv').config({ quiet: true });
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { openDatabase, withoutDoubles, MIN_POINTS } = require('./db');

const PORT = process.env.PORT || 3000;
const SECRET_KEY = process.env.SECRET_KEY;
if (!SECRET_KEY) {
    console.error('SECRET_KEY is missing: copy .env.example to .env and fill it in');
    process.exit(1);
}
const PUBLIC = path.join(__dirname, 'public');
const DATA = path.resolve('data'); // data/<slug>/: cadastre, slopes and 3D files of each project
const DATA_FILES = ['cadastre.json', 'slope.json', 'slope.png', '3d/meta.json', '3d/terrain.bin', '3d/satellite.jpg', '3d/vectors.json'];

let db; // opened at the bottom, before the server starts listening

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
    if (!req.path.endsWith('/state')) console.log(`${new Date().toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris' })} - ${req.method} ${req.originalUrl}`);
    res.set({
        // Only our own scripts can run, and no other site can embed the pages
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data: https://*.tile.openstreetmap.org https://data.geopf.fr https://services.arcgisonline.com; connect-src 'self' https://*.tile.openstreetmap.org https://data.geopf.fr https://services.arcgisonline.com; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'strict-origin-when-cross-origin',
        'Cache-Control': 'private, no-cache' // kept by the browser, but checked with the server each time
    });
    next();
});

const text = (value, max) => String(value ?? '').trim().slice(0, max);
class Refused extends Error { constructor(status, message) { super(message); this.status = status; } }

// ---------- accounts ----------
const isAdmin = user => user.id === 1; // created with the database

async function requireAuth(req, res, next) {
    let claims;
    try {
        claims = jwt.verify((req.headers.authorization || '').split(' ')[1] || '', SECRET_KEY, { algorithms: ['HS256'] });
    } catch { return res.status(401).json({ error: 'Connexion nécessaire' }); }
    const user = await db.get('SELECT id, username, valid_from FROM users WHERE id = ? AND username = ?', claims.id, claims.username);
    if (!user || claims.iat < user.valid_from) return res.status(401).json({ error: 'Connexion nécessaire' });
    req.user = user;
    next();
}

function requireAdmin(req, res, next) {
    if (!isAdmin(req.user)) return res.status(403).json({ error: 'Réservé à l’administrateur' });
    next();
}

// Slows down password guessing: 10 failures per account and address, then a 15 minute pause
const failures = new Map();
setInterval(() => { const now = Date.now(); for (const [key, f] of failures) if (f.until < now) failures.delete(key); }, 60000).unref();
const noPassword = bcrypt.hashSync('nobody', 10); // unknown accounts take as long to refuse as known ones

const newToken = user => jwt.sign({ id: user.id, username: user.username }, SECRET_KEY, { expiresIn: '1y' });
function checkPassword(password) {
    if (String(password || '').length < 8) throw new Refused(400, 'Le mot de passe doit avoir au moins 8 caractères');
    return bcrypt.hash(String(password), 10);
}
async function setPassword(userId, password) { // logs out every device of that account
    await db.run('UPDATE users SET password = ?, valid_from = ? WHERE id = ?', await checkPassword(password), Math.floor(Date.now() / 1000), userId);
}

// Served both at /api and at /<project>/api, so that a map page only talks to its own address
const accounts = express.Router();
accounts.post('/login', async (req, res) => {
    const username = text(req.body?.username, 80), key = `${username.toLowerCase()} ${req.headers['x-real-ip'] || req.ip}`;
    if (failures.get(key)?.count >= 10) return res.status(429).json({ error: 'Trop d’essais. Réessayez dans un quart d’heure.' });
    const user = await db.get('SELECT * FROM users WHERE username = ?', username);
    const correct = await bcrypt.compare(String(req.body?.password || ''), user ? user.password : noPassword);
    if (!user || !correct) {
        failures.set(key, { count: (failures.get(key)?.count || 0) + 1, until: Date.now() + 15 * 60000 });
        return res.status(401).json({ error: 'Nom d’utilisateur ou mot de passe incorrect' });
    }
    failures.delete(key);
    res.json({ token: newToken(user), username: user.username });
});
accounts.get('/me', requireAuth, (req, res) => res.json({ username: req.user.username, admin: isAdmin(req.user) }));
accounts.put('/me/password', requireAuth, async (req, res) => {
    const { password } = await db.get('SELECT password FROM users WHERE id = ?', req.user.id);
    if (!await bcrypt.compare(String(req.body?.current || ''), password)) throw new Refused(403, 'Le mot de passe actuel est incorrect');
    await setPassword(req.user.id, req.body.password);
    res.json({ token: newToken(req.user) });
});
accounts.post('/report', requireAuth, (req, res) => { // what went wrong on a device we can't look at
    console.error(`[REPORT] ${req.user.username} ${text(req.body?.kind, 20)}: ${text(req.body?.detail, 600).replace(/\s+/g, ' ')} (${text(req.headers['user-agent'], 200)})`);
    res.json({ success: true });
});

// ---------- site: project list, project creation, accounts ----------
const site = express.Router();
// Used by the deploy script: answers only if the database does
site.get('/health', async (req, res) => {
    await db.get('SELECT COUNT(*) FROM projects');
    res.json({ ok: true });
});
site.use(accounts);
site.use(requireAuth);

const canSee = '(? OR id IN (SELECT project_id FROM project_members WHERE user_id = ?))';
site.get('/projects', async (req, res) => {
    const rows = await db.all(`SELECT * FROM projects WHERE archived = 0 AND ${canSee} ORDER BY name COLLATE NOCASE`, isAdmin(req.user), req.user.id);
    res.json(rows.map(p => ({ slug: p.slug, name: p.name, icon: p.icon, marker: p.marker, lat: p.lat, lng: p.lng, radius: p.radius, status: p.status, statusDetail: p.status_detail })));
});

const RESERVED = new Set(['api', 'assets', 'data', 'v', 'vendor']);
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
async function newSlug(name) {
    const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'projet';
    for (let i = 1; ; i++) {
        const slug = i === 1 ? base : `${base}-${i}`;
        if (!RESERVED.has(slug) && !await db.get('SELECT 1 FROM projects WHERE slug = ?', slug)) return slug;
    }
}

function checkCircle(body, max = 3000) {
    const lat = Number(body?.lat ?? NaN), lng = Number(body?.lng ?? NaN), radius = Math.round(Number(body?.radius));
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) throw new Refused(400, 'Choisissez le centre sur la carte');
    if (!(radius >= 100 && radius <= max)) throw new Refused(400, `Le rayon doit être entre 100 et ${max} m`);
    return { lat, lng, radius };
}
async function theProject(req) {
    const p = await db.get('SELECT * FROM projects WHERE slug = ? AND archived = 0', req.params.slug);
    if (!p) throw new Refused(404, 'Projet introuvable');
    return p;
}

site.post('/projects', requireAdmin, async (req, res) => {
    const name = text(req.body?.name, 80);
    if (!name) throw new Refused(400, 'Le nom est obligatoire');
    const { lat, lng, radius } = checkCircle(req.body);
    const slug = await newSlug(name);
    const { id } = await db.run('INSERT INTO projects (slug, name, marker, icon, lat, lng, radius) VALUES (?, ?, ?, ?, ?, ?, ?)',
        slug, name, text(req.body.marker, 80) || name, text(req.body.icon, 16) || '📌', lat, lng, radius);
    await db.run('INSERT INTO project_members (project_id, user_id) VALUES (?, ?)', id, req.user.id);
    await db.run('INSERT INTO scenarios (project_id, name, user_id) VALUES (?, ?, ?)', id, 'Plan de base', req.user.id);
    queueBuild(id);
    res.status(201).json({ slug });
});

site.post('/projects/:slug/build', requireAdmin, async (req, res) => { // retry after an error
    const { changes } = await db.run(`UPDATE projects SET status = 'building', status_detail = '' WHERE slug = ? AND status = 'error'`, req.params.slug);
    if (!changes) throw new Refused(409, 'Rien à relancer pour ce projet');
    queueBuild((await db.get('SELECT id FROM projects WHERE slug = ?', req.params.slug)).id);
    res.json({ success: true });
});

site.put('/projects/:slug', requireAdmin, async (req, res) => { // its address stays the same, so that links still work
    const p = await theProject(req), name = text(req.body?.name, 80);
    if (!name) throw new Refused(400, 'Le nom est obligatoire');
    await db.run('UPDATE projects SET name = ?, marker = ? WHERE id = ?', name, text(req.body.marker, 80) || name, p.id);
    res.json({ success: true });
});

// Parcels are removed outside of a circle (mode 'keep') or added inside of it (mode 'add'). Those in use are never removed.
const parcelsInUse = async id => (await db.all(`SELECT parcel_id AS parcel FROM highlighted_parcels WHERE project_id = ? UNION SELECT parcel_id FROM parcel_notes WHERE project_id = ?
    UNION SELECT substr(ref, 8) FROM messages WHERE project_id = ? AND ref LIKE 'parcel:%' UNION SELECT substr(ref, 8) FROM ratings WHERE project_id = ? AND ref LIKE 'parcel:%'`, id, id, id, id)).map(r => r.parcel);
site.get('/projects/:slug/area', requireAdmin, async (req, res) => {
    const p = await theProject(req);
    const drawings = await db.all(`SELECT DISTINCT kind, color, points FROM drawings WHERE project_id = ? AND hidden = 0 AND scenario_id IN (SELECT id FROM scenarios WHERE archived = 0)`, p.id);
    res.json({ circle: p.area_radius ? { lat: p.area_lat, lng: p.area_lng, radius: p.area_radius } : null, parcels: await parcelsInUse(p.id), drawings: drawings.map(d => ({ ...d, points: JSON.parse(d.points) })) });
});
site.put('/projects/:slug/area', requireAdmin, async (req, res) => {
    const p = await theProject(req), area = checkCircle(req.body, 10000), mode = req.body.mode;
    if (!['keep', 'add'].includes(mode)) throw new Refused(400, 'Retirer ou ajouter des parcelles ?');
    const { changes } = await db.run(`UPDATE projects SET status = 'updating' WHERE id = ? AND status = 'ready'`, p.id);
    if (!changes) throw new Refused(409, 'Ce projet est déjà en cours de préparation');
    inTurn(() => changeArea(p.id, area, mode));
    res.json({ success: true });
});

site.delete('/projects/:slug', requireAdmin, async (req, res) => { // hidden, nothing is erased
    const { changes } = await db.run('UPDATE projects SET archived = 1 WHERE slug = ?', req.params.slug);
    res.json({ success: changes > 0 });
});

site.get('/users', requireAdmin, async (req, res) => {
    const users = await db.all('SELECT id, username FROM users ORDER BY id');
    const members = await db.all('SELECT user_id, slug FROM project_members JOIN projects ON projects.id = project_id');
    res.json(users.map(u => ({ ...u, admin: isAdmin(u), projects: members.filter(m => m.user_id === u.id).map(m => m.slug) })));
});

async function setMemberships(userId, slugs) {
    await db.run('DELETE FROM project_members WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE archived = 0)', userId);
    for (const slug of Array.isArray(slugs) ? slugs : []) {
        await db.run('INSERT OR IGNORE INTO project_members (project_id, user_id) SELECT id, ? FROM projects WHERE slug = ?', userId, String(slug));
    }
}

site.post('/users', requireAdmin, async (req, res) => {
    const username = text(req.body?.username, 80);
    if (!username) throw new Refused(400, 'Le nom est obligatoire');
    const password = await checkPassword(req.body.password);
    if (await db.get('SELECT 1 FROM users WHERE username = ?', username)) throw new Refused(409, 'Ce nom existe déjà');
    const { id } = await db.run('INSERT INTO users (username, password) VALUES (?, ?)', username, password);
    await setMemberships(id, req.body.projects);
    res.status(201).json({ id, username });
});
site.param('userId', async (req, res, next, id) => {
    if (await db.get('SELECT 1 FROM users WHERE id = ?', id)) next();
    else res.status(404).json({ error: 'Compte introuvable' });
});
site.put('/users/:userId/projects', requireAdmin, async (req, res) => {
    await setMemberships(req.params.userId, req.body?.projects);
    res.json({ success: true });
});
site.put('/users/:userId/password', requireAdmin, async (req, res) => {
    await setPassword(req.params.userId, req.body?.password);
    res.json({ success: true });
});

// ---------- one project: /<slug>/api ----------
// req.project is always set here, and every query must filter on it.
// Any member can add and edit; deleting someone else's work is for its author, the scenario's creator or the admin.
const project = express.Router();

project.get('/project', (req, res) => {
    const p = req.project, has = file => fs.existsSync(path.join(DATA, p.slug, file));
    res.json({
        slug: p.slug, name: p.name, marker: p.marker, icon: p.icon, lat: p.lat, lng: p.lng, zoom: p.zoom,
        status: p.status, statusDetail: p.status_detail,
        layers: { cadastre: has('cadastre.json'), slope: has('slope.json'), terrain: has('3d/meta.json') }
    });
});

project.get('/data/*file', (req, res) => {
    const file = req.params.file.join('/');
    if (!DATA_FILES.includes(file)) return res.status(404).json({ error: 'Not found' });
    res.sendFile(file, { root: path.join(DATA, req.project.slug), cacheControl: false }, err => { if (err && !res.headersSent) res.status(404).json({ error: 'Not found' }); });
});

const scenarioOf = async (req, id) => await db.get('SELECT * FROM scenarios WHERE id = ? AND project_id = ? AND archived = 0', id, req.project.id);
// The one asked for, else the one shown to everyone, else the oldest: something drawn offline always finds a place
const scenarioOr = async (req, id) => await scenarioOf(req, id) || await scenarioOf(req, req.project.shown_scenario)
    || await db.get('SELECT * FROM scenarios WHERE project_id = ? AND archived = 0 ORDER BY id LIMIT 1', req.project.id);

// Everything that an open map shows. The page asks every few seconds with the revision it has,
// and the answer is almost empty as long as nobody changed anything.
project.get('/state', async (req, res) => {
    const p = req.project, scenario = await scenarioOr(req, Number(req.query.scenario) || 0);
    if (Number(req.query.revision) === p.revision && Number(req.query.scenario) === scenario.id) return res.json({ revision: p.revision });
    const own = (table, columns, where = '') => db.all(`SELECT ${columns}, u.username AS author FROM ${table} t LEFT JOIN users u ON u.id = t.user_id WHERE t.project_id = ? ${where}`, p.id);
    const [scenarios, drawings, notes, messages, ratings, highlighted] = await Promise.all([
        db.all(`SELECT s.id, s.name, s.created_at, u.username AS author, (SELECT COUNT(*) FROM drawings d WHERE d.scenario_id = s.id AND d.hidden = 0) AS size
            FROM scenarios s LEFT JOIN users u ON u.id = s.user_id WHERE s.project_id = ? AND s.archived = 0 ORDER BY s.id`, p.id),
        own('drawings', 't.id, t.kind, t.name, t.category, t.color, t.icon, t.description, t.points, t.old_ref, t.created_at', `AND t.hidden = 0 AND t.scenario_id = ${scenario.id} ORDER BY t.id`),
        own('parcel_notes', 't.parcel_id, t.content, t.updated_at'),
        own('messages', 't.id, t.ref, t.content, t.created_at', 'AND t.hidden = 0 ORDER BY t.id'),
        db.all('SELECT ref, rating FROM ratings WHERE project_id = ?', p.id),
        db.all('SELECT parcel_id FROM highlighted_parcels WHERE project_id = ?', p.id)
    ]);
    const inScenario = new Set(drawings.map(d => 'drawing:' + d.id)), visible = r => !r.ref.startsWith('drawing:') || inScenario.has(r.ref);
    res.json({
        revision: p.revision, scenario: scenario.id, scenarios,
        shown: { scenario: p.shown_scenario, by: p.shown_by, count: p.shown_count },
        drawings: drawings.map(({ old_ref, ...d }) => ({ ...d, points: JSON.parse(d.points), oldRef: old_ref || undefined })),
        notes: Object.fromEntries(notes.map(n => [n.parcel_id, { content: n.content, author: n.author, updated_at: n.updated_at }])),
        messages: messages.filter(visible), ratings: Object.fromEntries(ratings.filter(visible).map(r => [r.ref, r.rating])),
        highlighted: highlighted.map(h => h.parcel_id)
    });
});

// Routes that change something: the revision grows before the answer is sent
function change(method, route, handler) {
    project[method](route, async (req, res) => {
        const result = await handler(req);
        await db.run('UPDATE projects SET revision = revision + 1 WHERE id = ?', req.project.id);
        res.json(result || { success: true });
    });
}

change('put', '/parcels/:parcel/highlight', req => req.body?.on
    ? db.run('INSERT OR IGNORE INTO highlighted_parcels (project_id, parcel_id) VALUES (?, ?)', req.project.id, req.params.parcel).then(() => null)
    : db.run('DELETE FROM highlighted_parcels WHERE project_id = ? AND parcel_id = ?', req.project.id, req.params.parcel).then(() => null));
change('put', '/parcels/:parcel/note', async req => {
    const content = text(req.body?.content, 10000);
    if (content) await db.run('REPLACE INTO parcel_notes (project_id, parcel_id, content, user_id) VALUES (?, ?, ?, ?)', req.project.id, req.params.parcel, content, req.user.id);
    else await db.run('DELETE FROM parcel_notes WHERE project_id = ? AND parcel_id = ?', req.project.id, req.params.parcel);
});

// A phone that lost the network doesn't know if its last request arrived, and sends it again
const alreadySaved = (table, req) => req.body?.key
    ? db.get(`SELECT id FROM ${table} WHERE project_id = ? AND user_id = ? AND client_key = ?`, req.project.id, req.user.id, String(req.body.key)) : null;
const keyOf = req => req.body.key ? text(req.body.key, 40) : null;

// Messages and ratings, on a parcel or on a drawing of this project
async function checkRef(req) {
    const [, kind, id] = /^(parcel|drawing):(\w+)$/.exec(req.params.ref) || [];
    if (!kind || (kind === 'drawing' && !await db.get('SELECT 1 FROM drawings WHERE id = ? AND project_id = ?', id, req.project.id))) throw new Refused(404, 'Cet élément n’existe plus');
    return req.params.ref;
}
change('post', '/messages/:ref', async req => {
    const ref = await checkRef(req), content = text(req.body?.content, 10000);
    if (!content) throw new Refused(400, 'Le message est vide');
    const { id } = await alreadySaved('messages', req)
        || await db.run('INSERT INTO messages (project_id, ref, content, user_id, client_key) VALUES (?, ?, ?, ?, ?)', req.project.id, ref, content, req.user.id, keyOf(req));
    return { id };
});
change('put', '/messages/:id', async req => {
    const content = text(req.body?.content, 10000);
    if (!content) throw new Refused(400, 'Le message est vide');
    const { changes } = await db.run('UPDATE messages SET content = ? WHERE id = ? AND project_id = ? AND user_id = ?', content, req.params.id, req.project.id, req.user.id);
    if (!changes) throw new Refused(403, 'Seul son auteur peut modifier ce message');
});
change('delete', '/messages/:id', async req => {
    const { changes } = await db.run('UPDATE messages SET hidden = 1 WHERE id = ? AND project_id = ? AND (? OR user_id = ?)', req.params.id, req.project.id, isAdmin(req.user), req.user.id);
    if (!changes) throw new Refused(403, 'Seul son auteur peut supprimer ce message');
});
change('put', '/ratings/:ref', async req => {
    const ref = await checkRef(req), rating = Math.round(Number(req.body?.rating));
    if (rating === 0) await db.run('DELETE FROM ratings WHERE project_id = ? AND ref = ?', req.project.id, ref);
    else if (rating >= 1 && rating <= 5) await db.run('REPLACE INTO ratings (project_id, ref, rating, user_id) VALUES (?, ?, ?, ?)', req.project.id, ref, rating, req.user.id);
    else throw new Refused(400, 'La note va de 1 à 5');
});

// Drawings: lines, zones and places
const COLOR = /^(#[0-9a-f]{3,8}|[a-z]{3,20})$/i;
const FIELDS = { name: v => text(v, 200), category: v => text(v, 80), color: v => COLOR.test(v ?? '') ? v : '', icon: v => text(v, 16), description: v => text(v, 5000) };
function checkPoints(kind, points) {
    const valid = Array.isArray(points) && points.length >= MIN_POINTS[kind] && points.length <= 5000
        && points.every(p => Array.isArray(p) && p.length === 2 && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180);
    if (!valid) throw new Refused(400, 'Il manque des points');
    const kept = withoutDoubles(kind, points.map(p => p.map(Number)));
    if (kept.length < MIN_POINTS[kind]) throw new Refused(400, 'Il manque des points');
    return JSON.stringify(kept);
}
change('post', '/drawings', async req => {
    const { kind, points, scenario } = req.body || {};
    if (!MIN_POINTS[kind]) throw new Refused(400, 'Élément inconnu');
    const shape = checkPoints(kind, points), fields = Object.keys(FIELDS);
    const { id } = await alreadySaved('drawings', req)
        || await db.run(`INSERT INTO drawings (project_id, scenario_id, kind, points, user_id, client_key, ${fields.join(', ')}) VALUES (?, ?, ?, ?, ?, ?${', ?'.repeat(fields.length)})`,
            req.project.id, (await scenarioOr(req, Number(scenario) || 0)).id, kind, shape, req.user.id, keyOf(req), ...fields.map(f => FIELDS[f](req.body[f])));
    return { id };
});
change('put', '/drawings/:id', async req => {
    const drawing = await db.get('SELECT * FROM drawings WHERE id = ? AND project_id = ? AND hidden = 0', req.params.id, req.project.id);
    if (!drawing) throw new Refused(404, 'Cet élément a été supprimé entre-temps');
    const sent = Object.keys(FIELDS).filter(f => req.body?.[f] !== undefined);
    const points = req.body?.points === undefined ? drawing.points : checkPoints(drawing.kind, req.body.points);
    // The previous version stays in the database, hidden
    const columns = 'project_id, scenario_id, kind, name, category, color, icon, description, points, user_id, created_at';
    await db.run(`INSERT INTO drawings (${columns}, hidden, copied_from) SELECT ${columns}, 1, id FROM drawings WHERE id = ?`, drawing.id);
    await db.run(`UPDATE drawings SET points = ?${sent.map(f => `, ${f} = ?`).join('')} WHERE id = ?`, points, ...sent.map(f => FIELDS[f](req.body[f])), drawing.id);
});
change('delete', '/drawings/:id', async req => {
    const { changes } = await db.run(`UPDATE drawings SET hidden = 1 WHERE id = ? AND project_id = ?
        AND (? OR user_id = ? OR scenario_id IN (SELECT id FROM scenarios WHERE user_id = ?))`, req.params.id, req.project.id, isAdmin(req.user), req.user.id, req.user.id);
    if (!changes) throw new Refused(403, 'Seul son auteur ou l’administrateur peut supprimer cet élément');
});

// Scenarios
change('post', '/scenarios', async req => {
    const name = text(req.body?.name, 80), from = req.body?.from ? await scenarioOf(req, req.body.from) : null;
    if (!name) throw new Refused(400, 'Le nom est obligatoire');
    if (req.body?.from && !from) throw new Refused(404, 'Le scénario à copier n’existe plus');
    const { id } = await db.run('INSERT INTO scenarios (project_id, name, user_id) VALUES (?, ?, ?)', req.project.id, name, req.user.id);
    // Only numbers read from the database are inserted in this text
    if (from) await db.exec(`BEGIN;
        INSERT INTO drawings (project_id, scenario_id, kind, name, category, color, icon, description, points, user_id, created_at, copied_from)
            SELECT project_id, ${id}, kind, name, category, color, icon, description, points, user_id, created_at, id FROM drawings WHERE scenario_id = ${from.id} AND hidden = 0 ORDER BY id;
        INSERT INTO messages (project_id, ref, content, user_id, created_at)
            SELECT m.project_id, 'drawing:' || d.id, m.content, m.user_id, m.created_at FROM drawings d JOIN messages m ON m.ref = 'drawing:' || d.copied_from AND m.project_id = d.project_id
            WHERE d.scenario_id = ${id} AND m.hidden = 0 ORDER BY m.id;
        INSERT INTO ratings (project_id, ref, rating, user_id, updated_at)
            SELECT r.project_id, 'drawing:' || d.id, r.rating, r.user_id, r.updated_at FROM drawings d JOIN ratings r ON r.ref = 'drawing:' || d.copied_from AND r.project_id = d.project_id
            WHERE d.scenario_id = ${id};
        COMMIT;`);
    return { id };
});
const theScenario = async req => {
    const scenario = await scenarioOf(req, req.params.id);
    if (!scenario) throw new Refused(404, 'Ce scénario n’existe plus');
    return scenario;
};
change('put', '/scenarios/:id', async req => {
    const { id } = await theScenario(req), name = text(req.body?.name, 80);
    if (!name) throw new Refused(400, 'Le nom est obligatoire');
    await db.run('UPDATE scenarios SET name = ? WHERE id = ?', name, id);
});
change('post', '/scenarios/:id/show', async req => { // every open map switches to it
    await db.run('UPDATE projects SET shown_scenario = ?, shown_by = ?, shown_count = shown_count + 1 WHERE id = ?', (await theScenario(req)).id, req.user.username, req.project.id);
});
change('delete', '/scenarios/:id', async req => {
    const scenario = await theScenario(req);
    if (!isAdmin(req.user) && scenario.user_id !== req.user.id) throw new Refused(403, 'Seul son créateur ou l’administrateur peut supprimer ce scénario');
    if ((await db.get('SELECT COUNT(*) AS n FROM scenarios WHERE project_id = ? AND archived = 0', req.project.id)).n < 2) throw new Refused(409, 'C’est le seul scénario du projet');
    await db.run('UPDATE scenarios SET archived = 1 WHERE id = ?', scenario.id);
});

// ---------- downloading the map data of projects, one at a time ----------
let builds = Promise.resolve();
const inTurn = job => { builds = builds.then(job).catch(err => console.error('[BUILD]', err)); };
const queueBuild = id => inTurn(() => build(id));
// Runs project-data.js in a separate process: it is heavy and may run out of memory
function prepare(p, options, onLine = () => {}) {
    return new Promise(resolve => {
        let last = '';
        const child = spawn(process.execPath, ['--max-old-space-size=700', path.join(__dirname, 'project-data.js'), path.join(DATA, p.slug), JSON.stringify(options)]);
        child.stdout.on('data', chunk => chunk.toString().split('\n').filter(Boolean).forEach(line => {
            console.log(`[BUILD ${p.slug}] ${line}`);
            last = line;
            onLine(line);
        }));
        child.stderr.on('data', chunk => console.error(`[BUILD ${p.slug}] ${chunk}`));
        child.on('error', err => resolve({ code: 1, last: err.message }));
        child.on('close', code => resolve({ code, last }));
    }).catch(err => ({ code: 1, last: err.message }));
}
async function build(id) {
    const p = await db.get('SELECT * FROM projects WHERE id = ?', id);
    const setStatus = (status, detail) => db.run('UPDATE projects SET status = ?, status_detail = ? WHERE id = ?', status, detail, id);
    let progress = Promise.resolve(); // status updates, kept in order
    const { code, last } = await prepare(p, { lat: p.lat, lng: p.lng, radius: p.radius }, line => { progress = progress.then(() => setStatus('building', line)).catch(() => {}); });
    await progress;
    await setStatus(code === 0 ? 'ready' : 'error', code === 0 ? last : last || 'Arrêt inattendu');
}
// The project stays usable meanwhile, and keeps its parcels if this fails
const UNCHANGED = 'Les parcelles n’ont pas changé : ';
async function changeArea(id, area, mode) {
    const p = await db.get('SELECT * FROM projects WHERE id = ?', id);
    const { code, last } = await prepare(p, { area, mode, keep: await parcelsInUse(id) });
    const before = p.status_detail.split(' · ').filter(part => !part.startsWith(UNCHANGED));
    if (code !== 0) return db.run(`UPDATE projects SET status = 'ready', status_detail = ? WHERE id = ?`, [UNCHANGED + (last || 'arrêt inattendu'), ...before].join(' · '), id);
    await db.run(`UPDATE projects SET status = 'ready', status_detail = ? WHERE id = ?`, [last, ...before.slice(1)].join(' · '), id);
    if (mode === 'keep') await db.run('UPDATE projects SET area_lat = ?, area_lng = ?, area_radius = ? WHERE id = ?', area.lat, area.lng, area.radius, id);
}

// ---------- addresses ----------
const files = { index: false, cacheControl: false }; // keep the header set above
app.use('/api', site);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/assets', express.static(path.join(__dirname, 'assets'), files));

// Scripts and styles are at /v/<version>/, the same address for all the projects. The version changes with any of the files, so browsers
// keep them without asking again, and a page never mixes those of two releases. Only the pages themselves are asked for each time.
function publicFiles() {
    const files = fs.readdirSync(PUBLIC, { recursive: true, withFileTypes: true }).filter(f => f.isFile() && !f.name.endsWith('.md')).map(f => path.relative(PUBLIC, path.join(f.parentPath ?? f.path, f.name))).sort();
    const stamps = files.map(f => { const { size, mtimeMs } = fs.statSync(path.join(PUBLIC, f)); return `${f} ${size} ${mtimeMs}`; });
    return { files, version: crypto.createHash('sha256').update(stamps.join('\n')).digest('hex').slice(0, 12) };
}
function sendPage(res, name, root) { // root: relative, from the page to the site
    const { version } = publicFiles();
    res.type('html').send(fs.readFileSync(path.join(PUBLIC, name), 'utf8').replace(/(href|src)="([\w./-]+\.(?:js|css|woff2))"/g, `$1="${root}v/${version}/$2"`));
}
const versioned = express.Router({ mergeParams: true });
versioned.use((req, res, next) => {
    const { files, version } = publicFiles();
    req.files = files;
    req.current = req.params.version === version; // otherwise asked by a page opened before the last deploy: it gets the files of today
    if (req.current) res.set('Cache-Control', 'public, max-age=31536000, immutable');
    next();
});
versioned.get('/files.json', (req, res, next) => { if (req.current) res.json(req.files.filter(f => f !== 'sw.js')); else next(); }); // what sw.js keeps
versioned.get('/home.html', (req, res) => sendPage(res, 'home.html', ''));
versioned.get('/map.html', (req, res) => sendPage(res, 'map.html', '../'));
// Not the usual ETag: the first sw.js (24 to 30 December 2026) breaks the page with the files that it is told are the same, and it is still on
// devices that haven't come back since. With another ETag it downloads them once more, then sw.js is replaced.
const setHeaders = (res, file, { size, mtimeMs }) => res.set('ETag', `W/"2-${size.toString(16)}-${Math.floor(mtimeMs).toString(16)}"`);
versioned.use(express.static(PUBLIC, { ...files, setHeaders }), (req, res) => res.status(404).set('Cache-Control', 'no-store').json({ error: 'Not found' }));
app.use('/v/:version', versioned);

app.get('/', (req, res) => sendPage(res, 'home.html', ''));
app.use(express.static(PUBLIC, files));

app.use('/:slug', (req, res, next) => {
    req.slug = req.params.slug;
    if (!SLUG.test(req.slug) || RESERVED.has(req.slug)) return res.status(404).send('Page introuvable');
    next();
});
app.get('/:slug', (req, res) => {
    const [page, query] = req.originalUrl.split('?');
    // relative, because the reverse proxy adds a prefix that the app doesn't know
    if (!page.endsWith('/')) return res.redirect(`${req.slug}/${query ? '?' + query : ''}`);
    sendPage(res, 'map.html', '../');
});
app.use('/:slug/api', accounts, requireAuth, async (req, res, next) => {
    req.project = await db.get(`SELECT * FROM projects WHERE slug = ? AND archived = 0 AND ${canSee}`, req.slug, isAdmin(req.user), req.user.id);
    if (!req.project) return res.status(404).json({ error: 'Projet introuvable, ou vous n’y avez pas accès' });
    next();
}, project);
app.use('/:slug/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/:slug/assets', express.static(path.join(__dirname, 'assets'), files));
app.use('/:slug', express.static(PUBLIC, files));

app.use((err, req, res, next) => {
    if (!(err instanceof Refused)) console.error(`[ERROR] ${req.method} ${req.originalUrl}`, err);
    if (!res.headersSent) res.status(err.status || 500).json({ error: err.status ? err.message : 'Erreur du serveur' });
});

(async () => {
    db = await openDatabase('database.sqlite');
    if (!await db.get('SELECT 1 FROM users WHERE id = 1')) {
        if (!process.env.DEFAULT_ADMIN_PASSWORD) throw new Error('DEFAULT_ADMIN_PASSWORD is missing in .env, it is needed to create the admin account');
        await db.run(`INSERT INTO users (id, username, password) VALUES (1, 'admin', ?)`, await bcrypt.hash(process.env.DEFAULT_ADMIN_PASSWORD, 10));
    }
    for (const { id } of await db.all(`SELECT id FROM projects WHERE status = 'building'`)) queueBuild(id); // interrupted by a restart
    await db.run(`UPDATE projects SET status = 'ready' WHERE status = 'updating'`); // same: its parcels have not changed
    app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
})().catch(err => { console.error(err.message); process.exit(1); });
