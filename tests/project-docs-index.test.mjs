import assert from 'node:assert/strict';
import { link, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { searchProjectDocsIndex, syncProjectDocsIndex } from '../src/project-docs-index.mjs';
import { openProjectDocsStore, ProjectDocsError } from '../src/project-docs-store.mjs';
import { largeDocx, textPdf, word, workbook, zip } from './fixtures/project-docs.mjs';

async function workspace(t) {
  const project = await mkdtemp(join(tmpdir(), 'tc-project-index-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const configPath = join(project, 'project-docs.json');
  const indexPath = join(project, 'project-docs-index.sqlite');
  const root = join(project, 'documents');
  await mkdir(root);
  const configure = (folders = [root], exclusions = []) => writeFile(configPath, JSON.stringify({ version: 1, folders, exclusions }));
  const open = () => openProjectDocsStore(configPath);
  const search = async (query, options = {}, store) =>
    searchProjectDocsIndex(store ?? await open(), { configPath, query, ...options });
  return { project, root, configPath, indexPath, configure, open, search };
}

function inspect(indexPath, run, readOnly = true) {
  const db = new DatabaseSync(indexPath, { readOnly });
  try { return run(db); }
  finally { db.close(); }
}

const paths = result => result.matches.map(hit => hit.path).sort();

test('search creates a versioned per-project FTS5 index, ranks by BM25 and releases the file', async t => {
  const { project, root, indexPath, configPath, configure, open, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'a-general.txt'), 'interlock ' + 'instructions '.repeat(500));
  await writeFile(join(root, 'z-relevant.st'), 'interlock interlock interlock');
  const result = await search('interlock', { maxMatches: 1 });
  assert.deepEqual(paths(result), ['z-relevant.st']);
  assert.equal(result.evidenceLabel, 'project_document');
  assert.equal(result.truncated, true);
  assert.deepEqual(result.index, {
    engine: 'sqlite-fts5', indexedFiles: 2, unchangedFiles: 0, updatedFiles: 2, prunedFiles: 0, queryMode: 'fts5',
  });
  assert.equal((await readFile(indexPath)).subarray(0, 16).toString(), 'SQLite format 3\0');
  inspect(indexPath, db => {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 3);
    assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'delete');
    assert.equal(db.prepare("SELECT count(*) AS count FROM chunks_fts WHERE chunks_fts MATCH 'interlock'").get().count, 2);
  });
  const moved = join(project, 'saved-index.sqlite');
  await rename(indexPath, moved);
  const stats = await syncProjectDocsIndex(await open(), { configPath, indexPath: moved });
  assert.deepEqual([stats.updatedFiles, stats.unchangedFiles], [0, 2]);
  await rename(moved, indexPath);
});

test('incremental searches read only changed files and keep chunks on a hash-identical touch', async t => {
  const { root, indexPath, configure, open, search } = await workspace(t);
  await configure();
  const changed = join(root, 'changing.st');
  await writeFile(changed, 'Previous interlock');
  await writeFile(join(root, 'steady.txt'), 'Stable interlock');
  const reads = [];
  const instrumented = async (query, options) => {
    const store = await open();
    return search(query, options, { ...store, read(root, segments, limit) {
      reads.push(segments.join('/'));
      return store.read(root, segments, limit);
    } });
  };
  await instrumented('interlock');
  assert.deepEqual(reads.sort(), ['changing.st', 'steady.txt']);
  reads.length = 0;
  const repeat = await instrumented('interlock');
  assert.deepEqual([repeat.index.updatedFiles, repeat.index.unchangedFiles, reads.length], [0, 2, 0]);

  await writeFile(changed, 'Current interlock with updated instructions');
  const updated = await instrumented('Current');
  assert.deepEqual([updated.index.updatedFiles, updated.index.unchangedFiles, reads], [1, 1, ['changing.st']]);
  assert.deepEqual(paths(await search('Previous')), []);
  const row = () => inspect(indexPath, db => db.prepare(`SELECT f.sha256, f.mtime_ns, f.ctime_ns, c.id, c.content
    FROM indexed_files f JOIN indexed_chunks c ON c.file_id = f.id WHERE f.rel_path = 'changing.st'`).get());
  const before = row();
  reads.length = 0;
  const future = new Date(Date.now() + 60000);
  await utimes(changed, future, future);
  const touched = await instrumented('Current');
  const after = row();
  assert.notEqual(after.mtime_ns, before.mtime_ns);
  assert.notEqual(after.ctime_ns, before.ctime_ns);
  assert.deepEqual({ ...after, mtime_ns: before.mtime_ns, ctime_ns: before.ctime_ns }, { ...before });
  assert.deepEqual([touched.index.updatedFiles, touched.index.unchangedFiles, reads], [0, 2, ['changing.st']]);
});

