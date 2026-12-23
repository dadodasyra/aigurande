// One person on a map: parcels, drawings, layers, links, zoom
const assert = require('node:assert/strict');
const { PARCELS } = require('../helpers/fixtures');
const { clickAt, drawShape, mapReady, onMap, onScreen, save, soon, title, useBrowser } = require('../helpers/browser');

const suite = useBrowser({ projects: ['one'] });
const { test } = suite;
const openMap = async (open, address = '/one/', options) => { const page = await open(address, { as: suite.site.admin, ...options }); await mapReady(page); return page; };
const state = (slug = 'one') => suite.site.admin.get(`/${slug}/api/state`);
const project = async slug => { await suite.site.addProject(slug); return `/${slug}/`; }; // an empty one
const SQUARE = [[-60, -60], [40, -60], [40, 40], [-60, 40]];

test('a parcel: what is known about it, and what is written there', async open => {
    const page = await openMap(open), panel = page.locator('#panel');
    await clickAt(page, 60, 40);
    assert.equal(await title(page), 'Parcelle A 2');
    await panel.getByText('Testville · 1,00 ha').waitFor();
    await panel.getByLabel('Note commune').fill('Accès par le nord <b>');
    await save(page);
    await page.getByText('Note enregistrée').waitFor();
    await panel.getByRole('button', { name: '4 sur 5' }).click();
    await panel.getByLabel('Parcelle du projet').check();
    await panel.getByLabel('Écrire un message').fill('Bonjour');
    await panel.getByRole('button', { name: 'Envoyer' }).click();
    await panel.locator('.message', { hasText: 'Bonjour' }).waitFor();
    await soon(async () => {
        const { notes, ratings, highlighted, messages } = await state();
        assert.deepEqual([notes[PARCELS.northEast]?.content, ratings, highlighted, messages.map(m => m.content)], ['Accès par le nord <b>', { ['parcel:' + PARCELS.northEast]: 4 }, [PARCELS.northEast], ['Bonjour']]);
    });
    await page.reload();
    await mapReady(page);
    await clickAt(page, 60, 40);
    assert.equal(await panel.getByLabel('Note commune').inputValue(), 'Accès par le nord <b>');
    assert.equal(await panel.locator('.stars .on').count(), 4);
});

test('parcels with a hole or in several parts', async open => {
    const page = await openMap(open);
    await clickAt(page, 20, -20);
    assert.equal(await title(page), 'Parcelle B 7');
    await page.getByRole('button', { name: 'Fermer' }).click();
    await clickAt(page, 50, -50); // in the hole
    await page.waitForTimeout(200);
    assert.equal(await page.locator('#panel').isVisible(), false);
    await clickAt(page, 185, 5); // the second part
    assert.equal(await title(page), 'Parcelle 13 n° 47');
});

