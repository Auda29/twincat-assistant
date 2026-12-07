import { inflateSync } from 'node:zlib';
import { ProjectDocsError } from './project-docs-store.mjs';

const MiB = 1024 * 1024;
const maxStream = 8 * MiB;
const maxStreamsTotal = 24 * MiB;
const maxScanned = 32 * MiB;
const maxObjects = 250000;
const whitespace = /[\0\t\n\f\r ]/;
const delimiter = /[\0\t\n\f\r ()<>[\]{}/%]/;
const cmapUtf16 = new TextDecoder('utf-16be', { fatal: true, ignoreBOM: true });
const winAnsi = new TextDecoder('windows-1252');
const standardRomanFont = /^(?:(?:Courier|Helvetica)(?:-Bold|-Oblique|-BoldOblique)?|Times-(?:Roman|Bold|Italic|BoldItalic))$/;

function invalid(message = 'Invalid or unsupported PDF structure') {
  throw new Error(message);
}

function extractionLimit(message) {
  throw new ProjectDocsError(message);
}

class PdfReader {
  constructor(source, offset, budget) {
    this.source = source;
    this.offset = offset;
    this.budget = budget;
    this.name = /[^\0\t\n\f\r ()<>[\]{}/%]*/y;
    this.word = /[^\0\t\n\f\r ()<>[\]{}/%]+/y;
    this.generation = /\d{1,5}/y;
  }

  scanEnd() {
    return Math.min(this.source.length, this.offset + this.budget.scanRemaining() + 1);
  }

  space() {
    const source = this.source;
    const start = this.offset, end = this.scanEnd();
    while (this.offset < end) {
      const character = source[this.offset];
      if (whitespace.test(character)) this.offset++;
      else if (character === '%') {
        while (this.offset < end && source[this.offset] !== '\n' && source[this.offset] !== '\r') this.offset++;
      } else break;
    }
    this.budget.scan(this.offset - start);
  }

  literal(source) {
    let depth = 1, start = ++this.offset;
    const parts = [];
    while (this.offset < source.length) {
      const character = source[this.offset++];
      if (character === '(') depth++;
      if (character === ')' && --depth === 0) {
        parts.push(source.slice(start, this.offset - 1));
        return Buffer.from(parts.join(''), 'latin1');
      }
      if (character === '\\') {
        parts.push(source.slice(start, this.offset - 1));
        const escaped = source[this.offset++];
        const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
        if (escaped === '\r' && source[this.offset] === '\n') this.offset++;
        if (escaped !== '\r' && escaped !== '\n') {
          if (escaped >= '0' && escaped <= '7') {
            let octal = escaped;
            while (octal.length < 3 && source[this.offset] >= '0' && source[this.offset] <= '7') octal += source[this.offset++];
            parts.push(String.fromCharCode(Number.parseInt(octal, 8) & 255));
          } else parts.push(escapes[escaped] ?? escaped);
        }
        start = this.offset;
      } else if (character === '\r') {
        parts.push(source.slice(start, this.offset - 1), '\n');
        if (source[this.offset] === '\n') this.offset++;
        start = this.offset;
      }
    }
    invalid('Unterminated PDF text string');
  }

  token() {
    if (--this.budget.tokens < 0) extractionLimit('PDF token count exceeds the extraction limit');
    this.space();
    const start = this.offset;
    const source = this.source.slice(0, this.scanEnd());
    try { return this.readToken(source); }
    finally { this.budget.scan(this.offset - start); }
  }

