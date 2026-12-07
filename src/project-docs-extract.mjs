import { posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { extractProjectPdf } from './project-docs-pdf.mjs';
import { ProjectDocsError } from './project-docs-store.mjs';

const MiB = 1024 * 1024;
const textExtensions = new Set([
  '.md', '.txt', '.csv', '.tsv', '.json', '.yaml', '.yml', '.xml', '.tmc', '.tpy', '.st', '.tcpou',
  '.tcdut', '.tcgvl', '.tcio', '.tctto', '.plcproj', '.tsproj', '.xti', '.ini', '.cfg', '.conf', '.log',
  '.html', '.htm', '.rst', '.adoc', '.sql', '.ps1', '.bat', '.cmd', '.py', '.js', '.ts', '.cs', '.c', '.h', '.cpp',
]);
const textBasenames = new Set(['readme', 'changelog', 'license']);
const officeExtensions = new Set(['.docx', '.xlsx', '.pdf']);
const utf8 = new TextDecoder('utf-8', { fatal: true });

export class ExtractionBudgetError extends ProjectDocsError {
  constructor() { super('Project document extraction work limit exceeded'); }
}

export function createExtractionBudget(remaining) {
  return {
    get remaining() { return remaining; },
    charge(bytes) {
      if (bytes > remaining) {
        remaining = 0;
        throw new ExtractionBudgetError();
      }
      remaining -= bytes;
    },
  };
}

export function projectDocumentFormat(name) {
  const extension = posix.extname(name).toLowerCase();
  if (officeExtensions.has(extension)) return { extension, kind: extension.slice(1), limit: 25 * MiB };
  if (textExtensions.has(extension) || textBasenames.has(name.toLowerCase()))
    return { extension, kind: 'text', limit: 5 * MiB };
  return { extension, kind: null };
}

function decodeText(bytes) {
  const utf16 = bytes[0] === 255 && bytes[1] === 254 ? 'utf-16le'
    : bytes[0] === 254 && bytes[1] === 255 ? 'utf-16be' : null;
  if (utf16) {
    const text = new TextDecoder(utf16, { fatal: true }).decode(bytes);
    if (!text.includes('\0')) return text;
  }
  if (utf16 || bytes.includes(0)) throw new ProjectDocsError('Binary content is not a readable text document');
  if (bytes[0] === 239 && bytes[1] === 187 && bytes[2] === 191) return utf8.decode(bytes);
  try { return utf8.decode(bytes); }
  catch { return new TextDecoder('windows-1252').decode(bytes); }
}

function zipError() {
  return new Error('Invalid or unsupported ZIP archive');
}

function openZip(bytes, work) {
  let end = bytes.length - 22;
  const firstPossibleEnd = Math.max(0, end - 65535);
  while (end >= firstPossibleEnd
    && (bytes.readUInt32LE(end) !== 0x06054b50 || end + 22 + bytes.readUInt16LE(end + 20) !== bytes.length)) end--;
  if (end < firstPossibleEnd) throw zipError();
  const entryCount = bytes.readUInt16LE(end + 10);
  if (entryCount > 512) throw new ProjectDocsError('ZIP entry count exceeds the extraction limit');
  let offset = bytes.readUInt32LE(end + 16);
  const centralStart = offset;
  const centralEnd = offset + bytes.readUInt32LE(end + 12);
  if (centralEnd > end || bytes.readUInt32LE(end + 4) !== 0 || bytes.readUInt16LE(end + 8) !== entryCount)
    throw zipError();
  const entries = new Map();
  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > centralEnd || bytes.readUInt32LE(offset) !== 0x02014b50) throw zipError();
    const nameLength = bytes.readUInt16LE(offset + 28);
    const next = offset + 46 + nameLength + bytes.readUInt16LE(offset + 30) + bytes.readUInt16LE(offset + 32);
    if (next > centralEnd || bytes.readUInt16LE(offset + 34) !== 0) throw zipError();
    const nameBytes = bytes.subarray(offset + 46, offset + 46 + nameLength);
    const name = utf8.decode(nameBytes);
    if (!name || name.startsWith('/') || /[\0\\:]/.test(name) || name.split('/').some(part => part === '..' || part === '.')
      || entries.has(name)) throw new Error('Unsafe or duplicate ZIP entry name');
    entries.set(name, {
      nameBytes,
      flags: bytes.readUInt16LE(offset + 8),
      method: bytes.readUInt16LE(offset + 10),
      compressedSize: bytes.readUInt32LE(offset + 20),
      size: bytes.readUInt32LE(offset + 24),
      local: bytes.readUInt32LE(offset + 42),
    });
    offset = next;
  }
  if (offset !== centralEnd) throw zipError();
  let extracted = 0;
  return {
    entries,
    xml(name) {
      const { nameBytes, method, flags, compressedSize, size, local } = entries.get(name) ?? {};
      if (local === undefined) throw new Error('Missing Office document part: ' + name);
      if (size > 20 * MiB || extracted + size > 40 * MiB)
        throw new ProjectDocsError('ZIP entry exceeds the extraction limit');
      if ((flags & 1) || (method !== 0 && method !== 8) || local + 30 > centralStart
        || bytes.readUInt32LE(local) !== 0x04034b50 || bytes.readUInt16LE(local + 6) !== flags
        || bytes.readUInt16LE(local + 8) !== method) throw zipError();
      const localNameLength = bytes.readUInt16LE(local + 26);
      const data = local + 30 + localNameLength + bytes.readUInt16LE(local + 28);
      if (data + compressedSize > centralStart || !bytes.subarray(local + 30, local + 30 + localNameLength).equals(nameBytes))
        throw zipError();
      const compressed = bytes.subarray(data, data + compressedSize);
      work?.charge(size + (method === 8 ? compressedSize : 0));
      const result = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(1, size) });
      if (result.length !== size) throw zipError();
      extracted += result.length;
      return decodeText(result);
    },
  };
}

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function decodeXml(text) {
  return text.replace(/&(amp|lt|gt|quot|apos|#(?:\d{1,8}|x[\da-fA-F]{1,6}));/g, (entity, value) => {
    if (value[0] !== '#') return entities[value];
    const point = value[1] === 'x' ? Number.parseInt(value.slice(2), 16) : Number(value.slice(1));
    return point === 9 || point === 10 || point === 13 || (point >= 32 && point <= 0x10ffff
      && !(point >= 0xd800 && point <= 0xdfff)) ? String.fromCodePoint(point) : entity;
  });
}

