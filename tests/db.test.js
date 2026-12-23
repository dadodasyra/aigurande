const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const { openDatabase, withoutDoubles } = require('../db');
const { temporaryFolder } = require('./helpers/site');

const [a, b, c] = [[48, 7], [48.1, 7], [48, 7.1]];
const newFile = () => path.join(temporaryFolder(), 'database.sqlite');

test('withoutDoubles', async t => {
    await t.test('two points in a row at the same place are one', () => assert.deepEqual(withoutDoubles('line', [a, a, b, b, b]), [a, b]));
    await t.test('a zone doesn’t repeat its first point', () => assert.deepEqual(withoutDoubles('zone', [a, b, c, a, a]), [a, b, c]));
    await t.test('a line may come back to its start', () => assert.deepEqual(withoutDoubles('line', [a, b, c, a]), [a, b, c, a]));
    await t.test('2 cm apart is the same place, 20 cm is not', () => {
        assert.equal(withoutDoubles('line', [a, [48 + 1e-7, 7]]).length, 1);
        assert.equal(withoutDoubles('line', [a, [48 + 2e-6, 7]]).length, 2);
    });
    await t.test('the points given are not modified', () => { const points = [a, a, b]; withoutDoubles('zone', points); assert.equal(points.length, 3); });
});

test('opening the database again keeps what is in it', async () => {
    const file = newFile();
    let db = await openDatabase(file);
    const { id, changes } = await db.run(`INSERT INTO users (username, password) VALUES ('Bob', 'x')`);
    assert.deepEqual([id, changes], [1, 1]);
    await db.close();
    db = await openDatabase(file);
    assert.equal((await db.get('SELECT username FROM users WHERE username = ?', 'bob')).username, 'Bob'); // capitals don't count
    await assert.rejects(db.run(`INSERT INTO users (username, password) VALUES ('BOB', 'x')`), /UNIQUE/);
    await assert.rejects(db.run('INSERT INTO project_members (project_id, user_id) VALUES (99, 1)'), /FOREIGN KEY/);
    await db.close();
});

test('a database from before the areas gets their columns, and keeps its projects', async () => {
    const file = newFile();
    let db = await openDatabase(file);
    await db.run(`INSERT INTO projects (slug, name, marker, lat, lng, radius) VALUES ('one', 'One', 'x', 48, 7, 500)`);
    for (const column of ['area_lat', 'area_lng', 'area_radius']) await db.exec(`ALTER TABLE projects DROP COLUMN ${column}`);
    await db.close();
    db = await openDatabase(file);
    assert.deepEqual(await db.get('SELECT slug, radius, area_radius FROM projects'), { slug: 'one', radius: 500, area_radius: null });
    await db.close();
});

test('shapes recorded with doubled points are corrected, once', async () => {
    const file = newFile();
    let db = await openDatabase(file);
    await db.exec(`INSERT INTO projects (id, slug, name, marker, lat, lng, radius) VALUES (1, 'one', 'One', 'x', 48, 7, 500);
        INSERT INTO scenarios (id, project_id, name) VALUES (1, 1, 'Base');`);
    const add = (id, kind, points) => db.run('INSERT INTO drawings (id, project_id, scenario_id, kind, points) VALUES (?, 1, 1, ?, ?)', id, kind, JSON.stringify(points));
    const points = async id => JSON.parse((await db.get('SELECT points FROM drawings WHERE id = ?', id)).points);
    await add(1, 'line', [a, a, b, b]);
    await add(2, 'zone', [a, b, c, a]);
    await add(3, 'line', [a, a]); // nothing would be left of it: not touched
    await add(4, 'place', [a]);
    await db.exec('PRAGMA user_version = 0'); // as before the correction existed
    await db.close();

    db = await openDatabase(file);
    assert.deepEqual([await points(1), await points(2), await points(3), await points(4)], [[a, b], [a, b, c], [a, a], [a]]);
    assert.equal((await db.get('SELECT revision FROM projects')).revision, 2, 'open maps must hear about it');
    await db.run('UPDATE drawings SET points = ? WHERE id = 1', JSON.stringify([a, a, b]));
    await db.close();

    db = await openDatabase(file);
    assert.deepEqual(await points(1), [a, a, b], 'the correction ran a second time');
    assert.equal((await db.get('SELECT revision FROM projects')).revision, 2);
    await db.close();
});
