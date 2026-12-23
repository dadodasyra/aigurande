// `npm run check`: run by the CI before every deploy, and useful locally before a push.
// 1. syntax of every JS file  2. no absolute URL  3. assets exist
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
    const r = f.startsWith('public') // ES modules
        ? spawnSync(process.execPath, ['--input-type=module', '--check'], { encoding: 'utf8', input: read(f) })
        : spawnSync(process.execPath, ['--check', path.join(root, f)], { encoding: 'utf8' });
    if (r.status !== 0) problems.push(`${f}: syntax error\n${r.stderr.trim()}`);
}
for (const f of frontend) {
    read(f).split('\n').forEach((line, i) => {
        if (/fetch\(\s*['"`]\/|(?:src|href)=["']\/(?!\/)/.test(line) && !/apiFetch\(/.test(line)) problems.push(`${f}:${i + 1}: absolute URL, use api() or a relative link`);
        for (const [, file] of line.matchAll(/(?:from |import\()'\.\/([^']+)'|(?:src|href)="([\w./-]+\.(?:js|css))"/g)) if (file && !fs.existsSync(path.join(root, 'public', file))) problems.push(`${f}:${i + 1}: missing file ${file}`);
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
        for (const slug of ['one', 'two']) {
            const { id } = await db.run(`INSERT INTO projects (slug, name, marker, lat, lng, radius, status) VALUES (?, ?, 'x', 48, 7, 500, 'ready')`, slug, slug);
            await db.run('INSERT INTO scenarios (project_id, name) VALUES (?, ?)', id, 'Base');
        }
        // Shapes of the first site had every point twice: corrected at the next start, once
        await db.run(`INSERT INTO drawings (id, project_id, scenario_id, kind, points) VALUES (900, 2, 2, 'line', '[[48,7],[48,7],[48.1,7],[48.1,7]]')`);
        await db.exec('PRAGMA user_version = 0');
        await db.close();
        const again = await openDatabase(path.join(cwd, 'database.sqlite'));
        same('old points corrected', (await again.get('SELECT points FROM drawings WHERE id = 900')).points, '[[48,7],[48.1,7]]');
        await again.run('DELETE FROM drawings WHERE id = 900');
        await again.close();
        fs.mkdirSync(path.join(cwd, 'data/one'), { recursive: true });
        const square = (id, east) => ({ type: 'Feature', id, properties: {}, geometry: { type: 'Polygon', coordinates: [[[7 + east, 48], [7.0005 + east, 48], [7.0005 + east, 48.0005], [7 + east, 48]]] } });
        fs.writeFileSync(path.join(cwd, 'data/one/cadastre.json'), JSON.stringify({ communes: { 99001: 'Near', 99002: 'Far' }, features: [square('990010000A0001', 0), square('p1', 0.05), square('990020000A0002', 0.05)] }));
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
        for (const url of ['/', '/one/', '/one/map.js', '/one/vendor/leaflet.js', '/one/assets/favicon.png']) same(`GET ${url}`, (await json(url)).status, 200);
        same('redirect to the folder', (await json('/one?x=1', { redirect: 'manual' })).headers.get('location'), 'one/?x=1');
        await call('health', 200, '/api/health');
        // Every route of server.js except login and health, so that a new one can't be forgotten here
        const source = read('server.js'), routes = [];
        for (const [, router, method, route] of source.matchAll(/^(site|accounts|project)\.(get|post|put|delete)\('([^']+)'/gm)) routes.push([router, method, route]);
        for (const [, method, route] of source.matchAll(/^change\('(\w+)', '([^']+)'/gm)) routes.push(['project', method, route]);
        same('routes found', routes.length >= 28, true);
        for (const [router, method, route] of routes) {
            if (['/login', '/health'].includes(route)) continue;
            const url = route.replace('*file', 'cadastre.json').replace(/:ref/, 'parcel:p1').replace(/:\w+/g, '1');
            for (const prefix of router === 'site' ? ['/api'] : router === 'project' ? ['/one/api'] : ['/api', '/one/api']) {
                await call('without login', 401, prefix + url, null, method.toUpperCase(), method === 'get' ? undefined : {});
            }
        }
        const forged = header => [Buffer.from(JSON.stringify(header)), Buffer.from(JSON.stringify({ id: 1, username: 'admin', iat: 2e9 }))].map(b => b.toString('base64url')).join('.') + '.';
        for (const token of ['nope', forged({ alg: 'none', typ: 'JWT' }), forged({ alg: 'HS256', typ: 'JWT' }) + 'AAAA', admin.slice(0, -3) + 'abc']) await call('bad token', 401, '/one/api/state', token);
        await call('unknown project', 404, '/three/api/project', admin);
        same('admin', await call('me', 200, '/one/api/me', admin), { username: 'admin', admin: true });

        // An account only reaches its own projects, and manages nothing
        const { id } = await call('new account', 201, '/api/users', admin, 'POST', { username: 'bob', password: 'password', projects: ['one'] });
        const logIn = (username, password, status = 200) => call('login', status, '/api/login', null, 'POST', { username, password });
        let bob = (await logIn(' Bob', 'password')).token; // phones add capitals and spaces
        same('projects of bob', (await call('projects', 200, '/api/projects', bob)).map(p => p.slug), ['one']);
        for (const [method, url] of [['GET', 'state'], ['GET', 'project'], ['GET', 'data/cadastre.json'], ['POST', 'drawings'], ['POST', 'scenarios']]) await call('project of someone else', 404, '/two/api/' + url, bob, method, method === 'GET' ? undefined : {});
        for (const [method, url] of [['GET', '/api/users'], ['POST', '/api/users'], ['PUT', `/api/users/${id}/projects`], ['PUT', '/api/users/1/password'], ['POST', '/api/projects'],
            ['DELETE', '/api/projects/one'], ['PUT', '/api/projects/one'], ['GET', '/api/projects/one/area'], ['PUT', '/api/projects/one/area'], ['POST', '/api/projects/one/build']]) await call('not an admin', 403, url, bob, method, method === 'GET' ? undefined : {});
        await call('project without a centre', 400, '/api/projects', admin, 'POST', { name: 'x', radius: 500 });

        // Data written in a project comes back there, and only there
        const state = async (slug = 'one', token = bob, scenario = 0) => call('state', 200, `/${slug}/api/state?scenario=${scenario}&revision=0`, token);
        const post = (what, url, body, token = bob, status = 200) => call(what, status, '/one/api/' + url, token, 'POST', body);
        const line = { kind: 'line', category: 'Eau', color: 'blue', points: [[48, 7], [48.1, 7]], key: 'k1' };
        const lineId = (await post('line', 'drawings', line)).id;
        same('sent twice, saved once', (await post('line', 'drawings', line)).id, lineId);
        const zone = (await post('zone', 'drawings', { kind: 'zone', name: 'z', color: 'javascript:1', points: [[48, 7], [48.1, 7], [48, 7.1]] })).id;
        const place = (await post('place', 'drawings', { kind: 'place', name: 'p', icon: '⛺', points: [[48, 7]] })).id;
        await call('delete', 200, `/one/api/drawings/${place}`, bob, 'DELETE');
        // Two points at the same place are one, and a zone doesn't repeat its first point
        const doubled = (await post('zone with doubled points', 'drawings', { kind: 'zone', name: 'd', points: [[48, 7], [48, 7], [48.1, 7], [48.1, 7], [48, 7.1], [48, 7]] })).id;
        const clean = await openDatabase(path.join(cwd, 'database.sqlite'));
        same('points kept', JSON.parse((await clean.get('SELECT points FROM drawings WHERE id = ?', doubled)).points), [[48, 7], [48.1, 7], [48, 7.1]]);
        await clean.run('UPDATE drawings SET hidden = 1 WHERE id = ?', doubled);
        await clean.close();
        await post('zone without points', 'drawings', { kind: 'zone', points: [[48, 7]] }, bob, 400);
        await post('message', 'messages/parcel:p1', { content: 'hello' });
        const message = (await post('message', `messages/drawing:${zone}`, { content: 'hi' })).id;
        await call('message on a drawing of another project', 404, `/two/api/messages/drawing:${zone}`, admin, 'POST', { content: 'hi' });
        await call('note', 200, '/one/api/parcels/p1/note', bob, 'PUT', { content: 'shared' });
        await call('rating', 200, '/one/api/ratings/parcel:p1', bob, 'PUT', { rating: 4 });
        await call('rating', 200, `/one/api/ratings/drawing:${zone}`, bob, 'PUT', { rating: 2 });
        await call('rating', 400, '/one/api/ratings/parcel:p1', bob, 'PUT', { rating: 9 });
        await call('project parcel', 200, '/one/api/parcels/p1/highlight', bob, 'PUT', { on: true });
        const view = s => [s.drawings.map(d => [d.kind, d.name, d.category, d.color, d.author]), s.messages.map(m => [m.ref, m.content]), Object.keys(s.notes), Object.entries(s.ratings).sort(), s.highlighted];
        const all = [[['line', '', 'Eau', 'blue', 'bob'], ['zone', 'z', '', '', 'bob']], [['parcel:p1', 'hello'], [`drawing:${zone}`, 'hi']], ['p1'], [[`drawing:${zone}`, 2], ['parcel:p1', 4]], ['p1']];
        const first = await state();
        same('state', view(first), all);
        same('state of the other project', view(await state('two', admin)), [[], [], [], [], []]);
        same('nothing new', await call('state', 200, `/one/api/state?scenario=${first.scenario}&revision=${first.revision}`, bob), { revision: first.revision });
        for (const [method, url, body] of [['PUT', `drawings/${lineId}`, { name: 'stolen' }], ['DELETE', `drawings/${lineId}`], ['DELETE', `messages/${message}`], ['PUT', `scenarios/${first.scenario}`, { name: 'x' }], ['POST', `scenarios/${first.scenario}/show`, {}], ['DELETE', `scenarios/${first.scenario}`], ['POST', 'scenarios', { name: 'x', from: first.scenario }]]) {
            const res = await json(`/two/api/${url}`, { method, headers: { Authorization: 'Bearer ' + admin }, body: body && JSON.stringify(body) });
            same(`${method} ${url} through another project`, res.status === 404 || res.status === 403, true);
        }

        // A project can be renamed, and its parcels limited to another circle, except those in use
        await call('rename', 200, '/api/projects/one', admin, 'PUT', { name: 'New name', marker: '' });
        await call('rename to nothing', 400, '/api/projects/one', admin, 'PUT', { name: ' ' });
        const projectOne = async () => (await call('projects', 200, '/api/projects', admin)).find(p => p.slug === 'one');
        same('renamed', [(await projectOne()).name, (await projectOne()).marker], ['New name', 'New name']);
        await call('area without a centre', 400, '/api/projects/one/area', admin, 'PUT', { radius: 300 });
        await call('area too large', 400, '/api/projects/one/area', admin, 'PUT', { lat: 48, lng: 7, radius: 5000 });
        const before = await call('area', 200, '/api/projects/one/area', admin);
        same('area', [before.radius, before.chosen, before.parcels, before.drawings.map(d => d.kind).sort()], [500, false, ['p1'], ['line', 'zone']]);
        await call('change the area', 200, '/api/projects/one/area', admin, 'PUT', { lat: 48, lng: 7, radius: 300 });
        for (let i = 0; i < 50 && (await projectOne()).status !== 'ready'; i++) await new Promise(r => setTimeout(r, 100));
        same('parcels of the new area', (await call('parcels', 200, '/one/api/data/cadastre.json', bob)).features.map(f => f.id), ['990010000A0001', 'p1']);
        same('new area', [(await projectOne()).statusDetail, (await call('area', 200, '/api/projects/one/area', admin)).radius, JSON.parse(fs.readFileSync(path.join(cwd, 'data/one/cadastre.first.json'))).features.length], ['2 parcelles (Near)', 300, 3]);

        await call('edit', 200, `/one/api/drawings/${zone}`, bob, 'PUT', { name: 'y' });
        await call('edit', 200, `/one/api/drawings/${zone}`, admin, 'PUT', { name: 'z' }); // any member can edit
        same('state after two edits', view(await state()), all);

        // Scenarios: a copy is independent from its origin
        const copy = (await post('copy', 'scenarios', { name: 'Copy', from: first.scenario })).id, empty = (await post('empty', 'scenarios', { name: 'Empty' })).id;
        const copied = await state('one', bob, copy);
        same('copied', [copied.scenario, copied.drawings.map(d => d.name), copied.messages.map(m => m.content), Object.values(copied.ratings).sort()], [copy, ['', 'z'], ['hello', 'hi'], [2, 4]]);
        await call('edit', 200, `/one/api/drawings/${copied.drawings[1].id}`, admin, 'PUT', { name: 'changed' });
        await post('line', 'drawings', { ...line, key: 'k2', scenario: empty });
        same('independent', [(await state()).drawings.map(d => d.name), (await state('one', bob, copy)).drawings.map(d => d.name), (await state('one', bob, empty)).drawings.length], [['', 'z'], ['', 'changed'], 1]);
        await post('show', `scenarios/${copy}/show`, {});
        same('shown to everyone', [(await state('one', admin)).scenario, (await state('one', admin)).shown], [copy, { scenario: copy, by: 'bob', count: 1 }]);
        await call('delete', 200, `/one/api/scenarios/${copy}`, bob, 'DELETE');
        same('deleted scenario', [(await state('one', bob, copy)).scenario, (await state()).scenarios.map(s => s.name)], [first.scenario, [first.scenarios[0].name, 'Empty']]);

        // Only the author and the admin can delete
        await call('new account', 201, '/api/users', admin, 'POST', { username: 'eve', password: 'password', projects: ['one'] });
        const eve = (await logIn('eve', 'password')).token;
        await call('not the author', 403, `/one/api/drawings/${lineId}`, eve, 'DELETE');
        await call('not the author', 403, `/one/api/messages/${message}`, eve, 'DELETE');
        await call('not the author', 403, `/one/api/messages/${message}`, eve, 'PUT', { content: 'x' });
        await call('author', 200, `/one/api/drawings/${lineId}`, bob, 'DELETE');
        await call('admin', 200, `/one/api/messages/${message}`, admin, 'DELETE');
        same('deleted', view(await state())[0].map(d => d[0]), ['zone']);

        // Passwords: changing one closes the sessions opened with the old one, and guessing is slowed down
        await new Promise(r => setTimeout(r, 1100));
        await call('wrong current password', 403, '/api/me/password', bob, 'PUT', { current: 'nope', password: 'password2' });
        await call('short password', 400, `/api/users/${id}/password`, admin, 'PUT', { password: 'short' });
        await call('reset', 200, `/api/users/${id}/password`, admin, 'PUT', { password: 'password2' });
        await call('old session', 401, '/one/api/state', bob);
        await logIn('bob', 'password', 401);
        bob = (await logIn('bob', 'password2')).token;
        for (let i = 0; i < 10; i++) await logIn('eve', 'guess', 401);
        await logIn('eve', 'password', 429);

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
