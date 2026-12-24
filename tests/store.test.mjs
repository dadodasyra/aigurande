// The queue of changes that makes the maps work without network, against a server reduced to its answers
import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { calls, page, serve, stored, toasts, visit } from './helpers/fake-browser.mjs';

visit('/cadastre/one/');
stored.set('cadastre:token', 'token');
stored.set('cadastre:username', 'bob');

let world, online, refuse; // what the server knows, whether it can be reached, and (method, path) -> HTTP error or nothing
const answer = (method, path, body) => {
    if (!online) return 'offline';
    const refused = refuse(method, path);
    if (refused) return refused;
    if (path.startsWith('/state')) {
        const asked = new URL('http://x' + path).searchParams, wanted = Number(asked.get('scenario'));
        const scenario = world.scenarios.some(s => s.id === wanted) ? wanted : world.shown.scenario || 1;
        if (Number(asked.get('revision')) === world.revision && wanted === scenario) return { revision: world.revision };
        return structuredClone({ ...world, scenario, drawings: world.drawings.filter(d => d.scenario === scenario) });
    }
    world.revision++;
    if (method === 'POST' && path === '/drawings') {
        const known = world.drawings.find(d => d.key === body.key);
        if (known) return { id: known.id };
        world.drawings.push({ id: ++world.last, author: 'bob', ...body });
        return { id: world.last };
    }
    if (method === 'POST' && path === '/scenarios') { world.scenarios.push({ id: ++world.last, name: body.name }); return { id: world.last }; }
    if (method === 'DELETE' && path.startsWith('/scenarios/')) world.scenarios = world.scenarios.filter(s => s.id !== Number(path.split('/')[2]));
    if (method === 'DELETE' && path.startsWith('/drawings/')) world.drawings = world.drawings.filter(d => d.id !== Number(path.split('/')[2]));
    return method === 'POST' ? { id: ++world.last } : { success: true };
};
let pages = 0;
async function open(scenario) { // the page, opened or reloaded: the module starts from nothing, the storage stays
    page.closeAll();
    const store = await import(`../public/store.js?page=${++pages}`);
    await store.start(scenario);
    return store;
}
const sent = () => calls.filter(([method]) => method !== 'GET').map(([method, path]) => `${method} ${path}`);
const outbox = (key = 'outbox') => JSON.parse(stored.get('cadastre:one:' + key) || '[]');
const names = store => store.state.drawings.map(d => d.name);
const point = name => ({ kind: 'place', name, points: [[48, 7]] });

beforeEach(() => {
    for (const key of [...stored.keys()]) if (key.startsWith('cadastre:one:')) stored.delete(key);
    Object.assign(page, { hidden: false, full: false });
    toasts.length = calls.length = 0;
    online = true;
    refuse = () => null;
    world = { revision: 1, last: 100, scenarios: [{ id: 1, name: 'Base' }, { id: 2, name: 'Autre' }], shown: { scenario: null, by: null, count: 0 }, drawings: [], notes: {}, messages: [], ratings: {}, highlighted: [] };
    serve(answer);
});

test('a change shows at once, then takes the number given by the server', async () => {
    const store = await open(), seen = [];
    store.onChange(state => seen.push(state.drawings.length));
    const id = store.addDrawing(point('a'));
    assert.deepEqual([store.state.drawings[0].id, store.state.drawings[0].author, seen], [id, 'bob', [1]]);
    assert.match(id, /^new-/);
    await store.sync();
    assert.deepEqual([store.state.drawings.map(d => d.id), store.realId(id), store.state.pending], [[101], 101, 0]);
    assert.ok(seen.every(n => n === 1), 'it never disappears nor shows twice on the way');
});

test('a change that was just accepted doesn’t blink when another one is made', async () => {
    const store = await open();
    let release = null;
    serve(async (...request) => { const said = answer(...request); if (request[1].startsWith('/state')) await new Promise(resolve => { release = resolve; }); return said; });
    store.addDrawing(point('a'));
    while (!release) await new Promise(setImmediate); // accepted, but the new state is still on its way
    store.setNote('p1', 'note');
    assert.deepEqual([names(store), store.state.notes.p1.content], [['a'], 'note']);
    serve(answer);
    release();
    await store.sync();
    assert.deepEqual([names(store), store.state.pending], [['a'], 0]);
});

