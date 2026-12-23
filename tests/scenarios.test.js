const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { PARCELS } = require('./helpers/fixtures');
const { startSite } = require('./helpers/site');

const [a, b, c] = [[48, 7], [48.001, 7], [48, 7.001]];
let site, admin, bob, eve, base;
before(async () => {
    site = await startSite();
    ({ admin } = site);
    [bob, eve] = [await site.newUser('bob', ['one']), await site.newUser('eve', ['one', 'two'])];
    base = (await bob.get('/one/api/state')).scenario;
});
after(() => site?.stop());
const state = (scenario = 0, user = bob) => user.get(`/one/api/state?scenario=${scenario}`);
const create = (name, from, user = bob) => user.post('/one/api/scenarios', { name, from }).then(s => s.id);
const names = s => s.drawings.map(d => d.name);

test('a copy has everything, and then lives its own life', async () => {
    const zone = await bob.post('/one/api/drawings', { kind: 'zone', name: 'zone', category: 'Eau', color: 'blue', description: 'd', points: [a, b, c] });
    const gone = await bob.post('/one/api/drawings', { kind: 'place', name: 'deleted', points: [a] });
    await bob.delete('/one/api/drawings/' + gone.id);
    await bob.post(`/one/api/messages/drawing:${zone.id}`, { content: 'about the zone' });
    await bob.post(`/one/api/messages/parcel:${PARCELS.far}`, { content: 'about the parcel' });
    await bob.put(`/one/api/ratings/drawing:${zone.id}`, { rating: 4 });

    const copy = await create('Copie', base, eve), copied = await state(copy);
    assert.equal(copied.scenario, copy);
    const { id, ...fields } = copied.drawings[0], { id: original, ...expected } = (await state(base)).drawings[0];
    assert.equal(copied.drawings.length, 1);
    assert.notEqual(id, original);
    assert.deepEqual(fields, expected, 'author and date included');
    assert.deepEqual(copied.messages.map(m => [m.ref, m.content]).sort(), [[`drawing:${id}`, 'about the zone'], [`parcel:${PARCELS.far}`, 'about the parcel']].sort());
    assert.deepEqual(copied.ratings, { [`drawing:${id}`]: 4 });

    await bob.put('/one/api/drawings/' + id, { name: 'changed' });
    await bob.post('/one/api/drawings', { kind: 'place', name: 'added', points: [a], scenario: copy });
    assert.deepEqual([names(await state(base)), names(await state(copy))], [['zone'], ['changed', 'added']]);
    assert.deepEqual((await state(base)).scenarios.map(s => [s.name, s.size, s.author]), [['Plan de base', 1, null], ['Copie', 2, 'eve']]);
});

test('an empty scenario shares the parcels, not the drawings', async () => {
    await bob.put(`/one/api/parcels/${PARCELS.far}/highlight`, { on: true });
    const empty = await state(await create('Vide'));
    assert.deepEqual([empty.drawings, empty.highlighted], [[], [PARCELS.far]]);
});

test('names', async () => {
    const id = await create('Avant');
    await eve.put('/one/api/scenarios/' + id, { name: ' Après ' });
    assert.ok((await state()).scenarios.some(s => s.name === 'Après'));
    for (const name of ['', '   ', undefined]) {
        assert.equal(await bob.status('POST', '/one/api/scenarios', { name }), 400);
        assert.equal(await bob.status('PUT', '/one/api/scenarios/' + id, { name }), 400);
    }
    assert.equal(await bob.status('POST', '/one/api/scenarios', { name: 'x', from: 99999 }), 404);
    assert.equal(await bob.status('PUT', '/one/api/scenarios/99999', { name: 'x' }), 404);
});

test('showing a scenario to everyone', async () => {
    const id = await create('À montrer'), before = (await state()).shown.count;
    await bob.post(`/one/api/scenarios/${id}/show`);
    const seen = await state(0, eve); // someone who opens the map afterwards arrives on it
    assert.deepEqual([seen.scenario, seen.shown], [id, { scenario: id, by: 'bob', count: before + 1 }]);
    assert.equal((await state(base, eve)).scenario, base, 'the one asked for comes first');
    await eve.post(`/one/api/scenarios/${id}/show`);
    assert.deepEqual((await state()).shown, { scenario: id, by: 'eve', count: before + 2 }); // again: counted again
});

test('deleting a scenario', async () => {
    const id = await create('À supprimer');
    await bob.post('/one/api/drawings', { kind: 'place', name: 'inside', points: [a], scenario: id });
    await bob.post(`/one/api/scenarios/${id}/show`);
    assert.equal(await eve.status('DELETE', '/one/api/scenarios/' + id), 403, 'for its creator or the admin');
    await bob.delete('/one/api/scenarios/' + id);
    const now = await state(id);
    assert.equal(now.scenario, base, 'its visitors, and those it was shown to, go to the oldest one');
    assert.ok(!now.scenarios.some(s => s.id === id));
    assert.equal(await bob.status('POST', `/one/api/scenarios/${id}/show`), 404);
    await site.db(async db => assert.equal((await db.get('SELECT COUNT(*) AS n FROM drawings WHERE scenario_id = ? AND hidden = 0', id)).n, 1, 'nothing is erased'));
    // Something drawn there without network, sent once it is gone, still finds a place
    await bob.post('/one/api/drawings', { kind: 'place', name: 'late', points: [a], scenario: id });
    assert.ok(names(await state(base)).includes('late'));
});

test('the last scenario can’t be deleted', async () => {
    const { scenario } = await eve.get('/two/api/state');
    assert.equal(await admin.status('DELETE', '/two/api/scenarios/' + scenario), 409);
});
