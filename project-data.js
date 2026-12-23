// Downloads and prepares the map data of one project, from public French data:
//   cadastre.json                    parcels up to <radius> m (Etalab cadastre)
//   slope.json, slope.png            slopes, grey = degrees x 4, 1 m/pixel (IGN RGE ALTI)
//   3d/{meta.json,terrain.bin,satellite.jpg,vectors.json}   3D view (IGN RGE ALTI, BD ORTHO, BD TOPO, LiDAR HD)
//
// usage: node project-data.js <folder> '{"lat":..,"lng":..,"radius":..}'
//        with {"area":{lat,lng,radius},"mode":"keep"|"add","keep":[ids]}: only changes the parcels of an existing project:
//        removes those outside of the circle, except the ids to keep, or adds those inside of it.
// Files that already exist are kept: delete one to rebuild it. Each printed line is a progress
// message shown to the user, and the last one is the result. Run by server.js for new projects.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const WMS = 'https://data.geopf.fr/wms-r/wms?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&STYLES=&CRS=EPSG:4326';
const WFS = 'https://data.geopf.fr/wfs/ows?SERVICE=WFS&VERSION=2.0.0&REQUEST=GetFeature&OUTPUTFORMAT=application/json&COUNT=5000';

async function download(url, { missingOk = false } = {}) {
    for (let attempt = 1; ; attempt++) {
        try {
            const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
            if (missingOk && res.status === 404) return null;
            if (!res.ok) throw new Error(`${new URL(url).host} a répondu ${res.status}`);
            return Buffer.from(await res.arrayBuffer());
        } catch (err) {
            if (attempt === 3) throw err;
            await new Promise(r => setTimeout(r, 1000 * attempt));
        }
    }
}

// Written under a temporary name first, so that a file is either complete or absent
function save(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', content);
    fs.renameSync(file + '.tmp', file);
}

// ---------- local frame: metres east (x) and north (y) of the centre ----------
function localFrame(lat0, lon0) {
    const a = 6378137, e2 = 0.00669438002290, phi = lat0 * Math.PI / 180, w = Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
    const mLat = Math.PI / 180 * a * (1 - e2) / w ** 3, mLon = Math.PI / 180 * a * Math.cos(phi) / w;
    return {
        lat0, lon0, mLat, mLon,
        toLocal: c => [(c[0] - lon0) * mLon, (c[1] - lat0) * mLat],
        bbox: half => [lat0 - half / mLat, lon0 - half / mLon, lat0 + half / mLat, lon0 + half / mLon]
    };
}
const polygonsOf = g => g.type === 'Polygon' ? [g.coordinates] : g.coordinates;
const linesOf = g => g.type === 'LineString' ? [g.coordinates] : g.coordinates;
const round = (v, digits) => Math.round(v * 10 ** digits) / 10 ** digits;

function inRing(x, y, ring) {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const [xi, yi] = ring[i], [xj, yj] = ring[j];
        if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside;
    }
    return inside;
}
function distanceToCentre(polygon) { // of [ring, ...holes] in local metres; 0 when the centre is inside
    if (inRing(0, 0, polygon[0]) && !polygon.slice(1).some(hole => inRing(0, 0, hole))) return 0;
    let best = Infinity;
    for (const ring of polygon) for (let i = 1; i < ring.length; i++) {
        const [ax, ay] = ring[i - 1], dx = ring[i][0] - ax, dy = ring[i][1] - ay, len2 = dx * dx + dy * dy;
        const t = len2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
        best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
    }
    return best;
}

