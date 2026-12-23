// Zooming with the wheel and the buttons. Every step is drawn by the page itself, so that the images, the parcels and
// the drawings move together (Leaflet's own animation stretches a picture of them, and draws them when it ends).
// One notch of the wheel = one zoom level: Leaflet's handler jumps two at a time on Linux, and races with a touchpad.
const PACE = 70;  // milliseconds to go about two thirds of the way
const NOTCH = 30; // milliseconds: some mice send several events per notch, no finger turns the wheel faster than this

export function setupZoom(map) {
    map.scrollWheelZoom.disable();
    let target = null, at = null, under = null, last = 0, current = 0; // target: null when nothing moves
    const place = (zoom, more) => { // puts the point `under` back at `at` on the screen
        current = zoom;
        const center = map.unproject(map.project(under, zoom).subtract(at).add(map.getSize().divideBy(2)), zoom);
        map._move(center, zoom, more); // the same private functions as Leaflet's own two-finger zoom
    };
    const end = () => {
        if (target === null) return;
        const zoom = target;
        target = null;
        place(zoom);
        map._moveEnd(true);
    };
    const frame = now => {
        if (target === null) return;
        if (map.getZoom() !== current) { target = null; return; } // something else moved the map meanwhile
        const zoom = target + (current - target) * Math.exp(-Math.max(0, Math.min(50, now - last)) / PACE);
        last = Math.max(last, now);
        if (Math.abs(target - zoom) < 0.01) { end(); return; }
        place(zoom, { pinch: true, round: false });
        requestAnimationFrame(frame);
    };
    map.on('dragstart', end);

    // point: on the screen, what stays in place. The middle by default.
    function zoomBy(levels, point = map.getSize().divideBy(2)) {
        const from = target ?? map.getZoom(), next = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), Math.round(from) + levels));
        if (next === from) return;
        at = point;
        under = map.containerPointToLatLng(point);
        if (target === null) {
            map._stop();
            current = map.getZoom();
            last = performance.now();
            map._moveStart(true, false);
            requestAnimationFrame(frame);
        }
        target = next;
        if (matchMedia('(prefers-reduced-motion: reduce)').matches) end();
    }

    let small = 0, before = 0, counted = 0;
    map.getContainer().addEventListener('wheel', e => {
        e.preventDefault();
        const move = e.deltaY * (e.deltaMode ? 40 : 1) * (e.ctrlKey ? 6 : 1); // ctrl: fingers pinched on a touchpad
        const pause = e.timeStamp - before;
        before = e.timeStamp;
        if (!move) return;
        // A mouse sends 120 per notch, or a multiple when the computer is busy. A touchpad sends many small moves.
        const whole = e.wheelDeltaY && e.wheelDeltaY % 120 === 0;
        let notches = Math.abs(move) >= 50 && (whole || pause >= 25) ? -(Math.round(move / 120) || Math.sign(move)) : 0;
        if (!notches) {
            small = Math.sign(small) === Math.sign(move) && pause < 1000 ? small + move : move;
            if (Math.abs(small) < 120) return;
            notches = -Math.sign(small);
        }
        small = 0;
        notches = Math.sign(notches) * Math.min(Math.abs(notches), Math.floor((e.timeStamp - counted) / NOTCH));
        if (!notches) return;
        counted = e.timeStamp;
        zoomBy(notches, map.mouseEventToContainerPoint(e));
    }, { passive: false });
    return zoomBy;
}
