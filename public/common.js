// Shared by the project list (home.html) and the maps (map.html): session, API calls, escaping.

// Address of this page's folder: "/cadastre" for the list, "/cadastre/<project>" for a map
window.BASE_PATH = window.location.pathname.replace(/\/[^\/]*$/, "");

// Until December 2026, each map was a site of its own on the same domain. Take over what their
// pages left in the browser: the session, and above all what was still waiting to be synced.
(function adoptOldStorage() {
    const move = (from, to) => {
        const value = localStorage.getItem(from);
        if (value === null) return;
        if (localStorage.getItem(to) === null) localStorage.setItem(to, value);
        localStorage.removeItem(from);
    };
    move('token', 'cadastre:token');
    move('username', 'cadastre:username');
    localStorage.removeItem('heissenstein:token');
    localStorage.removeItem('heissenstein:username');
    ['offlineNotes', 'offlineRatings', 'offlineLines', 'offlineSurfaces', 'hiddenCategories', 'isParcelsHidden', 'selectedBaseLayer']
        .forEach(key => move(key, 'aigurande:' + key));
})();

// One account for all the projects
let token = localStorage.getItem('cadastre:token') || null;
let currentUser = localStorage.getItem('cadastre:username') || null;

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
    localStorage.removeItem('cadastre:token');
    localStorage.removeItem('cadastre:username');
    // Copies of notes kept for offline reading. What is waiting to be synced stays.
    Object.keys(localStorage).filter(k => /:(publicNote|privateNotes)_/.test(k)).forEach(k => localStorage.removeItem(k));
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
        localStorage.setItem('cadastre:token', body.token);
        localStorage.setItem('cadastre:username', body.username);
        window.location.reload(); // load everything that needs a login
    } catch (err) {
        error.innerText = 'Serveur injoignable.';
    }
});