// ---------- parcels ----------
// For IGN's filters. Their own DWITHIN takes a degree of longitude for a degree of latitude, so it is too narrow
const circle = (frame, radius) => `POLYGON((${Array.from({ length: 49 }, (_, i) => i % 48 * Math.PI / 24).map(a => `${round(frame.lat0 + radius * Math.sin(a) / frame.mLat, 6)} ${round(frame.lon0 + radius * Math.cos(a) / frame.mLon, 6)}`).join()}))`;
async function communesAround(frame, radius) { // [[code, name], ...]
    try {
        const { features } = JSON.parse(await download(`${WFS}&TYPENAMES=ADMINEXPRESS-COG.LATEST:commune&PROPERTYNAME=code_insee,nom_officiel&CQL_FILTER=`
            + encodeURIComponent(`INTERSECTS(geometrie,${circle(frame, radius + 50)})`))); // the parcels don't follow the borders exactly
        return features.map(f => [f.properties.code_insee, f.properties.nom_officiel]);
    } catch (err) { // IGN is down: ask elsewhere, at enough points to meet the communes of a small circle
        console.error(err);
        const points = [[0, 0]];
        for (const [r, n] of [[radius / 2, 6], [radius, 16]]) for (let i = 0; i < n; i++) points.push([r * Math.cos(2 * Math.PI * i / n), r * Math.sin(2 * Math.PI * i / n)]);
        const found = await Promise.all(points.map(async ([x, y]) => JSON.parse(await download(
            `https://geo.api.gouv.fr/communes?lat=${frame.lat0 + y / frame.mLat}&lon=${frame.lon0 + x / frame.mLon}&fields=nom,code`))));
        return found.flat().map(c => [c.code, c.nom]);
    }
}
async function downloadParcels(frame, radius) {
    const communes = [...new Map(await communesAround(frame, radius))];
    if (!communes.length) throw new Error('Aucune commune française à cet endroit');

    const features = [], loaded = new Set();
    for (const [code, name] of communes) {
        console.log(`Cadastre de ${name}…`);
        const department = code.startsWith('97') ? code.slice(0, 3) : code.slice(0, 2);
        const gz = await download(`https://cadastre.data.gouv.fr/data/etalab-cadastre/latest/geojson/communes/${department}/${code}/cadastre-${code}-parcelles.json.gz`, { missingOk: true });
        if (!gz) continue; // no digital cadastre for this commune
        loaded.add(code);
        for (const f of JSON.parse(zlib.gunzipSync(gz)).features) {
            if (!f.geometry || !within(f, frame, radius)) continue;
            const { numero, contenance, arpente, created, updated } = f.properties;
            features.push({ type: 'Feature', id: f.id || f.properties.id, geometry: f.geometry, properties: { numero, contenance, arpente, created, updated } });
        }
    }
    return { features, communes: Object.fromEntries(communes), loaded };
}
const within = (f, frame, radius) => polygonsOf(f.geometry).some(p => distanceToCentre(p.map(r => r.map(frame.toLocal))) <= radius);
const communeOf = f => String(f.id).slice(0, 5);
function saveParcels(dir, features, communes) {
    const names = Object.entries(communes).filter(([code]) => features.some(f => communeOf(f) === code));
    save(path.join(dir, 'cadastre.json'), JSON.stringify({ type: 'FeatureCollection', communes: Object.fromEntries(names), features }));
    return `${features.length} ${features.length > 1 ? 'parcelles' : 'parcelle'} (${names.map(([, name]) => name).join(', ')})`;
}
async function buildCadastre(dir, frame, radius) {
    const { features, communes } = await downloadParcels(frame, radius);
    if (!features.length) throw new Error(`Pas de cadastre numérique ici (${Object.values(communes).join(', ')})`);
    return saveParcels(dir, features, communes);
}
const MOST = 20000; // parcels in a project: phones have to load them all
async function changeArea(dir, { area, mode, keep }) {
    const file = path.join(dir, 'cadastre.json'), first = path.join(dir, 'cadastre.first.json'), frame = localFrame(area.lat, area.lng), kept = new Set(keep);
    let { features, communes = {} } = JSON.parse(fs.readFileSync(file));
    for (const f of features) f.id = String(f.id || f.properties.id);
    if (mode === 'add') {
        const found = await downloadParcels(frame, area.radius), ids = new Set(found.features.map(f => f.id));
        if (!ids.size) throw new Error('pas de cadastre numérique à cet endroit');
        // A parcel that the cadastre has divided or merged since is replaced, unless it is in use
        features = [...features.filter(f => !ids.has(f.id) && (kept.has(f.id) || !found.loaded.has(communeOf(f)) || !within(f, frame, area.radius))), ...found.features];
        communes = { ...communes, ...found.communes };
        if (features.length > MOST) throw new Error(`cela ferait ${features.length} parcelles, le maximum est ${MOST}`);
    } else features = features.filter(f => kept.has(f.id) || within(f, frame, area.radius));
    if (!features.length) throw new Error('il ne resterait aucune parcelle');
    if (!fs.existsSync(first)) fs.copyFileSync(file, first); // nothing is erased: the parcels as they were at first
    return saveParcels(dir, features, communes);
}

