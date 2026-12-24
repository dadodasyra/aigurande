// The service worker, with a cache and a network made for the test. In a real browser: tests/browser/offline.test.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { ROOT } = require('./helpers/site');

const ORIGIN = 'https://example.org', TILE = 'https://a.tile.openstreetmap.org/15/1/2.png', tick = () => new Promise(resolve => setTimeout(resolve, 5));
const html = version => `<link rel="stylesheet" href="v/${version}/style.css"><script type="module" src="v/${version}/map.js"></script>`;

function worker() {
    const stores = new Map(), handlers = {}, asked = [], network = { online: true, late: false, files: {} };
    const key = request => new URL(request.url ?? request, ORIGIN).href;
    const cacheOf = map => ({
        match: async request => { const kept = map.get(key(request)); return kept && new Response(kept.body, kept); }, keys: async () => [...map.keys()].map(url => ({ url })),
        put: async (request, res) => { const body = await res.arrayBuffer(); map.delete(key(request)); map.set(key(request), { body, status: res.status, headers: res.headers }); },
        delete: async request => map.delete(key(request))
    });
    const caches = {
        open: async name => { if (!stores.has(name)) stores.set(name, new Map()); return cacheOf(stores.get(name)); },
        has: async name => stores.has(name), keys: async () => [...stores.keys()], delete: async name => stores.delete(name)
    };
    const fetch = async (request, { headers = {} } = {}) => {
        const url = key(request).replace(ORIGIN, ''), etag = headers['If-None-Match'];
        asked.push(url);
        if (!network.online) throw new TypeError('Failed to fetch');
        if (network.late) await new Promise(resolve => { network.arrive = resolve; });
        const file = network.files[url];
        if (typeof file === 'number') return new Response(null, { status: file });
        if (file === undefined) return new Response('', { status: 404 });
        const more = { etag: `W/"${file}"`, ...(url.includes('/v/') ? { 'cache-control': network.replaced ? 'private, no-cache' : 'public, immutable' } : {}) };
        return etag === more.etag ? new Response(null, { status: 304, headers: more }) : new Response(file, { headers: { 'content-type': 'text/plain', ...more } });
    };
    const self = { addEventListener: (type, run) => { handlers[type] = run; } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8'), {
        self, caches, fetch, URL, Response, Promise, Date, Map, console, registration: { scope: ORIGIN + '/cadastre/' }, location: { origin: ORIGIN }, skipWaiting() {}, clients: { claim() {} },
        setTimeout: (run, ms) => setTimeout(run, Math.min(ms, 30)) // its patience, shorter
    });
    const fire = async (type, more = {}) => {
        const waiting = [];
        let answer;
        handlers[type]({ waitUntil: p => waiting.push(p), respondWith: p => { answer = p; }, ...more });
        const res = await answer?.catch(() => 'no network');
        const body = res instanceof Response ? await res.text() : res; // before the rest: the page doesn't wait
        const done = async () => { for (const p of waiting) await p; };
        return { body, done, handled: answer !== undefined };
    };
    const get = async (url, request = {}) => { const { body, done } = await fire('fetch', { request: { method: 'GET', mode: 'cors', destination: '', url: new URL(url, ORIGIN).href, ...request } }); if (!network.late) await done(); return body; };
    // The files of a release
    const release = (version, files) => {
        for (const url of Object.keys(network.files)) if (url.startsWith('/cadastre/v/')) delete network.files[url];
        const all = { 'home.html': 'home ' + html(version), 'map.html': 'map ' + html(version), ...files };
        for (const [file, content] of Object.entries(all)) network.files[`/cadastre/v/${version}/${file}`] = content;
        network.files[`/cadastre/v/${version}/files.json`] = JSON.stringify(Object.keys(all));
        network.files['/cadastre/'] = all['home.html'];
        network.files['/cadastre/one/'] = all['map.html'];
    };
    return { network, asked, stores, fire, get, release, open: url => get(url, { mode: 'navigate', destination: 'document' }), tile: () => get(TILE, { destination: 'image' }) };
}
const names = ({ stores }) => [...stores.keys()].sort();

test('once installed, every page and script opens without network', async () => {
    const sw = worker();
    sw.release('aaa', { 'map.js': 'map 1', 'view3d.js': '3d 1' });
    await (await sw.fire('install')).done();
    sw.network.online = false;
    assert.match(await sw.open('/cadastre/'), /^home/);
    assert.match(await sw.open('/cadastre/one/?element=3'), /^map/);
    assert.equal(await sw.get('/cadastre/v/aaa/view3d.js'), '3d 1');
    sw.network.online = true;
    sw.asked.length = 0;
    assert.equal(await sw.get('/cadastre/v/aaa/map.js'), 'map 1');
    assert.deepEqual(sw.asked, [], 'scripts don’t need the network');
});

