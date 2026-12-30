// 3D view without WebGL: a height map and a colour map seen from above, drawn on a 2D canvas.
//
// The picture is made in two steps. First, for each direction around the camera, walk away from it over
// the map: what is higher (seen from the camera) than everything before it is visible. That fills one
// column of `rays`, whose rows are elevation angles. Then each pixel of the screen reads the ray it is on.
// Trees and buildings are part of the maps, so they cost nothing more.
import { treeColor, inRing } from './view3d.js';
import { ME, ME_COLOR, NAME, PIN, STEM, arrange, drawMe, drawName, drawPin, meCircle, nameLeft, signAt } from './view3d-labels.js';

const SKY = [196, 220, 240], EARTH = [122, 106, 84], BASE = -20;
const HALF_FOV = Math.tan(25 * Math.PI / 180);
const pack = (r, g, b) => (255 << 24 | b << 16 | g << 8 | r) >>> 0;
const shade = (color, k) => pack(Math.min(255, (color & 255) * k), Math.min(255, (color >> 8 & 255) * k), Math.min(255, (color >> 16 & 255) * k));
const SKY_COLOR = pack(...SKY), EARTH_COLOR = pack(...EARTH);
const SUN = [-0.45, -0.45, 0.77]; // from the south-west, so that shadows go one cell north and one cell east at a time
const lit = (nx, ny, nz) => Math.max(0, nx * SUN[0] + ny * SUN[1] + nz * SUN[2]) / Math.hypot(nx, ny, nz);
// Elevation as a number that is cheap to compute and grows about as the angle: the slope, bent below -45°
const bend = s => s > -1 ? s : -2 - 1 / s;

function hslToRgb(h, s, l) {
    const f = n => { const k = (n + h * 12) % 12; return 255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))); };
    return [f(0), f(8), f(4)];
}

