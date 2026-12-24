// Who can reach what: nothing without a login, and never the data of another project
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { PARCELS } = require('./helpers/fixtures');
const { ROOT, startSite } = require('./helpers/site');

let site, admin, bob;
before(async () => {
    site = await startSite();
    ({ admin } = site);
    bob = await site.newUser('bob', ['one']);
});
after(() => site?.stop());

// Read from server.js, so that a new route can't be forgotten here
const source = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
const routes = [
    ...[...source.matchAll(/^(site|accounts|project)\.(get|post|put|delete)\('([^']+)'/gm)].map(([, router, method, route]) => ({ router, method, route })),
    ...[...source.matchAll(/^change\('(\w+)', '([^']+)'/gm)].map(([, method, route]) => ({ router: 'project', method, route }))
].filter(r => !['/login', '/health'].includes(r.route)).map(r => ({
    ...r, method: r.method.toUpperCase(), url: r.route.replace('*file', 'cadastre.json').replace(':ref', 'parcel:' + PARCELS.northEast).replace(/:\w+/g, '1')
}));

test('every route needs a login', async () => {
    assert.ok(routes.length >= 26, `only ${routes.length} routes found in server.js`);
    const prefixes = { site: ['/api'], accounts: ['/api', '/one/api'], project: ['/one/api'] };
    for (const { router, method, url } of routes) for (const prefix of prefixes[router]) {
        assert.equal(await site.as().status(method, prefix + url, method === 'GET' ? undefined : {}), 401, `${method} ${prefix}${url}`);
    }
});

test('pages, scripts and the health check are public', async () => {
    for (const url of ['/', '/one/', '/one/map.js', '/one/vendor/leaflet.js', '/one/assets/favicon.png', '/api/health']) assert.equal(await site.as().status('GET', url), 200, url);
});

test('scripts have an address with their version, common to all the projects, that browsers keep', async () => {
    const pages = await Promise.all(['/', '/one/', '/two/'].map(async url => (await site.request('GET', url)).text())), [version] = /(?<=v\/)\w+/.exec(pages[0]);
    for (const [i, root] of ['', '../', '../'].entries()) {
        const links = [...pages[i].matchAll(/(?:href|src)="([^"]+\.(?:js|css|woff2))"/g)].map(m => m[1]);
        assert.ok(links.length > 5 && links.every(link => link.startsWith(`${root}v/${version}/`)), links.join());
    }
    const list = await site.as().get(`/v/${version}/files.json`), served = async file => { const res = await site.request('GET', `/v/${version}/${file}`); await res.arrayBuffer(); return res; };
    assert.ok(['home.html', 'map.html', 'map.js', 'view3d.js', 'vendor/three.js'].every(file => list.includes(file)));
    assert.ok(!list.includes('sw.js'));
    for (const file of list) { const res = await served(file); assert.deepEqual([res.status, res.headers.get('cache-control')], [200, 'public, max-age=31536000, immutable'], file); }
    assert.equal(await (await site.request('GET', `/v/${version}/map.html`)).text(), pages[1]);
    assert.equal((await served('nothing.js')).headers.get('cache-control'), 'no-store');
    // A page opened before a deploy still finds its scripts, but nobody keeps them under that address
    const old = await site.request('GET', '/v/0123456789ab/view3d.js');
    assert.deepEqual([old.status, old.headers.get('cache-control')], [200, 'private, no-cache']);
    assert.equal(await site.as().status('GET', '/v/0123456789ab/files.json'), 404);
    assert.equal((await site.request('GET', '/sw.js')).headers.get('cache-control'), 'private, no-cache');
});

test('a project’s address without its last slash leads to it, with a relative link', async () => {
    const res = await site.request('GET', '/one?x=1', { redirect: 'manual' });
    assert.equal(res.headers.get('location'), 'one/?x=1'); // the reverse proxy adds a prefix that the site doesn't know
});

test('unknown addresses', async () => {
    for (const url of ['/api/nothing', '/one/api/nothing', '/One/', '/data/', '/one/nothing.js']) assert.equal(await admin.status('GET', url), 404, url);
    // Nothing of the server itself is served
    for (const file of ['server.js', 'package.json', 'database.sqlite', '.env', 'data/one/cadastre.json']) for (const prefix of ['/', '/one/']) assert.equal(await admin.status('GET', prefix + file), 404, prefix + file);
});

test('forged and damaged tokens are refused', async () => {
    const part = value => Buffer.from(JSON.stringify(value)).toString('base64url'), claims = part({ id: 1, username: 'admin', iat: 2e9 });
    for (const token of ['nope', `${part({ alg: 'none', typ: 'JWT' })}.${claims}.`, `${part({ alg: 'HS256', typ: 'JWT' })}.${claims}.AAAA`, admin.token.slice(0, -3) + 'abc']) {
        assert.equal(await site.as(token).status('GET', '/one/api/state'), 401, token);
    }
});

test('an account only sees its own projects', async () => {
    assert.deepEqual((await bob.get('/api/projects')).map(p => p.slug), ['one']);
    assert.deepEqual((await admin.get('/api/projects')).map(p => p.slug), ['one', 'two']);
    for (const { method, url } of routes.filter(r => r.router === 'project')) assert.equal(await bob.status(method, '/two/api' + url, method === 'GET' ? undefined : {}), 404, `${method} ${url}`);
    assert.equal(await admin.status('GET', '/three/api/project'), 404);
});

test('only the admin manages projects and accounts', async () => {
    for (const { method, url } of routes.filter(r => r.router === 'site' && r.route !== '/projects').concat({ method: 'POST', url: '/projects' })) {
        assert.equal(await bob.status(method, '/api' + url, method === 'GET' ? undefined : {}), 403, `${method} ${url}`);
    }
    assert.deepEqual([await bob.get('/api/me'), await admin.get('/one/api/me')], [{ username: 'bob', admin: false }, { username: 'admin', admin: true }]);
});

test('an element can’t be reached through another project, even by the admin', async () => {
    const drawing = await bob.post('/one/api/drawings', { kind: 'place', name: 'p', points: [[48, 7]] }), message = await bob.post(`/one/api/messages/drawing:${drawing.id}`, { content: 'hi' });
    const { scenario } = await bob.get('/one/api/state');
    for (const [method, url, body] of [
        ['PUT', `/drawings/${drawing.id}`, { name: 'stolen' }], ['DELETE', `/drawings/${drawing.id}`],
        ['POST', `/messages/drawing:${drawing.id}`, { content: 'x' }], ['PUT', `/messages/${message.id}`, { content: 'x' }], ['DELETE', `/messages/${message.id}`], ['PUT', `/ratings/drawing:${drawing.id}`, { rating: 3 }],
        ['PUT', `/scenarios/${scenario}`, { name: 'x' }], ['POST', `/scenarios/${scenario}/show`, {}], ['DELETE', `/scenarios/${scenario}`], ['POST', '/scenarios', { name: 'x', from: scenario }]
    ]) {
        const status = await admin.status(method, '/two/api' + url, body);
        assert.ok([403, 404].includes(status), `${method} ${url}: HTTP ${status}`);
    }
    const [one, two] = [await admin.get('/one/api/state'), await admin.get('/two/api/state')];
    assert.deepEqual([one.drawings[0].name, one.messages[0].content, one.ratings], ['p', 'hi', {}]);
    assert.deepEqual([two.drawings, two.messages, two.notes, two.ratings, two.highlighted, two.scenarios.length], [[], [], {}, {}, [], 1]);
});

test('a drawing for a scenario of another project goes to one of this project', async () => {
    const other = (await admin.get('/two/api/state')).scenario;
    await bob.post('/one/api/drawings', { kind: 'place', name: 'lost', points: [[48, 7]], scenario: other });
    assert.deepEqual((await admin.get('/two/api/state')).drawings, []);
    assert.ok((await bob.get('/one/api/state')).drawings.some(d => d.name === 'lost'));
});

test('only the known data files are served', async () => {
    fs.writeFileSync(path.join(site.cwd, 'data/one/secret.json'), '{}');
    assert.equal((await bob.get('/one/api/data/cadastre.json')).features.length, 5);
    for (const file of ['secret.json', 'slope.json', '..%2Ftwo%2Fcadastre.json', '..%2F..%2Fdatabase.sqlite', '%2e%2e/%2e%2e/database.sqlite']) assert.equal(await bob.status('GET', '/one/api/data/' + file), 404, file);
});

test('protective headers on every answer', async () => {
    for (const url of ['/', '/one/', '/api/health', '/one/api/state']) {
        const { headers } = await site.request('GET', url);
        assert.match(headers.get('content-security-policy'), /default-src 'self'.*frame-ancestors 'none'/, url);
        assert.equal(headers.get('x-content-type-options'), 'nosniff');
        assert.equal(headers.get('cache-control'), 'private, no-cache');
        assert.equal(headers.get('x-powered-by'), null);
    }
});

test('an unreadable request is refused without details, and the server goes on', async () => {
    const res = await site.request('POST', '/api/login', { body: '{"username":' }), answer = await res.text();
    assert.equal(res.status, 400);
    assert.doesNotMatch(answer, /node_modules|at .*\.js/);
    assert.equal(await site.as().status('GET', '/api/health'), 200);
});