test('a same-size replacement with the same mtime is rehashed before serving cached hits', async t => {
  const { root, project, indexPath, configure, search } = await workspace(t);
  await configure();
  const file = join(root, 'program.st');
  const replacement = join(project, 'replacement.st');
  const time = new Date('2025-01-02T03:04:05.000Z');
  await writeFile(file, 'first');
  await utimes(file, time, time);
  const before = await lstat(file, { bigint: true });
  assert.deepEqual(paths(await search('first')), ['program.st']);
  await writeFile(replacement, 'other');
  await utimes(replacement, time, time);
  await rename(replacement, file);
  const after = await lstat(file, { bigint: true });
  assert.equal(after.size, before.size);
  assert.equal(after.mtimeNs, before.mtimeNs);
  assert.notEqual(after.ino, before.ino);
  assert.deepEqual(paths(await search('other')), ['program.st']);
  assert.deepEqual(paths(await search('first')), []);
  inspect(indexPath, db => {
    const row = db.prepare('SELECT dev, ino, ctime_ns FROM indexed_files').get();
    assert.deepEqual({ ...row }, { dev: String(after.dev), ino: String(after.ino), ctime_ns: String(after.ctimeNs) });
  });
});

test('failed decoding stores a reusable tombstone and a repaired document becomes searchable', async t => {
  const { root, indexPath, configure, open, search } = await workspace(t);
  await configure();
  const file = join(root, 'broken.st');
  await writeFile(file, Buffer.from([0, 1, 2]));
  const initial = await search('ready');
  assert.deepEqual([initial.skippedFiles, initial.index.updatedFiles, initial.index.indexedFiles], [1, 1, 0]);
  inspect(indexPath, db => {
    const row = db.prepare('SELECT sha256, status, warning FROM indexed_files').get();
    assert.equal(row.status, 'skipped');
    assert.equal(row.warning, 'document_decode_failed');
    assert.match(row.sha256, /^[0-9a-f]{64}$/);
    assert.equal(db.prepare('SELECT count(*) AS count FROM indexed_chunks').get().count, 0);
  });
  const store = await open();
  let reads = 0;
  const next = await search('ready', {}, { ...store, read(...args) { reads++; return store.read(...args); } });
  assert.deepEqual([next.skippedFiles, next.index.updatedFiles, next.index.unchangedFiles, reads], [1, 0, 1, 0]);
  await writeFile(file, 'ready');
  assert.deepEqual(paths(await search('ready')), ['broken.st']);
});

test('deletions, exclusions and removed roots prune the FTS index after folder reorder and replacement', async t => {
  const { project, root, indexPath, configure, search } = await workspace(t);
  const second = join(project, 'other');
  const replacement = join(project, 'replacement');
  await mkdir(second);
  await mkdir(replacement);
  await writeFile(join(root, 'common.txt'), 'needle original');
  await writeFile(join(root, 'gone.txt'), 'needle deleted');
  await writeFile(join(root, 'hidden.txt'), 'needle excluded');
  await writeFile(join(second, 'common.txt'), 'needle second');
  await writeFile(join(replacement, 'common.txt'), 'replacement without the original content');
  await configure([root, second]);
  assert.equal((await search('needle')).matches.length, 4);

  await configure([second, root]);
  const reordered = await search('needle second', { folderIndex: 0 });
  assert.deepEqual(reordered.matches.map(hit => [hit.folderIndex, hit.path]), [[0, 'common.txt']]);
  assert.equal(reordered.index.updatedFiles, 0);
  await rm(join(root, 'gone.txt'));
  await configure([root, second], ['hidden.txt']);
  const pruned = await search('needle', { folderIndex: 0 });
  assert.deepEqual(paths(pruned), ['common.txt']);
  assert.equal(pruned.index.prunedFiles, 2);

  await configure([replacement, second]);
  const swapped = await search('needle', { folderIndex: 0 });
  assert.deepEqual(paths(swapped), []);
  assert.equal(swapped.index.prunedFiles, 1);
  assert.deepEqual(paths(await search('replacement', { folderIndex: 0 })), ['common.txt']);
  await configure([replacement]);
  const removed = await search('needle');
  assert.deepEqual(paths(removed), []);
  assert.equal(removed.index.prunedFiles, 1);
  inspect(indexPath, db => {
    assert.equal(db.prepare("SELECT count(*) AS count FROM chunks_fts WHERE chunks_fts MATCH 'needle'").get().count, 0);
  });
});

