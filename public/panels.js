// The panel beside the map (a sheet at the bottom on phones) and everything it can show
import { PLACE_ICONS, icon, placeColor, placeLabel, placePin } from './icons.js';
import { BASE, ask, esc, formatDate, hectares, metres, number, openMenu, plural, projectStorage, session, shareLink, toast } from './common.js';
import { area, pathLength } from './geo.js';
import { getDrawing, startDrawing } from './draw.js';
import * as store from './store.js';
import * as view from './mapview.js';
import { MAX_RED, MIN_RED, scaleCss } from './slope.js';
import { chooseOther, symbolButtons } from './symbols.js';

const panel = document.getElementById('panel');
let me = { username: '', admin: false }, current = null;
export const setMe = user => { me = user; };
export const KINDS = { zone: { one: 'Zone', many: 'Zones', icon: 'zone' }, line: { one: 'Tracé', many: 'Tracés', icon: 'line' }, place: { one: 'Lieu', many: 'Lieux', icon: 'place' } };

// ---------- the panel itself ----------
// content: { title, subtitle, html, actions: { name: (element, event) => ... }, form: true when it must not be redrawn }
// render returns the content, or null when what it shows no longer exists.
let onToggle = () => {};
export const onPanel = fn => { onToggle = fn; }; // called with the name of what is open, or null
export function open(name, render, { points, kind } = {}) {
    current = { name, render };
    panel.hidden = false;
    draw();
    panel.querySelector('.body').scrollTop = 0;
    view.select(points, kind);
    onToggle(name);
}
export function close() {
    const form = current?.content?.form;
    current = null;
    panel.hidden = true;
    view.hideWhileEditing(null);
    view.select(null);
    if (form) view.renderDrawings(store.state); // takes the unsaved shape off the map
    onToggle(null);
}
export const openName = () => current?.name || null;

function draw() {
    const content = current.render();
    if (!content) { close(); return; }
    const scroll = panel.querySelector('.body')?.scrollTop || 0;
    current.content = content;
    panel.innerHTML = `<button class="grip" aria-label="Agrandir ou réduire"></button>
        <header><div><h2>${esc(content.title)}</h2>${content.subtitle ? `<p class="muted">${esc(content.subtitle)}</p>` : ''}</div>
        <button class="icon-btn" data-act="close" aria-label="Fermer">${icon('close')}</button></header><div class="body">${content.html}</div>`;
    panel.querySelector('.body').scrollTop = scroll;
    content.after?.(panel);
}
const typing = () => [...panel.querySelectorAll('textarea, input:not([type=checkbox]):not([type=radio]):not([type=range])')].some(f => f.value !== f.defaultValue || f === document.activeElement)
    || panel.contains(document.activeElement) && document.activeElement.type === 'range';
store.onChange(() => { if (current && !current.content?.form && !typing()) draw(); });
panel.addEventListener('focusout', () => setTimeout(() => { if (current && !current.content?.form && !typing()) draw(); }, 200));

for (const type of ['click', 'change', 'input', 'submit']) panel.addEventListener(type, e => {
    const element = e.target.closest('[data-act]');
    if (!element || (element.dataset.on || 'click') !== type) return;
    if (type === 'submit') e.preventDefault();
    if (element.dataset.act === 'close') close();
    else current.content.actions?.[element.dataset.act]?.(element, e);
});

// Bottom sheet: drag the grip, or tap it to switch between half and full height
let drag = null;
panel.addEventListener('pointerdown', e => {
    if (!e.target.closest('.grip')) return;
    drag = { y: e.clientY, height: panel.offsetHeight, moved: false };
    e.target.setPointerCapture(e.pointerId);
});
panel.addEventListener('pointermove', e => {
    if (!drag) return;
    if (Math.abs(e.clientY - drag.y) > 5) drag.moved = true;
    panel.style.setProperty('--sheet', drag.height + drag.y - e.clientY + 'px');
});
panel.addEventListener('pointerup', () => {
    if (!drag) return;
    const share = panel.offsetHeight / panel.parentElement.offsetHeight, wanted = parseFloat(panel.style.getPropertyValue('--sheet')) / panel.parentElement.offsetHeight;
    const next = drag.moved ? (wanted < 0.2 ? 0 : wanted < 0.68 ? 0.5 : 0.92) : share < 0.7 ? 0.92 : 0.5;
    drag = null;
    panel.style.setProperty('--sheet', (next || 0.5) * 100 + '%');
    if (!next) close();
});

