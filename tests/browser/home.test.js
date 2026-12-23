// The home page: logging in, projects, people
const assert = require('node:assert/strict');
const { mapReady, soon, useBrowser } = require('../helpers/browser');
const { ADMIN_PASSWORD } = require('../helpers/site');

const suite = useBrowser();
const { test } = suite;

test('logging in and out', async open => {
    const page = await open('/'), form = page.locator('#login');
    const logIn = async (name, password) => { await form.getByLabel('Nom d’utilisateur').fill(name); await form.getByLabel('Mot de passe').fill(password); await form.getByRole('button').click(); };
    assert.equal(await page.locator('#content').isVisible(), false);
    await logIn('admin', 'wrong');
    await form.getByText('Nom d’utilisateur ou mot de passe incorrect').waitFor();
    await logIn('admin', ADMIN_PASSWORD);
    await page.getByRole('heading', { name: 'Projet one' }).waitFor();
    await page.reload();
    await page.getByRole('heading', { name: 'Projet two' }).waitFor();
    await page.locator('#account-btn').click();
    await page.getByRole('button', { name: 'Se déconnecter' }).click();
    await form.waitFor();
    assert.equal(await page.getByRole('heading', { name: 'Projet one' }).count(), 0, 'nothing stays on screen');
});

test('a link to a map asks for the login, then opens the map', async open => {
    const page = await open('/one/'), form = page.locator('#login');
    await form.getByLabel('Nom d’utilisateur').fill('admin');
    await form.getByLabel('Mot de passe').fill(ADMIN_PASSWORD);
    await form.getByRole('button').click();
    await mapReady(page);
    assert.equal(await page.title(), 'Projet one');
});

test('someone who is not the admin only sees their projects', async open => {
    const anna = await suite.site.newUser('anna', ['two']), page = await open('/', { as: anna });
    await page.getByRole('heading', { name: 'Projet two' }).waitFor();
    assert.equal(await page.locator('.project').count(), 1);
    for (const id of ['#new-project-btn', '#people-section']) assert.equal(await page.locator(id).isVisible(), false, id);
    await page.goto(suite.site.base + '/one/');
    await page.locator('#overlay').getByText('Projet introuvable, ou vous n’y avez pas accès').waitFor();
});

test('creating a project, until its map opens', async open => {
    const page = await open('/', { as: suite.site.admin }), form = page.locator('#new-project');
    await page.getByRole('button', { name: 'Nouveau projet' }).click();
    await form.getByLabel('Nom du projet').fill('La grange');
    await form.getByRole('button', { name: 'Créer le projet' }).click();
    await form.getByText('Placez d’abord le centre du projet sur la carte.').waitFor();
    await form.getByLabel('Où ?').fill('mairie');
    await form.getByRole('button', { name: '1 rue de la Mairie (67, Bas-Rhin)' }).click();
    await form.locator('[name=radius]').fill('250');
    await form.getByText('250 m').waitFor();
    await form.locator('[data-act=symbol][data-k="🚜"]').click();
    await form.getByRole('button', { name: 'Créer le projet' }).click();
    const card = page.locator('.project', { hasText: 'La grange' });
    await card.getByText('5 parcelles (Testville)').waitFor(); // once it is ready, without reloading
    assert.equal((await suite.site.admin.get('/api/projects')).find(p => p.slug === 'la-grange').icon, '🚜');
    await card.getByRole('link').click();
    await mapReady(page);
    assert.equal(await page.locator('#project-name').innerText(), 'La grange');
    await page.getByRole('button', { name: 'Vue 3D' }).waitFor(); // it has relief
});

test('the centre can be typed as coordinates', async open => {
    const page = await open('/', { as: suite.site.admin }), form = page.locator('#new-project');
    await page.getByRole('button', { name: 'Nouveau projet' }).click();
    await form.getByLabel('Nom du projet').fill('Coordonnées');
    await form.getByLabel('Où ?').fill('48.0012, 7.0034');
    await form.locator('#p-map .leaflet-overlay-pane path').first().waitFor(); // the circle
    await form.getByRole('button', { name: 'Créer le projet' }).click();
    await page.getByRole('heading', { name: 'Coordonnées' }).waitFor();
    const { lat, lng, radius } = (await suite.site.admin.get('/api/projects')).find(p => p.name === 'Coordonnées');
    assert.deepEqual([lat, lng, radius], [48.0012, 7.0034, 500]);
});

test('removing a project asks first', async open => {
    await suite.site.addProject('old');
    const page = await open('/', { as: suite.site.admin }), card = page.locator('.project', { hasText: 'Projet old' }), dialog = page.getByRole('dialog');
    const remove = async () => { await card.getByRole('button').click(); await page.getByRole('button', { name: 'Retirer de la liste' }).click(); };
    await remove();
    await dialog.getByRole('button', { name: 'Annuler' }).click();
    assert.equal(await card.count(), 1);
    await remove();
    await dialog.getByRole('button', { name: 'Retirer' }).click();
    await card.waitFor({ state: 'detached' });
});

test('adding a person, choosing what they see, giving them a new password', async open => {
    const { site } = suite, page = await open('/', { as: site.admin }), dialog = page.getByRole('dialog'), row = page.locator('#people tr', { hasText: 'zoe' });
    await page.getByRole('button', { name: 'Ajouter une personne' }).click();
    await dialog.getByLabel('Nom d’utilisateur').fill('zoe');
    await dialog.getByLabel('Mot de passe').fill('password');
    await dialog.getByLabel('Projet one').check();
    await dialog.getByRole('button', { name: 'Ajouter' }).click();
    await row.waitFor();
    const zoe = await site.login('zoe', 'password'), seen = async () => (await zoe.get('/api/projects')).map(p => p.slug);
    assert.deepEqual(await seen(), ['one']);
    await row.getByLabel('Projet two').check();
    await soon(async () => assert.deepEqual(await seen(), ['one', 'two']));
    await row.getByRole('button', { name: 'Nouveau mot de passe' }).click();
    await dialog.getByLabel('Mot de passe').fill('password2');
    await dialog.getByRole('button', { name: 'Enregistrer' }).click();
    await page.getByText('Mot de passe enregistré').waitFor();
    await site.login('zoe', 'password2');
});
