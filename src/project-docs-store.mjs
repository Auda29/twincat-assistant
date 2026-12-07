import { constants } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

export const PROJECT_DOCS_CONFIG_VERSION = 1;
const toolNames = Object.freeze(['list', 'search', 'read', 'render_page']);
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
const blockedNames = new Set(['.env', '.npmrc', '.netrc', '_netrc', '.git-credentials']);
const blockedPrefixes = ['~$', '.env.', 'id_rsa', 'id_ed25519'];

export class ProjectDocsError extends Error {
  constructor(clientMessage) {
    super(clientMessage);
    this.clientMessage = clientMessage;
  }
}

function blockedSecret(name) {
  const value = name.toLowerCase();
  return blockedNames.has(value) || blockedPrefixes.some(prefix => value.startsWith(prefix))
    || blockedSuffixes.some(suffix => value.endsWith(suffix));
}

function safeSegment(segment) {
  return segment && segment !== '.' && segment !== '..' && !/[\x00:/\\]/.test(segment)
    && (!windows || (!/[. ]$|[<>"|?*\x01-\x1f]/.test(segment)
      && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(segment)));
}

export function projectDocsPath(value, directory = false) {
  if (typeof value !== 'string' || value.length > 4096) throw new ProjectDocsError('Invalid project document path');
  if (directory && (value === '' || value === '.')) return [];
  const segments = value.replace(/\\/g, '/').split('/');
  if (directory && segments.at(-1) === '') segments.pop();
  if (!segments.length || !segments.every(safeSegment) || segments.length > maxDepth + Number(!directory))
    throw new ProjectDocsError('Use a relative project document path with no traversal or special paths');
  return segments;
}

function sameFile(a, b) {
  return a.dev === b.dev && a.ino === b.ino;
}

// Windows path checks assume trusted local directories. Node opens by path
// and cannot pin the whole ancestor chain while opening the file.
async function boundedRead(path, limit, verify) {
  const expected = await verify();
  if (!expected.isFile() || expected.nlink !== 1n || expected.size > limit)
    throw new ProjectDocsError('Invalid, linked or oversized project document file');
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || opened.size > limit || !sameFile(expected, opened))
      throw new ProjectDocsError('Project document file changed while opening');
    const current = await verify();
    if (current.nlink !== 1n || !sameFile(current, opened))
      throw new ProjectDocsError('Project document file changed while opening');
    const bytes = Buffer.allocUnsafe(Number(opened.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await handle.stat({ bigint: true });
    if (offset !== bytes.length || after.nlink !== 1n || after.size !== opened.size
      || after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs)
      throw new ProjectDocsError('Project document file changed while reading');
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
    const stat = await lstat(configPath, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isFile())
      throw new ProjectDocsError('Project documentation configuration must be a regular file');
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
  catch { throw new ProjectDocsError('Project documentation configuration must contain valid UTF-8 JSON'); }
  if (!config || typeof config !== 'object' || Array.isArray(config)
    || Object.keys(config).some(key => !['version', 'folders', 'exclusions'].includes(key))
    || config.version !== PROJECT_DOCS_CONFIG_VERSION
    || !Array.isArray(config.folders) || config.folders.length > 16 || !config.folders.every(configPathIsAbsolute)
    || (config.exclusions !== undefined && (!Array.isArray(config.exclusions) || config.exclusions.length > 128
      || !config.exclusions.every(pattern => typeof pattern === 'string'
        && pattern.trim().length > 0 && pattern.length <= 256 && !pattern.includes('\0'))))) {
    throw new ProjectDocsError('Invalid project documentation configuration');
  }
  return { configured: config.folders.length > 0, folders: config.folders, exclusions: config.exclusions ?? [] };
}

function matchesAt(pattern, name, offset) {
  if (offset < 0 || offset + pattern.length > name.length) return false;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== '?' && pattern[i] !== name[offset + i]) return false;
  }
  return true;
}

