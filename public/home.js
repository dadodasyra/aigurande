// Project list, project creation and access management
import * as L from './vendor/leaflet.js';
import { icon, placeIcon, placeLabel, PLACE_ICONS } from './icons.js';
import { api, ask, esc, openAccountMenu, openLogin, openMenu, session, toast } from './common.js';

const byId = id => document.getElementById(id);
let me = null, projects = [], people = [];

async function load() {
    if (!session.token) { openLogin(); return; }
    byId('content').hidden = false;
    try {
        me = await api('/me');
        byId('account-btn').hidden = false;
        byId('new-project-btn').hidden = byId('people-section').hidden = !me.admin;
        await refreshProjects();
        if (me.admin) await refreshPeople();
    } catch (err) {
        if (err.status !== 401) byId('projects').innerHTML = `<p class="error">Serveur injoignable. Vérifiez la connexion puis rechargez la page.</p>`;
    }
}
byId('account-btn').innerHTML = `${icon('user')}<span>${esc(session.username)}</span>`;
byId('account-btn').onclick = e => openAccountMenu(e.currentTarget);
byId('new-project-btn').innerHTML = icon('add') + 'Nouveau projet';
byId('new-person-btn').innerHTML = icon('add') + 'Ajouter une personne';

// ---------- list ----------
const aerial = p => { // photo of the place, straight from IGN
    const dLat = 450 / 111200, dLng = dLat * 2.1 / Math.cos(p.lat * Math.PI / 180);
    return 'https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&STYLES=&CRS=EPSG:4326&FORMAT=image/jpeg&LAYERS=ORTHOIMAGERY.ORTHOPHOTOS&WIDTH=640&HEIGHT=305'
        + `&BBOX=${[p.lat - dLat, p.lng - dLng, p.lat + dLat, p.lng + dLng].map(v => v.toFixed(6)).join()}`;
};
const statusText = p => p.status === 'building' ? 'Préparation : ' + (p.statusDetail || 'en attente…') : p.status === 'error' ? 'Échec : ' + p.statusDetail : p.statusDetail.split(' · ')[0];

let refreshTimer = null;
async function refreshProjects() {
    projects = await api('/projects');
    byId('projects').innerHTML = projects.map(p => `<article class="project">
        <a href="${p.slug}/">
            <img class="photo" src="${esc(aerial(p))}" alt="" loading="lazy">
            <div class="about"><h3>${esc(p.name)}</h3><p class="small ${p.status === 'error' ? 'error' : 'muted'}">${esc(statusText(p))}</p></div>
        </a>
        ${me.admin ? `<button class="icon-btn" data-menu="${p.slug}" aria-label="Options de ${esc(p.name)}">${icon('more')}</button>` : ''}
    </article>`).join('') || `<p class="muted">${me.admin ? 'Aucun projet pour l’instant.' : 'Vous n’avez accès à aucun projet. Demandez à l’administrateur.'}</p>`;
    clearTimeout(refreshTimer);
    if (projects.some(p => p.status === 'building')) refreshTimer = setTimeout(() => refreshProjects().catch(() => {}), 2000);
}
byId('projects').addEventListener('click', e => {
    const button = e.target.closest('[data-menu]');
    if (!button) return;
    const p = projects.find(x => x.slug === button.dataset.menu);
    openMenu(button, [
        ...(p.status === 'error' ? [{ icon: 'retry', label: 'Relancer la préparation', run: () => api(`/projects/${p.slug}/build`, 'POST', {}).finally(refreshProjects) }] : []),
        { icon: 'eyeOff', label: 'Retirer de la liste', danger: true, run: () => archive(p) }
    ]);
});
async function archive(p) {
    const done = await ask({
        title: `Retirer « ${p.name} » ?`, submit: 'Retirer', danger: true,
        html: '<p>Le projet ne sera plus visible pour personne. Ses données restent sur le serveur.</p>',
        onSubmit: () => api('/projects/' + p.slug, 'DELETE')
    });
    if (done) { await refreshProjects(); await refreshPeople(); }
}

