require('dotenv').config({ quiet: true });
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { openDatabase } = require('./db');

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
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => {
    console.log(`${new Date().toLocaleTimeString('fr-FR', { timeZone: 'Europe/Paris' })} - ${req.method} ${req.originalUrl}`);
    next();
});

// ---------- accounts ----------
const isAdmin = user => user.username === 'admin';

function requireAuth(req, res, next) {
    const token = (req.headers.authorization || '').split(' ')[1];
    jwt.verify(token || '', SECRET_KEY, (err, user) => {
        if (err) return res.status(401).json({ error: 'Unauthorized' });
        req.user = user;
        next();
    });
}

function requireAdmin(req, res, next) {
    if (!isAdmin(req.user)) return res.status(403).json({ error: 'Réservé à l’administrateur' });
    next();
}

// Served both at /api and at /<project>/api, so that the map page only talks to its own address
const accounts = express.Router();
accounts.post('/login', async (req, res) => {
    const { username, password } = req.body || {};
    const user = await db.get('SELECT * FROM users WHERE username = ?', String(username || ''));
    if (!user || !await bcrypt.compare(String(password || ''), user.password)) {
        return res.status(401).json({ error: 'Nom d’utilisateur ou mot de passe incorrect' });
    }
    const token = jwt.sign({ id: user.id, username: user.username }, SECRET_KEY, { expiresIn: '1y' });
    res.json({ token, username: user.username });
});
accounts.get('/me', requireAuth, (req, res) => res.json({ username: req.user.username, admin: isAdmin(req.user) }));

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
    res.json(rows.map(p => ({ slug: p.slug, name: p.name, marker: p.marker, icon: p.icon, lat: p.lat, lng: p.lng, radius: p.radius, status: p.status, statusDetail: p.status_detail })));
});

const RESERVED = new Set(['api', 'assets', 'data']);
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
async function newSlug(name) {
    const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '') || 'projet';
    for (let i = 1; ; i++) {
        const slug = i === 1 ? base : `${base}-${i}`;
        if (!RESERVED.has(slug) && !await db.get('SELECT 1 FROM projects WHERE slug = ?', slug)) return slug;
    }
}

site.post('/projects', requireAdmin, async (req, res) => {
    const text = (v, max) => String(v || '').trim().slice(0, max);
    const name = text(req.body?.name, 80), lat = Number(req.body?.lat), lng = Number(req.body?.lng), radius = Math.round(Number(req.body?.radius));
    if (!name) return res.status(400).json({ error: 'Le nom est obligatoire' });
    if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return res.status(400).json({ error: 'Choisissez le centre sur la carte' });
    if (!(radius >= 100 && radius <= 3000)) return res.status(400).json({ error: 'Le rayon doit être entre 100 et 3000 m' });
    const slug = await newSlug(name);
    const { id } = await db.run('INSERT INTO projects (slug, name, marker, icon, lat, lng, radius) VALUES (?, ?, ?, ?, ?, ?, ?)',
        slug, name, text(req.body.marker, 80) || name, text(req.body.icon, 8) || '📍', lat, lng, radius);
    await db.run('INSERT INTO project_members (project_id, user_id) VALUES (?, ?)', id, req.user.id);
    queueBuild(id);
    res.status(201).json({ slug });
});

site.post('/projects/:slug/build', requireAdmin, async (req, res) => { // retry after an error
    const { changes } = await db.run(`UPDATE projects SET status = 'building', status_detail = '' WHERE slug = ? AND status = 'error'`, req.params.slug);
    if (!changes) return res.status(409).json({ error: 'Rien à relancer pour ce projet' });
    queueBuild((await db.get('SELECT id FROM projects WHERE slug = ?', req.params.slug)).id);
    res.json({ success: true });
});

site.delete('/projects/:slug', requireAdmin, async (req, res) => { // hidden, nothing is erased
    const { changes } = await db.run('UPDATE projects SET archived = 1 WHERE slug = ?', req.params.slug);
    res.json({ success: changes > 0 });
});

site.get('/users', requireAdmin, async (req, res) => {
    const users = await db.all('SELECT id, username FROM users ORDER BY id');
    const members = await db.all('SELECT user_id, slug FROM project_members JOIN projects ON projects.id = project_id');
    res.json(users.map(u => ({ ...u, projects: members.filter(m => m.user_id === u.id).map(m => m.slug) })));
});

async function setMemberships(userId, slugs) {
    await db.run('DELETE FROM project_members WHERE user_id = ? AND project_id IN (SELECT id FROM projects WHERE archived = 0)', userId);
    for (const slug of Array.isArray(slugs) ? slugs : []) {
        await db.run('INSERT OR IGNORE INTO project_members (project_id, user_id) SELECT id, ? FROM projects WHERE slug = ?', userId, String(slug));
    }
}