// ---------- parts shared by parcels and drawings ----------
export const stars = (ref, rating) => `<span class="stars" role="group" aria-label="Note sur 5">${[1, 2, 3, 4, 5].map(n =>
    `<button type="button" data-act="rate" data-ref="${ref}" data-n="${n}" class="${n <= rating ? 'on' : ''}" aria-label="${n} sur 5">${icon(n <= rating ? 'starOn' : 'star')}</button>`).join('')}</span>`;
export function rate(button) { // the current rating again removes it
    const n = Number(button.dataset.n), ref = button.dataset.ref;
    store.setRating(ref, store.state.ratings[ref] === n ? 0 : n);
}
function messages(ref) {
    const list = store.state.messages.filter(m => m.ref === ref);
    return `<section class="block"><h3>Messages</h3>${list.map(m => `<div class="message">
        <div><span class="small"><strong>${esc(m.author || 'Compte supprimé')}</strong> <span class="muted">${formatDate(m.created_at)}</span></span>
        ${m.author === me.username || me.admin ? `<button class="icon-btn" data-act="messageMenu" data-id="${m.id}" aria-label="Options du message">${icon('more')}</button>` : ''}</div>
        <div class="written">${esc(m.content)}</div></div>`).join('')}
        <form class="composer" data-act="send" data-on="submit"><textarea class="input" name="text" placeholder="Écrire un message" aria-label="Écrire un message" required></textarea><button class="btn">Envoyer</button></form></section>`;
}
const messageActions = ref => ({
    rate,
    send: form => { const text = form.text.value.trim(); if (!text) return; form.reset(); document.activeElement.blur(); store.addMessage(ref, text); },
    messageMenu: button => {
        const id = Number(button.dataset.id) || button.dataset.id, message = store.state.messages.find(m => m.id === id);
        openMenu(button, [
            ...(message.author === me.username ? [{ icon: 'edit', label: 'Modifier', run: () => ask({
                title: 'Modifier le message', submit: 'Enregistrer', html: `<textarea class="input" name="text" required>${esc(message.content)}</textarea>`,
                onSubmit: f => { store.editMessage(id, f.text.value.trim()); }
            }) }] : []),
            { icon: 'delete', label: 'Supprimer', danger: true, run: () => ask({ title: 'Supprimer ce message ?', submit: 'Supprimer', danger: true, onSubmit: () => { store.deleteMessage(id); } }) }
        ]);
    }
});
const facts = rows => `<dl class="facts">${rows.filter(r => r && r[1] !== '' && r[1] != null).map(([label, value]) => `<dt>${label}</dt><dd class="num">${value}</dd>`).join('')}</dl>`;
export const degrees = mean => `${number(mean, 1)}° (${number(100 * Math.tan(mean * Math.PI / 180))} %)`;
const pageUrl = params => `${location.origin}${BASE}/?${new URLSearchParams(params)}`;

// ---------- parcel ----------
export function showParcel(id, focus = false) {
    const parcel = view.parcels.get(id);
    if (!parcel) { toast('Cette parcelle n’est pas dans la zone du projet.'); return; }
    open('parcel:' + id, () => parcelContent(parcel), { points: parcel.points });
    if (focus) view.focusOn(parcel.points);
}
function parcelContent(p) {
    const s = store.state, ref = 'parcel:' + p.id, note = s.notes[p.id], mean = view.meanSlope(p.id, p.points), { created, updated } = p.properties;
    const zones = s.drawings.filter(d => d.kind === 'zone' && view.parcelsUnder(d.points).includes(p.id));
    return {
        title: 'Parcelle ' + p.label, subtitle: `${p.town} · ${hectares(p.area)}`,
        html: `<section class="block">
            <label class="check"><input type="checkbox" data-act="highlight" data-on="change" ${s.highlighted.has(p.id) ? 'checked' : ''}><span>Parcelle du projet <span class="muted small">(en violet sur la carte)</span></span></label>
            <div class="row">${stars(ref, s.ratings[ref] || 0)}</div>
            ${facts([['Surface', number(p.area) + ' m²'], ['Pente moyenne', mean === null ? '' : degrees(mean)],
                ['Zones', zones.map(z => `<a href="#" data-act="zone" data-id="${z.id}">${esc(z.name || z.category)}</a>`).join(', ')],
                ['Référence', esc(p.id)], ['Créée', created ? formatDate(created, false) : ''], ['Mise à jour', updated ? formatDate(updated, false) : '']])}
        </section>
        <section class="block"><h3>Note commune</h3>
            <form class="composer" data-act="note" data-on="submit"><textarea class="input" name="text" aria-label="Note commune" placeholder="Propriétaire, accès, état du terrain…">${esc(note?.content)}</textarea>
            <div class="row"><span class="muted small" style="flex:1">${note ? `${esc(note.author)}, ${formatDate(note.updated_at)}` : 'Visible et modifiable par tous'}</span><button class="btn">Enregistrer</button></div></form></section>
        ${messages(ref)}
        <section class="block"><button class="btn" data-act="share">${icon('share')}Partager cette parcelle</button></section>`,
        actions: {
            ...messageActions(ref),
            highlight: input => store.setHighlight(p.id, input.checked),
            note: form => { const text = form.text.value; form.text.defaultValue = text; document.activeElement.blur(); store.setNote(p.id, text); toast('Note enregistrée'); },
            zone: (link, e) => { e.preventDefault(); showDrawing(Number(link.dataset.id) || link.dataset.id); },
            share: () => shareLink(pageUrl({ parcelle: p.id }), 'Parcelle ' + p.label)
        }
    };
}

