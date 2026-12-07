import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, deflateSync } from 'node:zlib';
import test from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createExtractionBudget, extractProjectDocument, ExtractionBudgetError } from '../src/project-docs-extract.mjs';
import { openProjectDocsStore, PROJECT_DOCS_ACTIONS, PROJECT_DOCS_TOOL_NAMES, readProjectDocsConfig } from '../src/project-docs-store.mjs';

const serverPath = fileURLToPath(new URL('../src/project-docs-mcp.mjs', import.meta.url));
const MiB = 1024 * 1024;
const temp = async () => await mkdtemp(join(tmpdir(), 'tc-project-docs-'));
const clean = async root => await rm(root, { recursive: true, force: true });

async function usingServer(run) {
  const workspace = await temp();
  const config = join(workspace, 'project-docs.json');
  const root = join(workspace, 'documents');
  const transport = new StdioClientTransport({
    command: process.execPath, args: [serverPath, config], cwd: workspace, stderr: 'inherit',
  });
  const client = new Client({ name: 'project-docs-tests', version: '1.0.0' },
    { versionNegotiation: { mode: { pin: '2026-07-28' } } });
  try {
    await mkdir(root);
    await client.connect(transport);
    const configure = async (folders = [root], exclusions = []) =>
      await writeFile(config, JSON.stringify({ version: 1, folders, exclusions }));
    const call = async (name, args, isError = false) => {
      const result = await client.callTool({ name, arguments: args });
      assert.equal(result.isError, isError, JSON.stringify(result.structuredContent));
      assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent);
      return result.structuredContent;
    };
    await run({ workspace, root, config, configure, call, client });
  } finally {
    try { await client.close(); }
    finally {
      try { await transport.close(); }
      finally { await clean(workspace); }
    }
  }
}

function crc32(bytes) {
  let state = -1;
  for (const byte of bytes) {
    state ^= byte;
    for (let bit = 0; bit < 8; bit++) state = (state >>> 1) ^ (state & 1 ? 0xedb88320 : 0);
  }
  return ~state >>> 0;
}

