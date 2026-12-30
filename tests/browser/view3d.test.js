// The 3D view at each of its levels, on files made by project-data.js
const assert = require('node:assert/strict');
const { mapReady, script, soon, title, useBrowser } = require('../helpers/browser');
const { CENTRE, at } = require('../helpers/fixtures');
const { until } = require('../helpers/site');

const suite = useBrowser({ projects: [] }, async ({ admin }) => {
    await admin.post('/api/projects', { name: 'Relief', radius: 250, ...CENTRE });
    await until(async () => (await admin.get('/api/projects'))[0].status === 'ready', 'the project');
    await admin.post('/relief/api/drawings', { kind: 'zone', name: 'Pré', points: [[48, 7], [48.0008, 7], [48.0008, 7.001], [48, 7.001]] });
    for (const [icon, color, lng] of [['💧', '', 7.0008], ['🏢', '#d9a800', 6.9992]]) await admin.post('/relief/api/drawings', { kind: 'place', name: 'Lieu ' + icon, icon, color, points: [[48.0004, lng]] });
});
const { test } = suite;
const SMALL = { viewport: { width: 640, height: 480 } }; // drawn without a graphics card here
async function open3D(open, options) {
    const page = await open('/relief/', { as: suite.site.admin, ...SMALL, ...options });
    await mapReady(page);
    await page.getByRole('button', { name: 'Vue 3D' }).click();
    return page;
}
const debug = (page, what) => page.evaluate(`import(${script('view3d.js')}).then(m => { const s = m.debug3D(); return ${what}; })`);
const running = (page, level) => until(() => debug(page, `!!s?.engine && s.level === '${level}'`), `the 3D at level ${level}`, 30);
async function picture(page) { // how many different colours: an empty picture has one or two
    return page.evaluate(async ([image]) => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(image), c => c.charCodeAt(0))])), canvas = new OffscreenCanvas(80, 60), ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0, 80, 60);
        const { data } = ctx.getImageData(0, 0, 80, 60), colors = new Set();
        for (let i = 0; i < data.length; i += 4) colors.add(data[i] >> 4 << 8 | data[i + 1] >> 4 << 4 | data[i + 2] >> 4);
        return colors.size;
    }, [(await page.screenshot()).toString('base64')]);
}
const reports = () => suite.site.log.split('\n').filter(line => line.startsWith('[REPORT]') && !/: slow, /.test(line)); // slow is normal here

test('every device starts with the full level, with the buildings, the trees and the drawings', async open => {
    const page = await open3D(open);
    await running(page, 'full');
    assert.deepEqual(await debug(page, '[s.world.buildings.length, s.world.parcels.length, s.world.vectors.trees.length / 4]'), [1, 5, 2]);
    assert.ok(Math.abs(await debug(page, 's.world.groundAt(100, 0) - s.world.groundAt(-100, 0)') - 20) < 0.2, 'the ground rises by 10 %');
    await soon(async () => assert.ok(await picture(page) > 12, 'something is drawn'), 20);
    assert.deepEqual(reports(), []);
});

test('a lighter level, chosen in the account menu', async open => {
    const page = await open('/relief/', { as: suite.site.admin, ...SMALL });
    await mapReady(page);
    await page.locator('#account-btn').click();
    await page.getByRole('button', { name: 'Qualité de la 3D' }).click();
    await page.getByRole('dialog').locator('[value=light]').check();
    await page.getByRole('dialog').locator('.primary').click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    await page.getByRole('button', { name: 'Vue 3D' }).click();
    await running(page, 'light');
    await soon(async () => assert.ok(await picture(page) > 12), 20);
    assert.deepEqual(reports(), []);
});

test('without WebGL, the simple level opens by itself', async open => {
    const page = await open3D(open, { prepare: noWebgl });
    await running(page, 'simple');
    await page.getByText('la 3D s’ouvre en qualité simplifiée').waitFor();
    await soon(async () => assert.ok(await picture(page) > 12), 20);
    assert.match(reports().join(), /admin 3d: level full: no WebGL2 context/);
});

