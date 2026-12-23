// What people add to a map: drawings, notes, messages, ratings
const assert = require('node:assert/strict');
const { after, before, beforeEach, test } = require('node:test');
const { PARCELS } = require('./helpers/fixtures');
const { startSite } = require('./helpers/site');

const [a, b, c] = [[48, 7], [48.001, 7], [48, 7.001]], parcel = 'parcel:' + PARCELS.northEast;
let site, admin, bob, eve, one; // one: the address of a new project for each test
before(async () => {
    site = await startSite({ projects: [] });
    ({ admin } = site);
    await site.addProject('shared');
    [bob, eve] = [await site.newUser('bob', ['shared']), await site.newUser('eve', ['shared'])];
});
after(() => site?.stop());
let count = 0;
beforeEach(async () => {
    const { slug } = await site.addProject('project-' + ++count);
    for (const user of [bob, eve]) await admin.put(`/api/users/${user.id}/projects`, { projects: [slug] });
    one = `/${slug}/api`;
});
const state = (user = bob) => user.get(one + '/state');
const draw = (fields, user = bob) => user.post(one + '/drawings', { kind: 'line', points: [a, b], ...fields });
const saved = (sql, ...params) => site.db(db => db.all(sql, ...params));

test('a drawing comes back as it was sent, with its author', async () => {
    await draw({ kind: 'line', name: 'Câble', category: 'Eau', color: 'blue', description: 'Le long\nde la haie' });
    await draw({ kind: 'zone', color: '#7a4fd0', points: [a, b, c] }, eve);
    await draw({ kind: 'place', name: 'Tente', icon: '⛺', points: [a] });
    const { drawings } = await state();
    assert.deepEqual(drawings.map(({ id, created_at, ...d }) => d), [
        { kind: 'line', name: 'Câble', category: 'Eau', color: 'blue', icon: '', description: 'Le long\nde la haie', points: [a, b], author: 'bob' },
        { kind: 'zone', name: '', category: '', color: '#7a4fd0', icon: '', description: '', points: [a, b, c], author: 'eve' },
        { kind: 'place', name: 'Tente', category: '', color: '', icon: '⛺', description: '', points: [a], author: 'bob' }
    ]);
    assert.match(drawings[0].created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
});

test('texts are cut to their maximum, and colours that are not colours are left out', async () => {
    await draw({ name: ' ' + 'n'.repeat(300), category: 'c'.repeat(100), description: 'd'.repeat(6000), color: 'red;background:url(x)' });
    const { drawings: [d] } = await state();
    assert.deepEqual([d.name.length, d.category.length, d.description.length, d.color], [200, 80, 5000, '']);
});

test('points: doubles are removed, impossible shapes are refused', async () => {
    await draw({ kind: 'zone', points: [a, a, b, b, c, a] });
    await draw({ points: [['48', '7'], b] }); // numbers as text
    assert.deepEqual((await state()).drawings.map(d => d.points), [[a, b, c], [a, b]]);
    const wrong = [undefined, 'x', [], [a], [a, a], [a, [91, 7]], [a, [48, 181]], [a, [48]], [a, [48, 7, 1]], [a, ['x', 7]], [a, null], Array.from({ length: 5001 }, (_, i) => [48 + i / 1e4, 7])];
    for (const points of wrong) assert.equal(await bob.status('POST', one + '/drawings', { kind: 'line', points }), 400, JSON.stringify(points)?.slice(0, 60));
    assert.equal(await bob.status('POST', one + '/drawings', { kind: 'zone', points: [a, b, a] }), 400, 'a zone with two corners');
    for (const kind of [undefined, 'circle', 'constructor']) assert.equal(await bob.status('POST', one + '/drawings', { kind, points: [a, b, c] }), 400, kind);
    assert.equal((await state()).drawings.length, 2);
});

test('sent twice by a phone that lost the network, saved once', async () => {
    const [first, second] = [await draw({ key: 'k1' }), await draw({ key: 'k1' })];
    assert.equal(second.id, first.id);
    assert.notEqual((await draw({ key: 'k2' })).id, first.id);
    assert.notEqual((await draw({ key: 'k1' }, eve)).id, first.id, 'the key of someone else');
    const messages = [await bob.post(`${one}/messages/${parcel}`, { content: 'hi', key: 'm1' }), await bob.post(`${one}/messages/${parcel}`, { content: 'hi', key: 'm1' })];
    assert.equal(messages[0].id, messages[1].id);
    assert.deepEqual([(await state()).drawings.length, (await state()).messages.length], [3, 1]);
});

test('any member can edit a drawing, and its previous versions are kept', async () => {
    const { id } = await draw({ name: 'v1', category: 'Eau' });
    await eve.put(`${one}/drawings/${id}`, { name: 'v2' });
    await bob.put(`${one}/drawings/${id}`, { points: [a, c] });
    const { drawings } = await state();
    assert.deepEqual(drawings.map(d => [d.id, d.name, d.category, d.points, d.author]), [[id, 'v2', 'Eau', [a, c], 'bob']]);
    assert.deepEqual((await saved('SELECT name, points FROM drawings WHERE hidden = 1 AND copied_from = ? ORDER BY id', id)).map(d => [d.name, JSON.parse(d.points)]), [['v1', [a, b]], ['v2', [a, b]]]);
    assert.equal(await bob.status('PUT', `${one}/drawings/${id}`, { points: [a] }), 400);
    assert.equal((await state()).drawings[0].points.length, 2, 'a refused edit changes nothing');
});

test('deleting is for the author, the scenario’s creator and the admin; nothing is erased', async () => {
    const mine = await draw({ name: 'mine' }), other = await draw({ name: 'other' });
    assert.equal(await eve.status('DELETE', `${one}/drawings/${mine.id}`), 403);
    await bob.delete(`${one}/drawings/${mine.id}`);
    await admin.delete(`${one}/drawings/${other.id}`);
    const { id: scenario } = await eve.post(one + '/scenarios', { name: 'Celui d’Eve' }), guest = await draw({ scenario });
    await eve.delete(`${one}/drawings/${guest.id}`);
    assert.deepEqual((await state()).drawings, []);
    assert.deepEqual((await saved('SELECT id, hidden FROM drawings WHERE id IN (?, ?, ?) ORDER BY id', mine.id, other.id, guest.id)).map(d => d.hidden), [1, 1, 1]);
    assert.equal(await bob.status('PUT', `${one}/drawings/${mine.id}`, { name: 'x' }), 404, 'a deleted drawing can’t be edited');
});

test('messages', async () => {
    const { id: drawing } = await draw({}), { id } = await bob.post(`${one}/messages/drawing:${drawing}`, { content: ' <b>salut</b> ' });
    await eve.post(`${one}/messages/${parcel}`, { content: 'bonjour' });
    assert.deepEqual((await state()).messages.map(m => [m.ref, m.content, m.author]), [[`drawing:${drawing}`, '<b>salut</b>', 'bob'], [parcel, 'bonjour', 'eve']]);
    for (const user of [eve, admin]) assert.equal(await user.status('PUT', `${one}/messages/${id}`, { content: 'x' }), 403, 'only its author can rewrite it');
    assert.equal(await eve.status('DELETE', `${one}/messages/${id}`), 403);
    await bob.put(`${one}/messages/${id}`, { content: 'modifié' });
    assert.equal((await state()).messages[0].content, 'modifié');
    for (const [method, url] of [['POST', `messages/${parcel}`], ['PUT', `messages/${id}`]]) assert.equal(await bob.status(method, `${one}/${url}`, { content: '  ' }), 400);
    await admin.delete(`${one}/messages/${id}`);
    assert.equal((await state()).messages.length, 1);
    assert.equal((await saved('SELECT content FROM messages WHERE id = ?', id))[0].content, 'modifié');
    for (const ref of ['drawing:999999', 'drawing:x', 'project:1', 'nothing']) assert.equal(await bob.status('POST', `${one}/messages/${ref}`, { content: 'x' }), 404, ref);
});

test('messages of a deleted drawing disappear with it', async () => {
    const { id } = await draw({});
    await bob.post(`${one}/messages/drawing:${id}`, { content: 'hi' });
    await bob.put(`${one}/ratings/drawing:${id}`, { rating: 3 });
    await bob.delete(`${one}/drawings/${id}`);
    const { messages, ratings } = await state();
    assert.deepEqual([messages, ratings], [[], {}]);
});

test('ratings go from 1 to 5, and 0 removes them', async () => {
    const rate = (rating, user = bob) => user.put(`${one}/ratings/${parcel}`, { rating });
    await rate(4);
    await rate(2, eve);
    assert.deepEqual((await state()).ratings, { [parcel]: 2 });
    for (const rating of [-1, 6, 'x', undefined]) assert.equal(await bob.status('PUT', `${one}/ratings/${parcel}`, { rating }), 400, String(rating));
    await rate(0);
    assert.deepEqual((await state()).ratings, {});
});

test('the note and the mark of a parcel are shared', async () => {
    const url = `${one}/parcels/${PARCELS.northEast}`;
    await bob.put(url + '/note', { content: 'Propriétaire : la mairie' });
    await eve.put(url + '/highlight', { on: true });
    await eve.put(url + '/highlight', { on: true }); // twice is fine
    let { notes, highlighted } = await state();
    assert.deepEqual([notes[PARCELS.northEast].content, notes[PARCELS.northEast].author, highlighted], ['Propriétaire : la mairie', 'bob', [PARCELS.northEast]]);
    await eve.put(url + '/note', { content: '  ' }); // emptied
    await bob.put(url + '/highlight', { on: false });
    ({ notes, highlighted } = await state());
    assert.deepEqual([notes, highlighted], [{}, []]);
});

test('the state is only sent again after a change', async () => {
    const { revision, scenario } = await state(), poll = () => bob.get(`${one}/state?scenario=${scenario}&revision=${revision}`);
    assert.deepEqual(await poll(), { revision });
    assert.equal(await bob.status('POST', one + '/drawings', { kind: 'line', points: [a] }), 400);
    assert.deepEqual(await poll(), { revision }, 'a refused change is not a change');
    await draw({}, eve);
    const news = await poll();
    assert.deepEqual([news.revision, news.drawings.length], [revision + 1, 1]);
});

test('everything survives a restart of the server', async () => {
    await draw({ name: 'kept' });
    await site.halt();
    await site.start();
    assert.equal((await state()).drawings[0].name, 'kept', 'and the sessions stay open');
});