function zip(parts) {
  const locals = [], entries = [];
  let offset = 0;
  for (const [path, content, options = {}] of parts) {
    const name = Buffer.from(path);
    const bytes = Buffer.from(content);
    const method = options.stored ? 0 : 8;
    const packed = options.stored ? bytes : deflateRawSync(bytes);
    const size = options.size ?? bytes.length;
    const crc = crc32(bytes);
    const local = Buffer.alloc(30), central = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    offset += local.length + name.length + packed.length;
    locals.push(local, name, packed);
    entries.push(central, name);
  }
  const directory = Buffer.concat(entries), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(parts.length, 8);
  end.writeUInt16LE(parts.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const word = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Prüfplan &amp; Anlage</w:t></w:r></w:p>'
  + '<w:p><w:r><w:t>&lt;Test&gt; &quot;OK&quot; &apos;fertig&apos; &#228; &#xDF;</w:t>'
  + '<w:br/><w:t>Freigabe</w:t><w:tab/><w:t>ja</w:t></w:r></w:p>'
  + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Signal</w:t></w:r></w:p></w:tc>'
  + '<w:tc><w:p><w:r><w:t>Tür zu</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
  + '<w:p><w:r><w:t>Dokumentende</w:t></w:r></w:p></w:body></w:document>';

const sheetNamespace = ' xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
const relationNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
function workbook() {
  return zip([
    ['xl/workbook.xml', '<workbook' + sheetNamespace + ' xmlns:r="' + relationNamespace + '"><sheets>'
      + '<sheet name="Eingänge" sheetId="1" r:id="rId3"/><sheet name="Ausgänge &amp; Status" sheetId="2" r:id="rId1"/>'
      + '</sheets></workbook>'],
    ['xl/_rels/workbook.xml.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId3" Type="' + relationNamespace + '/worksheet" Target="worksheets/sheet2.xml"/>'
      + '<Relationship Id="rId1" Type="' + relationNamespace + '/worksheet" Target="/xl/worksheets/sheet1.xml"/>'
      + '</Relationships>'],
    ['xl/sharedStrings.xml', '<sst' + sheetNamespace + '><si><r><t>Tür</t></r><r><t>überwachung</t></r></si></sst>'],
    ['xl/worksheets/sheet2.xml', '<worksheet' + sheetNamespace + '><sheetData>'
      + '<row r="7"><c r="A7" t="s"><v>0</v></c><c r="C7"><v>3.5</v></c>'
      + '<c r="D7" t="b"><v>1</v></c><c r="E7" t="str"><f>CONCAT("O","K")</f><v>OK</v></c></row>'
      + '<row r="8"><c r="B8" t="inlineStr"><is><t>Eingang &#xE4;</t></is></c></row></sheetData></worksheet>'],
    ['xl/worksheets/sheet1.xml', '<worksheet' + sheetNamespace + '><sheetData>'
      + '<row r="3"><c r="C3" t="inlineStr"><is><r><t>Motorfreigabe</t></r><rPh><t>phonetic</t></rPh></is></c>'
      + '<c r="AB3" t="b"><v>0</v></c></row></sheetData></worksheet>'],
  ]);
}

function pdfStream(content, filter = '', dictionary = '') {
  const bytes = Buffer.from(content, 'latin1');
  const payload = filter ? deflateSync(bytes) : bytes;
  return Buffer.concat([
    Buffer.from('<< /Length ' + payload.length + (filter ? ' /Filter /FlateDecode' : '') + ' ' + dictionary + ' >>\nstream\n'),
    payload, Buffer.from('\nendstream'),
  ]);
}

function addPdfObjects(objects) {
  const chunks = [Buffer.from('%PDF-1.7\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  const offsets = [0];
  let offset = chunks[0].length;
  for (const [i, body] of objects.entries()) {
    const chunk = Buffer.concat([Buffer.from(i + 1 + ' 0 obj\n'), Buffer.from(body, 'latin1'), Buffer.from('\nendobj\n')]);
    offsets[i + 1] = offset;
    offset += chunk.length;
    chunks.push(chunk);
  }
  return { chunks, offsets, offset };
}

function tablePdf(objects, trailer = '') {
  const { chunks, offsets, offset } = addPdfObjects(objects);
  const rows = offsets.map(position => position ? String(position).padStart(10, '0') + ' 00000 n \n' : '0000000000 65535 f \n');
  return Buffer.concat([...chunks, Buffer.from('xref\n0 ' + rows.length + '\n' + rows.join('')
    + 'trailer\n<< /Size ' + rows.length + ' /Root 1 0 R ' + trailer + ' >>\nstartxref\n' + offset + '\n%%EOF\n')]);
}

const cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapType 2 def\n'
  + '1 begincodespacerange\n<00> <ff>\nendcodespacerange\n'
  + '2 beginbfchar\n<01> <00e4>\n<02> <00f6>\nendbfchar\n'
  + '2 beginbfrange\n<03> <04> [<00fc> <00df>]\n<11> <12> <00ff>\nendbfrange\n'
  + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
const romanFont = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

function textPdf() {
  return tablePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R 3 0 R] /Count 2 /Resources << /Font << /F1 7 0 R /F2 9 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 6 0 R >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 5 0 R >>',
    pdfStream('BT /F1 12 Tf (Projekt) Tj 0 -12 Td (Erste Seite) Tj ET'),
    pdfStream('BT /F1 12 Tf [(Pr) <03> (fung ) <01020304>] TJ T* <1112> Tj '
      + '(Klammer \\(x\\)) \x27 0 0 (nächste Zeile) " /F2 12 Tf (\\200) Tj ET', 'flate'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode 8 0 R >>',
    pdfStream(cmap, 'flate'),
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ]);
}

function streamPdf() {
  const pageObjects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 6 0 R >> >> /Contents 5 0 R >>',
  ];
  let header = '', position = 0;
  for (const [index, value] of pageObjects.entries()) {
    header += (index + 1) + ' ' + position + ' ';
    position += value.length + 1;
  }
  // Emit the object stream and contents at IDs 4 and 5, with xref type 2 for IDs 1–3.
  const { chunks, offsets, offset } = addPdfObjects([
    'null', 'null', 'null',
    pdfStream(header + pageObjects.join(' '), 'flate', '/Type /ObjStm /N 3 /First ' + header.length),
    pdfStream('BT /F1 12 Tf (Objektstrom) Tj ET', 'flate'),
    romanFont,
  ]);
  const rows = [[0, 0, 65535], [2, 4, 0], [2, 4, 1], [2, 4, 2], [1, offsets[4], 0], [1, offsets[5], 0],
    [1, offsets[6], 0], [1, offset, 0]];
  const predictor = Buffer.alloc(rows.length * 8);
  let previous = Buffer.alloc(7);
  for (const [index, [type, address, generation]] of rows.entries()) {
    const row = Buffer.alloc(7);
    row.writeUInt8(type, 0);
    row.writeUInt32BE(address, 1);
    row.writeUInt16BE(generation, 5);
    predictor[index * 8] = 2;
    for (let j = 0; j < row.length; j++) predictor[index * 8 + j + 1] = row[j] - previous[j];
    previous = row;
  }
  const xref = pdfStream(predictor, 'flate', '/Type /XRef /Size 8 /Root 1 0 R /W [1 4 2] /DecodeParms << /Columns 7 /Predictor 12 >>');
  return Buffer.concat([...chunks, Buffer.from('7 0 obj\n'), xref, Buffer.from('\nendobj\nstartxref\n' + offset + '\n%%EOF\n')]);
}

function fontPdf(content, fonts) {
  const resources = fonts.map((_, index) => '/F' + (index + 1) + ' ' + (index + 5) + ' 0 R').join(' ');
  return tablePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /Resources << /Font << ' + resources + ' >> >> /Contents 4 0 R >>',
    pdfStream(content, 'flate'),
    ...fonts,
  ]);
}

function assertReadLimit(result) {
  assert.ok(Buffer.byteLength(JSON.stringify(result), 'utf8') <= 64 * 1024);
}

test('config validates the schema, rejects linked files and keeps the OpenCode action names single-prefixed', async () => {
  const root = await temp();
  try {
    const path = join(root, 'project-docs.json');
    assert.deepEqual(PROJECT_DOCS_TOOL_NAMES, ['project_docs_list', 'project_docs_search', 'project_docs_read']);
    assert.deepEqual(PROJECT_DOCS_ACTIONS, PROJECT_DOCS_TOOL_NAMES);
    assert.ok(Object.isFrozen(PROJECT_DOCS_ACTIONS));
    assert.deepEqual(await readProjectDocsConfig(path), { configured: false, folders: [], exclusions: [] });
    for (const invalid of [
      null, [], {}, { version: 2, folders: [] }, { version: 1, folders: ['relative'] },
      { version: 1, folders: [root + '\0'] }, { version: 1, folders: Array(17).fill(root) },
      { version: 1, folders: [], exclusions: Array(129).fill('*.bak') },
      { version: 1, folders: [], exclusions: ['x'.repeat(257)] },
      { version: 1, folders: [], exclusions: ['\0'] },
      { version: 1, folders: [], exclusions: [42] }, { version: 1, folders: [], extra: true },
    ]) {
      await writeFile(path, JSON.stringify(invalid));
      await assert.rejects(readProjectDocsConfig(path), /Invalid project documentation configuration/);
    }
    await writeFile(path, '\uFEFF{"version":1,"folders":[]}');
    assert.deepEqual(await readProjectDocsConfig(path), { configured: false, folders: [], exclusions: [] });
    await writeFile(path, Buffer.from([255, 0]));
    await assert.rejects(readProjectDocsConfig(path), /UTF-8 JSON/);
    const linked = join(root, 'linked.json');
    if (process.platform === 'win32') {
      try { await symlink(path, linked, 'file'); }
      catch (error) {
        if (error.code !== 'EPERM') throw error;
        await symlink(root, linked, 'junction');
      }
    } else await symlink(path, linked, 'file');
    await assert.rejects(readProjectDocsConfig(linked), /regular file/);
  } finally { await clean(root); }
});