site.post('/users', requireAdmin, async (req, res) => {
    const username = String(req.body?.username || '').trim(), password = String(req.body?.password || '');
    if (!username || password.length < 8) return res.status(400).json({ error: 'Il faut un nom et un mot de passe d’au moins 8 caractères' });
    if (await db.get('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE', username)) return res.status(409).json({ error: 'Ce nom existe déjà' });
    const { id } = await db.run('INSERT INTO users (username, password) VALUES (?, ?)', username, await bcrypt.hash(password, 10));
    await setMemberships(id, req.body.projects);
    res.status(201).json({ id, username });
});

site.put('/users/:id/projects', requireAdmin, async (req, res) => {
    if (!await db.get('SELECT 1 FROM users WHERE id = ?', req.params.id)) return res.status(404).json({ error: 'Compte introuvable' });
    await setMemberships(req.params.id, req.body?.projects);
    res.json({ success: true });
});

// ---------- one project: /<slug>/api ----------
// req.project is always set here, and every query must filter on it.
const project = express.Router();

const layersOf = slug => {
    const has = f => fs.existsSync(path.join(DATA, slug, f));
    return { cadastre: has('cadastre.json'), slope: has('slope.json'), terrain: has('3d/meta.json') };
};
project.get('/project', async (req, res) => {
    const p = req.project;
    const highlighted = await db.all('SELECT parcel_id FROM highlighted_parcels WHERE project_id = ?', p.id);
    res.json({
        slug: p.slug, name: p.name, marker: p.marker, icon: p.icon, lat: p.lat, lng: p.lng, zoom: p.zoom,
        status: p.status, statusDetail: p.status_detail, layers: layersOf(p.slug),
        highlighted: highlighted.map(h => h.parcel_id), canManage: isAdmin(req.user)
    });
});

project.get('/data/*file', (req, res) => {
    const file = req.params.file.join('/');
    if (!DATA_FILES.includes(file)) return res.status(404).json({ error: 'Not found' });
    res.sendFile(file, { root: path.join(DATA, req.project.slug) }, err => { if (err && !res.headersSent) res.status(404).json({ error: 'Not found' }); });
});

project.put('/highlights/:parcelId', requireAdmin, async (req, res) => {
    if (req.body?.on) await db.run('INSERT OR IGNORE INTO highlighted_parcels (project_id, parcel_id) VALUES (?, ?)', req.project.id, req.params.parcelId);
    else await db.run('DELETE FROM highlighted_parcels WHERE project_id = ? AND parcel_id = ?', req.project.id, req.params.parcelId);
    res.json({ success: true });
});

// Notes on parcels: one shared note, and signed messages that only their author can change
project.get('/notes/:parcelId', async (req, res) => {
    res.json(await db.all(`SELECT notes.*, users.username FROM notes LEFT JOIN users ON users.id = notes.user_id
        WHERE project_id = ? AND parcel_id = ? AND type = 'private' ORDER BY notes.created_at DESC`, req.project.id, req.params.parcelId));
});
project.post('/notes/:parcelId', async (req, res) => {
    const { id } = await db.run('INSERT INTO notes (project_id, parcel_id, content, type, user_id) VALUES (?, ?, ?, ?, ?)',
        req.project.id, req.params.parcelId, req.body.content, req.body.type || 'private', req.user.id);
    res.json({ id, success: true, user_id: req.user.id });
});
project.put('/notes/:id', async (req, res) => {
    const { changes } = await db.run('UPDATE notes SET content = ? WHERE id = ? AND user_id = ? AND project_id = ?', req.body.content, req.params.id, req.user.id, req.project.id);
    res.json({ success: changes > 0 });
});
project.delete('/notes/:id', async (req, res) => {
    const { changes } = await db.run('DELETE FROM notes WHERE id = ? AND user_id = ? AND project_id = ?', req.params.id, req.user.id, req.project.id);
    res.json({ success: changes > 0 });
});
project.get('/public-note/:parcelId', async (req, res) => {
    const note = await db.get(`SELECT public_notes.*, users.username FROM public_notes LEFT JOIN users ON users.id = public_notes.user_id
        WHERE project_id = ? AND parcel_id = ?`, req.project.id, req.params.parcelId);
    res.json(note || { content: '' });
});
project.post('/public-note/:parcelId', async (req, res) => {
    await db.run('REPLACE INTO public_notes (project_id, parcel_id, content, user_id) VALUES (?, ?, ?, ?)', req.project.id, req.params.parcelId, req.body.content, req.user.id);
    res.json({ success: true });
});

