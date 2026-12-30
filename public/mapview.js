// The 2D map: backgrounds, parcels, slopes, drawings, position of the user
import * as L from './vendor/leaflet.js';
import { icon, placeLabel, placePin } from './icons.js';
import { esc, projectStorage, toast } from './common.js';
import { area, bounds, contains, labelAngle, labelPoint, samples } from './geo.js';
import { getDrawing } from './draw.js';
import { loadSlope } from './slope.js';
import { ParcelLayer, SteadySvg } from './vectors.js';
import { setupZoom } from './zoom.js';

export let map = null;
export let zoomBy = null;           // (levels), for the buttons
export let slope = null;            // see slope.js, null when the project has none
export const parcels = new Map();   // id -> { id, label, points, polygons, rings, box, area, town, properties }
let project = null, pick = () => {};
export const onPick = fn => { pick = fn; }; // called with 'parcel' or 'drawing', and the id

// ---------- background ----------
const ign = (layer, format) => `https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=${layer}&STYLE=normal&FORMAT=image/${format}&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}`;
export const BASES = {
    'Plan OpenStreetMap': { label: 'Plan', url: 'https://a.tile.openstreetmap.org/{z}/{x}/{y}.png', attribution: '© OpenStreetMap' },
    'Plan IGN': { label: 'Plan IGN', url: ign('GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2', 'png'), attribution: '© IGN' },
    'Satellite 1': { label: 'Photo IGN', url: ign('ORTHOIMAGERY.ORTHOPHOTOS', 'jpeg'), attribution: '© IGN', photo: true },
    'Satellite 2': { label: 'Photo Esri', url: 'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', attribution: '© Esri', photo: true }
};
// The same background from further away, kept under the sharp one: something is always there while the images of a new zoom level load
const Under = L.TileLayer.extend({
    _getTiledPixelBounds(center) { // one more image on each side
        const { min, max } = L.TileLayer.prototype._getTiledPixelBounds.call(this, center), { x, y } = this.getTileSize();
        return L.bounds(min.subtract([x, y]), max.add([x, y]));
    }
});
let tiles = null;
export let baseName = 'Plan OpenStreetMap';
export function setBase(name) {
    baseName = name;
    projectStorage.setItem('selectedBaseLayer', name);
    tiles?.remove();
    const { url, attribution } = BASES[name];
    tiles = L.layerGroup([
        ...[9, 12, 15].map(z => new Under(url, { pane: 'under', minZoom: z, maxZoom: 21, minNativeZoom: z, maxNativeZoom: z, zIndex: z, crossOrigin: true })),
        L.tileLayer(url, { crossOrigin: true, maxZoom: 21, maxNativeZoom: 19, attribution, keepBuffer: 4 })
    ]).addTo(map);
    parcelLayer?.setLook(parcelLook());
}
export function thumbnail(name) { // one tile of the project's centre
    const z = 15, n = 2 ** z, lat = project.lat * Math.PI / 180;
    const x = Math.floor((project.lng + 180) / 360 * n), y = Math.floor((1 - Math.log(Math.tan(lat) + 1 / Math.cos(lat)) / Math.PI) / 2 * n);
    return BASES[name].url.replace('{z}', z).replace('{x}', x).replace('{y}', y);
}

