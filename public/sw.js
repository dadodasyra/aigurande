// Service worker: opens the site without network. Online, pages and data always come from the server, what is kept here
// is only for when it doesn't answer. What people change is not here but in store.js, which has its own queue.
// Three caches, all starting with the folder of the site because the domain is shared:
//   code <version>  the files of public/, complete or not used at all
//   data            projects and their files. Erased on logout by common.js, which knows this name
//   tiles           images of the map already seen, the latest ones. Erased on logout too
const SCOPE = new URL(registration.scope).pathname, CODE = SCOPE + ' code ', DATA = SCOPE + ' data', TILES = SCOPE + ' tiles';
const PATIENCE = 4000;              // milliseconds, then what is kept is shown if there is something
const TILES_KEPT = 3000;            // about 50 MB
const TILE_AGE = 7 * 24 * 3600000;  // younger ones are shown without asking
const TILE_HOSTS = /^(\w+\.tile\.openstreetmap\.org|data\.geopf\.fr|services\.arcgisonline\.com)$/;

self.addEventListener('install', event => {
    skipWaiting(); // the pages already open don't mind: the addresses of their scripts have their version
    event.waitUntil(fetch(SCOPE).then(res => res.text()).then(html => keepCode(versionOf(html))).catch(() => {}));
});
self.addEventListener('activate', event => event.waitUntil(clients.claim()));

self.addEventListener('fetch', event => {
    const { request } = event, url = new URL(request.url);
    if (request.method !== 'GET') return;
    if (url.origin !== location.origin) {
        if (request.destination === 'image' && request.mode === 'cors' && TILE_HOSTS.test(url.hostname)) event.respondWith(tile(event));
        return;
    }
    if (!url.pathname.startsWith(SCOPE)) return;
    const path = url.pathname.slice(SCOPE.length), [, version, file] = /^v\/(\w+)\/(.+)$/.exec(path) || [];
    if (version) event.respondWith(code(version, file));
    else if (request.mode === 'navigate' && /^([a-z0-9][a-z0-9-]*\/)?$/.test(path)) event.respondWith(page(event, path ? 'map.html' : 'home.html'));
    else if (/^(api\/(me|projects)|[a-z0-9-]+\/api\/(me|project|data\/.+))$/.test(path)) event.respondWith(data(event, url.pathname)); // not /state: see store.js
});

// The answer of the server, or what is kept when it is late, unreachable or out of order
async function freshOr(network, kept) {
    const good = network.then(res => { if (res.status >= 500) throw new Error('HTTP ' + res.status); return res; });
    try { return await Promise.race([good, new Promise((_, late) => setTimeout(late, PATIENCE))]); }
    catch { return await kept() || network; }
}

// ---------- pages and scripts ----------
const address = (version, file) => `${SCOPE}v/${version}/${file}`;
const versionOf = html => /\bv\/(\w+)\//.exec(html)?.[1];
const LIST = 'files.json'; // kept last: when it is there, everything is
const codeCaches = async () => (await caches.keys()).filter(name => name.startsWith(CODE));

function page(event, name) {
    const network = fetch(event.request);
    event.waitUntil(network.then(res => res.ok && res.clone().text()).then(html => html && keepCode(versionOf(html))).catch(() => {}));
    return freshOr(network, async () => {
        for (const cache of await codeCaches()) {
            const version = cache.slice(CODE.length);
            if (await inCode(version, LIST)) return inCode(version, name);
        }
    });
}
const inCode = async (version, file) => await caches.has(CODE + version) ? (await caches.open(CODE + version)).match(address(version, file), { ignoreVary: true }) : undefined;
const code = async (version, file) => await inCode(version, file) || (await download(version, file)).response.clone();

// A release changes few files: those of the previous one are used again when the server says that they are the same.
// As a new Response: the kept one has the address of its own release, which is where the browser would look for the modules that a script
// imports. The page would then run some modules twice, one of each release, and stop.
const downloads = new Map(); // the page and keepCode() ask for the same files at the same time
function download(version, file) {
    const url = address(version, file);
    if (!downloads.has(url)) {
        const asked = (async () => {
            let old = null;
            for (const cache of await codeCaches()) old ||= await inCode(cache.slice(CODE.length), file);
            const etag = old?.headers.get('etag'), res = await fetch(url, etag ? { headers: { 'If-None-Match': etag } } : {});
            const current = /immutable/.test(res.headers.get('cache-control')); // not if the site was updated again meanwhile
            return { response: res.status === 304 ? new Response(await old.blob(), { headers: old.headers }) : res, current };
        })();
        downloads.set(url, asked);
        asked.then(({ response }) => { if (!response.ok) downloads.delete(url); }, () => downloads.delete(url));
    }
    return downloads.get(url);
}

let keeping = null;
async function keepCode(version) {
    if (!version || keeping === version || await inCode(version, LIST)) return;
    keeping = version;
    try {
        const list = await fetch(address(version, LIST));
        if (!list.ok) return;
        const files = await list.clone().json(), cache = await caches.open(CODE + version);
        await Promise.all(files.map(async file => {
            const { response, current } = await download(version, file);
            if (!response.ok || !current) throw new Error('not kept: ' + file);
            await cache.put(address(version, file), response.clone());
        }));
        await cache.put(address(version, LIST), list);
        for (const name of await codeCaches()) if (name !== CODE + version) await caches.delete(name);
    } finally { keeping = null; downloads.clear(); }
}

// ---------- projects ----------
let logouts = 0;
self.addEventListener('message', event => { if (event.data === 'forget') logouts++; }); // what is still arriving must not be kept

async function data(event, key) {
    const network = fetch(event.request), before = logouts;
    const copied = network.then(res => ({ res, copy: res.clone() })); // at once, before the page reads it
    event.waitUntil(copied.then(async ({ res, copy }) => {
        const cache = await caches.open(DATA), kept = await cache.match(key, { ignoreVary: true }), etag = res.headers.get('etag');
        if ([401, 403, 404].includes(res.status)) { // removed, or no longer for this person
            const all = key.endsWith('/api/project') ? key.slice(0, -'project'.length) : null;
            for (const { url } of await cache.keys()) { const path = new URL(url).pathname; if (path === key || (all && path.startsWith(all))) await cache.delete(path, { ignoreVary: true }); }
        } else if (res.ok && before === logouts && !(etag && etag === kept?.headers.get('etag'))) {
            await cache.put(key, copy);
            if (before !== logouts) await caches.delete(DATA);
            return;
        }
        copy.body?.cancel(); // not awaited: it ends with the page's own reading
    }).catch(() => {}));
    return freshOr(network, async () => (await caches.open(DATA)).match(key, { ignoreVary: true }));
}

// ---------- images of the map ----------
// Only those that were looked at: OpenStreetMap doesn't allow downloading an area in advance
let added = 0;
async function tile(event) {
    const { url } = event.request, before = logouts, kept = await (await caches.open(TILES)).match(url, { ignoreVary: true });
    if (kept && Date.now() - kept.headers.get('x-kept') < TILE_AGE) return kept;
    const network = fetch(event.request);
    event.waitUntil(network.then(res => res.ok && res.clone().blob()).then(async image => {
        if (!image || before !== logouts) return;
        const cache = await caches.open(TILES);
        await cache.put(url, new Response(image, { headers: { 'Content-Type': image.type, 'x-kept': String(Date.now()) } }));
        if (added++ % 100 === 0) for (const old of (await cache.keys()).slice(0, -TILES_KEPT)) await cache.delete(old, { ignoreVary: true }); // the oldest first
    }).catch(() => {}));
    return kept ? freshOr(network, () => kept) : network;
}
