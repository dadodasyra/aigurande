// The project as a table: parcels, zones, lines and places. Editable, sortable, summed, exportable to Excel.
import { icon, placeLabel, placePin } from './icons.js';
import { SLUG, esc, formatDate, hectares, metres, number, projectStorage } from './common.js';
import { area, pathLength } from './geo.js';
import * as store from './store.js';
import * as view from './mapview.js';
import { KINDS, rate, showDrawing, showParcel, stars } from './panels.js';
import { makeXlsx } from './xlsx.js';

const SHOWN = 300; // rows drawn at once; the totals and the file always cover all of them
const root = document.getElementById('table-view');
let project = null, tab = 'parcel', filter = null, search = '', dirty = false;
const sorts = {}, selected = { parcel: new Set(), zone: new Set(), line: new Set(), place: new Set() };
export const setProject = p => { project = p; };

const day = value => { // for Excel, without the time
    const date = value ? new Date(String(value).replace(' ', 'T') + (/[Z+]/.test(value) || value.length < 11 ? '' : 'Z')) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
};
const slopeColumn = { key: 'slope', label: 'Pente moyenne', xlsx: 'Pente moyenne (°)', number: true, format: 'decimal', cell: r => r.slope === null ? '' : number(r.slope, 1) + '°' };
const common = [
    { key: 'rating', label: 'Étoiles', number: true, format: 'integer', cell: r => stars(r.ref, r.rating), left: true },
    { key: 'text', label: 'Note', width: 50, cell: r => input(r, 'text', 'wide', r.kind === 'parcel' ? 'Note commune' : 'Description', 'Ajouter une note') },
    { key: 'messages', label: 'Messages', width: 50, sort: r => r.messageCount, cell: r => r.messageCount || '', number: true }
];
const authored = [{ key: 'author', label: 'Ajouté par', cell: r => esc(r.author) }, { key: 'date', label: 'Le', cell: r => r.date ? formatDate(r.date, false) : '', format: 'date' }];
const input = (r, field, className, label, empty = '') => `<input class="input ${className}" data-field="${field}" value="${esc(r[field])}" aria-label="${label} : ${esc(r.name)}" placeholder="${empty}">`;
// As wide as the longest name: this column stays on screen when the table moves, so it must not take more than it needs
const nameInput = r => `<span class="fit" data-text="${esc(r.name || 'Sans nom')}">${input(r, 'name', 'name', 'Nom', 'Sans nom')}</span>`;
const COLUMNS = {
    parcel: () => [
        { key: 'name', label: 'Parcelle', width: 14, cell: r => `<button class="link" data-go>${esc(r.name)}</button>` },
        { key: 'town', label: 'Commune', width: 22, cell: r => esc(r.town) },
        { key: 'area', label: 'Surface (m²)', number: true, format: 'integer', sum: true, cell: r => number(r.area) },
        view.slope && slopeColumn,
        { key: 'project', label: 'Du projet', cell: r => `<input type="checkbox" data-highlight ${r.project ? 'checked' : ''} aria-label="Parcelle du projet : ${esc(r.name)}">`, xlsxValue: r => r.project ? 'oui' : 'non' },
        { key: 'zones', label: 'Zones', width: 30, cell: r => esc(r.zones) }, ...common,
        { key: 'id', label: 'Référence', width: 18, cell: r => r.id }
    ].filter(Boolean),
    zone: () => [
        { key: 'name', label: 'Nom', width: 24, cell: nameInput },
        { key: 'category', label: 'Catégorie', width: 18, cell: r => input(r, 'category', 'category', 'Catégorie', 'Sans catégorie') },
        { key: 'area', label: 'Surface (m²)', number: true, format: 'integer', sum: true, cell: r => number(r.area) },
        view.slope && slopeColumn,
        { key: 'parcels', label: 'Parcelles', width: 34, cell: r => esc(r.parcels.length > 42 ? r.parcels.slice(0, 40) + '…' : r.parcels) }, ...common, ...authored
    ].filter(Boolean),
    line: () => [
        { key: 'name', label: 'Nom', width: 24, cell: nameInput },
        { key: 'category', label: 'Catégorie', width: 18, cell: r => input(r, 'category', 'category', 'Catégorie', 'Sans catégorie') },
        { key: 'length', label: 'Longueur (m)', number: true, format: 'integer', sum: true, cell: r => number(r.length) }, ...common, ...authored
    ],
    place: () => [
        { key: 'name', label: 'Nom', width: 24, cell: nameInput },
        { key: 'category', label: 'Catégorie', width: 18, cell: r => input(r, 'category', 'category', 'Catégorie', 'Sans catégorie') },
        { key: 'symbol', label: 'Symbole', width: 16, cell: r => `<span class="row" style="flex-wrap:nowrap">${placePin(r)}${esc(r.symbol)}</span>` }, ...common, ...authored
    ]
};

