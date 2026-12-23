// Minimal Excel file writer.
// sheets: [{ name, columns: [{ label, width, format: 'integer' | 'decimal' | 'date', sum }], rows: [[value, ...]] }]
const encoder = new TextEncoder();
const xml = value => String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n', MAIN = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const STYLE = { header: 1, integer: 2, decimal: 3, date: 4, total: 5, totalInteger: 6, totalDecimal: 7 };
const STYLES = `${HEAD}<styleSheet ${MAIN}><numFmts count="2"><numFmt numFmtId="164" formatCode="#,##0.0"/><numFmt numFmtId="165" formatCode="dd/mm/yyyy"/></numFmts>
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE4EEF5"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border><left/><right/><top style="thin"><color auto="1"/></top><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="8"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="0" fontId="1" fillId="0" borderId="1" xfId="0" applyFont="1" applyBorder="1"/><xf numFmtId="3" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/><xf numFmtId="164" fontId="1" fillId="0" borderId="1" xfId="0" applyNumberFormat="1" applyFont="1" applyBorder="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;

const letter = i => (i >= 26 ? letter(Math.floor(i / 26) - 1) : '') + String.fromCharCode(65 + i % 26);
const textCell = (ref, value, style = 0) => `<c r="${ref}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${xml(value)}</t></is></c>`;
const excelDate = date => (date.getTime() - Date.UTC(1899, 11, 30)) / 86400000;

function sheetXml({ columns, rows }) {
    const last = letter(columns.length - 1), end = rows.length + 1;
    const cell = (value, column, r) => {
        const ref = letter(column) + r, format = columns[column].format;
        if (value === null || value === undefined || value === '') return '';
        if (value instanceof Date) return `<c r="${ref}" s="${STYLE.date}"><v>${Math.floor(excelDate(value))}</v></c>`;
        if (typeof value === 'number') return `<c r="${ref}" s="${STYLE[format] || 0}"><v>${value}</v></c>`;
        return textCell(ref, value);
    };
    // SUBTOTAL(109) adds up the visible rows only: the total follows the filters of the file
    const total = rows.length && columns.some(c => c.sum) ? `<row r="${end + 1}">${columns.map((c, i) => {
        const ref = letter(i) + (end + 1), sum = rows.reduce((t, row) => t + (Number(row[i]) || 0), 0);
        if (c.sum) return `<c r="${ref}" s="${c.format === 'decimal' ? STYLE.totalDecimal : STYLE.totalInteger}"><f>SUBTOTAL(109,${letter(i)}2:${letter(i)}${end})</f><v>${sum}</v></c>`;
        return i === 0 ? textCell(ref, 'Total', STYLE.total) : `<c r="${ref}" s="${STYLE.total}"/>`;
    }).join('')}</row>` : '';
    return `${HEAD}<worksheet ${MAIN}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>`
        + `<cols>${columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${c.width || 14}" customWidth="1"/>`).join('')}</cols>`
        + `<sheetData><row r="1">${columns.map((c, i) => textCell(letter(i) + 1, c.label, STYLE.header)).join('')}</row>`
        + rows.map((row, r) => `<row r="${r + 2}">${row.map((value, i) => cell(value, i, r + 2)).join('')}</row>`).join('') + total
        + `</sheetData><autoFilter ref="A1:${last}${end}"/></worksheet>`;
}

// ---------- zip ----------
const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xEDB88320 ^ (n >>> 1) : n >>> 1; return n; });
function crc32(bytes) {
    let crc = 0xFFFFFFFF;
    for (const byte of bytes) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
    return (crc ^ 0xFFFFFFFF) >>> 0;
}
async function deflate(bytes) { // null on browsers that can't: the file is then stored as is
    try { return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()); }
    catch { return null; }
}
const little = (...pairs) => { // [value, size in bytes], ...
    const out = [];
    for (const [value, size] of pairs) for (let i = 0; i < size; i++) out.push(value >>> (8 * i) & 255);
    return Uint8Array.from(out);
};
async function zip(files) {
    const parts = [], directory = [];
    let offset = 0;
    for (const [name, content] of files) {
        const raw = encoder.encode(content), packed = await deflate(raw), data = packed || raw, path = encoder.encode(name);
        // version, flags (UTF-8 names), method, time, date (1 Jan 2026), checksum, sizes, name length, extra length
        const common = [[20, 2], [0x0800, 2], [packed ? 8 : 0, 2], [0, 2], [(2026 - 1980) << 9 | 1 << 5 | 1, 2], [crc32(raw), 4], [data.length, 4], [raw.length, 4], [path.length, 2], [0, 2]];
        const header = little([0x04034b50, 4], ...common);
        parts.push(header, path, data);
        directory.push(little([0x02014b50, 4], [20, 2], ...common, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]), path);
        offset += header.length + path.length + data.length;
    }
    const size = directory.reduce((n, part) => n + part.length, 0);
    return new Blob([...parts, ...directory, little([0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [offset, 4], [0, 2])],
        { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export function makeXlsx(sheets) {
    const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships', PACKAGE = 'http://schemas.openxmlformats.org/package/2006', TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
    const names = sheets.map(s => s.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31));
    return zip([
        ['[Content_Types].xml', `${HEAD}<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${TYPE}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${TYPE}.styles+xml"/>${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${TYPE}.worksheet+xml"/>`).join('')}</Types>`],
        ['_rels/.rels', `${HEAD}<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
        ['xl/workbook.xml', `${HEAD}<workbook ${MAIN} xmlns:r="${REL}"><sheets>${names.map((name, i) => `<sheet name="${xml(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('')}</sheets><definedNames>${sheets.map((s, i) => `<definedName name="_xlnm._FilterDatabase" localSheetId="${i}" hidden="1">'${xml(names[i]).replace(/'/g, "''")}'!$A$1:$${letter(s.columns.length - 1)}$${s.rows.length + 1}</definedName>`).join('')}</definedNames><calcPr fullCalcOnLoad="1"/></workbook>`],
        ['xl/_rels/workbook.xml.rels', `${HEAD}<Relationships xmlns="${PACKAGE}/relationships">${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="${REL}/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length + 1}" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
        ['xl/styles.xml', STYLES],
        ...sheets.map((sheet, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheetXml(sheet)])
    ]);
}
