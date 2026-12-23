// Project list, project creation and access management (home.html)
const byId = id => document.getElementById(id);
let me = null, projects = [], users = [];

// JSON call that throws the server's message when it fails
async function api(path, method = 'GET', body) {
    const res = await apiFetch('/api' + path, body === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (res.status === 401) { sessionExpired(); throw new Error('Session expirée'); }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Erreur ' + res.status);
    return data;
}

async function load() {
    if (!token) { openLogin(); return; }
    try {
        me = await api('/me');
        byId('user-info').innerText = me.username;
        byId('logout-btn').hidden = byId('projects-section').hidden = false;
        byId('new-project-btn').hidden = byId('users-section').hidden = !me.admin;
        await refreshProjects();
        if (me.admin) await refreshUsers();
    } catch (err) {
        if (token) byId('projects').innerHTML = `<p class="error">Serveur injoignable (${escapeHtml(err.message)}).</p>`;
        byId('projects-section').hidden = !token;
    }
}

// ---------- list ----------
let refreshTimer = null;
async function refreshProjects() {
    projects = await api('/projects');
    byId('projects').innerHTML = projects.map(p => `
        <div class="project">
            <a href="${p.slug}/">
                <span class="icon">${escapeHtml(p.icon)}</span>
                <span><strong>${escapeHtml(p.name)}</strong>
                <span class="status${p.status === 'error' ? ' error' : ''}">${escapeHtml(statusText(p))}</span></span>
            </a>
            ${me.admin ? `<div class="actions">
                ${p.status === 'error' ? `<button class="btn btn-small" onclick="retryBuild('${p.slug}')">Réessayer</button>` : ''}
                <button class="btn btn-small" onclick="archiveProject(this, '${p.slug}')">Retirer</button>
            </div>` : ''}
        </div>`).join('') || `<p class="hint">${me.admin ? 'Aucun projet pour l’instant.' : 'Vous n’avez accès à aucun projet. Demandez à l’administrateur.'}</p>`;
    clearTimeout(refreshTimer);
    if (projects.some(p => p.status === 'building')) refreshTimer = setTimeout(() => refreshProjects().catch(() => {}), 2000);
}
const statusText = p => p.status === 'building' ? 'Préparation… ' + p.statusDetail : p.status === 'error' ? 'Échec : ' + p.statusDetail : p.statusDetail;

async function retryBuild(slug) {
    await api(`/projects/${slug}/build`, 'POST', {}).catch(() => {});
    refreshProjects();
}

// First press asks, second one confirms
async function archiveProject(button, slug) {
    if (!button.dataset.sure) {
        button.dataset.sure = '1';
        button.innerText = 'Retirer de la liste ? (rien n’est effacé)';
        setTimeout(() => { button.innerText = 'Retirer'; delete button.dataset.sure; }, 4000);
        return;
    }
    await api('/projects/' + slug, 'DELETE');
    await refreshProjects();
    await refreshUsers();
}

// ---------- creation ----------
let pickMap = null, centre = null, shapes = null;

function toggleNewProject() {
    const form = byId('new-project');
    form.hidden = !form.hidden;
    if (form.hidden) return;
    if (!pickMap) {
        const ign = (layer, format) => L.tileLayer(`https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&FORMAT=image/${format}&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`,
            { maxZoom: 19, attribution: '© IGN' });
        const plan = ign('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'png');
        pickMap = L.map('p-map', { layers: [plan] }).setView([46.6, 2.4], 5);
        L.control.layers({ 'Plan': plan, 'Photo aérienne': ign('ORTHOIMAGERY.ORTHOPHOTOS', 'jpeg') }).addTo(pickMap);
        pickMap.on('click', e => setCentre(e.latlng.lat, e.latlng.lng));
        byId('p-radius').oninput = drawShapes;
    }
    drawShapes();
    byId('p-name').focus();
}

function setCentre(lat, lng, zoom) {
    centre = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
    byId('p-error').innerText = '';
    drawShapes();
    if (zoom) pickMap.setView(centre, zoom);
}

function drawShapes() {
    const radius = Number(byId('p-radius').value), half = Math.max(250, Math.min(750, radius)); // same rule as project-data.js
    byId('p-radius-value').innerText = radius + ' m';
    if (shapes) shapes.remove();
    if (!centre) return;
    shapes = L.featureGroup([
        L.circle(centre, { radius, color: '#a46cff', weight: 2, fillOpacity: 0.08 }),
        L.rectangle(L.latLng(centre).toBounds(2 * half), { color: '#2f5d46', weight: 1, dashArray: '6 5', fill: false }),
        L.circleMarker(centre, { radius: 5, color: '#c0392b', fillOpacity: 1 })
    ]).addTo(pickMap);
}

let searchTimer = null;
byId('p-search').addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(search, 300);
});
byId('p-search').addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // don't submit the form
    byId('p-results').querySelector('button')?.click();
});
async function search() {
    const text = byId('p-search').value.trim(), results = byId('p-results');
    const coordinates = text.match(/^(-?\d+(?:\.\d+)?)[\s,;]+(-?\d+(?:\.\d+)?)$/);
    results.innerHTML = '';
    if (coordinates) { setCentre(Number(coordinates[1]), Number(coordinates[2]), 15); return; }
    if (text.length < 3) return;
    const found = await fetch('https://data.geopf.fr/geocodage/search?limit=5&q=' + encodeURIComponent(text)).then(r => r.json()).catch(() => ({}));
    if (byId('p-search').value.trim() !== text) return; // typed something else meanwhile
    results.innerHTML = '';
    (found.features || []).forEach(f => {
        const button = document.createElement('button');
        button.type = 'button';
        button.innerText = f.properties.label + (f.properties.context ? ` (${f.properties.context})` : '');
        button.onclick = () => { setCentre(f.geometry.coordinates[1], f.geometry.coordinates[0], 15); results.innerHTML = ''; };
        results.appendChild(button);
    });
}

