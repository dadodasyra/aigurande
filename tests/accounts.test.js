const assert = require('node:assert/strict');
const { after, before, test } = require('node:test');
const { ADMIN_PASSWORD, startSite } = require('./helpers/site');

let site, admin;
before(async () => { site = await startSite(); ({ admin } = site); });
after(() => site?.stop());

const logIn = async (username, password, headers = {}) => (await site.request('POST', '/api/login', { body: { username, password }, headers })).status;
const nextSecond = () => new Promise(resolve => setTimeout(resolve, 1100)); // sessions are dated to the second

test('logging in', async t => {
    await site.newUser('Anna');
    await t.test('spaces and capitals added by a phone don’t matter in the name', async () => assert.equal(await logIn(' ANNA ', 'password'), 200));
    await t.test('they do in the password', async () => assert.equal(await logIn('Anna', 'Password'), 401));
    await t.test('an unknown name gets the same answer as a wrong password', async () => {
        const answers = await Promise.all([['anna', 'wrong'], ['nobody', 'wrong']].map(([username, password]) => site.request('POST', '/api/login', { body: { username, password } }).then(r => r.text())));
        assert.equal(answers[0], answers[1]);
    });
    await t.test('incomplete requests', async () => {
        for (const body of [{}, { username: 'anna' }, { password: 'password' }, { username: { a: 1 }, password: ['x'] }]) assert.equal(await site.as().status('POST', '/api/login', body), 401);
        assert.equal(await site.as().status('POST', '/api/login'), 401);
    });
    await t.test('the password is not stored as typed', () => site.db(async db => assert.match((await db.get(`SELECT password FROM users WHERE username = 'anna'`)).password, /^\$2[aby]\$10\$/)));
});

test('creating accounts', async () => {
    const { id, username } = await admin.post('/api/users', { username: ' Carl ', password: 'password', projects: ['two', 'unknown'] });
    assert.equal(username, 'Carl');
    assert.deepEqual((await admin.get('/api/users')).find(u => u.id === id), { id, username: 'Carl', admin: false, projects: ['two'] });
    assert.equal(await admin.status('POST', '/api/users', { username: 'carl', password: 'password' }), 409);
    assert.equal(await admin.status('POST', '/api/users', { username: 'dora', password: 'short' }), 400);
    assert.equal(await admin.status('POST', '/api/users', { username: ' ', password: 'password' }), 400);
    assert.doesNotMatch(JSON.stringify(await admin.get('/api/users')), /\$2/, 'password hashes are never sent');
});

test('changing the projects of an account applies at once', async () => {
    const erin = await site.newUser('erin', ['one']);
    await admin.put(`/api/users/${erin.id}/projects`, { projects: ['two'] });
    assert.deepEqual([await erin.status('GET', '/one/api/state'), await erin.status('GET', '/two/api/state')], [404, 200]);
    await admin.put(`/api/users/${erin.id}/projects`, { projects: [] });
    assert.deepEqual(await erin.get('/api/projects'), []);
    assert.equal(await admin.status('PUT', '/api/users/999/projects', { projects: ['one'] }), 404);
});

test('changing one’s own password closes the other sessions, not this one', async () => {
    const [phone, computer] = [await site.newUser('finn'), await site.login('finn', 'password')];
    await nextSecond();
    assert.equal(await phone.status('PUT', '/api/me/password', { current: 'wrong', password: 'password2' }), 403);
    assert.equal(await phone.status('PUT', '/api/me/password', { current: 'password', password: 'short' }), 400);
    assert.equal(await computer.status('GET', '/api/me'), 200, 'a refused change closes nothing');
    const renewed = site.as((await phone.put('/one/api/me/password', { current: 'password', password: 'password2' })).token);
    assert.equal(await renewed.status('GET', '/api/me'), 200);
    assert.equal(await computer.status('GET', '/api/me'), 401);
    assert.deepEqual([await logIn('finn', 'password'), await logIn('finn', 'password2')], [401, 200]);
});

test('a new password given by the admin closes every session', async () => {
    const gwen = await site.newUser('gwen');
    await nextSecond();
    assert.equal(await admin.status('PUT', `/api/users/${gwen.id}/password`, { password: 'short' }), 400);
    await admin.put(`/api/users/${gwen.id}/password`, { password: 'password2' });
    assert.equal(await gwen.status('GET', '/api/me'), 401);
    assert.equal(await logIn('gwen', 'password2'), 200);
});

test('guessing passwords is blocked after 10 tries, for that account and that address only', async () => {
    await site.newUser('hugo');
    const from = address => ({ 'X-Real-IP': address });
    for (let i = 0; i < 9; i++) assert.equal(await logIn('hugo', 'guess', from('10.0.0.1')), 401);
    assert.equal(await logIn('hugo', 'password', from('10.0.0.1')), 200, 'the right password in time');
    for (let i = 0; i < 10; i++) assert.equal(await logIn('hugo', 'guess', from('10.0.0.1')), 401, 'counted from zero again');
    assert.equal(await logIn(' Hugo', 'password', from('10.0.0.1')), 429, 'even with the right password');
    assert.equal(await logIn('hugo', 'password', from('10.0.0.2')), 200);
    assert.equal(await logIn('admin', ADMIN_PASSWORD, from('10.0.0.1')), 200);
});

test('a problem on a device is written to the log, on one line and without the rest', async () => {
    const ivan = await site.newUser('ivan');
    await ivan.post('/one/api/report', { kind: '3d', detail: 'level full:\n\n lost ' + 'x'.repeat(2000) });
    const report = site.log.split('\n').find(line => line.startsWith('[REPORT]'));
    assert.match(report, /^\[REPORT\] ivan 3d: level full: lost x+ \(node\)$/);
    assert.ok(report.length < 900);
});

test('the server refuses to start without its secrets', async () => {
    await assert.rejects(startSite({ projects: [], env: { SECRET_KEY: '' } }), /SECRET_KEY is missing/);
    await assert.rejects(startSite({ projects: [], env: { DEFAULT_ADMIN_PASSWORD: '' } }), /DEFAULT_ADMIN_PASSWORD is missing/);
});
