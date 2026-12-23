// Drawing or reshaping something point by point. The points come from the map, or from the 3D view.
import * as L from './vendor/leaflet.js';
import { icon } from './icons.js';
import { esc, hectares, metres } from './common.js';
import { area, pathLength } from './geo.js';

const NEEDED = { place: 1, line: 2, zone: 3 };
const HINTS = {
    zone: 'Touchez chaque coin de la zone', line: 'Touchez chaque point du tracé', place: 'Touchez l’endroit voulu',
    reshape: 'Glissez les points. Touchez-en un pour l’enlever.', move: 'Touchez le nouvel endroit'
};
let map = null, layer = null, shape = null, current = null;
const listeners = new Set();
export const onDraw = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const getDrawing = () => current; // { kind, points, color } or null

const bar = document.getElementById('draw-bar');
export function setupDrawing(leafletMap) {
    map = leafletMap;
    map.createPane('sketch').style.zIndex = 640;
    layer = L.featureGroup();
    map.on('click', e => { if (current && !current.reshape) addPoint(e.latlng.lat, e.latlng.lng); });
    bar.innerHTML = `<p><strong class="num"></strong><span class="muted small"></span></p>
        <button class="icon-btn" data-do="undo" aria-label="Annuler le dernier point" title="Annuler le dernier point">${icon('undo')}</button>
        <button class="icon-btn" data-do="redo" aria-label="Rétablir le point" title="Rétablir le point">${icon('redo')}</button>
        <button class="btn" data-do="cancel">Abandonner</button><button class="btn primary" data-do="finish">Terminer</button>`;
    bar.addEventListener('click', e => { const button = e.target.closest('[data-do]'); if (button) ({ undo, redo, cancel, finish })[button.dataset.do](); });
    document.addEventListener('keydown', e => {
        if (!current || document.querySelector('dialog[open]') || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
        const key = e.key.toLowerCase(), command = e.ctrlKey || e.metaKey;
        if (key === 'enter') finish();
        else if (key === 'escape') cancel();
        else if (key === 'backspace' || (command && key === 'z' && !e.shiftKey)) undo();
        else if (command && (key === 'y' || key === 'z')) redo();
        else return;
        e.preventDefault();
    });
}

// Resolves to the points, or to null when abandoned
export function startDrawing({ kind, points = null, color = '#a8281c' }) {
    cancel();
    return new Promise(resolve => {
        current = { kind, color, points: points ? points.map(p => [...p]) : [], reshape: !!points && kind !== 'place', move: !!points && kind === 'place', done: [], undone: [], resolve };
        document.body.classList.add('drawing-now');
        map.doubleClickZoom.disable();
        layer.addTo(map);
        bar.hidden = false;
        redraw();
    });
}
function stop(result) {
    const { resolve } = current;
    current = null;
    document.body.classList.remove('drawing-now');
    map.doubleClickZoom.enable();
    layer.clearLayers().remove();
    bar.hidden = true;
    listeners.forEach(fn => fn());
    resolve(result);
}
export function cancel() { if (current) stop(null); }
export function finish() { if (current && current.points.length >= NEEDED[current.kind]) stop(current.points); }

function remember() { current.done.push(current.points.map(p => [...p])); current.undone = []; }
function step(from, to) {
    if (!current?.[from].length) return;
    current[to].push(current.points);
    current.points = current[from].pop();
    redraw();
}
const undo = () => step('done', 'undone'), redo = () => step('undone', 'done');

const round = v => Math.round(v * 1e7) / 1e7;
export function addPoint(lat, lng) {
    if (!current) return;
    const last = current.points.at(-1);
    if (last && current.kind !== 'place' && pathLength([last, [lat, lng]]) < 0.3) return; // a double click
    remember();
    if (current.kind === 'place') current.points = [];
    current.points.push([round(lat), round(lng)]);
    redraw();
}

function describe() {
    const { kind, points, reshape, move } = current;
    const measure = kind === 'zone' && points.length > 2 ? `${hectares(area(points))} · contour ${metres(pathLength([...points, points[0]]))}`
        : kind !== 'place' && points.length > 1 ? metres(pathLength(points)) : { zone: 'Nouvelle zone', line: 'Nouveau tracé', place: move ? 'Déplacer' : 'Nouveau lieu' }[kind];
    bar.querySelector('strong').innerText = measure;
    bar.querySelector('p span').innerText = HINTS[reshape ? 'reshape' : move ? 'move' : kind];
    bar.querySelector('[data-do=undo]').disabled = !current.done.length;
    bar.querySelector('[data-do=redo]').disabled = !current.undone.length;
    bar.querySelector('[data-do=finish]').disabled = points.length < NEEDED[kind];
}
function redraw() {
    const { kind, points, color, reshape } = current;
    layer.clearLayers();
    const style = { color, weight: 3, pane: 'sketch', interactive: false, fillOpacity: 0.15 };
    shape = kind === 'zone' && points.length > 2 ? L.polygon(points, style) : L.polyline(points, style);
    layer.addLayer(shape);
    const handle = (point, className, size, events) => {
        const marker = L.marker(point, {
            pane: 'sketch', draggable: true, keyboard: false, bubblingMouseEvents: false,
            // The square that receives the finger is larger than the visible dot
            icon: L.divIcon({ className: 'map-handle', iconSize: [34, 34], html: `<i class="map-point ${className}" style="width:${size}px;height:${size}px;--c:${esc(color)}"></i>` })
        });
        for (const [name, fn] of Object.entries(events)) marker.on(name, fn);
        layer.addLayer(marker);
    };
    const drag = i => ({
        dragstart: remember,
        drag: e => { const { lat, lng } = e.target.getLatLng(); current.points[i] = [round(lat), round(lng)]; shape.setLatLngs(current.points); describe(); listeners.forEach(fn => fn()); },
        dragend: () => redraw()
    });
    points.forEach((point, i) => handle(point, '', 14, {
        ...drag(i),
        click: () => {
            if (reshape && points.length > NEEDED[kind]) { remember(); current.points.splice(i, 1); redraw(); }
            else if (!reshape && i === (kind === 'zone' ? 0 : points.length - 1)) finish(); // closes the zone, or ends the line
        }
    }));
    // Smaller handles in the middle of each side, to add a point there
    if (reshape && points.length < 200) points.forEach((a, i) => {
        const b = points[i + 1] || (kind === 'zone' ? points[0] : null);
        if (!b) return;
        const events = drag(i + 1);
        handle([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], 'middle', 9, { ...events, dragstart: () => { remember(); current.points.splice(i + 1, 0, [0, 0]); } });
    });
    describe();
    listeners.forEach(fn => fn());
}
