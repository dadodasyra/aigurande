import assert from 'node:assert/strict';
import { test } from 'node:test';
import zlib from 'node:zlib';
import { makeXlsx } from '../public/xlsx.js';

// Reads the zip the way Excel does: from the directory at its end, checking sizes and checksums
function unzip(buffer) {
    const end = buffer.length - 22, files = {};
    assert.equal(buffer.readUInt32LE(end), 0x06054b50, 'end of the zip');
    let at = buffer.readUInt32LE(end + 16);
    assert.equal(at + buffer.readUInt32LE(end + 12), end, 'size of the directory');
    for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
        assert.equal(buffer.readUInt32LE(at), 0x02014b50, 'entry of the directory');
        const [method, crc, packed, size, nameLength, start] = [buffer.readUInt16LE(at + 10), buffer.readUInt32LE(at + 16), buffer.readUInt32LE(at + 20), buffer.readUInt32LE(at + 24), buffer.readUInt16LE(at + 28), buffer.readUInt32LE(at + 42)];
        const name = buffer.toString('utf8', at + 46, at + 46 + nameLength), content = start + 30 + nameLength;
        assert.equal(buffer.readUInt32LE(start), 0x04034b50, 'header of ' + name);
        assert.equal(buffer.toString('utf8', start + 30, content), name);
        const data = buffer.subarray(content, content + packed), raw = method ? zlib.inflateRawSync(data) : data;
        assert.deepEqual([raw.length, zlib.crc32(raw)], [size, crc], 'content of ' + name);
        files[name] = raw.toString('utf8');
        at += 46 + nameLength;
    }
    return files;
}
const open = async sheets => unzip(Buffer.from(await (await makeXlsx(sheets)).arrayBuffer()));
const cell = (sheet, ref) => new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>(.*?)</c>)`).exec(sheet);
const columns = [{ label: 'Nom', width: 20 }, { label: 'Surface (m²)', format: 'integer', sum: true }, { label: 'Pente', format: 'decimal' }, { label: 'Le', format: 'date' }];

test('a complete file, whose parts refer to each other', async () => {
    const files = await open([{ name: 'Parcelles', columns, rows: [['a', 1, 1.5, null]] }, { name: 'Zones', columns, rows: [] }]);
    assert.deepEqual(Object.keys(files).sort(), ['[Content_Types].xml', '_rels/.rels', 'xl/_rels/workbook.xml.rels', 'xl/styles.xml', 'xl/workbook.xml', 'xl/worksheets/sheet1.xml', 'xl/worksheets/sheet2.xml']);
    const targets = Object.fromEntries([...files['xl/_rels/workbook.xml.rels'].matchAll(/Id="(\w+)"[^>]*Target="([^"]+)"/g)].map(m => [m[1], m[2]]));
    const sheets = [...files['xl/workbook.xml'].matchAll(/<sheet name="([^"]+)"[^>]*r:id="(\w+)"/g)].map(m => [m[1], targets[m[2]]]);
    assert.deepEqual(sheets, [['Parcelles', 'worksheets/sheet1.xml'], ['Zones', 'worksheets/sheet2.xml']]);
    for (const [name, xml] of Object.entries(files)) { // every tag is closed
        const open = [];
        for (const [, close, tag, , alone] of xml.replace(/<\?.*?\?>/, '').matchAll(/<(\/?)([\w:]+)((?:\s[^>]*?)?)(\/?)>/g)) if (close) assert.equal(open.pop(), tag, name); else if (!alone) open.push(tag);
        assert.deepEqual(open, [], name);
    }
});

test('numbers, dates and texts are written as such', async () => {
    const sheet = (await open([{ name: 'x', columns, rows: [['12', 1234, 2.5, new Date('2026-07-14T10:00:00Z')], ['', 0, null, undefined]] }]))['xl/worksheets/sheet1.xml'];
    assert.match(cell(sheet, 'A2')[0], /t="inlineStr".*>12</, 'a text that looks like a number stays a text');
    assert.match(cell(sheet, 'B2')[2], /^<v>1234<\/v>$/);
    assert.match(cell(sheet, 'C2')[2], /^<v>2.5<\/v>$/);
    assert.match(cell(sheet, 'D2')[2], /^<v>46217<\/v>$/); // 14 July 2026 for Excel
    assert.deepEqual([cell(sheet, 'A3'), cell(sheet, 'C3'), cell(sheet, 'D3')], [null, null, null], 'empty cells are left out');
    assert.match(cell(sheet, 'B3')[2], /<v>0<\/v>/, 'zero is not empty');
});

test('the total follows the filters, and covers every row', async () => {
    const files = await open([{ name: 'x', columns, rows: [['a', 10, 1, null], ['b', 32, 1, null]] }]), sheet = files['xl/worksheets/sheet1.xml'];
    assert.match(cell(sheet, 'B4')[2], /^<f>SUBTOTAL\(109,B2:B3\)<\/f><v>42<\/v>$/);
    assert.match(cell(sheet, 'A4')[2], />Total</);
    assert.match(sheet, /<autoFilter ref="A1:D3"\/>/, 'the total is not one of the filtered rows');
    const empty = (await open([{ name: 'x', columns, rows: [] }]))['xl/worksheets/sheet1.xml'];
    assert.doesNotMatch(empty, /SUBTOTAL/);
});

test('texts typed by people can’t break the file', async () => {
    const files = await open([{ name: `L'été [2026] <a/b> & un nom vraiment trop long`, columns: columns.slice(0, 1), rows: [['<b>&"\u0000\u0008 été 🌳\nligne']] }]);
    assert.match(files['xl/worksheets/sheet1.xml'], /&lt;b&gt;&amp;&quot; été 🌳\nligne/);
    const name = /<sheet name="([^"]+)"/.exec(files['xl/workbook.xml'])[1].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    assert.ok(name.length <= 31 && !/[\\/?*[\]:]/.test(name), name);
    assert.match(files['xl/workbook.xml'], /'L''été /, 'the apostrophe is doubled in a reference');
});

test('columns after Z', async () => {
    const many = Array.from({ length: 28 }, (_, i) => ({ label: 'c' + i })), sheet = (await open([{ name: 'x', columns: many, rows: [many.map((_, i) => i)] }]))['xl/worksheets/sheet1.xml'];
    assert.match(cell(sheet, 'AB2')[2], /<v>27<\/v>/);
});
