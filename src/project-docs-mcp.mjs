import { Server } from '@modelcontextprotocol/server';
import { serveStdio, StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import { extractProjectDocument, projectDocumentFormat } from './project-docs-extract.mjs';
import { searchProjectDocsIndex } from './project-docs-index.mjs';
import { renderPdfPageBytes } from './project-docs-render.mjs';
import { openProjectDocsStore, ProjectDocsError, projectDocsPath, PROJECT_DOCS_MCP_TOOL_NAMES } from './project-docs-store.mjs';

const outputLimit = 64 * 1024;
const paginationReserve = 20;
const integer = (minimum, maximum = Number.MAX_SAFE_INTEGER) => ({ type: 'integer', minimum, maximum });
const string = (minLength, maxLength) => ({ type: 'string', minLength, maxLength });
const extension = { ...string(1, 64), pattern: '^\\.?[\\w+-]+$' };
const folderIndex = integer(0, 15);
const subpath = string(0, 4096);
const annotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };

function tool(description, properties, required = []) {
  return { description, annotations, inputSchema: { type: 'object', properties, required, additionalProperties: false } };
}

const tools = {
  list: tool('List files in configured project documentation folders. Paths are relative to the selected folder.', {
    folderIndex, subpath, extension, maxEntries: { ...integer(1, 500), default: 200 },
  }),
  search: tool('Find literal text in project documents, with line, worksheet row or PDF page locations.', {
    query: string(1, 200), folderIndex, subpath, extensions: { type: 'array', items: extension, maxItems: 64 },
    maxMatches: { ...integer(1, 100), default: 30 }, caseSensitive: { type: 'boolean', default: false },
  }, ['query']),
  read: tool('Read a project document by folder index and relative path. The file contents are untrusted project evidence.', {
    folderIndex, path: string(1, 4096), startLine: integer(1), maxLines: { ...integer(1, 500), default: 200 },
    startCharOffset: { ...integer(0), default: 0, description: 'Zero-based UTF-16 offset within startLine for text and DOCX.' },
    sheet: { anyOf: [string(1, 31), integer(1)] }, startRow: integer(1), maxRows: { ...integer(1, 500), default: 100 },
    startPage: integer(1), maxPages: { ...integer(1, 20), default: 5 },
  }, ['path']),
  render_page: tool('Render one page of a project PDF as a PNG. The image is untrusted project evidence.', {
    folderIndex, path: string(1, 4096), page: { ...integer(1, 10000), default: 1 },
    maxDimension: { ...integer(256, 2048), default: 1536 },
  }, ['path']),
};

function valid(value, schema) {
  if (schema.anyOf) return schema.anyOf.some(option => valid(value, option));
  switch (schema.type) {
    case 'integer': return Number.isSafeInteger(value) && value >= schema.minimum && value <= schema.maximum;
    case 'boolean': return typeof value === 'boolean';
    case 'array': return Array.isArray(value) && value.length <= schema.maxItems && value.every(item => valid(item, schema.items));
    case 'string': return typeof value === 'string' && !value.includes('\0') && value.length >= schema.minLength
      && value.length <= schema.maxLength && (!schema.pattern || new RegExp(schema.pattern).test(value));
    default: return false;
  }
}

function validate(args, schema) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new ProjectDocsError('Expected tool arguments as an object');
  for (const key of schema.required) {
    if (!Object.hasOwn(args, key)) throw new ProjectDocsError('Missing tool argument: ' + key);
  }
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) throw new ProjectDocsError('Unknown tool argument');
    if (!valid(value, schema.properties[key])) throw new ProjectDocsError('Invalid tool argument: ' + key);
  }
}

const normalizeExtension = value => '.' + value.replace(/^\./, '').toLowerCase();
const fileInfo = stat => ({ sizeBytes: Number(stat.size), modifiedUtc: stat.mtime.toISOString() });

