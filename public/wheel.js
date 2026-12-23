// One notch of the wheel = one zoom level. Leaflet's own handler jumps two at a time on Linux,
// forgets the notches that come during its animation, and races with a touchpad.
export function calmWheel(map) {
    map.scrollWheelZoom.disable();
    let small = 0, last = 0, waiting = 0, at = null, moving = false;
    const go = () => {
        if (moving) return; // the end of the animation calls this again
        const zoom = map.getZoom(), target = Math.max(map.getMinZoom(), Math.min(map.getMaxZoom(), zoom + waiting));
        waiting = 0;
        if (target === zoom) return;
        moving = true; // before Leaflet says so: its animation only starts with the next frame
        map.setZoomAround(at, target);
    };
    map.on('zoomanim', () => { moving = true; });
    map.on('zoomend', () => { moving = false; if (waiting) setTimeout(go); });
    map.getContainer().addEventListener('wheel', e => {
        e.preventDefault();
        const move = e.deltaY * (e.deltaMode ? 40 : 1) * (e.ctrlKey ? 6 : 1); // ctrl: fingers pinched on a touchpad
        const pause = e.timeStamp - last;
        last = e.timeStamp;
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
        waiting = Math.max(-5, Math.min(5, waiting + notches));
        at = map.mouseEventToContainerPoint(e);
        go();
    }, { passive: false });
}
