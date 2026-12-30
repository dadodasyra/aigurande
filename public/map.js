// Entry point of a map page: loads the project, then connects the map, the panels, the table and the 3D view
import { icon } from './icons.js';
import { api, apiFetch, apiImage, esc, keepForLater, openAccountMenu, openLogin, projectStorage, session, toast } from './common.js';
import * as store from './store.js';
import * as view from './mapview.js';
import * as panels from './panels.js';
import { addPoint, getDrawing, onDraw, setupDrawing } from './draw.js';
import { closeTable, openTable, setProject, tableOpen } from './table.js';

const byId = id => document.getElementById(id);
const overlay = byId('overlay');
let project = null;

byId('account-btn').innerHTML = `${icon('user')}<span class="who">${esc(session.username)}</span>`;
byId('account-btn').onclick = e => openAccountMenu(e.currentTarget, [{ icon: 'cube', label: 'Qualité de la 3D', run: async () => (await import('./view3d.js')).chooseQuality(projectStorage) }]);
document.querySelector('.back').innerHTML = `${icon('back')}<span>Projets</span>`;

function say(message, { wait = false, retry = false } = {}) {
    overlay.hidden = false;
    overlay.innerHTML = `${wait ? '<div class="spinner"></div>' : ''}<p>${esc(message)}</p>${retry ? '<button class="btn primary">Réessayer</button>' : ''}<a href="../">Tous les projets</a>`;
    if (retry) overlay.querySelector('button').onclick = () => location.reload();
}

async function load() {
    if (!session.token) { overlay.hidden = true; openLogin(); return; }
    byId('account-btn').hidden = false;
    const query = new URLSearchParams(location.search), wanted = Number(query.get('scenario'));
    // Everything is asked for at once. A failure is dealt with where the answer is needed
    const ahead = promise => { promise.catch(() => {}); return promise; };
    const me = ahead(api('/me')), started = ahead(store.start(wanted));
    let cadastre = ahead(api('/data/cadastre.json'));
    try {
        while (true) { // a new project may still be downloading its map
            project = await api('/project');
            document.title = project.name;
            byId('project-name').innerText = project.name;
            if (project.status !== 'building') break;
            say(`Préparation de la carte. ${project.statusDetail}`, { wait: true });
            await new Promise(resolve => setTimeout(resolve, 2000));
            cadastre = null; // it was not there yet
        }
        if (!project.layers.cadastre) { say(`La carte n’a pas pu être préparée : ${project.statusDetail}`); return; }
        panels.setMe(await me);
        setProject(project);
        setupDrawing(view.setupMap(project));
        view.onPick((kind, id) => {
            if (panels.openName() === 'form') return; // don't lose what is being typed
            if (kind === 'parcel') panels.showParcel(id); else panels.showDrawing(id);
        });
        setupButtons();
        await Promise.all([view.loadParcels(cadastre || api('/data/cadastre.json')), started]);
        store.onChange(render);
        render(store.state);
        overlay.hidden = true;
        openLink(query);
        if (project.layers.slope) view.loadSlopes().catch(() => toast('Les pentes n’ont pas pu être chargées.'));
        const { slope, terrain } = project.layers;
        keepForLater(['/project', '/me', '/data/cadastre.json', ...(slope ? ['/data/slope.json', '/data/slope.png'] : []),
            ...(terrain ? ['meta.json', 'terrain.bin', 'satellite.jpg', 'vectors.json'].map(file => '/data/3d/' + file) : [])]).catch(() => {});
    } catch (err) {
        if (err.status === 401) overlay.hidden = true; // the login form is shown
        else if (err.status) say(err.message);
        else { console.error(err); say('La carte n’a pas pu être chargée. Vérifiez la connexion à internet.', { retry: true }); }
    }
}

function render(state) {
    view.renderDrawings(state);
    byId('scenario-btn').hidden = false;
    byId('scenario-btn').innerHTML = `${icon('scenario')}<span class="what">Scénario :</span><strong>${esc(store.scenarioName(state.scenario))}</strong>${icon('down')}`;
    byId('pending').hidden = !state.offline && state.pending < 2;
    byId('pending').innerHTML = icon('offline') + (state.offline ? 'Hors connexion' + (state.pending ? ` · ${state.pending} à envoyer` : '') : `${state.pending} à envoyer`);
}

