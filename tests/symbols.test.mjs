import assert from 'node:assert/strict';
import { test } from 'node:test';
import { visit } from './helpers/fake-browser.mjs';

visit('/cadastre/one/');
const { PLACE_ICONS, icon, placeIcon, placeLabel } = await import('../public/icons.js');
const { symbolButtons } = await import('../public/symbols.js');
const keys = html => [...html.matchAll(/data-k="([^"]+)"/g)].map(m => m[1]), pressed = html => [...html.matchAll(/data-k="([^"]+)" aria-pressed="true"/g)].map(m => m[1]);

test('every known symbol has a name and a drawing', () => {
    for (const [char, { label, shape: [size, path] }] of Object.entries(PLACE_ICONS)) {
        assert.ok(label && size > 0 && path.length > 10, char);
        assert.match(placeIcon(char), /^<svg /);
    }
    assert.match(icon('zoomIn'), /^<svg /);
});
test('any other character is shown as is, without letting HTML in', () => {
    assert.match(placeIcon('🦄'), /🦄/);
    assert.doesNotMatch(placeIcon('<b>'), /<b>/);
    assert.deepEqual([placeLabel('💧'), placeLabel('🦄'), placeLabel('')], ['Eau', '🦄', '']);
});
test('the picker: a short list, then what the project uses, each once, and the current one pressed', () => {
    const usual = keys(symbolButtons('📌'));
    assert.ok(usual.length <= 12, 'keep it short');
    assert.deepEqual(keys(symbolButtons('📌', ['🦄', '💧', '🦄'])), [...usual, '🦄']);
    assert.deepEqual([pressed(symbolButtons('💧')), pressed(symbolButtons('🎭')), pressed(symbolButtons('📍'))], [['💧'], ['🎭'], ['📌']]); // 📍: from older maps
    assert.match(symbolButtons('📌'), /Autre…<\/button>$/);
});
