// Creating a project, with the real preparation of its map (the public services are replaced, see helpers/fake-ign.mjs)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { CENTRE, PARCELS, at } = require('./helpers/fixtures');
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
    assert.deepEqual(p, { slug, name: 'L’Étang du  Grand Bois !', icon: '💧', marker: 'Le ponton', ...CENTRE, radius: 250, status: 'ready', statusDetail: '5 parcelles (Testville) · 1 bâtiments, 2 arbres' });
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

test('renaming keeps the address, so that links still work', async () => {
    const { slug } = await site.addProject('old-name');
    await admin.put('/api/projects/' + slug, { name: ' Nouveau nom ', marker: '' });
    const { name, marker } = await admin.get(`/${slug}/api/project`);
    assert.deepEqual([name, marker], ['Nouveau nom', 'Nouveau nom']);
    assert.equal(await admin.status('PUT', '/api/projects/' + slug, { name: ' ' }), 400);
    assert.equal(await admin.status('PUT', '/api/projects/unknown', { name: 'x' }), 404);
});

test('removing and adding parcels', async t => {
    const { slug, id } = await site.addProject('area'), url = `/api/projects/${slug}/area`, api = `/${slug}/api`;
    const circle = (mode, east, north, radius) => { const [lat, lng] = at(east, north); return { mode, lat, lng, radius }; };
    const change = async area => { await admin.put(url, area); return until(async () => { const p = await find(slug); return p.status === 'ready' && p; }, 'the new parcels'); };
    const parcels = async () => (await admin.get(api + '/data/cadastre.json')).features.map(f => f.id).sort();
    const all = Object.values(PARCELS).sort(), small = circle('keep', -200, 50, 105); // reaches the north-west parcel only
    await admin.put(`${api}/parcels/${PARCELS.far}/note`, { content: 'à garder' });
    await admin.post(api + '/drawings', { kind: 'line', points: [at(0, 0), at(50, 0)] });

    await t.test('what is in use', async () => {
        const { circle: last, parcels: used, drawings } = await admin.get(url);
        assert.deepEqual([last, used, drawings.map(d => d.kind)], [null, [PARCELS.far], ['line']]);
        for (const wrong of [{ mode: 'keep', radius: 300 }, { ...small, radius: 99 }, { ...small, radius: 10001 }, { ...small, mode: undefined }]) assert.equal(await admin.status('PUT', url, wrong), 400);
    });
    await t.test('removing: parcels in use stay, nothing is downloaded, the first file is kept', async () => {
        const p = await change(small);
        assert.deepEqual(await parcels(), [PARCELS.northWest, PARCELS.far].sort());
        assert.equal(p.statusDetail, '2 parcelles (Testville)');
        assert.equal(JSON.parse(fs.readFileSync(path.join(site.cwd, 'data/area/cadastre.first.json'))).features.length, 5);
        assert.deepEqual((await admin.get(url)).circle, { lat: small.lat, lng: small.lng, radius: 105 });
        assert.deepEqual([(await admin.get(api + '/state')).drawings.length, p.lat], [1, CENTRE.lat], 'the drawings and the centre of the project don’t move');
        await change(circle('keep', 0, 0, 5000));
        assert.equal((await parcels()).length, 2, 'a larger circle adds nothing');
        assert.doesNotMatch(site.log, /\[BUILD area\] Cadastre de/);
    });
    await t.test('a place without parcels changes nothing, and says why', async () => {
        const p = await change({ mode: 'add', lat: 40, lng: 7, radius: 300 });
        assert.equal(p.statusDetail, 'Les parcelles n’ont pas changé : Aucune commune française à cet endroit · 2 parcelles (Testville)');
        assert.equal((await parcels()).length, 2);
    });
    await t.test('adding: only what is missing in the circle, and nothing is removed', async () => {
        assert.equal((await change(circle('add', 50, 200, 105))).statusDetail, '3 parcelles (Testville)'); // reaches the north-east parcel only
        assert.deepEqual(await parcels(), [PARCELS.northWest, PARCELS.northEast, PARCELS.far].sort());
        assert.equal((await change(circle('add', 0, 0, 300))).statusDetail, '5 parcelles (Testville)');
        assert.deepEqual(await parcels(), all);
    });
    await t.test('one change at a time, and a restart in the middle leaves the project usable', async () => {
        await site.halt();
        await site.db(db => db.run(`UPDATE projects SET status = 'updating' WHERE id = ?`, id));
        await site.start();
        assert.equal((await find(slug)).status, 'ready');
        await site.db(db => db.run(`UPDATE projects SET status = 'updating' WHERE id = ?`, id));
        assert.equal(await admin.status('PUT', url, small), 409);
        assert.equal(await admin.status('GET', api + '/state'), 200, 'the map works meanwhile');
    });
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