// Links shared from a panel, and those of the former separate sites
function openLink(query) {
    const id = query.get('shareId'), type = query.get('shareType');
    const parcel = query.get('parcelle') || (type === 'parcel' ? id : null);
    const old = type && type !== 'parcel' ? store.state.drawings.find(d => d.oldRef === `${type === 'zone' ? 'surface' : type}:${id}`) : null;
    const element = Number(query.get('element')) || old?.id;
    if (query.has('hidden')) {
        const names = query.get('hidden').split(',').map(decodeURIComponent);
        for (const d of store.state.drawings) if (names.includes(d.category)) view.setGroupHidden(view.groupOf(d), true);
        view.renderDrawings(store.state);
    }
    if (query.get('parcels') === '1') view.setParcelsVisible(false);
    if (parcel) panels.showParcel(parcel, true);
    else if (element) panels.showDrawing(element, true);
    else if (type) toast('L’élément de ce lien n’existe plus.');
    if (location.search) history.replaceState(null, '', location.pathname);
}

// ---------- navigation ----------
const VIEWS = [['layers', 'layers', 'Couches'], ['add', 'add', 'Ajouter'], ['table', 'table', 'Tableau'], ['3d', 'cube', 'Vue 3D']];
function mark() {
    const now = tableOpen() ? 'table' : panels.openName();
    byId('rail').querySelectorAll('button').forEach(b => b.setAttribute('aria-pressed', b.dataset.view === now));
}
function setupButtons() {
    byId('rail').innerHTML = VIEWS.filter(([name]) => name !== '3d' || project.layers.terrain).map(([name, symbol, label]) => `<button data-view="${name}" aria-pressed="false">${icon(symbol)}${label}</button>`).join('');
    const free = () => { // nothing half-done on screen
        if (!getDrawing() && panels.openName() !== 'form') return true;
        toast(getDrawing() ? 'Terminez ou abandonnez d’abord le dessin.' : 'Enregistrez ou annulez d’abord.');
        return false;
    };
    byId('rail').onclick = e => {
        const name = e.target.closest('button')?.dataset.view, now = tableOpen() ? 'table' : panels.openName();
        if (!name || !store.state || !free()) return;
        if (tableOpen()) closeTable();
        if (name === '3d') { show3D(); }
        else if (name === now) panels.close();
        else if (name === 'table') { panels.close(); openTable(); }
        else if (name === 'layers') panels.openLayers();
        else panels.openAdd();
        mark();
    };
    byId('scenario-btn').onclick = () => {
        if (!free()) return;
        if (panels.openName() === 'scenarios') panels.close(); else { closeTable(); panels.openScenarios(); }
    };
    panels.onPanel(mark);
    byId('table-view').addEventListener('leave', () => { closeTable(); mark(); });
    byId('zoom-in').innerHTML = icon('zoomIn');
    byId('zoom-out').innerHTML = icon('zoomOut');
    byId('zoom-in').onclick = () => view.zoomBy(1);
    byId('zoom-out').onclick = () => view.zoomBy(-1);
    byId('recentre-btn').innerHTML = icon('recentre');
    byId('recentre-btn').onclick = view.recentre;
    view.setupLocation(byId('locate-btn'));
    new ResizeObserver(() => view.map.invalidateSize()).observe(byId('stage'));
}

// ---------- 3D ----------
let module3D = null;
const report = (kind, detail) => { apiFetch('/report', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ kind, detail }) }).catch(() => {}); };
async function show3D() {
    panels.close();
    try {
        module3D ??= await import('./view3d.js');
        await module3D.open3D(app3D);
    } catch (err) {
        report('3d', 'module: ' + (err?.message || err));
        toast('La vue 3D n’a pas pu s’ouvrir. Vérifiez la connexion à internet et réessayez.', 5000);
    }
}
const app3D = {
    get project() { return project; },
    file: async path => { const res = await apiFetch('/data/' + path); if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`); return res; },
    image: path => apiImage('/data/' + path),
    parcels: view.parcels,
    storage: projectStorage,
    drawings: () => store.state.drawings.filter(view.isVisible),
    isHighlighted: id => store.state.highlighted.has(id),
    parcelLabel: view.parcelLabel,
    openParcel: id => panels.showParcel(id, true),
    openDrawing: id => panels.showDrawing(id, true),
    get drawing() { return getDrawing(); },
    addPoint,
    startZone: () => panels.add('zone', () => module3D.close3D()),
    onChange: fn => { const stops = [store.onChange(fn), onDraw(fn)]; return () => stops.forEach(stop => stop()); },
    get slope() { return view.slope; },
    get me() { return view.me; },
    findMe: view.findMe,
    onMe: view.onMe,
    report
};

load();
