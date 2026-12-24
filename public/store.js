// The data of the open project: what the server knows, plus what this device hasn't been able to send yet.
// Every change goes through a queue kept in the browser: it shows at once, and it survives a lost
// connection or a closed page. Open maps ask the server for news every few seconds.
import { SITE, SLUG, api, projectStorage, session, toast } from './common.js';

const POLL = 4000;
export let state = null;    // what is shown, see rebuild()
let server = null;          // last answer of /state
let current = Number(projectStorage.getItem('scenario')) || 0;
let settled = [];           // accepted by the server, but not in its last answer yet
let offline = false;
const renamed = new Map();  // temporary id -> number given by the server
const listeners = new Set();
export const onChange = fn => { listeners.add(fn); return () => listeners.delete(fn); };
export const realId = id => renamed.get(id) ?? id;

// ---------- changes ----------
// request: what to send. apply: the same change on the local state.
const find = (list, id) => list.find(x => x.id === id);
const without = (list, id) => list.filter(x => x.id !== id);
const OPERATIONS = {
    addDrawing: {
        request: o => ['/drawings', 'POST', { ...o.fields, scenario: o.scenario, key: o.key }],
        apply(s, o) {
            if ((o.scenario && o.scenario !== s.scenario) || find(s.drawings, o.id)) return;
            s.drawings.push({ name: '', category: '', color: '', icon: '', description: '', ...o.fields, id: o.id, author: session.username, created_at: o.at });
        }
    },
    editDrawing: {
        request: o => [`/drawings/${o.id}`, 'PUT', o.fields],
        apply(s, o) { const drawing = find(s.drawings, o.id); if (drawing) Object.assign(drawing, o.fields); }
    },
    deleteDrawing: { request: o => [`/drawings/${o.id}`, 'DELETE'], apply(s, o) { s.drawings = without(s.drawings, o.id); } },
    highlight: {
        request: o => [`/parcels/${o.parcel}/highlight`, 'PUT', { on: o.on }],
        apply(s, o) { if (o.on) s.highlighted.add(o.parcel); else s.highlighted.delete(o.parcel); }
    },
    note: {
        request: o => [`/parcels/${o.parcel}/note`, 'PUT', { content: o.content }],
        apply(s, o) { if (o.content) s.notes[o.parcel] = { content: o.content, author: session.username, updated_at: o.at }; else delete s.notes[o.parcel]; }
    },
    rate: {
        request: o => [`/ratings/${o.ref}`, 'PUT', { rating: o.rating }],
        apply(s, o) { if (o.rating) s.ratings[o.ref] = o.rating; else delete s.ratings[o.ref]; }
    },
    addMessage: {
        request: o => [`/messages/${o.ref}`, 'POST', { content: o.content, key: o.key }],
        apply(s, o) { if (!find(s.messages, o.id)) s.messages.push({ id: o.id, ref: o.ref, content: o.content, author: session.username, created_at: o.at }); }
    },
    editMessage: {
        request: o => [`/messages/${o.id}`, 'PUT', { content: o.content }],
        apply(s, o) { const message = find(s.messages, o.id); if (message) message.content = o.content; }
    },
    deleteMessage: { request: o => [`/messages/${o.id}`, 'DELETE'], apply(s, o) { s.messages = without(s.messages, o.id); } }
};

const readQueue = () => JSON.parse(projectStorage.getItem('outbox') || '[]');
function writeQueue(queue) {
    if (queue.length) projectStorage.setItem('outbox', JSON.stringify(queue));
    else projectStorage.removeItem('outbox');
}
// The last answer of the server, to open the project without network
function keepState() {
    try { projectStorage.setItem('state', JSON.stringify(server)); }
    catch { projectStorage.removeItem('state'); } // full: what is waiting to be sent matters more
}