// ---------- set-up ----------
const narrow = matchMedia('(max-width: 760px)');
export function setupMap(p) {
    project = p;
    map = L.map('map', { zoomControl: false, maxZoom: 21 }).setView([p.lat, p.lng], p.zoom);
    map._createRenderer = options => new SteadySvg(options);
    zoomBy = setupZoom(map);
    map.attributionControl.setPrefix(false);
    for (const [name, z] of [['under', 150], ['slope', 350], ['selection', 420], ['drawings', 430], ['labels', 450]]) map.createPane(name).style.zIndex = z;
    for (const name of ['under', 'slope', 'selection', 'labels']) map.getPane(name).style.pointerEvents = 'none';
    L.control.scale({ imperial: false, position: 'bottomright' }).addTo(map);
    const scale = e => { // names of zones grow with the map
        const zoom = e?.zoom ?? map.getZoom();
        document.documentElement.style.setProperty('--map-scale', Math.min(2.5, 2 ** (zoom - 16)));
        map.getContainer().classList.toggle('near', zoom >= 17);
    };
    map.on('zoom zoomanim', scale);
    scale();
    const saved = projectStorage.getItem('selectedBaseLayer');
    setBase(BASES[saved] ? saved : baseName);
    L.marker([p.lat, p.lng], { icon: placeMark({ icon: p.icon, name: p.marker }, 'centre'), bubblingMouseEvents: true, zIndexOffset: 500 }).addTo(map)
        .on('click', () => { if (!getDrawing()) toast(p.marker); });
    return map;
}
const placeMark = (place, className = '') => L.divIcon({ className: 'map-place ' + className, iconSize: [30, 30], html: placePin(place) + (place.name ? `<b>${esc(place.name)}</b>` : '') });

function hiddenBy(panel) { // the part of the map covered by the side panel or the bottom sheet
    if (panel.hidden) return { paddingTopLeft: [30, 30], paddingBottomRight: [30, 30] };
    return narrow.matches ? { paddingTopLeft: [30, 30], paddingBottomRight: [30, panel.offsetHeight + 20] } : { paddingTopLeft: [panel.offsetWidth + 30, 30], paddingBottomRight: [70, 30] };
}
export function focusOn(points) {
    map.fitBounds(L.latLngBounds(points), { maxZoom: Math.max(17, Math.min(19, map.getZoom())), ...hiddenBy(document.getElementById('panel')) });
}
function keepVisible(points) { // moves the map only when needed
    map.panInside(points.length === 1 ? points[0] : labelPoint(points), hiddenBy(document.getElementById('panel')));
}
export const recentre = () => map.flyTo([project.lat, project.lng], project.zoom, { duration: 0.6 });

// ---------- parcels ----------
let parcelLayer = null, highlighted = new Set();
export let parcelsVisible = projectStorage.getItem('parcelsHidden') !== '1';
const PROJECT_COLOR = '#7a4fd0';
const parcelLook = () => ({ marked: PROJECT_COLOR, ...(BASES[baseName].photo ? { color: '#fff3b0', opacity: 0.75 } : { color: '#5b6b75', opacity: 0.8 }) });
// "C 516". In Alsace-Moselle the sections are numbers, that would be confused with the parcel's: "13 n° 47"
export function parcelLabel(id) {
    const section = id.slice(-6, -4).replace(/^0/, ''), number = String(Number(id.slice(-4)) || id.slice(-4));
    return /[A-Z]/.test(section) ? `${section} ${number}` : `${section} n° ${number}`;
}
export async function loadParcels(cadastre) { // the file, or a promise of it
    const { features, communes = {} } = await cadastre;
    parcelLayer = new ParcelLayer([project.lat, project.lng]);
    for (const feature of features) {
        const id = String(feature.id || feature.properties.id), { type, coordinates } = feature.geometry;
        const raw = type === 'MultiPolygon' ? coordinates : [coordinates], polygons = raw.map(polygon => polygon.map(ring => ring.map(([lng, lat]) => [lat, lng])));
        const points = polygons.map(polygon => polygon[0]).sort((a, b) => b.length - a.length)[0];
        parcelLayer.add(id, raw.flat());
        parcels.set(id, { id, label: parcelLabel(id), points, polygons, rings: polygons.flat(), box: bounds(points), area: Number(feature.properties.contenance) || Math.round(area(points)), town: communes[id.slice(0, 5)] || id.slice(0, 5), properties: feature.properties });
    }
    parcelLayer.setLook(parcelLook());
    parcelLayer.setMarked(highlighted);
    map.on('click', ({ originalEvent }) => {
        if (getDrawing() || !parcelsVisible || originalEvent.target.closest?.('.leaflet-interactive:not(.centre)')) return; // a drawing is on top
        const { lat, lng } = map.mouseEventToLatLng(originalEvent); // on the project's marker, Leaflet would give the marker's own position
        for (const p of parcels.values()) if (p.rings.reduce((inside, ring) => contains(ring, lat, lng) ? !inside : inside, false)) { pick('parcel', p.id); return; }
    });
    if (parcelsVisible) parcelLayer.addTo(map);
}
export function setParcelsVisible(visible) {
    parcelsVisible = visible;
    projectStorage.setItem('parcelsHidden', visible ? '0' : '1');
    if (visible) parcelLayer.addTo(map); else parcelLayer.remove();
}
const overlaps = (a, b) => a[0] <= b[2] && a[2] >= b[0] && a[1] <= b[3] && a[3] >= b[1];
const under = new Map();
export function parcelsUnder(points) { // ids of the parcels that a zone covers, the most covered first
    const key = JSON.stringify(points);
    if (!under.has(key)) {
        const box = bounds(points), candidates = [...parcels.values()].filter(p => overlaps(p.box, box)), hits = new Map(), grid = samples(points);
        for (const [lat, lng] of grid) {
            const parcel = candidates.find(p => contains(p.points, lat, lng));
            if (parcel) hits.set(parcel.id, (hits.get(parcel.id) || 0) + 1);
        }
        // A few percent is only the imprecision of the drawing, unless it is a good part of a small parcel
        const share = area(points) / (grid.length || 1);
        under.set(key, [...hits].filter(([id, n]) => n >= grid.length * 0.03 || n * share >= parcels.get(id).area * 0.25).sort((a, b) => b[1] - a[1]).map(([id]) => id));
    }
    return under.get(key);
}
const slopes = new Map();
export function meanSlope(key, points) { // cached: the table asks for thousands of them
    if (!slope) return null;
    if (!slopes.has(key)) slopes.set(key, slope.mean(points));
    return slopes.get(key);
}