test('substring and punctuation searches treat FTS syntax as literal text and deduplicate matches', async t => {
  const { root, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'program.st'), 'GVL_IO.bStart := TRUE;\nA-B:C\n"quoted"\nfoo OR bar NOT baz\nNEAR(x)*\ntart tart');
  await writeFile(join(root, 'decoy.txt'), 'GVL IO bStart\nA B C\nquoted\nfoo bar baz\nNEAR x');
  const queries = new Map([
    ['GVL_IO.bStart', 1], ['A-B:C', 2], ['"quoted"', 3], ['foo OR bar NOT baz', 4], ['NEAR(x)*', 5], [':=', 1],
  ]);
  for (const [query, line] of queries) {
    const result = await search(query);
    assert.deepEqual(paths(result), ['program.st'], query);
    assert.deepEqual(result.matches[0].location, { line }, query);
    assert.ok(result.matches[0].excerpt.includes(query));
    assert.equal(result.matches[0].snippet, result.matches[0].excerpt);
  }
  assert.equal((await search(':=')).index.queryMode, 'scan');
  const word = await search('tart', { extensions: ['st'] });
  assert.equal(word.index.queryMode, 'fts5');
  assert.deepEqual(word.matches.map(hit => hit.location.line), [1, 6]);
  const substring = await search('Sta', { extensions: ['st'] });
  assert.equal(substring.index.queryMode, 'fts5+scan');
  assert.deepEqual(substring.matches.map(hit => hit.location.line), [1]);
});

test('literal search keeps mid-word matches after ranked whole-token matches', async t => {
  const { root, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'b.st'), 'bStart uplinK redAlİ bKÜ');
  await writeFile(join(root, 'a.st'), 'start link ali kü');
  for (const query of ['start', 'link', 'ali', 'kü']) {
    const result = await search(query);
    assert.deepEqual(result.matches.map(hit => hit.path), ['a.st', 'b.st']);
    assert.equal(result.index.queryMode, 'fts5+scan');
    assert.equal(result.truncated, false);
  }
  assert.deepEqual(paths(await search('start', { caseSensitive: true })), ['a.st']);
  const bounded = await search('start', { maxMatches: 1 });
  assert.deepEqual(paths(bounded), ['a.st']);
  assert.equal(bounded.truncated, true);
});

test('FTS materializes bounded candidates before ranking and signals incomplete literal results', async t => {
  const { root, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'many.st'), 'Needle\n' + 'needle\n'.repeat(32 * 4001 - 1));
  const prepare = DatabaseSync.prototype.prepare;
  const plans = [];
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    if (sql.includes('bm25(chunks_fts)')) {
      assert.match(sql, /LIMIT 4000\s*\) SELECT id FROM candidates ORDER BY rank, id/);
      plans.push(prepare.call(this, 'EXPLAIN QUERY PLAN ' + sql).all('"Needle"').map(row => row.detail));
    }
    return prepare.call(this, sql);
  });
  const result = await search('Needle', { caseSensitive: true, maxMatches: 2 });
  assert.deepEqual(result.matches.map(hit => hit.location), [{ line: 1 }]);
  assert.deepEqual([result.index.queryMode, result.partial, result.truncated], ['fts5', true, true]);
  assert.equal(plans.length, 1);
  const [plan] = plans;
  assert.match(plan[0], /MATERIALIZE candidates/);
  const scan = plan.findIndex(detail => detail.includes('SCAN candidates'));
  assert.ok(scan > 0);
  assert.match(plan[scan + 1], /USE TEMP B-TREE FOR ORDER BY/);
});