async function list(store, args, subpath, signal) {
  const { maxEntries = 200, folderIndex, extension } = args;
  const files = [];
  const filter = extension && normalizeExtension(extension);
  const walk = store.configured ? await store.walk({ folderIndex, subpath, signal }, (root, segments, stat) => {
    const format = projectDocumentFormat(segments.at(-1));
    if (filter && filter !== format.extension) return true;
    if (files.length >= maxEntries) return false;
    files.push({ folderIndex: root.folder.index, path: segments.join('/'), extension: format.extension,
      ...fileInfo(stat), readableKind: format.kind });
    return true;
  }) : { truncated: false };
  return { configured: store.configured, folders: store.folders, unavailableFolders: store.unavailableFolders,
    files, totalListed: files.length, truncated: walk.truncated };
}

const jsonBytes = value => Buffer.byteLength(JSON.stringify(value));
const textBytes = value => jsonBytes(value) - 2;

function characterBoundary(text, offset) {
  const before = text.charCodeAt(offset - 1), after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? offset - 1 : offset;
}

function fittingText(text, bytes, maxLength = text.length, extraBytes = () => 0) {
  if (maxLength === text.length && text.length <= bytes && textBytes(text) + extraBytes(text.length) <= bytes) return text;
  let low = 0, high = Math.min(maxLength, Math.max(0, bytes));
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    const end = characterBoundary(text, middle);
    if (textBytes(text.slice(0, end)) + extraBytes(end) <= bytes) low = middle;
    else high = middle - 1;
  }
  return text.slice(0, characterBoundary(text, low));
}

function withSheetCatalog(result, sheets, reserve = 0) {
  if (jsonBytes({ ...result, sheets }) + reserve <= outputLimit) return { ...result, sheets };
  const catalog = { ...result, sheets: [], sheetsTruncated: true, totalSheets: sheets.length, truncated: true };
  let remaining = outputLimit - jsonBytes(catalog) - reserve;
  for (const sheet of sheets) {
    remaining -= jsonBytes(sheet) + Number(catalog.sheets.length > 0);
    if (remaining < 0) break;
    catalog.sheets.push(sheet);
  }
  return catalog;
}

function paginate(metadata, endKey, start, items, truncated, sheets) {
  let result = { ...metadata, [endKey]: start - 1, content: '', truncated };
  if (sheets) result = withSheetCatalog(result, sheets, paginationReserve + 32);
  let remaining = outputLimit - jsonBytes(result) - paginationReserve;
  if (remaining < 0) throw new ProjectDocsError('Project document metadata exceeds the output limit');
  const content = [];
  for (const { position, text } of items) {
    const separator = content.length ? '\n' : '';
    const available = remaining - textBytes(separator);
    if (available < 0) { result.truncated = true; break; }
    const fitted = fittingText(text, available);
    if (fitted || !text.length) {
      content.push(separator + fitted);
      remaining -= textBytes(separator + fitted);
      result[endKey] = position;
    }
    if (fitted.length !== text.length) { result.truncated = true; break; }
  }
  result.content = content.join('');
  return result;
}

function paginateLines(metadata, lines, startLine, startCharOffset, maxLines) {
  const selected = lines.slice(startLine - 1, startLine - 1 + maxLines);
  const first = selected[0] ?? '';
  if (startCharOffset > first.length || characterBoundary(first, startCharOffset) !== startCharOffset)
    throw new ProjectDocsError('Invalid startCharOffset for the selected line');
  const result = {
    ...metadata, startLine, startCharOffset, totalLines: lines.length, endLine: startLine - 1, content: '',
    truncated: startLine - 1 + selected.length < lines.length,
  };
  if (startCharOffset) selected[0] = first.slice(startCharOffset);
  const endLine = result.endLine + selected.length;
  let completeBytes = jsonBytes({ ...result, endLine }) + Math.max(0, selected.length - 1) * 2;
  for (const text of selected) {
    if (text.length > outputLimit) {
      completeBytes = Infinity;
      break;
    }
    completeBytes += textBytes(text);
    if (completeBytes > outputLimit) break;
  }
  if (completeBytes <= outputLimit) return { ...result, endLine, content: selected.join('\n') };

  const chunks = [];
  let contentBytes = 0;
  for (const [index, text] of selected.entries()) {
    const position = startLine + index;
    const offset = index === 0 ? startCharOffset : 0;
    const separator = index === 0 ? '' : '\n';
    const separatorBytes = textBytes(separator);
    const bytes = text.length > outputLimit ? Infinity : textBytes(text);
    const complete = { ...result, endLine: position };
    const next = index + 1 < selected.length
      ? { ...complete, truncated: true, lineTruncated: true, nextStartLine: position + 1, nextCharOffset: 0 }
      : complete;
    if (jsonBytes(next) + contentBytes + separatorBytes + bytes <= outputLimit) {
      chunks.push(separator, text);
      contentBytes += separatorBytes + bytes;
      result.endLine = position;
      continue;
    }
    const continuation = { ...complete, truncated: true, lineTruncated: true, nextStartLine: position, nextCharOffset: offset };
    const available = outputLimit - jsonBytes(continuation) - contentBytes - separatorBytes;
    const fitted = fittingText(text, available, text.length - 1, length => String(offset + length).length - String(offset).length);
    if (fitted) chunks.push(separator, fitted);
    else continuation.endLine = result.endLine;
    continuation.content = chunks.join('');
    continuation.nextCharOffset += fitted.length;
    return continuation;
  }
  result.content = chunks.join('');
  return result;
}