test('stdio catalog, empty config and folder/exclusion reload work on a single connection', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call, client, workspace }) => {
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name), ['list', 'search', 'read']);
    for (const tool of tools) {
      assert.deepEqual(tool.annotations, { readOnlyHint: true, destructiveHint: false, openWorldHint: false });
      assert.equal(tool.inputSchema.additionalProperties, false);
    }
    assert.equal((await call('list')).configured, false);
    assert.equal((await call('search', { query: 'Anlage' })).configured, false);
    assert.equal((await call('read', { path: 'README' })).configured, false);
    await writeFile(join(workspace, 'project-docs.json'), '');
    assert.equal((await call('list')).configured, false);
    await configure([]);
    assert.equal((await call('list')).configured, false);
    await writeFile(join(root, 'README'), 'Anlage');
    const missing = join(workspace, 'missing'), file = join(root, 'README');
    await configure([missing, root, file]);
    const listed = await call('list');
    assert.deepEqual(listed.folders.map(({ index, available }) => [index, available]), [[0, false], [1, true], [2, false]]);
    assert.deepEqual(listed.unavailableFolders.map(({ index }) => index), [0, 2]);
    assert.equal(listed.files[0].folderIndex, 1);
    assert.equal((await call('search', { query: 'Anlage' })).matches.length, 1);
    await call('read', { path: 'README' }, true);
    assert.equal((await call('read', { path: 'README', folderIndex: 1 })).content, 'Anlage');
    await configure([root], ['README']);
    assert.equal((await call('list')).files.length, 0);
    assert.equal((await call('search', { query: 'Anlage' })).matches.length, 0);
    await call('read', { path: 'README' }, true);
    assert.equal(await readFile(file, 'utf8'), 'Anlage');
    assert.deepEqual(await readdir(root), ['README']);
  });
});

test('text, CSV, TMC and legacy encodings round-trip with pagination and serialized output limits', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    await writeFile(join(root, 'Spec.md'), '\uFEFFÜbersicht\r\nMotor: schließen\nStatus: geprüft');
    await writeFile(join(root, 'Signals.csv'), Buffer.from('Ort;Größe;\x80\rÄnderung;Müller', 'latin1'));
    const utf16 = Buffer.from('\uFEFF<Signal>Gehäuse</Signal>', 'utf16le');
    await writeFile(join(root, 'Symbols.TMC'), Buffer.from(utf16).swap16());
    await writeFile(join(root, 'legacy.txt'), Buffer.from('\uFEFFfrüh', 'utf16le'));
    await writeFile(join(root, 'binary.txt'), Buffer.from('looks like text\0'));
    await writeFile(join(root, 'huge.txt'), 'x');
    await truncate(join(root, 'huge.txt'), 5 * MiB + 1);
    await writeFile(join(root, 'long.txt'), '"ä😀'.repeat(40000));
    await writeFile(join(root, 'capture.png'), 'binary placeholder');
    const listed = await call('list');
    assert.equal(listed.totalListed, 8);
    assert.equal(listed.files.find(file => file.path === 'capture.png').readableKind, null);
    assert.deepEqual((await call('list', { extension: 'TMC' })).files.map(({ path, readableKind }) => [path, readableKind]), [
      ['Symbols.TMC', 'text'],
    ]);
    assert.equal((await call('list', { maxEntries: 1 })).truncated, true);
    const hits = await call('search', { query: 'MÜLLER', extensions: ['.csv'] });
    assert.deepEqual(hits.matches[0].location, { line: 2 });
    assert.equal(hits.matches[0].snippet, 'Änderung;Müller');
    assert.equal((await call('search', { query: 'MÜLLER', caseSensitive: true })).matches.length, 0);
    assert.equal((await call('search', { query: 'schließen' })).matches[0].path, 'Spec.md');
    assert.equal((await call('search', { query: 's', maxMatches: 1 })).truncated, true);
    assert.equal((await call('read', { path: 'Signals.csv' })).content, 'Ort;Größe;€\nÄnderung;Müller');
    assert.equal((await call('read', { path: 'Symbols.TMC' })).content, '<Signal>Gehäuse</Signal>');
    assert.equal((await call('read', { path: 'legacy.txt' })).content, 'früh');
    const read = await call('read', { path: 'Spec.md', startLine: 2, maxLines: 1 });
    assert.equal(read.evidenceLabel, 'project_document');
    assert.equal(read.sizeBytes, Buffer.byteLength('\uFEFFÜbersicht\r\nMotor: schließen\nStatus: geprüft'));
    assert.ok(Number.isFinite(Date.parse(read.modifiedUtc)));
    assert.deepEqual([read.startLine, read.endLine, read.totalLines, read.content, read.truncated], [2, 2, 3, 'Motor: schließen', true]);
    const long = await call('read', { path: 'long.txt' });
    assert.equal(long.truncated, true);
    assert.ok(Buffer.byteLength(JSON.stringify(long)) <= 65536);
    assert.doesNotMatch(long.content, /[\ud800-\udbff]$/);
    for (const path of ['missing.txt', 'huge.txt', 'binary.txt', 'capture.png']) await call('read', { path }, true);
    for (const args of [{ query: '  ' }, { query: 'x', maxMatches: 101 }, { query: 'x', extra: 1 }])
      await call('search', args, true);
  });
});

