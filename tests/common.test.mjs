import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { calls, serve, stored, visit } from './helpers/fake-browser.mjs';

// A browser that last came when each map was a site of its own
for (const [key, value] of Object.entries({
    token: 'old-token', username: 'bob', offlineNotes: '[1]', 'heissenstein:token': 'other', 'heissenstein:username': 'bob', 'heissenstein:offlineLines': '[2]', 'cadastre:heissenstein:offlineLines': '[3]', unrelated: 'x'
})) stored.set(key, value);
visit('/cadastre/one/');
const common = await import('../public/common.js');
const { BASE, SITE, SLUG, api, esc, formatDate, hectares, metres, number, plural, projectStorage, session, storageFor } = common;
const plain = text => text.replace(/[\u202f\u00a0]/g, ' '); // French thousands separators

test('the page finds its place in the address', () => assert.deepEqual([BASE, SITE, SLUG], ['/cadastre/one', 'cadastre', 'one']));

test('what the former sites left in the browser is taken over', () => {
    assert.deepEqual({ ...session }, { token: 'old-token', username: 'bob' });
    assert.equal(stored.get('cadastre:aigurande:offlineNotes'), '[1]');
    assert.equal(stored.get('cadastre:heissenstein:offlineLines'), '[3]', 'what is already there wins');
    assert.equal(stored.get('unrelated'), 'x', 'the rest of the domain is not touched');
    for (const key of ['token', 'username', 'offlineNotes', 'heissenstein:token', 'heissenstein:username', 'heissenstein:offlineLines']) assert.ok(!stored.has(key), key);
});

test('each project has its own storage', () => {
    projectStorage.setItem('scenario', 3);
    assert.equal(stored.get('cadastre:one:scenario'), '3');
    assert.equal(storageFor('cadastre:two:').getItem('scenario'), null);
    projectStorage.removeItem('scenario');
    assert.equal(projectStorage.getItem('scenario'), null);
});

test('esc() neutralises everything that HTML understands', () => {
    assert.equal(esc(`<img src=x onerror="alert('1')">&`), '&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;&amp;');
    assert.deepEqual([esc(null), esc(undefined), esc(0), esc('été 🌳')], ['', '', '0', 'été 🌳']);
});

test('numbers, surfaces and lengths in French', () => {
    assert.deepEqual([number(1234567), number(2.345, 1), number(2, 1)].map(plain), ['1 234 567', '2,3', '2,0']);
    assert.deepEqual([hectares(12345), hectares(0)], ['1,23 ha', '0,00 ha']);
    assert.deepEqual([metres(999.4), metres(1000), metres(12345)].map(plain), ['999 m', '1,00 km', '12,35 km']);
    assert.deepEqual([plural(0, 'élément'), plural(1, 'élément'), plural(2, 'élément'), plural(3, 'parcelle sélectionnée')], ['0 élément', '1 élément', '2 éléments', '3 parcelles sélectionnées']);
});

test('dates of the database are UTC and shown in Paris time', () => {
    mock.timers.enable({ apis: ['Date'], now: new Date('2026-07-14T10:00:00Z') });
    try {
        assert.equal(formatDate('2026-07-14 06:05:00'), 'aujourd’hui à 08:05');
        assert.equal(formatDate('2026-07-13 22:30:00'), 'aujourd’hui à 00:30'); // still the 13th in UTC
        assert.equal(formatDate('2026-07-13 12:00:00'), 'hier à 14:00');
        assert.equal(formatDate('2026-01-02 12:00:00'), '02/01/2026 à 13:00'); // winter time
        assert.equal(formatDate('2026-01-02 23:30:00', false), '03/01/2026');
        assert.equal(formatDate('2015-03-02', false), '02/03/2015');
        assert.equal(formatDate('2026-07-14T06:05:00.000Z'), 'aujourd’hui à 08:05'); // given by the browser
        for (const wrong of ['', 'x', undefined]) assert.equal(formatDate(wrong), '');
    } finally { mock.timers.reset(); }
});

test('api() stays under the page’s address, and gives the message of the server', async () => {
    serve((method, path) => path === '/ok' ? { fine: true } : 409);
    assert.deepEqual(await api('/ok', 'POST', { a: 1 }), { fine: true });
    assert.deepEqual(calls.at(-1), ['POST', '/ok', { a: 1 }]);
    await assert.rejects(api('/no'), { message: 'refusé 409', status: 409 });
    assert.equal(session.token, 'old-token');
    serve(() => 401); // no longer logged in
    await assert.rejects(api('/ok'), { status: 401 });
    assert.deepEqual([session.token, stored.has('cadastre:token')], [null, false]);
});