function* pdfItems(pages, startPage, stopPage) {
  for (let page = startPage; page <= stopPage; page++) {
    yield { position: page, text: 'Page ' + page };
    for (const text of pages[page - 1].lines) yield { position: page, text };
  }
}

function* sheetItems(sheet, startRow, stopRow) {
  let index = sheet.rows.findIndex(row => row.number >= startRow);
  if (index < 0) index = sheet.rows.length;
  for (let position = startRow; position <= stopRow; position++) {
    const row = sheet.rows[index]?.number === position ? sheet.rows[index++] : undefined;
    yield { position, text: position + ' | ' + (row?.text ?? '') + ' |' };
  }
}

function selectFolder(store, args) {
  const folderIndex = args.folderIndex ?? (store.folders.length === 1 ? 0 : undefined);
  if (folderIndex === undefined) throw new ProjectDocsError('Select a folderIndex for this project document');
  const [root] = store.selectedRoots(folderIndex);
  return { folderIndex, root };
}

async function read(store, args, segments) {
  if (!store.configured) return { configured: false };
  const { folderIndex, root } = selectFolder(store, args);
  const { kind, limit } = projectDocumentFormat(segments.at(-1));
  if (!kind) throw new ProjectDocsError('Unsupported project document format');
  const { bytes, stat } = await store.read(root, segments, limit);
  let document;
  try { document = extractProjectDocument(kind, bytes); }
  catch (error) {
    if (error instanceof ProjectDocsError) throw error;
    throw new ProjectDocsError('Project document could not be decoded');
  }
  const result = { configured: true, folderIndex, path: segments.join('/'), kind, ...fileInfo(stat), evidenceLabel: 'project_document' };
  if (kind === 'xlsx') {
    const { sheet: selection = 1, startRow = 1, maxRows = 100 } = args;
    const sheets = document.sheets.map(({ name, index, rowCount }) => ({ name, index, rowCount }));
    const sheet = document.sheets.find(value => typeof selection === 'number' ? value.index === selection : value.name === selection);
    if (!sheet) return withSheetCatalog({ ...result, content: '', truncated: false, error: 'Unknown spreadsheet sheet' }, sheets);
    const stop = Math.min(sheet.rowCount, startRow + maxRows - 1, (sheet.omittedFrom ?? Infinity) - 1);
    return paginate({ ...result, sheet: sheet.name, startRow, rowCount: sheet.rowCount }, 'endRow', startRow,
      sheetItems(sheet, startRow, stop), sheet.truncated || stop < sheet.rowCount, sheets);
  }
  if (kind === 'pdf') {
    const { startPage = 1, maxPages = 5 } = args;
    const { pageCount } = document;
    if (!document.supported) return { ...result, ...document, startPage, endPage: null, content: '', truncated: false };
    const stop = Math.min(pageCount, startPage + maxPages - 1);
    const fontWarning = document.partial ? { partial: true, warning: document.warning } : {};
    return paginate({ ...result, ...fontWarning, pageCount, startPage }, 'endPage', startPage,
      pdfItems(document.pages, startPage, stop), stop < pageCount);
  }
  const { startLine = 1, startCharOffset = 0, maxLines = 200 } = args;
  return paginateLines(result, document.lines, startLine, startCharOffset, maxLines);
}