// ---------- rasters ----------
async function raster(layer, frame, half, size) { // Float32 heights, row 0 = north, or null when IGN has nothing here
    const buf = await download(`${WMS}&LAYERS=${layer}&BBOX=${frame.bbox(half).join()}&WIDTH=${size}&HEIGHT=${size}&FORMAT=image/x-bil;bits=32`);
    if (buf.length !== size * size * 4) throw new Error('Réponse inattendue du service IGN : ' + buf.toString('utf8', 0, 150));
    const data = new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length));
    let min = Infinity, missing = 0;
    for (const v of data) if (v > -1000) min = Math.min(min, v); else missing++;
    if (missing > data.length / 2) return null;
    if (missing) for (let i = 0; i < data.length; i++) if (!(data[i] > -1000)) data[i] = min;
    return data;
}
function blur(src, n, sigma) { // gaussian, edges repeated
    const r = Math.ceil(sigma * 3.5), kernel = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
    const total = kernel.reduce((a, b) => a + b);
    const pass = (from, stride, step) => { // along lines of n cells spaced by <step>, lines spaced by <stride>
        const to = new Float32Array(n * n);
        for (let line = 0; line < n; line++) for (let i = 0; i < n; i++) {
            let sum = 0;
            for (let k = -r; k <= r; k++) sum += kernel[k + r] * from[line * stride + Math.max(0, Math.min(n - 1, i + k)) * step];
            to[line * stride + i * step] = sum / total;
        }
        return to;
    };
    return pass(pass(src, n, 1), 1, n);
}
function greyPng(pixels, size) {
    const chunk = (type, data) => {
        const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), out = Buffer.alloc(body.length + 8);
        out.writeUInt32BE(data.length, 0); body.copy(out, 4); out.writeUInt32BE(zlib.crc32(body), body.length + 4);
        return out;
    };
    const header = Buffer.alloc(13); header.writeUInt32BE(size, 0); header.writeUInt32BE(size, 4); header[8] = 8; // 8 bits, grey
    const rows = Buffer.alloc((size + 1) * size);
    for (let y = 0; y < size; y++) { // "up" filter: compresses smooth images well
        rows[y * (size + 1)] = 2;
        for (let x = 0; x < size; x++) rows[y * (size + 1) + 1 + x] = pixels[y * size + x] - (y ? pixels[(y - 1) * size + x] : 0);
    }
    return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

const PAD = 30; // extra metres around the square, so that slopes are right up to the edge
async function loadGround(frame, half) {
    console.log('Relief…');
    const n = 2 * (half + PAD), dem = await raster('ELEVATION.ELEVATIONGRIDCOVERAGE.HIGHRES', frame, half + PAD, n); // 1 m cells
    return dem && { n, dem };
}
function buildSlope(dir, frame, half, { n, dem }) {
    const h = blur(dem, n, 1.5), slope = new Float32Array(n * n);
    for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
        const x0 = Math.max(0, x - 1), x1 = Math.min(n - 1, x + 1), y0 = Math.max(0, y - 1), y1 = Math.min(n - 1, y + 1);
        slope[y * n + x] = Math.atan(Math.hypot((h[y * n + x1] - h[y * n + x0]) / (x1 - x0), (h[y1 * n + x] - h[y0 * n + x]) / (y1 - y0))) * 180 / Math.PI;
    }
    const smooth = blur(slope, n, 2), size = 2 * half, pixels = new Uint8Array(size * size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) pixels[y * size + x] = Math.min(255, Math.round(smooth[(y + PAD) * n + x + PAD] * 4));
    save(path.join(dir, 'slope.png'), greyPng(pixels, size));
    const [south, west, north, east] = frame.bbox(half);
    save(path.join(dir, 'slope.json'), JSON.stringify({ bounds: [[south, west], [north, east]], maxDeg: 20, degScale: 4, featherPx: 8, source: 'IGN RGE ALTI' }));
}
function buildTerrain(dir, half, { n, dem }) {
    const nodes = 501, step = 2 * half / (nodes - 1), zScale = 50, h = blur(dem, n, Math.max(0.8, step * 0.6));
    const at = (x, y) => { // bilinear, x and y in metres
        const c = Math.max(0, Math.min(n - 1.001, x + half + PAD - 0.5)), r = Math.max(0, Math.min(n - 1.001, half + PAD - 0.5 - y));
        const c0 = Math.floor(c), r0 = Math.floor(r), fc = c - c0, fr = r - r0, i = r0 * n + c0;
        return (h[i] * (1 - fc) + h[i + 1] * fc) * (1 - fr) + (h[i + n] * (1 - fc) + h[i + n + 1] * fc) * fr;
    };
    const z = Array.from({ length: nodes * nodes }, (_, i) => at(-half + (i % nodes) * step, half - Math.floor(i / nodes) * step));
    const zBase = Math.floor(z.reduce((a, b) => Math.min(a, b))), out = Buffer.alloc(z.length * 2);
    z.forEach((v, i) => out.writeUInt16LE(Math.min(65535, Math.round((v - zBase) * zScale)), i * 2));
    save(path.join(dir, '3d/terrain.bin'), out);
    return { half, n: nodes, step, zBase, zScale };
}

