import assert from 'node:assert/strict';
import { test } from 'node:test';
import { visit } from './helpers/fake-browser.mjs';

visit('/cadastre/one/');
const { PLACE_ICONS, colorOn, icon, placeColor, placeIcon, placeLabel, placePin } = await import('../public/icons.js');
const { symbolButtons } = await import('../public/symbols.js');
const keys = html => [...html.matchAll(/data-k="([^"]+)"/g)].map(m => m[1]), pressed = html => [...html.matchAll(/data-k="([^"]+)" aria-pressed="true"/g)].map(m => m[1]);

test('every known symbol has a name and a drawing', () => {
    for (const [char, { label, shape: [size, path] }] of Object.entries(PLACE_ICONS)) {
        assert.ok(label && size > 0 && path.length > 10, char);
        assert.match(placeIcon(char), /^<svg /);
    }
    assert.match(icon('zoomIn'), /^<svg /);
});
test('the colour of a place: the one chosen, or the one of its symbol', () => {
    for (const char of Object.keys(PLACE_ICONS)) assert.ok(PLACE_ICONS[char].color, char);
    assert.deepEqual([placeColor({ icon: '💧', color: '' }), placeColor({ icon: '💧', color: '#123456' }), placeColor({ icon: '📍' })], ['blue', '#123456', 'red']);
    assert.match(placeColor({ icon: '🦄', color: '' }), /^#/);
    assert.deepEqual(['#ffffff', '#d9a800', '#e8720c', '#000000', 'blue'].map(colorOn), ['#1c2328', '#1c2328', '#fff', '#fff', '#fff']); // the symbol can be read on it
    assert.doesNotMatch(placePin({ icon: '💧', color: '"><b>' }), /<b>/);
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