  readToken(source) {
    const { offset } = this;
    if (offset >= source.length) return undefined;
    const first = source[offset];
    if (first === '(') return this.literal(source);
    if (first === '/') {
      this.name.lastIndex = offset + 1;
      const name = this.name.exec(source)[0];
      this.offset = this.name.lastIndex;
      return { name: name.replace(/#([\da-fA-F]{2})/g, (_, hex) => String.fromCharCode(Number.parseInt(hex, 16))) };
    }
    if (source.startsWith('<<', offset) || source.startsWith('>>', offset)) {
      this.offset += 2;
      return source.slice(offset, this.offset);
    }
    if (first === '<') {
      const end = source.indexOf('>', offset + 1);
      this.offset = end < 0 ? source.length : end + 1;
      if (end < 0) invalid('Unterminated PDF hex string');
      let hex = source.slice(offset + 1, end).replace(/[\0\t\n\f\r ]/g, '');
      if (/[^\da-fA-F]/.test(hex)) invalid('Invalid PDF hex string');
      if (hex.length % 2) hex += '0';
      return Buffer.from(hex, 'hex');
    }
    this.word.lastIndex = offset;
    const word = this.word.exec(source)?.[0];
    if (!word) {
      this.offset++;
      return first;
    }
    this.offset = this.word.lastIndex;
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(word) ? Number(word) : word;
  }

  value(depth = 0, token = this.token(), references = true) {
    if (depth > 32 || token === undefined) invalid();
    if (token === '[') {
      const array = [];
      let next;
      while ((next = this.token()) !== ']') array.push(this.value(depth + 1, next, references));
      return array;
    }
    if (token === '<<') {
      const dictionary = Object.create(null);
      let key;
      while ((key = this.token()) !== '>>') {
        if (!key?.name) invalid();
        dictionary[key.name] = this.value(depth + 1, this.token(), references);
      }
      return dictionary;
    }
    if (references && Number.isSafeInteger(token) && token >= 0) {
      const end = this.offset;
      // Only a second unsigned integer followed by R makes an indirect reference.
      this.space();
      this.generation.lastIndex = this.offset;
      const generation = this.offset > end && this.generation.exec(this.source);
      if (generation) {
        this.budget.scan(generation[0].length);
        this.offset = this.generation.lastIndex;
        const afterGeneration = this.offset;
        this.space();
        if (this.offset > afterGeneration && this.source[this.offset] === 'R'
          && (this.offset + 1 === this.source.length || delimiter.test(this.source[this.offset + 1]))) {
          this.budget.scan(1);
          this.offset++;
          return { ref: token, generation: Number(generation[0]) };
        }
      }
      this.offset = end;
    }
    if (token === 'null') return null;
    if (token === 'true' || token === 'false') return token === 'true';
    return token;
  }

  inlineImage() {
    let token;
    while ((token = this.token()) !== 'ID') if (token === undefined) invalid('Incomplete PDF inline image');
    const end = /[\0\t\n\f\r ]EI(?=[\0\t\n\f\r ]|$)/g;
    end.lastIndex = this.offset;
    const match = end.exec(this.source.slice(0, this.scanEnd()));
    this.budget.scan((match ? end.lastIndex : this.scanEnd()) - this.offset);
    if (!match) invalid('Incomplete PDF inline image');
    this.offset = end.lastIndex;
  }
}

function integer(value, maximum = Number.MAX_SAFE_INTEGER) {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) invalid();
  return value;
}

function dictionary(value) {
  if (!value || Object.getPrototypeOf(value) !== null) invalid();
  return value;
}

function paeth(left, above, diagonal) {
  const estimate = left + above - diagonal;
  const dl = Math.abs(estimate - left), da = Math.abs(estimate - above), dd = Math.abs(estimate - diagonal);
  return dl <= da && dl <= dd ? left : da <= dd ? above : diagonal;
}

function decodePredictor(bytes, parameters) {
  const predictor = parameters?.Predictor ?? 1;
  if (predictor === 1) return bytes;
  const colors = integer(parameters.Colors ?? 1, maxStream);
  const columns = integer(parameters.Columns ?? 1, maxStream);
  const width = integer(colors * columns, maxStream);
  if (parameters.BitsPerComponent !== undefined && parameters.BitsPerComponent !== 8 || !width)
    invalid('Unsupported PDF stream predictor');
  if (predictor === 2) {
    if (bytes.length % width) invalid('Invalid PDF predictor data');
    for (let row = 0; row < bytes.length; row += width)
      for (let i = colors; i < width; i++) bytes[row + i] += bytes[row + i - colors];
    return bytes;
  }
  if (predictor < 10 || predictor > 15 || bytes.length % (width + 1)) invalid('Invalid PDF predictor data');
  const result = Buffer.allocUnsafe(bytes.length / (width + 1) * width);
  let write = 0;
  for (let offset = 0; offset < bytes.length;) {
    const filter = bytes[offset++];
    if (filter > 4) invalid('Invalid PDF predictor filter');
    for (let column = 0; column < width; column++, write++) {
      const left = column >= colors ? result[write - colors] : 0;
      const above = write >= width ? result[write - width] : 0;
      const diagonal = column >= colors && write >= width ? result[write - width - colors] : 0;
      let difference = 0;
      if (filter === 1) difference = left;
      if (filter === 2) difference = above;
      if (filter === 3) difference = (left + above) >> 1;
      if (filter === 4) difference = paeth(left, above, diagonal);
      result[write] = bytes[offset++] + difference;
    }
  }
  return result;
}

function createPdf(bytes, work) {
  const source = bytes.toString('latin1');
  let scanned = maxScanned;
  const budget = {
    tokens: 3000000, mappings: 200000, text: maxStreamsTotal, work,
    scanRemaining: () => Math.min(scanned, work?.remaining ?? Infinity),
    scan(bytes) {
      work?.charge(bytes);
      scanned -= bytes;
      if (scanned < 0) extractionLimit('PDF scanned bytes exceed the extraction limit');
    },
  };
  const decodedStreams = new WeakMap();
  const streamSources = new WeakMap();
  const objectCache = new Map();
  const objectStreams = new Map();
  const xrefs = new Map();
  const resolving = new Set();
  let totalDecoded = 0;

  function indirect(offset, expected) {
    const reader = new PdfReader(source, integer(offset, source.length - 1), budget);
    const id = integer(reader.token(), 2147483647);
    const generation = integer(reader.token(), 65535);
    if (expected && (id !== expected.ref || generation !== expected.generation) || reader.token() !== 'obj') invalid();
    const value = reader.value();
    if (reader.token() !== 'stream') return value;
    if (source[reader.offset] === '\r') reader.offset++;
    else if (source[reader.offset] !== '\n') invalid('Invalid PDF stream start');
    if (source[reader.offset] === '\n') reader.offset++;
    return { stream: reader.offset, dictionary: dictionary(value) };
  }

  function stream(object, lookup = resolve) {
    if (decodedStreams.has(object)) return decodedStreams.get(object);
    if (!object || object.stream === undefined) invalid('Expected a PDF stream');
    const { dictionary: info, stream: offset } = object;
    const end = offset + integer(lookup(info.Length), bytes.length - offset);
    if (!/^(?:\r\n|\n|\r)?endstream(?=[\0\t\n\f\r ]|$)/.test(source.slice(end, end + 16)))
      invalid('Invalid PDF stream length');
    const filters = lookup(info.Filter);
    const filterNames = Array.isArray(filters) ? filters.map(filter => lookup(filter)?.name) : filters ? [filters.name] : [];
    let decoded = bytes.subarray(offset, end);
    if (filterNames.length > 1 || filterNames.some(name => name !== 'FlateDecode' && name !== 'Fl'))
      invalid('Unsupported PDF stream filter');
    const parameters = filterNames.length ? lookup(info.DecodeParms) : undefined;
    const predictor = Array.isArray(parameters) ? lookup(parameters[0]) : parameters;
    const limit = Math.min(maxStream, maxStreamsTotal - totalDecoded);
    if (filterNames.length) {
      work?.charge(decoded.length);
      const available = Math.min(limit, work?.remaining ?? Infinity);
      if (available === 0) {
        if (limit > 0) work.charge(1);
        extractionLimit('PDF stream exceeds the decompression limit');
      }
      let inflated;
      try { inflated = inflateSync(decoded, { maxOutputLength: available }); }
      catch (error) {
        // A failed inflate can consume work without returning its output.
        work?.charge(available + Number(error.code === 'ERR_BUFFER_TOO_LARGE' && available < limit));
        if (error.code === 'ERR_BUFFER_TOO_LARGE') extractionLimit('PDF stream exceeds the decompression limit');
        throw error;
      }
      work?.charge(inflated.length);
      totalDecoded += inflated.length;
      decoded = decodePredictor(inflated, predictor);
    } else {
      work?.charge(decoded.length);
      if (decoded.length > limit) extractionLimit('PDF stream exceeds the decompression limit');
      totalDecoded += decoded.length;
    }
    decodedStreams.set(object, decoded);
    return decoded;
  }

  function streamText(object) {
    if (!streamSources.has(object)) streamSources.set(object, stream(object).toString('latin1'));
    return streamSources.get(object);
  }

  function xrefStream(offset) {
    const object = indirect(offset);
    const trailer = dictionary(object?.dictionary);
    if (trailer.Type?.name !== 'XRef') invalid();
    const widths = trailer.W;
    if (!Array.isArray(widths) || widths.length !== 3) invalid();
    const rowSize = widths.reduce((total, width) => total + integer(width, 8), 0);
    if (!rowSize) invalid();
    const data = stream(object, value => value);
    budget.scan(data.length);
    const ranges = trailer.Index ?? [0, trailer.Size];
    if (!Array.isArray(ranges) || ranges.length % 2) invalid();
    let cursor = 0;
    function field(width) {
      let number = 0;
      while (width--) number = number * 256 + data[cursor++];
      return integer(number);
    }
    const entries = new Map();
    for (let i = 0; i < ranges.length; i += 2) {
      const first = integer(ranges[i], 2147483647);
      const count = integer(ranges[i + 1], maxObjects - entries.size);
      if (cursor + count * rowSize > data.length) invalid();
      for (let index = 0; index < count; index++) {
        const type = widths[0] ? field(widths[0]) : 1;
        const position = field(widths[1]), extra = field(widths[2]);
        const id = first + index;
        if (entries.has(id)) invalid();
        entries.set(id, { type, position, extra });
      }
    }
    if (cursor !== data.length) invalid();
    return { trailer, entries };
  }

  function xrefSection(offset) {
    const reader = new PdfReader(source, offset, budget);
    if (reader.token() !== 'xref') return xrefStream(offset);
    const entries = new Map();
    let first;
    while ((first = reader.token()) !== 'trailer') {
      integer(first, 2147483647);
      const count = integer(reader.token(), maxObjects - entries.size);
      for (let i = 0; i < count; i++) {
        const position = integer(reader.token()), extra = integer(reader.token(), 65535);
        const state = reader.token();
        if (state !== 'n' && state !== 'f' || entries.has(first + i)) invalid();
        entries.set(first + i, { type: state === 'n' ? 1 : 0, position, extra });
      }
    }
    const trailer = dictionary(reader.value());
    if (trailer.XRefStm !== undefined) {
      const hybrid = xrefStream(integer(trailer.XRefStm, source.length - 1));
      for (const [id, entry] of hybrid.entries) entries.set(id, entry);
    }
    return { trailer, entries };
  }

  function compressedObject(id, streamId, index) {
    let data = objectStreams.get(streamId);
    if (!data) {
      const object = resolve({ ref: streamId, generation: 0 });
      const info = dictionary(object?.dictionary);
      if (info.Type?.name !== 'ObjStm') invalid();
      const source = streamText(object);
      const count = integer(info.N, maxObjects);
      const first = integer(info.First, source.length);
      const reader = new PdfReader(source, 0, budget);
      const offsets = [];
      for (let i = 0; i < count; i++) offsets.push({
        id: integer(reader.token(), 2147483647), offset: first + integer(reader.token(), source.length - first),
      });
      if (reader.offset > first) invalid();
      data = { source, offsets };
      objectStreams.set(streamId, data);
    }
    const target = data.offsets[index];
    if (target?.id !== id) invalid();
    return new PdfReader(data.source, target.offset, budget).value();
  }

  function resolve(value, { allowInvalidReference = false } = {}) {
    if (value?.ref === undefined) return value;
    const { ref, generation } = value;
    const entry = xrefs.get(ref);
    if (!entry || entry.type === 0) return null;
    if (entry.type === 1 ? entry.extra !== generation : entry.type !== 2 || generation !== 0) {
      if (allowInvalidReference) return null;
      invalid();
    }
    if (resolving.has(ref) || resolving.size >= 32) invalid('Cyclic or deeply nested PDF references');
    if (!objectCache.has(ref)) {
      resolving.add(ref);
      try {
        objectCache.set(ref, entry.type === 1 ? indirect(entry.position, value) : compressedObject(ref, entry.position, entry.extra));
      } finally { resolving.delete(ref); }
    }
    return objectCache.get(ref);
  }

  const header = source.slice(0, 1024).indexOf('%PDF-');
  const footer = source.lastIndexOf('startxref');
  if (header < 0 || footer < 0) invalid();
  const reader = new PdfReader(source, footer + 'startxref'.length, budget);
  let offset = reader.token();
  let root, encrypted = false;
  const sections = new Set();
  while (offset !== undefined) {
    integer(offset, source.length - 1);
    if (sections.has(offset) || sections.size >= 32) invalid('Cyclic or excessive PDF cross-reference sections');
    sections.add(offset);
    const { trailer, entries } = xrefSection(offset);
    root ??= trailer.Root;
    encrypted ||= trailer.Encrypt != null;
    if (encrypted) break;
    for (const [id, entry] of entries) if (!xrefs.has(id)) xrefs.set(id, entry);
    if (xrefs.size > maxObjects) invalid('PDF object count exceeds the extraction limit');
    offset = trailer.Prev;
  }
  return { root, encrypted, resolve, streamText, budget };
}

const pdfDocSpecial = [
  '•', '†', '‡', '…', '—', '–', 'ƒ', '⁄', '‹', '›', '−', '‰', '„', '“', '”', '‘', '’',
  '‚', '™', 'ﬁ', 'ﬂ', 'Ł', 'Œ', 'Š', 'Ÿ', 'Ž', 'ı', 'ł', 'œ', 'š', 'ž', '�', '€',
];
function pdfDocText(bytes) {
  return bytes.toString('latin1').replace(/[\x18-\x1f\x7f-\xa0\xad]/g, character => {
    const code = character.charCodeAt(0);
    return code < 32 ? '˘ˇˆ˙˝˛˚˜'[code - 24] : pdfDocSpecial[code - 128] ?? '�';
  });
}

function codeNumber(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 1 || bytes.length > 4) invalid('Invalid PDF ToUnicode code');
  return bytes.readUIntBE(0, bytes.length);
}