// ---------- drawing ----------
const byId = id => store.state.drawings.find(d => d.id === store.realId(id));
export const nameOf = d => d.name || d.category || KINDS[d.kind].one + ' sans nom';
const mayDelete = d => me.admin || d.author === me.username || store.state.scenarios.find(s => s.id === store.state.scenario)?.author === me.username;
const measures = d => d.kind === 'zone' ? hectares(area(d.points)) : d.kind === 'line' ? metres(pathLength(d.points)) : '';

export function showDrawing(id, focus = false) {
    const drawing = byId(id);
    if (!drawing) { toast('Cet élément n’existe plus dans ce scénario.'); return; }
    if (!view.isVisible(drawing)) { view.setGroupHidden(view.groupOf(drawing), false); view.renderDrawings(store.state); }
    open('drawing:' + id, () => drawingContent(id), drawing);
    if (focus) view.focusOn(drawing.points);
}
function drawingContent(id) {
    const d = byId(id);
    if (!d) return null;
    const ref = 'drawing:' + d.id, kind = KINDS[d.kind], zone = d.kind === 'zone', mean = zone ? view.meanSlope(JSON.stringify(d.points), d.points) : null;
    return {
        title: nameOf(d), subtitle: [kind.one, d.kind === 'place' ? d.category || placeLabel(d.icon) : d.name && d.category, measures(d)].filter(Boolean).join(' · '),
        html: `<section class="block">
            ${d.description ? `<p class="written">${esc(d.description)}</p>` : ''}
            <div class="row">${stars(ref, store.state.ratings[ref] || 0)}</div>
            ${facts([['Surface', zone ? number(area(d.points)) + ' m²' : ''], ['Contour', zone ? metres(pathLength([...d.points, d.points[0]])) : ''], ['Pente moyenne', mean === null ? '' : degrees(mean)],
                ['Parcelles', zone ? view.parcelsUnder(d.points).slice(0, 30).map(p => `<a href="#" data-act="parcel" data-id="${p}">${view.parcelLabel(p)}</a>`).join(', ') : ''],
                ['Ajouté par', esc(d.author || 'compte supprimé')], ['Le', formatDate(d.created_at)]])}
            <div class="row"><button class="btn" data-act="edit">${icon('edit')}Modifier</button><button class="btn" data-act="reshape">${icon(d.kind === 'place' ? 'move' : kind.icon)}${d.kind === 'place' ? 'Déplacer' : 'Changer le contour'}</button>
            <button class="btn" data-act="share">${icon('share')}Partager</button>${mayDelete(d) ? `<button class="btn danger" data-act="remove">${icon('delete')}Supprimer</button>` : ''}</div>
        </section>${messages(ref)}`.replace('Changer le contour', zone ? 'Changer le contour' : 'Changer le tracé'),
        actions: {
            ...messageActions(ref),
            edit: () => openForm(d, d.id),
            reshape: () => reshape(d),
            parcel: (link, e) => { e.preventDefault(); showParcel(link.dataset.id); },
            share: () => typeof d.id === 'number' ? shareLink(pageUrl({ element: d.id, scenario: store.state.scenario }), nameOf(d)) : toast('Pas encore envoyé au serveur : réessayez une fois connecté.'),
            remove: () => ask({ title: `Supprimer « ${nameOf(d)} » ?`, submit: 'Supprimer', danger: true, onSubmit: () => { close(); store.deleteDrawing(d.id); } })
        }
    };
}
async function reshape(d) {
    close();
    view.hideWhileEditing(d.id);
    view.renderDrawings(store.state);
    const points = await startDrawing({ kind: d.kind, points: d.points, color: hex(d.kind === 'place' ? placeColor(d) : d.color) });
    view.hideWhileEditing(null);
    if (points) store.editDrawing(d.id, { points });
    view.renderDrawings(store.state);
    showDrawing(d.id);
}