test('DOCX extracts numbered paragraphs, line breaks, entities and table rows in document order', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    await writeFile(join(root, 'Pflichtenheft.docx'), zip([
      ['word/document.xml', word],
      ['word/header1.xml', '<w:hdr><w:p><w:r><w:t>Deckblatt</w:t></w:r></w:p></w:hdr>', { stored: true }],
      ['word/footer1.xml', '<w:ftr><w:p><w:r><w:t>Vertraulich</w:t></w:r></w:p></w:ftr>'],
    ]));
    const read = await call('read', { path: 'Pflichtenheft.docx', startLine: 2, maxLines: 4 });
    assert.equal(read.kind, 'docx');
    assert.deepEqual([read.startLine, read.endLine, read.totalLines, read.truncated], [2, 5, 7, true]);
    assert.equal(read.content, 'Prüfplan & Anlage\n<Test> "OK" \'fertig\' ä ß\nFreigabe\tja\n| Signal | Tür zu |');
    const hit = (await call('search', { query: 'TÜR ZU', extensions: ['docx'] })).matches[0];
    assert.deepEqual(hit.location, { line: 5 });
    assert.equal(hit.snippet, '| Signal | Tür zu |');
    assert.equal((await call('read', { path: 'Pflichtenheft.docx', startLine: 6 })).content, 'Dokumentende\nVertraulich');
  });
});

test('XLSX uses workbook relationships, preserves empty cells and reports exact worksheet rows', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    await writeFile(join(root, 'E-A-Liste.xlsx'), workbook());
    assert.equal((await call('list', { extension: '.xlsx' })).files[0].readableKind, 'xlsx');
    const first = await call('read', { path: 'E-A-Liste.xlsx', startRow: 7, maxRows: 1 });
    assert.deepEqual(first.sheets, [{ name: 'Eingänge', index: 1, rowCount: 8 }, { name: 'Ausgänge & Status', index: 2, rowCount: 3 }]);
    assert.equal(first.content, '7 | Türüberwachung |  | 3.5 | TRUE | OK |');
    assert.equal(first.truncated, true);
    assert.equal((await call('read', { path: 'E-A-Liste.xlsx', sheet: 'Eingänge', startRow: 8 })).content, '8 |  | Eingang ä |');
    const second = await call('read', { path: 'E-A-Liste.xlsx', sheet: 2, startRow: 3 });
    assert.equal(second.sheet, 'Ausgänge & Status');
    const columns = second.content.slice(4, -2).split(' | ');
    assert.equal(columns[2], 'Motorfreigabe');
    assert.equal(columns[27], 'FALSE');
    assert.equal(columns.length, 28);
    const sparse = await call('read', { path: 'E-A-Liste.xlsx', sheet: 2, maxRows: 2 });
    assert.deepEqual([sparse.content, sparse.endRow, sparse.truncated], ['1 |  |\n2 |  |', 2, true]);
    assert.deepEqual((await call('search', { query: 'MOTORFREIGABE' })).matches[0].location, { sheet: 'Ausgänge & Status', row: 3 });
    assert.deepEqual((await call('search', { query: 'Türüberwachung' })).matches[0].location, { sheet: 'Eingänge', row: 7 });
    assert.deepEqual((await call('read', { path: 'E-A-Liste.xlsx', sheet: 3 }, true)).sheets, first.sheets);
  });
});

test('PDF extracts ordered pages, Unicode CMaps, text operators, and compressed object and xref streams', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    await writeFile(join(root, 'Schematic.pdf'), textPdf());
    await writeFile(join(root, 'Object-stream.pdf'), streamPdf());
    const text = await call('read', { path: 'Schematic.pdf', maxPages: 1 });
    assert.deepEqual([text.pageCount, text.startPage, text.endPage, text.truncated], [2, 1, 1, true]);
    assert.equal(text.content, 'Page 1\nProjekt\nErste Seite');
    const next = await call('read', { path: 'Schematic.pdf', startPage: 2, maxPages: 1 });
    assert.equal(next.content, 'Page 2\nPrüfung äöüß\nÿĀ\nKlammer (x)\nnächste Zeile€');
    assert.equal(next.truncated, false);
    const hit = (await call('search', { query: 'prüfung ÄÖÜß', extensions: ['pdf'] })).matches[0];
    assert.deepEqual(hit.location, { page: 2, line: 1 });
    assert.equal(hit.snippet, 'Prüfung äöüß');
    const objectStream = await call('read', { path: 'Object-stream.pdf' });
    assert.equal(objectStream.pageCount, 1);
    assert.equal(objectStream.content, 'Page 1\nObjektstrom');
  });
});

test('PDF reports encryption and image-only pages as unsupported, and bounds stream inflation', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    await writeFile(join(root, 'Encrypted.pdf'), tablePdf(['<< /Type /Catalog >>', '<< /Filter /Standard >>'], '/Encrypt 2 0 R'));
    const pageObjects = [
      '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Contents 4 0 R >>',
    ];
    await writeFile(join(root, 'Image.pdf'), tablePdf([...pageObjects, pdfStream('q BI /W 1 /H 1 /BPC 8 /CS /G ID x EI Q')]));
    await writeFile(join(root, 'Over-limit.pdf'), tablePdf([...pageObjects, pdfStream(Buffer.alloc(8 * MiB + 1), 'flate')]));
    await writeFile(join(root, 'Oversized.pdf'), '');
    await truncate(join(root, 'Oversized.pdf'), 25 * MiB + 1);
    const encrypted = await call('read', { path: 'Encrypted.pdf' });
    assert.deepEqual([encrypted.supported, encrypted.reason], [false, 'encrypted_pdf']);
    const image = await call('read', { path: 'Image.pdf' });
    assert.deepEqual([image.supported, image.reason, image.pageCount], [false, 'scanned_or_no_text_pdf', 1]);
    await call('read', { path: 'Over-limit.pdf' }, true);
    await call('read', { path: 'Oversized.pdf' }, true);
    assert.equal((await call('search', { query: 'test' })).skippedFiles, 4);
  });
});

