// SQLite access: promise helpers and the schema. Every user-made row belongs to a project.
const sqlite3 = require('sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE COLLATE NOCASE NOT NULL,
    password TEXT NOT NULL,             -- bcrypt
    valid_from INTEGER NOT NULL DEFAULT 0 -- logins older than this (unix time) are refused
);
CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,          -- its address: /<slug>/
    name TEXT NOT NULL,
    marker TEXT NOT NULL,               -- label of the centre marker
    icon TEXT NOT NULL DEFAULT '📌',
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    zoom INTEGER NOT NULL DEFAULT 16,
    radius INTEGER NOT NULL,            -- parcels are loaded up to this distance (m)
    status TEXT NOT NULL DEFAULT 'building',  -- building | ready | error
    status_detail TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 1,      -- grows with every change; open maps poll it
    shown_scenario INTEGER,             -- the scenario last shown to everyone...
    shown_by TEXT,                      -- ...by whom...
    shown_count INTEGER NOT NULL DEFAULT 0,   -- ...and how many times that happened
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (project_id, user_id)
);

-- What is known about the parcels is common to all the scenarios of the project
CREATE TABLE IF NOT EXISTS highlighted_parcels (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    parcel_id TEXT NOT NULL,
    PRIMARY KEY (project_id, parcel_id)
);
CREATE TABLE IF NOT EXISTS parcel_notes (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    parcel_id TEXT NOT NULL,
    content TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id),
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (project_id, parcel_id)
);

-- A scenario is one version of what is drawn on the map
CREATE TABLE IF NOT EXISTS scenarios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    name TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id),
    archived INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS drawings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    scenario_id INTEGER NOT NULL REFERENCES scenarios(id),
    kind TEXT NOT NULL CHECK (kind IN ('line', 'zone', 'place')),
    name TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT '',  -- lines and zones
    color TEXT NOT NULL DEFAULT '',     -- lines and zones
    icon TEXT NOT NULL DEFAULT '',      -- places
    description TEXT NOT NULL DEFAULT '',
    points TEXT NOT NULL,               -- JSON [[lat, lng], ...], a single one for a place
    user_id INTEGER REFERENCES users(id),
    hidden INTEGER NOT NULL DEFAULT 0,  -- deleted: nothing is ever erased
    copied_from INTEGER,
    client_key TEXT,                    -- given by the device: sent twice, it is saved once
    old_ref TEXT,                       -- number on the former separate sites, for the links shared then
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_drawings ON drawings(project_id, scenario_id);

-- Messages and ratings are attached to 'parcel:<id>' or 'drawing:<id>'
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    ref TEXT NOT NULL,
    content TEXT NOT NULL,
    user_id INTEGER REFERENCES users(id),
    hidden INTEGER NOT NULL DEFAULT 0,
    client_key TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_messages ON messages(project_id, ref);
CREATE TABLE IF NOT EXISTS ratings (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    ref TEXT NOT NULL,
    rating INTEGER NOT NULL,            -- 1 to 5
    user_id INTEGER REFERENCES users(id),
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (project_id, ref)
);
`;

// Opens the database and creates what is missing. To change an existing table, add an
// ALTER TABLE after the schema, guarded by PRAGMA table_info.
async function openDatabase(file) {
    const raw = await new Promise((resolve, reject) => {
        const db = new sqlite3.Database(file, err => err ? reject(err) : resolve(db));
    });
    const call = (method, sql, params) => new Promise((resolve, reject) => {
        raw[method](sql, params, function (err, rows) {
            if (err) reject(err);
            else resolve(method === 'run' ? { id: this.lastID, changes: this.changes } : rows);
        });
    });
    const db = {
        run: (sql, ...params) => call('run', sql, params),
        get: (sql, ...params) => call('get', sql, params),
        all: (sql, ...params) => call('all', sql, params),
        exec: sql => new Promise((resolve, reject) => raw.exec(sql, err => err ? reject(err) : resolve())), // runs alone, not interleaved
        close: () => new Promise((resolve, reject) => raw.close(err => err ? reject(err) : resolve()))
    };
    await db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;' + SCHEMA);
    return db;
}

module.exports = { openDatabase };
