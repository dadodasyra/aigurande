// A small fictional commune around [48, 7]: four square parcels of 1 ha that meet at the centre, and one further east.
const CENTRE = { lat: 48, lng: 7 };
const M_LAT = 111200, M_LNG = 111320 * Math.cos(48 * Math.PI / 180); // metres per degree, close enough here
const at = (east, north) => [CENTRE.lat + north / M_LAT, CENTRE.lng + east / M_LNG]; // metres from the centre -> [lat, lng]
const ring = corners => [...corners, corners[0]].map(([x, y]) => at(x, y).reverse()); // GeoJSON: [lng, lat], closed
const square = (x, y, size) => ring([[x, y], [x + size, y], [x + size, y + size], [x, y + size]]);

const parcel = (id, coordinates, contenance = 10000, type = 'Polygon') => ({
    type: 'Feature', id, geometry: { type, coordinates }, properties: { numero: String(Number(id.slice(-4))), contenance, arpente: false, created: '2015-03-02', updated: '2024-11-20' }
});
const PARCELS = { northWest: '670010000A0001', northEast: '670010000A0002', southWest: '670010000A0010', southEast: '670010000B0007', far: '67001000130047' };
const cadastre = {
    type: 'FeatureCollection', communes: { 67001: 'Testville' },
    features: [
        parcel(PARCELS.northWest, [square(-100, 0, 100)]), parcel(PARCELS.northEast, [square(0, 0, 100)]), parcel(PARCELS.southWest, [square(-100, -100, 100)]),
        parcel(PARCELS.southEast, [square(0, -100, 100), square(40, -60, 20)], 9600), // with a hole in the middle
        parcel(PARCELS.far, [[square(120, 0, 50)], [square(180, 0, 10)]], 2600, 'MultiPolygon') // in two parts
    ]
};
module.exports = { CENTRE, PARCELS, at, ring, square, parcel, cadastre };