test('scope, exclusions, traversal, junctions and depth are enforced in every tool', { timeout: 30000 }, async () => {
  await usingServer(async ({ workspace, root, configure, call }) => {
    await configure([root], ['*.bak', 'Private/', 'sub/*.pdf', 'Archive/**/old?.txt']);
    const files = ['.env', '.env.local', 'key.pem', '.git/config', 'node_modules/a.txt', 'bin/out.txt',
      'keep.txt', 'save.txt.bak', 'sub/notes.txt', 'sub/examples/keep.pdf', 'sub/ignore.pdf',
      'Private/hide.txt', 'sub/Private/keep.txt', 'Archive/one/two/old2.txt', 'Archive/old1.txt', 'Archive/new.txt', '~$lock.docx'];
    for (const path of files) {
      const parts = path.split('/');
      await mkdir(join(root, ...parts.slice(0, -1)), { recursive: true });
      await writeFile(join(root, ...parts), path.endsWith('.pdf') ? textPdf() : 'needle');
    }
    if (process.platform === 'win32') await writeFile(join(root, 'SECRET.KEY'), 'needle');
    const outside = join(workspace, 'outside');
    await mkdir(outside);
    await writeFile(join(outside, 'outside.txt'), 'needle');
    await symlink(outside, join(root, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    await symlink(join(root, 'sub'), join(root, 'internal'), process.platform === 'win32' ? 'junction' : 'dir');
    const depth = Array(17).fill('d');
    await mkdir(join(root, ...depth), { recursive: true });
    await writeFile(join(root, ...depth, 'deep.txt'), 'needle');
    const listed = await call('list');
    assert.equal(listed.truncated, true);
    assert.deepEqual(listed.files.map(file => file.path).sort(), [
      'Archive/new.txt', 'keep.txt', 'sub/Private/keep.txt', 'sub/examples/keep.pdf', 'sub/notes.txt',
    ]);
    const hits = await call('search', { query: 'needle' });
    assert.deepEqual(hits.matches.map(hit => hit.path).sort(), ['Archive/new.txt', 'keep.txt', 'sub/Private/keep.txt', 'sub/notes.txt']);
    assert.deepEqual((await call('list', { subpath: 'sub\\examples\\' })).files.map(file => file.path), ['sub/examples/keep.pdf']);
    for (const path of [
      '../outside.txt', 'C:\\Windows\\win.ini', 'foo\\..\\..\\bar', 'file.txt:stream', '\\\\host\\share\\file.txt',
      '/root.txt', 'file\0.txt', 'linked/outside.txt', 'internal/notes.txt', '.env', 'key.pem', '.git/config',
      'node_modules/a.txt', 'bin/out.txt', 'save.txt.bak', 'Private/hide.txt', 'sub/ignore.pdf', depth.join('/') + '/deep.txt',
    ]) await call('read', { path }, true);
    for (const subpath of ['..', 'C:folder', '\\\\host\\share']) {
      await call('list', { subpath }, true);
      await call('search', { subpath, query: 'needle' }, true);
    }
    if (process.platform === 'win32') {
      await call('read', { path: 'SECRET.KEY' }, true);
      await call('read', { path: 'keep.txt. ' }, true);
    }
    await configure([root, join(root, 'linked'), join(root, '.git'), join(root, 'linked') + '/']);
    assert.deepEqual((await call('list')).unavailableFolders.map(folder => folder.index), [1, 2, 3]);
    const withoutCustom = (await call('list')).files.map(file => file.path);
    assert.ok(withoutCustom.includes('save.txt.bak'));
    for (const path of ['.env', 'key.pem', '.git/config', 'node_modules/a.txt', 'bin/out.txt'])
      assert.ok(!withoutCustom.includes(path));
  });
});

test('directory walks report a file scan cap even if none of the visited files match', { timeout: 60000 }, async () => {
  const root = await temp();
  try {
    const documents = join(root, 'docs'), config = join(root, 'project-docs.json');
    await mkdir(documents);
    await writeFile(config, JSON.stringify({ version: 1, folders: [documents] }));
    for (let first = 0; first < 5001; first += 64) {
      await Promise.all(Array.from({ length: Math.min(64, 5001 - first) }, (_, index) =>
        writeFile(join(documents, (first + index) + '.txt'), '')));
    }
    const store = await openProjectDocsStore(config);
    let visited = 0;
    const walk = await store.walk({}, () => { visited++; return true; });
    assert.deepEqual([visited, walk.scannedFiles, walk.truncated], [5000, 5000, true]);
  } finally { await clean(root); }
});

test('Office extraction rejects unsafe entries, ZIP bombs, too many entries and unsafe XML', () => {
  assert.throws(() => extractProjectDocument('docx', zip([['word/document.xml', word, { size: 20 * MiB + 1 }]])), /extraction limit/);
  assert.throws(() => extractProjectDocument('docx', zip([['word/document.xml', word, { size: 2 }]])), /larger than|Invalid/);
  assert.throws(() => extractProjectDocument('docx', zip([['word/document.xml', word], ['../bad', 'unsafe']])), /Unsafe/);
  assert.throws(() => extractProjectDocument('docx', zip(Array.from({ length: 513 }, (_, i) => ['entry' + i, '']))), /entry count/);
  assert.throws(() => extractProjectDocument('docx', zip([
    ['word/document.xml', '<!DOCTYPE w:document [<!ENTITY x SYSTEM "file:///ignored">]><w:document>&x;</w:document>'],
  ])), /XML markup/);
});

test('configured roots refuse junctions or symlinks in an ancestor and allow Windows path casing', { timeout: 30000 }, async () => {
  await usingServer(async ({ workspace, root, configure, call }) => {
    const ancestor = join(workspace, 'redirected');
    const child = join(root, 'nested', 'leaf');
    await mkdir(child, { recursive: true });
    await writeFile(join(child, 'visible.txt'), 'needle');
    await symlink(root, ancestor, process.platform === 'win32' ? 'junction' : 'dir');
    await configure([join(ancestor, 'nested', 'leaf'), process.platform === 'win32' ? child.toUpperCase() : child]);
    const listed = await call('list');
    assert.deepEqual(listed.folders.map(({ available }) => available), [false, true]);
    assert.deepEqual(listed.files.map(({ folderIndex, path }) => [folderIndex, path]), [[1, 'visible.txt']]);
    assert.deepEqual((await call('search', { query: 'needle', folderIndex: 0 })).matches, []);
    assert.equal((await call('read', { path: 'visible.txt', folderIndex: 0 }, true)).error,
      'Project documentation folder is unavailable');
    assert.equal((await call('read', { path: 'visible.txt', folderIndex: 1 })).content, 'needle');
  });
});

test('secret components and multiply linked files are excluded from all project document tools', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    const secretDirs = ['.env.local', 'certs.key', 'id_rsa_backup', '.npmrc', '.netrc', '_netrc', '.git-credentials'];
    const secretFiles = ['.env', 'secret.p12', 'id_ed25519-backup'];
    for (const dir of secretDirs) {
      await mkdir(join(root, dir, 'nested'), { recursive: true });
      await writeFile(join(root, dir, 'nested', 'secret.txt'), 'needle');
    }
    for (const file of secretFiles) await writeFile(join(root, file), 'needle');
    const linked = [
      ['alias.txt', 'needle'],
      ['alias.docx', zip([['word/document.xml', word]])],
      ['alias.xlsx', workbook()],
      ['alias.pdf', textPdf()],
    ];
    for (const [file, bytes] of linked) {
      const source = join(root, '.env.local', file);
      await writeFile(source, bytes);
      await link(source, join(root, file));
    }
    assert.deepEqual((await call('list')).files, []);
    assert.deepEqual((await call('search', { query: 'needle' })).matches, []);
    for (const [path] of linked) {
      const result = await call('read', { path }, true);
      assert.match(result.error, /Multiply linked/);
    }
    for (const path of ['.env.local/nested/secret.txt', 'certs.key/nested/secret.txt']) {
      assert.match((await call('read', { path }, true)).error, /excluded/);
    }
    await call('list', { folderIndex: 0, subpath: '.env.local' }, true);
    await call('search', { query: 'needle', folderIndex: 0, subpath: 'certs.key/nested' }, true);
    await configure(secretDirs.map(dir => join(root, dir, 'nested')));
    assert.equal((await call('list')).unavailableFolders.length, secretDirs.length);
  });
});