test('a new release is used at once, and only what changed is downloaded again', async () => {
    const sw = worker();
    sw.release('aaa', { 'map.js': 'map 1', 'big.js': 'same' });
    await (await sw.fire('install')).done();
    sw.release('bbb', { 'map.js': 'map 2', 'big.js': 'same' });
    assert.match(await sw.open('/cadastre/one/'), /v\/bbb/);
    assert.deepEqual(names(sw), ['/cadastre/ code bbb']);
    sw.network.online = false;
    assert.match(await sw.open('/cadastre/one/'), /v\/bbb/);
    assert.deepEqual([await sw.get('/cadastre/v/bbb/map.js'), await sw.get('/cadastre/v/bbb/big.js')], ['map 2', 'same']);
});

test('a release that didn’t arrive entirely is not used, the one before stays', async () => {
    for (const problem of [sw => { sw.network.files['/cadastre/v/bbb/map.js'] = 503; }, sw => { sw.network.replaced = true; }]) { // or replaced by yet another one meanwhile
        const sw = worker();
        sw.release('aaa', { 'map.js': 'map 1' });
        await (await sw.fire('install')).done();
        sw.release('bbb', { 'map.js': 'map 2' });
        problem(sw);
        await sw.open('/cadastre/one/');
        sw.network.online = false;
        assert.match(await sw.open('/cadastre/one/'), /v\/aaa/);
        assert.equal(await sw.get('/cadastre/v/aaa/map.js'), 'map 1');
    }
});

test('projects: the server’s answer first, what is kept when it is late, out of order or unreachable', async () => {
    const sw = worker(), url = '/cadastre/one/api/data/cadastre.json';
    sw.network.files[url] = 'parcels 1';
    assert.equal(await sw.get(url), 'parcels 1');
    sw.network.files[url] = 'parcels 2';
    assert.equal(await sw.get(url), 'parcels 2');
    sw.network.files[url] = 502;
    assert.equal(await sw.get(url), 'parcels 2');
    sw.network.online = false;
    assert.equal(await sw.get(url), 'parcels 2');
    assert.equal(await sw.get('/cadastre/two/api/data/cadastre.json'), 'no network');
    Object.assign(sw.network, { online: true, late: true });
    assert.equal(await sw.get(url), 'parcels 2');
});

test('what is refused is no longer kept, a removed project not at all', async () => {
    const sw = worker(), kept = () => [...sw.stores.get('/cadastre/ data').keys()].map(url => url.replace(ORIGIN + '/cadastre/', ''));
    for (const url of ['one/api/project', 'one/api/data/cadastre.json', 'one/api/data/slope.png', 'two/api/project', 'api/me']) { sw.network.files['/cadastre/' + url] = url; await sw.get('/cadastre/' + url); }
    assert.equal(kept().length, 5);
    sw.network.files['/cadastre/one/api/data/slope.png'] = 404;
    await sw.get('/cadastre/one/api/data/slope.png');
    assert.equal(kept().length, 4);
    sw.network.files['/cadastre/one/api/project'] = 404;
    await sw.get('/cadastre/one/api/project');
    assert.deepEqual(kept(), ['two/api/project', 'api/me']);
});

test('what arrives after a logout is not kept', async () => {
    const sw = worker(), url = '/cadastre/one/api/data/cadastre.json';
    sw.network.files[url] = 'parcels';
    sw.network.late = true;
    const answer = sw.fire('fetch', { request: { method: 'GET', mode: 'cors', destination: '', url: ORIGIN + url } });
    await tick();
    await sw.fire('message', { data: 'forget' });
    sw.network.arrive();
    await (await answer).done();
    assert.equal(sw.stores.get('/cadastre/ data')?.size ?? 0, 0);
});

test('images of the map are kept once seen', async () => {
    const sw = worker();
    sw.network.files[TILE] = 'image';
    assert.equal(await sw.tile(), 'image');
    sw.network.online = false;
    assert.equal(await sw.tile(), 'image');
    assert.equal(await sw.get(TILE.replace('/2.png', '/3.png'), { destination: 'image' }), 'no network');
});

test('changes, the state, the login and other sites are left alone', async () => {
    const sw = worker(), handled = async (url, request = {}) => (await sw.fire('fetch', { request: { method: 'GET', mode: 'cors', destination: '', url: new URL(url, ORIGIN).href, ...request } })).handled;
    for (const url of ['/cadastre/one/api/state?scenario=1&revision=2', '/cadastre/api/health', '/cadastre/api/users', '/cadastre/sw.js', '/cadastre-test/one/api/project', '/gitea/', 'https://data.geopf.fr/geocodage/search?q=a', 'https://other.org/a.png']) assert.equal(await handled(url), false, url);
    assert.equal(await handled('/cadastre/one/api/data/cadastre.json', { method: 'POST' }), false);
    assert.equal(await handled('/gitea/', { mode: 'navigate' }), false);
});