// ---------- rows ----------
function rowsOf(kind) { // every row of a tab, before filtering
    const s = store.state, talk = new Map();
    for (const m of s.messages) talk.set(m.ref, [...(talk.get(m.ref) || []), m]);
    const about = ref => {
        const list = talk.get(ref) || [];
        return { ref, rating: s.ratings[ref] || 0, messageCount: list.length, messages: list.map(m => `${m.author || '?'} : ${m.content}`).join('\n') };
    };
    if (kind !== 'parcel') return s.drawings.filter(d => d.kind === kind).map(d => ({
        ...about('drawing:' + d.id), id: d.id, kind, name: d.name, category: d.category, text: d.description, author: d.author || '', date: d.created_at, icon: d.icon, color: d.color, symbol: placeLabel(d.icon),
        area: kind === 'zone' ? Math.round(area(d.points)) : 0, length: kind === 'line' ? Math.round(pathLength(d.points)) : 0,
        slope: kind === 'zone' ? view.meanSlope(JSON.stringify(d.points), d.points) : null,
        parcels: kind === 'zone' ? view.parcelsUnder(d.points).map(view.parcelLabel).join(', ') : ''
    }));
    const zones = new Map();
    for (const d of s.drawings) if (d.kind === 'zone') for (const id of view.parcelsUnder(d.points)) zones.set(id, [...(zones.get(id) || []), d.name || d.category]);
    return [...view.parcels.values()].map(p => ({
        ...about('parcel:' + p.id), id: p.id, kind, name: p.label, town: p.town, area: p.area, get slope() { return view.meanSlope(p.id, p.points); },
        project: s.highlighted.has(p.id), text: s.notes[p.id]?.content || '', zones: (zones.get(p.id) || []).join(', ')
    }));
}
const compare = new Intl.Collator('fr', { numeric: true, sensitivity: 'base' }).compare;
function listed(kind) { // filtered and sorted, as on screen
    let rows = rowsOf(kind);
    if (kind === 'parcel') {
        if (filter === 'project') rows = rows.filter(r => r.project);
        else if (filter === 'known') rows = rows.filter(r => r.project || r.text || r.rating || r.messageCount || r.zones);
    }
    const words = kind === tab ? search.toLowerCase().split(/\s+/).filter(Boolean) : [];
    if (words.length) rows = rows.filter(r => { const all = [r.name, r.town, r.category, r.text, r.zones, r.parcels, r.author, r.symbol, r.messages, r.id].join(' ').toLowerCase(); return words.every(w => all.includes(w)); });
    const { key, down } = sorts[kind] || { key: 'name', down: false }, column = COLUMNS[kind]().find(c => c.key === key);
    const value = column?.sort || (r => r[key]), empty = v => v === null || v === '' || v === undefined;
    return rows.map(r => [value(r), r]).sort(([a], [b]) => { // empty cells always at the end
        if (empty(a) || empty(b)) return empty(a) - empty(b);
        return (typeof a === 'string' ? compare(a, b) : a - b) * (down ? -1 : 1);
    }).map(([, r]) => r);
}