// ---------- adding, and the form ----------
const COLORS = { red: 'Rouge', '#e8720c': 'Orange', '#d9a800': 'Jaune', green: 'Vert', blue: 'Bleu', '#7a4fd0': 'Violet', '#8a5a33': 'Marron', '#37474f': 'Gris' };
const USUAL = { zone: { Terrain: 'red', 'Végétation': 'green', Eau: 'blue' }, line: { 'Électricité': 'red', Eau: 'blue', 'Télécom': 'green' }, place: { Eau: '', 'Électricité': '', Sanitaires: '', 'Accès': '' } };
const pen = document.createElement('canvas').getContext('2d');
export function hex(color) { pen.fillStyle = '#a8281c'; pen.fillStyle = color; return pen.fillStyle; }
function categories(kind) { // the usual ones and those already used in the project, with their colour
    const all = { ...USUAL[kind] };
    for (const d of store.state.drawings) if (d.kind === kind && d.category) all[d.category] = d.color;
    return all;
}

export function openAdd() {
    const choice = (kind, title, text) => `<button class="choice" data-act="start" data-kind="${kind}">${icon(KINDS[kind].icon)}<div><strong>${title}</strong><span>${text}</span></div></button>`;
    open('add', () => ({
        title: 'Ajouter sur la carte', subtitle: 'Scénario : ' + store.scenarioName(store.state.scenario),
        html: `<div class="choices">${choice('zone', 'Zone', 'Un terrain, un bois, un parking… avec sa surface')}${choice('line', 'Tracé', 'Un chemin, un câble, un tuyau… avec sa longueur')}${choice('place', 'Lieu', 'Un point avec un symbole, un nom et une description')}</div>`,
        actions: { start: button => add(button.dataset.kind) }
    }));
}
export async function add(kind, before = () => {}) {
    close();
    const points = await startDrawing({ kind });
    before();
    if (points) openForm({ kind, points, name: '', category: kind === 'place' ? '' : Object.keys(USUAL[kind])[0], color: kind === 'place' ? '' : 'red', icon: '📌', description: '' }, null);
}
function openForm(d, id) {
    const draft = { ...d }, kind = KINDS[d.kind], known = categories(d.kind);
    if (id === null && known[draft.category]) draft.color = known[draft.category];
    const show = () => { // the shape on the map follows the form
        view.hideWhileEditing(id);
        view.renderDrawings({ ...store.state, drawings: [...store.state.drawings, { ...draft, id: 'draft' }] });
    };
    const read = () => { for (const field of panel.querySelectorAll('[name]')) draft[field.name] = field.value; };
    const done = () => { stop(); close(); };
    const stop = store.onChange(() => { if (openName() === 'form') show(); else stop(); });
    const symbols = () => symbolButtons(draft.icon, store.state.drawings.filter(o => o.kind === 'place').map(o => o.icon));
    const setSymbol = char => { draft.icon = char; panel.querySelector('.symbols').innerHTML = symbols(); panel.querySelector('.colors').innerHTML = colors(); show(); };
    const color = () => hex(d.kind === 'place' ? placeColor(draft) : draft.color); // a place has the colour of its symbol until one is chosen
    const colors = () => Object.entries(COLORS).map(([c, label]) => `<button type="button" data-act="color" data-c="${c}" style="--c:${c}" aria-label="${label}" aria-pressed="${hex(c) === color()}"></button>`).join('')
        + `<input type="color" data-act="otherColor" data-on="input" value="${color()}" aria-label="Autre couleur" title="Autre couleur">`;
    const chips = () => Object.entries(known).map(([name, color]) => `<button type="button" class="chip" data-act="category" data-k="${esc(name)}" aria-pressed="${name === draft.category}">${d.kind === 'place' ? '' : `<i class="swatch" style="--c:${esc(color)}"></i>`}${esc(name)}</button>`).join('');
    open('form', () => ({
        form: true, title: id === null ? { zone: 'Nouvelle zone', line: 'Nouveau tracé', place: 'Nouveau lieu' }[d.kind] : 'Modifier', subtitle: [kind.one, measures(d)].filter(Boolean).join(' · '),
        html: `<form class="stack" data-act="save" data-on="submit">
            <label class="field">Nom <input name="name" maxlength="200" value="${esc(draft.name)}" ${d.kind === 'place' ? 'required' : ''}></label>
            ${d.kind === 'place' ? `<div class="field">Symbole<div class="symbols">${symbols()}</div></div>` : ''}
            <div class="field">Catégorie<div class="chips">${chips()}</div><input name="category" maxlength="80" value="${esc(draft.category)}" placeholder="Ou une autre catégorie" data-act="typed" data-on="input" aria-label="Catégorie"></div>
            <div class="field">Couleur<div class="colors">${colors()}</div></div>
            <label class="field">Description <textarea name="description" maxlength="5000">${esc(draft.description)}</textarea></label>
            <div class="row end"><button type="button" class="btn" data-act="cancel">Annuler</button><button class="btn primary">Enregistrer</button></div></form>`,
        actions: {
            symbol: button => setSymbol(button.dataset.k),
            otherSymbol: async () => { const char = await chooseOther(draft.icon); if (char) setSymbol(char); },
            color: button => { draft.color = button.dataset.c; panel.querySelector('.colors').innerHTML = colors(); show(); },
            otherColor: input => { draft.color = input.value; show(); },
            category: button => {
                read();
                draft.category = d.kind === 'place' && draft.category === button.dataset.k ? '' : button.dataset.k; // a place can have none
                panel.querySelector('[name=category]').value = draft.category;
                panel.querySelector('.chips').innerHTML = chips();
                if (d.kind !== 'place') { draft.color = known[draft.category]; panel.querySelector('.colors').innerHTML = colors(); }
                show();
            },
            typed: input => { draft.category = input.value.trim(); panel.querySelector('.chips').innerHTML = chips(); },
            cancel: () => { done(); if (id !== null) showDrawing(id); },
            save: () => {
                read();
                const { name, category, description, icon: symbol } = draft;
                const fields = { name: name.trim(), category: category.trim(), color: draft.color, description: description.trim(), ...(d.kind === 'place' ? { icon: symbol } : {}) };
                done();
                if (id === null) showDrawing(store.addDrawing({ kind: d.kind, points: d.points, ...fields }));
                else { store.editDrawing(id, fields); showDrawing(id); }
            }
        }
    }));
    show();
    if (matchMedia('(pointer: fine)').matches) panel.querySelector('[name=name]').focus();
}

