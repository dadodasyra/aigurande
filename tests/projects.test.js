// Creating a project, with the real preparation of its map (the public services are replaced, see helpers/fake-ign.mjs)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { CENTRE } = require('./helpers/fixtures');
const { startSite, until } = require('./helpers/site');

let site, admin;
before(async () => { site = await startSite(); ({ admin } = site); });
after(() => site?.stop());

const fake = setting => fs.writeFileSync(path.join(site.cwd, 'fake-ign.json'), JSON.stringify(setting));
const create = fields => admin.post('/api/projects', { name: 'Essai', radius: 250, ...CENTRE, ...fields });
const find = async slug => (await admin.get('/api/projects')).find(p => p.slug === slug);
const built = slug => until(async () => { const p = await find(slug); return p.status !== 'building' && p; }, `the end of the preparation of ${slug}`);

test('from its name to a map with slopes and 3D', async () => {
    const { slug } = await create({ name: 'L’Étang du  Grand Bois !', marker: 'Le ponton', icon: '💧' });
    assert.equal(slug, 'l-etang-du-grand-bois');
    const p = await built(slug);
    assert.deepEqual(p, { slug, name: 'L’Étang du  Grand Bois !', icon: '💧', ...CENTRE, radius: 250, status: 'ready', statusDetail: '5 parcelles (Testville) · 1 bâtiments, 2 arbres' });
    const details = await admin.get(`/${slug}/api/project`);
    assert.deepEqual([details.marker, details.layers], ['Le ponton', { cadastre: true, slope: true, terrain: true }]);
    assert.deepEqual((await admin.get(`/${slug}/api/state`)).scenarios.map(s => [s.name, s.author]), [['Plan de base', 'admin']]);
    for (const file of ['cadastre.json', 'slope.json', 'slope.png', '3d/meta.json', '3d/terrain.bin', '3d/satellite.jpg', '3d/vectors.json']) assert.equal(await admin.status('GET', `/${slug}/api/data/${file}`), 200, file);
});

test('addresses are unique and never one of the site’s own', async () => {
    const slugs = [];
    for (const name of ['Data', 'Même nom', 'MÊME NOM', '???']) slugs.push((await create({ name })).slug);
    assert.deepEqual(slugs, ['data-2', 'meme-nom', 'meme-nom-2', 'projet']);
    for (const slug of slugs) await built(slug);
});

test('what is refused', async () => {
    for (const wrong of [{ name: ' ' }, { lat: undefined }, { lat: 'x' }, { lat: 91 }, { lng: -181 }, { radius: 99 }, { radius: 3001 }, { radius: undefined }]) {
        assert.equal(await admin.status('POST', '/api/projects', { name: 'x', radius: 500, ...CENTRE, ...wrong }), 400, JSON.stringify(wrong));
    }
});

test('a failure is explained, and can be tried again', async () => {
    fake({ cadastre: 'missing' });
    const { slug } = await create({ name: 'Raté' }), failed = await built(slug);
    assert.deepEqual([failed.status, failed.statusDetail], ['error', 'Pas de cadastre numérique ici (Testville)']);
    fake({});
    await admin.post(`/api/projects/${slug}/build`);
    assert.equal((await built(slug)).status, 'ready');
    assert.equal(await admin.status('POST', `/api/projects/${slug}/build`), 409, 'nothing to try again');
    assert.equal(await admin.status('POST', '/api/projects/unknown/build'), 409);
});

test('a preparation interrupted by a restart starts again', async () => {
    await site.halt();
    await site.db(db => db.run(`UPDATE projects SET status = 'building', status_detail = 'Relief…' WHERE slug = 'meme-nom'`));
    fs.rmSync(path.join(site.cwd, 'data/meme-nom/3d/meta.json'));
    await site.start();
    assert.equal((await built('meme-nom')).status, 'ready');
    assert.ok(fs.existsSync(path.join(site.cwd, 'data/meme-nom/3d/meta.json')));
});

test('a removed project is hidden, not erased', async () => {
    const bob = await site.newUser('bob', ['one', 'two']);
    await admin.delete('/api/projects/one');
    assert.deepEqual((await bob.get('/api/projects')).map(p => p.slug), ['two']);
    for (const user of [bob, admin]) assert.equal(await user.status('GET', '/one/api/project'), 404);
    assert.ok(fs.existsSync(path.join(site.cwd, 'data/one/cadastre.json')));
    await site.db(async db => assert.equal((await db.get(`SELECT archived FROM projects WHERE slug = 'one'`)).archived, 1));
    assert.equal((await create({ name: 'one' })).slug, 'one-2', 'its address is not given to another one');
});