function readCMap(source, budget) {
  const reader = new PdfReader(source, 0, budget);
  const maps = new Map();
  const codespaces = new Map();
  let codespaceCount = 0;
  let previous, token;

  function add(width, code, target) {
    if (--budget.mappings < 0 || !Buffer.isBuffer(target) || !target.length || target.length > 512 || target.length % 2)
      invalid('Invalid or oversized PDF ToUnicode mapping');
    budget.work?.charge(target.length);
    if (!maps.has(width)) maps.set(width, new Map());
    try { maps.get(width).set(code, cmapUtf16.decode(target)); }
    catch { maps.get(width).delete(code); }
  }

  while ((token = reader.token()) !== undefined) {
    if (token === 'beginbfchar' || token === 'beginbfrange' || token === 'begincodespacerange') {
      const count = integer(previous, 65536);
      for (let i = 0; i < count; i++) {
        const first = reader.token();
        const start = codeNumber(first);
        const next = reader.token();
        if (token === 'beginbfchar') { add(first.length, start, next); continue; }
        const end = codeNumber(next);
        if (first.length !== next.length || end < start) invalid('Invalid PDF ToUnicode range');
        if (token === 'begincodespacerange') {
          if (++codespaceCount > 256) invalid('Excessive PDF codespace ranges');
          if (!codespaces.has(first.length)) codespaces.set(first.length, []);
          codespaces.get(first.length).push({ start, end });
          continue;
        }
        if (end - start >= 65536) invalid('Excessive PDF ToUnicode destination range');
        const destination = reader.token();
        if (destination === '[') {
          for (let code = start; code <= end; code++) add(first.length, code, reader.token());
          if (reader.token() !== ']') invalid('Invalid PDF ToUnicode range array');
        } else {
          if (!Buffer.isBuffer(destination)) invalid('Invalid PDF ToUnicode range destination');
          for (let code = start; code <= end; code++) {
            add(first.length, code, destination);
            for (let j = destination.length - 1; j >= 0; j--) {
              destination[j]++;
              if (destination[j]) break;
            }
          }
        }
      }
    }
    previous = token;
  }
  for (const [width, ranges] of codespaces) {
    const merged = [];
    for (const range of ranges.sort((a, b) => a.start - b.start)) {
      const last = merged.at(-1);
      if (last && last.end >= range.start) last.end = Math.max(last.end, range.end);
      else merged.push(range);
    }
    codespaces.set(width, merged);
  }
  return { maps, codespaces };
}