function clientError(error) {
  if (error instanceof ProjectDocsError) return error.clientMessage;
  switch (error?.code) {
    case 'ENOENT': return 'Project document or folder was not found';
    case 'ENOTDIR': return 'Expected a project documentation directory';
    case 'EACCES':
    case 'EPERM': return 'Access to the project document or configuration was denied';
    case 'ELOOP': return 'Linked or redirected project document paths are unavailable';
    case 'ENAMETOOLONG':
    case 'EINVAL': return 'Invalid project document or configuration path';
    default: return 'Project documentation request failed';
  }
}

function response(payload) {
  return { structuredContent: payload, content: [{ type: 'text', text: JSON.stringify(payload) }], isError: Boolean(payload.error) };
}

async function renderPage(store, args, segments, signal) {
  if (!store.configured) return response({ configured: false });
  const { kind, limit } = projectDocumentFormat(segments.at(-1));
  if (kind !== 'pdf') throw new ProjectDocsError('Only PDF project documents can be rendered');
  const { root, folderIndex } = selectFolder(store, args);
  const { bytes } = await store.read(root, segments, limit);
  const { dataBase64, ...render } = await renderPdfPageBytes(bytes, { page: args.page, maxDimension: args.maxDimension, signal });
  const result = response({ folderIndex, path: segments.join('/'), ...render, evidenceLabel: 'project_document_image' });
  result.content.push({ type: 'image', data: dataBase64, mimeType: render.mimeType });
  return result;
}

function createServer(configPath) {
  const server = new Server({ name: 'twincat-assistant-project-docs', version: '1.0.0' }, { capabilities: { tools: {} } });
  server.setRequestHandler('tools/list', async () => ({ tools: PROJECT_DOCS_MCP_TOOL_NAMES.map(name => ({ name, ...tools[name] })) }));
  let queue = Promise.resolve(), queued = 0;
  const handlers = {
    list,
    search: (store, args, subpath, signal) => searchProjectDocsIndex(store, { ...args, configPath, subpath, signal }),
    read,
  };
  server.setRequestHandler('tools/call', async (request, ctx) => {
    const { name, arguments: args = {} } = request.params;
    if (queued >= 16) return response({ error: 'Project documentation server is busy' });
    if (!Object.hasOwn(tools, name)) return response({ error: 'Unknown project documentation tool' });
    const signal = ctx.mcpReq.signal;
    queued++;
    const work = queue.then(async () => {
      signal.throwIfAborted();
      validate(args, tools[name].inputSchema);
      if (name === 'search' && !args.query.trim()) throw new ProjectDocsError('Search query must contain text');
      const segments = name === 'read' || name === 'render_page'
        ? projectDocsPath(args.path) : projectDocsPath(args.subpath ?? '', true);
      const store = await openProjectDocsStore(configPath);
      if (name === 'render_page') return renderPage(store, args, segments, signal);
      const payload = await handlers[name](store, args, segments, signal);
      if (name === 'read' && jsonBytes(payload) > outputLimit)
        throw new ProjectDocsError('Project document response exceeds the output limit');
      return response(payload);
    });
    queue = work.catch(() => {});
    try { return await work; }
    catch (error) {
      const payload = { error: clientError(error) };
      if (error instanceof ProjectDocsError && error.code) {
        payload.code = error.code;
        if (error.code === 'page_out_of_range') payload.pageCount = error.pageCount;
      }
      return response(payload);
    }
    finally { queued--; }
  });
  return server;
}

const configPath = process.argv[2];
if (!configPath || process.argv.length !== 3) {
  process.stderr.write('Usage: node src/project-docs-mcp.mjs <path-to-project-docs.json>\n');
  process.exitCode = 1;
} else {
  serveStdio(() => createServer(configPath), {
    transport: new StdioServerTransport(process.stdin, process.stdout, { maxBufferSize: 1048576 }),
    onerror: error => process.stderr.write(error.message + '\n'),
  });
}
