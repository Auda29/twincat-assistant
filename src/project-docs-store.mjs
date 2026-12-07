import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const PROJECT_DOCS_CONFIG_VERSION = 1;
const toolNames = Object.freeze(['list', 'search', 'read']);
export const PROJECT_DOCS_TOOL_NAMES = Object.freeze(toolNames.map(name => 'project_docs_' + name));
export const PROJECT_DOCS_ACTIONS = PROJECT_DOCS_TOOL_NAMES;
export const PROJECT_DOCS_MCP_TOOL_NAMES = toolNames;

const windows = process.platform === 'win32';
const fold = value => windows ? value.toLowerCase() : value;
const maxDepth = 16;
const maxFiles = 5000;
const maxWalkEntries = 20000;
const blockedDirectories = new Set([
  '.git', '.svn', '.hg', '.vs', '.vscode', 'node_modules', 'bin', 'obj', '_Boot',
  '_CompileInfo', '__pycache__', '.venv', 'venv',
].map(fold));
const blockedSuffixes = [
  '.pem', '.key', '.pfx', '.p12', '.jks', '.kdbx', '.cer', '.crt', '.sqlite-wal', '.sqlite-shm',
];

function blockedFile(name) {
  const value = fold(name);
  return value.startsWith('~$') || blockedSuffixes.some(suffix => value.endsWith(suffix))
    || ['.env', 'id_rsa', 'id_ed25519'].some(secret => value === secret || value.startsWith(secret + '.'));
}

function safeSegment(segment) {
  return segment && segment !== '.' && segment !== '..' && !/[\x00:/\\]/.test(segment)
    && (!windows || (!/[. ]$|[<>"|?*\x01-\x1f]/.test(segment)
      && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(segment)));
}

export function projectDocsPath(value, directory = false) {
  if (typeof value !== 'string' || value.length > 4096) throw new Error('Invalid project document path');
  if (directory && (value === '' || value === '.')) return [];
  const segments = value.replace(/\\/g, '/').split('/');
  if (directory && segments.at(-1) === '') segments.pop();
  if (!segments.length || !segments.every(safeSegment) || segments.length > maxDepth + Number(!directory))
    throw new Error('Use a relative project document path with no traversal or special paths');
  return segments;
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

// Verify the path again after opening and read only through the verified
// handle. O_NOFOLLOW also protects the final component where supported.
async function boundedRead(path, limit, verify) {
  const expected = await verify();
  if (!expected.isFile() || expected.size > limit) throw new Error('Invalid or oversized project document file');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    const current = await verify();
    if (!opened.isFile() || opened.size > limit || !sameFile(expected, opened) || !sameFile(current, opened))
      throw new Error('Project document file changed while opening');
    const bytes = Buffer.allocUnsafe(opened.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (offset !== bytes.length || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs)
      throw new Error('Project document file changed while reading');
    return { bytes, stat: opened };
  } finally {
    await handle.close();
  }
}

function configPathIsAbsolute(path) {
  return typeof path === 'string' && !path.includes('\0') && isAbsolute(path)
    && (!windows || /^(?:[a-z]:[\\/]|[\\/]{2}[^?./\\][^/\\]*[\\/][^/\\]+)/i.test(path));
}

export async function readProjectDocsConfig(configPath) {
  const verify = async () => {
    const stat = await lstat(configPath);
    if (stat.isSymbolicLink() || !stat.isFile()) throw new Error('Project documentation configuration must be a regular file');
    return stat;
  };
  try {
    await verify();
  } catch (error) {
    if (error.code === 'ENOENT') return { configured: false, folders: [], exclusions: [] };
    throw error;
  }
  const { bytes } = await boundedRead(configPath, 512 * 1024, verify);
  let config;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!text.trim()) return { configured: false, folders: [], exclusions: [] };
    config = JSON.parse(text);
  }
  catch { throw new Error('Project documentation configuration must contain valid UTF-8 JSON'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)
    || Object.keys(config).some(key => !['version', 'folders', 'exclusions'].includes(key))
    || config.version !== PROJECT_DOCS_CONFIG_VERSION
    || !Array.isArray(config.folders) || config.folders.length > 16 || !config.folders.every(configPathIsAbsolute)
    || (config.exclusions !== undefined && (!Array.isArray(config.exclusions) || config.exclusions.length > 128
      || !config.exclusions.every(pattern => typeof pattern === 'string'
        && pattern.trim().length > 0 && pattern.length <= 256 && !pattern.includes('\0'))))) {
    throw new Error('Invalid project documentation configuration');
  }
  return { configured: config.folders.length > 0, folders: config.folders, exclusions: config.exclusions ?? [] };
}

// Advance one pattern state at a time. A star consumes a character or skips
// itself, so patterns with repeated stars never cause recursive backtracking.
function matchSegment(pattern, name) {
  if (!pattern.includes('*') && !pattern.includes('?')) return pattern === name;
  if (pattern === '*') return true;
  const states = new Uint8Array(name.length + 1);
  states[0] = 1;
  for (const token of pattern.split('')) {
    if (token === '*') {
      for (let i = 1; i < states.length; i++) states[i] ||= states[i - 1];
    } else {
      for (let i = name.length; i > 0; i--) {
        states[i] = states[i - 1] && (token === '?' || token === name[i - 1]);
      }
      states[0] = 0;
    }
  }
  return states[name.length] === 1;
}

function matchPath(pattern, segments) {
  const states = new Uint8Array(segments.length + 1);
  states[0] = 1;
  for (const token of pattern) {
    if (token === '**') {
      for (let i = 1; i < states.length; i++) states[i] ||= states[i - 1];
    } else {
      for (let i = segments.length; i > 0; i--) states[i] = states[i - 1] && matchSegment(token, segments[i - 1]);
      states[0] = 0;
    }
  }
  return states[segments.length] === 1;
}