// Lines, zones and places work the same way. Deleting only hides the row.
const mine = user => isAdmin(user) ? '' : ` AND user_id = ${Number(user.id)}`;
function drawings(route, { table, fields, editable = [], category, events }) {
    const value = (body, f) => f === 'coordinates' ? JSON.stringify(body[f]) : f === 'icon' ? body[f] || '📌' : body[f];

    project.get(`/${route}`, async (req, res) => {
        res.json(await db.all(`SELECT ${table}.*, users.username FROM ${table} LEFT JOIN users ON users.id = ${table}.user_id
            WHERE project_id = ? AND is_hidden = 0`, req.project.id));
    });
    project.post(`/${route}`, async (req, res) => {
        const { id } = await db.run(`INSERT INTO ${table} (project_id, user_id, ${fields.join(', ')}) VALUES (?, ?${', ?'.repeat(fields.length)})`,
            req.project.id, req.user.id, ...fields.map(f => value(req.body, f)));
        res.json({ id });
    });
    if (editable.length) project.put(`/${route}/:id`, async (req, res) => {
        const { changes } = await db.run(`UPDATE ${table} SET ${editable.map(f => f + ' = ?').join(', ')} WHERE id = ? AND user_id = ? AND project_id = ?`,
            ...editable.map(f => value(req.body, f)), req.params.id, req.user.id, req.project.id);
        res.json({ success: changes > 0 });
    });
    project.delete(`/${route}/:id`, async (req, res) => {
        const { changes } = await db.run(`UPDATE ${table} SET is_hidden = 1 WHERE id = ? AND project_id = ?${mine(req.user)}`, req.params.id, req.project.id);
        res.json({ success: changes > 0 });
    });
    if (category) project.delete(`/${route}/category/:category`, async (req, res) => { // only one's own, even for the admin
        const { changes } = await db.run(`UPDATE ${table} SET is_hidden = 1 WHERE ${category} = ? AND user_id = ? AND project_id = ? AND is_hidden = 0`,
            req.params.category, req.user.id, req.project.id);
        res.json({ success: true, deleted: changes });
    });
    if (events) project.get(`/${route}/changes`, async (req, res) => { // what happened after event <since>
        const rows = await db.all(`SELECT ${table}.*, users.username, e.id AS event_id FROM ${events}_events e
            JOIN ${table} ON ${table}.id = e.${events}_id LEFT JOIN users ON users.id = ${table}.user_id
            WHERE e.id > ? AND project_id = ? ORDER BY e.id LIMIT ?`,
            parseInt(req.query.since, 10) || 0, req.project.id, Math.min(parseInt(req.query.limit, 10) || 100, 500));
        res.json({
            changes: rows.map(({ event_id, ...row }) => row.is_hidden
                ? { eventId: event_id, type: 'delete', [events + 'Id']: row.id }
                : { eventId: event_id, type: 'upsert', [events + 'Id']: row.id, [events]: row })
        });
    });
}
drawings('lines', { table: 'lines', fields: ['color', 'type', 'coordinates', 'distance'], category: 'type', events: 'line' });
drawings('surfaces', { table: 'surfaces', fields: ['name', 'category', 'color', 'coordinates'], editable: ['name', 'category', 'color', 'coordinates'], category: 'category', events: 'surface' });
drawings('lieux', { table: 'lieux_dits', fields: ['title', 'description', 'icon', 'lat', 'lng'], editable: ['title', 'description', 'icon'] });

