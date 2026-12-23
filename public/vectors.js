// Lines that keep their thickness, and are drawn beyond the edges of the screen, while the map zooms.
// Leaflet stretches the picture of the previous level instead, and draws the new one at the end.
import * as L from './vendor/leaflet.js';

// ---------- drawings, selection, sketch: Leaflet's SVG, where the shapes are scaled instead of the picture ----------
// Whole shapes, even those off the screen: Leaflet leaves them out, and they would only appear once an un-zoom is finished
const whole = { _clipPoints() { this._parts = this._rings; } };
L.Polyline.include(whole);
L.Polygon.include(whole);
export const SteadySvg = L.SVG.extend({ // with `vector-effect: non-scaling-stroke`, see style.css
    _initContainer() {
        L.SVG.prototype._initContainer.call(this);
        this._rootGroup.classList.add('leaflet-zoom-animated'); // same timing as the images when Leaflet animates
    },
    _update() {
        L.SVG.prototype._update.call(this);
        if (this._map._animatingZoom && this._origin) return;
        this._origin = this._map.getPixelOrigin();
        this._rootGroup.style.transform = 'translate(0px, 0px) scale(1)';
    },
    _updateTransform(center, zoom) {
        const scale = this._map.getZoomScale(zoom, this._zoom), { x, y } = this._origin.multiplyBy(scale).subtract(this._map._getNewPixelOrigin(center, zoom));
        this._rootGroup.style.transform = `translate(${x}px, ${y}px) scale(${scale})`;
    }
});

// ---------- parcels: thousands of them, on one canvas ----------
const UNIT = 20;    // outlines are kept in pixels of this zoom level, from the centre of the project
const CELL = 4096;  // grouped in squares of this size (about 400 m): only those on screen are drawn
const MARGIN = 0.2; // part of the screen drawn on each side, for when the map is dragged
const DURATION = 250, ease = p => { // Leaflet's animation: cubic-bezier(0, 0, 0.25, 1)
    let low = 0, high = 1;
    for (let i = 0; i < 20; i++) { const t = (low + high) / 2; if (0.75 * (1 - t) * t * t + t * t * t < p) low = t; else high = t; }
    return 3 * (1 - low) * low * low + low * low * low;
};