function compileExclusions(exclusions) {
  const patterns = exclusions.map(value => {
    const pattern = fold(value.replace(/\\/g, '/'));
    const segments = pattern.replace(/\/$/, '').split('/').map(segment =>
      segment === '**' ? segment : segment.replace(/\*+/g, '*'));
    return { segments, relative: pattern.includes('/'), directoryOnly: pattern.endsWith('/') };
  });
  return (segments, directory) => {
    const name = fold(segments.at(-1));
    if (directory ? blockedDirectories.has(name) : blockedFile(name)) return true;
    const path = segments.map(fold);
    return patterns.some(pattern => (!pattern.directoryOnly || directory)
      && (pattern.relative ? matchPath(pattern.segments, path) : matchSegment(pattern.segments[0], name)));
  };
}

function identicalPath(a, b) {
  return fold(a) === fold(b);
}

async function verifiedPath(path) {
  const stat = await lstat(path);
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) || !identicalPath(await realpath(path), path))
    throw new Error('Linked, redirected or special paths are unavailable');
  return stat;
}

export async function openProjectDocsStore(configPath) {
  const config = await readProjectDocsConfig(configPath);
  const excluded = compileExclusions(config.exclusions);
  const roots = await Promise.all(config.folders.map(async (path, index) => {
    const folder = { index, name: basename(path) || path, path, available: false };
    try {
      const selected = resolve(path);
      const registered = await lstat(selected);
      if (registered.isSymbolicLink() || !registered.isDirectory()) throw new Error('Folder must be a regular directory');
      const canonical = await realpath(selected);
      const expected = join(await realpath(dirname(selected)), basename(selected));
      const stat = await verifiedPath(expected);
      if (!stat.isDirectory() || !sameFile(registered, stat)
        || !identicalPath(expected, canonical)
        || [selected, canonical].some(root => root.split(sep).some(part => blockedDirectories.has(fold(part)))))
        throw new Error('Folder is excluded or changed while resolving');
      return { folder: { ...folder, available: true }, canonical, stat };
    } catch (error) {
      return { folder, reason: error.code ?? error.message };
    }
  }));
  const folders = roots.map(root => root.folder);
  const unavailableFolders = roots.filter(root => !root.folder.available)
    .map(root => ({ ...root.folder, reason: root.reason }));

  function selectedRoots(index) {
    if (index === undefined) return roots;
    if (!roots[index]) throw new Error('Unknown project documentation folder index');
    return [roots[index]];
  }

  async function checkRoot(root) {
    if (!root.canonical) throw new Error('Project documentation folder is unavailable');
    const stat = await verifiedPath(root.canonical);
    if (!stat.isDirectory() || !sameFile(stat, root.stat)) throw new Error('Project documentation folder changed');
  }

  async function inspect(root, segments) {
    const path = join(root.canonical, ...segments);
    const within = relative(root.canonical, path);
    if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within))
      throw new Error('Project document path is outside the configured folder');
    const stat = await verifiedPath(path);
    if (excluded(segments, stat.isDirectory())) throw new Error('Project document path is excluded');
    return { path, stat };
  }

  async function inspectPath(root, segments) {
    await checkRoot(root);
    const chain = [];
    for (let depth = 1; depth <= segments.length; depth++) {
      const entry = await inspect(root, segments.slice(0, depth));
      if (depth < segments.length && !entry.stat.isDirectory()) throw new Error('Expected a project documentation directory');
      chain.push(entry);
    }
    return chain;
  }

  async function read(root, segments, limit) {
    const path = root.canonical && join(root.canonical, ...segments);
    return await boundedRead(path, limit, async () => (await inspectPath(root, segments)).at(-1).stat);
  }

  async function walk({ folderIndex, subpath = [], signal }, visit) {
    let scannedFiles = 0;
    let skippedFiles = 0;
    let truncated = false;
    let entries = 0;
    async function descend(root, segments) {
      let directory;
      try { directory = await opendir(join(root.canonical, ...segments)); }
      catch (error) {
        if (!['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
        truncated = true;
        return true;
      }
      for await (const entry of directory) {
        signal?.throwIfAborted();
        if (++entries > maxWalkEntries) { truncated = true; return false; }
        const next = [...segments, entry.name];
        if (!safeSegment(entry.name) || excluded(next, entry.isDirectory())) continue;
        if (entry.isFile() && scannedFiles >= maxFiles) { truncated = true; return false; }
        let candidate;
        try { candidate = await inspect(root, next); }
        catch { skippedFiles++; continue; }
        if (candidate.stat.isDirectory()) {
          if (next.length > maxDepth) { truncated = true; continue; }
          if (!await descend(root, next)) return false;
        } else {
          if (scannedFiles >= maxFiles) { truncated = true; return false; }
          scannedFiles++;
          if (!await visit(root, next, candidate.stat)) { truncated = true; return false; }
        }
      }
      return true;
    }
    for (const root of selectedRoots(folderIndex)) {
      signal?.throwIfAborted();
      if (!root.canonical) continue;
      try {
        const chain = await inspectPath(root, subpath);
        if (chain.length && !chain.at(-1).stat.isDirectory()) throw new Error('Subpath must be a directory');
      } catch (error) {
        if (folderIndex !== undefined) throw error;
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) truncated = true;
        continue;
      }
      if (!await descend(root, subpath)) break;
    }
    return { scannedFiles, skippedFiles, truncated };
  }

  return { configured: config.configured, folders, unavailableFolders, selectedRoots, read, walk };
}
