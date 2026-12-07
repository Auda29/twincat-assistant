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
const candidateLimit = 100000;
const candidateBytes = 64 * MiB;
const schemaVersion = 1;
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
    sha256 TEXT,
    status TEXT NOT NULL,
    warning TEXT,
    updated_utc TEXT NOT NULL,
    UNIQUE (folder_root, rel_path)
  )`,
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
  // READONLY, IOERR, CORRUPT, CANTOPEN, NOTADB, including extended result codes.
  return [8, 10, 11, 14, 26].includes(error.errcode & 255);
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
          db.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;'
            + ' PRAGMA temp_store = MEMORY; PRAGMA trusted_schema = OFF');
          if (db.prepare('PRAGMA journal_mode = DELETE').get().journal_mode !== 'delete')
            throw new ProjectDocsError('Project documentation index journal mode is unavailable');
          initialize(db);
          return await run(db, indexPath);
        } finally {
          db.close();
        }
      } catch (error) {
        if (attempt || !database || !recoverable(error) || signal?.aborted) throw error;
        const current = inspectIndex(indexPath);
        if (current.directory?.dev === directory.dev && current.directory.ino === directory.ino
          && current.database?.dev === database.dev && current.database.ino === database.ino) {
          for (const { path } of current.files.toReversed()) unlinkSync(path);
        }
      }
    }
  } catch (error) {
    if (error instanceof ProjectDocsError || signal?.aborted) throw error;
    throw new ProjectDocsError('Project documentation index is unavailable');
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
    const length = Buffer.byteLength(text) + 1;
    // Keep embedded newlines inside their original PDF line, and keep row gaps outside chunks.
    const single = text.includes('\n');
    if (parts.length && (parts.length >= chunkLines || bytes + length > chunkBytes || position !== last + 1 || single)) {
      yield chunk();
      parts = [];
      bytes = 0;
    }
    if (single) {
      yield { location: { ...location, ['start' + positionKey]: position, ['end' + positionKey]: position }, content: text };
      continue;
    }
    if (!parts.length) first = position;
    last = position;
    parts.push(text);
    bytes += length;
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
const normalizedExtensions = extensions => new Set(extensions?.map(value => '.' + value.replace(/^\./, '').toLowerCase()));
const availableRoots = roots => [...new Set(roots.flatMap(root => root.canonical ? [foldPath(root.canonical)] : []))];
const countIndexedFiles = db => db.prepare("SELECT count(*) AS count FROM indexed_files WHERE status <> 'skipped'").get().count;

function sameRevision(previous, current) {
  if (!previous || !current) return previous === current;
  return previous.id === current.id && previous.updated_utc === current.updated_utc
    && previous.mtime_ns === current.mtime_ns && previous.sha256 === current.sha256;
}

async function synchronize(db, indexPath, store, options) {
  if (!store.configured) {
    db?.exec('DELETE FROM indexed_files');
    return emptyStats();
  }
  const { folderIndex, subpath = [], signal } = options;
  const roots = availableRoots(store.selectedRoots());
  const stats = emptyStats();
  stats.prunedFiles = Number(roots.length
    ? db.prepare(`DELETE FROM indexed_files WHERE folder_root NOT IN (${parameters(roots)})`).run(...roots).changes
    : db.prepare('DELETE FROM indexed_files').run().changes);
  const selected = availableRoots(store.selectedRoots(folderIndex));
  if (!selected.length) return { ...stats, indexedFiles: countIndexedFiles(db) };
  const extensions = normalizedExtensions(options.extensions);
  const inExtensions = extension => !extensions.size || extensions.has(extension);
  const prefix = foldPath(subpath.join('/'));
  const scope = [`folder_root IN (${parameters(selected)})`];
  if (prefix) {
    db.function('fold_project_path', { deterministic: true, directOnly: true }, foldPath);
    scope.push('substr(fold_project_path(rel_path), 1, length(?) + 1) = ? || \'/\'');
  }
  db.exec(`CREATE TEMP TABLE seen_files (
    folder_root TEXT NOT NULL, rel_path TEXT NOT NULL, sha256 TEXT, PRIMARY KEY (folder_root, rel_path)
  ) WITHOUT ROWID;
  CREATE TEMP TABLE prune_candidates (id INTEGER PRIMARY KEY, updated_utc TEXT NOT NULL)`);
  db.prepare(`INSERT INTO prune_candidates SELECT id, updated_utc FROM indexed_files WHERE ${scope.join(' AND ')}`)
    .run(...selected, ...(prefix ? [prefix, prefix] : []));

  const seen = db.prepare('INSERT OR REPLACE INTO seen_files VALUES (?, ?, ?)');
  const findFile = db.prepare('SELECT * FROM indexed_files WHERE folder_root = ? AND rel_path = ?');
  const touchFile = db.prepare(`UPDATE indexed_files SET mtime_ns = ?, updated_utc = ?
    WHERE id = ? AND mtime_ns = ? AND sha256 = ? AND updated_utc = ?`);
  const deleteChunks = db.prepare('DELETE FROM indexed_chunks WHERE file_id = ?');
  const insertChunk = db.prepare('INSERT INTO indexed_chunks(file_id, chunk_index, location_json, content) VALUES (?, ?, ?, ?)');
  const saveFile = db.prepare(`
    INSERT INTO indexed_files(folder_root, rel_path, extension, kind, size_bytes, mtime_ns, sha256, status, warning, updated_utc)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(folder_root, rel_path) DO UPDATE SET size_bytes = excluded.size_bytes,
      mtime_ns = excluded.mtime_ns, sha256 = excluded.sha256, status = excluded.status,
      warning = excluded.warning, updated_utc = excluded.updated_utc
    RETURNING id`);
  const work = createExtractionBudget(workLimit);
  const cachePaths = new Set(sidecars.map(suffix => foldPath(indexPath + suffix)));
  let deferred = false, writeConflict = false, cacheFiles = 0;

  const walk = await store.walk({ folderIndex, subpath, signal }, async (root, segments, stat) => {
    if (cachePaths.has(foldPath(join(root.canonical, ...segments)))) { cacheFiles++; return true; }
    const path = segments.join('/');
    const rootKey = foldPath(root.canonical);
    const { extension, kind, limit } = projectDocumentFormat(segments.at(-1));
    const inScope = inExtensions(extension);
    const mark = (status, sha256 = null) => {
      seen.run(rootKey, path, status === 'skipped' ? null : sha256);
      if (inScope && status === 'skipped') stats.skippedFiles++;
      if (inScope && status === 'partial') stats.partial = true;
      return true;
    };
    if (!kind) return mark('skipped');
    const previous = findFile.get(rootKey, path);
    if (previous?.size_bytes === Number(stat.size) && previous.mtime_ns === String(stat.mtimeNs)) {
      stats.unchangedFiles++;
      return mark(previous.status, previous.sha256);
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
        const result = touchFile.run(String(stat.mtimeNs), new Date().toISOString(), previous.id,
          previous.mtime_ns, sha256, previous.updated_utc);
        if (!result.changes) {
          writeConflict = true;
          return mark('skipped');
        }
        stats.unchangedFiles++;
        return mark(previous.status, sha256);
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
    const saved = transaction(db, () => {
      if (!sameRevision(previous, findFile.get(rootKey, path))) return false;
      const { id } = saveFile.get(rootKey, path, extension, kind, Number(stat.size), String(stat.mtimeNs), sha256,
        status, warning, new Date().toISOString());
      deleteChunks.run(id);
      if (status !== 'skipped') {
        let index = 0;
        for (const chunk of documentChunks(kind, document)) {
          signal?.throwIfAborted();
          insertChunk.run(id, index++, JSON.stringify(chunk.location), chunk.content);
        }
      }
      return true;
    });
    if (!saved) {
      writeConflict = true;
      return mark('skipped');
    }
    stats.updatedFiles++;
    return mark(status, sha256);
  });

  if (!walk.truncated && !deferred && !writeConflict) {
    stats.prunedFiles += Number(db.prepare(`DELETE FROM indexed_files AS f
      WHERE EXISTS (SELECT 1 FROM prune_candidates p WHERE p.id = f.id AND p.updated_utc = f.updated_utc)
        AND NOT EXISTS (SELECT 1 FROM seen_files s WHERE s.folder_root = f.folder_root AND s.rel_path = f.rel_path)`).run().changes);
  }
  stats.indexedFiles = countIndexedFiles(db);
  stats.scannedFiles = walk.scannedFiles - cacheFiles;
  stats.skippedFiles += walk.skippedFiles;
  stats.partial ||= walk.truncated || deferred || writeConflict;
  return stats;
}

export async function syncProjectDocsIndex(store, options) {
  return await withIndex(store, options, (db, indexPath) => synchronize(db, indexPath, store, options));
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

function findMatches(db, roots, options) {
  const { query, maxMatches = 30, caseSensitive = false, signal } = options;
  const term = caseSensitive ? query : query.toLowerCase();
  const tokens = queryTokens(query);
  const extensions = [...normalizedExtensions(options.extensions)];
  const scope = `JOIN indexed_files f ON f.id = c.file_id
    JOIN seen_files s ON s.folder_root = f.folder_root AND s.rel_path = f.rel_path AND s.sha256 = f.sha256`;
  const filter = extensions.length ? ` AND f.extension IN (${parameters(extensions)})` : '';
  const chunkById = db.prepare(`SELECT c.content, c.location_json, f.folder_root, f.rel_path, f.kind
    FROM indexed_chunks c JOIN indexed_files f ON f.id = c.file_id WHERE c.id = ?`);
  const matches = [];
  const checked = new Set();
  let truncated = false, partial = false;
  let queryMode = tokens ? 'fts5' : 'scan';

  function collect(rows) {
    let bytes = 0, scanned = 0;
    for (const { id } of rows) {
      signal?.throwIfAborted();
      if (++scanned > candidateLimit) { partial = true; break; }
      if (checked.has(id)) continue;
      const chunk = chunkById.get(id);
      bytes += Buffer.byteLength(chunk.content);
      if (bytes > candidateBytes) { partial = true; break; }
      checked.add(id);
      for (const location of matchingLocations(chunk, term, caseSensitive)) {
        for (const folderIndex of roots.get(chunk.folder_root)) {
          if (matches.length === maxMatches) { truncated = true; return; }
          matches.push({ folderIndex, path: chunk.rel_path, kind: chunk.kind, ...location });
        }
      }
    }
  }

  if (tokens) {
    const ranked = db.prepare(`SELECT c.id FROM chunks_fts JOIN indexed_chunks c ON c.id = chunks_fts.rowid
      ${scope} WHERE chunks_fts MATCH ?${filter} ORDER BY bm25(chunks_fts), c.id LIMIT ${candidateLimit + 1}`);
    collect(ranked.iterate(tokens, ...extensions));
  }
  if (!truncated) {
    if (tokens) queryMode = 'fts5+scan';
    const scan = db.prepare(`SELECT c.id FROM indexed_chunks c ${scope}
      WHERE 1${filter} ORDER BY c.id LIMIT ${candidateLimit + 1}`);
    collect(scan.iterate(...extensions));
  }
  return { matches, truncated, partial, queryMode };
}

export async function searchProjectDocsIndex(store, options) {
  return await withIndex(store, options, async (db, indexPath) => {
    const { indexedFiles, unchangedFiles, updatedFiles, prunedFiles, scannedFiles, skippedFiles, partial } =
      await synchronize(db, indexPath, store, options);
    const roots = new Map();
    if (store.configured) {
      for (const root of store.selectedRoots(options.folderIndex)) {
        if (!root.canonical) continue;
        const key = foldPath(root.canonical);
        if (!roots.has(key)) roots.set(key, []);
        roots.get(key).push(root.folder.index);
      }
    }
    const result = roots.size
      ? transaction(db, () => findMatches(db, roots, options), 'DEFERRED')
      : { matches: [], truncated: false, partial: false, queryMode: queryTokens(options.query) ? 'fts5' : 'scan' };
    return {
      configured: store.configured, query: options.query, matches: result.matches, scannedFiles, skippedFiles,
      truncated: partial || result.partial || result.truncated, partial: partial || result.partial,
      evidenceLabel: 'project_document',
      index: { engine: 'sqlite-fts5', indexedFiles, unchangedFiles, updatedFiles, prunedFiles, queryMode: result.queryMode },
    };
  });
}
