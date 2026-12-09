import { createHash } from 'node:crypto';
import { lstat, open, readdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createReadStream } from 'node:fs';

const manifestName = 'application-manifest.json';
export const PROJECT_DOCS_PACKAGE_FILES = Object.freeze([
  'src/project-docs-extract.mjs',
  'src/project-docs-index.mjs',
  'src/project-docs-mcp.mjs',
  'src/project-docs-pdf.mjs',
  'src/project-docs-render.mjs',
  'src/project-docs-render-pdf.ps1',
  'src/project-docs-store.mjs',
]);

export const IDE_HOST_PAYLOADS = [
  { directory: 'host/x86', project: 'X86', runtime: 'runtimes/win-x86' },
  { directory: 'host/amd64', project: 'Amd64', runtime: 'runtimes/win-x64' },
];
export const IDE_HOST_FILES = [
  'extension.vsixmanifest', 'TwinCatAssistant.IdeHost.dll', 'TwinCatAssistant.IdeHost.pkgdef',
  'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.Wpf.dll', 'Microsoft.Web.WebView2.WinForms.dll',
  'en/TwinCatAssistant.IdeHost.resources.dll',
];
export const ENGINEERING_HOST_MODULE = 'TwinCatMcp.Engineering.Host.dll';

export function verifyIdeHostPayloads(manifest) {
  const hashes = new Map(manifest.files.map(file => [file.path, file.sha256]));
  const provider = hashes.get('runtime/mcp/engineering/native/host/' + ENGINEERING_HOST_MODULE);
  if (!provider) throw new Error('Missing packaged Engineering provider input');
  for (const { directory, runtime } of IDE_HOST_PAYLOADS) {
    for (const name of [...IDE_HOST_FILES, runtime + '/native/WebView2Loader.dll', ENGINEERING_HOST_MODULE]) {
      const path = directory + '/' + name;
      if (!hashes.has(path)) throw new Error('Missing packaged IDE host asset: ' + path);
    }
    if (hashes.get(directory + '/' + ENGINEERING_HOST_MODULE) !== provider)
      throw new Error('Packaged Engineering provider differs from the reviewed input: ' + directory);
  }
}

function validPathSegment(name) {
  return name !== '' && name !== '.' && name !== '..' && !/[\\:<>"|?*\x00-\x1f]/.test(name)
    && !/[. ]$/.test(name) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name);
}

export function validateAllowMissing({ allowMissing = [] } = {}) {
  if (!Array.isArray(allowMissing)) throw new Error('Invalid allowMissing package paths');
  const paths = Array.from(allowMissing);
  if (!paths.every(path => typeof path === 'string' && path.split('/').every(validPathSegment)))
    throw new Error('Invalid allowMissing package paths');
  return paths;
}

export async function digestFile(path, size) {
  const hash = createHash('sha256');
  if (size <= 262144) {
    const handle = await open(path, 'r');
    try {
      const buffer = Buffer.allocUnsafe(size + 1);
      let total = 0;
      while (total < buffer.length) {
        const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
        if (bytesRead === 0) break;
        total += bytesRead;
      }
      if (total !== size) throw new Error('Package file changed while hashing');
      return hash.update(buffer.subarray(0, size)).digest('hex');
    } finally { await handle.close(); }
  }
  let total = 0;
  for await (const chunk of createReadStream(path)) {
    total += chunk.length;
    if (total > size) throw new Error('Package file changed while hashing');
    hash.update(chunk);
  }
  if (total !== size) throw new Error('Package file changed while hashing');
  return hash.digest('hex');
}

// A manifest describes regular files only. Reject links instead of following a
// junction outside the staging directory or shipping machine-specific targets.
async function inventory(root) {
  const rootStat = await lstat(root);
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new Error('Invalid package root');
  const files = [];
  const names = new Set();
  // Overlap file reads and antivirus scanning, with at most sixteen reads. Start
  // each digest immediately after its existing no-link metadata check rather
  // than collecting paths and reopening the entire tree much later.
  const pending = new Set();
  let failed;
  async function hashFile(path, file) {
    const task = digestFile(path, file.size).then(value => { file.sha256 = value; }, error => { failed ??= error; })
      .finally(() => pending.delete(task));
    pending.add(task);
    if (pending.size >= 16) await Promise.race(pending);
    if (failed) throw failed;
  }
  async function walk(dir, prefix = '') {
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const { name } = entry;
      const relative = prefix ? `${prefix}/${name}` : name;
      if (!validPathSegment(name)) throw new Error('Invalid package path');
      const folded = relative.toLowerCase();
      if (names.has(folded)) throw new Error('Ambiguous package path');
      names.add(folded);
      if (entry.isSymbolicLink()) throw new Error(`Package links are not permitted: ${relative}`);
      const path = join(dir, name);
      // Check the path even when readdir reports a regular entry.
      const stat = await lstat(path);
      if (stat.isSymbolicLink()) throw new Error(`Package links are not permitted: ${relative}`);
      if (stat.isDirectory()) await walk(path, relative);
      else if (stat.isFile()) {
        if (relative === manifestName) continue;
        const file = { path: relative, size: stat.size, sha256: null };
        files.push(file);
        await hashFile(path, file);
      } else throw new Error(`Unsupported package entry: ${relative}`);
    }
  }
  // Preserve traversal order and drain all reads on traversal/hash failure too.
  try { await walk(root); }
  finally { await Promise.all(pending); }
  if (failed) throw failed;
  return { files, names };
}
function validateMetadata(m) {
  if (!m || m.schemaVersion !== 1 || typeof m.version !== 'string' || !/^[0-9A-Za-z][0-9A-Za-z.+-]*$/.test(m.version)
      || m.platform !== 'win32' || !['x64', 'arm64', 'ia32'].includes(m.architecture)
      || !Array.isArray(m.files) || Object.keys(m).sort().join(',') !== 'architecture,files,platform,schemaVersion,version') throw new Error('Invalid manifest metadata');
}
export async function createManifest(root, { version, architecture }) {
  if (!isAbsolute(root)) throw new Error('Package directory must be absolute');
  // Never silently replace a previously issued manifest.
  const { files } = await inventory(root);
  const manifest = { schemaVersion: 1, version, platform: 'win32', architecture, files };
  validateMetadata(manifest);
  await writeFile(join(root, manifestName), JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
  return manifest;
}
export async function verifyManifest(root, options = {}) {
  if (!isAbsolute(root)) throw new Error('Package directory must be absolute');
  const optional = new Set(validateAllowMissing(options));
  const path = join(root, manifestName);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 32 * 1024 * 1024) throw new Error('Invalid manifest file');
  const manifest = JSON.parse(await readFile(path, 'utf8'));
  validateMetadata(manifest);
  const { files: actual, names: actualPaths } = await inventory(root);
  // The walk tracks directories too, so a directory at a file's path is
  // still an inventory mismatch. Keep the original inventory for callers.
  const expected = optional.size ? manifest.files.filter(entry => {
    if (!optional.has(entry?.path) || actualPaths.has(entry.path.toLowerCase())) return true;
    if (Object.keys(entry).join(',') !== 'path,size,sha256' || !Number.isSafeInteger(entry.size)
        || entry.size < 0 || typeof entry.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(entry.sha256))
      throw new Error('Package inventory mismatch');
    optional.delete(entry.path);
    return false;
  }) : manifest.files;
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('Package inventory mismatch');
  return manifest;
}