function inCodespace(ranges, code) {
  let first = 0, last = ranges.length - 1;
  while (first <= last) {
    const middle = (first + last) >> 1;
    const { start, end } = ranges[middle];
    if (code < start) last = middle - 1;
    else if (code > end) first = middle + 1;
    else return true;
  }
  return false;
}

function chargeText(budget, text) {
  budget.text -= text.length;
  if (budget.text < 0) extractionLimit('PDF text exceeds the extraction limit');
  budget.work?.charge(Buffer.byteLength(text));
  return text;
}

function decodeGlyphs(bytes, cmap, fallback, budget) {
  if (!cmap) {
    const text = fallback?.(bytes);
    return text === undefined ? undefined : chargeText(budget, text);
  }
  const { maps, codespaces } = cmap;
  const parts = [], chunk = [];
  for (let position = 0; position < bytes.length;) {
    let size = 1, text;
    for (let width = Math.min(4, bytes.length - position); width > 0; width--) {
      const code = bytes.readUIntBE(position, width);
      const mapped = maps.get(width)?.get(code);
      if (mapped !== undefined || (codespaces.has(width) && inCodespace(codespaces.get(width), code))) {
        size = width;
        text = mapped;
        break;
      }
    }
    if (text === undefined && size === 1) text = fallback?.(bytes.subarray(position, position + 1));
    if (text === undefined) return undefined;
    chunk.push(chargeText(budget, text));
    if (chunk.length === 1024) { parts.push(chunk.join('')); chunk.length = 0; }
    position += size;
  }
  parts.push(chunk.join(''));
  return parts.join('');
}

