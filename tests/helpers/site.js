// Starts the real server on a new database, in a temporary folder: the database and data/ are in the current folder of the process.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { openDatabase } = require('../../db');
const { CENTRE, cadastre } = require('./fixtures');

const ROOT = path.join(__dirname, '../..');
const FAKE_IGN = '--import ' + pathToFileURL(path.join(__dirname, 'fake-ign.mjs')).href;
const ADMIN_PASSWORD = 'admin-password';

// Nothing may be left behind, even when the tests are interrupted: the browser is closed by Playwright on 'exit' as well
const cleanups = new Set();
process.on('exit', () => cleanups.forEach(clean => clean()));
for (const [signal, number] of [['SIGINT', 2], ['SIGTERM', 15], ['SIGHUP', 1]]) process.on(signal, () => process.exit(128 + number));
const runner = process.ppid; // killed without a chance to tell: stop as well
setInterval(() => { if (process.ppid !== runner) process.exit(1); }, 500).unref();

function temporaryFolder() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cadastre-test-'));
    cleanups.add(() => fs.rmSync(folder, { recursive: true, force: true }));
    return folder;
}
const freePort = () => new Promise((resolve, reject) => {
    const probe = net.createServer().on('error', reject).listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

// projects: slugs of projects that are already built. env: more variables for the server. copy: runs a copy of the code, in site.code, that a test can change
async function startSite({ projects = ['one', 'two'], env = {}, copy = false } = {}) {
    const cwd = temporaryFolder(), port = await freePort(), base = `http://127.0.0.1:${port}`;
    const site = { base, cwd, log: '', code: copy ? temporaryFolder() : ROOT };
    if (copy) {
        for (const name of ['server.js', 'db.js', 'project-data.js', 'package.json', 'assets', 'public']) fs.cpSync(path.join(ROOT, name), path.join(site.code, name), { recursive: true });
        fs.symlinkSync(path.join(ROOT, 'node_modules'), path.join(site.code, 'node_modules'));
    }
    let server = null;

    // Direct access to the database, to prepare something or to look at what is really saved
    site.db = async use => {
        const db = await openDatabase(path.join(cwd, 'database.sqlite'));
        try { return await use(db); } finally { await db.close(); }
    };
    site.addProject = async (slug, files = { 'cadastre.json': JSON.stringify(cadastre) }) => {
        const project = await site.db(async db => {
            const { id } = await db.run(`INSERT INTO projects (slug, name, marker, lat, lng, radius, status) VALUES (?, ?, 'Repère', ?, ?, 500, 'ready')`, slug, 'Projet ' + slug, CENTRE.lat, CENTRE.lng);
            const scenario = await db.run(`INSERT INTO scenarios (project_id, name, user_id) VALUES (?, 'Plan de base', NULL)`, id);
            return { id, slug, scenario: scenario.id };
        });
        for (const [file, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(cwd, 'data', slug, file)), { recursive: true });
            fs.writeFileSync(path.join(cwd, 'data', slug, file), content);
        }
        return project;
    };

    // as(token): calls that return the JSON of the answer and throw when refused, .status() to look at the refusal
    site.request = (method, url, { token, body, headers, ...options } = {}) => fetch(base + url, {
        method, ...options, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
        headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers }
    });
    site.as = token => {
        const call = async (method, url, body) => {
            const res = await site.request(method, url, { token, body }), answer = await res.json().catch(() => null);
            if (!res.ok) throw Object.assign(new Error(`${method} ${url}: HTTP ${res.status} ${answer?.error || ''}`), { status: res.status });
            return answer;
        };
        return {
            token, get: url => call('GET', url), post: (url, body = {}) => call('POST', url, body), put: (url, body = {}) => call('PUT', url, body), delete: url => call('DELETE', url),
            status: async (method, url, body) => { const res = await site.request(method, url, { token, body }); await res.arrayBuffer(); return res.status; }
        };
    };
    site.login = async (username, password) => site.as((await site.as().post('/api/login', { username, password })).token);
    // A new account with access to these projects, logged in
    site.newUser = async (username, projectsOfUser = ['one'], password = 'password') => {
        const { id } = await site.admin.post('/api/users', { username, password, projects: projectsOfUser });
        return Object.assign(await site.login(username, password), { id, username });
    };

    site.start = async () => {
        server = spawn(process.execPath, [path.join(site.code, 'server.js')], {
            cwd, detached: true, // in its own group, with the preparation of projects that it may have started
            env: { ...process.env, NODE_OPTIONS: FAKE_IGN, PORT: port, SECRET_KEY: 'test', DEFAULT_ADMIN_PASSWORD: ADMIN_PASSWORD, ...env }
        });
        const { pid } = server;
        for (const output of [server.stdout, server.stderr]) output.on('data', data => { site.log += data; });
        const kill = () => { try { process.kill(-pid, 'SIGKILL'); } catch { /* already gone */ } };
        cleanups.add(kill);
        server.on('exit', () => { kill(); cleanups.delete(kill); });
        for (const limit = Date.now() + 15000; ; await new Promise(r => setTimeout(r, 50))) {
            if (server.exitCode !== null || Date.now() > limit) throw new Error('the server did not start\n' + site.log);
            if ((await fetch(base + '/api/health').catch(() => null))?.ok) return;
        }
    };
    site.halt = () => new Promise(resolve => { if (server.exitCode !== null || server.signalCode) resolve(); else { server.on('exit', resolve); server.kill(); } });
    site.stop = async () => { await site.halt(); fs.rmSync(cwd, { recursive: true, force: true }); };

    for (const slug of projects) await site.addProject(slug);
    await site.start();
    site.admin = await site.login('admin', ADMIN_PASSWORD);
    return site;
}

// Waits until check() returns something true, and returns it
async function until(check, what = 'the expected result', seconds = 15) {
    for (const limit = Date.now() + seconds * 1000; ; await new Promise(r => setTimeout(r, 50))) {
        const result = await check();
        if (result) return result;
        if (Date.now() > limit) throw new Error(`${what} did not come within ${seconds} s`);
    }
}

module.exports = { ADMIN_PASSWORD, FAKE_IGN, ROOT, startSite, temporaryFolder, until };