// ---------- screen ----------
export function openTable() {
    filter ??= store.state.highlighted.size ? 'project' : 'known';
    root.hidden = false;
    root.innerHTML = `<div class="table-tools">
        <div class="segmented" id="t-tabs">${['parcel', ...Object.keys(KINDS)].map(k => `<button data-tab="${k}">${k === 'parcel' ? 'Parcelles' : KINDS[k].many}</button>`).join('')}</div>
        <select class="input" id="t-filter" aria-label="Parcelles affichées"><option value="project">Celles du projet</option><option value="known">Avec des informations</option><option value="all">Toutes</option></select>
        <input class="input" id="t-search" type="search" placeholder="Rechercher" aria-label="Rechercher" value="${esc(search)}">
        <button class="btn" id="t-export">${icon('download')}<span><span class="long">Télécharger pour </span>Excel</span></button></div>
        <div class="table-scroll"><table class="grid"></table></div><div class="table-sum num" role="status"></div>`;
    root.querySelector('#t-filter').value = filter;
    draw();
}
export function closeTable() { root.hidden = true; root.innerHTML = ''; }
export const tableOpen = () => !root.hidden;

function draw() {
    dirty = false;
    applyWidth();
    root.querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tab === tab));
    root.querySelector('#t-filter').hidden = tab !== 'parcel';
    const columns = COLUMNS[tab](), rows = listed(tab), chosen = selected[tab], sort = sorts[tab] || { key: 'name', down: false }, all = rows.length > 0 && rows.every(r => chosen.has(r.id));
    const head = columns.map((c, i) => {
        const label = `<button data-sort="${c.key}" title="Trier">${c.label}${c.key === sort.key ? icon(sort.down ? 'down' : 'up') : ''}</button>`;
        return `<th class="${i ? '' : 'first'} ${c.number && !c.left ? 'n' : ''}" aria-sort="${c.key !== sort.key ? 'none' : sort.down ? 'descending' : 'ascending'}">${label}${i ? '' : SIZER}</th>`;
    }).join('');
    const body = rows.slice(0, SHOWN).map(r => `<tr data-id="${r.id}" class="${chosen.has(r.id) ? 'on' : ''}">${columns.map((c, i) => i ? `<td class="${c.number && !c.left ? 'n' : ''}">${c.cell(r)}</td>`
        : `<td class="pick"><div><input type="checkbox" data-select ${chosen.has(r.id) ? 'checked' : ''} aria-label="Sélectionner ${esc(r.name)}">${tab === 'parcel' ? '' : `<button class="icon-btn" data-go aria-label="Voir sur la carte" title="Voir sur la carte">${icon('place')}</button>`}</div></td><td class="first">${c.cell(r)}</td>`).join('')}</tr>`).join('');
    const nothing = tab !== 'parcel' ? 'Rien dans ce scénario.' : filter === 'project' ? 'Aucune parcelle n’est marquée comme « du projet ». Affichez-les toutes, ou touchez-en une sur la carte.' : 'Aucune parcelle.';
    root.querySelector('.grid').innerHTML = `<thead><tr><th class="pick"><div><input type="checkbox" id="t-all" ${all ? 'checked' : ''} aria-label="Tout sélectionner"></div></th>${head}</tr></thead><tbody>${body || `<tr><td colspan="${columns.length + 1}" class="muted">${search ? 'Rien ne correspond à cette recherche.' : nothing}</td></tr>`}</tbody>`;
    sum(rows);
}
function sum(rows = listed(tab)) {
    const chosen = rows.filter(r => selected[tab].has(r.id)), counted = chosen.length ? chosen : rows;
    const [one, many] = tab === 'parcel' ? ['parcelle', 'parcelles'] : [KINDS[tab].one.toLowerCase(), KINDS[tab].many.toLowerCase()], total = key => counted.reduce((t, r) => t + r[key], 0);
    const what = `${number(counted.length)} ${counted.length > 1 ? many : one}${chosen.length ? (tab === 'parcel' || tab === 'zone' ? ' sélectionnée' : ' sélectionné') + (chosen.length > 1 ? 's' : '') : ''}`;
    const figure = tab === 'line' ? metres(total('length')) : tab === 'place' ? '' : `${number(total('area'))} m² <span class="muted">(${hectares(total('area'))})</span>`;
    root.querySelector('.table-sum').innerHTML = `<span>${what}</span>${figure ? `<strong>${figure}</strong>` : ''}`
        + (chosen.length ? '<button class="btn quiet small" id="t-clear">Tout désélectionner</button>' : '')
        + (rows.length > SHOWN ? `<span class="muted small">Seules les ${SHOWN} premières lignes sont affichées. Le total et le fichier Excel les comptent toutes.</span>` : '');
}
const idOf = element => { const { id } = element.closest('tr').dataset; return tab === 'parcel' ? id : Number(id) || id; };

