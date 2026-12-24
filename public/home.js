// Project list, project creation and access management
import * as L from './vendor/leaflet.js';
import { icon, placeIcon } from './icons.js';
import { api, apiFetch, ask, esc, number, openAccountMenu, openLogin, openMenu, plural, session, toast } from './common.js';
import { chooseOther, symbolButtons } from './symbols.js';
import { ParcelLayer, SteadySvg } from './vectors.js';
import { setupZoom } from './zoom.js';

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
        if (me.admin) await refreshPeople().catch(err => { if (err.status) throw err; byId('people-section').hidden = true; }); // without network, the maps still open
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
const statusText = p => p.status === 'building' ? 'Préparation : ' + (p.statusDetail || 'en attente…') : p.status === 'updating' ? 'Mise à jour des parcelles…' : p.status === 'error' ? 'Échec : ' + p.statusDetail : p.statusDetail.split(' · ')[0];

let refreshTimer = null;
async function refreshProjects() {
    projects = await api('/projects');
    byId('projects').innerHTML = projects.map(p => `<article class="project">
        <a href="${p.slug}/">
            <img class="photo" src="${esc(aerial(p))}" alt="" loading="lazy" crossorigin>
            <div class="about"><h3>${esc(p.name)}</h3><p class="small ${p.status === 'error' ? 'error' : 'muted'}">${esc(statusText(p))}</p></div>
        </a>
        ${me.admin ? `<button class="icon-btn" data-menu="${p.slug}" aria-label="Options de ${esc(p.name)}">${icon('more')}</button>` : ''}
    </article>`).join('') || `<p class="muted">${me.admin ? 'Aucun projet pour l’instant.' : 'Vous n’avez accès à aucun projet. Demandez à l’administrateur.'}</p>`;
    clearTimeout(refreshTimer);
    if (projects.some(p => ['building', 'updating'].includes(p.status))) refreshTimer = setTimeout(() => refreshProjects().catch(() => {}), 2000);
}
byId('projects').addEventListener('click', e => {
    const button = e.target.closest('[data-menu]');
    if (!button) return;
    const p = projects.find(x => x.slug === button.dataset.menu);
    openMenu(button, [
        ...(p.status === 'error' ? [{ icon: 'retry', label: 'Relancer la préparation', run: () => api(`/projects/${p.slug}/build`, 'POST', {}).finally(refreshProjects) }] : []),
        { icon: 'edit', label: 'Renommer', run: () => rename(p) },
        ...(p.status === 'ready' ? [{ icon: 'zone', label: 'Ajouter ou retirer des parcelles', run: () => openArea(p) }] : []),
        { icon: 'eyeOff', label: 'Retirer de la liste', danger: true, run: () => archive(p) }
    ]);
});
async function rename(p) {
    const done = await ask({
        title: `Renommer « ${p.name} »`, submit: 'Enregistrer',
        html: `<label class="field">Nom du projet <input name="name" maxlength="80" value="${esc(p.name)}" required></label>
            <label class="field">Nom du repère au centre <input name="marker" maxlength="80" value="${esc(p.marker)}"></label>`,
        onSubmit: f => api('/projects/' + p.slug, 'PUT', { name: f.elements.name.value, marker: f.marker.value })
    });
    if (done) { await refreshProjects(); await refreshPeople(); }
}
async function archive(p) {
    const done = await ask({
        title: `Retirer « ${p.name} » ?`, submit: 'Retirer', danger: true,
        html: '<p>Le projet ne sera plus visible pour personne. Ses données restent sur le serveur.</p>',
        onSubmit: () => api('/projects/' + p.slug, 'DELETE')
    });
    if (done) { await refreshProjects(); await refreshPeople(); }
}

// ---------- creation, and change of the area where parcels are loaded ----------
let pickMap = null, centre = null, shapes = null, symbol = '📌';
let area = null; // the project whose parcels are being changed: { project, mode, parcels, drawings, used, layers }
const form = byId('new-project');
form.innerHTML = `
    <h3></h3>
    <fieldset class="stack" data-new><label class="field">Nom du projet <input name="name" maxlength="80" required></label>
    <div class="search">
        <label class="field">Où ? <input name="place" placeholder="Commune, adresse, ou latitude, longitude" autocomplete="off"></label>
        <div id="p-results"></div>
    </div></fieldset>
    <div class="segmented" data-area><button type="button" data-mode="keep">Retirer des parcelles</button><button type="button" data-mode="add">Ajouter des parcelles</button></div>
    <p class="muted small" data-help></p>
    <div id="p-map"></div>
    <label class="field">Rayon : <strong id="p-radius"></strong> <input name="radius" type="range" min="200" max="3000" step="50" value="500"></label>
    <div class="row" data-area><p id="p-count" role="status"></p><button type="button" class="btn small" data-fit>Entourer les dessins</button></div>
    <fieldset class="stack" data-new><label class="field">Nom du repère au centre <input name="marker" maxlength="80" placeholder="Par exemple : la grange, le camp"></label>
    <div class="field">Symbole du repère<div id="p-symbols" class="symbols"></div></div></fieldset>
    <p class="error" role="alert"></p>
    <div class="row end"><button type="button" class="btn" data-cancel>Annuler</button><button class="btn primary">Créer le projet</button></div>`;

