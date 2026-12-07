import { createHash } from 'node:crypto';
import { lstatSync, realpathSync, unlinkSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createExtractionBudget, extractProjectDocument, ExtractionBudgetError, projectDocumentFormat } from './project-docs-extract.mjs';
import { ProjectDocsError } from './project-docs-store.mjs';

const MiB = 1024 * 1024;
const workLimit = 64 * MiB;
const chunkLines = 32;
const chunkBytes = 32 * 1024;
const chunkOverlap = 256;
const ftsCandidateLimit = 4000;
const candidateLimit = 100000;
const candidateBytes = 64 * MiB;
const scanBatchSize = 256;
const indexedFileLimit = 10000;
const indexedContentLimit = 128 * MiB;
const schemaVersion = 3;
const applicationId = 0x54434449;
const sidecars = ['', '-wal', '-shm', '-journal'];
const foldPath = value => process.platform === 'win32' ? value.toLowerCase() : value;

const schema = {
  indexed_files: `CREATE TABLE indexed_files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_root TEXT NOT NULL,
    rel_path TEXT NOT NULL,
    extension TEXT NOT NULL,
    kind TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    mtime_ns TEXT NOT NULL,
    ctime_ns TEXT NOT NULL,
    dev TEXT NOT NULL,
    ino TEXT NOT NULL,
    sha256 TEXT,
    status TEXT NOT NULL,
    warning TEXT,
    content_bytes INTEGER NOT NULL DEFAULT 0,
    revision INTEGER NOT NULL DEFAULT 0,
    updated_utc TEXT NOT NULL,
    UNIQUE (folder_root, rel_path)
  )`,
  indexed_files_lru: 'CREATE INDEX indexed_files_lru ON indexed_files(updated_utc, id)',
  indexed_chunks: `CREATE TABLE indexed_chunks (
    id INTEGER PRIMARY KEY,
    file_id INTEGER NOT NULL REFERENCES indexed_files(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    location_json TEXT NOT NULL,
    content TEXT NOT NULL,
    UNIQUE (file_id, chunk_index)
  )`,
  chunks_fts: `CREATE VIRTUAL TABLE chunks_fts USING fts5(
    content, content='indexed_chunks', content_rowid='id', tokenize='unicode61'
  )`,
  chunks_insert: `CREATE TRIGGER chunks_insert AFTER INSERT ON indexed_chunks BEGIN
    INSERT INTO chunks_fts(rowid, content) VALUES (new.id, new.content);
  END`,
  chunks_delete: `CREATE TRIGGER chunks_delete AFTER DELETE ON indexed_chunks BEGIN
    INSERT INTO chunks_fts(chunks_fts, rowid, content) VALUES ('delete', old.id, old.content);
  END`,
};

class IndexSchemaError extends Error {}

function statIfPresent(path) {
  try { return lstatSync(path, { bigint: true }); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }
}

// On Windows, SQLite opens by path. These checks assume TwinCAT Assistant's private per-workspace directory is trusted.
function inspectIndex(indexPath) {
  const parent = dirname(indexPath);
  const directory = statIfPresent(parent);
  if (!directory) return { files: [] };
  if (!directory.isDirectory() || directory.isSymbolicLink()
    || foldPath(realpathSync.native(parent)) !== foldPath(parent))
    throw new ProjectDocsError('Project documentation index requires a regular directory');
  const files = [];
  for (const suffix of sidecars) {
    const path = indexPath + suffix;
    const stat = statIfPresent(path);
    if (!stat) continue;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n)
      throw new ProjectDocsError('Linked or special project documentation index files are unavailable');
    files.push({ path, stat });
  }
  return { directory, files, database: files[0]?.path === indexPath ? files[0].stat : undefined };
}

function sameIdentity(before, after) {
  return before && after && before.dev === after.dev && before.ino === after.ino;
}

