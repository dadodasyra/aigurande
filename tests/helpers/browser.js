// Tests in a real browser, without the network: the images of the map and the search of addresses are replaced.
// One browser per file, and the files run one after the other (see package.json).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { after, before, test } = require('node:test');
const { chromium } = require('playwright-core');
const { at } = require('./fixtures');
const { ROOT, startSite, until } = require('./site');

const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqG+oBwADhAGAf0nKCwAAAABJRU5ErkJggg==', 'base64');
const ADDRESS = { features: [{ properties: { label: '1 rue de la Mairie', context: '67, Bas-Rhin' }, geometry: { coordinates: [7, 48] } }] };
const FAILURES = path.join(ROOT, 'test-failures'); // screenshots, not in git

async function launch() {
    const options = { args: ['--enable-unsafe-swiftshader', // WebGL without a graphics card
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] }; // what a service worker asks for doesn't go through the routes below
    try { return await chromium.launch(options); }
    catch (err) { // the browser of Playwright is not installed: Chrome does as well, and is already there in the CI
        try { return await chromium.launch({ ...options, channel: 'chrome' }); }
        catch { throw new Error('No browser. Run: npx playwright-core install chromium-headless-shell\n' + err.message); }
    }
}

// Returns { site, test }. A test receives open(address, { as, phone, ...context options }) and fails if a page had an error.
exports.useBrowser = (options, prepareSite = () => {}) => { // prepareSite(site): what must be there before the tests
    const suite = {};
    let browser = null;
    before(async () => { suite.site = await startSite(options); suite.site.admin.username = 'admin'; await prepareSite(suite.site); browser = await launch(); });
    after(async () => { await browser?.close(); await suite.site?.stop(); });

    suite.test = (name, run) => test(name, { timeout: 90000 }, async () => {
        const pages = [], errors = [];
        const open = async (address, { as, phone = false, prepare, offlineReady = false, realCache = false, ...more } = {}) => {
            const { base } = suite.site;
            const context = await browser.newContext({
                serviceWorkers: offlineReady ? 'allow' : 'block', locale: 'fr-FR', timezoneId: 'Europe/Paris', viewport: { width: 1280, height: 800 }, ...(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : {}),
                storageState: { cookies: [], origins: as ? [{ origin: base, localStorage: [{ name: 'cadastre:token', value: as.token }, { name: 'cadastre:username', value: as.username }] }] : [] }, ...more
            });
            // With a route, Playwright adds `Cache-Control: no-cache` to every request, and the server then never answers 304 as it does to real browsers
            if (!realCache) await context.route(url => url.origin !== base && url.protocol.startsWith('http'), route => /geocodage/.test(route.request().url())
                ? route.fulfill({ json: ADDRESS, headers: { 'access-control-allow-origin': '*' } }) : route.fulfill({ contentType: 'image/png', body: PIXEL, headers: { 'access-control-allow-origin': '*' } }));
            if (prepare) await context.addInitScript(prepare);
            const page = await context.newPage();
            page.setDefaultTimeout(10000);
            pages.push(page);
            page.on('pageerror', err => errors.push(err.stack || String(err)));
            // Refusals of the server and lost connections are logged by the browser itself: tests look at what the page does with them
            page.on('console', message => { if (message.type() === 'error' && !/^Failed to load resource|net::ERR_/.test(message.text())) errors.push(message.text()); });
            await page.goto(base + address);
            return page;
        };
        try {
            await run(open);
            assert.deepEqual(errors, [], 'errors in the page');
        } catch (err) {
            fs.mkdirSync(FAILURES, { recursive: true });
            for (const [i, page] of pages.entries()) await page.screenshot({ path: path.join(FAILURES, `${name.replace(/[^\p{L}\p{N}]+/gu, '-')}-${i + 1}.png`) }).catch(() => {});
            if (errors.length) err.message += '\nErrors in the page:\n' + errors.join('\n');
            throw err;
        } finally {
            for (const page of pages) await page.context().close();
        }
    });
    return suite;
};

// ---------- on a map page ----------
// The page's own modules are asked for what can't be seen in the document
const script = exports.script = file => `new URL('${file}', document.querySelector('script[type=module]').src).href`; // at the address the page took it from
const onMap = exports.onMap = (page, run, argument) => page.evaluate(`(async () => (${run})(await import(${script('mapview.js')}), ${JSON.stringify(argument)}))()`);
exports.mapReady = async page => { await page.locator('#rail button').first().waitFor(); await page.locator('#overlay').waitFor({ state: 'hidden' }); };
// Where a point is on the screen, once the map no longer moves. x, y: metres east and north of the centre
const onScreen = exports.onScreen = async (page, x, y) => {
    let before = null;
    return until(async () => {
        const [left, top] = await onMap(page, `({ map }, point) => { const p = map.latLngToContainerPoint(point), box = map.getContainer().getBoundingClientRect(); return [box.x + p.x, box.y + p.y]; }`, at(x, y));
        const still = before && Math.hypot(left - before.x, top - before.y) < 0.5;
        before = { x: left, y: top };
        if (!still) await page.waitForTimeout(120);
        return still && before;
    }, 'a map that stands still');
};
exports.clickAt = async (page, x, y) => { const point = await onScreen(page, x, y); await page.mouse.click(point.x, point.y); };
exports.drawShape = async (page, kind, corners) => { // from "Ajouter" to the form
    await page.getByRole('button', { name: 'Ajouter', exact: true }).click();
    await page.locator(`[data-act=start][data-kind=${kind}]`).click();
    for (const [x, y] of corners) await exports.clickAt(page, x, y);
    await page.getByRole('button', { name: 'Terminer' }).click();
    await page.locator('#panel form').waitFor();
};
exports.save = page => page.locator('#panel').getByRole('button', { name: 'Enregistrer' }).first().click();
exports.title = page => page.locator('#panel h2').innerText();

// Tries again until the assertion holds: pages take a moment to follow
exports.soon = async (check, seconds = 8) => {
    let last = null;
    await until(async () => { try { await check(); return true; } catch (err) { last = err; return false; } }, '', seconds).catch(() => { throw last; });
};
