const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { PARCELS } = require('../helpers/fixtures');
const { mapReady, soon, title, useBrowser } = require('../helpers/browser');

const suite = useBrowser({ projects: ['one'] }, async ({ admin }) => {
    const square = (lat, size) => [[lat, 7], [lat + size, 7], [lat + size, 7 + size], [lat, 7 + size]];
    for (const [name, category, size] of [['Zone 10', 'Eau', 0.001], ['Zone 9', 'Terrain', 0.002], ['', 'Terrain', 0.0005]]) await admin.post('/one/api/drawings', { kind: 'zone', name, category, points: square(48.002, size) });
    await admin.post('/one/api/drawings', { kind: 'line', name: 'Câble', category: 'Eau', points: [[48, 7], [48.001, 7]] });
    for (const id of [PARCELS.northEast, PARCELS.far]) await admin.put(`/one/api/parcels/${id}/highlight`, { on: true });
});
const { test } = suite;
const openTable = async (open, tab) => {
    const page = await open('/one/', { as: suite.site.admin });
    await mapReady(page);
    await page.getByRole('button', { name: 'Tableau' }).click();
    if (tab) await page.locator('#t-tabs').getByText(tab).click();
    return page;
};
const names = page => page.locator('#table-view [data-field=name]').evaluateAll(inputs => inputs.map(i => i.value));

test('parcels: those of the project first, then all, with their total', async open => {
    const page = await openTable(open), rows = page.locator('#table-view tbody tr'), sum = page.locator('.table-sum');
    assert.equal(await rows.count(), 2);
    await sum.getByText('2 parcelles').waitFor();
    await sum.getByText('(1,26 ha)').waitFor();
    await page.getByLabel('Parcelles affichées').selectOption('all');
    assert.equal(await rows.count(), 5);
    await page.getByRole('searchbox').fill('b 7');
    await soon(async () => assert.equal(await rows.count(), 1));
    await rows.getByRole('button', { name: 'B 7' }).click(); // goes to the map
    assert.equal(await title(page), 'Parcelle B 7');
    assert.equal(await page.locator('#table-view').isVisible(), false);
});

test('sorting: 9 before 10, empty names last, the largest first', async open => {
    const page = await openTable(open, 'Zones');
    assert.deepEqual(await names(page), ['Zone 9', 'Zone 10', '']);
    await page.getByRole('button', { name: 'Nom' }).click();
    assert.deepEqual(await names(page), ['Zone 10', 'Zone 9', '']);
    await page.getByRole('button', { name: 'Surface (m²)' }).click();
    assert.deepEqual(await names(page), ['Zone 9', 'Zone 10', '']);
});

test('the first column can be resized, and stays so on this device', async open => {
    const page = await openTable(open, 'Zones'), width = async () => Math.round((await page.locator('#table-view th.first').boundingBox()).width), automatic = await width();
    const edge = async () => { const { x, y, width: w, height } = await page.getByRole('separator').boundingBox(); return [x + w / 2, y + height / 2]; };
    const drag = async by => { const [x, y] = await edge(); await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + by / 2, y); await page.mouse.move(x + by, y); await page.mouse.up(); };
    await drag(120);
    assert.equal(await width(), automatic + 120);
    assert.deepEqual(await names(page), ['Zone 9', 'Zone 10', ''], 'dragging doesn’t sort');
    await drag(-1000);
    assert.equal(await width(), 64, 'never too narrow to be caught again');
    await page.locator('#t-tabs').getByText('Parcelles').click();
    assert.equal(await page.locator('.grid.sized').count(), 0, 'each tab has its own width');
    await drag(60);
    await page.reload();
    await mapReady(page);
    await page.getByRole('button', { name: 'Tableau' }).click();
    await page.locator('#t-tabs').getByText('Zones').click();
    assert.equal(await width(), 64);
    await page.getByRole('separator').press('ArrowRight');
    assert.equal(await width(), 80);
    await page.mouse.dblclick(...await edge());
    assert.equal(await width(), automatic);
});

test('a cell can be edited, and Enter goes down', async open => {
    const page = await openTable(open, 'Zones'), first = page.locator('#table-view [data-field=category]').first();
    await first.fill('Forêt');
    await first.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Catégorie : Zone 10');
    await soon(async () => assert.equal((await suite.site.admin.get('/one/api/state')).drawings.find(d => d.name === 'Zone 9').category, 'Forêt'));
});

test('selected rows are the ones that count', async open => {
    const page = await openTable(open, 'Zones'), sum = page.locator('.table-sum');
    await page.getByLabel('Sélectionner Zone 9').check();
    await sum.getByText('1 zone sélectionnée').waitFor();
    await page.getByRole('button', { name: 'Tout désélectionner' }).click();
    await sum.getByText('3 zones', { exact: true }).waitFor();
});

test('the Excel file', async open => {
    const page = await openTable(open), [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Télécharger' }).click()]);
    assert.match(download.suggestedFilename(), /^Projet one - Plan de base - \d{4}-\d\d-\d\d\.xlsx$/);
    const file = fs.readFileSync(await download.path()), sheets = [];
    for (let at = 0; file.readUInt32LE(at) === 0x04034b50;) { // see tests/xlsx.test.mjs for the format itself
        const size = file.readUInt32LE(at + 18), start = at + 30 + file.readUInt16LE(at + 26), name = file.toString('utf8', at + 30, start);
        if (name.includes('worksheets/')) sheets.push(zlib.inflateRawSync(file.subarray(start, start + size)).toString());
        at = start + size;
    }
    assert.equal(sheets.length, 4);
    for (const text of ['A 2', '13 n° 47', 'Testville']) assert.ok(sheets[0].includes(`>${text}<`), text);
    assert.doesNotMatch(sheets[0], />B 7</, 'only what the table shows');
    for (const [i, text] of [[1, 'Zone 9'], [2, 'Câble']]) assert.ok(sheets[i].includes(text), text);
});
