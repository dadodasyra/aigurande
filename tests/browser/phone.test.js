// The same site on a phone: 390 pixels wide, with fingers
const assert = require('node:assert/strict');
const { mapReady, onScreen, soon, title, useBrowser } = require('../helpers/browser');

const suite = useBrowser({ projects: ['one'] });
const { test } = suite;
const fits = async (page, where) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390, `${where} is wider than the screen`);
// Everything that can be touched is large enough. Not checked: links inside a text, and the grip of the sheet, which is as wide as the screen
async function touchable(page, within) {
    const small = await page.locator(`${within} button:visible, ${within} a:visible, ${within} input:visible, ${within} select:visible`).evaluateAll(elements => elements
        .filter(e => !e.closest('.written, .facts, .leaflet-control, .grip') && !(e.type === 'checkbox' && e.closest('label')) && !(e.type === 'radio' && e.closest('label')))
        .map(e => ({ box: e.getBoundingClientRect(), what: e.getAttribute('aria-label') || e.innerText || e.outerHTML.slice(0, 80) }))
        .filter(({ box }) => box.width && (box.height < 30 || box.width < 24)).map(({ box, what }) => `${what} (${Math.round(box.width)}×${Math.round(box.height)})`));
    assert.deepEqual(small, [], `too small to be touched in ${within}`);
}

test('the home page', async open => {
    const page = await open('/', { as: suite.site.admin, phone: true });
    await page.getByRole('heading', { name: 'Projet one' }).waitFor();
    await fits(page, 'the list');
    await page.getByRole('button', { name: 'Nouveau projet' }).tap();
    await page.getByLabel('Nom du projet').waitFor();
    await fits(page, 'the form');
    await touchable(page, '#content');
});

test('the map: everything is reachable, the sheet leaves the map visible', async open => {
    const page = await open('/one/', { as: suite.site.admin, phone: true }), panel = page.locator('#panel');
    await mapReady(page);
    await fits(page, 'the map');
    await touchable(page, '#rail');
    await touchable(page, '#tools');
    const at = await onScreen(page, 60, 40);
    await page.touchscreen.tap(at.x, at.y);
    await soon(async () => assert.equal(await title(page), 'Parcelle A 2'));
    const sheet = await panel.boundingBox();
    assert.ok(sheet.y > 200 && sheet.width === 390, 'a sheet at the bottom');
    const seen = await onScreen(page, 50, 50); // the middle of the parcel
    assert.ok(seen.y < sheet.y, 'the parcel is not behind the sheet');
    await touchable(page, '#panel');
    await panel.getByRole('button', { name: 'Agrandir ou réduire' }).tap();
    await soon(async () => assert.ok((await panel.boundingBox()).height > sheet.height + 100, 'the grip makes it taller'));
    for (const name of ['Couches', 'Ajouter', 'Tableau']) {
        if (await panel.isVisible()) await panel.getByRole('button', { name: 'Fermer' }).tap();
        await page.locator('#rail').getByRole('button', { name }).tap();
        await fits(page, name);
    }
});

test('the table: the names stay on screen without covering the rest', async open => {
    await suite.site.addProject('table');
    const { admin } = suite.site, add = name => admin.post('/table/api/drawings', { kind: 'zone', name, category: 'Terrain', points: [[48, 7], [48.001, 7], [48.001, 7.001]] });
    for (const name of ['1', '2']) await add(name);
    // Every event says that the page has just opened: a first press was once taken for the second one of a double press
    const prepare = () => Object.defineProperty(Event.prototype, 'timeStamp', { get: () => 100 });
    const page = await open('/table/', { as: admin, phone: true, prepare }), name = page.locator('#table-view td.first').first();
    const show = async () => {
        await mapReady(page);
        await page.locator('#rail').getByRole('button', { name: 'Tableau' }).tap();
        await page.locator('#t-tabs').getByText('Zones').tap();
        await page.locator('.table-scroll').evaluate(e => { e.scrollLeft = 200; });
        return name.boundingBox();
    };
    const short = await show();
    assert.ok(short.x === 0 && short.width < 90, `short names: ${JSON.stringify(short)}`);
    await add('Un nom beaucoup plus long que les autres');
    await page.reload();
    const long = await show();
    assert.ok(long.x === 0 && long.width > short.width && long.width < 390 / 2.7, `a long name: ${JSON.stringify(long)}`);
    // Its edge follows the finger, and the table doesn't move meanwhile
    const edge = await page.getByRole('separator').boundingBox(), x = edge.x + edge.width / 2, y = edge.y + edge.height / 2, finger = await page.context().newCDPSession(page);
    const touch = (type, by) => finger.send('Input.dispatchTouchEvent', { type, touchPoints: by === undefined ? [] : [{ x: x + by, y }] });
    await touch('touchStart', 0);
    for (const by of [20, 50, 80]) await touch('touchMove', by);
    await touch('touchEnd');
    const wide = await name.boundingBox();
    assert.ok(wide.x === 0 && Math.abs(wide.width - long.width - 80) < 2, `resized: ${JSON.stringify(wide)}`);
    assert.equal(await page.locator('.table-scroll').evaluate(e => e.scrollLeft), 200);
});

test('drawing with a finger', async open => {
    const page = await open('/one/', { as: suite.site.admin, phone: true });
    await mapReady(page);
    await page.locator('#rail').getByRole('button', { name: 'Ajouter' }).tap();
    await page.locator('[data-act=start][data-kind=line]').tap();
    for (const [x, y] of [[-60, 40], [60, 40]]) { const at = await onScreen(page, x, y); await page.touchscreen.tap(at.x, at.y); }
    await fits(page, 'the drawing bar');
    await touchable(page, '#draw-bar');
    await page.getByRole('button', { name: 'Terminer' }).tap();
    await page.locator('#panel').getByText(/^Tracé · 1(1[7-9]|2[0-3]) m$/).waitFor();
    await touchable(page, '#panel');
    await page.locator('#panel').getByRole('button', { name: 'Enregistrer' }).tap();
    await soon(async () => assert.equal((await suite.site.admin.get('/one/api/state')).drawings.length, 1));
});
