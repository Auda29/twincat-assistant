import { deflateRawSync, deflateSync } from 'node:zlib';

function crc32(bytes) {
  let state = -1;
  for (const byte of bytes) {
    state ^= byte;
    for (let bit = 0; bit < 8; bit++) state = (state >>> 1) ^ (state & 1 ? 0xedb88320 : 0);
  }
  return ~state >>> 0;
}

export function zip(parts) {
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

export const word = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  + '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Prüfplan &amp; Anlage</w:t></w:r></w:p>'
  + '<w:p><w:r><w:t>&lt;Test&gt; &quot;OK&quot; &apos;fertig&apos; &#228; &#xDF;</w:t>'
  + '<w:br/><w:t>Freigabe</w:t><w:tab/><w:t>ja</w:t></w:r></w:p>'
  + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Signal</w:t></w:r></w:p></w:tc>'
  + '<w:tc><w:p><w:r><w:t>Tür zu</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
  + '<w:p><w:r><w:t>Dokumentende</w:t></w:r></w:p></w:body></w:document>';

export function largeDocx() {
  return zip([['word/document.xml', '<w:document><!--' + ' '.repeat(14 * 1024 * 1024)
    + '--><w:p><w:r><w:t>needle</w:t></w:r></w:p></w:document>']]);
}

const sheetNamespace = ' xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
export const relationNamespace = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
export function workbook() {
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

export function pdfStream(content, filter = '', dictionary = '') {
  const bytes = Buffer.from(content, 'latin1');
  const payload = filter ? deflateSync(bytes) : bytes;
  return Buffer.concat([
    Buffer.from('<< /Length ' + payload.length + (filter ? ' /Filter /FlateDecode' : '') + ' ' + dictionary + ' >>\nstream\n'),
    payload, Buffer.from('\nendstream'),
  ]);
}

export function addPdfObjects(objects) {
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

export function tablePdf(objects, trailer = '') {
  const { chunks, offsets, offset } = addPdfObjects(objects);
  const rows = offsets.map(position => position ? String(position).padStart(10, '0') + ' 00000 n \n' : '0000000000 65535 f \n');
  return Buffer.concat([...chunks, Buffer.from('xref\n0 ' + rows.length + '\n' + rows.join('')
    + 'trailer\n<< /Size ' + rows.length + ' /Root 1 0 R ' + trailer + ' >>\nstartxref\n' + offset + '\n%%EOF\n')]);
}

export const cmap = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapType 2 def\n'
  + '1 begincodespacerange\n<00> <ff>\nendcodespacerange\n'
  + '2 beginbfchar\n<01> <00e4>\n<02> <00f6>\nendbfchar\n'
  + '2 beginbfrange\n<03> <04> [<00fc> <00df>]\n<11> <12> <00ff>\nendbfrange\n'
  + 'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend';
export const romanFont = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';

export function textPdf() {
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
