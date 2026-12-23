// Shared by the project list (home.html) and the maps (map.html): session, API calls, escaping.

// Address of this page's folder: "/cadastre" for the list, "/cadastre/<project>" for a map
window.BASE_PATH = window.location.pathname.replace(/\/[^\/]*$/, "");

// Browser storage is shared by everything on the domain: all our keys start with the name of the
// site's folder. A test copy served at /cadastre-test/ therefore never touches the real site's
// session, nor what is waiting there to be synced.
const SITE = window.BASE_PATH.split('/').slice(0, document.getElementById('map') ? -1 : undefined).pop() || 'cadastre';
const siteStorage = {
    getItem: key => localStorage.getItem(SITE + ':' + key),
    setItem: (key, value) => localStorage.setItem(SITE + ':' + key, value),
    removeItem: key => localStorage.removeItem(SITE + ':' + key)
};

if (SITE.endsWith('-test')) {
    const banner = document.createElement('div');
    banner.className = 'test-banner';
    banner.innerText = 'Copie de test : ce que vous écrivez ici ne sera pas gardé';
    document.body.appendChild(banner);
}

// Until December 2026, each map was a site of its own on the same domain. Take over what their
// pages left in the browser: the session, and above all what was still waiting to be synced.
(function adoptOldStorage() {
    if (SITE !== 'cadastre') return;
    const move = (from, to) => {
        const value = localStorage.getItem(from);
        if (value === null) return;
        if (siteStorage.getItem(to) === null) siteStorage.setItem(to, value);
        localStorage.removeItem(from);
    };
    move('token', 'token');
    move('username', 'username');
    ['offlineNotes', 'offlineRatings', 'offlineLines', 'offlineSurfaces', 'hiddenCategories', 'isParcelsHidden', 'selectedBaseLayer']
        .forEach(key => move(key, 'aigurande:' + key));
    // Heissenstein's old session was signed with another key: it can't be reused
    localStorage.removeItem('heissenstein:token');
    localStorage.removeItem('heissenstein:username');
    Object.keys(localStorage).filter(key => key.startsWith('heissenstein:')).forEach(key => move(key, key));
})();

// One account for all the projects
let token = siteStorage.getItem('token') || null;
let currentUser = siteStorage.getItem('username') || null;

// Every API call goes through here: adds the base path and the login token
window.apiFetch = function(path, options = {}) {
    const headers = { ...options.headers };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    return fetch(window.BASE_PATH + path, { ...options, headers });
};

// For anything typed by a user that goes into innerHTML…
window.escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// …and, without adding quotes, for an argument in an inline handler: onclick="edit(${jsArg(name)})"
window.jsArg = value => escapeHtml(JSON.stringify(String(value ?? '')));

function openLogin(message) {
    document.getElementById('login-error').innerText = message || '';
    document.getElementById('login-modal').style.display = 'block';
}

function clearSession() {
    token = null;
    currentUser = null;
    siteStorage.removeItem('token');
    siteStorage.removeItem('username');
    // Copies of notes kept for offline reading. What is waiting to be synced stays.
    Object.keys(localStorage).filter(k => k.startsWith(SITE + ':') && /:(publicNote|privateNotes)_/.test(k)).forEach(k => localStorage.removeItem(k));
}

function logout() {
    clearSession();
    window.location.reload(); // nothing may stay on screen after logging out
}

// The server no longer accepts the token (expired, or its key was changed)
function sessionExpired() {
    clearSession();
    openLogin('Votre session a expiré, veuillez vous reconnecter.');
}

document.getElementById('login-form').addEventListener('submit', async e => {
    e.preventDefault();
    const error = document.getElementById('login-error');
    error.innerText = '';
    try {
        const res = await apiFetch('/api/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: document.getElementById('username').value, password: document.getElementById('password').value })
        });
        const body = await res.json();
        if (!res.ok) { error.innerText = body.error || 'Erreur inconnue'; return; }
        siteStorage.setItem('token', body.token);
        siteStorage.setItem('username', body.username);
        window.location.reload(); // load everything that needs a login
    } catch (err) {
        error.innerText = 'Serveur injoignable.';
    }
});
