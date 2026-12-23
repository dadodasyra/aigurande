// project-data.js, against the stand-in of the map services (helpers/fake-ign.mjs)
const assert = require('node:assert/strict');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { before, describe, test } = require('node:test');
const zlib = require('node:zlib');
const { localFrame } = require('../project-data');
const { CENTRE, PARCELS, cadastre } = require('./helpers/fixtures');
const { FAKE_IGN, ROOT, temporaryFolder } = require('./helpers/site');

const FILES = ['3d/meta.json', '3d/satellite.jpg', '3d/terrain.bin', '3d/vectors.json', 'cadastre.json', 'slope.json', 'slope.png'];
function build(cwd, { lat = CENTRE.lat, lng = CENTRE.lng, radius = 250, fake = {} } = {}) {
    fs.writeFileSync(path.join(cwd, 'fake-ign.json'), JSON.stringify(fake));
    return new Promise(resolve => execFile(process.execPath, [path.join(ROOT, 'project-data.js'), 'out', JSON.stringify({ lat, lng, radius })],
        { cwd, env: { ...process.env, NODE_OPTIONS: FAKE_IGN } }, (err, stdout) => resolve({ code: err ? err.code : 0, lines: stdout.trim().split('\n') })));
}
const filesIn = folder => fs.existsSync(folder) ? fs.readdirSync(folder, { recursive: true }).map(f => f.split(path.sep).join('/')).filter(f => f.includes('.')).sort() : [];
const near = (value, expected, margin, what) => assert.ok(Math.abs(value - expected) <= margin, `${what}: ${value}, expected ${expected} ± ${margin}`);

test('the local frame is in metres', () => {
    const frame = localFrame(48, 7), [x, y] = frame.toLocal([7 + 100 / frame.mLon, 48 - 50 / frame.mLat]);
    near(x, 100, 1e-6, 'east');
    near(y, -50, 1e-6, 'north');
    near(frame.mLat, 111200, 50, 'metres per degree of latitude');
    near(frame.mLon, 74625, 50, 'metres per degree of longitude');
    const [south, west, north, east] = frame.bbox(100);
    assert.deepEqual(frame.toLocal([east, north]).map(Math.round), [100, 100]);
    assert.deepEqual(frame.toLocal([west, south]).map(Math.round), [-100, -100]);
});