// ---------- buildings, roads, water, hedges, trees ----------
async function buildVectors(dir, frame, half) {
    console.log('Bâtiments, routes et cours d’eau…');
    const layer = async name => JSON.parse(await download(`${WFS}&TYPENAMES=BDTOPO_V3:${name}&BBOX=${frame.bbox(half).join()},urn:ogc:def:crs:EPSG::4326`)).features;
    const [buildings, roads, streams, water, hedges] = await Promise.all(['batiment', 'troncon_de_route', 'troncon_hydrographique', 'surface_hydrographique', 'haie'].map(layer));
    const local = c => frame.toLocal(c).map(v => round(v, 2)), within = (c, margin = 0) => Math.abs(c[0]) <= half + margin && Math.abs(c[1]) <= half + margin;
    const clipped = (geometry, margin) => { // parts of the lines that are inside the square
        const parts = [];
        for (const line of linesOf(geometry)) {
            let part = [];
            for (const c of line.map(local)) {
                if (within(c, margin)) { part.push(c); continue; }
                if (part.length > 1) parts.push(part);
                part = [];
            }
            if (part.length > 1) parts.push(part);
        }
        return parts;
    };
    const FIELDS = { zSol: 'altitude_minimale_sol', zSolMax: 'altitude_maximale_sol', zEave: 'altitude_minimale_toit', zRidge: 'altitude_maximale_toit', h: 'hauteur',
        etages: 'nombre_d_etages', logements: 'nombre_de_logements', nature: 'nature', usage: 'usage_1', usage2: 'usage_2', leger: 'construction_legere', id: 'cleabs' };
    const vectors = {
        buildings: buildings.flatMap(f => polygonsOf(f.geometry).map(p => p.map(ring => ring.map(local))).filter(rings => rings[0].every(c => within(c))).map(rings => {
            const b = { rings, src: 'bdtopo' };
            for (const [key, field] of Object.entries(FIELDS)) if (f.properties[field] != null && f.properties[field] !== '') b[key] = f.properties[field];
            return b;
        })),
        roads: roads.flatMap(f => clipped(f.geometry, 20).map(p => ({ w: f.properties.largeur_de_chaussee || 3, t: f.properties.nature || '', p }))),
        streams: streams.filter(f => !f.properties.fictif).flatMap(f => clipped(f.geometry, 20)),
        water: water.flatMap(f => polygonsOf(f.geometry).map(p => p.map(ring => ring.map(local))).filter(rings => rings[0].some(c => within(c, 50)))),
        hedges: hedges.flatMap(f => clipped(f.geometry, 0))
    };
    console.log('Arbres (LiDAR)…');
    vectors.trees = await findTrees(frame, half, vectors);
    save(path.join(dir, '3d/vectors.json'), JSON.stringify(vectors));
    return vectors;
}

