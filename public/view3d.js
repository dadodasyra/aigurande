// 3D view of a project, loaded when it is opened for the first time.
//
// Three levels, so that it opens on every device:
//   full    WebGL, everything                          (what every device starts with)
//   light   WebGL with less detail and memory          (proposed after a crash or when it is slow)
//   simple  no WebGL at all, drawn by view3d-lite.js   (when WebGL is missing, crashes or is too slow)
// The user can also choose one in the account menu.
//
// Files of the project, made by project-data.js: 3d/meta.json, terrain.bin (uint16 heights, row 0 =
// north), satellite.jpg, vectors.json. Local frame: metres east (x), north (y) and up (z) of the centre.
import { ask, toast } from './common.js';
import { icon, placeColor, placeIcon, PLACE_ICONS } from './icons.js';
import { ME, ME_COLOR, NAME, PIN, STEM, arrange, drawMe, drawName, drawPin, meCircle, nameLeft, signAt } from './view3d-labels.js';

const LEVELS = ['full', 'light', 'simple'];
const LEVEL_NAMES = { full: 'complète', light: 'légère', simple: 'simplifiée' };
const VIOLET = [164, 108, 255];
const SKY = 0xc4dcf0;
const SLOW = 70; // milliseconds per picture, about 14 per second

const escapeHtml = v => String(v ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const formatArea = m2 => m2 >= 10000 ? (m2 / 10000).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' ha' : Math.round(m2).toLocaleString('fr-FR') + ' m²';
const formatMetres = v => v.toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' m';
const formatDate = d => { const t = new Date(d); return isNaN(t) ? '' : t.toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' }); };

let view = null;
export function open3D(app) {
    view ??= createView(app);
    view.show();
}
export function close3D() {
    view?.hide();
}

// ---------- the window: controls, level, taps, info box ----------
function createView(app) {
    const phone = matchMedia('(pointer: coarse)').matches || Math.min(innerWidth, innerHeight) < 600;
    const store = {
        get: key => { try { return app.storage.getItem('view3d:' + key); } catch { return null; } },
        set: (key, value) => { try { value === null ? app.storage.removeItem('view3d:' + key) : app.storage.setItem('view3d:' + key, String(value)); } catch { /* storage is full or blocked */ } }
    };
    const opts = { texture: store.get('texture') === 'slope' ? 'slope' : 'sat', exag: Math.min(3, Math.max(1, parseFloat(store.get('exag')) || 1.5)) };
    for (const key of ['trees', 'buildings', 'parcels', 'network', 'userdata']) opts[key] = store.get(key) !== '0';

    const root = document.createElement('div');
    root.id = 'view3d';
    root.hidden = true;
    const check = (key, label) => `<label class="check"><input type="checkbox" data-key="${key}" ${opts[key] ? 'checked' : ''}> ${label}</label>`;
    root.innerHTML = `
        <div class="v3d-stage"></div>
        <div class="v3d-message" role="status" hidden></div>
        <div class="v3d-bar">
            <button type="button" class="btn" data-do="options">${icon('settings')} Options</button>
            <div class="v3d-tools">
                <button type="button" class="btn" data-do="me" aria-label="Ma position" title="Ma position">${icon('locate')} <span class="v3d-word">Ma position</span></button>
                <button type="button" class="btn" data-do="recentre">${icon('recentre')} Recentrer</button>
                <button type="button" class="btn" data-do="zone">${icon('zone')} Dessiner une zone</button>
            </div>
            <button type="button" class="btn" data-do="close">${icon('close')} Fermer la 3D</button>
        </div>
        <section class="v3d-panel" aria-label="Options de la vue 3D" hidden>
            <div class="v3d-head"><h2>Options</h2><button type="button" class="icon-btn" data-do="options" aria-label="Fermer les options">${icon('close')}</button></div>
            <label class="field v3d-ground">Sol
                <select data-key="texture">
                    <option value="sat">Photo aérienne</option>
                    <option value="slope">Photo aérienne et pentes</option>
                </select></label>
            <div class="v3d-checks">
                ${check('trees', 'Arbres')}${check('buildings', 'Bâtiments')}${check('parcels', 'Parcelles')}
                ${check('network', 'Routes, haies et cours d’eau')}${check('userdata', 'Lieux, tracés et zones')}
            </div>
            <label class="field"><span>Relief × <span class="v3d-exag"></span></span>
                <input type="range" min="1" max="3" step="0.1" data-key="exag" value="${opts.exag}"></label>
        </section>
        <p class="v3d-credit"></p>
        <div class="v3d-info" hidden></div>
        <p class="v3d-note" role="status" hidden></p>`;
    document.body.appendChild(root);
    const $ = selector => root.querySelector(selector);
    const stage = $('.v3d-stage'), panel = $('.v3d-panel'), info = $('.v3d-info'), note = $('.v3d-note'), message = $('.v3d-message');

    let level = null, engine = null, world = null, ground = null, camera = null; // camera: kept from one level to the next
    let building = 0, shownBase = '', shownDrawings = '';

    // ---------- opening, and what to do when it fails or is slow ----------
    // Every device starts with the full level: what a browser says of its device is too vague to guess more. When the 3D
    // is slow, stops, or took the page down the last time, the user is asked whether to go one level down.
    const chosen = () => LEVELS.includes(store.get('level')) ? store.get('level') : 'full';
    const below = name => LEVELS[LEVELS.indexOf(name) + 1];
    const goDown = from => [`Passer en qualité ${LEVEL_NAMES[below(from)]}`, () => { store.set('level', below(from)); build(below(from)); }];
    // The level being shown, erased when the 3D is closed or hidden. Still there at the next opening: the page died with it.
    // While it opens it is also in the storage shared by all tabs, in case the whole browser died.
    const OPEN = 'view3d:open:' + location.pathname;
    const mark = (name, opening) => {
        try { if (name) sessionStorage.setItem(OPEN, name); else sessionStorage.removeItem(OPEN); } catch { /* blocked */ }
        store.set('opening', opening ? name : null);
    };
    const died = () => { let open = null; try { open = sessionStorage.getItem(OPEN); } catch { /* blocked */ } return open || store.get('opening'); };
    let offered = false, lostAt = -Infinity, switchedAt = -Infinity; // last time the page went to the background or came back

    async function build(wanted, explanation = '') {
        const ticket = ++building, current = () => ticket === building && !root.hidden;
        dropEngine();
        offered = false;
        say('Chargement de la vue 3D…');
        await wait(30); // let the message appear, the rest is heavy
        try {
            world ??= await loadWorld(app);
        } catch (err) {
            if (!current()) return;
            app.report('3d', `loading the files: ${err?.message || err}`);
            say('Impossible de charger les données de la vue 3D. Vérifiez la connexion, puis réessayez.', [['Réessayer', () => build(wanted, explanation)]]);
            return;
        }
        if (!current()) return;
        level = wanted;
        $('.v3d-credit').textContent = world.meta.source || '';
        mark(level, true);
        let gpu = '';
        try {
            ground = createGround(world, opts, app, level === 'full' ? 2048 : 1024);
            ground.sketch = level !== 'simple';
            await ground.paint(true);
            const parts = {
                stage, level, world, opts, app, ground, camera: camera || defaultCamera(), onGpu: name => { gpu = name; },
                onFail: err => { if (current()) failed(err, gpu); }, onSettled: () => { if (current()) mark(level); }, onSlow: ms => { if (current()) slow(ms, gpu); }
            };
            const create = level === 'simple' ? (await import('./view3d-lite.js')).createSimple : createWebgl;
            const made = await create(parts);
            if (!current()) { made.dispose(); return; }
            engine = made;
            engine.setLabels(labels());
            engine.setMe(localMe());
            engine.start();
            shownBase = baseKey(); shownDrawings = drawingsKey();
            say('');
            if (explanation) tell(explanation);
        } catch (err) {
            if (!current()) return;
            if (!/import|module/i.test(err?.message)) { failed(err, gpu); return; }
            mark(null); // the network, not this device
            app.report('3d', `level ${level}: ${err.message}`);
            say('Impossible de télécharger la vue 3D. Vérifiez la connexion, puis réessayez.', [['Réessayer', () => build(wanted, explanation)]]);
        }
    }

    function slow(ms, gpu) {
        if (offered || !below(level) || store.get('keep') === level) return;
        offered = true;
        app.report('3d', `level ${level}: slow, ${Math.round(ms)} ms per frame (${gpu})`);
        const kept = level;
        tell('La 3D est lente sur cet appareil.', [goDown(level), ['Garder', () => store.set('keep', kept)]]);
    }

    function failed(err, gpu) {
        const again = level, now = performance.now();
        mark(null);
        // Phones take the graphics memory back from a page in the background: nothing is wrong, open it again
        if (err?.contextLost && (document.hidden || now - switchedAt < 5000) && now - lostAt > 20000) {
            lostAt = now;
            whenVisible(() => { if (!root.hidden) build(again); });
            return;
        }
        app.report('3d', `level ${level}: ${err?.message || err}${gpu ? ` (${gpu})` : ''}`);
        dropEngine();
        if (level === 'simple') { say('La vue 3D ne peut pas s’ouvrir sur cet appareil. L’erreur a été transmise.'); return; }
        if (err?.noWebgl) { // only the simple level can work, nothing to choose
            build('simple', store.get('told') ? '' : 'Ce navigateur n’a pas accès à la carte graphique : la 3D s’ouvre en qualité simplifiée.');
            store.set('told', 1);
            return;
        }
        say('La 3D s’est arrêtée.', [goDown(level), ['Réessayer', () => build(again)]]);
    }
    function whenVisible(run) {
        if (!document.hidden) { run(); return; }
        document.addEventListener('visibilitychange', () => whenVisible(run), { once: true });
    }

    function dropEngine() {
        if (engine) { camera = engine.getCamera(); engine.dispose(); }
        engine = ground = null;
        stage.replaceChildren();
        hideInfo();
    }

    // ---------- small messages ----------
    // buttons: [[label, action]], the first one is the recommended one
    function fill(box, text, buttons = []) {
        box.textContent = text;
        box.hidden = !text;
        if (!buttons.length) return;
        const row = document.createElement('div');
        row.className = 'v3d-choices';
        buttons.forEach(([label, run], i) => {
            const button = document.createElement('button');
            button.type = 'button'; button.textContent = label; button.className = i || buttons.length < 2 ? 'btn' : 'btn primary';
            button.onclick = () => { fill(box, ''); run(); };
            row.append(button);
        });
        box.append(row);
    }
    const say = (text, buttons) => { fill(note, ''); fill(message, text, buttons); };
    let noteTimer = 0;
    function tell(text, buttons) { // stays until answered when there is a choice
        clearTimeout(noteTimer);
        fill(note, text, buttons);
        if (!buttons) noteTimer = setTimeout(() => fill(note, ''), 8000);
    }

    // ---------- controls ----------
    const togglePanel = open => {
        panel.hidden = !open;
        root.classList.toggle('panel-open', open);
        if (open) hideInfo();
    };
    const actions = {
        options: () => togglePanel(panel.hidden),
        recentre: () => { if (engine) { engine.setCamera(defaultCamera()); hideInfo(); } },
        me: () => app.findMe(() => {
            if (!engine || root.hidden) return;
            const me = localMe();
            if (!me) { toast('Vous êtes en dehors de la zone de la vue 3D.', 5000); return; }
            const now = engine.getCamera();
            engine.setCamera({ ...now, x: me.x, y: me.y, distance: Math.min(now.distance, 300) });
            hideInfo();
        }),
        zone: () => { hideInfo(); if (phone) togglePanel(false); app.startZone(); },
        close: hide
    };
    root.addEventListener('click', e => actions[e.target.closest('[data-do]')?.dataset.do]?.());
    const showExag = () => { $('.v3d-exag').textContent = opts.exag.toLocaleString('fr-FR', { minimumFractionDigits: 1 }); };
    showExag();
    $('[data-key=texture]').value = opts.texture;
    panel.addEventListener('input', async e => {
        const key = e.target.dataset.key;
        if (!key) return;
        opts[key] = e.target.type === 'checkbox' ? e.target.checked : key === 'exag' ? parseFloat(e.target.value) : e.target.value;
        store.set(key, e.target.type === 'checkbox' ? Number(opts[key]) : opts[key]);
        if (key === 'exag') showExag();
        if (!engine) return;
        if (key === 'exag') engine.update('heights');
        else if (key === 'trees' || key === 'buildings') engine.update('objects');
        else await repaint(key !== 'userdata');
    });
    document.addEventListener('keydown', e => {
        if (e.key !== 'Escape' || root.hidden || app.drawing || document.querySelector('dialog[open]')) return;
        if (!info.hidden) hideInfo(); else hide();
    });

    async function repaint(base) {
        const target = ground;
        await target.paint(base);
        if (engine && target === ground) { engine.update('ground'); engine.setLabels(labels()); }
    }
    const labels = () => {
        const list = [{ x: 0, y: 0, text: app.project.marker || app.project.name, char: app.project.icon, main: true }];
        if (opts.userdata) for (const d of app.drawings()) {
            if (d.kind !== 'place' || !d.points[0]) continue;
            const [x, y] = world.toLocal(...d.points[0]);
            if (world.inSquare(x, y)) list.push({ x, y, text: d.name || '', char: d.icon || '📌', color: placeColor(d), drawing: d });
        }
        return list;
    };

    // Position of the user in local metres, null when it is unknown or outside of the square
    function localMe() {
        if (!app.me) return null;
        const [x, y] = world.toLocal(app.me.lat, app.me.lng);
        return world.inSquare(x, y) ? { x, y, accuracy: app.me.accuracy } : null;
    }
    app.onMe(() => { if (engine) engine.setMe(localMe()); });

    // ---------- what changes on the map while the view is open ----------
    const drawingsKey = () => app.drawings().map(d => [d.id, d.color, d.name, d.icon, d.points].join()).join(';');
    const baseKey = () => [app.slope?.maxDeg, ...world.parcels.filter(p => app.isHighlighted(p.id)).map(p => p.id)].join();
    let refreshing = false;
    app.onChange(() => {
        if (root.hidden || refreshing) return;
        refreshing = true;
        requestAnimationFrame(() => { refreshing = false; refresh(); });
    });
    function refresh() {
        $('.v3d-ground').hidden = !app.slope; // none in this project, or still loading
        const drawing = !!app.drawing;
        if (drawing !== root.classList.contains('drawing')) {
            root.classList.toggle('drawing', drawing);
            if (drawing) hideInfo();
        }
        if (!engine) return;
        const key = baseKey(), base = key !== shownBase;
        shownBase = key;
        const drawings = drawingsKey(), changed = drawings !== shownDrawings;
        shownDrawings = drawings;
        if (base || changed || ground.sketch) repaint(base);
        else engine.update('sketch');
    }

    // ---------- a short tap adds a point to the drawing, or shows what is there ----------
    let down = null, fingers = 0;
    stage.addEventListener('pointerdown', e => {
        fingers++;
        down = fingers === 1 && e.button === 0 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null;
    }, true);
    const lift = e => {
        fingers = Math.max(0, fingers - 1);
        const start = down;
        down = null;
        if (!start || !engine || e.type !== 'pointerup' || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 9 || performance.now() - start.t > 600) return;
        const box = stage.getBoundingClientRect(), hit = engine.pick(e.clientX - box.left, e.clientY - box.top, !!app.drawing);
        if (!app.drawing) { hit ? showInfo(hit) : hideInfo(); return; }
        if (hit) app.addPoint(...world.toLatLng(hit.x, hit.y));
    };
    stage.addEventListener('pointerup', lift, true);
    stage.addEventListener('pointercancel', lift, true);

    let infoActions = [];
    const hideInfo = () => { info.hidden = true; };
    info.addEventListener('click', e => {
        const button = e.target.closest('[data-act]');
        if (button) infoActions[Number(button.dataset.act)]();
    });
    function showInfo(hit) {
        infoActions = [hideInfo];
        const button = (label, action) => { infoActions.push(action); return `<button type="button" class="btn" data-act="${infoActions.length - 1}">${label}</button>`; };
        const leaveFor = action => () => { hide(); action(); };
        const section = (title, lines, source = '', action = '') => `<div class="v3d-section"><h3>${title}</h3>${lines.filter(Boolean).map(l => `<p>${escapeHtml(l)}</p>`).join('')}${source ? `<p class="v3d-source">${escapeHtml(source)}</p>` : ''}${action}</div>`;
        const swatch = color => `<span class="v3d-swatch" style="background:${escapeHtml(color || 'red')}"></span>`;
        const signed = d => [d.author, d.created_at && formatDate(d.created_at)].filter(Boolean).join(', ');
        const openDrawing = d => button('Ouvrir la fiche', leaveFor(() => app.openDrawing(d.id)));
        const { x, y } = hit, sections = [];

        if (hit.label?.main) sections.push(section(`${placeIcon(PLACE_ICONS[app.project.icon] ? app.project.icon : '📌')} ${escapeHtml(app.project.marker || app.project.name)}`, ['Centre du projet']));
        else if (hit.label) { const d = hit.label.drawing; sections.push(section(`${placeIcon(d.icon)} ${escapeHtml(d.name)}`, [d.description], signed(d), openDrawing(d))); }
        if (hit.tree) sections.push(section('Arbre', [`Hauteur ${formatMetres(hit.tree.height)}, largeur ${formatMetres(hit.tree.width)}`], 'Détecté automatiquement (LiDAR HD, IGN)'));
        if (hit.building) {
            const { b, area, eaveRel } = hit.building, known = v => v && !/^Indifférenci/.test(v), count = (v, name) => v > 0 && `${v} ${name}${v > 1 ? 's' : ''}`;
            sections.push(section('Bâtiment', [
                [b.usage, b.nature].filter(known).join(', '),
                `Emprise ${formatArea(area)}`,
                b.h != null || b.zEave != null ? `Hauteur à la gouttière ${formatMetres(eaveRel)}` : '',
                b.zRidge != null && b.zSol != null ? `Hauteur au faîtage ${formatMetres(b.zRidge - b.zSol)}` : '',
                [count(b.etages, 'étage'), count(b.logements, 'logement')].filter(Boolean).join(', ')
            ], b.src === 'bdtopo' ? 'IGN BD TOPO' : 'Cadastre, hauteur estimée'));
        }
        if (opts.userdata) for (const d of app.drawings()) {
            if (d.kind === 'place') continue;
            const line = d.points.map(p => world.toLocal(...p));
            if (d.kind === 'zone' && line.length > 2 && inRing(x, y, line)) {
                sections.push(section(`${swatch(d.color)}${escapeHtml(d.name || 'Zone sans nom')}`, [[d.category, formatArea(ringArea(line))].filter(Boolean).join(', ')], signed(d), openDrawing(d)));
            } else if (d.kind === 'line' && line.some((p, i) => i && segmentDistance(x, y, line[i - 1], p) < Math.max(3, engine.getCamera().distance * 0.007))) {
                const length = line.reduce((sum, p, i) => i ? sum + Math.hypot(p[0] - line[i - 1][0], p[1] - line[i - 1][1]) : 0, 0);
                sections.push(section(`${swatch(d.color)}${escapeHtml(d.name || d.category || 'Tracé')}`, [`Tracé de ${Math.round(length).toLocaleString('fr-FR')} m`], signed(d), openDrawing(d)));
            }
        }
        const parcel = world.parcelAt(x, y);
        if (parcel) sections.push(section(`${app.isHighlighted(parcel.id) ? swatch(`rgb(${VIOLET})`) : ''}Parcelle ${escapeHtml(app.parcelLabel(parcel.id))}`,
            [parcel.area ? formatArea(parcel.area) : ''], '', button('Ouvrir la fiche', leaveFor(() => app.openParcel(parcel.id)))));
        if (world.inSquare(x, y)) {
            const slope = world.slopeAt(x, y), [lat, lng] = world.toLatLng(x, y);
            sections.push(section('Terrain', [`Altitude ${formatMetres(world.meta.zBase + world.groundAt(x, y))}, pente ${Math.round(slope)}° (${Math.round(100 * Math.tan(slope * Math.PI / 180))} %)`], `${lat.toFixed(5)}, ${lng.toFixed(5)}`));
        }
        info.innerHTML = `<button type="button" class="icon-btn v3d-info-close" data-act="0" aria-label="Fermer">${icon('close')}</button>${sections.join('')}`;
        info.hidden = false;
        info.scrollTop = 0;
        if (phone) togglePanel(false);
        info.hidden = false;
    }

    // ---------- show and hide ----------
    const defaultCamera = () => {
        const portrait = stage.clientWidth < stage.clientHeight, [x, z, y] = portrait ? [-120, 700, 520] : [-180, 430, 680], flat = Math.hypot(x, y); // portrait: more from above
        return { x: 0, y: 0, turn: Math.atan2(x, y), tilt: Math.atan2(z, flat), distance: Math.hypot(flat, z) };
    };
    addEventListener('resize', () => { if (engine && !root.hidden) engine.resize(); });
    // Leaving the page or the app is not a crash
    addEventListener('pagehide', () => { if (!root.hidden) mark(null); });
    document.addEventListener('visibilitychange', () => {
        switchedAt = performance.now();
        if (!root.hidden) mark(document.hidden || !engine ? null : level);
    });

    function show() {
        if (!root.hidden) return;
        root.hidden = false;
        document.documentElement.classList.add('v3d-open');
        const wanted = chosen(), dead = died();
        mark(null);
        if (engine && wanted !== level) dropEngine(); // another quality was chosen meanwhile
        refresh();
        if (!engine && dead === wanted && below(dead)) {
            app.report('3d', `the page stopped while showing level ${dead}`);
            say('La dernière fois, la 3D a fait planter la page.', [goDown(dead), ['Réessayer', () => build(wanted)]]);
            return;
        }
        if (!engine) { build(wanted); return; }
        mark(level);
        engine.resize();
        engine.start();
    }
    function hide() {
        if (root.hidden) return;
        root.hidden = true;
        document.documentElement.classList.remove('v3d-open');
        building++;
        fill(note, '');
        hideInfo();
        mark(null);
        if (!engine) return;
        engine.stop();
        if (phone) dropEngine(); // give the memory back
    }
    return { show, hide, state: () => ({ level, engine, world }) };
}
export const debug3D = () => view?.state(); // for the tests

// ---------- geometry helpers ----------
export function inRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}
const inPolygon = (x, y, rings) => inRing(x, y, rings[0]) && !rings.slice(1).some(hole => inRing(x, y, hole));
function segmentDistance(x, y, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2)) : 0;
    return Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y);
}
const ringArea = r => Math.abs(r.reduce((sum, p, i) => { const q = r[(i + 1) % r.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
function bounds(points) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of points) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return [x0, y0, x1, y1];
}

// Smallest rectangle around a building: centre, long axis u, short axis v, half length and half width
function orientedBox(ring) {
    let best = null;
    for (let i = 0; i < ring.length - 1; i++) {
        const angle = Math.atan2(ring[i + 1][1] - ring[i][1], ring[i + 1][0] - ring[i][0]), ux = Math.cos(angle), uy = Math.sin(angle);
        const [a0, b0, a1, b1] = bounds(ring.map(([x, y]) => [x * ux + y * uy, y * ux - x * uy])), area = (a1 - a0) * (b1 - b0);
        if (!best || area < best.area) best = { area, ux, uy, a: (a0 + a1) / 2, b: (b0 + b1) / 2, hl: (a1 - a0) / 2, hw: (b1 - b0) / 2 };
    }
    const { area, ux, uy, a, b, hl, hw } = best, cx = a * ux - b * uy, cy = a * uy + b * ux;
    return hw > hl ? { area, cx, cy, ux: -uy, uy: ux, vx: -ux, vy: -uy, hl: hw, hw: hl } : { area, cx, cy, ux, uy, vx: -uy, vy: ux, hl, hw };
}

// ---------- everything both engines need, in local metres ----------
async function loadWorld(app) {
    const json = path => app.file(path).then(r => r.json());
    const [meta, terrain, photo, vectors] = await Promise.all([json('3d/meta.json'), app.file('3d/terrain.bin').then(r => r.arrayBuffer()),
        app.image('3d/satellite.jpg'), json('3d/vectors.json')]);
    const { half, n, step } = meta, raw = new Uint16Array(terrain), heights = Float32Array.from(raw, v => v / meta.zScale);
    const groundAt = (x, y) => {
        const c = Math.max(0, Math.min(n - 1.001, (x + half) / step)), r = Math.max(0, Math.min(n - 1.001, (half - y) / step));
        const c0 = Math.floor(c), r0 = Math.floor(r), fc = c - c0, fr = r - r0, i = r0 * n + c0;
        return (heights[i] * (1 - fc) + heights[i + 1] * fc) * (1 - fr) + (heights[i + n] * (1 - fc) + heights[i + n + 1] * fc) * fr;
    };
    const toLocal = (lat, lng) => [(lng - meta.lon0) * meta.mLon, (lat - meta.lat0) * meta.mLat];
    const inSquare = (x, y) => Math.abs(x) <= half && Math.abs(y) <= half;

    // The cadastre may cover whole communes: only keep what touches the square
    const parcels = [...app.parcels.values()].flatMap(({ id, area, polygons: onMap }) => {
        const box = bounds(onMap.flatMap(p => p[0]).map(c => toLocal(...c)));
        return box[0] > half || box[1] > half || box[2] < -half || box[3] < -half ? [] : [{ id, area, polygons: onMap.map(p => p.map(ring => ring.map(c => toLocal(...c)))), box }];
    });

    // Eaves height above the lowest ground point (as in BD TOPO), real ridge if known, else a 40° roof
    const buildings = vectors.buildings.filter(b => b.rings[0].length > 3 && b.rings[0].every(p => inSquare(p[0], p[1]))).map(b => {
        const outer = b.rings[0], area = ringArea(outer), levels = outer.map(p => groundAt(p[0], p[1])), box = orientedBox(outer);
        const eaveRel = Math.max(1.8, b.zEave != null && b.zSol != null ? b.zEave - b.zSol : b.h ?? (area < 40 ? 2.6 : 4.5));
        const rise = b.zRidge != null && b.zEave != null ? b.zRidge - b.zEave : b.zRidge != null && b.zSol != null ? b.zRidge - b.zSol - eaveRel : Math.min(box.hw * Math.tan(40 * Math.PI / 180), 6);
        return { b, area, box, eaveRel, rise: Math.max(0, Math.min(rise, 12)), low: Math.min(...levels), high: Math.max(...levels),
            gable: area / box.area >= 0.85 && b.rings.length === 1 }; // about a rectangle: two sides. Otherwise a hipped roof
    });

    let slope = null;
    return {
        meta, half, n, step, heights, photo, vectors, parcels, buildings, groundAt, toLocal, inSquare,
        toLatLng: (x, y) => [meta.lat0 + y / meta.mLat, meta.lon0 + x / meta.mLon],
        parcelAt: (x, y) => parcels.find(p => x >= p.box[0] && x <= p.box[2] && y >= p.box[1] && y <= p.box[3] && p.polygons.some(rings => inPolygon(x, y, rings))),
        slopeAt: (x, y) => Math.atan(Math.hypot(groundAt(x + 2, y) - groundAt(x - 2, y), groundAt(x, y + 2) - groundAt(x, y - 2)) / 4) * 180 / Math.PI,
        // Heights of the foot of the walls and of the eaves, for a given relief exaggeration
        wallsOf: (info, exag) => ({ base: info.low * exag - 0.3, eave: Math.max(info.low * exag + info.eaveRel, info.high * exag + Math.max(2.2, info.eaveRel - (info.high - info.low))) }),
        // Height of the roof above the eaves, or -1 outside of the building
        roofAt: (info, x, y) => {
            const { rings } = info.b, { box, rise } = info;
            if (!inPolygon(x, y, rings)) return -1;
            if (rise < 0.4) return 0.15;
            if (info.gable) return Math.max(0, rise * (1 - Math.abs((x - box.cx) * box.vx + (y - box.cy) * box.vy) / Math.max(0.5, box.hw)));
            let d = Infinity;
            for (const ring of rings) for (let k = 1; k < ring.length; k++) d = Math.min(d, segmentDistance(x, y, ring[k - 1], ring[k]));
            return Math.min(rise, d * Math.max(0.05, rise / Math.max(0.5, box.hw * 0.9)));
        },
        loadSlope: () => slope ??= Promise.all([json('slope.json'), app.image('slope.png')]).catch(err => { slope = null; throw err; })
    };
}

// ---------- the ground picture: photo, slopes, roads, parcels, drawings ----------
function createGround(world, opts, app, size) {
    const { half } = world, K = size / (2 * half), unit = size / 2048, at = (x, y) => [(x + half) * K, (half - y) * K];
    const newCanvas = () => Object.assign(document.createElement('canvas'), { width: size, height: size });
    const base = newCanvas(), canvas = newCanvas(), b = base.getContext('2d'), c = canvas.getContext('2d', { willReadFrequently: size < 2048 });
    const path = (ctx, points, close) => {
        ctx.beginPath();
        points.forEach((p, i) => { const [x, y] = at(p[0], p[1]); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
        if (close) ctx.closePath();
    };
    const stroke = (ctx, color, width) => { ctx.strokeStyle = color; ctx.lineWidth = Math.max(1, width); ctx.stroke(); };

    let slopeLayer = null;
    async function slopes() {
        const { maxDeg, color } = app.slope;
        if (slopeLayer?.maxDeg === maxDeg) return slopeLayer.canvas;
        const [meta, img] = await world.loadSlope(), w = img.naturalWidth, h = img.naturalHeight, layer = Object.assign(document.createElement('canvas'), { width: w, height: h });
        const ctx = layer.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const pixels = ctx.getImageData(0, 0, w, h), o = pixels.data, scale = meta.degScale || 4, radius = Math.min(w, h) / 2, feather = meta.featherPx || 8;
        const colors = Array.from({ length: 256 }, (_, v) => color(v / scale));
        for (let y = 0, j = 0; y < h; y++) for (let x = 0; x < w; x++, j += 4) {
            const rgb = colors[o[j]];
            o[j] = rgb[0]; o[j + 1] = rgb[1]; o[j + 2] = rgb[2];
            o[j + 3] = Math.round(140 * Math.max(0, Math.min(1, (radius - Math.hypot(x + 0.5 - w / 2, y + 0.5 - h / 2)) / feather)));
        }
        ctx.putImageData(pixels, 0, 0);
        slopeLayer = { maxDeg, canvas: layer };
        return layer;
    }

    async function paintBase() {
        b.drawImage(world.photo, 0, 0, size, size);
        if (opts.texture === 'slope' && app.slope) await slopes().then(layer => b.drawImage(layer, 0, 0, size, size), err => app.report('3d', `slopes: ${err?.message || err}`));
        b.lineJoin = b.lineCap = 'round';
        if (opts.network) {
            const { hedges, roads, streams, water } = world.vectors;
            hedges.forEach(l => { path(b, l); stroke(b, 'rgba(30, 70, 25, 0.85)', 1.6 * K); });
            roads.forEach(r => { path(b, r.p); stroke(b, /chemin|sentier|piste/i.test(r.t) ? 'rgba(170, 135, 90, 0.9)' : 'rgba(225, 220, 210, 0.95)', (r.w || 3) * K); });
            streams.forEach(l => { path(b, l); stroke(b, 'rgba(40, 120, 220, 0.95)', 2 * K); });
            b.fillStyle = 'rgba(40, 120, 220, 0.8)';
            water.forEach(rings => { b.beginPath(); rings.forEach(ring => ring.forEach((p, i) => { const [x, y] = at(p[0], p[1]); i ? b.lineTo(x, y) : b.moveTo(x, y); })); b.fill('evenodd'); });
        }
        if (opts.parcels) for (const violet of [false, true]) for (const parcel of world.parcels) { // the violet ones on top
            if (app.isHighlighted(parcel.id) !== violet) continue;
            for (const rings of parcel.polygons) {
                path(b, rings[0], true);
                if (violet) { b.fillStyle = `rgba(${VIOLET}, 0.28)`; b.fill(); }
                stroke(b, violet ? `rgb(${VIOLET})` : 'rgba(80, 150, 255, 0.85)', (violet ? 3 : 1.5) * unit);
            }
        }
    }

    function paintDrawings() {
        c.lineJoin = c.lineCap = 'round';
        const local = d => d.points.map(p => world.toLocal(p[0], p[1]));
        if (opts.userdata) for (const kind of ['zone', 'line']) for (const d of app.drawings()) {
            if (d.kind !== kind || d.points.length < (kind === 'zone' ? 3 : 2)) continue;
            path(c, local(d), kind === 'zone');
            if (kind === 'zone') { c.globalAlpha = 0.3; c.fillStyle = d.color || 'red'; c.fill(); c.globalAlpha = 1; }
            stroke(c, d.color || 'red', (kind === 'zone' ? 3 : 4) * unit);
        }
    }

    // The drawing in progress, for the WebGL levels (the simple one draws it over the picture)
    function paintSketch() {
        const sketch = app.drawing;
        if (!sketch?.points.length) return;
        const points = sketch.points.map(p => world.toLocal(p[0], p[1])), color = sketch.color || 'red', zone = sketch.kind === 'zone' && points.length > 2;
        if (points.length > 1) {
            path(c, points, zone);
            if (zone) { c.globalAlpha = 0.35; c.fillStyle = color; c.fill(); c.globalAlpha = 1; }
            c.setLineDash([10 * unit, 6 * unit]); stroke(c, color, 4 * unit); c.setLineDash([]);
        }
        points.forEach((p, i) => {
            c.beginPath(); c.arc(...at(p[0], p[1]), (i === points.length - 1 ? 9 : 6) * unit, 0, 2 * Math.PI);
            c.fillStyle = '#fff'; c.fill(); stroke(c, color, 3 * unit);
        });
    }

    return {
        size, canvas, sketch: true,
        async paint(withBase) {
            if (withBase) await paintBase();
            c.drawImage(base, 0, 0);
            paintDrawings();
            if (this.sketch) paintSketch();
        }
    };
}

// ---------- WebGL, for the full and light levels ----------
function webglContext(light, onGpu) {
    let reason = '';
    for (const attributes of [{ antialias: !light, alpha: false }, { antialias: false, alpha: false, stencil: false, powerPreference: 'low-power' }]) {
        const canvas = document.createElement('canvas');
        canvas.addEventListener('webglcontextcreationerror', e => { reason = e.statusMessage || reason; });
        const gl = canvas.getContext('webgl2', attributes);
        if (!gl || gl.isContextLost()) continue;
        const names = gl.getExtension('WEBGL_debug_renderer_info');
        onGpu(gl.getParameter(names ? names.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
        return { canvas, gl, antialias: attributes.antialias };
    }
    throw Object.assign(new Error(`no WebGL2 context${reason ? ': ' + reason : ''}`), { noWebgl: true });
}

async function createWebgl({ stage, level, world, opts, ground, camera: startCamera, onGpu, onFail, onSettled, onSlow }) {
    const light = level === 'light', { canvas, gl, antialias } = webglContext(light, onGpu); // before downloading three.js
    const [THREE, { OrbitControls }] = await Promise.all([import('./vendor/three.js'), import('./vendor/OrbitControls.js')]);
    const { half, n, step, heights, groundAt } = world, disposables = [], keep = thing => { disposables.push(thing); return thing; };

    const renderer = new THREE.WebGLRenderer({ canvas, context: gl, antialias });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, light ? 1.5 : 2));
    renderer.debug.onShaderError = (ctx, program) => { failed ||= new Error('shader: ' + (ctx.getProgramInfoLog(program) || 'unknown error').slice(0, 200)); };
    let failed = null, stopped = false;
    canvas.addEventListener('webglcontextlost', e => { e.preventDefault(); if (!stopped) { stopped = true; onFail(Object.assign(new Error('WebGL context lost'), { contextLost: true })); } });
    stage.append(canvas);

    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1, 1, 6000), controls = new OrbitControls(camera, canvas);
    scene.background = new THREE.Color(SKY);
    scene.fog = new THREE.Fog(SKY, 1200, 3000);
    scene.add(new THREE.HemisphereLight(0xeaf4ff, 0x4a4a30, 1.3));
    const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
    sun.position.set(-400, 600, 300);
    scene.add(sun);
    Object.assign(controls, { enableDamping: true, dampingFactor: 0.08, maxPolarAngle: 1.45, minDistance: 15, maxDistance: 2200, screenSpacePanning: false, maxTargetRadius: half * 1.5 });

    // three.js axes: x east, y up, z south
    const texture = keep(new THREE.CanvasTexture(ground.canvas));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = light ? 2 : renderer.capabilities.getMaxAnisotropy();

    // ---------- terrain, with sides so that the square isn't paper-thin ----------
    const every = light ? 2 : 1, nodes = (n - 1) / every + 1, plane = keep(new THREE.PlaneGeometry(2 * half, 2 * half, nodes - 1, nodes - 1));
    plane.rotateX(-Math.PI / 2);
    for (let r = 0, i = 0; r < nodes; r++) for (let c = 0; c < nodes; c++, i++) plane.attributes.position.setY(i, heights[r * every * n + c * every]);
    plane.computeVertexNormals();
    const terrain = new THREE.Mesh(plane, keep(new THREE.MeshLambertMaterial({ map: texture })));
    const sides = keep(new THREE.BufferGeometry()), corners = [], faces = [], last = n - 1;
    for (let i = 0; i <= 4 * last; i++) {
        const k = i % last, [r, c] = i === 4 * last ? [0, 0] : [[0, k], [k, last], [last, last - k], [last - k, 0]][Math.floor(i / last)], x = -half + c * step, z = -half + r * step;
        corners.push(x, heights[r * n + c], z, x, -20, z);
        if (i) faces.push(2 * i - 2, 2 * i - 1, 2 * i, 2 * i - 1, 2 * i + 1, 2 * i);
    }
    sides.setAttribute('position', new THREE.Float32BufferAttribute(corners, 3));
    sides.setIndex(faces);
    sides.computeVertexNormals();
    const skirt = new THREE.Mesh(sides, keep(new THREE.MeshLambertMaterial({ color: 0x8a7a62, side: THREE.DoubleSide })));
    scene.add(terrain, skirt);

    // ---------- buildings: one mesh for all the walls, one for all the roofs ----------
    const solid = color => { const mesh = new THREE.Mesh(new THREE.BufferGeometry(), keep(new THREE.MeshLambertMaterial({ color, flatShading: true, side: THREE.DoubleSide }))); scene.add(mesh); return mesh; };
    const walls = solid(0xece3d3), roofs = solid(0x9e4a30);
    function fillMesh(mesh, make) {
        const points = [], starts = [];
        for (const info of world.buildings) {
            starts.push(points.length / 9);
            for (const [x, y, z] of make(info)) points.push(x, z, -y);
        }
        mesh.geometry.dispose();
        mesh.geometry = new THREE.BufferGeometry();
        mesh.geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
        mesh.geometry.computeVertexNormals();
        mesh.userData.starts = starts; // first triangle of each building
    }
    let roofShape = null; // heights above the eaves. They don't depend on the relief: roofs are made once, then only raised
    function buildBuildings() {
        fillMesh(walls, info => wallTriangles(info, world.wallsOf(info, opts.exag)));
        if (!roofShape) {
            fillMesh(roofs, info => roofTriangles(info, { eave: 0 }));
            roofShape = Float32Array.from({ length: roofs.geometry.attributes.position.count }, (_, v) => roofs.geometry.attributes.position.getY(v));
        }
        const { position } = roofs.geometry.attributes, { starts } = roofs.userData;
        world.buildings.forEach((info, i) => {
            const { eave } = world.wallsOf(info, opts.exag), end = 3 * (starts[i + 1] ?? position.count / 3);
            for (let v = 3 * starts[i]; v < end; v++) position.setY(v, roofShape[v] + eave);
        });
        position.needsUpdate = true;
        roofs.geometry.computeBoundingSphere();
    }
    function wallTriangles(info, { base, eave }) {
        const out = [], quad = (a, b, z0a, z0b, z1a, z1b) => out.push([...a, z0a], [...b, z0b], [...b, z1b], [...a, z0a], [...b, z1b], [...a, z1a]);
        for (const ring of info.b.rings) for (let i = 1; i < ring.length; i++) quad(ring[i - 1].slice(0, 2), ring[i].slice(0, 2), base, base, eave, eave);
        if (info.gable && info.rise >= 0.4) { // the triangles under a two-sided roof
            const { cx, cy, ux, uy, vx, vy, hl, hw } = info.box, at = (a, b, z) => [cx + a * ux + b * vx, cy + a * uy + b * vy, z];
            for (const a of [-hl, hl]) out.push(at(a, -hw, eave), at(a, hw, eave), at(a, 0, eave + info.rise));
        }
        return out;
    }
    function roofTriangles(info, { eave }) {
        const out = [], { cx, cy, ux, uy, vx, vy, hl, hw } = info.box, at = (a, b, z) => [cx + a * ux + b * vx, cy + a * uy + b * vy, z];
        if (info.gable && info.rise >= 0.4) {
            const over = 0.4, L = hl + over, W = hw + over, low = eave - over * info.rise / Math.max(0.5, hw), top = eave + info.rise;
            for (const b of [-W, W]) out.push(at(-L, b, low), at(L, b, low), at(L, 0, top), at(-L, b, low), at(L, 0, top), at(-L, 0, top));
            return out;
        }
        // Any other shape: a grid that follows roofAt, coarser for big buildings
        const cell = Math.max(light ? 0.8 : 0.35, Math.sqrt(4 * hl * hw / (light ? 400 : 3000))), nu = Math.ceil(2 * hl / cell) + 1, nv = Math.ceil(2 * hw / cell) + 1, grid = [];
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
            const [x, y] = at(-hl + i * cell, -hw + j * cell, 0), z = world.roofAt(info, x, y);
            grid.push(z < 0 ? null : [x, y, eave + z]);
        }
        // Neighbours in the same plane make a single piece: the same roof with far fewer triangles
        const flat = k => [k, k + 1, k + nu, k + nu + 1].every(m => grid[m]) && Math.abs(grid[k][2] - grid[k + 1][2] - grid[k + nu][2] + grid[k + nu + 1][2]) < 1e-6;
        const slopeAt = k => grid[k + 1][2] - grid[k][2];
        for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
            const k = j * nu + i;
            let to = k + 1;
            if (flat(k)) while (i < nu - 2 && flat(to) && Math.abs(slopeAt(to) - slopeAt(k)) < 1e-6) { to++; i++; }
            const square = [grid[k], grid[to], grid[to + nu], grid[k + nu]], known = square.filter(Boolean);
            if (known.length === 4) out.push(square[0], square[1], square[2], square[0], square[2], square[3]);
            else if (known.length === 3) out.push(...known);
        }
        return out;
    }
    const buildingOf = (mesh, triangle) => { const { starts } = mesh.userData; let i = starts.length - 1; while (i > 0 && starts[i] > triangle) i--; return world.buildings[i]; };

    // ---------- trees ----------
    const T = world.vectors.trees, order = Array.from({ length: T.length / 4 }, (_, i) => i);
    if (light && order.length > 6000) { order.sort((a, b) => Math.hypot(T[4 * a], T[4 * a + 1]) - Math.hypot(T[4 * b], T[4 * b + 1])); order.length = 6000; }
    const crownModel = [keep(new THREE.IcosahedronGeometry(1, light ? 0 : 1)), keep(new THREE.MeshLambertMaterial({ color: 0xffffff }))], tint = new THREE.Color();
    const trunkModel = light ? null : [keep(new THREE.CylinderGeometry(0.6, 1, 1, 5).translate(0, 0.5, 0)), keep(new THREE.MeshLambertMaterial({ color: 0x5b4330 }))];
    // In squares of 250 m: three.js leaves out those that are off the screen
    const squares = new Map();
    for (const t of order) {
        const key = Math.floor(T[4 * t] / 250) + ' ' + Math.floor(T[4 * t + 1] / 250);
        if (squares.has(key)) squares.get(key).push(t); else squares.set(key, [t]);
    }
    const woods = [...squares.values()].map(trees => {
        const crowns = keep(new THREE.InstancedMesh(...crownModel, trees.length)), trunks = trunkModel && keep(new THREE.InstancedMesh(...trunkModel, trees.length));
        trees.forEach((t, i) => crowns.setColorAt(i, tint.setHSL(...treeColor(t, T[4 * t + 2]))));
        const meshes = [crowns, trunks].filter(Boolean);
        for (const mesh of meshes) { mesh.userData.trees = trees; scene.add(mesh); }
        return { trees, crowns, trunks, meshes };
    }), treeMeshes = woods.flatMap(w => w.meshes);
    function placeTrees() {
        const m = new THREE.Matrix4();
        for (const { trees, crowns, trunks } of woods) trees.forEach((t, i) => {
            const x = T[4 * t], y = T[4 * t + 1], h = T[4 * t + 2], r = Math.max(1, T[4 * t + 3] / 2), g = groundAt(x, y) * opts.exag;
            const crown = light ? h * 0.92 : Math.max(2, Math.min(h * 0.6, h - 1.5)), trunk = Math.max(0.15, Math.min(0.5, h / 50)); // without trunks, the crowns go down to the ground
            crowns.setMatrixAt(i, m.makeScale(r, crown / 2, r).setPosition(x, g + h - crown / 2, -y));
            trunks?.setMatrixAt(i, m.makeScale(trunk, h - crown * 0.7 + 0.3, trunk).setPosition(x, g - 0.3, -y));
        });
        for (const mesh of treeMeshes) { mesh.instanceMatrix.needsUpdate = true; mesh.computeBoundingSphere(); }
    }

    // ---------- labels ----------
    const signs = new THREE.Group(), stem = keep(new THREE.LineBasicMaterial({ color: 0x1b211e })), stick = keep(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]));
    scene.add(signs);
    const clearSigns = () => { signs.children.forEach(o => { if (o.isSprite) { o.material.map.dispose(); o.material.dispose(); } }); signs.clear(); places = []; };
    let places = []; // see view3d-labels.js
    function picture(canvas) {
        const map = new THREE.CanvasTexture(canvas);
        map.colorSpace = THREE.SRGBColorSpace;
        return new THREE.Sprite(new THREE.SpriteMaterial({ map, depthTest: false, fog: false }));
    }
    // ---------- position of the user, over everything else so that trees and roofs don't hide it ----------
    let me = null;
    const dot = picture(drawMe()), circle = new THREE.LineLoop(keep(new THREE.BufferGeometry()), keep(new THREE.LineBasicMaterial({ color: ME_COLOR, depthTest: false, transparent: true, fog: false })));
    keep(dot.material.map); keep(dot.material);
    dot.renderOrder = 9; circle.renderOrder = 8;
    circle.geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(3 * 97), 3)); // the points of meCircle
    circle.frustumCulled = false;
    dot.visible = circle.visible = false;
    scene.add(circle, dot);
    function placeMe() {
        dot.visible = circle.visible = !!me;
        if (!me) return;
        dot.position.set(me.x, groundAt(me.x, me.y) * opts.exag, -me.y);
        const { position } = circle.geometry.attributes;
        meCircle(me, half).forEach(([x, y], i) => position.setXYZ(i, x, groundAt(x, y) * opts.exag, -y));
        position.needsUpdate = true;
    }
    const spot = new THREE.Vector3();
    function placeSigns() { // always the same size on screen, whatever the distance
        const w = stage.clientWidth || 1, h = stage.clientHeight || 1, perPixel = 2 * Math.tan(camera.fov * Math.PI / 360) / h;
        camera.updateMatrixWorld();
        for (const p of places) {
            const g = groundAt(p.label.x, p.label.y) * opts.exag;
            spot.set(p.label.x, g, -p.label.y).applyMatrix4(camera.matrixWorldInverse);
            p.depth = -spot.z;
            const pixel = p.depth * perPixel, lift = STEM * pixel;
            p.line.position.set(p.label.x, g, -p.label.y);
            p.line.scale.set(1, lift, 1);
            for (const sprite of [p.pin, p.name]) sprite.position.set(p.label.x, g + lift, -p.label.y);
            p.pin.scale.set(PIN * pixel, PIN * pixel, 1);
            p.name.scale.set(p.width * pixel, NAME * pixel, 1);
            spot.copy(p.pin.position).project(camera);
            p.x = (spot.x + 1) / 2 * w;
            p.y = (1 - spot.y) / 2 * h - PIN / 2;
            p.seen = p.depth > 1 && Math.abs(spot.x) < 1.1 && Math.abs(spot.y) < 1.1;
        }
        if (me) {
            const pixel = -spot.copy(dot.position).applyMatrix4(camera.matrixWorldInverse).z * perPixel;
            dot.scale.set(ME * pixel, ME * pixel, 1);
        }
        arrange(places);
        for (const p of places) { p.pin.visible = p.line.visible = p.seen; p.name.visible = p.seen && !!p.named; if (p.width) p.name.center.set((p.x - nameLeft(p)) / p.width, 0.5 - PIN / 2 / NAME); }
    }

    // ---------- drawing: only when something moved ----------
    // The controls move the camera from their own events too (wheel, two fingers), so `controls.update()` alone doesn't tell
    let turned = false;
    controls.addEventListener('change', () => { turned = true; });
    let running = false, dirty = true, settledOnce = false, skip = 3, frames = [], previous = 0;
    function frame(now) {
        if (!running) return;
        requestAnimationFrame(frame);
        controls.update();
        const moved = turned;
        turned = false;
        // Time between two pictures, during the first two seconds (drawing all the time) then whenever the view moves
        if (previous && now - previous < 5000 && --skip < 0) frames.push(now - previous); // not the very first pictures, always slow
        previous = moved || !settledOnce ? now : 0;
        if (frames.length > 4 && frames.reduce((sum, ms) => sum + ms, 0) > 2000) {
            const middle = frames.sort((a, b) => a - b)[frames.length >> 1];
            frames = [];
            if (!settledOnce) { settledOnce = true; dirty = true; onSettled(); }
            if (middle > SLOW) onSlow(middle);
            if (!running) return;
        }
        if (moved) {
            const floor = groundAt(camera.position.x, -camera.position.z) * opts.exag + 5;
            if (camera.position.y < floor) camera.position.y = floor;
            placeSigns();
        }
        if (!moved && !dirty && settledOnce) return;
        dirty = false;
        renderer.render(scene, camera);
        if (!failed && !settledOnce && gl.getError() === gl.OUT_OF_MEMORY) failed = new Error('out of graphics memory');
        if (failed) { running = false; onFail(failed); }
    }
    const resize = () => {
        const w = stage.clientWidth || 1, h = stage.clientHeight || 1;
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        placeSigns();
        dirty = true;
    };
    const setCamera = c => {
        const flat = c.distance * Math.cos(c.tilt);
        controls.target.set(c.x, groundAt(c.x, c.y) * opts.exag, -c.y);
        camera.position.set(c.x + flat * Math.sin(c.turn), controls.target.y + c.distance * Math.sin(c.tilt), -c.y + flat * Math.cos(c.turn));
        controls.update();
        placeSigns();
        dirty = true;
    };
    let exag = opts.exag;
    const engine = {
        start() { if (running) return; running = true; dirty = true; previous = 0; requestAnimationFrame(frame); },
        stop() { running = false; },
        resize, setCamera,
        getCamera() {
            const d = camera.position.clone().sub(controls.target);
            return { x: controls.target.x, y: -controls.target.z, turn: Math.atan2(d.x, d.z), tilt: Math.asin(d.y / d.length()), distance: d.length() };
        },
        setLabels(list) {
            const before = new Map(places.map(p => [p.label.drawing?.id, p.named]));
            clearSigns();
            places = list.map(label => {
                const { canvas: image, width } = drawName(label), pin = picture(drawPin(label)), name = picture(image), line = new THREE.Line(stick, stem);
                pin.center.set(0.5, 0);
                pin.renderOrder = label.main ? 12 : 11;
                name.renderOrder = 10;
                signs.add(line, pin, name);
                return { label, main: label.main, width: label.text ? width : 0, named: before.get(label.drawing?.id), pin, name, line };
            });
            placeSigns();
            dirty = true;
        },
        setMe(position) { me = position; placeMe(); placeSigns(); dirty = true; },
        update(what) {
            if (what === 'ground') texture.needsUpdate = true;
            if (what === 'heights') {
                terrain.scale.y = skirt.scale.y = opts.exag;
                buildBuildings();
                placeTrees();
                controls.target.y *= opts.exag / exag; // stay at the same place above the ground
                camera.position.y *= opts.exag / exag;
                exag = opts.exag;
                placeMe();
                placeSigns();
            }
            walls.visible = roofs.visible = opts.buildings;
            for (const mesh of treeMeshes) mesh.visible = opts.trees;
            dirty = true;
        },
        pick(px, py, groundOnly) {
            const ray = new THREE.Raycaster();
            ray.setFromCamera(new THREE.Vector2(px / stage.clientWidth * 2 - 1, 1 - py / stage.clientHeight * 2), camera);
            const sign = !groundOnly && signAt(places, px, py);
            if (sign) return { x: sign.label.x, y: sign.label.y, label: sign.label };
            const hit = ray.intersectObjects(groundOnly ? [terrain] : [terrain, ...(opts.buildings ? [walls, roofs] : []), ...(opts.trees ? treeMeshes : [])], false)[0];
            if (!hit) return null;
            if (hit.object.userData.trees) { const t = 4 * hit.object.userData.trees[hit.instanceId]; return { x: T[t], y: T[t + 1], tree: { height: T[t + 2], width: T[t + 3] } }; }
            return { x: hit.point.x, y: -hit.point.z, building: hit.object === walls || hit.object === roofs ? buildingOf(hit.object, hit.faceIndex) : null };
        },
        dispose() {
            running = false;
            stopped = true;
            clearSigns();
            walls.geometry.dispose(); roofs.geometry.dispose();
            disposables.forEach(d => d.dispose());
            controls.dispose();
            renderer.dispose();
            gl.getExtension('WEBGL_lose_context')?.loseContext(); // don't wait for the garbage collector
            canvas.remove();
        }
    };
    engine.update('heights');
    resize();
    setCamera(startCamera);
    renderer.compile(scene, camera);
    if (failed) { engine.dispose(); throw failed; }
    return engine;
}

// Hue, saturation and lightness of a tree: bigger ones are darker, and no two are quite the same
export function treeColor(index, height) {
    const k = Math.min(1, Math.max(0, (height - 5) / 25));
    return [0.27 + 0.05 * Math.sin(index * 12.9898), 0.33 + 0.07 * k, 0.29 - 0.1 * k + 0.04 * Math.sin(index * 78.233)];
}

// ---------- quality, chosen from the account menu ----------
export async function chooseQuality(storage) {
    const now = storage.getItem('view3d:level') || 'full';
    await ask({
        title: 'Qualité de la 3D', submit: 'Enregistrer',
        html: [['full', 'Complète'], ['light', 'Légère, si la 3D est lente'], ['simple', 'Simplifiée, si rien d’autre ne marche']]
            .map(([value, label]) => `<label class="check"><input type="radio" name="quality" value="${value}" ${value === now ? 'checked' : ''}> ${label}</label>`).join(''),
        onSubmit: form => {
            const { value } = form.elements.quality;
            storage.setItem('view3d:level', value);
            storage.setItem('view3d:keep', value); // chosen on purpose: don't propose another one
            toast('La 3D s’ouvrira dans cette qualité sur cet appareil.');
        }
    });
}