export let slopeVisible = projectStorage.getItem('topoVisible') === '1';
export async function loadSlopes() {
    slope = await loadSlope('slope');
    if (slopeVisible) slope.layer.addTo(map);
}
export function setSlopeVisible(visible) {
    slopeVisible = visible;
    projectStorage.setItem('topoVisible', visible ? '1' : '0');
    if (visible) slope.layer.addTo(map); else slope.layer.remove();
}

// ---------- drawings ----------
// Places without a category go by their symbol
export const groupName = d => d.category || (d.kind === 'place' ? placeLabel(d.icon) : '');
export const groupOf = d => `${d.kind}:${groupName(d)}`;
let hidden = new Set(JSON.parse(projectStorage.getItem('hiddenGroups') || '[]'));
export const isVisible = drawing => !hidden.has(groupOf(drawing));
export const isGroupHidden = group => hidden.has(group);
export function setGroupHidden(group, hide) {
    if (hide) hidden.add(group); else hidden.delete(group);
    projectStorage.setItem('hiddenGroups', JSON.stringify([...hidden]));
}

const shown = new Map(); // id -> { signature, layers }
const drawingLayer = L.featureGroup();
let without = null;
export function hideWhileEditing(id) { without = id; }
function build(d) {
    const color = d.color || 'red', layers = [];
    if (d.kind === 'place') layers.push(L.marker(d.points[0], { icon: placeMark(d), bubblingMouseEvents: true, title: d.name }));
    else if (d.kind === 'line') {
        layers.push(L.polyline(d.points, { pane: 'drawings', color, weight: 4, interactive: false }));
        layers.push(L.polyline(d.points, { pane: 'drawings', weight: 24, opacity: 0 })); // easier to touch than a thin line
    } else {
        layers.push(L.polygon(d.points, { pane: 'drawings', color, weight: 2.5, fillOpacity: 0.18 }));
        const text = d.name || d.category;
        if (text) layers.push(L.marker(labelPoint(d.points), {
            pane: 'labels', interactive: false, keyboard: false,
            icon: L.divIcon({ className: 'map-label', html: `<span style="--c:${esc(color)};--angle:${labelAngle(d.points)}deg">${esc(text)}</span>` })
        }));
    }
    layers.forEach(l => l.on('click', () => { if (!getDrawing()) pick('drawing', d.id); }));
    return layers;
}
export function renderDrawings(state) {
    drawingLayer.addTo(map);
    const visible = state.drawings.filter(d => isVisible(d) && d.id !== without), ids = new Set(visible.map(d => d.id));
    for (const [id, item] of shown) if (!ids.has(id)) { item.layers.forEach(l => drawingLayer.removeLayer(l)); shown.delete(id); }
    let changed = false;
    for (const d of visible) {
        const signature = JSON.stringify([d.points, d.color, d.name, d.category, d.icon]), old = shown.get(d.id);
        if (old?.signature === signature) continue;
        old?.layers.forEach(l => drawingLayer.removeLayer(l));
        const layers = build(d);
        layers.forEach(l => drawingLayer.addLayer(l));
        shown.set(d.id, { signature, layers });
        changed = true;
    }
    // The smallest zones on top, so that they can be touched inside a large one, and the lines above them
    if (changed) visible.filter(d => d.kind !== 'place').map(d => [d.kind === 'line' ? 0 : area(d.points), d.id]).sort((a, b) => b[0] - a[0])
        .forEach(([, id]) => shown.get(id).layers.forEach(l => l.bringToFront?.()));

    const before = highlighted;
    highlighted = state.highlighted;
    if (before.size !== highlighted.size || [...highlighted].some(id => !before.has(id))) parcelLayer?.setMarked(highlighted);
}

