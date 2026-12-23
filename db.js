// SQLite access: promise helpers and the schema. Every user-made row belongs to a project.
const sqlite3 = require('sqlite3');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE,
    password TEXT
);
CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE NOT NULL,          -- its address: /<slug>/
    name TEXT NOT NULL,
    marker TEXT NOT NULL,               -- label of the centre marker
    icon TEXT NOT NULL DEFAULT '📍',
    lat REAL NOT NULL,
    lng REAL NOT NULL,
    zoom INTEGER NOT NULL DEFAULT 16,
    radius INTEGER NOT NULL,            -- parcels are loaded up to this distance (m)
    status TEXT NOT NULL DEFAULT 'building',  -- building | ready | error
    status_detail TEXT NOT NULL DEFAULT '',
    archived INTEGER NOT NULL DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS project_members (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (project_id, user_id)
);
CREATE TABLE IF NOT EXISTS highlighted_parcels (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    parcel_id TEXT NOT NULL,
    PRIMARY KEY (project_id, parcel_id)
);
CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    parcel_id TEXT,
    user_id INTEGER REFERENCES users(id),
    type TEXT,
    content TEXT,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_notes_parcel ON notes(project_id, parcel_id);
CREATE TABLE IF NOT EXISTS public_notes (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    parcel_id TEXT NOT NULL,
    content TEXT,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    user_id INTEGER REFERENCES users(id),
    PRIMARY KEY (project_id, parcel_id)
);
CREATE TABLE IF NOT EXISTS lines (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    color TEXT,
    type TEXT,
    coordinates TEXT,
    distance REAL,
    user_id INTEGER REFERENCES users(id),
    is_hidden INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS surfaces (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    name TEXT,
    category TEXT,
    color TEXT,
    coordinates TEXT,
    user_id INTEGER REFERENCES users(id),
    is_hidden INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS lieux_dits (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    title TEXT,
    description TEXT,
    icon TEXT DEFAULT '📌',
    lat REAL,
    lng REAL,
    user_id INTEGER REFERENCES users(id),
    is_hidden INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS entity_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER NOT NULL REFERENCES projects(id),
    entity_ref TEXT,                    -- line:<id>, lieu:<id> or surface:<id>
    content TEXT,
    user_id INTEGER REFERENCES users(id),
    is_hidden INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_comments_ref ON entity_comments(project_id, entity_ref);
CREATE TABLE IF NOT EXISTS global_ratings (
    project_id INTEGER NOT NULL REFERENCES projects(id),
    entity_ref TEXT NOT NULL,           -- same as comments, or parcel:<id>
    rating INTEGER,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    user_id INTEGER REFERENCES users(id),
    PRIMARY KEY (project_id, entity_ref)
);
-- Journals read by the open maps every 5 s to follow what the others draw.
-- Rows are never really deleted (is_hidden), so an insert or update is all there is to log.
${['line', 'surface'].map(e => `
CREATE TABLE IF NOT EXISTS ${e}_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    ${e}_id INTEGER,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE TRIGGER IF NOT EXISTS ${e}s_after_insert AFTER INSERT ON ${e}s
    BEGIN INSERT INTO ${e}_events (${e}_id) VALUES (NEW.id); END;
CREATE TRIGGER IF NOT EXISTS ${e}s_after_update AFTER UPDATE ON ${e}s
    BEGIN INSERT INTO ${e}_events (${e}_id) VALUES (NEW.id); END;`).join('')}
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
        exec: sql => new Promise((resolve, reject) => raw.exec(sql, err => err ? reject(err) : resolve())),
        close: () => new Promise((resolve, reject) => raw.close(err => err ? reject(err) : resolve()))
    };
    await db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;' + SCHEMA);
    return db;
}

module.exports = { openDatabase };