function compileChunk(chunk) {
  const masks = new Map();
  let any = 0n;
  for (let i = 0; i < chunk.length; i++) {
    const bit = 1n << BigInt(i);
    if (chunk[i] === '?') any |= bit;
    else masks.set(chunk[i], (masks.get(chunk[i]) ?? 0n) | bit);
  }
  const last = 1n << BigInt(chunk.length - 1);
  return (name, start, end) => {
    let active = 0n;
    for (let i = start; i < end; i++) {
      active = ((active << 1n) | 1n) & ((masks.get(name[i]) ?? 0n) | any);
      if (active & last) return i + 1;
    }
    return -1;
  };
}

function compileSegment(pattern) {
  if (!pattern.includes('*')) {
    return pattern.includes('?') ? name => name.length === pattern.length && matchesAt(pattern, name, 0)
      : name => pattern === name;
  }
  const chunks = pattern.split('*');
  const prefix = chunks.shift(), suffix = chunks.pop();
  const middle = chunks.filter(Boolean).map(compileChunk);
  return name => {
    const end = name.length - suffix.length;
    let start = prefix.length;
    if (start > end || !matchesAt(prefix, name, 0) || !matchesAt(suffix, name, end)) return false;
    // Both cursors only advance. Bounded bit masks match '?' within each
    // chunk without rescanning a long near-match after a star.
    for (const find of middle) {
      start = find(name, start, end);
      if (start < 0) return false;
    }
    return true;
  };
}

function matchPath(pattern, segments) {
  const states = new Uint8Array(segments.length + 1);
  states[0] = 1;
  for (const token of pattern) {
    if (token === null) {
      for (let i = 1; i < states.length; i++) states[i] ||= states[i - 1];
    } else {
      for (let i = segments.length; i > 0; i--) states[i] = states[i - 1] && token(segments[i - 1]);
      states[0] = 0;
    }
  }
  return states[segments.length] === 1;
}

function compileExclusions(exclusions) {
  const patterns = exclusions.map(value => {
    const pattern = fold(value.replace(/\\/g, '/'));
    const relative = pattern.includes('/');
    const segments = pattern.replace(/\/$/, '').split('/').map(segment =>
      relative && segment === '**' ? null : compileSegment(segment));
    return { segments, relative, directoryOnly: pattern.endsWith('/') };
  });
  return (segments, directory) => {
    const name = fold(segments.at(-1));
    if (segments.some(blockedSecret) || (directory && blockedDirectories.has(name))) return true;
    const path = segments.map(fold);
    return patterns.some(pattern => (!pattern.directoryOnly || directory)
      && (pattern.relative ? matchPath(pattern.segments, path) : pattern.segments[0](name)));
  };
}

function identicalPath(a, b) {
  return fold(resolve(a)) === fold(resolve(b));
}

async function verifiedPath(path) {
  const stat = await lstat(path, { bigint: true });
  if (stat.isSymbolicLink() || (!stat.isFile() && !stat.isDirectory()) || !identicalPath(await realpath(path), path))
    throw new ProjectDocsError('Linked, redirected or special paths are unavailable');
  return stat;
}

async function verifiedRoot(path) {
  const ancestors = [path];
  for (let parent = dirname(path); parent !== ancestors.at(-1); parent = dirname(parent)) ancestors.push(parent);
  let stat;
  for (const ancestor of ancestors.reverse()) {
    stat = await lstat(ancestor, { bigint: true });
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new ProjectDocsError('Configured folder ancestry must contain only regular directories');
  }
  if (!identicalPath(await realpath(path), path))
    throw new ProjectDocsError('Configured folder resolves to a different path');
  return stat;
}

