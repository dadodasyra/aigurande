// The little that common.js and store.js need from a browser, to test their logic without one. The real browser is in tests/browser/.
export const toasts = [], calls = [], stored = new Map();
const handlers = [];
export const page = { // fire('online'): what the browser would announce. full: no room left in the storage.
    hidden: false, full: false, fire: (type, event = {}) => handlers.filter(h => h.type === type).forEach(h => h.run(event)), closeAll: () => { handlers.length = 0; }
};
const element = { append: toast => toasts.push(toast.innerText), remove() {}, insertAdjacentHTML() {}, addEventListener() {}, querySelector: () => element, classList: { contains: () => true } };
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define('document', { body: element, getElementById: () => element, createElement: () => ({ remove() {} }), addEventListener: (type, run) => handlers.push({ type, run }), get hidden() { return page.hidden; } });
define('window', { addEventListener: (type, run) => handlers.push({ type, run }) });
define('setInterval', run => { handlers.push({ type: 'tick', run }); }); // fire('tick') is the regular polling
const { setTimeout: later } = globalThis;
define('setTimeout', (...args) => later(...args).unref()); // a message on screen for 6 seconds must not hold the tests
define('navigator', {});
define('localStorage', new Proxy({ // Object.keys() lists what is stored, as in a browser
    getItem: key => stored.get(key) ?? null, setItem: (key, value) => { if (page.full) throw new Error('QuotaExceededError'); stored.set(key, String(value)); }, removeItem: key => { stored.delete(key); }
}, { ownKeys: () => [...stored.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }));

// Opens a page at this address: to be called before common.js is imported
export function visit(pathname) { define('location', { pathname, origin: 'https://example.org', reload() {} }); }
// answer(method, path, body): what the server says. A number is an error, 'offline' is no network.
export function serve(answer) {
    define('fetch', async (url, { method = 'GET', body } = {}) => {
        const sent = body && JSON.parse(body), path = url.slice(location.pathname.replace(/\/[^/]*$/, '').length + 4);
        calls.push([method, path, sent]);
        const said = await answer(method, path, sent);
        if (said === 'offline') throw new TypeError('Failed to fetch');
        return typeof said === 'number' ? Response.json({ error: 'refusé ' + said }, { status: said }) : Response.json(said);
    });
}
