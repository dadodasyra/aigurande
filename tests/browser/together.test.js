// Several people, several scenarios, and no network
const assert = require('node:assert/strict');
const { clickAt, drawShape, mapReady, save, soon, title, useBrowser } = require('../helpers/browser');

let bob, eve;
const suite = useBrowser({ projects: ['one'] }, async site => { [bob, eve] = [await site.newUser('bob'), await site.newUser('eve')]; });
const { test } = suite;
let count = 0;
async function maps(open, ...people) { // the same new project, on the screen of each
    const slug = 'p' + ++count;
    await suite.site.addProject(slug);
    for (const { id } of [bob, eve]) await suite.site.admin.put(`/api/users/${id}/projects`, { projects: [slug] });
    const pages = [];
    for (const as of people) { const page = await open(`/${slug}/`, { as }); await mapReady(page); pages.push(page); }
    return { pages, state: () => suite.site.admin.get(`/${slug}/api/state`) };
}

test('what one draws appears on the other’s map', async open => {
    const { pages: [one, other] } = await maps(open, bob, eve);
    await drawShape(one, 'place', [[0, 60]]);
    await one.locator('#panel').getByLabel('Nom').fill('Rendez-vous');
    await save(one);
    const place = other.locator('.map-place', { hasText: 'Rendez-vous' });
    await place.waitFor(); // at the next poll, within 4 seconds
    await place.click();
    await soon(async () => assert.equal(await title(other), 'Rendez-vous'));
    assert.equal(await other.locator('#panel').getByRole('button', { name: 'Supprimer' }).count(), 0, 'it is not theirs');
    assert.equal(await one.locator('#panel').getByRole('button', { name: 'Supprimer' }).count(), 1);
});

test('news from the others don’t erase what is being typed', async open => {
    const { pages: [page] } = await maps(open, bob), slug = new URL(page.url()).pathname, note = page.locator('#panel').getByLabel('Note commune');
    await clickAt(page, 60, 40);
    await note.pressSequentially('En cours');
    const news = page.waitForResponse(async r => r.url().includes('/state') && (await r.json()).drawings);
    await eve.post(slug + 'api/drawings', { kind: 'place', name: 'Ailleurs', points: [[48.001, 7]] });
    await news;
    await page.locator('.map-place', { hasText: 'Ailleurs' }).waitFor();
    assert.equal(await note.inputValue(), 'En cours');
});

test('without network: everything goes on, and is sent when it comes back', async open => {
    const { pages: [page], state } = await maps(open, bob), panel = page.locator('#panel'), pending = page.locator('#pending');
    await page.context().setOffline(true);
    await drawShape(page, 'zone', [[-60, -60], [40, -60], [40, 40]]);
    await panel.getByLabel('Nom').fill('Hors réseau');
    await save(page);
    await pending.getByText('Hors connexion · 1 à envoyer').waitFor();
    await panel.getByLabel('Écrire un message').fill('Écrit dans le bois');
    await panel.getByRole('button', { name: 'Envoyer' }).click();
    await pending.getByText('2 à envoyer').waitFor();
    await panel.locator('.message', { hasText: 'Écrit dans le bois' }).waitFor();
    assert.deepEqual((await state()).drawings, []);
    await page.context().setOffline(false);
    await soon(async () => {
        const { drawings, messages } = await state();
        assert.deepEqual([drawings.map(d => d.name), messages.map(m => [m.ref, m.content])], [['Hors réseau'], [[`drawing:${drawings[0]?.id}`, 'Écrit dans le bois']]]);
    });
    await pending.waitFor({ state: 'hidden' });
    assert.equal(await title(page), 'Hors réseau', 'the panel stays open on the same zone');
});

test('a page closed before the network comes back loses nothing', async open => {
    const { pages: [page], state } = await maps(open, bob), { url } = { url: page.url() };
    await clickAt(page, 60, 40);
    await page.context().setOffline(true);
    await page.locator('#panel').getByLabel('Note commune').fill('À garder');
    await save(page);
    await page.locator('#pending').getByText('1 à envoyer').waitFor();
    await page.close();
    await page.context().setOffline(false);
    const again = await page.context().newPage();
    await again.goto(url);
    await soon(async () => assert.deepEqual(Object.values((await state()).notes).map(n => n.content), ['À garder']));
});

test('scenarios: copying, working apart, showing to everyone', async open => {
    const { pages: [one, other], state } = await maps(open, bob, eve), panel = one.locator('#panel'), dialog = one.getByRole('dialog'), slug = new URL(one.url()).pathname;
    await bob.post(slug + 'api/drawings', { kind: 'place', name: 'Commun', points: [[48.0005, 7]] });
    await one.locator('.map-place', { hasText: 'Commun' }).waitFor();
    await one.locator('#scenario-btn').click();
    await panel.getByRole('button', { name: 'Nouveau scénario' }).click();
    await dialog.getByLabel('Nom').fill('Variante');
    await dialog.getByText('(1 élément)').waitFor();
    await dialog.getByRole('button', { name: 'Créer' }).click();
    await one.locator('#scenario-btn', { hasText: 'Variante' }).waitFor();
    await drawShape(one, 'place', [[0, -60]]);
    await panel.getByLabel('Nom').fill('Essai');
    await save(one);
    await soon(async () => assert.deepEqual((await state()).scenarios.map(s => [s.name, s.size]), [['Plan de base', 1], ['Variante', 2]]));
    assert.equal(await other.locator('.map-place', { hasText: 'Essai' }).count(), 0);

    await one.locator('#scenario-btn').click();
    await panel.getByRole('button', { name: 'Montrer à tout le monde' }).click();
    await one.getByText('Tout le monde voit maintenant ce scénario.').waitFor();
    await other.getByText('bob montre le scénario « Variante » à tout le monde.').waitFor();
    await other.locator('.map-place', { hasText: 'Essai' }).waitFor();
});

test('a session closed elsewhere asks for the login again', async open => {
    const carl = await suite.site.newUser('carl', ['one']), page = await open('/one/', { as: carl });
    await mapReady(page);
    await page.waitForTimeout(1100); // sessions are dated to the second
    await suite.site.admin.put(`/api/users/${carl.id}/password`, { password: 'password2' });
    await page.locator('#login').getByText('Votre session a expiré, reconnectez-vous.').waitFor();
});
