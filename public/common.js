// Shared by the project list and the maps: session, API calls, dialogs, formatting.
import { icon } from './icons.js';

// Address of this page's folder: "/cadastre" for the list, "/cadastre/<project>" for a map
export const BASE = location.pathname.replace(/\/[^\/]*$/, '');
const onMap = document.body.classList.contains('map-page');
export const SLUG = onMap ? BASE.split('/').pop() : null;
const ROOT = (onMap ? BASE.slice(0, -SLUG.length - 1) : BASE) + '/'; // of the site: "/cadastre/"

// ---------- browser storage ----------
// It is shared by everything on the domain: all our keys start with the name of the site's folder.
// A test copy served at /cadastre-test/ therefore never touches the real site's session, nor what
// is waiting there to be synced.
export const SITE = BASE.split('/').slice(0, onMap ? -1 : undefined).pop() || 'cadastre';
export const storageFor = prefix => ({
    getItem: key => localStorage.getItem(prefix + key),
    setItem: (key, value) => localStorage.setItem(prefix + key, value),
    removeItem: key => localStorage.removeItem(prefix + key)
});
const siteStorage = storageFor(SITE + ':');
export const projectStorage = storageFor(`${SITE}:${SLUG}:`);

if (SITE.endsWith('-test')) {
    document.body.insertAdjacentHTML('beforeend', '<div class="test-banner">Copie de test : rien n’est gardé</div>');
}

// Until December 2026, each map was a site of its own on the same domain. Take over what their
// pages left in the browser: the session, and above all what was still waiting to be synced
// (converted in store.js).
if (SITE === 'cadastre') {
    const move = (from, to) => {
        const value = localStorage.getItem(from);
        if (value === null) return;
        if (siteStorage.getItem(to) === null) siteStorage.setItem(to, value);
        localStorage.removeItem(from);
    };
    move('token', 'token');
    move('username', 'username');
    ['offlineNotes', 'offlineRatings', 'offlineLines', 'offlineSurfaces'].forEach(key => move(key, 'aigurande:' + key));
    // Heissenstein's old session was signed with another key: it can't be reused
    localStorage.removeItem('heissenstein:token');
    localStorage.removeItem('heissenstein:username');
    Object.keys(localStorage).filter(key => key.startsWith('heissenstein:')).forEach(key => move(key, key));
}

// ---------- without network ----------
// sw.js keeps the pages, the projects and the images of the map, store.js the last state of each project
const KEPT = [ROOT + ' data', ROOT + ' tiles']; // the names that sw.js gives
const workers = navigator.serviceWorker;
window.addEventListener('load', () => { workers?.register(ROOT + 'sw.js').catch(() => {}); });
async function forgetProjects() { // nothing may stay on the device, except what was not sent yet
    Object.keys(localStorage).filter(key => key.startsWith(SITE + ':') && key.endsWith(':state')).forEach(key => localStorage.removeItem(key));
    workers?.controller?.postMessage('forget');
    if (workers) await Promise.all(KEPT.map(name => caches.delete(name))).catch(() => {});
}
// Asks for these files of the project if they are not kept yet: sw.js didn't see those loaded before it was there, nor the 3D before it is opened
export async function keepForLater(paths) {
    if (!workers || navigator.connection?.saveData) return;
    await workers.ready;
    if (!workers.controller) await new Promise(resolve => workers.addEventListener('controllerchange', resolve, { once: true }));
    for (const path of paths) {
        if (!session.token) return;
        if (!await caches.match(`${BASE}/api${path}`, { cacheName: KEPT[0], ignoreVary: true })) await (await apiFetch(path)).arrayBuffer();
    }
}

// ---------- session and API ----------
// One account for all the projects
export const session = { token: siteStorage.getItem('token'), username: siteStorage.getItem('username') };
function saveSession(token, username) {
    session.token = token;
    session.username = username;
    if (token) { siteStorage.setItem('token', token); siteStorage.setItem('username', username); }
    else { siteStorage.removeItem('token'); siteStorage.removeItem('username'); }
}