// ---------- layers ----------
const opened = new Set(); // groups whose list is unfolded
export function openLayers() {
    open('layers', () => {
        const s = store.state, groups = new Map();
        for (const d of s.drawings) { const key = view.groupOf(d); groups.set(key, [...(groups.get(key) || []), d]); }
        const section = kind => {
            const mine = [...groups].filter(([, list]) => list[0].kind === kind).sort(([, [a]], [, [b]]) => !view.groupName(a) - !view.groupName(b) || view.groupName(a).localeCompare(view.groupName(b), 'fr'));
            const some = mine.some(([key]) => !view.isGroupHidden(key)), title = mine.length < 2 ? `<h3>${KINDS[kind].many}</h3>`
                : `<h3><label class="check"><input type="checkbox" data-act="kind" data-on="change" data-kind="${kind}" ${some ? 'checked' : ''}>${KINDS[kind].many}</label></h3>`;
            // A symbol of one's own has no name: the names of its places tell more
            const groupLabel = list => list[0].kind === 'place' && !list[0].category && !PLACE_ICONS[list[0].icon] ? list.map(nameOf).join(', ') : view.groupName(list[0]) || 'Sans catégorie';
            const symbol = list => { // the one of its places, when they have the same
                const colors = new Set(list.map(placeColor));
                return list.some(d => d.icon !== list[0].icon) ? icon('place') : placePin({ icon: list[0].icon, color: colors.size === 1 ? [...colors][0] : '#37474f' });
            };
            return mine.length ? `<section class="block">${title}${mine.map(([key, list]) => `<div class="group-line">
                <label class="check"><input type="checkbox" data-act="group" data-on="change" data-key="${esc(key)}" ${view.isGroupHidden(key) ? '' : 'checked'}>
                ${kind === 'place' ? symbol(list) : `<i class="swatch ${kind}" style="--c:${esc(list[0].color || 'red')}"></i>`}<span>${esc(groupLabel(list))} <span class="muted num">${list.length}</span></span></label>
                <button class="btn quiet small" data-act="unfold" data-key="${esc(key)}" aria-expanded="${opened.has(key)}">${opened.has(key) ? 'Replier' : 'Liste'}</button></div>
                ${opened.has(key) ? `<div class="group-items">${list.slice().sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'fr')).map(d => `<button data-act="item" data-id="${d.id}">${esc(nameOf(d))} <span class="muted small num">${measures(d)}</span></button>`).join('')}
                    ${list.length > 1 && list.every(mayDelete) ? `<button class="danger small" data-act="removeGroup" data-key="${esc(key)}">Supprimer ces ${list.length} éléments</button>` : ''}</div>` : ''}`).join('')}</section>` : '';
        };
        const slope = view.slope;
        return {
            title: 'Couches', subtitle: 'Ce qui est affiché sur votre écran',
            html: `<section class="block"><h3>Fond de carte</h3><div class="bases">${Object.entries(view.BASES).map(([name, b]) => `<button data-act="base" data-name="${name}" aria-pressed="${name === view.baseName}"><img src="${esc(view.thumbnail(name))}" alt="" crossorigin>${b.label}</button>`).join('')}</div></section>
                <section class="block"><h3>Terrain</h3>
                    <label class="check"><input type="checkbox" data-act="parcels" data-on="change" ${view.parcelsVisible ? 'checked' : ''}>Parcelles du cadastre</label>
                    ${slope ? `<label class="check"><input type="checkbox" data-act="slope" data-on="change" ${view.slopeVisible ? 'checked' : ''}>Pentes</label>
                        ${view.slopeVisible ? `<div><div class="slope-scale" style="background:${scaleCss}"></div><div class="row small muted num" style="justify-content:space-between"><span>plat</span><span id="slope-half"></span><span id="slope-max"></span></div>
                        <label class="field">Rouge à partir de <strong id="slope-text"></strong><input type="range" min="${MIN_RED}" max="${MAX_RED}" value="${slope.maxDeg}" data-act="slopeMax" data-on="input"></label></div>` : ''}` : ''}</section>
                ${section('zone')}${section('line')}${section('place')}
                ${s.drawings.length ? '' : '<section class="block"><p class="muted">Rien n’est encore dessiné dans ce scénario.</p></section>'}`,
            after: slopeText,
            actions: {
                base: button => { view.setBase(button.dataset.name); draw(); },
                parcels: input => view.setParcelsVisible(input.checked),
                slope: input => { view.setSlopeVisible(input.checked); draw(); },
                slopeMax: input => { slope.setMax(Number(input.value)); slopeText(); },
                group: input => { view.setGroupHidden(input.dataset.key, !input.checked); view.renderDrawings(store.state); draw(); },
                kind: input => { for (const [key, list] of groups) if (list[0].kind === input.dataset.kind) view.setGroupHidden(key, !input.checked); view.renderDrawings(store.state); draw(); },
                unfold: button => { const { key } = button.dataset; if (!opened.delete(key)) opened.add(key); draw(); },
                item: button => showDrawing(Number(button.dataset.id) || button.dataset.id, true),
                removeGroup: button => {
                    const list = groups.get(button.dataset.key);
                    ask({ title: `Supprimer ${plural(list.length, 'élément')} ?`, submit: 'Tout supprimer', danger: true, html: `<p>Dans le scénario « ${esc(store.scenarioName(s.scenario))} » : ${list.slice(0, 12).map(d => esc(nameOf(d))).join(', ')}${list.length > 12 ? '…' : ''}</p>`, onSubmit: () => { list.forEach(d => store.deleteDrawing(d.id)); } });
                }
            }
        };
    });
}
function slopeText() {
    const max = view.slope?.maxDeg, element = panel.querySelector('#slope-text');
    if (!element) return;
    const percent = deg => `${deg}° (${Math.round(100 * Math.tan(deg * Math.PI / 180))} %)`;
    element.innerText = percent(max);
    panel.querySelector('#slope-half').innerText = percent(Math.round(max / 2));
    panel.querySelector('#slope-max').innerText = percent(max) + ' et plus';
}