test('search shares decompressed extraction work across files', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    const docx = zip([['word/document.xml',
      '<w:document><!--' + ' '.repeat(14 * MiB) + '--><w:p><w:r><w:t>needle</w:t></w:r></w:p></w:document>']]);
    assert.ok(docx.length < MiB);
    for (let i = 0; i < 6; i++) await writeFile(join(root, i + '.docx'), docx);
    const results = await call('search', { query: 'needle' });
    assert.deepEqual([results.matches.length, results.scannedFiles, results.skippedFiles, results.truncated], [4, 5, 1, true]);
    assert.equal((await call('search', { query: 'needle' })).matches.length, 4);
    assert.equal((await call('read', { path: '5.docx' })).content, 'needle');
  });
});

test('the extraction budget charges source and expanded work in every document format', () => {
  for (const [kind, bytes] of [
    ['text', Buffer.from('needle')],
    ['docx', zip([['word/document.xml', word]])],
    ['xlsx', workbook()],
    ['pdf', textPdf()],
  ]) {
    const budget = createExtractionBudget(bytes.length);
    assert.throws(() => extractProjectDocument(kind, bytes, budget), ExtractionBudgetError);
    assert.equal(budget.remaining, 0);
  }
});

test('PDF charges whitespace and comments on every scan of a shared decoded stream', () => {
  for (const padding of [' '.repeat(6 * MiB), '%' + 'x'.repeat(6 * MiB - 2) + '\n']) {
    const repeatedPdf = count => tablePdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 1 /Kids [3 0 R] /Resources << /Font << /F1 5 0 R >> >> >>',
      '<< /Type /Page /Parent 2 0 R /Contents [' + '4 0 R '.repeat(count) + '] >>',
      pdfStream(padding + 'BT /F1 12 Tf (needle) Tj ET', 'flate'),
      romanFont,
    ]);
    assert.deepEqual(extractProjectDocument('pdf', repeatedPdf(1)).pages[0].lines, ['needle']);
    assert.throws(() => extractProjectDocument('pdf', repeatedPdf(2), createExtractionBudget(17 * MiB)),
      ExtractionBudgetError);
    assert.throws(() => extractProjectDocument('pdf', repeatedPdf(6)), /PDF scanned bytes exceed the extraction limit/);
  }
});

