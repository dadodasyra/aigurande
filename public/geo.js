// Measures on [[lat, lng], ...] shapes
const EARTH = 6378137, RAD = Math.PI / 180;

export function pathLength(points) {
    let total = 0;
    for (let i = 1; i < points.length; i++) {
        const [a, b] = [points[i - 1], points[i]];
        const h = Math.sin((b[0] - a[0]) * RAD / 2) ** 2 + Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin((b[1] - a[1]) * RAD / 2) ** 2;
        total += 2 * EARTH * Math.asin(Math.sqrt(h));
    }
    return total;
}

export function area(points) { // m²
    let sum = 0;
    for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        sum += (b[1] - a[1]) * RAD * (2 + Math.sin(a[0] * RAD) + Math.sin(b[0] * RAD));
    }
    return Math.abs(sum * EARTH * EARTH / 2);
}

export function bounds(points) { // [south, west, north, east]
    const box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const [lat, lng] of points) {
        if (lat < box[0]) box[0] = lat;
        if (lng < box[1]) box[1] = lng;
        if (lat > box[2]) box[2] = lat;
        if (lng > box[3]) box[3] = lng;
    }
    return box;
}

export function contains(points, lat, lng) {
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
        const [ya, xa] = points[i], [yb, xb] = points[j];
        if ((ya > lat) !== (yb > lat) && lng < (xb - xa) * (lat - ya) / (yb - ya) + xa) inside = !inside;
    }
    return inside;
}

// Points of a regular grid that are inside the shape (about `count` in its bounding box)
export function samples(points, count = 400) {
    const [south, west, north, east] = bounds(points), found = [];
    const ratio = Math.cos(south * RAD) * (east - west) / (north - south || 1e-9);
    const rows = Math.max(3, Math.min(count, Math.round(Math.sqrt(count / (ratio || 1e-9))))), columns = Math.max(3, Math.round(count / rows));
    for (let r = 0; r < rows; r++) for (let c = 0; c < columns; c++) {
        const lat = south + (north - south) * (r + 0.5) / rows, lng = west + (east - west) * (c + 0.5) / columns;
        if (contains(points, lat, lng)) found.push([lat, lng]);
    }
    return found;
}

// Where to write the name of a zone: its centre of gravity when that is inside, else the inner point closest to it
export function labelPoint(points) {
    const [lat0, lng0] = points[0];
    let twice = 0, lat = 0, lng = 0;
    for (let i = 0; i < points.length; i++) {
        const a = [points[i][0] - lat0, points[i][1] - lng0], next = points[(i + 1) % points.length], b = [next[0] - lat0, next[1] - lng0];
        const cross = a[1] * b[0] - b[1] * a[0];
        twice += cross;
        lat += (a[0] + b[0]) * cross;
        lng += (a[1] + b[1]) * cross;
    }
    const centre = twice ? [lat0 + lat / (3 * twice), lng0 + lng / (3 * twice)] : [lat0, lng0];
    if (contains(points, ...centre)) return centre;
    const distance = p => (p[0] - centre[0]) ** 2 + (p[1] - centre[1]) ** 2;
    return samples(points).reduce((best, p) => !best || distance(p) < distance(best) ? p : best, null) || centre;
}

// Angle of the longest side, kept readable (-90° to 90°)
export function labelAngle(points) {
    let longest = 0, angle = 0;
    for (let i = 0; i < points.length; i++) {
        const a = points[i], b = points[(i + 1) % points.length];
        const dx = (b[1] - a[1]) * Math.cos(a[0] * RAD), dy = a[0] - b[0], length = Math.hypot(dx, dy);
        if (length > longest) { longest = length; angle = Math.atan2(dy, dx) / RAD; }
    }
    return Math.round(angle > 90 ? angle - 180 : angle <= -90 ? angle + 180 : angle);
}