test('literal fallback charges nonmatching chunk bytes and checks cancellation between batches', async t => {
  const { root, configure, indexPath, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'many.st'), ('é'.repeat(31) + '\n').repeat(32 * 300));
  await search('missing');
  const { bytes, count } = inspect(indexPath, db => db.prepare(`SELECT sum(octet_length(content)) AS bytes, count(*) AS count
    FROM (SELECT content FROM indexed_chunks ORDER BY id LIMIT 260)`).get());
  assert.equal(count, 260);

  const prepare = DatabaseSync.prototype.prepare;
  const batchStarts = [];
  const controller = new AbortController();
  let cancelAfterBatch = false, readTransactionOpen = false, examined = 0;
  t.mock.method(DatabaseSync.prototype, 'prepare', function (sql) {
    const db = this;
    const statement = prepare.call(this, sql);
    if (!sql.includes('octet_length(c.content)')) return statement;
    assert.match(sql, /WHERE c\.id > \?.* ORDER BY c\.id LIMIT 256/);
    return { *iterate(...args) {
      batchStarts.push(args[0]);
      for (const row of statement.iterate(...args)) {
        examined++;
        yield row;
      }
      if (cancelAfterBatch) setImmediate(() => {
        readTransactionOpen = db.isTransaction;
        controller.abort();
      });
    } };
  });

  const result = await search('missing', { literalScanByteLimit: bytes });
  assert.deepEqual([result.matches.length, result.partial, result.truncated], [0, true, true]);
  assert.deepEqual(batchStarts, [0, 256]);
  assert.equal(examined, 260);

  batchStarts.length = 0;
  examined = 0;
  cancelAfterBatch = true;
  await assert.rejects(search('missing', { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(readTransactionOpen, true);
  assert.deepEqual(batchStarts, [0]);
  assert.equal(examined, 256);
});

test('indexed chunks preserve exact ST and DOCX lines, sparse worksheet rows and PDF pages', async t => {
  const { root, indexPath, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'program.st'), 'Line\n'.repeat(32) + '\n' + 'x'.repeat(500) + ' ready ' + 'y'.repeat(500));
  await writeFile(join(root, 'procedure.docx'), zip([['word/document.xml', word]]));
  await writeFile(join(root, 'signals.xlsx'), workbook());
  await writeFile(join(root, 'manual.pdf'), textPdf());
  const cases = [
    ['ready', 'program.st', { line: 34 }],
    ['Tür zu', 'procedure.docx', { line: 4 }],
    ['Eingang ä', 'signals.xlsx', { sheet: 'Eingänge', row: 8 }],
    ['Motorfreigabe', 'signals.xlsx', { sheet: 'Ausgänge & Status', row: 3 }],
    ['Prüfung ÄÖÜß', 'manual.pdf', { page: 2, line: 1 }],
    ['Erste Seite', 'manual.pdf', { page: 1, line: 2 }],
  ];
  for (const [query, path, location] of cases) {
    const result = await search(query);
    assert.deepEqual(paths(result), [path]);
    assert.deepEqual(result.matches[0].location, location);
    assert.ok(result.matches[0].excerpt.length <= 302);
  }
  inspect(indexPath, db => {
    const provenance = kind => db.prepare(`SELECT c.location_json FROM indexed_chunks c JOIN indexed_files f
      ON f.id = c.file_id WHERE f.kind = ? ORDER BY c.chunk_index`).all(kind).map(row => JSON.parse(row.location_json));
    assert.deepEqual(provenance('text'), [{ startLine: 1, endLine: 32 }, { startLine: 34, endLine: 34 }]);
    assert.deepEqual(provenance('docx'), [{ startLine: 1, endLine: 5 }]);
    assert.deepEqual(provenance('xlsx'), [
      { sheet: 'Eingänge', startRow: 7, endRow: 8 }, { sheet: 'Ausgänge & Status', startRow: 3, endRow: 3 },
    ]);
    assert.deepEqual(provenance('pdf').map(({ page, startLine }) => ({ page, startLine })), [
      { page: 1, startLine: 1 }, { page: 2, startLine: 1 },
    ]);
  });
});

test('long lines split at UTF-8 limits with safe overlap and a single exact citation', async t => {
  const { root, indexPath, configure, search } = await workspace(t);
  await configure();
  const overlapTerm = 'overlap-only';
  const crossingTerm = 'crossing boundary';
  const prefix = '😀'.repeat(8160) + ' ' + overlapTerm + ' ' + ' '.repeat(103) + 'crossing ';
  assert.ok(Buffer.byteLength(prefix) < 32768);
  assert.ok(Buffer.byteLength(prefix + 'boundary') > 32768);
  const line = prefix + 'boundary' + ' 😀'.repeat(9000);
  assert.ok(Buffer.byteLength(line) > 65536);
  await writeFile(join(root, 'long.st'), 'header\n' + line + '\nend');
  for (const query of [crossingTerm, overlapTerm]) {
    const result = await search(query, { maxMatches: 1 });
    assert.deepEqual(result.matches.map(hit => hit.location), [{ line: 2 }]);
    assert.ok(result.matches[0].excerpt.includes(query));
    assert.equal(result.truncated, false);
  }
  inspect(indexPath, db => {
    const chunks = db.prepare('SELECT content, location_json FROM indexed_chunks ORDER BY chunk_index').all();
    assert.ok(chunks.every(({ content }) => Buffer.byteLength(content) <= 32768));
    const segments = chunks.filter(({ location_json }) => JSON.parse(location_json).startLine === 2);
    assert.ok(segments.length >= 3);
    assert.equal(segments.filter(({ content }) => content.includes(overlapTerm)).length, 2);
    assert.equal(segments[0].content.includes(crossingTerm), false);
    for (const [index, { content, location_json }] of segments.entries()) {
      const { startCharOffset, endLine } = JSON.parse(location_json);
      assert.equal(endLine, 2);
      assert.ok(content.isWellFormed());
      assert.equal(line.slice(startCharOffset, startCharOffset + content.length), content);
      if (index) {
        const previous = segments[index - 1];
        const end = JSON.parse(previous.location_json).startCharOffset + previous.content.length;
        assert.ok([...line.slice(startCharOffset, end)].length >= 256);
      }
    }
  });
});
test('scoped pruning respects folder and subpath boundaries, literal case and extension filters', async t => {
  const { root, project, indexPath, configure, search } = await workspace(t);
  const other = join(project, 'other');
  for (const folder of [join(root, 'docs'), join(root, 'docs2'), join(other, 'docs')]) await mkdir(folder, { recursive: true });
  await configure([root, other]);
  await writeFile(join(root, 'docs', 'upper.st'), 'Ready');
  await writeFile(join(root, 'docs', 'lower.txt'), 'ready');
  await writeFile(join(root, 'docs', 'gone.txt'), 'Ready');
  await writeFile(join(root, 'docs2', 'sibling.txt'), 'Ready');
  await writeFile(join(other, 'docs', 'outside.txt'), 'Ready');
  await search('ready');
  await rm(join(root, 'docs', 'gone.txt'));
  await rm(join(root, 'docs2', 'sibling.txt'));
  await rm(join(other, 'docs', 'outside.txt'));
  const scope = { subpath: ['docs'], folderIndex: 0 };
  const result = await search('ready', scope);
  assert.deepEqual(paths(result), ['docs/lower.txt', 'docs/upper.st']);
  assert.equal(result.index.prunedFiles, 1);
  assert.deepEqual(paths(await search('ready', { ...scope, caseSensitive: true })), ['docs/lower.txt']);
  assert.deepEqual(paths(await search('ready', { ...scope, extensions: ['.ST'] })), ['docs/upper.st']);
  inspect(indexPath, db => {
    const rows = db.prepare('SELECT rel_path FROM indexed_files ORDER BY rel_path').all();
    assert.deepEqual(rows.map(row => row.rel_path), ['docs/lower.txt', 'docs/outside.txt', 'docs/upper.st', 'docs2/sibling.txt']);
  });
  assert.equal((await search('ready')).index.prunedFiles, 2);
});

test('a depth-limited subtree retains unvisited rows while completed directories prune stale files', async t => {
  const { project, root, indexPath, configure, search } = await workspace(t);
  await configure();
  await mkdir(join(root, 'visited'));
  const original = join(root, 'visited', 'plain.txt');
  const removed = join(root, 'visited', 'removed.txt');
  await writeFile(original, 'ready');
  await writeFile(removed, 'ready');
  await search('ready');
  await rm(removed);
  const alias = join(project, 'alias.txt');
  await link(original, alias);
  const deep = Array(17).fill('deep');
  const unvisited = [...deep, 'unvisited.txt'].join('/');
  await mkdir(join(root, ...deep), { recursive: true });
  inspect(indexPath, db => db.prepare(`INSERT INTO indexed_files
    (folder_root, rel_path, extension, kind, size_bytes, mtime_ns, ctime_ns, dev, ino, sha256, status, updated_utc)
    SELECT folder_root, ?, extension, kind, size_bytes, mtime_ns, ctime_ns, dev, ino, sha256, status, updated_utc
    FROM indexed_files WHERE rel_path = 'visited/plain.txt'`).run(unvisited), false);
  const partial = await search('ready');
  assert.deepEqual([partial.matches.length, partial.partial, partial.index.prunedFiles, partial.index.indexedFiles], [0, true, 2, 1]);
  inspect(indexPath, db => assert.equal(db.prepare('SELECT rel_path FROM indexed_files').get().rel_path, unvisited));
  await rm(alias);
  assert.deepEqual(paths(await search('ready')), ['visited/plain.txt']);
});

test('a walk capped by file count prunes completed roots and protects roots it never reaches', async t => {
  const { project, root, indexPath, configure, search } = await workspace(t);
  const crowded = join(project, 'crowded');
  const unvisited = join(project, 'unvisited');
  await mkdir(crowded);
  await mkdir(unvisited);
  await configure([root, crowded, unvisited]);
  const stalePaths = [join(root, 'remove.st'), join(unvisited, 'retain.st')];
  for (const path of stalePaths) await writeFile(path, 'ready');
  await search('ready');
  for (const path of stalePaths) await rm(path);
  for (let first = 0; first < 5001; first += 100) {
    const count = Math.min(100, 5001 - first);
    await Promise.all(Array.from({ length: count }, (_, index) => writeFile(join(crowded, String(first + index)), '')));
  }
  const result = await search('ready', { extensions: ['st'] });
  assert.deepEqual([result.scannedFiles, result.partial, result.index.prunedFiles, result.matches.length], [5000, true, 1, 0]);
  inspect(indexPath, db => assert.equal(db.prepare('SELECT rel_path FROM indexed_files').get().rel_path, 'retain.st'));
});

test('the file cap evicts the least recently used inactive file and removes its FTS chunks', async t => {
  const { root, indexPath, configure, open, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'active.st'), 'ready');
  await search('ready');
  inspect(indexPath, db => db.exec(`
    UPDATE indexed_files SET updated_utc = '2000-01-01T00:00:00.000Z';
    WITH RECURSIVE numbers(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM numbers WHERE n < 9999)
    INSERT INTO indexed_files (folder_root, rel_path, extension, kind, size_bytes, mtime_ns, ctime_ns, dev, ino,
      sha256, status, updated_utc)
    SELECT folder_root, n || '.txt', '.txt', kind, size_bytes, mtime_ns, ctime_ns, dev, ino, sha256, status,
      CASE n WHEN 2 THEN '9998-01-01T00:00:00.000Z' ELSE '9999-01-01T00:00:00.000Z' END
    FROM indexed_files CROSS JOIN numbers WHERE rel_path = 'active.st';
    INSERT INTO indexed_chunks(file_id, chunk_index, location_json, content)
    SELECT id, 0, '{"startLine":1,"endLine":1}', 'evicted' FROM indexed_files WHERE rel_path = '2.txt';
  `), false);
  const store = await open();
  // Keep the active file first so the eviction sees it even though its access time is oldest.
  const ordered = { ...store, async walk(options, visit) {
    const files = [];
    const result = await store.walk(options, (...entry) => { files.push(entry); return true; });
    files.sort((a, b) => a[1][0].localeCompare(b[1][0]));
    for (const entry of files) await visit(...entry);
    return result;
  } };
  await writeFile(join(root, 'new.st'), 'ready');
  const result = await search('ready', { extensions: ['st'] }, ordered);
  assert.deepEqual(paths(result), ['active.st', 'new.st']);
  assert.deepEqual([result.index.prunedFiles, result.index.indexedFiles], [1, 10000]);
  inspect(indexPath, db => {
    assert.ok(db.prepare("SELECT updated_utc FROM indexed_files WHERE rel_path = 'active.st'").get().updated_utc > '2000');
    assert.ok(db.prepare("SELECT id FROM indexed_files WHERE rel_path = '1.txt'").get());
    assert.equal(db.prepare("SELECT id FROM indexed_files WHERE rel_path = '2.txt'").get(), undefined);
    assert.equal(db.prepare("SELECT count(*) AS count FROM chunks_fts WHERE chunks_fts MATCH 'evicted'").get().count, 0);
  });
});