test('PDF charges each Contents entry before resolving later streams', () => {
  const contents = 'null 5 0 R '.repeat(20000);
  const document = (last, ...extraStreams) => tablePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] /Resources << /Font << /F1 7 0 R >> >> >>',
    '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>',
    '[' + contents + last + ']',
    pdfStream(''),
    pdfStream('BT /F1 12 Tf (Reached) Tj ET'),
    romanFont,
    ...extraStreams,
  ]);
  const valid = document('6 0 R');
  assert.deepEqual(extractProjectDocument('pdf', valid).pages[0].lines, ['Reached']);
  const budget = createExtractionBudget(2 * valid.length + 1024);
  assert.throws(() => extractProjectDocument('pdf', document('6 1 R'), budget), ExtractionBudgetError);
  assert.equal(budget.remaining, 0);

  // Four padding scans leave room for the array syntax, but exceed the scan limit once its entries are charged.
  const padding = ' '.repeat(8 * MiB - Math.ceil(contents.length / 4) - 2 * 1024);
  const padded = document('8 0 R '.repeat(4) + '6 0 R', pdfStream(padding, 'flate'));
  assert.throws(() => extractProjectDocument('pdf', padded), /PDF scanned bytes exceed the extraction limit/);
});

test('PDF charges PNG predictor row bytes to the document inflation limit', () => {
  const predictorStream = pdfStream(Buffer.alloc(8 * MiB), 'flate', '/DecodeParms << /Columns 1 /Predictor 15 >>');
  const document = count => {
    const predictors = Array.from({ length: count }, (_, index) => (index + 6) + ' 0 R');
    return tablePdf([
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Count 1 /Kids [3 0 R] /Resources << /Font << /F1 5 0 R >> >> >>',
      '<< /Type /Page /Parent 2 0 R /Contents [' + predictors.join(' ') + ' 4 0 R] >>',
      pdfStream('BT /F1 12 Tf (Reached) Tj ET', 'flate'),
      romanFont,
      ...predictors.map(() => predictorStream),
    ]);
  };
  assert.deepEqual(extractProjectDocument('pdf', document(2)).pages[0].lines, ['Reached']);
  assert.throws(() => extractProjectDocument('pdf', document(3)), /PDF stream exceeds the decompression limit/);
});

test('PDF selects ExtGState fonts and restores them across streams and forms', () => {
  const pdf = tablePdf([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /Contents [4 0 R 5 0 R] /Resources << /Font << /F1 6 0 R >> '
      + '/ExtGState << /Alternate 7 0 R /Missing 12 0 R /Opacity << /ca 0.5 >> >> /XObject << /Fm 11 0 R >> >> >>',
    pdfStream('BT (Unselected) Tj /F1 12 Tf (Before) Tj ET q /Alternate gs'),
    pdfStream('BT <01> Tj ET /Fm Do Q /Opacity gs BT (After) Tj ET /Missing gs BT (Unresolved) Tj ET'),
    romanFont,
    '<< /Type /ExtGState /Font [8 0 R 12] >>',
    '<< /Type /Font /Subtype /Type1 /ToUnicode 9 0 R >>',
    pdfStream(cmap),
    '<< /Type /Font /Subtype /Type1 /Encoding /MacExpertEncoding >>',
    pdfStream('BT <02> Tj ET q /Alternate gs BT (Unsupported) Tj ET Q BT <03> Tj ET', '',
      '/Subtype /Form /Resources << /ExtGState << /Alternate << /Font [10 0 R 12] >> >> >>'),
    '<< /Type /ExtGState /Font [6 1 R 12] >>',
  ]);
  assert.deepEqual(extractProjectDocument('pdf', pdf), {
    supported: true, pages: [{ lines: ['Before', 'ä', 'ö', 'ü', 'After'] }], pageCount: 1,
    partial: true, warning: 'unsupported_font_encoding',
  });
  const unselected = extractProjectDocument('pdf', fontPdf('BT (Unselected) Tj ET', []));
  assert.deepEqual([unselected.supported, unselected.status, unselected.reason],
    [false, 'pdf_text_unavailable', 'unsupported_font_encoding']);
});

test('PDF skips unsupported font runs and reports when reliable text is missing or partial', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    const fonts = [
      '<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /DescendantFonts [9 0 R] >>',
      '<< /Type /Font /Subtype /Type1 /Encoding << /BaseEncoding /WinAnsiEncoding /Differences [65 /UnknownGlyph] >> >>',
      '<< /Type /Font /Subtype /Type1 /Encoding /MacExpertEncoding >>',
      '<< /Type /Font /Subtype /Type1 /Encoding /WinAnsiEncoding >>',
      '<< /Type /Font /Subtype /CIDFontType2 /Encoding /Identity-V >>',
    ];
    const unreliable = 'BT /F1 12 Tf (fabricated) Tj /F2 12 Tf (Another) Tj /F3 12 Tf (guess) Tj /F5 12 Tf (CID) Tj ET';
    await writeFile(join(root, 'unknown-fonts.pdf'), fontPdf(unreliable, fonts));
    await writeFile(join(root, 'mixed-fonts.pdf'), fontPdf(unreliable + ' BT /F4 12 Tf (Reliable) Tj ET', fonts));
    const unavailable = await call('read', { path: 'unknown-fonts.pdf' });
    assert.deepEqual([unavailable.status, unavailable.reason, unavailable.content],
      ['pdf_text_unavailable', 'unsupported_font_encoding', '']);
    const mixed = await call('read', { path: 'mixed-fonts.pdf' });
    assert.deepEqual([mixed.partial, mixed.warning, mixed.content], [true, 'unsupported_font_encoding', 'Page 1\nReliable']);
    assert.deepEqual((await call('search', { query: 'fabricated' })).matches, []);
    assert.equal((await call('search', { query: 'Reliable' })).truncated, true);
    const mapped = fontPdf('BT /F1 12 Tf <0041> Tj ET', [
      '<< /Type /Font /Subtype /Type0 /Encoding /Identity-H /ToUnicode 6 0 R >>',
      pdfStream('1 begincodespacerange <0000> <FFFF> endcodespacerange 1 beginbfchar <0041> <0042> endbfchar'),
    ]);
    assert.deepEqual(extractProjectDocument('pdf', mapped), { supported: true, pages: [{ lines: ['B'] }], pageCount: 1 });
  });
});