function rebuild() {
    if (!server) return;
    const queue = readQueue();
    state = {
        ...server, drawings: server.drawings.map(d => ({ ...d })), messages: server.messages.map(m => ({ ...m })),
        notes: { ...server.notes }, ratings: { ...server.ratings }, highlighted: new Set(server.highlighted),
        pending: queue.length, offline
    };
    for (const operation of [...settled, ...queue]) OPERATIONS[operation.type]?.apply(state, operation);
    listeners.forEach(fn => fn(state));
}

const temporaryId = () => 'new-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
function change(type, details) {
    const operation = { type, key: temporaryId(), at: new Date().toISOString(), ...details };
    if (type.startsWith('add')) operation.id = operation.key;
    const queue = [...readQueue(), operation];
    try {
        try { writeQueue(queue); }
        catch { projectStorage.removeItem('state'); writeQueue(queue); }
    } catch { toast('La mémoire du navigateur est pleine : ce changement n’a pas pu être gardé.', 6000); return null; }
    rebuild();
    sync();
    return operation.id;
}
export const addDrawing = fields => change('addDrawing', { fields, scenario: state.scenario });
export const editDrawing = (id, fields) => change('editDrawing', { id: realId(id), fields });
export const deleteDrawing = id => change('deleteDrawing', { id: realId(id) });
export const setHighlight = (parcel, on) => change('highlight', { parcel, on });
export const setNote = (parcel, content) => change('note', { parcel, content: content.trim() });
export const setRating = (ref, rating) => change('rate', { ref, rating });
export const addMessage = (ref, content) => change('addMessage', { ref, content });
export const editMessage = (id, content) => change('editMessage', { id: realId(id), content });
export const deleteMessage = id => change('deleteMessage', { id: realId(id) });

// ---------- talking to the server ----------
const canRetry = err => !err.status || [401, 429, 502, 503, 504].includes(err.status);
async function sendQueue() {
    for (let operation; (operation = readQueue()[0]);) {
        let result = null;
        try {
            result = await api(...OPERATIONS[operation.type].request(operation));
        } catch (err) {
            if (canRetry(err)) throw err;
            // Refused for good: put aside so that it doesn't block the others, but nothing typed is lost
            const refused = JSON.parse(projectStorage.getItem('outboxRefused') || '[]');
            projectStorage.setItem('outboxRefused', JSON.stringify([...refused, { ...operation, error: err.message }].slice(-20)));
            toast(err.message, 5000);
        }
        const number = operation.type.startsWith('add') && result ? result.id : null;
        const rename = o => number === null ? o : { ...o, id: o.id === operation.id ? number : o.id, ref: o.ref === 'drawing:' + operation.id ? 'drawing:' + number : o.ref };
        if (number !== null) renamed.set(operation.id, number);
        writeQueue(readQueue().filter(o => o.key !== operation.key).map(rename));
        if (result) settled.push(rename(operation));
    }
}
async function fetchState() {
    const included = settled.length, asked = current;
    const answer = await api(`/state?scenario=${current}&revision=${server?.scenario === current ? server.revision : 0}`);
    if (asked !== current) return fetchState(); // another scenario was opened meanwhile
    settled.splice(0, included);
    if (!answer.scenario) return false; // nothing new
    const lost = asked && answer.scenario !== asked && server?.scenario === asked;
    server = answer;
    current = answer.scenario;
    if (session.token) keepState(); // not after a logout
    projectStorage.setItem('scenario', current);
    if (lost) toast('Ce scénario a été supprimé. Voici « ' + scenarioName(current) + ' ».', 6000);
    return true;
}
export const scenarioName = id => server.scenarios.find(s => s.id === id)?.name || '';