// Tokenize XML without resolving declarations, entities or external resources.
function* xmlTokens(xml) {
  const tag = /<(\/?)([\w:.\-]+)/y;
  const attribute = /\s+([\w:.\-]+)\s*=\s*(["'])/y;
  const tagEnd = /\s*(\/?)>/y;
  let cursor = 0;
  while (cursor < xml.length) {
    const start = xml.indexOf('<', cursor);
    if (start !== cursor) {
      yield { text: decodeXml(xml.slice(cursor, start < 0 ? xml.length : start)) };
      if (start < 0) return;
    }
    const delimiter = xml.startsWith('<!--', start) ? '-->'
      : xml.startsWith('<?', start) ? '?>' : xml.startsWith('<![CDATA[', start) ? ']]>' : '';
    if (delimiter) {
      const end = xml.indexOf(delimiter, start + (delimiter === ']]>' ? 9 : delimiter === '-->' ? 4 : 2));
      if (end < 0) throw new Error('Incomplete Office XML markup');
      if (delimiter === ']]>') yield { text: xml.slice(start + 9, end) };
      cursor = end + delimiter.length;
      continue;
    }
    tag.lastIndex = start;
    const match = tag.exec(xml);
    if (!match) throw new Error('Invalid or unsupported Office XML markup');
    cursor = tag.lastIndex;
    const name = match[2].split(':').at(-1);
    const closing = Boolean(match[1]);
    const attributes = Object.create(null);
    tagEnd.lastIndex = cursor;
    let end = tagEnd.exec(xml);
    while (!end && !closing) {
      attribute.lastIndex = cursor;
      const field = attribute.exec(xml);
      if (!field) throw new Error('Invalid Office XML attribute');
      const stop = xml.indexOf(field[2], attribute.lastIndex);
      if (stop < 0) throw new Error('Incomplete Office XML attribute');
      attributes[field[1].split(':').at(-1)] = decodeXml(xml.slice(attribute.lastIndex, stop));
      cursor = stop + 1;
      tagEnd.lastIndex = cursor;
      end = tagEnd.exec(xml);
    }
    if (!end || (closing && end[1])) throw new Error('Invalid Office XML tag');
    cursor = tagEnd.lastIndex;
    if (closing) yield { end: name };
    else {
      yield { start: name, attributes };
      if (end[1]) yield { end: name };
    }
  }
}

const lineBreak = /\r\n|\n|\r/;

function extractWordPart(xml) {
  const lines = [];
  let tableDepth = 0;
  let row, cell, paragraph;
  let inText = false;
  for (const token of xmlTokens(xml)) {
    if (token.text !== undefined) {
      if (inText && paragraph) paragraph.push(token.text);
    } else if (token.start) {
      if (token.start === 'tbl') tableDepth++;
      if (token.start === 'tr' && tableDepth === 1) row = [];
      if (token.start === 'tc' && tableDepth === 1) cell = [];
      if (token.start === 'p') paragraph = [];
      if (token.start === 't') inText = true;
      if (token.start === 'tab') paragraph?.push('\t');
      if (token.start === 'br' || token.start === 'cr') paragraph?.push('\n');
    } else {
      if (token.end === 't') inText = false;
      if (token.end === 'p' && paragraph) {
        const parts = paragraph.join('').split(lineBreak);
        for (const part of parts) (cell ?? lines).push(part);
        paragraph = undefined;
      }
      if (token.end === 'tc' && tableDepth === 1 && row && cell) {
        row.push(cell.join('<br>').replaceAll('|', '\\|'));
        cell = undefined;
      }
      if (token.end === 'tr' && tableDepth === 1 && row) {
        lines.push('| ' + row.join(' | ') + ' |');
        row = undefined;
      }
      if (token.end === 'tbl') tableDepth--;
    }
  }
  return lines;
}

function extractWord(bytes, work) {
  const zip = openZip(bytes, work);
  const optionalParts = [...zip.entries.keys()].filter(name =>
    /^word\/(?:header|footer)[^/]*\.xml$/.test(name) && zip.entries.get(name).size <= MiB).sort();
  const lines = [];
  for (const name of [...optionalParts.filter(name => name.startsWith('word/header')), 'word/document.xml',
    ...optionalParts.filter(name => name.startsWith('word/footer'))]) {
    for (const line of extractWordPart(zip.xml(name))) {
      work?.charge(Buffer.byteLength(line) + 1);
      lines.push(line);
    }
  }
  return { lines };
}

function extractSharedStrings(xml) {
  const strings = [];
  let item, inText = false, inPhonetic = false;
  for (const token of xmlTokens(xml)) {
    if (token.start === 'si') item = [];
    if (token.start === 'rPh') inPhonetic = true;
    if (token.end === 'rPh') inPhonetic = false;
    if (token.start === 't') inText = true;
    if (token.end === 't') inText = false;
    if (token.text !== undefined && inText && !inPhonetic) item?.push(token.text);
    if (token.end === 'si' && item) {
      strings.push(item.join(''));
      item = undefined;
    }
  }
  return strings;
}

const maxColumns = 256;
const maxRowText = 64 * 1024;
const cellText = value => value.replace(/\r\n|[\r\n]/g, '\\n').replaceAll('|', '\\|');

function worksheetRow(cells, limit) {
  const parts = [];
  let length = 0;
  for (let column = 0; column < cells.length; column++) {
    const separator = column ? ' | ' : '';
    const value = cells[column] ?? '';
    if (length + separator.length + value.length > limit) {
      parts.push((separator + value.slice(0, limit - length)).slice(0, limit - length));
      return { text: parts.join(''), truncated: true };
    }
    parts.push(separator, value);
    length += separator.length + value.length;
  }
  return { text: parts.join(''), truncated: false };
}

function columnIndex(reference) {
  const match = /^([A-Z]{1,3})[1-9]\d{0,6}$/i.exec(reference);
  if (!match) throw new Error('Invalid spreadsheet cell reference');
  let column = 0;
  for (const letter of match[1].toUpperCase()) column = column * 26 + letter.charCodeAt(0) - 64;
  return column;
}

function positiveNumber(value, maximum) {
  const number = Number(value);
  if (!/^[1-9]\d*$/.test(value) || number > maximum) throw new Error('Invalid Office document index');
  return number;
}

function extractWorksheet(xml, shared, budget, work) {
  const rows = [];
  let rowCount = 0, omittedFrom, truncated = false;
  let row, cell, field, inPhonetic = false;
  for (const token of xmlTokens(xml)) {
    if (token.start === 'row') {
      const number = token.attributes.r === undefined ? rowCount + 1 : positiveNumber(token.attributes.r, 1048576);
      if (number <= rowCount || number > 1048576) throw new Error('Invalid spreadsheet row order');
      rowCount = number;
      row = { number, cells: [], column: 0 };
    }
    if (token.start === 'c' && row) {
      row.column = token.attributes.r === undefined ? row.column + 1 : columnIndex(token.attributes.r);
      if (row.column > maxColumns) truncated = true;
      cell = row.column <= maxColumns ? { type: token.attributes.t, value: [] } : undefined;
    }
    if (token.start === 'rPh') inPhonetic = true;
    if (token.end === 'rPh') inPhonetic = false;
    if (token.start === 'v' || (token.start === 't' && cell?.type === 'inlineStr' && !inPhonetic)) field = token.start;
    if (token.end === field && field !== undefined) field = undefined;
    if (token.text !== undefined && field !== undefined) cell?.value.push(token.text);
    if (token.end === 'c' && cell) {
      let value = cell.value.join('');
      if (cell.type === 's' && value !== '') {
        const index = Number(value);
        if (!/^\d+$/.test(value) || shared[index] === undefined) throw new Error('Invalid spreadsheet shared string reference');
        value = shared[index];
      } else {
        if (cell.type === 'b') value = value === '1' ? 'TRUE' : value === '0' ? 'FALSE' : value;
        value = cellText(value);
      }
      row.cells[row.column - 1] = value;
      cell = undefined;
    }
    if (token.end === 'row' && row) {
      if (budget.rows > 0 && budget.text > 0) {
        const formatted = worksheetRow(row.cells, Math.min(maxRowText, budget.text));
        work?.charge(Buffer.byteLength(formatted.text) + 1);
        rows.push({ number: row.number, text: formatted.text });
        budget.rows--;
        budget.text -= formatted.text.length;
        truncated ||= formatted.truncated;
      } else {
        omittedFrom ??= row.number;
        truncated = true;
      }
      row = undefined;
    }
  }
  return { rows, rowCount, omittedFrom, truncated };
}

function extractWorkbook(bytes, work) {
  const zip = openZip(bytes, work);
  const relationships = new Map();
  for (const { start, attributes } of xmlTokens(zip.xml('xl/_rels/workbook.xml.rels'))) {
    if (start !== 'Relationship' || !attributes.Type?.endsWith('/worksheet') || attributes.TargetMode === 'External') continue;
    const target = attributes.Target;
    if (!target || target.split('/').includes('..')) throw new Error('Invalid spreadsheet worksheet target');
    const path = target.startsWith('/') ? target.slice(1) : posix.join('xl', target);
    if (!/^xl\/worksheets\/[^/]+\.xml$/.test(path) || relationships.has(attributes.Id))
      throw new Error('Invalid spreadsheet worksheet relationship');
    relationships.set(attributes.Id, path);
  }
  const shared = zip.entries.has('xl/sharedStrings.xml') ? extractSharedStrings(zip.xml('xl/sharedStrings.xml')).map(value => {
    const text = cellText(value);
    work?.charge(Buffer.byteLength(text) + 1);
    return text;
  }) : [];
  const sheets = [];
  const budget = { rows: 500000, text: 40 * MiB };
  for (const { start, attributes } of xmlTokens(zip.xml('xl/workbook.xml'))) {
    if (start !== 'sheet') continue;
    const path = relationships.get(attributes.id);
    if (!path) continue;
    if (!attributes.name || attributes.name.length > 31 || sheets.length >= 512) throw new Error('Invalid spreadsheet sheet metadata');
    work?.charge(Buffer.byteLength(attributes.name));
    sheets.push({ name: attributes.name, index: sheets.length + 1, ...extractWorksheet(zip.xml(path), shared, budget, work) });
  }
  if (!sheets.length) throw new Error('Spreadsheet has no readable worksheets');
  return { sheets };
}

export function extractProjectDocument(kind, bytes, work) {
  work?.charge(bytes.length);
  switch (kind) {
    case 'text': {
      const text = decodeText(bytes);
      work?.charge(Buffer.byteLength(text));
      return { lines: bytes.length ? text.split(lineBreak) : [] };
    }
    case 'docx': return extractWord(bytes, work);
    case 'xlsx': return extractWorkbook(bytes, work);
    case 'pdf': return extractProjectPdf(bytes, work);
    default: throw new Error('Unsupported project document format');
  }
}
