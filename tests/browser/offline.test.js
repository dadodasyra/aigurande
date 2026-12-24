// Opening the site without network, with the service worker
const assert = require('node:assert/strict');
const { mapReady, soon, title, useBrowser } = require('../helpers/browser');
const { CENTRE } = require('../helpers/fixtures');
const { until } = require('../helpers/site');

const suite = useBrowser({ projects: [] }, async site => {
    await site.admin.post('/api/projects', { name: 'Relief', radius: 250, ...CENTRE });
    await until(async () => (await site.admin.get('/api/projects'))[0].status === 'ready', 'the project');
    await site.admin.post('/relief/api/drawings', { kind: 'place', name: 'Grange', points: [[48.0004, 7]] });
});
const { test } = suite;
const kept = page => page.evaluate(async () => {
    const all = {};
    for (const name of await caches.keys()) all[name.split(' ')[1]] = (await (await caches.open(name)).keys()).map(r => new URL(r.url).pathname);
    return all;
});
const SMALL = { viewport: { width: 640, height: 480 } };
async function readyForLater(open) { // the map, once everything it needs is on the device
    const page = await open('/relief/', { as: suite.site.admin, offlineReady: true, ...SMALL });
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
