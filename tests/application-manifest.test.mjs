import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile, symlink, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createManifest, digestFile, verifyManifest } from '../scripts/application-manifest.mjs';
import { LEGACY_KNOWLEDGE } from '../src/knowledge-command.mjs';

test('manifest bytes preserve code-unit traversal order for buffered and streamed files', async t => {
  const root = await mkdtemp(join(tmpdir(), 'assistant-manifest-order-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'a'));
  const orderedFiles = [
    ['Z.bin', Buffer.alloc(262145, 1)],
    ['a/B.bin', Buffer.alloc(262144, 2)],
    ['a/z.txt', Buffer.from('small')],
    ['a-.txt', Buffer.alloc(262146, 3)],
    ['é.txt', Buffer.alloc(0)],
  ];
  for (const [path, bytes] of orderedFiles.slice().reverse()) await writeFile(join(root, path), bytes);

  const expected = {
    schemaVersion: 1, version: '1', platform: 'win32', architecture: 'x64',
    files: orderedFiles.map(([path, bytes]) => ({
      path, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
    })),
  };
  assert.deepEqual(await createManifest(root, { version: '1', architecture: 'x64' }), expected);
  assert.equal(await readFile(join(root, 'application-manifest.json'), 'utf8'), JSON.stringify(expected, null, 2) + '\n');
  assert.deepEqual(await verifyManifest(root), expected);
});

test('digestFile bounds buffered reads and rejects size changes on both hashing paths', async t => {
  const root = await mkdtemp(join(tmpdir(), 'assistant-manifest-size-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const smallPath = join(root, 'small.bin');
  const smallBytes = Buffer.alloc(1024, 7);
  await writeFile(smallPath, smallBytes);
  assert.equal(await digestFile(smallPath, smallBytes.length), createHash('sha256').update(smallBytes).digest('hex'));
  await assert.rejects(() => digestFile(smallPath, smallBytes.length - 1), /changed while hashing/);
  await assert.rejects(() => digestFile(smallPath, smallBytes.length + 1), /changed while hashing/);

  const grownPath = join(root, 'grown.bin');
  await writeFile(grownPath, Buffer.alloc(262145 + 64, 9));
  await assert.rejects(() => digestFile(grownPath, 262144), /changed while hashing/);

  const largePath = join(root, 'large.bin');
  const largeBytes = Buffer.alloc(262145 + 128, 5);
  await writeFile(largePath, largeBytes);
  assert.equal(await digestFile(largePath, largeBytes.length), createHash('sha256').update(largeBytes).digest('hex'));
  await assert.rejects(() => digestFile(largePath, largeBytes.length - 1), /changed while hashing/);
  await assert.rejects(() => digestFile(largePath, largeBytes.length + 1), /changed while hashing/);
});

test('manifest detects changed, extra and missing files after relocation', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'assistant-manifest-'));
  try {
    const root = join(parent, 'stage'); await mkdir(root); await mkdir(join(root, 'src'));
    await writeFile(join(root, 'src', 'main.mjs'), 'synthetic');
    const created = await createManifest(root, { version: '0.1.0-dev.1', architecture: 'x64' });
    const moved = join(parent, 'moved'); const { rename } = await import('node:fs/promises'); await rename(root, moved);
    assert.deepEqual(await verifyManifest(moved), created);
    await writeFile(join(moved, 'src', 'main.mjs'), 'modified');
    await assert.rejects(verifyManifest(moved));
    await writeFile(join(moved, 'src', 'main.mjs'), 'synthetic');
    await writeFile(join(moved, 'extra'), 'x'); await assert.rejects(verifyManifest(moved));
    await rm(join(moved, 'extra')); await rm(join(moved, 'src', 'main.mjs')); await assert.rejects(verifyManifest(moved));
  } finally { await rm(parent, { recursive: true, force: true }); }
});

test('manifest cannot be overwritten and forged paths are rejected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'assistant-manifest-'));
  try {
    await writeFile(join(root, 'file'), 'x'); await createManifest(root, { version: '1', architecture: 'x64' });
    await assert.rejects(createManifest(root, { version: '1', architecture: 'x64' }));
    const path = join(root, 'application-manifest.json'); const manifest = JSON.parse(await readFile(path));
    manifest.files[0].path = '../file'; await writeFile(path, JSON.stringify(manifest));
    await assert.rejects(verifyManifest(root));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('allowMissing excuses only an absent inventoried file', async t => {
  const root = await mkdtemp(join(tmpdir(), 'assistant-manifest-optional-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const legacy = join(root, LEGACY_KNOWLEDGE);
  const required = join(root, 'knowledge-client.mjs');
  await mkdir(join(legacy, '..'), { recursive: true });
  await writeFile(legacy, 'original');
  await writeFile(required, 'required');
  const manifest = await createManifest(root, { version: '0.2.0-beta.13', architecture: 'x64' });
  const options = { allowMissing: [LEGACY_KNOWLEDGE] };
  assert.deepEqual(await verifyManifest(root, options), manifest);

  for (const tampered of ['modified', 'different size']) {
    await writeFile(legacy, tampered);
    await assert.rejects(verifyManifest(root, options), /inventory mismatch/);
  }
  await rm(legacy);
  await mkdir(legacy);
  await assert.rejects(verifyManifest(root, options), /inventory mismatch/);
  await rm(legacy, { recursive: true });
  await symlink(root, legacy, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(verifyManifest(root, options), /Package links are not permitted/);
  await unlink(legacy);

  assert.deepEqual(await verifyManifest(root, options), manifest);
  const unlisted = join(root, 'unlisted.exe');
  await writeFile(unlisted, 'extra');
  await assert.rejects(verifyManifest(root, { allowMissing: [LEGACY_KNOWLEDGE, 'unlisted.exe'] }), /inventory mismatch/);
  await rm(unlisted);
  await rm(required);
  await assert.rejects(verifyManifest(root, options), /inventory mismatch/);

  for (const allowMissing of [null, LEGACY_KNOWLEDGE, [42], Array(1), [''], ['/file'], ['C:/file'],
    ['../file'], ['dir/./file'], ['dir//file'], ['dir/file/'], ['dir\\file'], ['dir/file.'], ['dir/NUL.txt']]) {
    await assert.rejects(verifyManifest(root, { allowMissing }), /Invalid allowMissing package paths/);
  }
});

test('redirected subdirectories and roots are rejected', async () => {
  const parent = await mkdtemp(join(tmpdir(), 'assistant-manifest-link-'));
  try {
    const root = join(parent, 'root'), other = join(parent, 'other');
    await mkdir(root); await mkdir(other);
    await symlink(other, join(root, 'redirect'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(createManifest(root, { version: '1', architecture: 'ia32' }), /links/);
    await symlink(other, join(parent, 'root-link'), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(createManifest(join(parent, 'root-link'), { version: '1', architecture: 'ia32' }), /package root/);
  } finally { await rm(parent, { recursive: true, force: true }); }
});