test('without network, changes are kept, then sent once and in order', async () => {
    const store = await open();
    online = false;
    store.addDrawing(point('a'));
    store.setNote('p1', ' note ');
    store.setRating('parcel:p1', 4);
    store.setHighlight('p1', true);
    store.addMessage('parcel:p1', 'salut');
    await store.sync();
    const { state } = store;
    assert.deepEqual([state.offline, state.pending], [true, 5]);
    assert.deepEqual([names(store), state.notes.p1.content, state.ratings['parcel:p1'], [...state.highlighted], state.messages[0].content], [['a'], 'note', 4, ['p1'], 'salut']);
    calls.length = 0;
    online = true;
    page.fire('online');
    await store.sync();
    assert.deepEqual(sent(), ['POST /drawings', 'PUT /parcels/p1/note', 'PUT /ratings/parcel:p1', 'PUT /parcels/p1/highlight', 'POST /messages/parcel:p1']);
    assert.deepEqual([store.state.offline, store.state.pending, outbox()], [false, 0, []]);
});

test('what is waiting survives a closed page', async () => {
    const before = await open();
    online = false;
    before.addDrawing(point('a'));
    await before.sync();
    online = true;
    const after = await open();
    assert.deepEqual([names(after), after.state.pending, world.drawings.length], [['a'], 0, 1]);
});

test('without network, a project opens as it was last seen, and catches up later', async () => {
    const before = await open();
    before.addDrawing(point('a'));
    await before.sync();
    online = false;
    const after = await open();
    assert.deepEqual([names(after), after.state.offline, after.state.pending], [['a'], true, 0]);
    after.addDrawing(point('b'));
    await after.sync();
    assert.deepEqual([names(after), after.state.pending], [['a', 'b'], 1]);
    online = true;
    await after.sync();
    assert.deepEqual([names(after), after.state.offline, after.state.pending, world.drawings.length], [['a', 'b'], false, 0, 2]);
});

test('a project that is no longer accessible is not kept', async () => {
    await open();
    assert.ok(stored.has('cadastre:one:state'));
    serve(() => 404);
    await assert.rejects(open());
    assert.ok(!stored.has('cadastre:one:state'));
    serve(() => 'offline');
    await assert.rejects(open());
});

test('an answer lost on the way doesn’t save things twice', async () => {
    const store = await open();
    serve((...request) => { const said = answer(...request); return request[0] === 'POST' ? 'offline' : said; }); // received, but the phone doesn't know
    store.addDrawing(point('a'));
    await store.sync();
    assert.deepEqual([world.drawings.length, store.state.pending], [1, 1]);
    serve(answer);
    await store.sync();
    assert.deepEqual([world.drawings.length, store.state.drawings.length, store.state.pending], [1, 1, 0]);
});

test('what is done offline on a new drawing follows it when it gets its number', async () => {
    const store = await open();
    online = false;
    const id = store.addDrawing(point('a'));
    store.editDrawing(id, { name: 'b' });
    store.addMessage('drawing:' + id, 'dessus');
    store.setRating('drawing:' + id, 2);
    store.deleteDrawing(id);
    assert.deepEqual(names(store), []);
    online = true;
    await store.sync();
    assert.deepEqual(sent().slice(-5), ['POST /drawings', 'PUT /drawings/101', 'POST /messages/drawing:101', 'PUT /ratings/drawing:101', 'DELETE /drawings/101']);
    store.editDrawing(id, { name: 'c' }); // a panel that still has the temporary number
    await store.sync();
    assert.equal(sent().at(-1), 'PUT /drawings/101');
});

test('a change that is refused doesn’t block the others, and what was typed is kept', async () => {
    const store = await open();
    refuse = (method, path) => path === '/drawings/9' ? 403 : null;
    store.deleteDrawing(9);
    store.setNote('p1', 'note');
    await store.sync();
    assert.deepEqual([sent(), store.state.pending, toasts], [['DELETE /drawings/9', 'PUT /parcels/p1/note'], 0, ['refusé 403']]);
    assert.deepEqual(outbox('outboxRefused').map(o => [o.type, o.id, o.error]), [['deleteDrawing', 9, 'refusé 403']]);
});

test('a server that is restarting is not a refusal', async () => {
    const store = await open();
    for (const status of [502, 503, 504, 429, 401]) {
        refuse = () => status;
        if (status === 502) store.setNote('p1', 'note');
        await store.sync();
        assert.equal(outbox().length, 1, `HTTP ${status}`);
    }
    refuse = () => null;
    await store.sync();
    assert.deepEqual([outbox(), outbox('outboxRefused'), sent().at(-1)], [[], [], 'PUT /parcels/p1/note']);
});

test('a full storage is said, and nothing pretends to be saved', async () => {
    const store = await open();
    page.full = true;
    assert.equal(store.addDrawing(point('a')), null);
    assert.match(toasts[0], /mémoire du navigateur est pleine/);
    assert.deepEqual(names(store), []);
});