export const ParcelLayer = L.Layer.extend({
    initialize(center) {
        this._base = L.CRS.EPSG3857.latLngToPoint(L.latLng(center), UNIT);
        this._cells = new Map();
        this._shapes = new Map(); // id -> { path, box }
        this._marked = [];
    },
    add(id, rings) { // rings: [[[lng, lat], ...], ...]
        const path = new Path2D(), box = [Infinity, Infinity, -Infinity, -Infinity];
        for (const ring of rings) {
            ring.forEach(([lng, lat], i) => {
                const p = L.CRS.EPSG3857.latLngToPoint(L.latLng(lat, lng), UNIT), x = p.x - this._base.x, y = p.y - this._base.y;
                if (i) path.lineTo(x, y); else path.moveTo(x, y);
                box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y);
            });
            path.closePath();
        }
        const key = Math.floor((box[0] + box[2]) / 2 / CELL) + ' ' + Math.floor((box[1] + box[3]) / 2 / CELL);
        if (!this._cells.has(key)) this._cells.set(key, { path: new Path2D(), box: [...box] });
        const cell = this._cells.get(key);
        cell.path.addPath(path);
        for (const i of [0, 1]) { cell.box[i] = Math.min(cell.box[i], box[i]); cell.box[i + 2] = Math.max(cell.box[i + 2], box[i + 2]); }
        this._shapes.set(id, { path, box });
    },
    has(id) { return this._shapes.has(id); },
    setLook(look) { this._look = look; this._draw(); }, // { color, opacity, marked }
    setMarked(ids) { this._marked = [...ids].map(id => this._shapes.get(id)).filter(Boolean); this._draw(); },

    onAdd(map) {
        this._canvas = L.DomUtil.create('canvas', 'parcels', this.getPane());
        this._context = this._canvas.getContext('2d');
        this._place();
    },
    onRemove() { cancelAnimationFrame(this._frame); this._canvas.remove(); this._canvas = null; },
    getEvents() { return { viewreset: this._place, moveend: this._place, resize: this._place, zoom: this._still, move: this._dragged, zoomanim: this._follow }; },

    // Where the outlines go on the map pane for a view: position = unit × scale + (x, y)
    _viewOf(center, zoom) {
        const scale = 2 ** (zoom - UNIT), origin = this._map._getNewPixelOrigin(center, zoom);
        return { scale, x: this._base.x * scale - origin.x, y: this._base.y * scale - origin.y };
    },
    _place() { // the canvas over the screen
        cancelAnimationFrame(this._frame);
        const size = this._map.getSize(), ratio = Math.min(2, window.devicePixelRatio || 1), width = Math.round(size.x * (1 + 2 * MARGIN)), height = Math.round(size.y * (1 + 2 * MARGIN));
        this._corner = this._map.containerPointToLayerPoint(size.multiplyBy(-MARGIN)).round();
        this._size = L.point(width, height);
        this._ratio = ratio;
        L.DomUtil.setPosition(this._canvas, this._corner);
        if (this._canvas.width !== width * ratio || this._canvas.height !== height * ratio) {
            this._canvas.width = width * ratio; this._canvas.height = height * ratio;
            this._canvas.style.width = width + 'px'; this._canvas.style.height = height + 'px';
        }
        this._still();
    },
    _still() { this._view = this._viewOf(this._map.getCenter(), this._map.getZoom()); this._draw(); },
    _dragged() {
        const seen = L.bounds(this._map.containerPointToLayerPoint([0, 0]), this._map.containerPointToLayerPoint(this._map.getSize()));
        if (!L.bounds(this._corner, this._corner.add(this._size)).contains(seen)) this._place();
    },
    _follow(e) { // Leaflet animates (after two fingers, or towards an element): go along, picture by picture
        const from = this._view, to = this._viewOf(e.center, e.zoom);
        let start = 0;
        const step = now => {
            start ||= now;
            const p = ease(Math.min(1, (now - start) / DURATION)), mix = key => from[key] + (to[key] - from[key]) * p;
            this._view = { scale: mix('scale'), x: mix('x'), y: mix('y') };
            this._draw();
            if (now - start < DURATION) this._frame = requestAnimationFrame(step);
        };
        cancelAnimationFrame(this._frame);
        this._frame = requestAnimationFrame(step);
    },
    _draw() {
        if (!this._canvas || !this._view || !this._look) return;
        const ctx = this._context, { scale, x, y } = this._view, { x: left, y: top } = this._corner, ratio = this._ratio, { color, opacity, marked } = this._look;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, this._canvas.width, this._canvas.height);
        ctx.setTransform(ratio * scale, 0, 0, ratio * scale, ratio * (x - left), ratio * (y - top));
        const screen = [(left - x) / scale, (top - y) / scale, (left + this._size.x - x) / scale, (top + this._size.y - y) / scale];
        const seen = ({ box }) => box[0] <= screen[2] && box[2] >= screen[0] && box[1] <= screen[3] && box[3] >= screen[1];
        ctx.lineJoin = 'round';
        ctx.strokeStyle = color; ctx.globalAlpha = opacity; ctx.lineWidth = 1 / scale;
        for (const cell of this._cells.values()) if (seen(cell)) ctx.stroke(cell.path);
        const some = this._marked.filter(seen);
        ctx.fillStyle = ctx.strokeStyle = marked; ctx.lineWidth = 2 / scale; ctx.globalAlpha = 0.32;
        for (const { path } of some) ctx.fill(path, 'evenodd');
        ctx.globalAlpha = 1;
        for (const { path } of some) ctx.stroke(path);
    }
});
