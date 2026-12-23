// Buttons of the map that depend on the login. The session itself is in common.js.
function updateAuthUI() {
    const show = (id, visible, display) => { document.getElementById(id).style.display = visible ? display : 'none'; };
    document.getElementById('user-info').innerText = currentUser || '';
    show('auth-btn', token, 'inline-flex');
    ['draw-btn', 'surface-btn', 'lieu-btn'].forEach(id => show(id, token, 'inline-flex'));
    show('add-note-section', token, 'block');
    show('edit-public-btn', token, 'inline-block');
    cancelEditPublicNote(); // Reset editor state
}