export async function openProjectDocsStore(configPath) {
  const config = await readProjectDocsConfig(configPath);
  const excluded = compileExclusions(config.exclusions);
  const roots = await Promise.all(config.folders.map(async (path, index) => {
    const folder = { index, name: basename(path) || path, path, available: false };
    try {
      const canonical = resolve(path);
      const parts = path.split(windows ? /[\\/]/ : '/');
      if (parts.some(part => blockedSecret(part) || blockedDirectories.has(fold(part))))
        throw new ProjectDocsError('Configured folder path is excluded');
      const stat = await verifiedRoot(canonical);
      return { folder: { ...folder, available: true }, canonical, stat };
    } catch (error) {
      return { folder, reason: error instanceof ProjectDocsError ? error.clientMessage : 'Configured folder is unavailable' };
    }
  }));
  const folders = roots.map(root => root.folder);
  const unavailableFolders = roots.filter(root => !root.folder.available)
    .map(root => ({ ...root.folder, reason: root.reason }));

  function selectedRoots(index) {
    if (index === undefined) return roots;
    if (!roots[index]) throw new ProjectDocsError('Unknown project documentation folder index');
    return [roots[index]];
  }

  async function checkRoot(root) {
    if (!root.canonical) throw new ProjectDocsError('Project documentation folder is unavailable');
    const stat = await verifiedRoot(root.canonical);
    if (!sameFile(stat, root.stat)) throw new ProjectDocsError('Project documentation folder changed');
  }

  async function inspect(root, segments) {
    const path = join(root.canonical, ...segments);
    const within = relative(root.canonical, path);
    if (!within || within === '..' || within.startsWith('..' + sep) || isAbsolute(within))
      throw new ProjectDocsError('Project document path is outside the configured folder');
    const stat = await verifiedPath(path);
    if (excluded(segments, stat.isDirectory())) throw new ProjectDocsError('Project document path is excluded');
    if (stat.isFile() && stat.nlink !== 1n) throw new ProjectDocsError(stat.nlink === 0n
      ? 'Project document file changed while inspecting' : 'Multiply linked project document files are unavailable');
    return { path, stat };
  }

  async function inspectPath(root, segments) {
    await checkRoot(root);
    const chain = [];
    for (let depth = 1; depth <= segments.length; depth++) {
      const entry = await inspect(root, segments.slice(0, depth));
      if (depth < segments.length && !entry.stat.isDirectory())
        throw new ProjectDocsError('Expected a project documentation directory');
      chain.push(entry);
    }
    return chain;
  }

  async function readSafeProjectFile(root, segments, limit) {
    const path = root.canonical && join(root.canonical, ...segments);
    return await boundedRead(path, limit, async () => (await inspectPath(root, segments)).at(-1).stat);
  }

  async function walk({ folderIndex, subpath = [], signal }, visit) {
    let scannedFiles = 0;
    let skippedFiles = 0;
    let entries = 0;
    const truncatedPrefixes = [];
    const completedPrefixes = [];
    const truncate = (root, segments) => {
      truncatedPrefixes.push({ root: root.canonical, segments });
      return false;
    };
    async function descend(root, segments) {
      let directory;
      try { directory = await opendir(join(root.canonical, ...segments)); }
      catch (error) {
        if (!['EACCES', 'EPERM', 'ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
        truncate(root, segments);
        return true;
      }
      for await (const entry of directory) {
        signal?.throwIfAborted();
        if (++entries > maxWalkEntries) return truncate(root, segments);
        const next = [...segments, entry.name];
        if (!safeSegment(entry.name) || excluded(next, entry.isDirectory())) continue;
        if (entry.isFile() && scannedFiles >= maxFiles) return truncate(root, segments);
        let candidate;
        try { candidate = await inspect(root, next); }
        catch { skippedFiles++; continue; }
        if (candidate.stat.isDirectory()) {
          if (next.length > maxDepth) { truncate(root, next); continue; }
          if (!await descend(root, next)) return truncate(root, segments);
        } else {
          if (scannedFiles >= maxFiles) return truncate(root, segments);
          scannedFiles++;
          if (!await visit(root, next, candidate.stat)) return truncate(root, segments);
        }
      }
      completedPrefixes.push({ root: root.canonical, segments });
      return true;
    }
    let stopped = false;
    for (const root of selectedRoots(folderIndex)) {
      signal?.throwIfAborted();
      if (!root.canonical) continue;
      if (stopped) { truncate(root, subpath); continue; }
      try {
        const chain = await inspectPath(root, subpath);
        if (chain.length && !chain.at(-1).stat.isDirectory()) throw new ProjectDocsError('Subpath must be a directory');
      } catch (error) {
        if (folderIndex !== undefined) throw error;
        if (!['ENOENT', 'ENOTDIR'].includes(error.code)) truncate(root, subpath);
        continue;
      }
      stopped = !await descend(root, subpath);
    }
    return { scannedFiles, skippedFiles, truncated: truncatedPrefixes.length > 0, truncatedPrefixes, completedPrefixes };
  }

  return { configured: config.configured, folders, unavailableFolders, selectedRoots, read: readSafeProjectFile, walk };
}