// Comments and ratings point at a drawing or a parcel by reference, e.g. surface:12
const COMMENT_REF = /^(line|lieu|surface):\d+$/;
project.get('/comments/:ref', async (req, res) => {
    if (!COMMENT_REF.test(req.params.ref)) return res.status(400).json({ error: 'Invalid entity reference' });
    res.json(await db.all(`SELECT entity_comments.*, users.username FROM entity_comments LEFT JOIN users ON users.id = entity_comments.user_id
        WHERE project_id = ? AND entity_ref = ? AND is_hidden = 0 ORDER BY entity_comments.created_at`, req.project.id, req.params.ref));
});
project.post('/comments/:ref', async (req, res) => {
    const content = String(req.body.content || '').trim();
    if (!COMMENT_REF.test(req.params.ref) || !content) return res.status(400).json({ error: 'Invalid comment' });
    const { id } = await db.run('INSERT INTO entity_comments (project_id, entity_ref, content, user_id) VALUES (?, ?, ?, ?)', req.project.id, req.params.ref, content, req.user.id);
    res.json({ id, success: true });
});
project.put('/comments/:id', async (req, res) => {
    const content = String(req.body.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Empty content' });
    const { changes } = await db.run(`UPDATE entity_comments SET content = ? WHERE id = ? AND project_id = ? AND is_hidden = 0${mine(req.user)}`, content, req.params.id, req.project.id);
    res.json({ success: changes > 0 });
});
project.delete('/comments/:id', async (req, res) => {
    const { changes } = await db.run(`UPDATE entity_comments SET is_hidden = 1 WHERE id = ? AND project_id = ?${mine(req.user)}`, req.params.id, req.project.id);
    res.json({ success: changes > 0 });
});
project.get('/ratings/:ref', async (req, res) => {
    res.json(await db.get('SELECT rating FROM global_ratings WHERE project_id = ? AND entity_ref = ?', req.project.id, req.params.ref) || { rating: 0 });
});
project.post('/ratings/:ref', async (req, res) => {
    const rating = parseInt(req.body.rating, 10);
    if (!(rating >= 1 && rating <= 5)) return res.status(400).json({ error: 'Invalid rating. Must be 1 to 5.' });
    await db.run('REPLACE INTO global_ratings (project_id, entity_ref, rating, user_id) VALUES (?, ?, ?, ?)', req.project.id, req.params.ref, rating, req.user.id);
    res.json({ success: true, rating });
});

// ---------- downloading the map data of new projects, one at a time ----------
let builds = Promise.resolve();
function queueBuild(id) {
    builds = builds.then(() => build(id)).catch(err => console.error('[BUILD]', err));
}
async function build(id) {
    const p = await db.get('SELECT * FROM projects WHERE id = ?', id);
    const setStatus = (status, detail) => db.run('UPDATE projects SET status = ?, status_detail = ? WHERE id = ?', status, detail, id);
    let progress = Promise.resolve(); // status updates, kept in order
    const { code, last } = await new Promise(resolve => { // separate process: it is heavy and may run out of memory
        let last = '';
        const child = spawn(process.execPath, ['--max-old-space-size=700', path.join(__dirname, 'project-data.js'), path.join(DATA, p.slug),
            JSON.stringify({ lat: p.lat, lng: p.lng, radius: p.radius })]);
        const onOutput = chunk => chunk.toString().split('\n').filter(Boolean).forEach(line => {
            console.log(`[BUILD ${p.slug}] ${line}`);
            last = line;
            progress = progress.then(() => setStatus('building', line)).catch(() => {});
        });
        child.stdout.on('data', onOutput);
        child.stderr.on('data', chunk => console.error(`[BUILD ${p.slug}] ${chunk}`));
        child.on('error', err => resolve({ code: 1, last: err.message }));
        child.on('close', code => resolve({ code, last }));
    });
    await progress;
    await setStatus(code === 0 ? 'ready' : 'error', code === 0 ? last : last || 'Arrêt inattendu');
}

// ---------- addresses ----------
app.use('/api', site);
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/assets', express.static(path.join(__dirname, 'assets')));
app.get('/', (req, res) => res.sendFile(path.join(PUBLIC, 'home.html')));
app.use(express.static(PUBLIC, { index: false }));

app.use('/:slug', (req, res, next) => {
    req.slug = req.params.slug;
    if (!SLUG.test(req.slug) || RESERVED.has(req.slug)) return res.status(404).send('Page introuvable');
    next();
});
app.get('/:slug', (req, res) => {
    const [page, query] = req.originalUrl.split('?');
    // relative, because the reverse proxy adds a prefix that the app doesn't know
    if (!page.endsWith('/')) return res.redirect(`${req.slug}/${query ? '?' + query : ''}`);
    res.sendFile(path.join(PUBLIC, 'map.html'));
});
app.use('/:slug/api', accounts, requireAuth, async (req, res, next) => {
    req.project = await db.get(`SELECT * FROM projects WHERE slug = ? AND archived = 0 AND ${canSee}`, req.slug, isAdmin(req.user), req.user.id);
    if (!req.project) return res.status(404).json({ error: 'Projet introuvable, ou vous n’y avez pas accès' });
    next();
}, project);
app.use('/:slug/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.use('/:slug/assets', express.static(path.join(__dirname, 'assets')));
app.use('/:slug', express.static(PUBLIC, { index: false }));

app.use((err, req, res, next) => {
    console.error(`[ERROR] ${req.method} ${req.originalUrl}`, err);
    if (!res.headersSent) res.status(err.status || 500).json({ error: err.status ? err.message : 'Erreur du serveur' });
});

(async () => {
    db = await openDatabase('database.sqlite');
    if (!await db.get(`SELECT 1 FROM users WHERE username = 'admin'`)) {
        if (!process.env.DEFAULT_ADMIN_PASSWORD) throw new Error('DEFAULT_ADMIN_PASSWORD is missing in .env, it is needed to create the admin account');
        await db.run(`INSERT INTO users (id, username, password) VALUES (1, 'admin', ?)`, await bcrypt.hash(process.env.DEFAULT_ADMIN_PASSWORD, 10));
    }
    for (const { id } of await db.all(`SELECT id FROM projects WHERE status = 'building'`)) queueBuild(id); // interrupted by a restart
    app.listen(PORT, () => console.log(`Server running on http://localhost:${PORT}`));
})().catch(err => { console.error(err.message); process.exit(1); });