test('the byte cap evicts inactive files first, then the oldest seen file, with FTS cleanup', async t => {
  const { root, indexPath, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'a-active.st'), 'ä');
  await search('ä');
  const limit = 128 * 1024 * 1024;
  inspect(indexPath, db => {
    assert.equal(db.prepare('SELECT content_bytes FROM indexed_files').get().content_bytes, 2);
    db.exec(`
      UPDATE indexed_files SET updated_utc = '2000-01-01T00:00:00.000Z';
      INSERT INTO indexed_files (folder_root, rel_path, extension, kind, size_bytes, mtime_ns, ctime_ns, dev, ino,
        sha256, status, updated_utc, content_bytes)
      SELECT folder_root, fixture.path, '.txt', kind, size_bytes, mtime_ns, ctime_ns, dev, ino, sha256, status,
        '9998-01-01T00:00:00.000Z', fixture.bytes
      FROM indexed_files CROSS JOIN (
        SELECT 'first.txt' AS path, 5 AS bytes UNION ALL SELECT 'second.txt', 5 UNION ALL SELECT 'third.txt', ${limit - 10}
      ) AS fixture WHERE rel_path = 'a-active.st';
      INSERT INTO indexed_chunks(file_id, chunk_index, location_json, content)
      SELECT id, 0, '{"startLine":1,"endLine":1}', 'evicted' FROM indexed_files WHERE rel_path IN ('first.txt', 'second.txt');
    `);
  }, false);
  await writeFile(join(root, 'z-new.st'), 'ä ready');
  const result = await search('ä', { extensions: ['st'] });
  assert.deepEqual(paths(result), ['a-active.st', 'z-new.st']);
  assert.equal(result.index.prunedFiles, 2);
  assert.equal(result.partial, false);
  inspect(indexPath, db => {
    assert.equal(db.prepare('SELECT sum(content_bytes) AS bytes FROM indexed_files').get().bytes, limit);
    assert.equal(db.prepare("SELECT count(*) AS count FROM chunks_fts WHERE chunks_fts MATCH 'evicted'").get().count, 0);
    db.exec(`
      UPDATE indexed_files SET content_bytes = ${limit} WHERE rel_path = 'a-active.st';
      UPDATE indexed_files SET updated_utc = '9998-01-01T00:00:00.000Z';
    `);
  }, false);
  const reduced = await search('ä', { extensions: ['st'] });
  assert.deepEqual(paths(reduced), ['z-new.st']);
  assert.equal(reduced.index.prunedFiles, 2);
  assert.equal(reduced.partial, true);
  inspect(indexPath, db => {
    assert.equal(db.prepare('SELECT sum(content_bytes) AS bytes FROM indexed_files').get().bytes, 8);
    assert.equal(db.prepare("SELECT count(*) AS count FROM chunks_fts WHERE chunks_fts MATCH 'ä'").get().count, 1);
  });
});

