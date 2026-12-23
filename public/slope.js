// Slopes: a grey image (grey = degrees x degScale) coloured here, so that the scale can be adjusted.
import * as L from './vendor/leaflet.js';
import { api, apiImage, projectStorage } from './common.js';
import { samples } from './geo.js';

export const MIN_RED = 5, MAX_RED = 45;
const OPACITY = 0.6;

function hsl(t) { // 0 flat (green) to 1 steep (red)
    return [120 * (1 - t), 0.85, 0.40 + 0.08 * Math.sin(Math.PI * t)];
}
function rgb(t) {
    const [h, s, l] = hsl(t), chroma = (1 - Math.abs(2 * l - 1)) * s, x = chroma * (1 - Math.abs(h / 60 % 2 - 1)), m = l - chroma / 2;
    return (h < 60 ? [chroma, x, 0] : [x, chroma, 0]).map(v => Math.round((v + m) * 255));
}
export const scaleCss = `linear-gradient(to right, ${Array.from({ length: 11 }, (_, i) => `rgb(${rgb(i / 10)}) ${i * 10}%`).join()})`;

export async function loadSlope(pane) {
    const [meta, img] = await Promise.all([api('/data/slope.json'), apiImage('/data/slope.png')]);
    const width = img.naturalWidth, height = img.naturalHeight, scale = meta.degScale || 4;
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    const image = ctx.getImageData(0, 0, width, height), grey = new Uint8Array(width * height), alpha = new Uint8Array(width * height);
    const radius = Math.min(width, height) / 2, feather = meta.featherPx || 8;
    const inCircle = (x, y) => (radius - Math.hypot(x + 0.5 - width / 2, y + 0.5 - height / 2)) / feather;
    for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) {
        grey[i] = image.data[i * 4];
        alpha[i] = Math.round(255 * OPACITY * Math.max(0, Math.min(1, inCircle(x, y))));
    }

    const saved = parseFloat(projectStorage.getItem('slopeMaxDeg'));
    const [[south, west], [north, east]] = meta.bounds;
    const layer = L.imageOverlay('data:image/gif;base64,R0lGODlhAQABAAAAACw=', meta.bounds, { pane, interactive: false });
    let busy = false, again = false, shown = null;
    const slope = {
        layer,
        maxDeg: Number.isFinite(saved) ? Math.min(MAX_RED, Math.max(MIN_RED, saved)) : Math.round(meta.maxDeg || 20),
        color: deg => rgb(Math.min(1, deg / slope.maxDeg)),
        setMax(deg) { slope.maxDeg = deg; projectStorage.setItem('slopeMaxDeg', deg); draw(); },
        // Average in degrees over a shape, or null when it is outside of the measured circle
        mean(points) {
            let sum = 0, n = 0;
            for (const [lat, lng] of samples(points, 200)) {
                const x = Math.floor((lng - west) / (east - west) * width), y = Math.floor((north - lat) / (north - south) * height);
                if (x < 0 || y < 0 || x >= width || y >= height || inCircle(x, y) < 0) continue;
                sum += grey[y * width + x] / scale;
                n++;
            }
            return n ? sum / n : null;
        }
    };
    function draw() {
        if (busy) { again = true; return; }
        busy = true;
        again = false;
        const colors = Array.from({ length: 256 }, (_, v) => slope.color(v / scale)), out = image.data;
        for (let i = 0, j = 0; i < grey.length; i++, j += 4) {
            const color = colors[grey[i]];
            out[j] = color[0]; out[j + 1] = color[1]; out[j + 2] = color[2]; out[j + 3] = alpha[i];
        }
        ctx.putImageData(image, 0, 0);
        canvas.toBlob(blob => {
            const old = shown;
            shown = URL.createObjectURL(blob);
            layer.setUrl(shown);
            if (old) setTimeout(() => URL.revokeObjectURL(old), 1000);
            busy = false;
            if (again) draw();
        });
    }
    draw();
    return slope;
}
