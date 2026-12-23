// Stands in for the public map services (preloaded with --import): the project of the tests never touches the network.
// The ground is a plane that rises by 10 % towards the east, with a building, a pond, a road, a stream, a hedge and two trees.
// A file fake-ign.json in the current folder makes something fail: { cadastre: 'missing', relief: 'none' | 'down', hiccups: 2 }
import fs from 'node:fs';
import zlib from 'node:zlib';
import { createRequire } from 'node:module';

const { CENTRE, at, cadastre, ring } = createRequire(import.meta.url)('./fixtures.js');
const JPEG = Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDABQODxIPDRQSEBIXFRQYHjIhHhwcHj0sLiQySUBMS0dARkVQWnNiUFVtVkVGZIhlbXd7gYKBTmCNl4x9lnN+gXz/2wBDARUXFx4aHjshITt8U0ZTfHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHx8fHz/wAARCAAQABADASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAP/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAAAwT/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCICYb/2Q==', 'base64');
const TREES = [[50, 50, 12], [-60, 20, 8]]; // metres east and north of the centre, height

const setting = () => { try { return JSON.parse(fs.readFileSync('fake-ign.json', 'utf8')); } catch { return {}; } };
let hiccups = setting().hiccups || 0;

function heights(params, heightAt) { // 32 bit floats, row 0 = north
    const [south, west, north, east] = params.get('BBOX').split(',').map(Number), width = Number(params.get('WIDTH')), height = Number(params.get('HEIGHT'));
    const [topRow, rightColumn] = at(1, 1), perLat = 1 / (topRow - CENTRE.lat), perLng = 1 / (rightColumn - CENTRE.lng), data = new Float32Array(width * height);
    for (let r = 0; r < height; r++) for (let c = 0; c < width; c++) {
        data[r * width + c] = heightAt((west + (east - west) * (c + 0.5) / width - CENTRE.lng) * perLng, (north - (north - south) * (r + 0.5) / height - CENTRE.lat) * perLat);
    }
    return Buffer.from(data.buffer);
}
const inside = (x, y, [x0, y0, x1, y1]) => x > x0 && x < x1 && y > y0 && y < y1;
const BUILDING = [-30, -30, -10, -15], POND = [60, -80, 90, -50];
function vegetation(x, y) { // LiDAR: height above the ground of everything, buildings included
    if (inside(x, y, BUILDING)) return 7;
    if (inside(x, y, [74, -66, 76, -64])) return 9; // a stray point on the pond
    return Math.max(...TREES.map(([tx, ty, h]) => h * Math.exp(-((x - tx) ** 2 + (y - ty) ** 2) / 18)));
}

const rectangle = ([x0, y0, x1, y1]) => ({ type: 'Polygon', coordinates: [ring([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])] });
const path = points => ({ type: 'LineString', coordinates: points.map(([x, y]) => at(x, y).reverse()) });
const steps = (from, to, n) => Array.from({ length: n + 1 }, (_, i) => [from[0] + (to[0] - from[0]) * i / n, from[1] + (to[1] - from[1]) * i / n]);
const feature = (geometry, properties = {}) => ({ type: 'Feature', geometry, properties });
const BDTOPO = {
    batiment: [
        feature(rectangle(BUILDING), { cleabs: 'BATIMENT1', hauteur: 5, altitude_minimale_sol: 197, altitude_minimale_toit: 202, altitude_maximale_toit: 204, nature: 'Indifférenciée', usage_1: 'Résidentiel', usage_2: null, nombre_d_etages: '' }),
        feature(rectangle([240, 0, 280, 20]), { cleabs: 'BATIMENT2', hauteur: 5 }) // crosses the edge of the square
    ],
    troncon_de_route: [feature(path(steps([-1000, 120], [1000, 120], 100)), { largeur_de_chaussee: 5, nature: 'Route à 1 chaussée' })],
    troncon_hydrographique: [feature(path(steps([-200, -200], [200, -190], 10)), { fictif: false }), feature(path(steps([0, -200], [0, 200], 10)), { fictif: true })],
    surface_hydrographique: [feature(rectangle(POND))],
    haie: [feature(path(steps([-100, 100], [100, 100], 10)))]
};

globalThis.fetch = async input => {
    const url = new URL(input), { searchParams: params } = url, { cadastre: parcels, relief } = setting();
    if (hiccups-- > 0) throw new TypeError('fetch failed');
    const communeAt = (lat, lng) => lat < 42 ? [] : lng > at(400, 0)[1] ? [['67002', 'Voisinville']] : [['67001', 'Testville']]; // below 42: not in France
    if (url.host === 'geo.api.gouv.fr') return Response.json(communeAt(Number(params.get('lat')), Number(params.get('lon'))).map(([code, nom]) => ({ code, nom })));
    if (url.host === 'cadastre.data.gouv.fr') {
        if (parcels === 'missing' || !url.pathname.includes('/67/67001/')) return new Response('', { status: 404 });
        const tooFar = { ...cadastre.features[0], id: '670010000Z9999', geometry: { type: 'Polygon', coordinates: [ring([[5000, 0], [5100, 0], [5100, 100]])] } };
        return new Response(zlib.gzipSync(JSON.stringify({ type: 'FeatureCollection', features: [...cadastre.features, tooFar] })));
    }
    if (url.host === 'data.geopf.fr' && relief === 'down') return new Response('', { status: 503 });
    if (params.get('TYPENAMES')?.endsWith(':commune')) { // those that the circle touches
        const corners = params.get('CQL_FILTER').match(/\(\((.+)\)\)/)[1].split(',').map(point => point.split(' ').map(Number));
        return Response.json({ features: [...new Map(corners.flatMap(point => communeAt(...point)))].map(([code_insee, nom_officiel]) => ({ properties: { code_insee, nom_officiel } })) });
    }
    if (url.pathname === '/wfs/ows') return Response.json({ features: BDTOPO[params.get('TYPENAMES').split(':')[1]] });
    if (url.pathname === '/wms-r/wms') {
        const layer = params.get('LAYERS');
        if (layer === 'ORTHOIMAGERY.ORTHOPHOTOS') return new Response(JPEG);
        if (relief === 'none') return new Response(heights(params, () => -99999));
        return new Response(heights(params, layer.startsWith('IGNF_LIDAR') ? vegetation : x => 200 + x / 10));
    }
    throw new Error('A test asked for an unexpected address: ' + url);
};