byId('new-project').addEventListener('submit', async e => {
    e.preventDefault();
    if (!centre) { byId('p-error').innerText = 'Placez d’abord le centre du projet sur la carte.'; return; }
    byId('p-create').disabled = true;
    try {
        await api('/projects', 'POST', { name: byId('p-name').value, marker: byId('p-marker').value, icon: byId('p-icon').value, lat: centre[0], lng: centre[1], radius: byId('p-radius').value });
        e.target.reset();
        centre = null;
        toggleNewProject();
        await refreshProjects();
        await refreshUsers();
    } catch (err) {
        byId('p-error').innerText = err.message;
    }
    byId('p-create').disabled = false;
});

// ---------- accounts ----------
const projectChecks = (checked, onchange) => projects.map(p =>
    `<label><input type="checkbox" value="${p.slug}" ${checked.includes(p.slug) ? 'checked' : ''} ${onchange}> ${escapeHtml(p.name)}</label>`).join('');
const checkedIn = element => [...element.querySelectorAll('input[type=checkbox]:checked')].map(i => i.value);

async function refreshUsers() {
    users = await api('/users');
    byId('users').innerHTML = users.map(u => `<div class="user"><strong>${escapeHtml(u.username)}</strong>
        <div class="checks">${u.username === 'admin' ? '<span class="hint">Administrateur, tous les projets</span>' : projectChecks(u.projects, `onchange="saveAccess(this, ${u.id})"`)}</div></div>`).join('');
    byId('u-projects').innerHTML = projectChecks([], '');
}

async function saveAccess(input, userId) {
    try {
        await api(`/users/${userId}/projects`, 'PUT', { projects: checkedIn(input.closest('.checks')) });
    } catch (err) {
        input.checked = !input.checked;
        byId('u-error').innerText = err.message;
    }
}

byId('new-user').addEventListener('submit', async e => {
    e.preventDefault();
    byId('u-error').innerText = '';
    try {
        await api('/users', 'POST', { username: byId('u-name').value, password: byId('u-password').value, projects: checkedIn(byId('u-projects')) });
        e.target.reset();
        await refreshUsers();
    } catch (err) {
        byId('u-error').innerText = err.message;
    }
});

load();