// Trees are the local summits of the LiDAR height model (vegetation and buildings above the ground)
const MAX_TREES = 20000; // a phone has to draw them
async function findTrees(frame, half, { buildings, water }) {
    const n = 2 * half, heights = await raster('IGNF_LIDAR-HD_MNH_ELEVATION.ELEVATIONGRIDCOVERAGE.LAMB93', frame, half, n); // 1 m cells
    if (!heights) return [];
    const erase = (rings, margin) => { // sets the polygon to 0, except its holes (islands, courtyards)
        const xs = rings[0].map(c => c[0]), ys = rings[0].map(c => c[1]), around = margin ? [[0, 0], [margin, 0], [-margin, 0], [0, margin], [0, -margin]] : [[0, 0]];
        for (let r = Math.max(0, Math.floor(half - Math.max(...ys) - 2)); r < Math.min(n, half - Math.min(...ys) + 2); r++) {
            for (let c = Math.max(0, Math.floor(half + Math.min(...xs) - 2)); c < Math.min(n, half + Math.max(...xs) + 2); c++) {
                const x = c + 0.5 - half, y = half - r - 0.5;
                if (around.some(([dx, dy]) => inRing(x + dx, y + dy, rings[0])) && !rings.slice(1).some(hole => inRing(x, y, hole))) heights[r * n + c] = 0;
            }
        }
    };
    buildings.forEach(b => erase(b.rings, 1.5));
    water.forEach(rings => erase(rings, 0)); // the LiDAR sees stray points on open water
    const smooth = blur(heights, n, 0.8), found = [];
    for (let r = 1; r < n - 1; r++) for (let c = 1; c < n - 1; c++) {
        const i = r * n + c, h = smooth[i];
        if (h < 2.5) continue;
        const reach = Math.min(4, Math.max(1, Math.round(h * 0.1))); // taller trees have wider crowns
        let summit = true;
        for (let dr = -reach; dr <= reach && summit; dr++) for (let dc = -reach; dc <= reach; dc++) {
            if ((!dr && !dc) || dr * dr + dc * dc > reach * reach + 0.5) continue;
            const rr = r + dr, cc = c + dc;
            if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
            const other = smooth[rr * n + cc];
            if (other > h || (other === h && (dr < 0 || (!dr && dc < 0)))) { summit = false; break; }
        }
        if (summit) found.push([c + 0.5 - half, half - r - 0.5, Math.max(h, heights[i])]);
    }
    found.sort((a, b) => Math.hypot(a[0], a[1]) - Math.hypot(b[0], b[1])); // the nearest ones if there are too many
    return found.slice(0, MAX_TREES).flatMap(([x, y, h]) => [round(x, 1), round(y, 1), round(h, 1), round(Math.min(12, 1.5 + h * 0.22), 1)]);
}

async function buildProject(dir, { lat, lng, radius }) {
    const frame = localFrame(lat, lng), half = Math.max(250, Math.min(750, radius)), missing = f => !fs.existsSync(path.join(dir, f)), results = [];
    if (missing('cadastre.json')) results.push(await buildCadastre(dir, frame, radius));
    // The map works without the rest: outside of IGN's coverage, there are simply no slopes and no 3D
    try {
        const ground = missing('slope.json') || missing('3d/meta.json') ? await loadGround(frame, half) : null;
        if (ground && missing('slope.json')) buildSlope(dir, frame, half, ground);
        if (ground && missing('3d/meta.json')) {
            const terrain = buildTerrain(dir, half, ground);
            console.log('Photo aérienne…');
            save(path.join(dir, '3d/satellite.jpg'), await download(`${WMS}&LAYERS=ORTHOIMAGERY.ORTHOPHOTOS&BBOX=${frame.bbox(half).join()}&WIDTH=2048&HEIGHT=2048&FORMAT=image/jpeg`));
            const vectors = await buildVectors(dir, frame, half);
            save(path.join(dir, '3d/meta.json'), JSON.stringify({ ...terrain, lon0: lng, lat0: lat, mLon: frame.mLon, mLat: frame.mLat, source: 'IGN RGE ALTI, BD ORTHO, BD TOPO, LiDAR HD' })); // last: it tells that the 3D is complete
            results.push(`${vectors.buildings.length} bâtiments, ${vectors.trees.length / 4} arbres`);
        } else if (!ground && missing('3d/meta.json')) results.push('pas de relief disponible ici');
    } catch (err) {
        console.error(err);
        results.push(`relief et 3D indisponibles (${err.message})`);
    }
    return results.join(' · ') || 'Rien à faire';
}

module.exports = { localFrame };

if (require.main === module) {
    const [dir, options] = process.argv.slice(2);
    const wanted = JSON.parse(options);
    (wanted.area ? changeArea(dir, wanted) : buildProject(dir, wanted)).then(result => console.log(result), err => { console.log(err.message); process.exitCode = 1; });
}