test('a corrupt or incompatible cache is rebuilt automatically', async t => {
  const { root, indexPath, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'notes.txt'), 'ready');
  await writeFile(indexPath, 'broken database');
  assert.deepEqual(paths(await search('ready')), ['notes.txt']);
  inspect(indexPath, db => db.exec('PRAGMA user_version = 2'), false);
  assert.equal((await search('ready')).index.updatedFiles, 1);
  inspect(indexPath, db => db.exec('DROP TRIGGER chunks_insert'), false);
  assert.equal((await search('ready')).index.updatedFiles, 1);
  inspect(indexPath, db => assert.equal(db.prepare('PRAGMA quick_check').get().quick_check, 'ok'));
});

test('a SQLite read-only error preserves the healthy database and sidecars', async t => {
  const { root, indexPath, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'program.st'), 'ready');
  await search('ready');
  const sidecar = indexPath + '-journal';
  await writeFile(sidecar, 'preserve journal');
  const before = await lstat(indexPath, { bigint: true });
  let readonlyError;
  inspect(':memory:', db => {
    db.exec('PRAGMA query_only = ON');
    assert.throws(() => db.exec('CREATE TABLE would_write (id)'), error => {
      assert.equal(error.errcode & 255, 8);
      readonlyError = error;
      return true;
    });
  }, false);
  const exec = DatabaseSync.prototype.exec;
  const restore = t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    if (sql.startsWith('PRAGMA busy_timeout')) throw readonlyError;
    return exec.call(this, sql);
  });
  await assert.rejects(search('ready'), {
    constructor: ProjectDocsError, message: 'Project documentation index is unavailable',
  });
  restore.mock.restore();
  assert.equal((await lstat(indexPath, { bigint: true })).ino, before.ino);
  assert.equal(await readFile(sidecar, 'utf8'), 'preserve journal');
  await rm(sidecar);
  assert.equal((await search('ready')).index.updatedFiles, 0);
});

