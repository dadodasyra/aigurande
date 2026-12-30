// Opening the site without network, with the service worker
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { mapReady, soon, title, useBrowser } = require('../helpers/browser');
const { CENTRE } = require('../helpers/fixtures');
const { until } = require('../helpers/site');

const suite = useBrowser({ projects: [], copy: true }, async site => {
    await site.admin.post('/api/projects', { name: 'Relief', radius: 250, ...CENTRE });
    await until(async () => (await site.admin.get('/api/projects'))[0].status === 'ready', 'the project');
    await site.admin.post('/relief/api/drawings', { kind: 'place', name: 'Grange', points: [[48.0004, 7]] });
    await site.admin.post('/relief/api/drawings', { kind: 'zone', name: 'Pré', points: [[47.9995, 7], [47.9995, 7.001], [47.999, 7.001]] }); // drawn with two modules that must share the same Leaflet
});
const { test } = suite;
const kept = page => page.evaluate(async () => {
    const all = {};
    for (const name of await caches.keys()) all[name.split(' ')[1]] = (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname);
    return all;
});
const SMALL = { viewport: { width: 640, height: 480 } };
async function readyForLater(open, options) { // the map, once everything it needs is on the device
    const page = await open('/relief/', { as: suite.site.admin, offlineReady: true, ...SMALL, ...options });
    await mapReady(page);
    await soon(async () => { const { code = [], data = [] } = await kept(page); assert.ok(code.some(f => f.endsWith('files.json')), 'the scripts'); assert.ok(data.some(f => f.endsWith('vectors.json')), 'the project'); }, 20);
    return page;
}

test('after one visit, a project and its 3D open without network, and changes are sent later', async open => {
    const page = await readyForLater(open);
    await page.context().setOffline(true);
    await page.reload();
    await mapReady(page);
    await page.locator('#pending').getByText('Hors connexion').waitFor();
    await page.locator('.map-place', { hasText: 'Grange' }).click();
    await soon(async () => assert.equal(await title(page), 'Grange'));
    await page.locator('#panel').getByLabel('Écrire un message').fill('Vu sur place');
    await page.locator('#panel').getByRole('button', { name: 'Envoyer' }).click();
    await page.locator('#pending').getByText('1 à envoyer').waitFor();
    await page.getByRole('button', { name: 'Vue 3D' }).click();
    await page.locator('.v3d-stage canvas').waitFor({ timeout: 30000 });
    await page.getByRole('button', { name: 'Fermer la 3D' }).click();
    await page.context().setOffline(false);
    await soon(async () => assert.deepEqual((await suite.site.admin.get('/relief/api/state')).messages.map(m => m.content), ['Vu sur place']));
    await page.locator('#pending').waitFor({ state: 'hidden' });
});

test('logging out leaves nothing of the projects on the device', async open => {
    const page = await readyForLater(open);
    await page.locator('#account-btn').click();
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await page.locator('#login').waitFor();
    await soon(async () => { const { data = [], tiles = [] } = await kept(page); assert.deepEqual([data, tiles], [[], []]); });
    assert.equal(await page.evaluate(() => localStorage.getItem('cadastre:relief:state')), null);
});

test('after a release that changes a few files, the map still opens, and each script runs once', async open => {
    const page = await readyForLater(open, { realCache: true }), version = () => page.evaluate(() => document.querySelector('script[type=module]').src.split('/').at(-2)), first = await version();
    for (const file of ['map.js', 'mapview.js']) fs.appendFileSync(path.join(suite.site.code, 'public', file), '\n// changed\n');
    for (const visit of ['the first', 'the next']) {
        await page.reload();
        await mapReady(page);
        await page.locator('.map-place', { hasText: 'Grange' }).waitFor();
        assert.notEqual(await version(), first);
        const scripts = await page.evaluate(() => performance.getEntriesByType('resource').map(r => r.name).filter(name => /\/v\/.*\.js$/.test(name)));
        assert.deepEqual([...new Set(scripts.map(name => name.split('/v/')[1].split('/')[0]))], [await version()], `${visit} visit uses one release only`);
        await soon(async () => { const { code = [] } = await kept(page), now = await version(); assert.ok(code.some(f => f.endsWith(`${now}/files.json`))); }, 20);
    }
});