const ign = (layer, format) => `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&FORMAT=image/${format}&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`;
function drawSymbols() {
    byId('p-symbols').innerHTML = symbolButtons(symbol);
}
byId('p-symbols').addEventListener('click', async e => {
    const button = e.target.closest('[data-act]');
    if (!button) return;
    symbol = button.dataset.k || await chooseOther(symbol) || symbol;
    drawSymbols();
});
function closeForm() {
    form.hidden = true;
    byId('new-project-btn').disabled = false;
    area?.layers.forEach(layer => layer.remove());
    area = centre = null;
}
function openForm(project = null) { // null: a new one
    if (!form.hidden) closeForm();
    form.reset();
    form.hidden = false;
    byId('new-project-btn').disabled = true;
    form.querySelectorAll('[data-new]').forEach(part => { part.hidden = part.disabled = !!project; });
    form.querySelectorAll('[data-area]').forEach(part => { part.hidden = !project; });
    form.radius.max = 3000;
    form.querySelector('h3').innerText = project ? `Parcelles de « ${project.name} »` : 'Nouveau projet';
    if (!project) {
        form.querySelector('[data-help]').innerText = 'Touchez la carte pour placer le centre. Les parcelles sont chargées dans le cercle ; les pentes et la 3D couvrent le carré.';
        form.querySelector('.primary').innerText = 'Créer le projet';
    }
    form.querySelector('.primary').disabled = false;
    form.querySelector('.error').innerText = byId('p-count').innerText = '';
    if (!pickMap) {
        const base = (layer, format) => L.tileLayer(ign(layer, format), { maxZoom: 19, attribution: '© IGN' }), plan = base('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'png');
        pickMap = L.map('p-map', { layers: [plan] }).setView([46.6, 2.4], 5);
        pickMap._createRenderer = options => new SteadySvg(options);
        setupZoom(pickMap);
        L.control.layers({ 'Plan': plan, 'Photo aérienne': base('ORTHOIMAGERY.ORTHOPHOTOS', 'jpeg') }, null, { collapsed: false }).addTo(pickMap);
        pickMap.on('click', e => setCentre(e.latlng.lat, e.latlng.lng));
    }
    drawSymbols();
    drawShapes();
    if (project) form.scrollIntoView({ block: 'start', behavior: 'smooth' }); else form.elements.name.focus();
}
byId('new-project-btn').onclick = () => openForm();
form.querySelector('[data-cancel]').onclick = closeForm;
form.radius.oninput = drawShapes;
form.radius.onchange = () => { // released: the whole circle stays in view
    const circle = centre && L.latLng(centre).toBounds(2 * Number(form.radius.value));
    if (circle && !pickMap.getBounds().contains(circle)) pickMap.fitBounds(circle);
};

function setCentre(lat, lng, zoom) {
    centre = [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6];
    form.querySelector('.error').innerText = '';
    if (zoom) pickMap.setView(centre, zoom);
    drawShapes();
}
function drawShapes() {
    const radius = Number(form.radius.value), half = Math.max(250, Math.min(750, radius)); // same rule as project-data.js
    byId('p-radius').innerText = number(radius) + ' m';
    shapes?.remove();
    if (!centre) return;
    shapes = L.featureGroup([
        L.circle(centre, { radius, color: area ? '#e8720c' : '#11507b', weight: area ? 3 : 2, fillOpacity: area ? 0 : 0.08, interactive: false }),
        ...(area ? [] : [L.rectangle(L.latLng(centre).toBounds(2 * half), { color: '#e8720c', weight: 1.5, dashArray: '6 5', fill: false, interactive: false })]),
        L.circleMarker(centre, { radius: 5, color: '#a8281c', fillOpacity: 1, interactive: false })
    ]).addTo(pickMap);
    if (area) countParcels(radius);
}

// Removing parcels outside of the circle, or adding those that are missing inside of it
const REACH = 10000; // metres: the largest circle. What is further from the project doesn't count
const MOST = 20000;  // parcels in a project, same as project-data.js
const metresFrom = ([lat0, lng0]) => { const east = 111320 * Math.cos(lat0 * Math.PI / 180); return ([lat, lng]) => Math.hypot((lat - lat0) * 111132, (lng - lng0) * east); };
async function openArea(project) {
    openForm(project);
    const error = form.querySelector('.error'), submit = form.querySelector('.primary'), mine = area = { project, mode: 'keep', layers: [], parcels: [] };
    submit.disabled = true;
    byId('p-count').innerText = 'Chargement des parcelles…';
    pickMap.setView([project.lat, project.lng], 15);
    setMode('keep');
    try {
        const [now, cadastre] = await Promise.all([api(`/projects/${project.slug}/area`), apiFetch('/data/cadastre.json', {}, project.slug).then(res => { if (!res.ok) throw new Error('Les parcelles n’ont pas pu être chargées'); return res.json(); })]);
        if (area !== mine) return; // closed meanwhile
        const layer = new ParcelLayer([project.lat, project.lng]);
        area.used = new Set(now.parcels);
        area.drawings = now.drawings.filter(d => d.kind !== 'place'); // a place needs no parcel under it
        area.parcels = cadastre.features.map(f => {
            const id = String(f.id || f.properties.id), rings = (f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : [f.geometry.coordinates]).flat();
            layer.add(id, rings);
            return { id, points: rings.flat().map(([lng, lat]) => [lat, lng]) };
        });
        area.parcelLayer = layer;
        area.missing = L.tileLayer(ign('CADASTRALPARCELS.PARCELLAIRE_EXPRESS', 'png'), { minZoom: 14, minNativeZoom: 16, maxZoom: 19, opacity: 0.75 }); // every parcel of France, to see those that can be added. IGN draws them from level 16
        const near = metresFrom([project.lat, project.lng]), distances = area.parcels.map(p => Math.max(...p.points.map(near))).filter(d => d < REACH);
        form.radius.max = Math.min(REACH, Math.max(3000, Math.ceil(distances.reduce((a, b) => Math.max(a, b), 0) / 500) * 500)); // up to what the project already has
        area.layers = [area.missing, layer, L.featureGroup(area.drawings.map(d => (d.kind === 'zone' ? L.polygon : L.polyline)(d.points, { color: d.color || 'red', weight: 2.5, fillOpacity: 0.15, interactive: false })))];
        area.layers.slice(1).forEach(one => one.addTo(pickMap));
        setMode(area.mode);
        if (now.circle) show([now.circle.lat, now.circle.lng], now.circle.radius); else fit();
    } catch (err) { if (area === mine) { byId('p-count').innerText = ''; error.innerText = err.message; } }
}
function show(middle, radius) {
    form.radius.value = radius;
    setCentre(...middle);
    pickMap.fitBounds(L.latLng(centre).toBounds(2 * Number(form.radius.value)), { animate: false });
}
function fit() { // the circle around the drawings and the parcels in use, with some margin
    const { project, drawings, parcels, used } = area, near = metresFrom([project.lat, project.lng]);
    const shapesNear = [...drawings.map(d => d.points), ...parcels.filter(p => used.has(p.id)).map(p => p.points)].filter(points => points.every(p => near(p) < 3000));
    const points = shapesNear.flat();
    if (!points.length) { show([project.lat, project.lng], project.radius); return; }
    const middle = [0, 1].map(i => { const all = points.map(p => p[i]); return (Math.min(...all) + Math.max(...all)) / 2; });
    show(middle, Math.ceil((Math.max(...points.map(metresFrom(middle))) + 100) / 50) * 50);
}
form.querySelector('[data-fit]').onclick = fit;
function setMode(mode) {
    area.mode = mode;
    form.querySelectorAll('[data-mode]').forEach(button => button.setAttribute('aria-pressed', button.dataset.mode === mode));
    form.querySelector('[data-help]').innerText = mode === 'keep'
        ? 'Touchez la carte pour déplacer le cercle. Seules les parcelles en bleu restent. Celles du projet et celles qui ont une note, un avis ou un message sont toujours gardées.'
        : 'Touchez la carte pour déplacer le cercle. Les parcelles qui y manquent seront téléchargées, rien n’est retiré. En bleu : celles que le projet a déjà.';
    form.querySelector('.primary').innerText = mode === 'keep' ? 'Retirer les autres parcelles' : 'Ajouter ces parcelles';
    if (!area.parcelLayer) return;
    area.parcelLayer.setLook(mode === 'keep' ? { color: '#5b6b75', opacity: 0.8, marked: '#11507b' } : { color: '#0b63d6', opacity: 1, marked: '#0b63d6' });
    if (mode === 'add') area.missing.addTo(pickMap); else area.missing.remove();
    if (centre) countParcels(Number(form.radius.value));
}
form.addEventListener('click', e => { const button = e.target.closest('[data-mode]'); if (button && area) setMode(button.dataset.mode); });
let counting = 0, asking = 0;
function countParcels(radius) { // once per picture while the slider moves
    cancelAnimationFrame(counting);
    clearTimeout(asking);
    counting = requestAnimationFrame(() => {
        if (!area?.parcelLayer) return;
        const distance = metresFrom(centre), inside = p => distance(p) <= radius, within = area.parcels.filter(p => p.points.some(inside)), all = area.parcels.length;
        const say = (html, possible = true) => { byId('p-count').innerHTML = html; form.querySelector('.primary').disabled = !possible; };
        if (area.mode === 'keep') {
            const kept = new Set([...within.map(p => p.id), ...area.used].filter(id => area.parcelLayer.has(id))), out = area.drawings.filter(d => !d.points.every(inside)).length;
            area.parcelLayer.setMarked(kept);
            if (kept.size === all) say(`Rien à retirer : les ${number(all)} parcelles du projet sont dans le cercle.`, false);
            else say(`<strong>Environ ${plural(kept.size, 'parcelle')} sur ${number(all)}</strong> ${kept.size > 1 ? 'restent' : 'reste'}.`
                + (out ? ` ${out > 1 ? `${out} dessins dépassent du cercle : ils ne sont pas retirés` : 'Un dessin dépasse du cercle : il n’est pas retiré'}, mais les parcelles dessous peuvent manquer.` : ''));
            return;
        }
        area.parcelLayer.setMarked([]);
        say('Recherche des parcelles qui manquent…', false);
        const mine = area, circle = centre;
        asking = setTimeout(async () => { // IGN counts those of the circle
            const total = await countInFrance(circle, radius).catch(() => null);
            if (area !== mine || area.mode !== 'add' || centre !== circle || Number(form.radius.value) !== radius) return; // changed meanwhile
            const more = total === null ? 0 : Math.max(0, total - within.length);
            if (total === null) say('Les parcelles qui manquent dans le cercle seront ajoutées.');
            else if (!total) say('Il n’y a pas de cadastre à cet endroit.', false);
            else if (all + more > MOST) say(`<strong>Environ ${number(more)} parcelles à ajouter</strong> : c’est trop, un projet peut en avoir ${number(MOST)} au plus. Réduisez le cercle.`, false);
            else if (more <= total * 0.01) say('Le projet a déjà toutes les parcelles de ce cercle.', false);
            else say(`<strong>Environ ${plural(more, 'parcelle')} à ajouter</strong> aux ${number(all)} du projet.`);
        }, 400);
    });
}
async function countInFrance([lat, lng], radius) {
    // IGN's own DWITHIN takes a degree of longitude for a degree of latitude: too narrow
    const ring = Array.from({ length: 49 }, (_, i) => i % 48 * Math.PI / 24).map(a => `${(lat + radius * Math.sin(a) / 111132).toFixed(6)} ${(lng + radius * Math.cos(a) / 111320 / Math.cos(lat * Math.PI / 180)).toFixed(6)}`);
    const query = new URLSearchParams({ SERVICE: 'WFS', VERSION: '2.0.0', REQUEST: 'GetFeature', RESULTTYPE: 'hits', TYPENAMES: 'CADASTRALPARCELS.PARCELLAIRE_EXPRESS:parcelle', CQL_FILTER: `INTERSECTS(geom,POLYGON((${ring.join()})))` });
    const found = (await fetch('https://data.geopf.fr/wfs/ows?' + query).then(r => r.text())).match(/numberMatched="(\d+)"/);
    if (!found) throw new Error('no count');
    return Number(found[1]);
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
    if (area && button.disabled) return;
    if (!centre) { error.innerText = 'Placez d’abord le centre du projet sur la carte.'; return; }
    button.disabled = true;
    try {
        if (area) await api(`/projects/${area.project.slug}/area`, 'PUT', { mode: area.mode, lat: centre[0], lng: centre[1], radius: form.radius.value });
        else await api('/projects', 'POST', { name: form.elements.name.value, marker: form.marker.value, icon: symbol, lat: centre[0], lng: centre[1], radius: form.radius.value });
        closeForm();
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
