// Vue 3D d'un projet (three.js), chargée à la demande depuis app.js.
// Données préparées par project-data.js (ou, pour Heissenstein, par scripts/topoexport) :
//   data/<projet>/3d/meta.json, terrain.bin (hauteurs uint16), satellite.jpg, vectors.json
// + données de l'application : cadastre, parcelles en violet, pentes, lieux-dits, tracés, zones.
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const DIR = '/api/data/3d/';
const TEX = 2048;

const store = {
    get(k, d) { try { const v = appStorage.getItem('view3d:' + k); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { appStorage.setItem('view3d:' + k, String(v)); } catch (e) {} }
};

let S = null; // singleton state

export async function open3D() {
    document.body.classList.add('v3d-open');
    if (S) { S.root.classList.add('open'); S.start(); return; }
    const root = document.createElement('div');
    root.id = 'view3d';
    root.className = 'open';
    root.innerHTML = `
        <div class="v3d-loading">Chargement de la vue 3D…</div>
        <button class="v3d-close" title="Fermer">✕</button>
        <button class="v3d-toggle" title="Options">⚙️</button>
        <div class="v3d-info hidden"></div>
        <div class="v3d-panel">
            <div class="v3d-title">Vue 3D</div>
            <label>Sol
                <select data-k="texture">
                    <option value="sat">Satellite</option>
                    <option value="slope">Satellite + pentes</option>
                </select>
            </label>
            <label class="v3d-check"><input type="checkbox" data-k="trees"> Arbres (LiDAR)</label>
            <label class="v3d-check"><input type="checkbox" data-k="buildings"> Bâtiments</label>
            <label class="v3d-check"><input type="checkbox" data-k="parcels"> Parcelles</label>
            <label class="v3d-check"><input type="checkbox" data-k="network"> Routes, haies, cours d'eau</label>
            <label class="v3d-check"><input type="checkbox" data-k="userdata"> Lieux, tracés et zones</label>
            <label>Relief ×<b class="v3d-exag-val"></b>
                <input type="range" min="1" max="3" step="0.1" data-k="exag">
            </label>
            <button class="btn btn-small v3d-recenter">Recentrer</button>
            <div class="v3d-zone">
                <button class="btn btn-small v3d-zone-btn">📐 Dessiner une zone</button>
                <div class="v3d-help">Touchez le terrain pour placer les points, puis « Enregistrer » dans le panneau Dessin de zone.</div>
            </div>
            <div class="v3d-help">Touchez un élément (bâtiment, arbre, zone, parcelle…) pour afficher ses infos.</div>
            <div class="v3d-help">1 doigt / clic : tourner · 2 doigts / molette : zoom · clic droit / 2 doigts : déplacer</div>
            <div class="v3d-credit"></div>
        </div>`;
    document.body.appendChild(root);
    const loading = root.querySelector('.v3d-loading');
    root.querySelector('.v3d-close').onclick = () => { root.classList.remove('open'); document.body.classList.remove('v3d-open'); if (S) S.stop(); };
    root.querySelector('.v3d-toggle').onclick = () => root.classList.toggle('panel-open');
    if (window.innerWidth > 768) root.classList.add('panel-open');
    try {
        S = await build(root);
        loading.remove();
        S.start();
    } catch (err) {
        console.error('3D view error', err);
        loading.textContent = 'Impossible de charger la vue 3D : ' + err.message;
    }
}

const getFile = path => window.apiFetch(path).then(r => { if (!r.ok) throw new Error(path + ' ' + r.status); return r; });
const getAPI = path => getFile(path).then(r => r.json());
const optional = p => p.catch(() => null);

async function build(root) {
    let [meta, terrainBuf, sat, vec, cadastre, slopeMeta, slopeImg, lieux, lines, surfaces] = await Promise.all([
        getAPI(DIR + 'meta.json'),
        getFile(DIR + 'terrain.bin').then(r => r.arrayBuffer()),
        window.apiImage(DIR + 'satellite.jpg'),
        getAPI(DIR + 'vectors.json'),
        optional(getAPI('/api/data/cadastre.json')),
        optional(getAPI('/api/data/slope.json')),
        optional(window.apiImage('/api/data/slope.png')),
        optional(getAPI('/api/lieux')),
        optional(getAPI('/api/lines')),
        optional(getAPI('/api/surfaces')),
    ]);

    root.querySelector('.v3d-credit').textContent = meta.source || '';
    const { half, n, step } = meta;
    const raw = new Uint16Array(terrainBuf);
    const H = new Float32Array(n * n);
    for (let i = 0; i < raw.length; i++) H[i] = raw[i] / meta.zScale;
    const groundAt = (x, y) => {
        const c = Math.max(0, Math.min(n - 1.001, (x + half) / step));
        const r = Math.max(0, Math.min(n - 1.001, (half - y) / step));
        const c0 = Math.floor(c), r0 = Math.floor(r), fc = c - c0, fr = r - r0;
        const i = r0 * n + c0;
        return (H[i] * (1 - fc) + H[i + 1] * fc) * (1 - fr) + (H[i + n] * (1 - fc) + H[i + n + 1] * fc) * fr;
    };
    const toLocal = (lat, lng) => [(lng - meta.lon0) * meta.mLon, (lat - meta.lat0) * meta.mLat];
    const inSquare = (x, y) => Math.abs(x) <= half && Math.abs(y) <= half;
    // le cadastre peut couvrir des communes entières : ne garder que ce qui touche le carré
    if (cadastre) cadastre.features = cadastre.features.filter(f => {
        const c = f.geometry.coordinates.flat(f.geometry.type === 'Polygon' ? 1 : 2).map(p => toLocal(p[1], p[0]));
        const xs = c.map(p => p[0]), ys = c.map(p => p[1]);
        return Math.min(...xs) <= half && Math.max(...xs) >= -half && Math.min(...ys) <= half && Math.max(...ys) >= -half;
    });

    // ---------- settings ----------
    const opts = {
        texture: store.get('texture', 'sat'),
        trees: store.get('trees', '1') === '1',
        buildings: store.get('buildings', '1') === '1',
        parcels: store.get('parcels', '1') === '1',
        network: store.get('network', '1') === '1',
        userdata: store.get('userdata', '1') === '1',
        exag: Math.min(3, Math.max(1, parseFloat(store.get('exag', '1.5')) || 1.5)),
    };

    // ---------- renderer / scene ----------
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
    root.prepend(renderer.domElement);

    const scene = new THREE.Scene();
    const sky = new THREE.Color(0xc4dcf0);
    scene.background = sky;
    scene.fog = new THREE.Fog(sky, 1200, 3000);
    scene.add(new THREE.HemisphereLight(0xeaf4ff, 0x4a4a30, 1.3));
    const sun = new THREE.DirectionalLight(0xfff4e0, 2.2);
    sun.position.set(-400, 600, 300);
    scene.add(sun);

    const camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 1, 6000);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.maxPolarAngle = 1.45;
    controls.minDistance = 15;
    controls.maxDistance = 2200;

    // ---------- ground texture (satellite + painted overlays) ----------
    const texCanvas = document.createElement('canvas');
    texCanvas.width = texCanvas.height = TEX;
    const tctx = texCanvas.getContext('2d');
    const K = TEX / (2 * half);
    const P = (x, y) => [(x + half) * K, (half - y) * K];

    let slopeCanvas = null;
    function slopeLayerCanvas() {
        if (!slopeImg || !slopeMeta || !window.slopeHsl || !window.hslToRgb) return null;
        const maxDeg = Math.min(45, Math.max(5, parseFloat(appStorage.getItem('slopeMaxDeg')) || slopeMeta.maxDeg || 20));
        if (slopeCanvas && slopeCanvas._max === maxDeg) return slopeCanvas;
        const w = slopeImg.naturalWidth, h = slopeImg.naturalHeight;
        const c = slopeCanvas || document.createElement('canvas');
        c.width = w; c.height = h;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(slopeImg, 0, 0);
        const d = x.getImageData(0, 0, w, h), o = d.data, sc = slopeMeta.degScale || 4;
        const lut = [];
        for (let v = 0; v < 256; v++) lut.push(window.hslToRgb(...window.slopeHsl(Math.min(1, v / sc / maxDeg))));
        const cx = w / 2, cy = h / 2, R = Math.min(w, h) / 2, f = slopeMeta.featherPx || 8;
        for (let yy = 0, j = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++, j += 4) {
            const col = lut[o[j]];
            o[j] = col[0]; o[j + 1] = col[1]; o[j + 2] = col[2];
            o[j + 3] = Math.round(255 * 0.55 * Math.max(0, Math.min(1, (R - Math.hypot(xx + 0.5 - cx, yy + 0.5 - cy)) / f)));
        }
        x.putImageData(d, 0, 0);
        c._max = maxDeg;
        slopeCanvas = c;
        return c;
    }

    function pathLocal(pts, close) {
        tctx.beginPath();
        pts.forEach((p, i) => { const [a, b] = P(p[0], p[1]); i ? tctx.lineTo(a, b) : tctx.moveTo(a, b); });
        if (close) tctx.closePath();
    }
    function paintTexture() {
        tctx.globalAlpha = 1;
        tctx.drawImage(sat, 0, 0, TEX, TEX);
        if (opts.texture === 'slope') { const sc = slopeLayerCanvas(); if (sc) tctx.drawImage(sc, 0, 0, TEX, TEX); }
        tctx.lineJoin = tctx.lineCap = 'round';
        if (opts.network) {
            tctx.strokeStyle = 'rgba(30,70,25,0.85)'; tctx.lineWidth = 1.6 * K;
            vec.hedges.forEach(l => { pathLocal(l); tctx.stroke(); });
            vec.roads.forEach(r => {
                pathLocal(r.p);
                tctx.strokeStyle = /chemin|sentier|piste/i.test(r.t) ? 'rgba(170,135,90,0.9)' : 'rgba(225,220,210,0.95)';
                tctx.lineWidth = Math.max(1.5, (r.w || 3) * K); tctx.stroke();
            });
            tctx.strokeStyle = 'rgba(40,120,220,0.95)'; tctx.lineWidth = 2 * K;
            vec.streams.forEach(l => { pathLocal(l); tctx.stroke(); });
            tctx.fillStyle = 'rgba(40,120,220,0.8)';
            vec.water.forEach(pg => pg.forEach(ring => { pathLocal(ring, true); tctx.fill(); }));
        }
        if (opts.parcels && cadastre) {
            cadastre.features.forEach(f => {
                const hl = window.isHighlightedParcelId && window.isHighlightedParcelId(f.id);
                const polys = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
                polys.forEach(pg => {
                    pathLocal(pg[0].map(c => toLocal(c[1], c[0])), true);
                    if (hl) { tctx.fillStyle = 'rgba(164,108,255,0.28)'; tctx.fill(); }
                    tctx.strokeStyle = hl ? 'rgba(164,108,255,1)' : 'rgba(80,150,255,0.85)';
                    tctx.lineWidth = hl ? 3 : 1.5; tctx.stroke();
                });
            });
        }
        if (opts.userdata) {
            const offline = (typeof offlineSurfacesQueue !== 'undefined') ? offlineSurfacesQueue : [];
            (surfaces || []).concat(offline).filter(s => !s.is_hidden).forEach(s => {
                let c; try { c = typeof s.coordinates === 'string' ? JSON.parse(s.coordinates) : s.coordinates; } catch (e) { return; }
                if (!Array.isArray(c) || c.length < 3) return;
                pathLocal(c.map(p => toLocal(p[0], p[1])), true);
                tctx.globalAlpha = 0.3; tctx.fillStyle = s.color || 'red'; tctx.fill();
                tctx.globalAlpha = 1; tctx.strokeStyle = s.color || 'red'; tctx.lineWidth = 3; tctx.stroke();
            });
            (lines || []).filter(l => !l.is_hidden).forEach(l => {
                let c; try { c = JSON.parse(l.coordinates); } catch (e) { return; }
                pathLocal(c.map(p => toLocal(p[0], p[1])));
                tctx.strokeStyle = l.color || 'red'; tctx.lineWidth = 4; tctx.stroke();
            });
        }
        // zone en cours de dessin (mode zone de l'application)
        const pts = drawingCoords();
        if (pts) {
            const color = (typeof currentSurfaceColor !== 'undefined' && currentSurfaceColor) || 'red';
            const loc = pts.map(p => toLocal(p[0], p[1]));
            if (loc.length >= 3) { pathLocal(loc, true); tctx.globalAlpha = 0.35; tctx.fillStyle = color; tctx.fill(); tctx.globalAlpha = 1; }
            if (loc.length >= 2) { pathLocal(loc, loc.length >= 3); tctx.setLineDash([10, 6]); tctx.strokeStyle = color; tctx.lineWidth = 4; tctx.stroke(); tctx.setLineDash([]); }
            loc.forEach(([x, y], i) => {
                const [a, b] = P(x, y);
                tctx.beginPath(); tctx.arc(a, b, i === loc.length - 1 ? 9 : 6, 0, 2 * Math.PI);
                tctx.fillStyle = '#fff'; tctx.fill(); tctx.lineWidth = 3; tctx.strokeStyle = color; tctx.stroke();
            });
        }
        groundTex.needsUpdate = true;
    }
    function drawingCoords() {
        return (typeof isSurfaceMode !== 'undefined' && isSurfaceMode && typeof currentSurfaceCoords !== 'undefined') ? currentSurfaceCoords : null;
    }
    const groundTex = new THREE.CanvasTexture(texCanvas);
    groundTex.colorSpace = THREE.SRGBColorSpace;
    groundTex.anisotropy = renderer.capabilities.getMaxAnisotropy();

    // ---------- terrain ----------
    const tgeo = new THREE.PlaneGeometry(2 * half, 2 * half, n - 1, n - 1);
    tgeo.rotateX(-Math.PI / 2);
    const pos = tgeo.attributes.position;
    for (let i = 0; i < pos.count; i++) pos.setY(i, H[i]);
    tgeo.computeVertexNormals();
    const terrain = new THREE.Mesh(tgeo, new THREE.MeshLambertMaterial({ map: groundTex }));
    scene.add(terrain);

    // skirt so the square doesn't look paper-thin from the side
    const skirt = (() => {
        const g = new THREE.BufferGeometry(), v = [], idx = [];
        const edge = [];
        for (let c = 0; c < n; c++) edge.push([0, c]);
        for (let r = 1; r < n; r++) edge.push([r, n - 1]);
        for (let c = n - 2; c >= 0; c--) edge.push([n - 1, c]);
        for (let r = n - 2; r >= 0; r--) edge.push([r, 0]);
        edge.forEach(([r, c], k) => {
            const x = -half + c * step, z = -half + r * step;
            v.push(x, H[r * n + c], z, x, -20, z);
            if (k) { const a = (k - 1) * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
        });
        g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
        g.setIndex(idx);
        g.computeVertexNormals();
        return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ color: 0x8a7a62, side: THREE.DoubleSide }));
    })();
    scene.add(skirt);

    // ---------- buildings (murs + toits) ----------
    // L'export ne donne qu'une hauteur forfaitaire (6 m) : murs jusqu'à l'égout, toit à 40°.
    // Emprise ~rectangulaire -> toit à deux pans sur le rectangle orienté ; sinon toit en croupe
    // calculé depuis la distance au bord de l'emprise (marche pour les formes en L, etc.).
    const buildings = new THREE.Group();
    const wallMat = new THREE.MeshLambertMaterial({ color: 0xece3d3 });
    const roofMat = new THREE.MeshLambertMaterial({ color: 0x9e4a30, flatShading: true, side: THREE.DoubleSide });
    const PITCH = Math.tan(40 * Math.PI / 180);
    const ringArea = r => Math.abs(r.reduce((a, p, i) => { const q = r[(i + 1) % r.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    function orientedBox(r) {
        let best = null;
        for (let i = 0; i < r.length - 1; i++) {
            const ang = Math.atan2(r[i + 1][1] - r[i][1], r[i + 1][0] - r[i][0]);
            const ux = Math.cos(ang), uy = Math.sin(ang), vx = -uy, vy = ux;
            let a0 = Infinity, a1 = -Infinity, b0 = Infinity, b1 = -Infinity;
            r.forEach(p => { const a = p[0] * ux + p[1] * uy, b = p[0] * vx + p[1] * vy; a0 = Math.min(a0, a); a1 = Math.max(a1, a); b0 = Math.min(b0, b); b1 = Math.max(b1, b); });
            const area = (a1 - a0) * (b1 - b0);
            if (!best || area < best.area) best = { area, ux, uy, vx, vy, a0, a1, b0, b1 };
        }
        const o = best, ca = (o.a0 + o.a1) / 2, cb = (o.b0 + o.b1) / 2;
        let res = { cx: ca * o.ux + cb * o.vx, cy: ca * o.uy + cb * o.vy, ux: o.ux, uy: o.uy, vx: o.vx, vy: o.vy, hl: (o.a1 - o.a0) / 2, hw: (o.b1 - o.b0) / 2, area: o.area };
        if (res.hw > res.hl) res = { ...res, ux: o.vx, uy: o.vy, vx: -o.ux, vy: -o.uy, hl: res.hw, hw: res.hl };
        return res;
    }
    const pip = (x, y, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) c = !c; } return c; };
    const segD = (x, y, a, b) => { const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy; const t = L ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / L)) : 0; return Math.hypot(a[0] + t * dx - x, a[1] + t * dy - y); };
    const V3 = (x, y, z) => [x, z, -y];   // local (x est, y nord, z haut) -> three.js

    function gableRoof(o, eave, rise) {
        const ov = 0.4, k = rise / Math.max(0.5, o.hw);
        const at = (a, b, z) => V3(o.cx + a * o.ux + b * o.vx, o.cy + a * o.uy + b * o.vy, z);
        const L = o.hl + ov, W = o.hw + ov, ze = eave - ov * k, zr = eave + rise;
        const roof = [], gable = [];
        const quad = (p1, p2, p3, p4, arr) => arr.push(...p1, ...p2, ...p3, ...p1, ...p3, ...p4);
        quad(at(-L, -W, ze), at(L, -W, ze), at(L, 0, zr), at(-L, 0, zr), roof);
        quad(at(-L, W, ze), at(-L, 0, zr), at(L, 0, zr), at(L, W, ze), roof);
        gable.push(...at(-o.hl, -o.hw, eave), ...at(-o.hl, 0, zr), ...at(-o.hl, o.hw, eave));
        gable.push(...at(o.hl, -o.hw, eave), ...at(o.hl, o.hw, eave), ...at(o.hl, 0, zr));
        return { roof, gable };
    }
    function hipRoof(rings, o, eave, rise) {
        const cell = 0.25, slope = Math.max(0.05, rise / Math.max(0.5, o.hw * 0.9));
        const nu = Math.ceil(2 * o.hl / cell) + 1, nv = Math.ceil(2 * o.hw / cell) + 1;
        const z = new Float32Array(nu * nv).fill(NaN), xy = [];
        for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
            const a = -o.hl + i * cell, b = -o.hw + j * cell;
            const x = o.cx + a * o.ux + b * o.vx, y = o.cy + a * o.uy + b * o.vy;
            xy.push([x, y]);
            if (!pip(x, y, rings[0]) || rings.slice(1).some(h => pip(x, y, h))) continue;
            let d = Infinity;
            rings.forEach(r => { for (let k = 0; k < r.length - 1; k++) d = Math.min(d, segD(x, y, r[k], r[k + 1])); });
            z[j * nu + i] = eave + Math.min(d * slope, rise);
        }
        const roof = [];
        const pt = k => V3(xy[k][0], xy[k][1], z[k]);
        for (let j = 0; j < nv - 1; j++) for (let i = 0; i < nu - 1; i++) {
            const k = j * nu + i, k2 = k + 1, k3 = k + nu, k4 = k + nu + 1;
            if ([k, k2, k3, k4].some(q => Number.isNaN(z[q]))) continue;
            roof.push(...pt(k), ...pt(k2), ...pt(k4), ...pt(k), ...pt(k4), ...pt(k3));
        }
        return { roof, gable: [] };
    }
    const meshOf = (arr, mat) => {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(arr, 3));
        g.computeVertexNormals();
        return new THREE.Mesh(g, mat);
    };
    const gableMat = new THREE.MeshLambertMaterial({ color: 0xece3d3, side: THREE.DoubleSide });
    const bldInfo = vec.buildings.filter(b => b.rings[0].every(p => inSquare(p[0], p[1]))).map(b => {
        const outer = b.rings[0];
        const area = ringArea(outer);
        const gs = outer.map(p => groundAt(p[0], p[1]));
        const gMin = Math.min(...gs), gMax = Math.max(...gs);
        // hauteur à la gouttière depuis le point le plus bas (définition BD TOPO), faîtage réel si connu
        let eaveRel = b.zEave != null && b.zSol != null ? b.zEave - b.zSol : (b.h != null ? b.h : (area < 40 ? 2.6 : 4.5));
        eaveRel = Math.max(1.8, eaveRel);
        const o = orientedBox(outer);
        let rise;
        if (b.zRidge != null && b.zEave != null) rise = b.zRidge - b.zEave;
        else if (b.zRidge != null && b.zSol != null) rise = b.zRidge - b.zSol - eaveRel;
        else rise = Math.min(o.hw * PITCH, 6);
        rise = Math.max(0, Math.min(rise, 12));
        const gable = area / o.area >= 0.85 && b.rings.length === 1;
        return { b, outer, area, gMin, gMax, eaveRel, rise, o, gable };
    });
    function buildBuildings() {
        buildings.children.slice().forEach(g => { buildings.remove(g); g.traverse(m => m.geometry && m.geometry.dispose()); });
        const e = opts.exag;
        bldInfo.forEach(info => {
            const { b, outer, gMin, gMax, eaveRel, rise, o, gable } = info;
            const baseY = gMin * e - 0.3;
            const eaveY = Math.max(gMin * e + eaveRel, gMax * e + Math.max(2.2, eaveRel - (gMax - gMin)));
            const eave = eaveY - baseY;
            const shape = new THREE.Shape(outer.map(p => new THREE.Vector2(p[0], p[1])));
            b.rings.slice(1).forEach(h => shape.holes.push(new THREE.Path(h.map(p => new THREE.Vector2(p[0], p[1])))));
            const wg = new THREE.ExtrudeGeometry(shape, { depth: eave, bevelEnabled: false });
            wg.rotateX(-Math.PI / 2);
            const grp = new THREE.Group();
            grp.add(new THREE.Mesh(wg, wallMat));
            const r = rise < 0.4 ? hipRoof(b.rings, o, eave, 0.15) : (gable ? gableRoof(o, eave, rise) : hipRoof(b.rings, o, eave, rise));
            if (r.roof.length) grp.add(meshOf(r.roof, roofMat));
            if (r.gable.length) grp.add(meshOf(r.gable, gableMat));
            grp.position.y = baseY;
            grp.userData.pick = { kind: 'building', info };
            buildings.add(grp);
        });
    }
    scene.add(buildings);

    // ---------- trees (instanced) ----------
    const T = vec.trees, nt = T.length / 4;
    const crownGeo = new THREE.IcosahedronGeometry(1, 1);
    const trunkGeo = new THREE.CylinderGeometry(0.6, 1, 1, 5); trunkGeo.translate(0, 0.5, 0);
    const crowns = new THREE.InstancedMesh(crownGeo, new THREE.MeshLambertMaterial({ color: 0xffffff }), nt);
    const trunks = new THREE.InstancedMesh(trunkGeo, new THREE.MeshLambertMaterial({ color: 0x5b4330 }), nt);
    const col = new THREE.Color();
    for (let i = 0; i < nt; i++) {
        const h = T[i * 4 + 2];
        const k = Math.min(1, Math.max(0, (h - 5) / 25));
        col.setHSL(0.27 + 0.05 * Math.sin(i * 12.9898) , 0.45 + 0.1 * k, 0.30 - 0.1 * k + 0.04 * Math.sin(i * 78.233));
        crowns.setColorAt(i, col);
    }
    const trees = new THREE.Group(); trees.add(trunks, crowns);
    scene.add(trees);
    const tmpM = new THREE.Matrix4(), tmpQ = new THREE.Quaternion(), tmpS = new THREE.Vector3(), tmpP = new THREE.Vector3();

    // ---------- markers (centre + lieux-dits) ----------
    const markers = new THREE.Group();
    scene.add(markers);
    function labelSprite(text, icon, color) {
        const c = document.createElement('canvas'), x = c.getContext('2d');
        const fs = 44;
        x.font = `bold ${fs}px sans-serif`;
        const label = (icon ? icon + ' ' : '') + text;
        const w = Math.min(1024, Math.ceil(x.measureText(label).width) + 40);
        c.width = w; c.height = fs + 30;
        x.font = `bold ${fs}px sans-serif`;
        x.fillStyle = 'rgba(255,255,255,0.92)'; x.strokeStyle = color || '#333'; x.lineWidth = 4;
        x.beginPath(); x.roundRect(2, 2, w - 4, c.height - 4, 16); x.fill(); x.stroke();
        x.fillStyle = '#222'; x.textBaseline = 'middle'; x.fillText(label, 20, c.height / 2 + 2);
        const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
        const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false }));
        s.renderOrder = 10;
        s.userData.aspect = w / c.height;
        return s;
    }
    const markerList = [];
    function addMarker(x, y, text, icon, color, lift, pick) {
        const s = labelSprite(text, icon, color);
        s.userData.pick = pick;
        const stem = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3(0, 1, 0)]),
            new THREE.LineBasicMaterial({ color: color || '#333' }));
        markers.add(s, stem);
        markerList.push({ s, stem, x, y, lift });
    }
    addMarker(0, 0, project.marker, project.icon, '#c0392b', 40, { kind: 'centre' });
    const userMarkers = new THREE.Group();
    (lieux || []).filter(l => !l.is_hidden).forEach(l => {
        const [x, y] = toLocal(l.lat, l.lng);
        if (inSquare(x, y)) addMarker(x, y, l.title || '', l.icon || '📌', '#333', 22, { kind: 'lieu', l });
    });

    function placeMarkers() {
        const dist = camera.position.distanceTo(controls.target);
        const scale = Math.max(6, dist * 0.028);
        markerList.forEach(m => {
            if (m.lift !== 40 && !opts.userdata) { m.s.visible = m.stem.visible = false; return; }
            m.s.visible = m.stem.visible = true;
            const g = groundAt(m.x, m.y) * opts.exag;
            const top = g + m.lift * Math.max(1, scale / 12);
            m.s.position.set(m.x, top + scale * 0.5, -m.y);
            m.s.scale.set(scale * m.s.userData.aspect, scale, 1);
            m.stem.position.set(m.x, g, -m.y);
            m.stem.scale.set(1, top - g, 1);
        });
    }

    // ---------- apply settings ----------
    function applyHeights() {
        const e = opts.exag;
        terrain.scale.y = e; skirt.scale.y = e;
        buildBuildings();
        for (let i = 0; i < nt; i++) {
            const x = T[i * 4], y = T[i * 4 + 1], h = T[i * 4 + 2], d = T[i * 4 + 3];
            const g = groundAt(x, y) * e;
            const r = Math.max(1, d / 2);
            const ch = Math.max(2, Math.min(h * 0.6, h - 1.5));
            tmpP.set(x, g + h - ch / 2, -y); tmpS.set(r, ch / 2, r);
            crowns.setMatrixAt(i, tmpM.compose(tmpP, tmpQ, tmpS));
            const tr = Math.max(0.15, Math.min(0.5, h / 50));
            tmpP.set(x, g - 0.3, -y); tmpS.set(tr, h - ch * 0.7 + 0.3, tr);
            trunks.setMatrixAt(i, tmpM.compose(tmpP, tmpQ, tmpS));
        }
        crowns.instanceMatrix.needsUpdate = trunks.instanceMatrix.needsUpdate = true;
        crowns.computeBoundingSphere(); trunks.computeBoundingSphere();
        placeMarkers();
    }
    function applyVisibility() {
        trees.visible = opts.trees;
        buildings.visible = opts.buildings;
        placeMarkers();
    }
    function recenter() {
        const g = groundAt(0, 0) * opts.exag;
        controls.target.set(0, g, 0);
        if (window.innerWidth < window.innerHeight) camera.position.set(-120, g + 700, 520);  // portrait: more top-down
        else camera.position.set(-180, g + 430, 680);
        controls.update();
    }

    // ---------- UI wiring ----------
    const panel = root.querySelector('.v3d-panel');
    const exagVal = panel.querySelector('.v3d-exag-val');
    panel.querySelectorAll('[data-k]').forEach(el => {
        const k = el.dataset.k;
        if (el.type === 'checkbox') el.checked = opts[k];
        else el.value = opts[k];
        const onChange = () => {
            const prevExag = opts.exag;
            opts[k] = el.type === 'checkbox' ? el.checked : (k === 'exag' ? parseFloat(el.value) : el.value);
            if (k === 'exag' && prevExag) {
                // keep the view anchored: heights are relative to zBase, so scale camera and target with the relief
                const ratio = opts.exag / prevExag;
                controls.target.y *= ratio;
                camera.position.y *= ratio;
            }
            store.set(k, el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value);
            if (k === 'exag') { exagVal.textContent = opts.exag.toFixed(1); applyHeights(); }
            else if (k === 'trees' || k === 'buildings') applyVisibility();
            else { paintTexture(); if (k === 'userdata') placeMarkers(); }
        };
        el.addEventListener(k === 'exag' ? 'input' : 'change', onChange);
    });
    exagVal.textContent = opts.exag.toFixed(1);
    panel.querySelector('.v3d-recenter').onclick = recenter;
    panel.querySelector('.v3d-zone-btn').onclick = () => {
        if (typeof token === 'undefined' || !token) { if (typeof openLogin === 'function') openLogin(); return; }
        if (!(typeof isSurfaceMode !== 'undefined' && isSurfaceMode) && typeof window.toggleSurfaceMode === 'function') window.toggleSurfaceMode();
        if (window.innerWidth <= 768) root.classList.remove('panel-open');
    };

    // un appui court (sans glisser) sur le terrain ajoute un point à la zone en cours
    const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2();
    let down = null;
    renderer.domElement.addEventListener('pointerdown', e => { down = { x: e.clientX, y: e.clientY, t: performance.now(), n: e.isPrimary }; });
    renderer.domElement.addEventListener('pointerup', e => {
        const d = down; down = null;
        if (!d || e.button > 0) return;
        if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8 || performance.now() - d.t > 600) return;
        const rect = renderer.domElement.getBoundingClientRect();
        ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
        raycaster.setFromCamera(ndc, camera);
        if (!drawingCoords()) { showInfo(); return; }
        const hit = raycaster.intersectObject(terrain, false)[0];
        if (!hit) return;
        const x = hit.point.x, y = -hit.point.z;
        currentSurfaceCoords.push([meta.lat0 + y / meta.mLat, meta.lon0 + x / meta.mLon]);
        surfaceRedoStack = [];
        if (typeof redrawCurrentSurface === 'function') redrawCurrentSurface();
    });

    // ---------- fiche d'info au toucher ----------
    const infoBox = root.querySelector('.v3d-info');
    const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const fmtArea = m2 => m2 >= 10000 ? (m2 / 10000).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' ha' : Math.round(m2).toLocaleString('fr-FR') + ' m²';
    const fmtM = v => (Math.round(v * 10) / 10).toLocaleString('fr-FR') + ' m';
    const fmtDate = d => { try { return new Date(d).toLocaleDateString('fr-FR', { timeZone: 'Europe/Paris' }); } catch (e) { return ''; } };
    const cadLocal = (cadastre ? cadastre.features : []).map(f => ({ f, polys: (f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates).map(pg => pg.map(r => r.map(c => toLocal(c[1], c[0])))) }));
    const coordsOf = it => { try { const c = typeof it.coordinates === 'string' ? JSON.parse(it.coordinates) : it.coordinates; return Array.isArray(c) ? c.map(p => toLocal(p[0], p[1])) : []; } catch (e) { return []; } };
    const inPoly = (x, y, rings) => pip(x, y, rings[0]) && !rings.slice(1).some(h => pip(x, y, h));
    const close3D = () => root.querySelector('.v3d-close').click();
    infoBox.addEventListener('click', ev => {
        const btn = ev.target.closest('[data-act]');
        if (!btn) return;
        const fn = infoActions[+btn.dataset.act];
        if (fn) fn();
    });
    let infoActions = [];

    function showInfo() {
        const pickables = [terrain];
        if (opts.buildings) pickables.push(buildings);
        if (opts.trees) pickables.push(crowns, trunks);
        markerList.forEach(m => { if (m.s.visible) pickables.push(m.s); });
        const hits = raycaster.intersectObjects(pickables, true);
        if (!hits.length) { infoBox.classList.add('hidden'); return; }
        const first = hits[0];
        const sections = []; infoActions = [];
        const act = (label, fn) => { infoActions.push(fn); return `<button class="btn btn-small" data-act="${infoActions.length - 1}">${esc(label)}</button>`; };
        let gx = first.point.x, gy = -first.point.z;

        // objet touché
        let o = first.object; while (o && !o.userData.pick && o.parent) o = o.parent;
        const pk = o && o.userData.pick;
        if (first.object === crowns || first.object === trunks) {
            const i = first.instanceId;
            gx = T[i * 4]; gy = T[i * 4 + 1];
            sections.push(`<div class="v3d-sec"><b>🌳 Arbre</b><div>Hauteur ${fmtM(T[i * 4 + 2])} · houppier ${fmtM(T[i * 4 + 3])}</div><div class="v3d-src">LiDAR HD IGN, détection automatique</div></div>`);
        } else if (pk && pk.kind === 'building') {
            const { b, area, eaveRel, rise } = pk.info;
            const lines = [];
            lines.push(`Emprise ${fmtArea(area)}`);
            if (b.h != null || b.zEave != null) lines.push(`Hauteur à la gouttière ${fmtM(eaveRel)}`);
            if (b.zRidge != null && b.zSol != null) lines.push(`Hauteur au faîtage ${fmtM(b.zRidge - b.zSol)}`);
            if (b.etages != null) lines.push(`${b.etages} étage(s)`);
            if (b.logements != null) lines.push(`${b.logements} logement(s)`);
            if (b.zSol != null) lines.push(`Sol à ${fmtM(b.zSol)} d'altitude`);
            const kind = [b.usage && b.usage !== 'Indifférencié' ? b.usage : null, b.nature && b.nature !== 'Indifférenciée' ? b.nature : null].filter(Boolean).join(' · ');
            sections.push(`<div class="v3d-sec"><b>🏠 Bâtiment${kind ? ' — ' + esc(kind) : ''}</b><div>${lines.map(esc).join('<br>')}</div><div class="v3d-src">${b.src === 'bdtopo' ? 'IGN BD TOPO' : 'Cadastre (hauteur estimée)'}</div></div>`);
        } else if (pk && pk.kind === 'lieu') {
            const l = pk.l; [gx, gy] = toLocal(l.lat, l.lng);
            sections.push(`<div class="v3d-sec"><b>${esc(l.icon || '📌')} ${esc(l.title)}</b>${l.description ? `<div>${esc(l.description)}</div>` : ''}<div class="v3d-src">${esc(l.username || '')} ${fmtDate(l.created_at)}</div>${act('Voir sur la carte', () => { close3D(); window.focusCatalogLieu && window.focusCatalogLieu(l.id); })}</div>`);
        } else if (pk && pk.kind === 'centre') {
            gx = 0; gy = 0;
            sections.push(`<div class="v3d-sec"><b>${esc(project.icon)} ${esc(project.marker)}</b></div>`);
        }

        // ce qu'il y a au sol à cet endroit
        if (opts.userdata) {
            const offline = (typeof offlineSurfacesQueue !== 'undefined') ? offlineSurfacesQueue : [];
            (surfaces || []).concat(offline).filter(z => !z.is_hidden).forEach(z => {
                const c = coordsOf(z);
                if (c.length < 3 || !pip(gx, gy, c)) return;
                sections.push(`<div class="v3d-sec"><b><span class="v3d-swatch" style="background:${esc(z.color || 'red')}"></span>Zone : ${esc(z.name || 'Sans nom')}</b><div>${esc(z.category || '')} · ${fmtArea(ringArea(c.concat([c[0]])))}</div><div class="v3d-src">${esc(z.username || '')} ${fmtDate(z.created_at)}</div>${String(z.id).startsWith('offline_') ? '<div class="v3d-src">Hors ligne, pas encore synchronisée</div>' : act('Voir sur la carte', () => { close3D(); window.focusCatalogSurface && window.focusCatalogSurface(z.id); })}</div>`);
            });
            const tol = Math.max(2.5, camera.position.distanceTo(controls.target) * 0.006);
            (lines || []).filter(l => !l.is_hidden).forEach(l => {
                const c = coordsOf(l); let dmin = Infinity;
                for (let k = 0; k < c.length - 1; k++) dmin = Math.min(dmin, segD(gx, gy, c[k], c[k + 1]));
                if (dmin > tol) return;
                sections.push(`<div class="v3d-sec"><b><span class="v3d-swatch" style="background:${esc(l.color || 'red')}"></span>Tracé : ${esc(l.type || '')}</b>${l.distance ? `<div>${esc(Math.round(l.distance))} m</div>` : ''}<div class="v3d-src">${esc(l.username || '')} ${fmtDate(l.created_at)}</div>${act('Voir sur la carte', () => { close3D(); window.focusCatalogLine && window.focusCatalogLine(l.id); })}</div>`);
            });
        }
        const parcel = cadLocal.find(c => c.polys.some(r => inPoly(gx, gy, r)));
        if (parcel) {
            const f = parcel.f, hl = window.isHighlightedParcelId && window.isHighlightedParcelId(f.id);
            sections.push(`<div class="v3d-sec"><b>${hl ? '🟪 ' : ''}Parcelle ${esc(window.shortParcelId(f.id))}</b><div>${f.properties.contenance ? fmtArea(f.properties.contenance) : ''}</div>${act('Fiche de la parcelle', () => { if (typeof openPanel === 'function') openPanel(f); })}</div>`);
        }
        if (inSquare(gx, gy)) {
            const z = meta.zBase + groundAt(gx, gy);
            const dzx = (groundAt(gx + 2, gy) - groundAt(gx - 2, gy)) / 4, dzy = (groundAt(gx, gy + 2) - groundAt(gx, gy - 2)) / 4;
            const sl = Math.atan(Math.hypot(dzx, dzy)) * 180 / Math.PI;
            const lat = meta.lat0 + gy / meta.mLat, lng = meta.lon0 + gx / meta.mLon;
            sections.push(`<div class="v3d-sec v3d-ground"><div>Altitude ${fmtM(z)} · pente ${Math.round(sl)}° (${Math.round(100 * Math.tan(sl * Math.PI / 180))} %)</div><div class="v3d-src">${lat.toFixed(5)} N · ${lng.toFixed(5)} E</div></div>`);
        }
        infoBox.innerHTML = `<button class="v3d-info-close" title="Fermer">✕</button>` + sections.join('');
        infoBox.querySelector('.v3d-info-close').onclick = () => infoBox.classList.add('hidden');
        infoBox.classList.remove('hidden');
    }

    // suit le mode zone de l'application (points, annuler/refaire, couleur, fin de dessin)
    let zoneKey = '', wasDrawing = false;
    function watchZone() {
        const pts = drawingCoords();
        const key = pts ? pts.length + '|' + JSON.stringify(pts[pts.length - 1] || '') + '|' + (typeof currentSurfaceColor !== 'undefined' ? currentSurfaceColor : '') : 'off';
        if (key === zoneKey) return;
        zoneKey = key;
        renderer.domElement.style.cursor = pts ? 'crosshair' : '';
        if (wasDrawing && !pts) {
            // fin du dessin (enregistré ou annulé) : recharger les zones
            window.apiFetch('/api/surfaces').then(r => r.ok ? r.json() : null).then(d => { if (d) surfaces = d; paintTexture(); }).catch(() => paintTexture());
        } else paintTexture();
        wasDrawing = !!pts;
    }

    window.__v3d = {   // debug / tests
        camera, controls, groundAt: (x, y) => groundAt(x, y) * opts.exag,
        toScreen: (x, y, h = 0) => { const v = new THREE.Vector3(x, groundAt(x, y) * opts.exag + h, -y).project(camera); return [Math.round((v.x + 1) / 2 * window.innerWidth), Math.round((1 - v.y) / 2 * window.innerHeight)]; }
    };
    paintTexture();
    applyHeights();
    applyVisibility();
    recenter();

    // ---------- loop ----------
    let running = false, lastMarkerDist = 0;
    function frame() {
        if (!running) return;
        controls.update();
        // keep the camera above the ground
        const gc = groundAt(camera.position.x, -camera.position.z) * opts.exag + 5;
        if (camera.position.y < gc) camera.position.y = gc;
        const d = camera.position.distanceTo(controls.target);
        if (Math.abs(d - lastMarkerDist) > 2) { lastMarkerDist = d; placeMarkers(); }
        watchZone();
        renderer.render(scene, camera);
        requestAnimationFrame(frame);
    }
    const onResize = () => {
        camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    };
    window.addEventListener('resize', onResize);

    return {
        root,
        start() {
            // pick up a slope threshold changed in the 2D legend meanwhile
            if (opts.texture === 'slope' && slopeCanvas && slopeCanvas._max !== parseFloat(appStorage.getItem('slopeMaxDeg'))) paintTexture();
            if (!running) { running = true; onResize(); frame(); }
        },
        stop() { running = false; }
    };
}