test('linked databases, linked sidecars and redirected parent directories are refused without host paths', async t => {
  const { project, root, indexPath, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'notes.txt'), 'ready');
  const target = join(project, 'target.sqlite');
  await writeFile(target, 'preserve this content');
  const assertSafeError = error => {
    assert.ok(error instanceof ProjectDocsError);
    assert.doesNotMatch(error.message, /[:\\/]/);
    return true;
  };
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    const alias = indexPath + suffix;
    await link(target, alias);
    await assert.rejects(search('ready'), assertSafeError);
    await rm(alias);
  }
  try {
    await symlink(target, indexPath, 'file');
  } catch (error) {
    if (process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    await symlink(root, indexPath, 'junction');
  }
  await assert.rejects(search('ready'), assertSafeError);
  await rm(indexPath);
  const redirected = join(project, 'redirected');
  await symlink(root, redirected, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(search('ready', { indexPath: join(redirected, 'index.sqlite') }), assertSafeError);
  assert.equal(await readFile(target, 'utf8'), 'preserve this content');
  assert.deepEqual(paths(await search('ready')), ['notes.txt']);
});

test('the index rejects sidecar links introduced during file reads and before pruning', async t => {
  const { project, root, indexPath, configure, open, search } = await workspace(t);
  await configure();
  const target = join(project, 'target');
  const sidecar = indexPath + '-journal';
  await writeFile(target, 'preserve this content');
  await writeFile(join(root, 'program.st'), 'ready');
  await search('ready');
  await writeFile(join(root, 'program.st'), 'changed');
  const store = await open();
  const expected = { constructor: ProjectDocsError, message: 'Linked or special project documentation index files are unavailable' };
  await assert.rejects(search('changed', {}, { ...store, async read(...args) {
    const result = await store.read(...args);
    await link(target, sidecar);
    return result;
  } }), expected);
  await rm(sidecar);
  await rm(join(root, 'program.st'));
  await assert.rejects(search('ready', {}, { ...store, async walk(...args) {
    const result = await store.walk(...args);
    await link(target, sidecar);
    return result;
  } }), expected);
  assert.equal(await readFile(target, 'utf8'), 'preserve this content');
  await rm(sidecar);
  assert.equal((await search('ready')).index.prunedFiles, 1);
});