// ---------- creation ----------
let pickMap = null, centre = null, shapes = null, symbol = '📌';
const form = byId('new-project');
form.innerHTML = `
    <label class="field">Nom du projet <input name="name" maxlength="80" required></label>
    <div class="search">
        <label class="field">Où ? <input name="place" placeholder="Commune, adresse, ou latitude, longitude" autocomplete="off"></label>
        <div id="p-results"></div>
    </div>
    <p class="muted small">Touchez la carte pour placer le centre. Les parcelles sont chargées dans le cercle ; les pentes et la 3D couvrent le carré.</p>
    <div id="p-map"></div>
    <label class="field">Rayon : <strong id="p-radius"></strong> <input name="radius" type="range" min="200" max="3000" step="50" value="500"></label>
    <label class="field">Nom du repère au centre <input name="marker" maxlength="80" placeholder="Par exemple : la grange, le camp"></label>
    <div class="field">Symbole du repère : <strong id="p-symbol"></strong><div id="p-symbols" class="symbols"></div></div>
    <p class="error" role="alert"></p>
    <div class="row end"><button type="button" class="btn" data-cancel>Annuler</button><button class="btn primary">Créer le projet</button></div>`;

function drawSymbols() {
    byId('p-symbol').innerText = placeLabel(symbol);
    byId('p-symbols').innerHTML = Object.keys(PLACE_ICONS).map(k => `<button type="button" data-symbol="${k}" aria-pressed="${k === symbol}" aria-label="${esc(placeLabel(k))}">${placeIcon(k)}</button>`).join('');
}
byId('p-symbols').addEventListener('click', e => {
    const button = e.target.closest('[data-symbol]');
    if (button) { symbol = button.dataset.symbol; drawSymbols(); }
});
function toggleForm(open) {
    form.hidden = !open;
    byId('new-project-btn').disabled = open;
    if (!open) return;
    if (!pickMap) {
        const ign = (layer, format) => L.tileLayer(`https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&FORMAT=image/${format}&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`,
            { maxZoom: 19, attribution: '© IGN' });
        const plan = ign('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'png');
        pickMap = L.map('p-map', { layers: [plan] }).setView([46.6, 2.4], 5);
        L.control.layers({ 'Plan': plan, 'Photo aérienne': ign('ORTHOIMAGERY.ORTHOPHOTOS', 'jpeg') }, null, { collapsed: false }).addTo(pickMap);
        pickMap.on('click', e => setCentre(e.latlng.lat, e.latlng.lng));
    }
    drawSymbols();
    drawShapes();
    form.elements.name.focus();
}
byId('new-project-btn').onclick = () => toggleForm(true);
form.querySelector('[data-cancel]').onclick = () => toggleForm(false);
form.radius.oninput = drawShapes;

function setCentre(lat, lng, zoom) {
    centre = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
    form.querySelector('.error').innerText = '';
    if (zoom) pickMap.setView(centre, zoom);
    drawShapes();
}
function drawShapes() {
    const radius = Number(form.radius.value), half = Math.max(250, Math.min(750, radius)); // same rule as project-data.js
    byId('p-radius').innerText = radius + ' m';
    shapes?.remove();
    if (!centre) return;
    shapes = L.featureGroup([
        L.circle(centre, { radius, color: '#11507b', weight: 2, fillOpacity: 0.08 }),
        L.rectangle(L.latLng(centre).toBounds(2 * half), { color: '#e8720c', weight: 1.5, dashArray: '6 5', fill: false }),
        L.circleMarker(centre, { radius: 5, color: '#a8281c', fillOpacity: 1 })
    ]).addTo(pickMap);
}

let searchTimer = null;
form.place.addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 300); });
form.place.addEventListener('keydown', e => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // don't submit the form
    byId('p-results').querySelector('button')?.click();
});
async function search() {
    const text = form.place.value.trim(), results = byId('p-results');
    const coordinates = text.match(/^(-?\d+(?:\.\d+)?)[\s,;]+(-?\d+(?:\.\d+)?)$/);
    results.innerHTML = '';
    if (coordinates) { setCentre(Number(coordinates[1]), Number(coordinates[2]), 15); return; }
    if (text.length < 3) return;
    const found = await fetch('https://data.geopf.fr/geocodage/search?limit=5&q=' + encodeURIComponent(text)).then(r => r.json()).catch(() => ({}));
    if (form.place.value.trim() !== text) return; // typed something else meanwhile
    results.replaceChildren(...(found.features || []).map(f => {
        const button = Object.assign(document.createElement('button'), { type: 'button', innerText: f.properties.label + (f.properties.context ? ` (${f.properties.context})` : '') });
        button.onclick = () => { setCentre(f.geometry.coordinates[1], f.geometry.coordinates[0], 15); results.innerHTML = ''; };
        return button;
    }));
}
form.addEventListener('submit', async e => {
    e.preventDefault();
    const error = form.querySelector('.error'), button = form.querySelector('.primary');
    if (!centre) { error.innerText = 'Placez d’abord le centre du projet sur la carte.'; return; }
    button.disabled = true;
    try {
        await api('/projects', 'POST', { name: form.elements.name.value, marker: form.marker.value, icon: symbol, lat: centre[0], lng: centre[1], radius: form.radius.value });
        form.reset();
        centre = null;
        toggleForm(false);
        await refreshProjects();
        await refreshPeople();
    } catch (err) { error.innerText = err.message; }
    button.disabled = false;
});