test('drawing a zone, changing it, deleting it', async open => {
    const address = await project('zone'), page = await openMap(open, address), panel = page.locator('#panel');
    await drawShape(page, 'zone', SQUARE);
    await panel.getByText(/^Zone · (0,9|1,0)\d ha$/).waitFor(); // a click is right to a pixel, 1.6 m here
    await panel.getByLabel('Nom').fill('Le pré');
    await panel.getByRole('button', { name: 'Végétation' }).click();
    await save(page);
    await soon(async () => assert.equal(await title(page), 'Le pré'));
    await soon(async () => assert.deepEqual((await state('zone')).drawings.map(d => [d.kind, d.name, d.category, d.color, d.points.length]), [['zone', 'Le pré', 'Végétation', 'green', 4]]));
    for (const parcel of ['A 1', 'A 2', 'A 10', 'B 7']) await panel.getByRole('link', { name: parcel, exact: true }).waitFor(); // it covers a part of each
    await page.locator('.map-label span', { hasText: 'Le pré' }).waitFor();

    await panel.getByRole('button', { name: 'Modifier' }).click();
    await panel.getByLabel('Description').fill('À faucher en juin');
    await save(page);
    await panel.getByText('À faucher en juin').waitFor();

    await panel.getByRole('button', { name: 'Changer le contour' }).click();
    const from = await onScreen(page, 40, 40), to = await onScreen(page, 90, 40);
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    await page.getByRole('button', { name: 'Terminer' }).click();
    await soon(async () => assert.ok(Math.abs((await onMap(page, `(view, points) => import('./geo.js').then(geo => geo.area(points))`, (await state('zone')).drawings[0].points)) - 12500) < 400));

    await panel.getByRole('button', { name: 'Supprimer' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Supprimer' }).click();
    await soon(async () => assert.deepEqual((await state('zone')).drawings, []));
    assert.equal(await page.locator('.map-label').count(), 0);
});

test('the drawing tool: undo, redo, abandon, and no way out by accident', async open => {
    const address = await project('tool'), page = await openMap(open, address), bar = page.locator('#draw-bar'), points = () => page.locator('.map-point').count();
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await page.locator('[data-act=start][data-kind=line]').click();
    for (const [x, y] of [[-50, 0], [0, 50], [50, 0]]) await clickAt(page, x, y);
    await bar.getByText(/^1(39|4[0-3]) m$/).waitFor();
    await bar.getByRole('button', { name: 'Annuler le dernier point' }).click();
    assert.equal(await points(), 2);
    await bar.getByRole('button', { name: 'Rétablir le point' }).click();
    assert.equal(await points(), 3);
    await page.keyboard.press('Control+z');
    assert.equal(await points(), 2);
    await page.getByRole('button', { name: 'Tableau' }).click();
    await page.getByText('Terminez ou abandonnez d’abord le dessin.').waitFor();
    await bar.getByRole('button', { name: 'Abandonner' }).click();
    assert.deepEqual([await points(), await bar.isVisible(), (await state('tool')).drawings], [0, false, []]);
});

test('a line and a place, with a symbol of one’s own', async open => {
    const address = await project('line'), page = await openMap(open, address), panel = page.locator('#panel');
    await drawShape(page, 'line', [[-50, 0], [50, 0]]);
    await panel.getByText(/^Tracé · (9[7-9]|10[0-3]) m$/).waitFor();
    await panel.getByLabel('Catégorie').fill('Clôture');
    await save(page);
    await panel.getByRole('button', { name: 'Fermer' }).click();
    await drawShape(page, 'place', [[0, 80]]);
    await panel.getByRole('button', { name: 'Autre…' }).click();
    await page.getByRole('dialog').getByLabel('Tapez ou collez un emoji').fill('🦄 et la suite');
    await page.getByRole('dialog').getByRole('button', { name: 'Choisir' }).click();
    await panel.getByLabel('Nom').fill('Licorne');
    await save(page);
    await soon(async () => assert.deepEqual((await state('line')).drawings.map(d => [d.kind, d.name, d.category, d.icon]), [['line', '', 'Clôture', ''], ['place', 'Licorne', '', '🦄']]));
    await page.locator('.map-place', { hasText: '🦄' }).waitFor();
});

test('the colour of a place: the one of its symbol, until one is chosen', async open => {
    const address = await project('colours'), page = await openMap(open, address), panel = page.locator('#panel');
    const pin = page.locator('.map-place:not(.centre) .pin'), shown = expected => soon(async () => assert.equal(await pin.evaluate(e => getComputedStyle(e).backgroundColor), expected));
    const saved = expected => soon(async () => assert.deepEqual((await state('colours')).drawings.map(d => [d.icon, d.color]), [expected]));
    await drawShape(page, 'place', [[0, 80]]);
    await panel.getByLabel('Nom').fill('Source');
    await panel.getByRole('button', { name: 'Eau', exact: true }).first().click();
    await shown('rgb(0, 0, 255)');
    assert.equal(await panel.getByLabel('Bleu').getAttribute('aria-pressed'), 'true');
    await save(page);
    await saved(['💧', '']);
    await panel.getByRole('button', { name: 'Modifier' }).click();
    await panel.getByLabel('Violet').click();
    await shown('rgb(122, 79, 208)');
    await panel.getByRole('button', { name: 'Végétation', exact: true }).click(); // another symbol keeps the colour that was chosen
    await shown('rgb(122, 79, 208)');
    await save(page);
    await saved(['🌳', '#7a4fd0']);
    await page.reload();
    await mapReady(page);
    await shown('rgb(122, 79, 208)');
});

test('what people type is never run as HTML', async open => {
    const address = await project('html'), { admin } = suite.site, bad = '<img src=x onerror="window.hacked=1">';
    const zone = await admin.post('/html/api/drawings', { kind: 'zone', name: bad, category: bad, description: bad, points: [[47.9995, 6.9995], [48.0005, 6.9995], [48.0005, 7.0005], [47.9995, 7.0005]] });
    await admin.post('/html/api/drawings', { kind: 'place', name: bad, category: bad, icon: '<b>', points: [[48.001, 7.001]] });
    for (const ref of [`drawing:${zone.id}`, `parcel:${PARCELS.northEast}`]) await admin.post('/html/api/messages/' + ref, { content: bad });
    await admin.put(`/html/api/parcels/${PARCELS.northEast}/note`, { content: bad });
    await admin.put(`/html/api/parcels/${PARCELS.northEast}/highlight`, { on: true });
    await admin.post('/html/api/scenarios', { name: bad });
    const page = await openMap(open, `${address}?element=${zone.id}`), panel = page.locator('#panel');
    assert.equal(await title(page), bad);
    await panel.getByRole('button', { name: 'Modifier' }).click();
    assert.equal(await panel.getByLabel('Nom').inputValue(), bad);
    await panel.getByRole('button', { name: 'Annuler' }).click();
    await panel.getByRole('link', { name: 'A 2' }).click();
    await panel.locator('.message').waitFor();
    await page.getByRole('button', { name: 'Couches' }).click();
    await panel.getByRole('button', { name: 'Liste' }).first().click();
    await page.locator('#scenario-btn').click();
    await panel.getByText(bad).waitFor();
    await page.getByRole('button', { name: 'Tableau' }).click();
    for (const tab of ['Zones', 'Lieux', 'Parcelles']) await page.locator('#t-tabs').getByText(tab).click();
    await page.locator('#table-view td').first().waitFor();
    assert.deepEqual(await page.evaluate(() => [window.hacked, document.querySelectorAll('img[src=x]').length]), [undefined, 0]);
});

test('layers: hiding a category, the parcels, changing the background', async open => {
    const address = await project('layers'), { admin } = suite.site;
    for (const [name, category] of [['Haut', 'Eau'], ['Bas', 'Eau'], ['Seul', 'Accès']]) await admin.post('/layers/api/drawings', { kind: 'place', name, category, points: [[48 + name.length / 5000, 7]] });
    const page = await openMap(open, address), panel = page.locator('#panel'), places = page.locator('.map-place:not(.centre)');
    assert.equal(await places.count(), 3);
    await page.getByRole('button', { name: 'Couches' }).click();
    await panel.getByLabel('Eau 2').uncheck();
    await soon(async () => assert.equal(await places.count(), 1));
    await panel.getByLabel('Parcelles du cadastre').uncheck();
    await panel.getByRole('button', { name: 'Photo IGN' }).click();
    await page.reload(); // remembered on this device
    await mapReady(page);
    assert.equal(await places.count(), 1);
    await clickAt(page, 60, -80);
    await page.waitForTimeout(200);
    assert.equal(await panel.isVisible(), false, 'hidden parcels can’t be opened');
    await page.getByRole('button', { name: 'Couches' }).click();
    assert.equal(await panel.getByRole('button', { name: 'Photo IGN' }).getAttribute('aria-pressed'), 'true');
    await panel.getByLabel('Eau 2').check();
    await soon(async () => assert.equal(await places.count(), 3));
});

test('links: to a parcel, to an element, to one of the former sites', async open => {
    const address = await project('links'), { admin, db } = suite.site;
    const { id } = await admin.post('/links/api/drawings', { kind: 'place', name: 'Puits', points: [[48.001, 7]] });
    await db(database => database.run(`UPDATE drawings SET old_ref = 'line:12' WHERE id = ?`, id));
    const page = await openMap(open, `${address}?parcelle=${PARCELS.southWest}`);
    assert.equal(await title(page), 'Parcelle A 10');
    assert.equal(new URL(page.url()).search, '');
    for (const query of [`element=${id}`, 'shareType=line&shareId=12']) {
        await page.goto(`${suite.site.base}${address}?${query}`);
        await mapReady(page);
        assert.equal(await title(page), 'Puits', query);
    }
    await page.goto(`${suite.site.base}${address}?parcelle=99999000ZZ0001`);
    await page.getByText('Cette parcelle n’est pas dans la zone du projet.').waitFor();
});

test('zoom: one notch or one click is one level, and the point under the pointer stays there', async open => {
    const page = await openMap(open), zoom = () => onMap(page, '({ map }) => map.getZoom()'), at = await onScreen(page, 80, 60);
    await page.mouse.move(at.x, at.y);
    const start = await zoom();
    for (const [delta, expected] of [[-120, start + 1], [-120, start + 2], [120, start + 1]]) {
        await page.mouse.wheel(0, delta);
        await soon(async () => assert.equal(await zoom(), expected));
        const now = await onScreen(page, 80, 60);
        assert.ok(Math.hypot(now.x - at.x, now.y - at.y) < 3, `moved by ${Math.hypot(now.x - at.x, now.y - at.y)} pixels`);
    }
    await page.getByRole('button', { name: 'Zoomer', exact: true }).click();
    await soon(async () => assert.equal(await zoom(), start + 2));
    for (let i = 0; i < 3; i++) { await page.mouse.move(at.x, at.y); await page.mouse.wheel(0, 120); await page.waitForTimeout(50); } // quickly: none is lost
    await soon(async () => assert.equal(await zoom(), start - 1));
    await page.getByRole('button', { name: 'Revenir au centre du projet' }).click();
    await soon(async () => assert.equal(await zoom(), start));
});