// One exchange at a time, and only one open tab at a time sends the shared queue
let last = Promise.resolve(), started = false;
export function sync() {
    last = last.then(async () => {
        let news = false;
        try {
            if (readQueue().length) await (navigator.locks ? navigator.locks.request(`${SITE}:${SLUG}:outbox`, sendQueue) : sendQueue());
            news = await fetchState();
            offline = false;
        } catch (err) {
            offline = !err.status;
            if ([403, 404].includes(err.status)) projectStorage.removeItem('state'); // no longer for this person
            if (!server) {
                server = err.status !== 401 && canRetry(err) ? JSON.parse(projectStorage.getItem('state')) : null;
                if (!server) throw err;
                current = server.scenario;
                news = true;
            }
        }
        if (news || state?.offline !== offline || state.pending !== readQueue().length) rebuild();
        if (started) followShown();
    });
    const result = last;
    last = last.catch(() => {});
    return result;
}

export async function start(scenario) { // scenario: the one of the link that was followed, if any
    if (scenario) current = scenario;
    await sync();
    adoptOldQueues();
    if (scenario) projectStorage.setItem('shownSeen', server.shown.count);
    followShown(true);
    started = true;
    setInterval(() => { if (!document.hidden) sync(); }, POLL);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) sync(); });
    window.addEventListener('online', sync);
    window.addEventListener('storage', e => { if (e.key === `${SITE}:${SLUG}:outbox`) { rebuild(); sync(); } }); // changed in another tab
}

// ---------- scenarios ----------
export function openScenario(id) {
    current = id;
    projectStorage.setItem('scenario', id);
    return sync();
}
// Scenario actions need the server: first send what is waiting, so that a copy is complete
async function online(action) {
    await sync();
    if (offline || readQueue().length) throw new Error('Il faut être connecté à internet pour cela.');
    const result = await action();
    await sync();
    return result;
}
export const createScenario = (name, from) => online(async () => { const { id } = await api('/scenarios', 'POST', { name, from }); current = id; });
export const renameScenario = (id, name) => online(() => api('/scenarios/' + id, 'PUT', { name }));
export const deleteScenario = id => online(async () => {
    await api('/scenarios/' + id, 'DELETE');
    if (id === current) { server = { ...server, scenario: 0 }; current = 0; }
});
export const showScenario = id => online(async () => {
    projectStorage.setItem('shownSeen', server.shown.count + 1); // no need to tell the one who shows
    await api(`/scenarios/${id}/show`, 'POST', {});
});

// Someone asked everyone to look at a scenario: open it, unless the user is in the middle of something
let busy = () => false;
export const setBusy = fn => { busy = fn; };
function followShown(first = false) {
    const { scenario, by, count } = server.shown;
    if (count <= (Number(projectStorage.getItem('shownSeen')) || 0) || busy()) return;
    projectStorage.setItem('shownSeen', count);
    if (scenario === current || !server.scenarios.some(s => s.id === scenario)) return;
    if (!first) toast(`${by} montre le scénario « ${scenarioName(scenario)} » à tout le monde.`, 6000);
    openScenario(scenario);
}

// What the pages of the former separate sites had not sent yet
function adoptOldQueues() {
    const take = key => { const list = JSON.parse(projectStorage.getItem(key) || '[]'); projectStorage.removeItem(key); return list; };
    const points = list => list.map(p => Array.isArray(p) ? p : [p.lat, p.lng]);
    for (const n of take('offlineNotes')) {
        if (n.type === 'public') change('note', { parcel: n.parcelId, content: n.content });
        else change('addMessage', { ref: 'parcel:' + n.parcelId, content: n.content });
    }
    for (const { entityRef, rating } of take('offlineRatings')) {
        const drawing = server.drawings.find(d => d.oldRef === entityRef);
        if (entityRef.startsWith('parcel:') || drawing) change('rate', { ref: drawing ? 'drawing:' + drawing.id : entityRef, rating });
    }
    for (const l of take('offlineLines')) change('addDrawing', { fields: { kind: 'line', category: l.type || '', color: l.color, points: points(l.coordinates || l.coords) } });
    for (const s of take('offlineSurfaces')) change('addDrawing', { fields: { kind: 'zone', name: s.name || '', category: s.category || '', color: s.color, points: points(s.coordinates) } });
}