test('the others’ changes arrive by polling, not in a page that nobody looks at', async () => {
    const store = await open();
    world.drawings.push({ id: 50, scenario: 1, ...point('from eve') });
    world.revision++;
    page.hidden = true;
    calls.length = 0;
    page.fire('tick');
    assert.equal(calls.length, 0);
    page.hidden = false;
    page.fire('visibilitychange');
    await store.sync();
    assert.deepEqual(names(store), ['from eve']);
});

test('a change waiting in another tab shows in this one', async () => {
    const store = await open();
    online = false;
    stored.set('cadastre:one:outbox', JSON.stringify([{ type: 'note', key: 'k', parcel: 'p1', content: 'autre onglet', at: '' }]));
    page.fire('storage', { key: 'cadastre:one:outbox' });
    assert.equal(store.state.notes.p1.content, 'autre onglet');
    await store.sync();
});

test('a drawing stays in the scenario where it was made', async () => {
    const store = await open();
    online = false;
    store.addDrawing(point('in the first'));
    await store.sync();
    online = true;
    await store.openScenario(2);
    assert.deepEqual([store.state.scenario, names(store), world.drawings.map(d => d.scenario)], [2, [], [1]]);
    assert.equal((await open()).state.scenario, 2, 'the page opens again where it was');
});

test('a scenario that was deleted meanwhile', async () => {
    const store = await open(2);
    world.scenarios.pop();
    world.revision++;
    await store.sync();
    assert.deepEqual([store.state.scenario, toasts], [1, ['Ce scénario a été supprimé. Voici « Base ».']]);
});

test('scenario actions need the network, and first send what is waiting', async () => {
    const store = await open();
    online = false;
    store.addDrawing(point('a'));
    await assert.rejects(store.createScenario('Copie', 1), /connecté à internet/);
    online = true;
    calls.length = 0;
    await store.createScenario('Copie', 1);
    assert.deepEqual(sent(), ['POST /drawings', 'POST /scenarios'], 'so that the copy is complete');
    assert.equal(store.scenarioName(store.state.scenario), 'Copie');
    const { scenario } = store.state;
    await store.deleteScenario(scenario);
    assert.deepEqual([store.state.scenario, toasts], [1, []]);
});

test('a scenario shown to everyone', async t => {
    const show = by => { world.shown = { scenario: 2, by, count: world.shown.count + 1 }; world.revision++; };
    const settle = async store => { await store.sync(); await store.sync(); };
    await t.test('opens on the other maps', async () => {
        const store = await open();
        show('eve');
        await settle(store);
        assert.deepEqual([store.state.scenario, toasts], [2, ['eve montre le scénario « Autre » à tout le monde.']]);
        await store.openScenario(1);
        await settle(store);
        assert.equal(store.state.scenario, 1, 'once: everyone may leave it');
    });
    await t.test('waits for someone who is drawing', async () => {
        const store = await open();
        let busy = true;
        store.setBusy(() => busy);
        await store.openScenario(1);
        show('eve');
        await settle(store);
        assert.equal(store.state.scenario, 1);
        busy = false;
        await settle(store);
        assert.equal(store.state.scenario, 2);
    });
    await t.test('doesn’t replace the one of a link', async () => {
        show('eve');
        const store = await open(1);
        await settle(store);
        assert.equal(store.state.scenario, 1);
    });
});

test('what the former sites had not sent yet is sent', async () => {
    for (const [key, value] of Object.entries({
        offlineNotes: [{ type: 'public', parcelId: 'p1', content: 'note' }, { type: 'private', parcelId: 'p2', content: 'message' }],
        offlineRatings: [{ entityRef: 'parcel:p1', rating: 3 }, { entityRef: 'line:7', rating: 5 }, { entityRef: 'line:8', rating: 1 }],
        offlineLines: [{ type: 'Eau', color: 'blue', coords: [{ lat: 48, lng: 7 }, [48.1, 7]] }], offlineSurfaces: [{ name: 'z', category: 'c', color: 'red', coordinates: [[48, 7], [48.1, 7], [48, 7.1]] }]
    })) stored.set('cadastre:one:' + key, JSON.stringify(value));
    world.drawings.push({ id: 60, scenario: 1, oldRef: 'line:7', ...point('old') });
    const store = await open();
    await store.sync();
    assert.deepEqual(sent(), ['PUT /parcels/p1/note', 'POST /messages/parcel:p2', 'PUT /ratings/parcel:p1', 'PUT /ratings/drawing:60', 'POST /drawings', 'POST /drawings']);
    assert.deepEqual(world.drawings.slice(1).map(d => [d.kind, d.name || '', d.category, d.points]), [['line', '', 'Eau', [[48, 7], [48.1, 7]]], ['zone', 'z', 'c', [[48, 7], [48.1, 7], [48, 7.1]]]]);
    assert.ok(!stored.has('cadastre:one:offlineLines'), 'only once');
});