export function apiFetch(path, options = {}, project = '') { // project: from the list, the API of one map
    const headers = { ...options.headers };
    if (session.token) headers.Authorization = 'Bearer ' + session.token;
    return fetch(`${BASE}${project && '/' + project}/api${path}`, { ...options, headers });
}

// JSON call that throws the server's message when it refuses
export async function api(path, method = 'GET', body) {
    const res = await apiFetch(path, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 401 && path !== '/login') sessionExpired();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(data.error || 'Erreur ' + res.status), { status: res.status });
    return data;
}

export async function apiImage(path) { // needs the login, which a plain <img src> can't send
    const res = await apiFetch(path);
    if (!res.ok) throw new Error(path + ' ' + res.status);
    const img = new Image(), url = URL.createObjectURL(await res.blob());
    img.src = url;
    await img.decode();
    URL.revokeObjectURL(url);
    return img;
}

export function openLogin(message = '') {
    if (document.getElementById('login')) return;
    forgetProjects();
    document.body.insertAdjacentHTML('beforeend', `<dialog id="login"><form>
        <h2>Connexion</h2>
        <p class="muted">${esc(message || 'Un compte est nécessaire pour voir les cartes.')}</p>
        <label class="field">Nom d’utilisateur <input name="username" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
        <label class="field">Mot de passe <input name="password" type="password" autocomplete="current-password" required></label>
        <p class="error" role="alert"></p>
        <button class="btn primary">Se connecter</button>
    </form></dialog>`);
    const dialog = document.getElementById('login'), form = dialog.querySelector('form');
    dialog.addEventListener('cancel', e => e.preventDefault()); // there is nothing to see behind it
    form.addEventListener('submit', async e => {
        e.preventDefault();
        const error = form.querySelector('.error'), button = form.querySelector('button');
        button.disabled = true;
        try {
            const { token, username } = await api('/login', 'POST', { username: form.username.value.trim(), password: form.password.value });
            saveSession(token, username);
            location.reload();
        } catch (err) {
            error.innerText = err.status ? err.message : 'Serveur injoignable. Vérifiez la connexion à internet.';
            button.disabled = false;
        }
    });
    dialog.showModal();
}
export async function logout() {
    saveSession(null);
    await forgetProjects();
    location.reload(); // nothing may stay on screen
}
export function sessionExpired() { // the server no longer accepts the token
    saveSession(null);
    openLogin('Votre session a expiré, reconnectez-vous.');
}

// ---------- text ----------
export const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const number = (value, digits = 0) => Number(value).toLocaleString('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const plural = (n, word) => `${number(n)} ${n > 1 ? word.split(' ').map(w => w + 's').join(' ') : word}`;
export const hectares = m2 => number(m2 / 10000, 2) + ' ha';
export const metres = m => m >= 1000 ? number(m / 1000, 2) + ' km' : number(m) + ' m';

// The database stores UTC without saying so; everything is shown in Paris time
const paris = { timeZone: 'Europe/Paris' };
export function formatDate(value, withTime = true) {
    const date = new Date(typeof value === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value) ? value.replace(' ', 'T') + 'Z' : value);
    if (Number.isNaN(date.getTime())) return '';
    const day = d => d.toLocaleDateString('fr-FR', paris), time = date.toLocaleTimeString('fr-FR', { ...paris, hour: '2-digit', minute: '2-digit' });
    if (!withTime) return day(date);
    if (day(date) === day(new Date())) return 'aujourd’hui à ' + time;
    if (day(date) === day(new Date(Date.now() - 86400000))) return 'hier à ' + time;
    return `${day(date)} à ${time}`;
}

// ---------- dialogs, menus, messages ----------
export function toast(message, duration = 3500) {
    let box = document.getElementById('toasts');
    if (!box) { document.body.insertAdjacentHTML('beforeend', '<div id="toasts" role="status"></div>'); box = document.getElementById('toasts'); }
    const element = Object.assign(document.createElement('div'), { className: 'toast', innerText: message });
    box.append(element);
    setTimeout(() => element.remove(), duration);
}