test('after a crash of the page, it asks before going one level down', async open => {
    const page = await open('/relief/', { as: suite.site.admin, ...SMALL });
    await mapReady(page);
    await page.evaluate(() => { localStorage.setItem('cadastre:relief:view3d:opening', 'full'); }); // left by a page that died
    await page.getByRole('button', { name: 'Vue 3D' }).click();
    await page.getByText('La dernière fois, la 3D a fait planter la page.').waitFor();
    assert.equal(await debug(page, '!!s.engine'), false);
    await page.getByRole('button', { name: 'Réessayer' }).click();
    await running(page, 'full');
});

// ---------- position of the user ----------
const noWebgl = () => { const { getContext } = HTMLCanvasElement.prototype; HTMLCanvasElement.prototype.getContext = function (type, ...more) { return type.startsWith('webgl') ? null : getContext.call(this, type, ...more); }; };
const standing = (east, north, accuracy = 15) => { const [latitude, longitude] = at(east, north); return { latitude, longitude, accuracy }; };
async function blueDot(page) { // middle and number of the pixels that have the blue of the position
    const image = (await page.screenshot()).toString('base64');
    return page.evaluate(async image => {
        const bitmap = await createImageBitmap(new Blob([Uint8Array.from(atob(image), c => c.charCodeAt(0))])), canvas = new OffscreenCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext('2d');
        ctx.drawImage(bitmap, 0, 0);
        const { data, width } = ctx.getImageData(0, 0, bitmap.width, bitmap.height), found = [];
        for (let i = 0; i < data.length; i += 4) if (Math.abs(data[i] - 11) < 8 && Math.abs(data[i + 1] - 99) < 8 && Math.abs(data[i + 2] - 214) < 8) found.push([i / 4 % width, Math.floor(i / 4 / width)]);
        const middle = k => found.map(p => p[k]).sort((a, b) => a - b)[found.length >> 1];
        return { count: found.length, x: middle(0) * innerWidth / width, y: middle(1) * innerWidth / width };
    }, image);
}
for (const [level, prepare] of [['full'], ['simple', noWebgl]]) test(`the position of the user is shown, followed and found, at level ${level}`, async open => {
    const page = await open3D(open, { prepare, permissions: ['geolocation'], geolocation: standing(60, 40) });
    await running(page, level);
    let first;
    await soon(async () => { first = await blueDot(page); assert.ok(first.count > 60, 'the dot is drawn'); }, 20);
    await page.context().setGeolocation(standing(-90, 40));
    await soon(async () => assert.ok((await blueDot(page)).x < first.x - 30, 'the dot follows'), 20);
    await page.locator('#view3d').getByRole('button', { name: 'Ma position' }).click();
    await soon(async () => { const { x, y } = await blueDot(page); assert.ok(Math.hypot(x - 320, y - 240) < 25, `in the middle of the screen, not at ${x}, ${y}`); }, 20);
    const [x, y] = await debug(page, '(c => [c.x, c.y])(s.engine.getCamera())');
    assert.ok(Math.hypot(x + 90, y - 40) < 2, `the camera looks at ${x}, ${y}`);
});

test('a position outside of the 3D, or refused, is said', async open => {
    const away = await open3D(open, { permissions: ['geolocation'], geolocation: standing(5000, 0) });
    await running(away, 'full');
    await away.locator('#view3d').getByRole('button', { name: 'Ma position' }).click();
    await away.getByText('Vous êtes en dehors de la zone de la vue 3D.').waitFor();
    assert.equal((await blueDot(away)).count, 0);
    const refused = await open3D(open, { permissions: [] });
    await running(refused, 'full');
    await refused.locator('#view3d').getByRole('button', { name: 'Ma position' }).click();
    await refused.getByText('La position est bloquée.').waitFor();
});

test('on a phone, the buttons of the 3D stay inside the screen', async open => {
    const page = await open('/relief/', { as: suite.site.admin, phone: true, deviceScaleFactor: 1, prepare: noWebgl });
    await mapReady(page);
    await page.getByRole('button', { name: 'Vue 3D' }).tap();
    await running(page, 'simple');
    const boxes = await page.locator('.v3d-tools .btn').evaluateAll(all => all.map(b => { const { left, right, width } = b.getBoundingClientRect(); return { left, right, width }; }));
    assert.equal(boxes.length, 3);
    for (const { left, right, width } of boxes) assert.ok(left >= 0 && right <= 390 && width >= 40, JSON.stringify(boxes));
});
