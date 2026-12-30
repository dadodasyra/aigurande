// Places in the 3D view: a small round pin for each one, and its name only where there is room for it
import { PLACE_ICONS, colorOn } from './icons.js';

export const PIN = 24, NAME = 18, STEM = 14, GAP = 3; // on screen, in CSS pixels: pin, height of a name, stem under the pin, space between pin and name
const SHARP = 3; // pixels of these pictures per CSS pixel

function picture(width, height) {
    const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
    canvas.width = Math.ceil(width * SHARP); canvas.height = height * SHARP;
    ctx.scale(SHARP, SHARP);
    ctx.textBaseline = 'middle';
    return [canvas, ctx];
}
export function drawPin({ char, main, color }) {
    const [canvas, ctx] = picture(PIN, PIN), shape = (PLACE_ICONS[char] || (main && PLACE_ICONS['📌']))?.shape, middle = PIN / 2;
    ctx.beginPath(); ctx.arc(middle, middle, middle - 1, 0, 2 * Math.PI);
    ctx.fillStyle = main ? '#b3261e' : color; ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 1.75; ctx.stroke();
    ctx.fillStyle = main ? '#fff' : colorOn(color);
    if (shape) { ctx.translate(middle - 7, middle - 7); ctx.scale(14 / shape[0], 14 / shape[0]); ctx.fill(new Path2D(shape[1])); }
    else { ctx.font = '13px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.fillText(char || '•', middle, middle + 1); }
    return canvas;
}
export function drawName({ text, main }) { // the picture, and its width on screen
    const font = `600 ${main ? 14 : 13}px "Source Sans 3", system-ui, sans-serif`, probe = document.createElement('canvas').getContext('2d');
    probe.font = font;
    let short = String(text);
    while (short.length > 4 && probe.measureText(short).width > 150) short = short.slice(0, -2).trimEnd() + '…';
    const [canvas, ctx] = picture(probe.measureText(short).width + 6, NAME);
    ctx.font = font; ctx.lineJoin = 'round'; ctx.lineWidth = 3.5;
    ctx.strokeStyle = 'rgba(255, 255, 255, .92)'; ctx.strokeText(short, 3, NAME / 2 + 1);
    ctx.fillStyle = '#1b211e'; ctx.fillText(short, 3, NAME / 2 + 1);
    return { canvas, width: canvas.width / SHARP };
}

// ---------- position of the user: a dot, and a circle on the ground for how precise it is ----------
export const ME = 20, ME_COLOR = '#0b63d6'; // as on the 2D map
export function drawMe() {
    const [canvas, ctx] = picture(ME, ME);
    ctx.beginPath(); ctx.arc(ME / 2, ME / 2, ME / 2 - 2, 0, 2 * Math.PI);
    ctx.fillStyle = ME_COLOR; ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
    return canvas;
}
export function meCircle({ x, y, accuracy }, half) { // [[x, y]], closed, kept on the square
    const inside = v => Math.max(-half, Math.min(half, v));
    return Array.from({ length: 97 }, (_, i) => [inside(x + accuracy * Math.cos(i * Math.PI / 48)), inside(y + accuracy * Math.sin(i * Math.PI / 48))]);
}

// signs: [{ x, y (middle of the pin on screen), depth, seen, main, width (of the name), named }]. Sets `named` to 1 (name on the right), -1 (on the left) or 0:
// the centre of the project first, then the nearest. A name already shown needs a little less room, so that it doesn't flicker.
const pinBox = s => [s.x - PIN / 2, s.y - PIN / 2, s.x + PIN / 2, s.y + PIN / 2];
export const nameLeft = s => s.named < 0 ? s.x - PIN / 2 - GAP - s.width : s.x + PIN / 2 + GAP;
const nameBox = (s, margin = 0) => [nameLeft(s) - margin, s.y - NAME / 2 - margin, nameLeft(s) + s.width + margin, s.y + NAME / 2 + margin];
const overlap = (a, b) => a[0] < b[2] && a[2] > b[0] && a[1] < b[3] && a[3] > b[1];
export function arrange(signs) {
    const seen = signs.filter(s => s.seen).sort((a, b) => !!b.main - !!a.main || a.depth - b.depth), taken = seen.map(s => ({ box: pinBox(s), of: s }));
    for (const s of seen) {
        const before = s.named || 0, free = side => {
            s.named = side;
            const box = nameBox(s, side === before ? 0 : 5);
            return !taken.some(t => t.of !== s && overlap(box, t.box));
        };
        if (s.width && (before ? [before, -before] : [1, -1]).some(free)) taken.push({ box: nameBox(s), of: s });
        else s.named = 0;
    }
}
export function signAt(signs, px, py) { // wide enough for a finger
    const inside = (box, by) => px >= box[0] - by && px <= box[2] + by && py >= box[1] - by && py <= box[3] + by;
    return signs.filter(s => s.seen && (inside(pinBox(s), 8) || (s.named && inside(nameBox(s), 3))))
        .sort((a, b) => Math.hypot(a.x - px, a.y - py) - Math.hypot(b.x - px, b.y - py))[0] || null;
}
