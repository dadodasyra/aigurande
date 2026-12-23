// `npm run check`: run by the CI before every deploy, and useful locally before a push.
// 1. syntax of every JS file  2. no URL that ignores BASE_PATH  3. assets exist
// 4. boots the server on a new database and exercises the API, access rights included
const { spawn, spawnSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { openDatabase } = require('../db');

const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');
const list = d => fs.readdirSync(path.join(root, d)).map(f => path.join(d, f));
const problems = [];

const frontend = list('public').filter(f => /\.(js|html)$/.test(f));
for (const f of ['server.js', 'db.js', 'project-data.js', ...list('scripts'), ...frontend].filter(f => f.endsWith('.js'))) {
    const r = spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`${f}: syntax error\n${r.stderr.trim()}`);
}
for (const f of frontend) {
    read(f).split('\n').forEach((line, i) => {
        if (/fetch\(\s*['"`]\/|(?:src|href)=["']\/(?!\/)/.test(line)) problems.push(`${f}:${i + 1}: absolute URL, prefix it with window.BASE_PATH`);
        for (const [asset] of line.matchAll(/\bassets\/[\w./-]+\.\w+/g)) {
            if (!fs.existsSync(path.join(root, asset))) problems.push(`${f}:${i + 1}: missing file ${asset}`);
        }
    });
}

async function smokeTest() {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cadastre-check-')); // the database is created in the cwd
    const port = 20000 + Math.floor(Math.random() * 20000);
    const base = `http://127.0.0.1:${port}`;
    let log = '', server;
    const start = () => {
        server = spawn(process.execPath, [path.join(root, 'server.js')], {
            cwd, env: { ...process.env, PORT: port, SECRET_KEY: 'check', DEFAULT_ADMIN_PASSWORD: 'check' }
        });
        server.stdout.on('data', d => log += d);
        server.stderr.on('data', d => log += d);
    };
    const json = (url, options = {}) => fetch(base + url, { ...options, headers: { 'Content-Type': 'application/json', ...options.headers } });
    const call = async (what, status, url, token, method = 'GET', body) => { // returns the JSON of the answer
        const res = await json(url, { method, headers: token ? { Authorization: 'Bearer ' + token } : {}, body: body && JSON.stringify(body) });
        if (res.status !== status) problems.push(`${what} (${method} ${url}): HTTP ${res.status}, expected ${status}`);
        return res.json().catch(() => null);
    };
    const same = (what, value, expected) => {
        if (JSON.stringify(value) !== JSON.stringify(expected)) problems.push(`${what}: got ${JSON.stringify(value)}, expected ${JSON.stringify(expected)}`);
    };
    try {
        // Two projects that are already built, so that the check doesn't download anything
        const db = await openDatabase(path.join(cwd, 'database.sqlite'));
        for (const slug of ['one', 'two']) await db.run(`INSERT INTO projects (slug, name, marker, lat, lng, radius, status) VALUES (?, ?, 'x', 48, 7, 500, 'ready')`, slug, slug);
        await db.close();
        fs.mkdirSync(path.join(cwd, 'data/one'), { recursive: true });
        fs.writeFileSync(path.join(cwd, 'data/one/cadastre.json'), '{"features":[]}');
        fs.writeFileSync(path.join(cwd, 'data/one/secret.json'), '{}');

        start();
        let login;
        for (let i = 0; i < 50 && login?.status !== 200; i++) {
            await new Promise(r => setTimeout(r, 200));
            login = await json('/api/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'check' }) }).catch(() => null);
        }
        if (login?.status !== 200) throw new Error('the server did not start or admin cannot log in');
        const admin = (await login.json()).token;

        // Pages are public, everything else needs a login
        for (const url of ['/', '/one/', '/one/app.js', '/one/assets/favicon.png']) same(`GET ${url}`, (await json(url)).status, 200);
        same('redirect to the folder', (await json('/one?x=1', { redirect: 'manual' })).headers.get('location'), 'one/?x=1');
        await call('health', 200, '/api/health');
        for (const url of ['/api/me', '/api/projects', '/api/users', ...['project', 'data/cadastre.json', 'lines', 'lines/changes', 'surfaces', 'surfaces/changes',
            'lieux', 'notes/x', 'public-note/x', 'comments/line:1', 'ratings/x'].map(u => '/one/api/' + u)]) await call('without login', 401, url);
        await call('bad token', 401, '/api/me', 'nope');
        await call('unknown project', 404, '/three/api/project', admin);
        same('admin', await call('me', 200, '/one/api/me', admin), { username: 'admin', admin: true });

        // An account only reaches its own projects, and manages nothing
        const { id } = await call('new account', 201, '/api/users', admin, 'POST', { username: 'bob', password: 'password', projects: ['one'] });
        const bob = (await call('login', 200, '/api/login', null, 'POST', { username: 'bob', password: 'password' })).token;
        same('projects of bob', (await call('projects', 200, '/api/projects', bob)).map(p => p.slug), ['one']);
        await call('project of someone else', 404, '/two/api/lines', bob);
        await call('project of someone else', 404, '/two/api/lines', bob, 'POST', {});
        for (const [method, url] of [['GET', '/api/users'], ['POST', '/api/users'], ['PUT', `/api/users/${id}/projects`], ['POST', '/api/projects'],
            ['DELETE', '/api/projects/one'], ['POST', '/api/projects/one/build'], ['PUT', '/one/api/highlights/x']]) await call('not an admin', 403, url, bob, method, method === 'GET' ? undefined : {});
        await call('project without a centre', 400, '/api/projects', admin, 'POST', { name: 'x', radius: 500 });

        // Data written in a project comes back there, and only there
        const line = { color: 'red', type: 'Eau', coordinates: [[48, 7], [48.1, 7]], distance: 3 };
        const lineId = (await call('line', 200, '/one/api/lines', bob, 'POST', line)).id;
        await call('zone', 200, '/one/api/surfaces', bob, 'POST', { name: 'z', category: 'c', color: 'red', coordinates: [[48, 7], [48.1, 7], [48, 7.1]] });
        await call('place', 200, '/one/api/lieux', bob, 'POST', { title: 't', lat: 48, lng: 7 });
        await call('note', 200, '/one/api/notes/p1', bob, 'POST', { content: 'hello', type: 'private' });
        await call('shared note', 200, '/one/api/public-note/p1', bob, 'POST', { content: 'shared' });
        await call('comment', 200, `/one/api/comments/surface:1`, bob, 'POST', { content: 'hi' });
        await call('rating', 200, '/one/api/ratings/parcel:p1', bob, 'POST', { rating: 4 });
        await call('violet parcel', 200, '/one/api/highlights/p1', admin, 'PUT', { on: true });
        for (const [url, inOne, inTwo] of [
            ['lines', r => r.map(l => [l.type, l.username]), [['Eau', 'bob']]], ['lines/changes', r => r.changes.map(c => c.type), ['upsert']],
            ['surfaces', r => r.map(s => s.name), ['z']], ['surfaces/changes', r => r.changes.length, 1], ['lieux', r => r.map(l => [l.title, l.icon]), [['t', '📌']]],
            ['notes/p1', r => r.map(n => n.content), ['hello']], ['comments/surface:1', r => r.map(c => c.content), ['hi']]
        ].map(([url, pick, expected]) => [url, [pick, expected], [pick, Array.isArray(expected) ? [] : 0]])) {
            for (const [slug, [pick, expected]] of [['one', inOne], ['two', inTwo]]) same(`${slug}/${url}`, pick(await call(url, 200, `/${slug}/api/${url}`, admin)), expected);
        }
        same('shared note', [(await call('', 200, '/one/api/public-note/p1', bob)).content, (await call('', 200, '/two/api/public-note/p1', admin)).content], ['shared', '']);
        same('rating', [await call('', 200, '/one/api/ratings/parcel:p1', bob), await call('', 200, '/two/api/ratings/parcel:p1', admin)], [{ rating: 4 }, { rating: 0 }]);
        same('violet parcels', [(await call('', 200, '/one/api/project', bob)).highlighted, (await call('', 200, '/two/api/project', admin)).highlighted], [['p1'], []]);
        same('delete through another project', await call('', 200, `/two/api/lines/${lineId}`, admin, 'DELETE'), { success: false });
        same('delete', await call('', 200, `/one/api/lines/${lineId}`, bob, 'DELETE'), { success: true });
        same('journal after a deletion', (await call('', 200, '/one/api/lines/changes?since=1', bob)).changes.map(c => c.type), ['delete']);

        // Only the known data files are served
        await call('cadastre', 200, '/one/api/data/cadastre.json', bob);
        for (const file of ['secret.json', 'slope.json', '..%2F..%2Fdatabase.sqlite', '%2e%2e/%2e%2e/database.sqlite']) await call('data file', 404, '/one/api/data/' + file, bob);
        await call('archive', 200, '/api/projects/one', admin, 'DELETE');
        await call('archived project', 404, '/one/api/project', admin);
    } catch (e) {
        problems.push(`smoke test: ${e.message}\n${log}`);
    } finally {
        server?.kill();
        fs.rmSync(cwd, { recursive: true, force: true });
    }
}

smokeTest().then(() => {
    if (problems.length) {
        console.error(problems.join('\n'));
        process.exit(1);
    }
    console.log('All checks passed');
});