function standardFontText(bytes) {
  const text = bytes.toString('latin1');
  if (/[^\x20-\x7e]/.test(text)) return undefined;
  return text.replace(/['`]/g, quote => quote === "'" ? '’' : '‘');
}

function extractPages(pdf) {
  const { resolve, streamText, budget } = pdf;
  const fontCache = new WeakMap();
  let unsupportedFonts = false;

  function resource(resources, category, name) {
    return resolve(resolve(resources)?.[category])?.[name];
  }

  function fontDecoder(value) {
    const font = resolve(value, { allowInvalidReference: true });
    if (!font || Object.getPrototypeOf(font) !== null) return undefined;
    if (!fontCache.has(font)) {
      const encoding = resolve(font.Encoding);
      const base = resolve(encoding?.BaseEncoding)?.name ?? encoding?.name;
      const subtype = resolve(font.Subtype)?.name;
      const differences = resolve(encoding?.Differences);
      let fallback;
      if (subtype !== 'Type0' && !subtype?.startsWith('CIDFont') && base !== 'Identity-H' && base !== 'Identity-V'
        && (encoding?.Differences === undefined || (Array.isArray(differences) && !differences.length))) {
        if (base === 'WinAnsiEncoding') fallback = bytes => winAnsi.decode(bytes);
        if (base === 'PDFDocEncoding') fallback = pdfDocText;
        if (base === 'StandardEncoding' || (font.Encoding === undefined && subtype === 'Type1'
          && standardRomanFont.test(resolve(font.BaseFont)?.name ?? ''))) fallback = standardFontText;
      }
      const unicode = resolve(font.ToUnicode);
      const cmap = unicode ? readCMap(streamText(unicode), budget) : null;
      fontCache.set(font, cmap || fallback ? bytes => decodeGlyphs(bytes, cmap, fallback, budget) : undefined);
    }
    return fontCache.get(font);
  }

  function* contentStreams(contents) {
    budget.scan(1);
    const object = resolve(contents);
    if (!Array.isArray(object)) {
      yield object;
      return;
    }
    for (const entry of object) {
      budget.scan(1);
      yield resolve(entry);
    }
  }

  function pageText(contents, resources) {
    const lines = [];
    let parts = [];
    const forms = new Set();
    function newline() {
      const line = parts.join('').trim();
      if (line) lines.push(line);
      parts = [];
    }
    function append(text) {
      for (const [index, part] of text.split(/\r\n|[\r\n]/).entries()) {
        if (index) newline();
        if (part) parts.push(part);
      }
    }

    function parseStreams(objects, resources, initialDecoder) {
      let inText = false, decoder = initialDecoder, lastY;
      const operands = [];
      const graphics = [];
      const show = value => {
        if (!Buffer.isBuffer(value) || !value.length) return;
        const text = decoder?.(value);
        if (text === undefined) {
          unsupportedFonts = true;
          newline();
        } else append(text);
      };
      for (const object of objects) {
        if (!object) continue;
        const reader = new PdfReader(streamText(object), 0, budget);
        let token;
        while ((token = reader.token()) !== undefined) {
          if (typeof token !== 'string' || token === '[' || token === '<<') {
            if (operands.length >= 256) invalid('Too many PDF content operands');
            operands.push(reader.value(0, token, false));
            continue;
          }
          if (token === 'BI') reader.inlineImage();
          if (token === 'q') {
            if (graphics.length >= 64) invalid('Excessive PDF graphics nesting');
            graphics.push(decoder);
          }
          if (token === 'Q' && graphics.length) decoder = graphics.pop();
          if (token === 'gs') {
            const state = resolve(resource(resources, 'ExtGState', operands.at(-1)?.name));
            if (state?.Font !== undefined) {
              const font = resolve(state.Font, { allowInvalidReference: true });
              decoder = Array.isArray(font) && font.length === 2 ? fontDecoder(font[0]) : undefined;
            }
          }
          if (token === 'Do') {
            const form = resolve(resource(resources, 'XObject', operands.at(-1)?.name));
            if (form?.dictionary?.Subtype?.name === 'Form') {
              if (forms.has(form) || forms.size >= 16) invalid('Cyclic or deeply nested PDF forms');
              forms.add(form);
              newline();
              parseStreams([form], form.dictionary.Resources ?? resources, decoder);
              newline();
              forms.delete(form);
            }
          }
          if (token === 'BT') { newline(); inText = true; lastY = undefined; }
          if (token === 'ET') { newline(); inText = false; }
          if (inText) {
            if (token === 'Tf') decoder = fontDecoder(resource(resources, 'Font', operands.at(-2)?.name));
            if ((token === 'Td' || token === 'TD') && operands.at(-1) !== 0 || token === 'T*') newline();
            if (token === 'Tm') {
              if (lastY !== undefined && lastY !== operands.at(-1)) newline();
              lastY = operands.at(-1);
            }
            if (token === "'" || token === '"') newline();
            if (token === 'Tj' || token === "'" || token === '"') show(operands.at(-1));
            if (token === 'TJ' && Array.isArray(operands.at(-1))) {
              for (const operand of operands.at(-1)) {
                if (typeof operand === 'number' && operand <= -120 && parts.length) append(chargeText(budget, ' '));
                else show(operand);
              }
            }
          }
          operands.length = 0;
        }
      }
    }
    parseStreams(contentStreams(contents), resources);
    newline();
    return lines;
  }

  const pages = [];
  const visited = new Set();
  function walkPages(value, resources, depth = 0) {
    const node = dictionary(resolve(value));
    if (depth > 32 || visited.has(node) || visited.size >= 20000) invalid('Excessive or cyclic PDF page tree');
    visited.add(node);
    resources = node.Resources ?? resources;
    if (node.Type?.name === 'Page') {
      pages.push({ lines: pageText(node.Contents, resources) });
      return;
    }
    const kids = resolve(node.Kids);
    if (node.Type?.name !== 'Pages' || !Array.isArray(kids)) invalid('Invalid PDF page tree');
    for (const kid of kids) walkPages(kid, resources, depth + 1);
  }
  walkPages(dictionary(resolve(pdf.root)).Pages);
  return { pages, unsupportedFonts };
}

export function extractProjectPdf(bytes, work) {
  const pdf = createPdf(bytes, work);
  if (pdf.encrypted) {
    return { supported: false, pageCount: null, reason: 'encrypted_pdf', message: 'This PDF is encrypted and cannot be read.' };
  }
  const { pages, unsupportedFonts } = extractPages(pdf);
  const pageCount = pages.length;
  if (!pages.some(page => page.lines.length)) {
    if (unsupportedFonts) {
      return {
        supported: false, pageCount, status: 'pdf_text_unavailable', reason: 'unsupported_font_encoding',
        message: 'This PDF uses font encodings that cannot be decoded reliably.',
      };
    }
    return {
      supported: false, pageCount, reason: 'scanned_or_no_text_pdf',
      message: 'This PDF has no extractable text. Scanned pages and vector-only drawings require image inspection.',
    };
  }
  return {
    supported: true, pages, pageCount,
    ...(unsupportedFonts ? { partial: true, warning: 'unsupported_font_encoding' } : {}),
  };
}