// ---------- people ----------
const projectChecks = checked => projects.map(p => `<label class="check"><input type="checkbox" value="${p.slug}" ${checked.includes(p.slug) ? 'checked' : ''}>${esc(p.name)}</label>`).join('');
const checkedIn = element => [...element.querySelectorAll('input[type=checkbox]:checked')].map(i => i.value);

async function refreshPeople() {
    people = await api('/users');
    byId('people').innerHTML = people.map(u => `<tr data-user="${u.id}">
        <td><strong>${esc(u.username)}</strong></td>
        <td>${u.admin ? '<span class="muted">Administrateur : tous les projets</span>' : `<div class="checks">${projectChecks(u.projects)}</div>`}</td>
        <td><button class="btn small" data-password>Nouveau mot de passe</button></td></tr>`).join('');
}
byId('people').addEventListener('change', async e => {
    const row = e.target.closest('tr');
    try { await api(`/users/${row.dataset.user}/projects`, 'PUT', { projects: checkedIn(row) }); }
    catch (err) { e.target.checked = !e.target.checked; toast(err.message); }
});
byId('people').addEventListener('click', async e => {
    if (!e.target.closest('[data-password]')) return;
    const user = people.find(u => u.id === Number(e.target.closest('tr').dataset.user));
    const done = await ask({
        title: `Nouveau mot de passe pour ${user.username}`, submit: 'Enregistrer',
        html: `<p class="muted">Ses appareils connectés devront se reconnecter avec ce mot de passe.</p>
            <label class="field">Mot de passe (8 caractères au moins) <input name="password" minlength="8" autocomplete="off" autocapitalize="none" required></label>`,
        onSubmit: f => api(`/users/${user.id}/password`, 'PUT', { password: f.password.value })
    });
    if (done) toast('Mot de passe enregistré');
});
byId('new-person-btn').onclick = async () => {
    const done = await ask({
        title: 'Ajouter une personne', submit: 'Ajouter',
        html: `<label class="field">Nom d’utilisateur <input name="username" autocomplete="off" autocapitalize="none" required></label>
            <label class="field">Mot de passe (8 caractères au moins) <input name="password" minlength="8" autocomplete="off" autocapitalize="none" required></label>
            <div><p class="muted small">Projets visibles</p>${projectChecks([])}</div>`,
        onSubmit: f => api('/users', 'POST', { username: f.username.value, password: f.password.value, projects: checkedIn(f) })
    });
    if (done) await refreshPeople();
};

load();