root.addEventListener('click', e => {
    const at = selector => e.target.closest(selector);
    let button;
    if ((button = at('[data-tab]'))) { tab = button.dataset.tab; search = root.querySelector('#t-search').value = ''; draw(); root.querySelector('.table-scroll').scrollTo(0, 0); }
    else if ((button = at('[data-sort]'))) {
        const { sort: key } = button.dataset, now = sorts[tab] || { key: 'name', down: false }, column = COLUMNS[tab]().find(c => c.key === key);
        sorts[tab] = { key, down: now.key === key ? !now.down : !!column.number || key === 'project' }; // figures: the largest first
        draw();
    } else if (at('[data-go]')) {
        const id = idOf(e.target), show = tab === 'parcel' ? showParcel : showDrawing;
        root.dispatchEvent(new CustomEvent('leave'));
        show(id, true);
    } else if ((button = at('[data-act=rate]'))) rate(button);
    else if (at('#t-clear')) { selected[tab].clear(); draw(); }
    else if ((button = at('#t-export'))) { button.disabled = true; exportXlsx().finally(() => { button.disabled = false; }); }
});
root.addEventListener('change', e => {
    const { target } = e;
    if (target.id === 't-filter') { filter = target.value; draw(); }
    else if (target.id === 't-all') { for (const r of listed(tab)) if (target.checked) selected[tab].add(r.id); else selected[tab].delete(r.id); draw(); }
    else if (target.matches('[data-select]')) {
        if (target.checked) selected[tab].add(idOf(target)); else selected[tab].delete(idOf(target));
        target.closest('tr').classList.toggle('on', target.checked);
        sum();
    } else if (target.matches('[data-highlight]')) store.setHighlight(idOf(target), target.checked);
    else if (target.dataset.field) {
        target.defaultValue = target.value;
        const { field } = target.dataset;
        if (tab === 'parcel') store.setNote(idOf(target), target.value);
        else store.editDrawing(idOf(target), { [field === 'text' ? 'description' : field]: target.value.trim() });
    }
});
root.addEventListener('input', e => { if (e.target.id === 't-search') { search = e.target.value; draw(); } });
// The first column is as wide as its longest name, until someone drags its edge. Kept on this device for each tab.
const NARROWEST = 64, SIZER = '<span class="sizer" role="separator" aria-orientation="vertical" tabindex="0" aria-label="Largeur de la colonne" title="Glisser pour changer la largeur, double-cliquer pour la largeur automatique"></span>';
const widths = JSON.parse(projectStorage.getItem('tableWidths') || '{}');
let sizing = null, lastPress = -Infinity; // not 0: times start with the page, a press right after it opens would count as the second one
function applyWidth() {
    const grid = root.querySelector('.grid');
    grid.classList.toggle('sized', !!widths[tab]);
    grid.style.setProperty('--first', `${widths[tab] || 0}px`);
}
function setWidth(width) { // null: automatic again
    if (width === null) delete widths[tab];
    else widths[tab] = Math.round(Math.max(NARROWEST, Math.min(width, root.clientWidth * 0.75))); // the rest must stay reachable
    applyWidth();
}
const keepWidths = () => projectStorage.setItem('tableWidths', JSON.stringify(widths));
const firstWidth = () => root.querySelector('th.first').getBoundingClientRect().width;
root.addEventListener('pointerdown', e => {
    if (!e.target.matches('.sizer') || e.button) return;
    e.preventDefault();
    if (e.timeStamp - lastPress < 400) { lastPress = -Infinity; setWidth(null); keepWidths(); return; }
    lastPress = e.timeStamp;
    sizing = { pointer: e.pointerId, from: e.clientX, width: firstWidth() };
    root.setPointerCapture(e.pointerId); // not the edge itself: the table may be drawn again meanwhile
});
root.addEventListener('pointermove', e => {
    if (sizing?.pointer !== e.pointerId || (!sizing.moved && Math.abs(e.clientX - sizing.from) < 3)) return;
    sizing.moved = true;
    lastPress = -Infinity;
    setWidth(sizing.width + e.clientX - sizing.from);
});
for (const end of ['pointerup', 'pointercancel']) root.addEventListener(end, e => {
    if (sizing?.pointer !== e.pointerId) return;
    if (sizing.moved) keepWidths();
    sizing = null;
});
root.addEventListener('keydown', e => {
    const step = { ArrowLeft: -16, ArrowRight: 16 }[e.key];
    if (!step || !e.target.matches('.sizer')) return;
    e.preventDefault();
    setWidth(firstWidth() + step);
    keepWidths();
});
root.addEventListener('keydown', e => { // Enter goes to the cell below, as in Excel
    if (e.key !== 'Enter' || !e.target.dataset.field) return;
    const inputs = [...root.querySelectorAll(`[data-field="${e.target.dataset.field}"]`)];
    (inputs[inputs.indexOf(e.target) + 1] || e.target).focus();
    if (inputs.at(-1) === e.target) e.target.blur();
});
// Redrawing would take the focus away from the cell being typed in: wait until it is left.
// Leaving a cell saves it before the next one has the focus, hence the timer.
const inCell = () => root.contains(document.activeElement) && !!document.activeElement.dataset.field;
const redraw = () => setTimeout(() => { if (dirty && !root.hidden && !inCell()) draw(); }, 0);
store.onChange(() => { dirty = true; redraw(); });
root.addEventListener('focusout', redraw);