// ---------- scenarios ----------
export function openScenarios() {
    open('scenarios', () => {
        const s = store.state;
        const fail = err => toast(err.message, 5000);
        const rename = scenario => ask({
            title: 'Renommer le scénario', submit: 'Renommer', html: `<label class="field">Nom <input name="name" maxlength="80" value="${esc(scenario.name)}" required></label>`,
            onSubmit: f => store.renameScenario(scenario.id, f.name.value)
        });
        const create = from => ask({
            title: 'Nouveau scénario', submit: 'Créer',
            html: `<label class="field">Nom <input name="name" maxlength="80" required></label>
                <div><label class="check"><input type="radio" name="from" value="${from.id}" checked>Copier « ${esc(from.name)} » (${plural(from.size, 'élément')})</label>
                <label class="check"><input type="radio" name="from" value="">Partir d’une carte vide</label></div>`,
            onSubmit: async f => { await store.createScenario(f.elements.name.value, Number(f.elements.from.value) || null); close(); toast(`Scénario « ${store.scenarioName(store.state.scenario)} » créé. Vous travaillez maintenant dedans.`, 5000); }
        });
        const find = element => s.scenarios.find(x => x.id === Number(element.closest('[data-id]').dataset.id));
        return {
            title: 'Scénarios', subtitle: 'Chaque scénario a ses propres zones, tracés et lieux. Tout est enregistré au fur et à mesure.',
            html: `<section class="block"><div class="row"><button class="btn primary" data-act="create">${icon('add')}Nouveau scénario</button></div></section>
                <div>${s.scenarios.map(x => `<div class="scenario" data-id="${x.id}">
                    <div><strong>${esc(x.name)}</strong> ${x.id === s.scenario ? '<span class="tag">Ouvert</span>' : ''}</div>
                    ${x.id === s.scenario ? '<span></span>' : '<button class="btn small" data-act="open">Ouvrir</button>'}
                    <button class="icon-btn" data-act="menu" aria-label="Options de ${esc(x.name)}">${icon('more')}</button>
                    <span class="small muted">${plural(x.size, 'élément')}${x.author ? ' · par ' + esc(x.author) : ''} · ${formatDate(x.created_at, false)}</span></div>`).join('')}</div>
                <section class="block"><h3>Regarder la même chose</h3><p class="muted small">Ouvre le scénario « ${esc(store.scenarioName(s.scenario))} » chez toutes les personnes connectées. Celles qui ouvriront la carte plus tard arriveront dessus.</p>
                <div class="row"><button class="btn" data-act="show">${icon('show')}Montrer à tout le monde</button></div></section>
                <section class="block"><p class="muted small">Les parcelles du projet, leurs notes et leurs étoiles sont communes à tous les scénarios.</p></section>`,
            actions: {
                create: () => create(s.scenarios.find(x => x.id === s.scenario)),
                open: async button => { await store.openScenario(find(button).id); },
                show: button => { button.disabled = true; store.showScenario(s.scenario).then(() => toast('Tout le monde voit maintenant ce scénario.')).catch(fail).finally(() => { button.disabled = false; }); },
                menu: button => {
                    const x = find(button);
                    openMenu(button, [
                        { icon: 'edit', label: 'Renommer', run: () => rename(x) },
                        { icon: 'copy', label: 'Copier', run: () => create(x) },
                        ...(s.scenarios.length > 1 && (me.admin || x.author === me.username) ? [{ icon: 'delete', label: 'Supprimer', danger: true, run: () => ask({
                            title: `Supprimer « ${x.name} » ?`, submit: 'Supprimer', danger: true, html: `<p>${x.size ? `Ses ${plural(x.size, 'élément')} disparaissent pour tout le monde.` : 'Il est vide.'}</p>`, onSubmit: () => store.deleteScenario(x.id)
                        }) }] : [])
                    ]);
                }
            }
        };
    });
}
store.setBusy(() => !!getDrawing() || openName() === 'form' || !!document.querySelector('dialog[open]'));
