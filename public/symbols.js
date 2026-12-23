// Choosing the symbol of a place: a short list, those already used in the project, and any other character
import { PLACE_ICONS, icon, placeIcon, placeLabel } from './icons.js';
import { ask, esc } from './common.js';

const USUAL = ['📌', '⚠️', '🚧', '🌳', '💧', '⚡', '🚜', '🏢', '🚩', '❌'];
const label = char => PLACE_ICONS[char] ? placeLabel(char) : 'Perso';
const button = (char, pressed) => `<button type="button" data-act="symbol" data-k="${esc(char)}" aria-pressed="${pressed}">${placeIcon(char)}${esc(label(char))}</button>`;

export function symbolButtons(current, used = []) {
    const same = char => char === '📍' ? '📌' : char, chosen = same(current);
    return [...new Set([...USUAL, ...used.map(same), chosen])].filter(Boolean).map(char => button(char, char === chosen)).join('')
        + `<button type="button" data-act="otherSymbol">${icon('add')}Autre…</button>`;
}

const firstCharacter = text => globalThis.Intl?.Segmenter ? [...new Intl.Segmenter('fr', { granularity: 'grapheme' }).segment(text)][0]?.segment : [...text][0];

// Resolves to the character, or null when closed
export async function chooseOther(current) {
    let char = null;
    await ask({
        title: 'Autre symbole', submit: 'Choisir',
        html: `<label class="field">Tapez ou collez un emoji <input name="char" maxlength="24" autocomplete="off" value="${PLACE_ICONS[current] ? '' : esc(current)}"></label>
            <div class="field">Ou choisissez<div class="symbols">${Object.keys(PLACE_ICONS).filter(k => !USUAL.includes(k)).map(k => button(k, k === current)).join('')}</div></div>`,
        onOpen: form => form.addEventListener('click', e => {
            const picked = e.target.closest('[data-act=symbol]');
            if (picked) { form.elements.char.value = picked.dataset.k; form.requestSubmit(); }
        }),
        onSubmit: form => {
            const typed = firstCharacter(form.elements.char.value.trim());
            if (!typed || typed.length > 16) throw new Error('Tapez un emoji ou une lettre.');
            char = typed;
        }
    });
    return char;
}