export function createSimple({ stage, world, opts, app, ground, camera: startCamera, onFail, onSettled }) {
    const { half, groundAt } = world, M = 2048, cell = 2 * half / M, T = world.vectors.trees;
    const newCanvas = () => { const c = document.createElement('canvas'); stage.append(c); return c; };
    const picture = newCanvas(), overlay = newCanvas(), pctx = picture.getContext('2d', { alpha: false }), octx = overlay.getContext('2d');
    if (!pctx || !octx) throw new Error('no 2D canvas');

    // ---------- the maps, and smaller copies of them for what is far away ----------
    const mips = [];
    for (let size = M; size >= 128; size /= 2) mips.push({ size, height: new Uint16Array(size * size), color: new Uint32Array(size * size), side: new Uint8Array(size * size) });
    const { height, color, side } = mips[0]; // side: 0 = ground, 1 = tree, more = wall and how much light it gets
    const light = new Uint8Array(M * M);     // light on the ground, 128 = as in the photo
    let zUnit = 1;                           // metres per unit of `height`, which starts at BASE
    const cellOf = v => Math.max(0, Math.min(M - 1, v | 0));
    const zAt = (x, y) => height[cellOf((half - y) / cell) * M + cellOf((x + half) / cell)] * zUnit + BASE;

    function buildHeights() {
        const { exag } = opts, { heights, n, step } = world;
        zUnit = (heights.reduce((a, b) => Math.max(a, b), 0) * exag + 80 - BASE) / 65535;
        const encode = z => (z - BASE) / zUnit;
        for (let j = 0, i = 0; j < M; j++) {
            const r = Math.min(n - 1.001, (j + 0.5) * cell / step), r0 = r | 0, fr = r - r0;
            for (let k = 0; k < M; k++, i++) {
                const c = Math.min(n - 1.001, (k + 0.5) * cell / step), c0 = c | 0, fc = c - c0, p = r0 * n + c0;
                height[i] = encode(((heights[p] * (1 - fc) + heights[p + 1] * fc) * (1 - fr) + (heights[p + n] * (1 - fc) + heights[p + n + 1] * fc) * fr) * exag);
            }
        }
        side.fill(0);
        // Light on the bare ground, before the objects are added
        const flat = SUN[2];
        for (let j = 0, i = 0; j < M; j++) for (let k = 0; k < M; k++, i++) {
            const nx = (height[k ? i - 1 : i] - height[k < M - 1 ? i + 1 : i]) * zUnit, ny = (height[j < M - 1 ? i + M : i] - height[j ? i - M : i]) * zUnit, nz = 2 * cell;
            light[i] = 128 * Math.max(0.6, Math.min(1.25, 1 + 0.8 * ((nx * SUN[0] + ny * SUN[1] + nz * SUN[2]) / Math.sqrt(nx * nx + ny * ny + nz * nz) - flat)));
        }
        if (opts.trees) addTrees(encode);
        if (opts.buildings) addBuildings(encode);
        // Shadows: one pass from the south-west, keeping the height below which the sun is hidden
        const hidden = new Float32Array(M + 1), drop = cell * Math.SQRT2 * SUN[2] / Math.hypot(SUN[0], SUN[1]) / zUnit, margin = 0.6 / zUnit;
        for (let j = M - 1; j >= 0; j--) for (let k = M - 1, i = j * M + k; k >= 0; k--, i--) {
            const limit = hidden[k] - drop, h = height[i];
            if (limit > h + margin) { if (!side[i]) light[i] *= 0.62; else if (side[i] === 1) color[i] = shade(color[i], 0.78); }
            hidden[k + 1] = limit > h ? limit : h;
        }
    }

    function addTrees(encode) {
        for (let t = 0; t < T.length; t += 4) {
            const x = T[t], y = T[t + 1], h = T[t + 2], R = Math.max(1.2, T[t + 3] / 2), top = groundAt(x, y) * opts.exag + h, depth = h * 0.8;
            const [hue, saturation, lightness] = treeColor(t / 4, h), [red, green, blue] = hslToRgb(hue, saturation * 0.85, lightness * 1.05);
            const cx = (x + half) / cell, cy = (half - y) / cell, rc = R / cell;
            for (let j = Math.max(0, Math.ceil(cy - rc)); j <= Math.min(M - 1, cy + rc); j++) for (let k = Math.max(0, Math.ceil(cx - rc)); k <= Math.min(M - 1, cx + rc); k++) {
                const dx = (k - cx) / rc, dy = (cy - j) / rc, q = dx * dx + dy * dy;
                if (q > 1) continue;
                const up = Math.sqrt(1 - q), i = j * M + k, z = encode(top - depth * (1 - up));
                if (side[i] && height[i] >= z) continue;
                height[i] = z;
                side[i] = 1;
                const grain = ((k * 73856093 ^ j * 19349663) >>> 3 & 15) / 15, s = 0.62 + 0.72 * Math.max(0, dx * SUN[0] + dy * SUN[1] + (up + 0.15) * SUN[2]) + 0.22 * (grain - 0.5);
                color[i] = pack(Math.min(255, red * s), Math.min(255, green * s), Math.min(255, blue * s));
            }
        }
    }

    function addBuildings(encode) {
        const roof = [176, 92, 66];
        for (const info of world.buildings) {
            const { eave } = world.wallsOf(info, opts.exag), ring = info.b.rings[0], xs = ring.map(p => p[0]), ys = ring.map(p => p[1]);
            const edges = info.b.rings.flatMap(r => r.slice(1).map((b, i) => [r[i], b]));
            for (let j = cellOf((half - Math.max(...ys)) / cell); j <= cellOf((half - Math.min(...ys)) / cell); j++) for (let k = cellOf((Math.min(...xs) + half) / cell); k <= cellOf((Math.max(...xs) + half) / cell); k++) {
                const x = (k + 0.5) * cell - half, y = half - (j + 0.5) * cell, rise = world.roofAt(info, x, y);
                if (rise < 0) continue;
                const at = (dx, dy) => { const z = world.roofAt(info, x + dx, y + dy); return z < 0 ? rise : z; }, i = j * M + k;
                const s = 0.45 + 0.75 * lit(at(-0.4, 0) - at(0.4, 0), at(0, -0.4) - at(0, 0.4), 0.8);
                height[i] = encode(eave + rise);
                color[i] = pack(roof[0] * s, roof[1] * s, roof[2] * s);
                // The wall below this cell faces the way of the nearest edge
                let best = Infinity, normal = [0, 1];
                for (const [a, b] of edges) {
                    const ex = b[0] - a[0], ey = b[1] - a[1], len2 = ex * ex + ey * ey || 1, u = Math.max(0, Math.min(1, ((x - a[0]) * ex + (y - a[1]) * ey) / len2)), px = a[0] + u * ex - x, py = a[1] + u * ey - y, d = px * px + py * py;
                    if (d < best && d > 1e-6) { best = d; normal = [px, py]; }
                }
                side[i] = 140 + 110 * lit(normal[0], normal[1], 0);
            }
        }
    }

    // The ground picture is smaller than the map: the browser enlarges it, strip by strip to save memory
    function buildColors() {
        const rows = 256, strip = Object.assign(document.createElement('canvas'), { width: M, height: rows }), ctx = strip.getContext('2d', { willReadFrequently: true });
        const k = ground.size / M;
        for (let from = 0; from < M; from += rows) {
            ctx.drawImage(ground.canvas, 0, from * k, ground.size, rows * k, 0, 0, M, rows);
            const pixels = new Uint32Array(ctx.getImageData(0, 0, M, rows).data.buffer);
            for (let p = 0, i = from * M; p < pixels.length; p++, i++) {
                if (side[i]) continue;
                const c = pixels[p], l = light[i];
                let r = (c & 255) * l >> 7, g = (c >> 8 & 255) * l >> 7, b = (c >> 16 & 255) * l >> 7;
                if (l > 128) { if (r > 255) r = 255; if (g > 255) g = 255; if (b > 255) b = 255; }
                color[i] = 255 << 24 | b << 16 | g << 8 | r;
            }
        }
        strip.width = 0;
        for (let m = 1; m < mips.length; m++) shrink(mips[m - 1], mips[m]);
    }
    function shrink(from, to) {
        const { size } = to, w = from.size, H = from.height, C = from.color, S = from.side;
        for (let j = 0, i = 0; j < size; j++) for (let k = 0, a = 2 * j * w; k < size; k++, i++, a += 2) {
            const b = a + 1, c = a + w, d = c + 1, ha = H[a], hb = H[b], hc = H[c], hd = H[d], ca = C[a], cb = C[b], cc = C[c], cd = C[d];
            to.height[i] = Math.max(ha, hb, hc, hd) * 0.5 + (ha + hb + hc + hd) * 0.125; // between the average and the highest, to keep the trees
            to.color[i] = 255 << 24 | ((ca >> 16 & 255) + (cb >> 16 & 255) + (cc >> 16 & 255) + (cd >> 16 & 255) >> 2) << 16
                | ((ca >> 8 & 255) + (cb >> 8 & 255) + (cc >> 8 & 255) + (cd >> 8 & 255) >> 2) << 8 | (ca & 255) + (cb & 255) + (cc & 255) + (cd & 255) >> 2;
            to.side[i] = Math.max(S[a], S[b], S[c], S[d]);
        }
    }

    // ---------- camera ----------
    const cam = { ...startCamera };
    let eye = null; // position, and the three axes of the view
    function placeEye() {
        cam.tilt = Math.max(0.12, Math.min(1.5, cam.tilt));
        cam.distance = Math.max(30, Math.min(2200, cam.distance));
        const far = Math.hypot(cam.x, cam.y), most = half * 1.2;
        if (far > most) { cam.x *= most / far; cam.y *= most / far; }
        const flat = cam.distance * Math.cos(cam.tilt), tz = groundAt(cam.x, cam.y) * opts.exag, x = cam.x + flat * Math.sin(cam.turn), y = cam.y - flat * Math.cos(cam.turn);
        const floor = Math.max(groundAt(x, y) * opts.exag, world.inSquare(x, y) ? zAt(x, y) : -Infinity) + 4, z = Math.max(floor, tz + cam.distance * Math.sin(cam.tilt));
        const tilt = Math.atan2(z - tz, flat), fx = -Math.sin(cam.turn), fy = Math.cos(cam.turn), c = Math.cos(tilt), s = Math.sin(tilt);
        eye = { x, y, z, tilt, forward: [fx * c, fy * c, -s], right: [fy, -fx, 0], up: [fx * s, fy * s, c] };
    }
    // Position on the stage, in CSS pixels
    function project(x, y, z) {
        const d = [x - eye.x, y - eye.y, z - eye.z], dot = a => a[0] * d[0] + a[1] * d[1] + a[2] * d[2], depth = dot(eye.forward);
        if (depth < 1) return null;
        const f = stage.clientHeight / 2 / HALF_FOV / depth;
        return [stage.clientWidth / 2 + dot(eye.right) * f, stage.clientHeight / 2 - dot(eye.up) * f, depth];
    }

    // ---------- the picture ----------
    let image = null, pixels = null, lookup = null, rays = null, layout = null, layoutKey = '';
    // Which ray each pixel is on. It only depends on the size of the picture and on the tilt.
    function prepare(w, h) {
        const key = `${w} ${h} ${eye.tilt.toFixed(5)}`;
        if (key === layoutKey) return;
        layoutKey = key;
        if (image?.width !== w || image.height !== h) {
            picture.width = w; picture.height = h;
            image = pctx.createImageData(w, h);
            pixels = new Uint32Array(image.data.buffer);
            lookup = new Uint32Array(w * h);
        }
        const c = Math.cos(eye.tilt), s = Math.sin(eye.tilt), unit = 2 * HALF_FOV / h, side = unit * w / 2, top = HALF_FOV;
        const turnAt = (u, v) => Math.atan2(u, c + v * s), riseAt = (u, v) => bend((v * c - s) / Math.hypot(u, c + v * s));
        const nadir = c - top * s <= 0.02; // looking almost straight down: all the directions are in the picture
        const wide = nadir ? Math.PI : Math.max(turnAt(side, -top), turnAt(side, top)) + 0.01;
        const perTurn = Math.min(1 / unit, 1 / unit * Math.max(0.35, c) * 1.15), columns = Math.ceil(2 * wide * perTurn) + 1;
        const low = nadir ? -2 : Math.min(riseAt(0, -top), riseAt(side, -top)) - 0.01, high = Math.max(riseAt(0, top), riseAt(side, top)) + 0.01;
        const perRise = 1 / unit, rows = Math.ceil((high - low) * perRise) + 2;
        if (!rays || rays.length < columns * rows) rays = new Uint32Array(Math.ceil(columns * rows * 1.2));
        layout = { columns, rows, wide, perTurn, low, perRise, unit };
        const middle = w >> 1;
        for (let j = 0; j < h; j++) {
            const v = top - (j + 0.5) * unit, ahead = c + v * s, rise = v * c - s;
            for (let i = middle; i < w; i++) {
                const u = (i + 0.5 - w / 2) * unit, across = Math.atan2(u, ahead), slope = rise / Math.sqrt(u * u + ahead * ahead);
                const row = Math.max(0, Math.min(rows - 1, ((slope > -1 ? slope : -2 - 1 / slope) - low) * perRise | 0));
                lookup[j * w + i] = Math.min(columns - 1, (across + wide) * perTurn | 0) * rows + row;
                lookup[j * w + w - 1 - i] = Math.max(0, (wide - across) * perTurn | 0) * rows + row;
            }
        }
    }

    function render(scale) {
        const w = Math.max(80, Math.round(stage.clientWidth * scale)), h = Math.max(80, Math.round(stage.clientHeight * scale));
        placeEye();
        prepare(w, h);
        const { columns, rows, wide, perTurn, low, perRise, unit } = layout, size0 = M - 1e-3;

        // The steps are the same in every direction: longer when farther, on a smaller map
        const above = Math.max(4, eye.z - groundAt(eye.x, eye.y) * opts.exag), reach = Math.hypot(Math.abs(eye.x) + half, Math.abs(eye.y) + half);
        const steps = [];
        for (let t = 0.3; t < reach;) {
            const away = Math.sqrt(t * t + above * above), len = Math.max(cell * 0.6, away * unit * 1.1);
            steps.push([t, Math.max(0, Math.min(mips.length - 1, Math.floor(Math.log2(len * 1.35 / cell)))), len]);
            t += len;
        }
        const count = steps.length, dist = new Float32Array(count), level = new Uint8Array(count), jump = new Float32Array(count), fog = new Uint16Array(count);
        steps.forEach(([t, m, len], i) => { dist[i] = t; level[i] = m; jump[i] = 0.7 + len * 1.1; fog[i] = 256 * Math.max(0, Math.min(0.85, (t - 1100) / 1800)); });

        rays.fill(SKY_COLOR, 0, columns * rows);
        const forward = Math.atan2(eye.forward[0], eye.forward[1]);
        for (let column = 0; column < columns; column++) {
            const angle = forward + (column + 0.5) / perTurn - wide, dx = Math.sin(angle) / cell, dy = -Math.cos(angle) / cell, x0 = (eye.x + half) / cell, y0 = (half - eye.y) / cell;
            // The part of this line that is over the square
            let from = 0, to = Infinity;
            for (const [p, d] of [[x0, dx], [y0, dy]]) {
                if (Math.abs(d) < 1e-9) { if (p < 0 || p >= size0) to = -1; continue; }
                const a = -p / d, b = (size0 - p) / d;
                from = Math.max(from, Math.min(a, b)); to = Math.min(to, Math.max(a, b));
            }
            if (to <= from) continue;
            const start = column * rows;
            let i = 0, top = 0, before = 1e9;
            if (from > 0) { // seen from outside: the cut side of the ground
                let a = 0, b = count;
                while (a < b) { const mid = a + b >> 1; if (dist[mid] < from) a = mid + 1; else b = mid; }
                i = a;
                top = Math.max(0, (bend((BASE - eye.z) / from) - low) * perRise | 0);
                const z = height[cellOf(y0 + (from + 0.01) * dy) * M + cellOf(x0 + (from + 0.01) * dx)] * zUnit + BASE, row = Math.min(rows - 1, (bend((z - eye.z) / from) - low) * perRise | 0);
                if (row > top) { rays.fill(EARTH_COLOR, start + top, start + row); top = row; }
            }
            for (; i < count && top < rows - 1; i++) {
                const t = dist[i];
                if (t >= to) break;
                const m = level[i], map = mips[m], at = (y0 + t * dy >> m) * map.size + (x0 + t * dx >> m);
                const z = map.height[at] * zUnit + BASE, slope = (z - eye.z) / t, risen = z - before;
                before = z;
                let row = ((slope > -1 ? slope : -2 - 1 / slope) - low) * perRise | 0;
                if (row <= top) continue;
                if (row >= rows) row = rows - 1;
                let c = map.color[at];
                const s = map.side[at];
                if (s > 1 && risen > jump[i]) c = pack(s, s * 0.95, s * 0.86); // a wall
                else if (s === 1 && risen > jump[i] + 1.5) { // under the crown of a tree, darker near the ground
                    const middle = top + ((row - top) * 0.55 | 0), dark = shade(c, 0.5);
                    for (let p = start + top; p < start + middle; p++) rays[p] = dark;
                    top = middle;
                    c = shade(c, 0.78);
                }
                const f = fog[i];
                if (f) c = 255 << 24 | (c >> 16 & 255) * (256 - f) + SKY[2] * f >> 8 << 16 | (c >> 8 & 255) * (256 - f) + SKY[1] * f >> 8 << 8 | (c & 255) * (256 - f) + SKY[0] * f >> 8;
                for (let p = start + top; p < start + row; p++) rays[p] = c;
                top = row;
            }
        }
        for (let p = 0; p < pixels.length; p++) pixels[p] = rays[lookup[p]];
        pctx.putImageData(image, 0, 0);
        drawOverlay();
    }

    // ---------- over the picture: names, and the drawing in progress ----------
    let places = [], me = null; // see view3d-labels.js
    const dot = drawMe();
    function drawOverlay() {
        const ratio = Math.min(2, window.devicePixelRatio || 1), W = stage.clientWidth, H = stage.clientHeight;
        if (overlay.width !== Math.round(W * ratio) || overlay.height !== Math.round(H * ratio)) { overlay.width = Math.round(W * ratio); overlay.height = Math.round(H * ratio); }
        octx.setTransform(ratio, 0, 0, ratio, 0, 0);
        octx.clearRect(0, 0, W, H);
        const sketch = app.drawing;
        if (sketch?.points.length) {
            const at = sketch.points.map(p => { const [x, y] = world.toLocal(p[0], p[1]); return project(x, y, groundAt(x, y) * opts.exag); }), color = sketch.color || 'red', zone = sketch.kind === 'zone' && at.length > 2;
            octx.lineJoin = 'round';
            if (at.every(Boolean) && at.length > 1) {
                octx.beginPath();
                at.forEach((p, i) => i ? octx.lineTo(p[0], p[1]) : octx.moveTo(p[0], p[1]));
                if (zone) { octx.closePath(); octx.globalAlpha = 0.35; octx.fillStyle = color; octx.fill(); octx.globalAlpha = 1; }
                octx.setLineDash([7, 5]); octx.strokeStyle = color; octx.lineWidth = 3; octx.stroke(); octx.setLineDash([]);
            }
            at.forEach((p, i) => {
                if (!p) return;
                octx.beginPath(); octx.arc(p[0], p[1], i === at.length - 1 ? 7 : 5, 0, 2 * Math.PI);
                octx.fillStyle = '#fff'; octx.fill(); octx.strokeStyle = color; octx.lineWidth = 2; octx.stroke();
            });
        }
        if (me) {
            const onGround = ([x, y]) => project(x, y, groundAt(x, y) * opts.exag), middle = onGround([me.x, me.y]);
            octx.beginPath();
            let before = null;
            for (const point of meCircle(me, half)) { // what is behind the camera is left out
                const p = onGround(point);
                if (p) { if (before) octx.lineTo(p[0], p[1]); else octx.moveTo(p[0], p[1]); }
                before = p;
            }
            octx.strokeStyle = ME_COLOR; octx.lineWidth = 1.5; octx.stroke();
            if (middle) octx.drawImage(dot, middle[0] - ME / 2, middle[1] - ME / 2, ME, ME);
        }
        for (const p of places) {
            const foot = project(p.label.x, p.label.y, groundAt(p.label.x, p.label.y) * opts.exag);
            p.seen = !!foot;
            if (foot) { p.x = foot[0]; p.foot = foot[1]; p.y = foot[1] - STEM - PIN / 2; p.depth = foot[2]; }
        }
        arrange(places);
        const far = places.filter(p => p.seen).sort((a, b) => !!a.main - !!b.main || b.depth - a.depth);
        for (const p of far) if (p.named) octx.drawImage(p.name, nameLeft(p), p.y - NAME / 2, p.width, NAME);
        for (const p of far) {
            octx.beginPath(); octx.moveTo(p.x, p.foot); octx.lineTo(p.x, p.foot - STEM);
            octx.strokeStyle = '#1b211e'; octx.lineWidth = 1.5; octx.stroke();
            octx.drawImage(p.pin, p.x - PIN / 2, p.y - PIN / 2, PIN, PIN);
        }
    }

    // ---------- when to draw: small and fast while something moves, sharp when it stops ----------
    let running = false, dirty = true, sharp = false, lastMove = 0, startedAt = 0, settled = false, moving = 0.5, perPixel = 0, rebuild = 0;
    const spin = { turn: 0, tilt: 0, at: 0 }, stats = { moving: [], sharp: [] };
    const touch = () => { dirty = true; };
    function draw(scale, list) {
        const t0 = performance.now();
        render(scale);
        const ms = performance.now() - t0;
        perPixel = ms / pixels.length;
        list.push(ms);
        if (list.length > 200) list.shift();
        return ms;
    }
    function frame(now) {
        if (!running) return;
        requestAnimationFrame(frame);
        try {
            if (!pointers.size && Math.abs(spin.turn) + Math.abs(spin.tilt) > 0.0006) {
                cam.turn += spin.turn; cam.tilt += spin.tilt;
                spin.turn *= 0.82; spin.tilt *= 0.82;
                dirty = true;
            }
            if (dirty) {
                dirty = sharp = false;
                lastMove = now;
                const ms = draw(moving, stats.moving);
                if (ms > 40) moving = Math.max(0.3, moving * 0.85); else if (ms < 14) moving = Math.min(1, moving * 1.1);
            } else if (!sharp && now - lastMove > 160) {
                sharp = true;
                const affordable = Math.sqrt(250 / (perPixel * stage.clientWidth * stage.clientHeight)); // at most about a quarter of a second
                draw(Math.max(moving, Math.min(window.devicePixelRatio || 1, 2, Math.max(0.75, affordable))), stats.sharp);
            }
        } catch (err) { running = false; onFail(err); return; }
        startedAt ||= now;
        if (!settled && now - startedAt > 2000) { settled = true; onSettled(0); }
    }

    // ---------- gestures: the same as the WebGL levels ----------
    const pointers = new Map();
    overlay.addEventListener('contextmenu', e => e.preventDefault());
    overlay.addEventListener('pointerdown', e => {
        overlay.setPointerCapture?.(e.pointerId);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, move: e.pointerType === 'mouse' && (e.button !== 0 || e.ctrlKey || e.shiftKey) });
        spin.turn = spin.tilt = 0;
    });
    const up = e => { pointers.delete(e.pointerId); if (e.timeStamp - spin.at > 60) spin.turn = spin.tilt = 0; }; // the finger had stopped
    overlay.addEventListener('pointerup', up);
    overlay.addEventListener('pointercancel', up);
    const pan = (dx, dy) => {
        const k = 2 * cam.distance * HALF_FOV / stage.clientHeight, ahead = dy * k / Math.max(0.45, Math.sin(cam.tilt)), across = -dx * k, fx = -Math.sin(cam.turn), fy = Math.cos(cam.turn);
        cam.x += fx * ahead + fy * across;
        cam.y += fy * ahead - fx * across;
    };
    overlay.addEventListener('pointermove', e => {
        const p = pointers.get(e.pointerId);
        if (!p) return;
        const dx = e.clientX - p.x, dy = e.clientY - p.y;
        if (pointers.size === 1 && !p.move) {
            const k = 2 * Math.PI / stage.clientHeight;
            spin.turn = -dx * k; spin.tilt = dy * k; spin.at = e.timeStamp;
            cam.turn += spin.turn; cam.tilt += spin.tilt;
        } else if (pointers.size === 1) pan(dx, dy);
        else if (pointers.size === 2) {
            const other = [...pointers].find(([id]) => id !== e.pointerId)[1], was = Math.hypot(p.x - other.x, p.y - other.y), is = Math.hypot(e.clientX - other.x, e.clientY - other.y);
            if (was > 10 && is > 10) cam.distance *= was / is;
            pan(dx / 2, dy / 2);
        }
        p.x = e.clientX; p.y = e.clientY;
        touch();
    });
    overlay.addEventListener('wheel', e => {
        e.preventDefault();
        cam.distance *= Math.exp(Math.max(-120, Math.min(120, e.deltaMode ? e.deltaY * 30 : e.deltaY)) * 0.0005);
        touch();
    }, { passive: false });

    const build = () => { buildHeights(); buildColors(); touch(); };
    build();
    placeEye();
    return {
        stats, // for the tests
        project: (x, y) => { const p = project(x, y, groundAt(x, y) * opts.exag); return p && p.slice(0, 2); },
        start() { if (running) return; running = true; startedAt = 0; touch(); requestAnimationFrame(frame); },
        stop() { running = false; },
        resize: touch,
        setCamera(c) { Object.assign(cam, c); spin.turn = spin.tilt = 0; touch(); },
        getCamera: () => ({ ...cam }),
        setLabels(list) {
            const before = new Map(places.map(p => [p.label.drawing?.id, p.named]));
            places = list.map(label => { const name = drawName(label); return { label, main: label.main, width: label.text ? name.width : 0, named: before.get(label.drawing?.id), pin: drawPin(label), name: name.canvas }; });
            touch();
        },
        setMe(position) { me = position; if (eye) drawOverlay(); },
        update(what) {
            if (what === 'ground') { buildColors(); touch(); }
            else if (what === 'sketch') { if (eye) drawOverlay(); }
            else { clearTimeout(rebuild); rebuild = setTimeout(build, 120); } // the slider sends many changes
        },
        pick(px, py, groundOnly) {
            const sign = !groundOnly && signAt(places, px, py);
            if (sign) return { x: sign.label.x, y: sign.label.y, label: sign.label };
            // Walk along the line of sight until it goes under the map
            const u = (px - stage.clientWidth / 2) / (stage.clientHeight / 2) * HALF_FOV, v = (stage.clientHeight / 2 - py) / (stage.clientHeight / 2) * HALF_FOV;
            const d = eye.forward.map((f, i) => f + u * eye.right[i] + v * eye.up[i]), at = t => [eye.x + d[0] * t, eye.y + d[1] * t, eye.z + d[2] * t];
            const under = t => { const [x, y, z] = at(t); return world.inSquare(x, y) && z <= (groundOnly ? groundAt(x, y) * opts.exag : zAt(x, y)); };
            let t = 1, step = 1;
            while (t < 6000 && !under(t)) { step = Math.max(cell * 0.6, t * 0.002); t += step; }
            if (t >= 6000) return null;
            for (let a = t - step, k = 0; k < 12; k++) { const mid = (a + t) / 2; if (under(mid)) t = mid; else a = mid; }
            const [x, y] = at(t + 0.05);
            if (groundOnly) return { x, y };
            const kind = side[cellOf((half - y) / cell) * M + cellOf((x + half) / cell)];
            if (kind > 1) { const building = world.buildings.find(b => inRing(x, y, b.b.rings[0])); if (building) return { x, y, building }; }
            if (kind === 1) {
                let best = -1, most = -Infinity; // the highest crown over this point
                for (let i = 0; i < T.length; i += 4) {
                    const q = Math.hypot(T[i] - x, T[i + 1] - y) / Math.max(1.2, T[i + 3] / 2), z = groundAt(T[i], T[i + 1]) * opts.exag + T[i + 2] * (1 - 0.8 * (1 - Math.sqrt(Math.max(0, 1 - q * q))));
                    if (q <= 1.15 && z > most) { most = z; best = i; }
                }
                if (best >= 0) return { x: T[best], y: T[best + 1], tree: { height: T[best + 2], width: T[best + 3] } };
            }
            return { x, y };
        },
        dispose() { running = false; clearTimeout(rebuild); picture.width = overlay.width = 0; picture.remove(); overlay.remove(); mips.length = 0; }
    };
}