let selection = null;
export function select(points, kind) { // outlines what the panel is about; null to clear
    selection?.remove();
    selection = null;
    if (!points) return;
    const style = { pane: 'selection', color: '#e8720c', interactive: false };
    selection = kind === 'place' ? L.marker(points[0], { ...style, icon: L.divIcon({ className: 'map-ring', iconSize: [50, 50] }), keyboard: false })
        : kind === 'line' ? L.polyline(points, { ...style, weight: 12, opacity: 0.6 }) : L.polygon(points, { ...style, weight: 6, opacity: 0.9, fillOpacity: 0.1 });
    selection.addTo(map);
    keepVisible(points);
}

// ---------- position of the user ----------
export let me = null; // { lat, lng, accuracy (metres) }, null until it is known
let shownMe = null, watching = false, wanted = null; // wanted: what to do with the position once it is found
const meListeners = new Set();
export const onMe = fn => { meListeners.add(fn); return () => meListeners.delete(fn); };
const watchMe = () => { if (!watching) { watching = true; map.locate({ watch: true, enableHighAccuracy: true, maximumAge: 5000 }); } };
export function findMe(then) { // asked by the user: then() is called now if the position is known, or as soon as it is
    wanted = me ? null : then;
    if (me) then(me);
    watchMe();
}
export function setupLocation(button) {
    const show = on => { button.setAttribute('aria-pressed', on); button.innerHTML = icon(on ? 'locateOn' : 'locate'); };
    show(false);
    map.on('locationfound', e => {
        me = { lat: e.latlng.lat, lng: e.latlng.lng, accuracy: e.accuracy };
        shownMe?.remove();
        shownMe = L.featureGroup([
            L.circle(e.latlng, { radius: e.accuracy, pane: 'selection', color: '#0b63d6', weight: 1, fillOpacity: 0.1, interactive: false }),
            L.marker(e.latlng, { icon: L.divIcon({ className: 'map-me', iconSize: [20, 20] }), interactive: false, keyboard: false })
        ]).addTo(map);
        show(true);
        const then = wanted;
        wanted = null;
        then?.(me);
        meListeners.forEach(fn => fn(me));
    });
    map.on('locationerror', e => {
        if (e.code === 1) { watching = false; map.stopLocate(); }
        if (!wanted) return;
        wanted = null;
        toast(e.code === 1 ? 'La position est bloquée. Autorisez-la dans les réglages du navigateur.' : 'Position introuvable pour l’instant.', 5000);
    });
    button.onclick = () => findMe(() => map.flyTo([me.lat, me.lng], Math.max(17, map.getZoom()), { duration: 0.6 }));
    // Already allowed on an earlier visit: show it without being asked
    navigator.permissions?.query({ name: 'geolocation' }).then(p => { if (p.state === 'granted') watchMe(); }).catch(() => {});
}