// ---------- Excel ----------
async function exportXlsx() {
    const sheets = ['parcel', 'zone', 'line', 'place'].map(kind => {
        const columns = COLUMNS[kind](), only = selected[kind], rows = listed(kind).filter(r => !only.size || only.has(r.id));
        const cell = (c, r) => c.xlsxValue ? c.xlsxValue(r) : c.format === 'date' ? day(r[c.key]) : c.key === 'rating' ? r.rating || null : c.key === 'slope' && r.slope !== null ? Math.round(r.slope * 10) / 10 : r[c.key];
        return {
            name: kind === 'parcel' ? 'Parcelles' : KINDS[kind].many,
            columns: columns.map(c => ({ label: c.xlsx || c.label, width: c.width, format: c.format, sum: c.sum })),
            rows: rows.map(r => columns.map(c => cell(c, r)))
        };
    });
    const url = URL.createObjectURL(await makeXlsx(sheets)), scenario = store.scenarioName(store.state.scenario).replace(/[^\p{L}\p{N} _-]/gu, '').trim();
    const link = Object.assign(document.createElement('a'), { href: url, download: `${project?.name || SLUG} - ${scenario} - ${new Date().toLocaleDateString('fr-CA', { timeZone: 'Europe/Paris' })}.xlsx` });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
}