describe('a complete project', () => {
    let cwd, result;
    const read = file => fs.readFileSync(path.join(cwd, 'out', file)), json = file => JSON.parse(read(file));
    before(async () => { cwd = temporaryFolder(); result = await build(cwd); });

    test('says what it does, and ends with a summary', () => {
        assert.equal(result.code, 0);
        assert.equal(result.lines.at(-1), '5 parcelles (Testville) · 1 bâtiments, 2 arbres');
        assert.ok(result.lines.includes('Cadastre de Testville…'));
    });
    test('writes every file, and no unfinished one', () => assert.deepEqual(filesIn(path.join(cwd, 'out')), FILES));

    test('parcels: only those within the radius, with the names of the communes', () => {
        const { features, communes } = json('cadastre.json');
        assert.deepEqual(features.map(f => f.id).sort(), Object.values(PARCELS).sort());
        assert.deepEqual(features.find(f => f.id === PARCELS.far).geometry, cadastre.features.at(-1).geometry);
        assert.deepEqual(communes, { 67001: 'Testville' }, 'only the communes that have a parcel here');
    });

    test('slopes: 10 % everywhere on a plane that rises by 10 %', () => {
        const { bounds: [[south, west], [north, east]], degScale } = json('slope.json'), png = read('slope.png'), frame = localFrame(CENTRE.lat, CENTRE.lng);
        assert.deepEqual([...frame.toLocal([west, south]), ...frame.toLocal([east, north])].map(Math.round), [-250, -250, 250, 250]);
        assert.equal(png.toString('latin1', 1, 4), 'PNG');
        assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [500, 500]);
        const length = png.readUInt32BE(33), rows = zlib.inflateSync(png.subarray(41, 41 + length)); // the first chunk after the header
        assert.equal(png.toString('latin1', 37, 41), 'IDAT');
        const column = 250;
        let grey = 0;
        for (let y = 0; y < 500; y++) { // undo the "up" filter
            assert.equal(rows[y * 501], 2);
            grey = (grey + rows[y * 501 + 1 + column]) & 255;
            near(grey / degScale, 5.71, 0.3, `degrees at row ${y}`);
        }
    });

    test('terrain: the right height at the right place', () => {
        const { half, n, step, zBase, zScale, lat0, lon0 } = json('3d/meta.json'), data = read('3d/terrain.bin');
        assert.deepEqual([half, n, step, lat0, lon0], [250, 501, 1, CENTRE.lat, CENTRE.lng]);
        assert.equal(data.length, n * n * 2);
        const height = (x, y) => zBase + data.readUInt16LE(((half - y) / step * n + (x + half) / step) * 2) / zScale;
        for (const [x, y] of [[0, 0], [200, 0], [-200, 100], [100, -240]]) near(height(x, y), 200 + x / 10, 0.1, `height at ${x}, ${y}`);
    });

    test('buildings, roads and water are clipped to the square', () => {
        const { buildings, roads, streams, water, hedges } = json('3d/vectors.json');
        assert.equal(buildings.length, 1); // not the one that crosses the edge
        const { rings, ...building } = buildings[0];
        assert.deepEqual(building, { src: 'bdtopo', id: 'BATIMENT1', h: 5, zSol: 197, zEave: 202, zRidge: 204, nature: 'Indifférenciée', usage: 'Résidentiel' }); // empty values left out
        near(rings[0][0][0], -30, 0.1, 'corner of the building');
        assert.equal(roads.length, 1);
        assert.equal(roads[0].w, 5);
        assert.ok(roads[0].p.length > 20 && roads[0].p.every(([x]) => Math.abs(x) <= 270), 'the road stops at the edge');
        assert.equal(streams.length, 1); // not the fictitious one
        assert.equal(water.length, 1);
        assert.equal(hedges.length, 1);
    });

    test('trees: found in the LiDAR, but not on roofs nor on water', () => {
        const { trees } = json('3d/vectors.json');
        assert.equal(trees.length, 8); // x, y, height, crown for each
        near(trees[0], -60, 1, 'x of the nearest'); near(trees[1], 20, 1, 'y of the nearest'); near(trees[2], 8, 0.5, 'its height');
        near(trees[4], 50, 1, 'x of the other'); near(trees[5], 50, 1, 'y of the other'); near(trees[6], 12, 0.5, 'its height');
    });

    test('existing files are kept, a deleted one is built again', async () => {
        fs.writeFileSync(path.join(cwd, 'out/cadastre.json'), 'made by hand');
        fs.rmSync(path.join(cwd, 'out/slope.json'));
        const again = await build(cwd);
        assert.equal(again.code, 0);
        assert.equal(read('cadastre.json').toString(), 'made by hand');
        assert.equal(json('slope.json').degScale, 4);
        assert.equal((await build(cwd)).lines.at(-1), 'Rien à faire');
    });
});

test('outside of France: a clear error and no file', async () => {
    const cwd = temporaryFolder(), { code, lines } = await build(cwd, { lat: 40 });
    assert.equal(code, 1);
    assert.equal(lines.at(-1), 'Aucune commune française à cet endroit');
    assert.deepEqual(filesIn(path.join(cwd, 'out')), []);
});
test('a commune without a digital cadastre is named in the error', async () => {
    const { code, lines } = await build(temporaryFolder(), { fake: { cadastre: 'missing' } });
    assert.equal(code, 1);
    assert.equal(lines.at(-1), 'Pas de cadastre numérique ici (Testville)');
});
test('outside of IGN’s coverage, the map works without slopes and 3D', async () => {
    const cwd = temporaryFolder(), { code, lines } = await build(cwd, { fake: { relief: 'none' } });
    assert.equal(code, 0);
    assert.equal(lines.at(-1), '5 parcelles (Testville) · pas de relief disponible ici');
    assert.deepEqual(filesIn(path.join(cwd, 'out')), ['cadastre.json']);
});
test('when IGN is down, the parcels are kept and the next run completes the project', async () => {
    const cwd = temporaryFolder(), first = await build(cwd, { fake: { relief: 'down' } });
    assert.equal(first.code, 0);
    assert.match(first.lines.at(-1), /^5 parcelles \(Testville\) · relief et 3D indisponibles \(data\.geopf\.fr a répondu 503\)$/);
    assert.deepEqual(filesIn(path.join(cwd, 'out')), ['cadastre.json']);
    assert.equal((await build(cwd)).lines.at(-1), '1 bâtiments, 2 arbres');
    assert.deepEqual(filesIn(path.join(cwd, 'out')), FILES);
});
test('a short network failure is retried', async () => {
    const { code, lines } = await build(temporaryFolder(), { fake: { hiccups: 2 } });
    assert.equal(code, 0);
    assert.match(lines.at(-1), /^5 parcelles/);
});