test('read caps both successful and unknown worksheet catalogs at 64 KiB', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    const metadata = Array.from({ length: 512 }, (_, index) =>
      '<sheet name="' + '測'.repeat(28) + String(index).padStart(3, '0') + '" r:id="rId1"/>').join('');
    await writeFile(join(root, 'catalog.xlsx'), zip([
      ['xl/workbook.xml', '<workbook><sheets>' + metadata + '</sheets></workbook>'],
      ['xl/_rels/workbook.xml.rels', '<Relationships><Relationship Id="rId1" Type="' + relationNamespace
        + '/worksheet" Target="worksheets/sheet.xml"/></Relationships>'],
      ['xl/worksheets/sheet.xml', '<worksheet><sheetData><row r="1048576"/></sheetData></worksheet>'],
    ]));
    const selected = await call('read', { path: 'catalog.xlsx', startRow: 1048576 });
    const unknown = await call('read', { path: 'catalog.xlsx', sheet: 513 }, true);
    for (const result of [selected, unknown]) {
      assertReadLimit(result);
      assert.equal(result.sheetsTruncated, true);
      assert.equal(result.totalSheets, 512);
      assert.ok(result.sheets.length > 0 && result.sheets.length < 512);
      assert.equal(result.sheets.at(-1).index, result.sheets.length);
      assert.equal(result.sheets.at(-1).name.length, 31);
    }
    assert.equal(selected.content, '1048576 |  |');
  });
});

test('read resumes oversized lines losslessly at UTF-16 boundaries within the serialized cap', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    const line = '😀"ä\\\t'.repeat(22000);
    await writeFile(join(root, 'long.txt'), 'Header\n' + line + '\nTail');
    let result = await call('read', { path: 'long.txt', maxLines: 2 });
    let reconstructed = result.content.slice('Header\n'.length);
    assert.ok(result.content.startsWith('Header\n'));
    for (let page = 0; result.lineTruncated; page++) {
      assert.ok(page < 10);
      assertReadLimit(result);
      assert.equal(result.truncated, true);
      assert.equal(result.nextStartLine, 2);
      assert.equal(result.nextCharOffset, reconstructed.length);
      const extra = String.fromCodePoint(line.codePointAt(result.nextCharOffset));
      assert.ok(Buffer.byteLength(JSON.stringify({
        ...result, content: result.content + extra, nextCharOffset: result.nextCharOffset + extra.length,
      })) > 64 * 1024);
      result = await call('read', { path: 'long.txt', startLine: result.nextStartLine,
        startCharOffset: result.nextCharOffset, maxLines: 1 });
      reconstructed += result.content;
    }
    assertReadLimit(result);
    assert.equal(reconstructed, line);
    assert.equal(result.endLine, 2);
    assert.equal((await call('read', { path: 'long.txt', startLine: 3 })).content, 'Tail');
    await call('read', { path: 'long.txt', startLine: 2, startCharOffset: 1 }, true);
  });
});

test('tool errors use stable messages without file system paths or untrusted argument names', { timeout: 30000 }, async () => {
  await usingServer(async ({ workspace, root, config, configure, call }) => {
    await configure();
    const errors = [
      await call('read', { path: 'missing.txt' }, true),
      await call('list', { folderIndex: 0, subpath: 'missing/subpath' }, true),
      await call('search', { query: 'needle', [config]: true }, true),
      await call('read', { path: join(root, 'outside.txt') }, true),
    ];
    assert.equal(errors[0].error, 'Project document or folder was not found');
    assert.equal(errors[1].error, errors[0].error);
    assert.equal(errors[2].error, 'Unknown tool argument');
    for (const result of errors) {
      for (const hostPath of [workspace, root, config]) assert.ok(!result.error.includes(hostPath));
      assert.doesNotMatch(result.error, /ENOENT|lstat|\b[A-Z]:[\\/]/i);
    }
  });
});

test('wildcards handle repeated stars, anchored chunks and long near-matches with question marks', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    const chunk = 'a'.repeat(95);
    const miss = 'a'.repeat(240) + 'c.txt';
    const match = 'a'.repeat(240) + 'b.txt';
    const nearMatch = 'head' + 'z'.repeat(30) + 'aXb-tail.txt';
    await configure([root], ['***' + chunk + '?' + chunk + 'b***.txt', 'folder/**/head**a?b*tail.txt']);
    await mkdir(join(root, 'folder', 'nested'), { recursive: true });
    for (const path of [miss, match, 'folder/' + nearMatch, 'folder/nested/' + nearMatch, 'folder/nested/' + miss]) {
      await writeFile(join(root, ...path.split('/')), 'needle');
    }
    assert.deepEqual((await call('list')).files.map(file => file.path).sort(), [miss, 'folder/nested/' + miss]);
    assert.deepEqual((await call('search', { query: 'needle' })).matches.map(hit => hit.path).sort(),
      [miss, 'folder/nested/' + miss]);
  });
});

test('UTF-16 text accepts both BOM byte orders and rejects decoded NUL characters', { timeout: 30000 }, async () => {
  await usingServer(async ({ root, configure, call }) => {
    await configure();
    for (const order of ['LE', 'BE']) {
      const encode = text => {
        const bytes = Buffer.from('\uFEFF' + text, 'utf16le');
        return order === 'BE' ? bytes.swap16() : bytes;
      };
      await writeFile(join(root, order + '.txt'), encode('Größe 😀'));
      await writeFile(join(root, order + '-binary.txt'), encode('Größe\0 😀'));
      assert.equal((await call('read', { path: order + '.txt' })).content, 'Größe 😀');
      assert.match((await call('read', { path: order + '-binary.txt' }, true)).error, /Binary content/);
    }
    const results = await call('search', { query: 'Größe' });
    assert.equal(results.matches.length, 2);
    assert.equal(results.skippedFiles, 2);
  });
});