// Resolves to true once onSubmit has succeeded, or to false when cancelled. An error thrown by onSubmit is shown inside.
export function ask({ title, html = '', submit = 'OK', danger = false, onOpen = () => {}, onSubmit = () => {} }) {
    return new Promise(resolve => {
        const dialog = document.createElement('dialog');
        dialog.innerHTML = `<form><h2>${esc(title)}</h2>${html}<p class="error" role="alert"></p>
            <div class="row end"><button type="button" class="btn" data-cancel>Annuler</button><button class="btn primary${danger ? ' danger' : ''}">${esc(submit)}</button></div></form>`;
        const form = dialog.querySelector('form'), button = form.querySelector('.primary');
        let done = false;
        form.addEventListener('submit', async e => {
            e.preventDefault();
            button.disabled = true;
            try { await onSubmit(form); done = true; dialog.close(); }
            catch (err) { form.querySelector('.error').innerText = err.message; button.disabled = false; }
        });
        form.querySelector('[data-cancel]').onclick = () => dialog.close();
        dialog.addEventListener('close', () => { dialog.remove(); resolve(done); });
        document.body.append(dialog);
        onOpen(form);
        dialog.showModal();
        (form.querySelector('input:not([type=checkbox]):not([type=radio]), textarea') || button).focus();
    });
}

// items: [{ icon, label, danger, run }], shown under a button
export function openMenu(anchor, items, heading = '') {
    document.querySelector('.menu')?.remove();
    const menu = document.createElement('div');
    menu.className = 'menu';
    menu.innerHTML = (heading ? `<p>${heading}</p>` : '') + items.map((item, i) => `<button data-i="${i}" class="${item.danger ? 'danger' : ''}">${icon(item.icon)}${esc(item.label)}</button>`).join('');
    document.body.append(menu);
    const a = anchor.getBoundingClientRect(), m = menu.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(a.right - m.width, innerWidth - m.width - 8)) + 'px';
    menu.style.top = (a.bottom + m.height + 6 > innerHeight ? Math.max(8, a.top - m.height - 4) : a.bottom + 4) + 'px';
    const close = e => {
        if (e?.type === 'pointerdown' && menu.contains(e.target)) return;
        if (e?.type === 'keydown' && e.key !== 'Escape') return;
        menu.remove();
        ['pointerdown', 'keydown'].forEach(type => document.removeEventListener(type, close, true));
    };
    ['pointerdown', 'keydown'].forEach(type => document.addEventListener(type, close, true));
    menu.addEventListener('click', e => {
        const button = e.target.closest('button');
        if (button) { close(); items[button.dataset.i].run(); }
    });
    menu.querySelector('button').focus({ preventScroll: true });
}

export function openAccountMenu(anchor, items = []) {
    openMenu(anchor, [
        ...items,
        { icon: 'key', label: 'Changer mon mot de passe', run: changePassword },
        { icon: 'logout', label: 'Se déconnecter', run: logout }
    ], `Connecté : <strong>${esc(session.username)}</strong>`);
}
async function changePassword() {
    const changed = await ask({
        title: 'Changer mon mot de passe', submit: 'Changer',
        html: `<label class="field">Mot de passe actuel <input name="current" type="password" autocomplete="current-password" required></label>
            <label class="field">Nouveau mot de passe (8 caractères au moins) <input name="password" type="password" minlength="8" autocomplete="new-password" required></label>`,
        onSubmit: async form => {
            const { token } = await api('/me/password', 'PUT', { current: form.current.value, password: form.password.value });
            saveSession(token, session.username);
        }
    });
    if (changed) toast('Mot de passe changé. Vos autres appareils devront se reconnecter.');
}

// Copies a link, or opens the phone's own share sheet
export async function shareLink(url, title) {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        await navigator.share({ title, url }).catch(() => {}); // closed without sharing
        return;
    }
    try { await navigator.clipboard.writeText(url); toast('Lien copié'); }
    catch { ask({ title: 'Copiez ce lien', html: `<input class="input" value="${esc(url)}" readonly>` }); }
}
