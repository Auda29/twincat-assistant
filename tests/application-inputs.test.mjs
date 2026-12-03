import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
const run = promisify(execFile);

test('input builder refuses unverified Knowledge release assets before creating outputs', { skip: process.platform !== 'win32' }, async () => {
  const parent = await mkdtemp(join(tmpdir(), 'tc-input-refuse-'));
  try {
    const output = join(parent, 'inputs');
    const lock = JSON.parse(await readFile(resolve('upstream/knowledge-lock.json'), 'utf8'));
    const assets = join(parent, 'assets');
    await mkdir(assets);
    await writeFile(join(assets, lock.artifacts[0].name), 'tampered wheel');
    await assert.rejects(run('powershell.exe', ['-NoProfile', '-NonInteractive', '-File', resolve('scripts/Build-ApplicationInputs.ps1'),
      '-Component', 'All', '-KnowledgeArtifacts', assets, '-OutputRoot', output], { cwd: parent }), /Knowledge release artifact checksum mismatch/);
    await assert.rejects(readFile(join(output, 'knowledge', 'application-manifest.json')), { code: 'ENOENT' });
    await assert.rejects(readFile(join(output, 'engineering', 'application-manifest.json')), { code: 'ENOENT' });
  } finally { await rm(parent, { recursive: true, force: true }); }
});