function transaction(db, run, mode = 'IMMEDIATE') {
  db.exec('BEGIN ' + mode);
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

async function asyncTransaction(db, run, mode) {
  db.exec('BEGIN ' + mode);
  try {
    const result = await run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

function initialize(db) {
  const version = () => db.prepare('PRAGMA user_version').get().user_version;
  if (version() === 0) {
    transaction(db, () => {
      if (version() !== 0) return;
      if (db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) throw new IndexSchemaError();
      db.exec(Object.values(schema).join(';\n'));
      db.exec(`PRAGMA user_version = ${schemaVersion}; PRAGMA application_id = ${applicationId}`);
    });
  }
  if (version() !== schemaVersion || db.prepare('PRAGMA application_id').get().application_id !== applicationId)
    throw new IndexSchemaError();
  const names = Object.keys(schema);
  const definitions = db.prepare(`SELECT name, sql FROM sqlite_schema WHERE name IN (${parameters(names)})`).all(...names);
  if (definitions.length !== names.length || definitions.some(({ name, sql }) => schema[name] !== sql))
    throw new IndexSchemaError();
}

function recoverable(error) {
  if (error instanceof IndexSchemaError) return true;
  if (error.code !== 'ERR_SQLITE_ERROR') return false;
  // CORRUPT and NOTADB, including extended result codes.
  return [11, 26].includes(error.errcode & 255);
}

async function withIndex(store, { configPath, indexPath = join(dirname(configPath), 'project-docs-index.sqlite'), signal }, run) {
  try {
    indexPath = resolve(indexPath);
    for (let attempt = 0; attempt < 2; attempt++) {
      signal?.throwIfAborted();
      const { directory, database } = inspectIndex(indexPath);
      if (!store.configured && !database) return await run(undefined, indexPath);
      if (!directory) throw new ProjectDocsError('Project documentation index directory is unavailable');
      try {
        const db = new DatabaseSync(indexPath);
        try {
          const opened = inspectIndex(indexPath);
          const verifyIndex = () => {
            const current = inspectIndex(indexPath);
            if (!sameIdentity(directory, current.directory) || !sameIdentity(opened.database, current.database))
              throw new ProjectDocsError('Project documentation index location changed');
          };
          if (!sameIdentity(directory, opened.directory) || !opened.database
            || (database && !sameIdentity(database, opened.database)))
            throw new ProjectDocsError('Project documentation index location changed');
          db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;'
            + ' PRAGMA temp_store = MEMORY; PRAGMA trusted_schema = OFF');
          if (db.prepare('PRAGMA journal_mode = DELETE').get().journal_mode !== 'delete')
            throw new ProjectDocsError('Project documentation index journal mode is unavailable');
          initialize(db);
          return await run(db, indexPath, verifyIndex);
        } finally {
          db.close();
        }
      } catch (error) {
        if (attempt || !database || !recoverable(error) || signal?.aborted) throw error;
        const current = inspectIndex(indexPath);
        if (!sameIdentity(directory, current.directory) || !sameIdentity(database, current.database))
          throw new ProjectDocsError('Project documentation index location changed');
        for (const { path } of current.files.toReversed()) unlinkSync(path);
      }
    }
  } catch (error) {
    if (error instanceof ProjectDocsError || signal?.aborted) throw error;
    throw new ProjectDocsError('Project documentation index is unavailable');
  }
}

function* splitLongLine(text, location) {
  let start = 0;
  while (start < text.length) {
    let low = start, high = Math.min(start + chunkBytes, text.length);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      const end = characterBoundary(text, middle);
      if (Buffer.byteLength(text.slice(start, end)) <= chunkBytes) low = middle;
      else high = middle - 1;
    }
    const end = characterBoundary(text, low);
    yield { location: { ...location, startCharOffset: start }, content: text.slice(start, end) };
    if (end === text.length) break;
    start = end;
    for (let count = 0; count < chunkOverlap; count++) start = characterBoundary(text, start - 1);
  }
}

function* lineGroups(lines, positionKey, location = {}) {
  let parts = [], bytes = 0, first, last;
  const chunk = () => ({
    location: { ...location, ['start' + positionKey]: first, ['end' + positionKey]: last },
    content: parts.join('\n'),
  });
  for (const { position, text } of lines) {
    if (!text.length) continue;
    const length = Buffer.byteLength(text);
    // Keep embedded newlines inside their original citation, and keep row gaps outside chunks.
    const single = length > chunkBytes || text.includes('\n');
    if (parts.length && (parts.length >= chunkLines || bytes + 1 + length > chunkBytes || position !== last + 1 || single)) {
      yield chunk();
      parts = [];
      bytes = 0;
    }
    if (single) {
      const citation = { ...location, ['start' + positionKey]: position, ['end' + positionKey]: position };
      if (length > chunkBytes) yield* splitLongLine(text, citation);
      else yield { location: citation, content: text };
      continue;
    }
    if (!parts.length) first = position;
    last = position;
    bytes += length + Number(parts.length > 0);
    parts.push(text);
  }
  if (parts.length) yield chunk();
}

function* numberedLines(lines) {
  for (const [index, text] of lines.entries()) yield { position: index + 1, text };
}

function* numberedRows(rows) {
  for (const { number, text } of rows) yield { position: number, text };
}

function* documentChunks(kind, document) {
  if (kind === 'xlsx') {
    for (const sheet of document.sheets)
      yield* lineGroups(numberedRows(sheet.rows), 'Row', { sheet: sheet.name });
  } else if (kind === 'pdf') {
    for (const [index, page] of document.pages.entries())
      yield* lineGroups(numberedLines(page.lines), 'Line', { page: index + 1 });
  } else {
    yield* lineGroups(numberedLines(document.lines), 'Line');
  }
}

const parameters = values => values.map(() => '?').join(', ');
const emptyStats = () => ({
  indexedFiles: 0, unchangedFiles: 0, updatedFiles: 0, prunedFiles: 0,
  scannedFiles: 0, skippedFiles: 0, partial: false,
});
const normalizedExtensions = extensions => extensions && [...new Set(extensions.map(value => '.' + value.replace(/^\./, '').toLowerCase()))];
const extensionCondition = extensions => extensions.length ? `extension IN (${parameters(extensions)})` : '0';
const availableRoots = roots => [...new Set(roots.flatMap(root => root.canonical ? [foldPath(root.canonical)] : []))];
const countIndexedFiles = db => db.prepare("SELECT count(*) AS count FROM indexed_files WHERE status <> 'skipped'").get().count;

function fileMetadata(stat) {
  return [Number(stat.size), String(stat.mtimeNs), String(stat.ctimeNs), String(stat.dev), String(stat.ino)];
}

function sameMetadata(file, [size, mtime, ctime, dev, ino]) {
  return file && file.size_bytes === size && file.mtime_ns === mtime && file.ctime_ns === ctime
    && file.dev === dev && file.ino === ino;
}

function sameRevision(previous, current) {
  if (!previous || !current) return previous === current;
  return previous.id === current.id && previous.revision === current.revision;
}

function pruningCoverage(walk) {
  const roots = new Map();
  // The closest prefix decides coverage. A completed directory remains covered even if
  // its parent stopped early, and a depth-limited descendant still protects its own rows.
  for (const [prefixes, complete] of [[walk.completedPrefixes, true], [walk.truncatedPrefixes, false]]) {
    for (const { root, segments } of prefixes) {
      const key = foldPath(root);
      if (!roots.has(key)) roots.set(key, new Map());
      roots.get(key).set(foldPath(segments.join('/')), complete);
    }
  }
  return (root, path) => {
    const coverage = roots.get(root);
    if (!coverage) return 1;
    path = foldPath(path);
    let slash;
    while ((slash = path.lastIndexOf('/')) !== -1) {
      path = path.slice(0, slash);
      if (coverage.has(path)) return Number(coverage.get(path));
    }
    return Number(coverage.get('') ?? true);
  };
}

async function synchronize(db, indexPath, verifyIndex, store, options) {
  if (!store.configured) {
    if (db) {
      verifyIndex();
      db.exec('DELETE FROM indexed_files');
    }
    return emptyStats();
  }
  const { folderIndex, subpath = [], signal } = options;
  const roots = availableRoots(store.selectedRoots());
  const stats = emptyStats();
  const selected = availableRoots(store.selectedRoots(folderIndex));
  const extensions = normalizedExtensions(options.extensions);
  const allowedExtensions = extensions && new Set(extensions);
  const prefix = foldPath(subpath.join('/'));
  const scope = [selected.length ? `folder_root IN (${parameters(selected)})` : '0'];
  const scopeParameters = [...selected];
  if (prefix) {
    db.function('fold_project_path', { deterministic: true, directOnly: true }, foldPath);
    scope.push('substr(fold_project_path(rel_path), 1, length(?) + 1) = ? || \'/\'');
    scopeParameters.push(prefix, prefix);
  }
  if (extensions) {
    scope.push(extensionCondition(extensions));
    scopeParameters.push(...extensions);
  }
  db.exec(`CREATE TEMP TABLE seen_files (
    folder_root TEXT NOT NULL, rel_path TEXT NOT NULL, sha256 TEXT, file_id INTEGER, PRIMARY KEY (folder_root, rel_path)
  ) WITHOUT ROWID;
  CREATE TEMP TABLE prune_candidates (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL)`);
  db.prepare(`INSERT INTO prune_candidates SELECT id, revision FROM indexed_files WHERE ${scope.join(' AND ')}`)
    .run(...scopeParameters);

  const seen = db.prepare('INSERT OR REPLACE INTO seen_files VALUES (?, ?, ?, ?)');
  const findFile = db.prepare('SELECT * FROM indexed_files WHERE folder_root = ? AND rel_path = ?');
  const touchFile = db.prepare(`UPDATE indexed_files SET size_bytes = ?, mtime_ns = ?, ctime_ns = ?,
    dev = ?, ino = ?, revision = revision + 1, updated_utc = ? WHERE id = ?`);
  const deleteChunks = db.prepare('DELETE FROM indexed_chunks WHERE file_id = ?');
  const insertChunk = db.prepare('INSERT INTO indexed_chunks(file_id, chunk_index, location_json, content) VALUES (?, ?, ?, ?)');
  const saveContentBytes = db.prepare('UPDATE indexed_files SET content_bytes = ? WHERE id = ?');
  const saveFile = db.prepare(`
    INSERT INTO indexed_files(folder_root, rel_path, extension, kind, size_bytes, mtime_ns, ctime_ns, dev, ino,
      sha256, status, warning, updated_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(folder_root, rel_path) DO UPDATE SET size_bytes = excluded.size_bytes,
      mtime_ns = excluded.mtime_ns, ctime_ns = excluded.ctime_ns, dev = excluded.dev, ino = excluded.ino,
      sha256 = excluded.sha256, status = excluded.status,
      warning = excluded.warning,
      revision = revision + 1, updated_utc = excluded.updated_utc
    RETURNING id`);
  const cacheSize = db.prepare('SELECT count(*) AS count, coalesce(sum(content_bytes), 0) AS bytes FROM indexed_files');
  const inactiveEvictions = db.prepare(`SELECT f.id, f.content_bytes FROM indexed_files f WHERE NOT EXISTS (
      SELECT 1 FROM seen_files s WHERE s.folder_root = f.folder_root AND s.rel_path = f.rel_path
    ) ORDER BY f.updated_utc, f.id LIMIT 64`);
  const oldestEvictions = db.prepare('SELECT id, content_bytes FROM indexed_files ORDER BY updated_utc, id LIMIT 64');
  const deleteFile = db.prepare('DELETE FROM indexed_files WHERE id = ?');
  const enforceCacheLimits = () => {
    let { count, bytes } = cacheSize.get();
    let candidates = inactiveEvictions;
    while (count > indexedFileLimit || bytes > indexedContentLimit) {
      const files = candidates.all();
      if (!files.length) {
        candidates = oldestEvictions;
        continue;
      }
      for (const file of files) {
        deleteFile.run(file.id);
        stats.prunedFiles++;
        if (candidates === oldestEvictions) stats.partial = true;
        count--;
        bytes -= file.content_bytes;
        if (count <= indexedFileLimit && bytes <= indexedContentLimit) return;
      }
    }
  };
  const refreshAccess = db.prepare(`UPDATE indexed_files AS f SET updated_utc = max(f.updated_utc, ?)
    WHERE f.id IN (SELECT file_id FROM seen_files WHERE file_id IS NOT NULL)`);
  const work = createExtractionBudget(workLimit);
  const cachePaths = new Set(sidecars.map(suffix => foldPath(indexPath + suffix)));
  let deferred = false, writeConflict = false, cacheFiles = 0;

  const walk = await store.walk({ folderIndex, subpath, signal }, async (root, segments, stat) => {
    if (cachePaths.has(foldPath(join(root.canonical, ...segments)))) { cacheFiles++; return true; }
    const path = segments.join('/');
    const rootKey = foldPath(root.canonical);
    const { extension, kind, limit } = projectDocumentFormat(segments.at(-1));
    if (allowedExtensions && !allowedExtensions.has(extension)) return true;
    const mark = (status, sha256 = null, id = null) => {
      seen.run(rootKey, path, status === 'skipped' ? null : sha256, id);
      if (status === 'skipped') stats.skippedFiles++;
      if (status === 'partial') stats.partial = true;
      return true;
    };
    if (!kind) return mark('skipped');
    const previous = findFile.get(rootKey, path);
    if (sameMetadata(previous, fileMetadata(stat))) {
      stats.unchangedFiles++;
      return mark(previous.status, previous.sha256, previous.id);
    }

    let document, sha256 = null, status = 'skipped', warning = 'file_size_limit';
    if (stat.size <= limit) {
      if (deferred || stat.size > work.remaining) {
        deferred = true;
        return mark('skipped');
      }
      let bytes;
      try {
        ({ bytes, stat } = await store.read(root, segments, Math.min(limit, work.remaining)));
        signal?.throwIfAborted();
      } catch (error) {
        if (signal?.aborted) throw error;
        return mark('skipped');
      }
      sha256 = createHash('sha256').update(bytes).digest('hex');
      if (previous?.sha256 === sha256) {
        work.charge(bytes.length);
        verifyIndex();
        const touched = transaction(db, () => {
          if (!sameRevision(previous, findFile.get(rootKey, path))) return false;
          touchFile.run(...fileMetadata(stat), new Date().toISOString(), previous.id);
          return true;
        });
        if (!touched) {
          writeConflict = true;
          return mark('skipped');
        }
        stats.unchangedFiles++;
        return mark(previous.status, sha256, previous.id);
      }
      try {
        document = extractProjectDocument(kind, bytes, work);
        if (document.supported === false) {
          warning = document.reason;
        } else {
          const partial = document.partial || document.truncated || document.sheets?.some(sheet => sheet.truncated);
          status = partial ? 'partial' : 'indexed';
          warning = partial ? document.warning ?? 'document_text_truncated' : null;
        }
      } catch (error) {
        if (error instanceof ExtractionBudgetError) {
          deferred = true;
          return mark('skipped');
        }
        warning = 'document_decode_failed';
      }
    }
    verifyIndex();
    const id = transaction(db, () => {
      if (!sameRevision(previous, findFile.get(rootKey, path))) return undefined;
      const { id } = saveFile.get(rootKey, path, extension, kind, ...fileMetadata(stat), sha256,
        status, warning, new Date().toISOString());
      deleteChunks.run(id);
      let index = 0, contentBytes = 0;
      if (status !== 'skipped') {
        for (const chunk of documentChunks(kind, document)) {
          signal?.throwIfAborted();
          insertChunk.run(id, index++, JSON.stringify(chunk.location), chunk.content);
          contentBytes += Buffer.byteLength(chunk.content);
        }
      }
      saveContentBytes.run(contentBytes, id);
      mark(status, sha256, id);
      enforceCacheLimits();
      return id;
    });
    if (id === undefined) {
      writeConflict = true;
      return mark('skipped');
    }
    stats.updatedFiles++;
    return true;
  });

  signal?.throwIfAborted();
  verifyIndex();
  transaction(db, () => {
    stats.prunedFiles += Number(roots.length
      ? db.prepare(`DELETE FROM indexed_files WHERE folder_root NOT IN (${parameters(roots)})`).run(...roots).changes
      : db.prepare('DELETE FROM indexed_files').run().changes);
    if (!deferred && !writeConflict) {
      let coverage = '';
      if (walk.truncated) {
        db.function('project_path_covered', { directOnly: true }, pruningCoverage(walk));
        coverage = ' AND project_path_covered(f.folder_root, f.rel_path)';
      }
      stats.prunedFiles += Number(db.prepare(`DELETE FROM indexed_files WHERE id IN (
        SELECT f.id FROM prune_candidates p JOIN indexed_files f ON f.id = p.id AND f.revision = p.revision
        WHERE NOT EXISTS (SELECT 1 FROM seen_files s WHERE s.folder_root = f.folder_root AND s.rel_path = f.rel_path)${coverage}
      )`).run().changes);
    }
    refreshAccess.run(new Date().toISOString());
    enforceCacheLimits();
  });
  stats.indexedFiles = countIndexedFiles(db);
  stats.scannedFiles = walk.scannedFiles - cacheFiles;
  stats.skippedFiles += walk.skippedFiles;
  stats.partial ||= walk.truncated || deferred || writeConflict;
  return stats;
}

export async function syncProjectDocsIndex(store, options) {
  return await withIndex(store, options, (db, indexPath, verifyIndex) => synchronize(db, indexPath, verifyIndex, store, options));
}

function queryTokens(query) {
  return (query.match(/[\p{L}\p{N}_]+/gu) ?? [])
    .map(token => '"' + token.replaceAll('"', '""') + '"').join(' ');
}

function characterBoundary(text, offset) {
  const before = text.charCodeAt(offset - 1), after = text.charCodeAt(offset);
  return before >= 0xd800 && before <= 0xdbff && after >= 0xdc00 && after <= 0xdfff ? offset - 1 : offset;
}

function excerptAt(text, index) {
  const start = characterBoundary(text, Math.max(0, index - 80));
  const end = characterBoundary(text, Math.min(text.length, start + 300));
  return (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '');
}

function originalOffset(text, offset) {
  let original = 0, folded = 0;
  for (const character of text) {
    folded += character.toLowerCase().length;
    if (folded > offset) return original;
    original += character.length;
  }
  return original;
}

function* matchingLocations(chunk, term, caseSensitive) {
  const { sheet, page, startRow, endRow, startLine, endLine } = JSON.parse(chunk.location_json);
  const first = startRow ?? startLine, last = endRow ?? endLine;
  const lines = first === last ? [chunk.content] : chunk.content.split('\n');
  for (const [index, text] of lines.entries()) {
    const candidate = caseSensitive ? text : text.toLowerCase();
    const offset = candidate.indexOf(term);
    if (offset < 0) continue;
    const excerpt = excerptAt(text, candidate.length === text.length ? offset : originalOffset(text, offset));
    const line = first + index;
    const location = sheet !== undefined ? { sheet, row: line } : page === undefined ? { line } : { page, line };
    yield { location, snippet: excerpt, excerpt };
  }
}

async function findMatches(db, roots, options) {
  const { query, maxMatches = 30, caseSensitive = false, signal, literalScanByteLimit = candidateBytes } = options;
  const scanByteLimit = Math.min(literalScanByteLimit, candidateBytes);
  const term = caseSensitive ? query : query.toLowerCase();
  const tokens = queryTokens(query);
  const extensions = normalizedExtensions(options.extensions);
  const scope = `JOIN indexed_files f ON f.id = c.file_id
    JOIN seen_files s ON s.folder_root = f.folder_root AND s.rel_path = f.rel_path AND s.sha256 = f.sha256`;
  const filter = extensions ? ` AND ${extensionCondition(extensions)}` : '';
  const chunkById = db.prepare(`SELECT c.file_id, c.content, c.location_json, f.folder_root, f.rel_path, f.kind
    FROM indexed_chunks c JOIN indexed_files f ON f.id = c.file_id WHERE c.id = ?`);
  const matches = [];
  const checked = new Set();
  const reported = new Set();
  let truncated = false, partial = false;
  let queryMode = tokens ? 'fts5' : 'scan';

  function collectChunk(chunk) {
    for (const location of matchingLocations(chunk, term, caseSensitive)) {
      const key = chunk.file_id + ':' + JSON.stringify(location.location);
      if (reported.has(key)) continue;
      reported.add(key);
      for (const folderIndex of roots.get(chunk.folder_root)) {
        if (matches.length === maxMatches) { truncated = true; return; }
        matches.push({ folderIndex, path: chunk.rel_path, kind: chunk.kind, ...location });
      }
    }
  }

  function collectRanked(rows) {
    let bytes = 0, scanned = 0;
    for (const { id } of rows) {
      signal?.throwIfAborted();
      if (checked.has(id)) continue;
      if (++scanned > candidateLimit) { partial = true; break; }
      const chunk = chunkById.get(id);
      bytes += Buffer.byteLength(chunk.content);
      if (bytes > candidateBytes) { partial = true; break; }
      checked.add(id);
      collectChunk(chunk);
      if (truncated) break;
    }
    return scanned;
  }

  if (tokens) {
    const ranked = db.prepare(`WITH candidates AS MATERIALIZED (
      SELECT c.id, bm25(chunks_fts) AS rank FROM chunks_fts JOIN indexed_chunks c ON c.id = chunks_fts.rowid
      ${scope} WHERE chunks_fts MATCH ?${filter} LIMIT ${ftsCandidateLimit}
    ) SELECT id FROM candidates ORDER BY rank, id`);
    if (collectRanked(ranked.iterate(tokens, ...(extensions ?? []))) === ftsCandidateLimit) {
      if (matches.length < maxMatches) partial = true;
      else truncated = true;
    }
  }
  if (!truncated) {
    const rankedMatches = matches.length;
    const scan = db.prepare(`SELECT c.id, octet_length(c.content) AS size FROM indexed_chunks c ${scope}
      WHERE c.id > ?${filter} ORDER BY c.id LIMIT ${scanBatchSize}`);
    let lastId = 0, bytes = 0, scanned = 0, scanPartial = false;
    while (!scanPartial && !truncated) {
      signal?.throwIfAborted();
      let batchSize = 0;
      for (const { id, size } of scan.iterate(lastId, ...(extensions ?? []))) {
        lastId = id;
        batchSize++;
        // Charge every candidate before loading content, including FTS hits already checked.
        bytes += size;
        if (bytes > scanByteLimit) { scanPartial = true; break; }
        scanPartial = ++scanned >= candidateLimit || bytes >= scanByteLimit;
        if (!checked.has(id)) collectChunk(chunkById.get(id));
        if (scanPartial || truncated) break;
      }
      if (batchSize < scanBatchSize) break;
      if (!scanPartial && !truncated) {
        await new Promise(resolve => setImmediate(resolve));
        signal?.throwIfAborted();
      }
    }
    partial ||= scanPartial;
    if (tokens && (!rankedMatches || matches.length > rankedMatches)) queryMode = 'fts5+scan';
  }
  return { matches, truncated, partial, queryMode };
}

export async function searchProjectDocsIndex(store, options) {
  return await withIndex(store, options, async (db, indexPath, verifyIndex) => {
    const { indexedFiles, unchangedFiles, updatedFiles, prunedFiles, scannedFiles, skippedFiles, partial } =
      await synchronize(db, indexPath, verifyIndex, store, options);
    const roots = new Map();
    if (store.configured) {
      for (const root of store.selectedRoots(options.folderIndex)) {
        if (!root.canonical) continue;
        const key = foldPath(root.canonical);
        if (!roots.has(key)) roots.set(key, []);
        roots.get(key).push(root.folder.index);
      }
    }
    if (roots.size) verifyIndex();
    const result = roots.size
      ? await asyncTransaction(db, () => findMatches(db, roots, options), 'DEFERRED')
      : { matches: [], truncated: false, partial: false, queryMode: queryTokens(options.query) ? 'fts5' : 'scan' };
    return {
      configured: store.configured, query: options.query, matches: result.matches, scannedFiles, skippedFiles,
      truncated: partial || result.partial || result.truncated, partial: partial || result.partial,
      evidenceLabel: 'project_document',
      index: { engine: 'sqlite-fts5', indexedFiles, unchangedFiles, updatedFiles, prunedFiles, queryMode: result.queryMode },
    };
  });
}