test('extension filters skip expensive extraction and preserve unrequested cache rows during pruning', async t => {
  const { root, indexPath, configure, open, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'gone.docx'), zip([['word/document.xml', word]]));
  await writeFile(join(root, 'gone.st'), 'needle');
  await writeFile(join(root, 'excluded.st'), 'needle');
  await search('needle');
  await rm(join(root, 'gone.docx'));
  await rm(join(root, 'gone.st'));
  await configure([root], ['excluded.st']);
  const large = largeDocx();
  for (let index = 0; index < 6; index++) await writeFile(join(root, index + '.docx'), large);
  await writeFile(join(root, 'z-program.st'), 'needle');
  const store = await open();
  const reads = [];
  const result = await search('needle', { extensions: ['.ST'] }, { ...store, read(root, segments, limit) {
    reads.push(segments.join('/'));
    return store.read(root, segments, limit);
  } });
  assert.deepEqual(reads, ['z-program.st']);
  assert.deepEqual(paths(result), ['z-program.st']);
  assert.deepEqual([result.partial, result.index.prunedFiles, result.index.updatedFiles], [false, 2, 1]);
  inspect(indexPath, db => {
    const rows = db.prepare('SELECT rel_path FROM indexed_files ORDER BY rel_path').all();
    assert.deepEqual(rows.map(row => row.rel_path), ['gone.docx', 'z-program.st']);
  });
  const empty = await search('needle', { extensions: [] });
  assert.deepEqual([empty.matches.length, empty.index.updatedFiles, empty.index.prunedFiles], [0, 0, 0]);
});

test('the shared extraction budget defers changed files without tombstones and keeps validated cached hits', async t => {
  const { root, indexPath, configure, search } = await workspace(t);
  await configure();
  await writeFile(join(root, 'z-cached.txt'), 'needle');
  await writeFile(join(root, 'y-deleted.txt'), 'needle');
  await search('needle');
  await rm(join(root, 'y-deleted.txt'));
  const large = largeDocx();
  for (let index = 0; index < 6; index++) await writeFile(join(root, index + '.docx'), large);

  const partial = await search('needle');
  assert.equal(partial.partial, true);
  assert.equal(partial.truncated, true);
  assert.deepEqual([partial.matches.length, partial.index.updatedFiles, partial.index.unchangedFiles, partial.index.prunedFiles], [5, 4, 1, 0]);
  assert.ok(paths(partial).includes('z-cached.txt'));
  assert.ok(!paths(partial).includes('y-deleted.txt'));
  inspect(indexPath, db => {
    const total = db.prepare('SELECT count(*) AS count FROM indexed_files').get().count;
    const skipped = db.prepare("SELECT count(*) AS count FROM indexed_files WHERE status = 'skipped'").get().count;
    assert.deepEqual([total, skipped], [6, 0]);
  });
  const next = await search('needle');
  assert.deepEqual([next.matches.length, next.partial, next.index.updatedFiles, next.index.unchangedFiles, next.index.prunedFiles],
    [7, false, 2, 5, 1]);
});

test('a slower concurrent sync cannot overwrite newer file contents', async t => {
  const { root, configure, open, search } = await workspace(t);
  await configure();
  const file = join(root, 'program.st');
  await writeFile(file, 'initial');
  await search('initial');
  await writeFile(file, 'older revision');
  const captured = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const store = await open();
  const slower = search('older', {}, {
    ...store,
    async read(...args) {
      try { return await store.read(...args); }
      finally {
        captured.resolve();
        await resume.promise;
      }
    },
  });
  try {
    await Promise.race([captured.promise, slower]);
    await writeFile(file, 'newest revision with changes');
    assert.deepEqual(paths(await search('newest')), ['program.st']);
  } finally { resume.resolve(); }
  const conflict = await slower;
  assert.deepEqual([conflict.matches.length, conflict.partial], [0, true]);
  const later = await search('newest');
  assert.deepEqual([later.matches.length, later.index.updatedFiles, later.index.unchangedFiles], [1, 0, 1]);
});

test('unconfigured searches create no database and clear an existing index when configuration is removed', async t => {
  const { root, indexPath, configPath, configure, search } = await workspace(t);
  for (const config of [undefined, '', '{"version":1,"folders":[]}']) {
    if (config !== undefined) await writeFile(configPath, config);
    const result = await search('ready');
    assert.deepEqual([result.configured, result.index.indexedFiles, result.index.updatedFiles], [false, 0, 0]);
    await assert.rejects(readFile(indexPath), { code: 'ENOENT' });
  }
  await configure();
  await writeFile(join(root, 'notes.txt'), 'ready');
  await search('ready');
  await rm(configPath);
  const result = await search('ready');
  assert.deepEqual([result.configured, result.matches, result.index.prunedFiles], [false, [], 0]);
  inspect(indexPath, db => {
    for (const table of ['indexed_files', 'indexed_chunks', 'chunks_fts'])
      assert.equal(db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count, 0);
    assert.equal(db.prepare("SELECT count(*) AS count FROM chunks_fts WHERE chunks_fts MATCH 'ready'").get().count, 0);
  });
});
