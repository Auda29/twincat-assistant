import { lstatSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { applicationRoot, requirePackage } from './package-integrity.mjs';

export const LEGACY_KNOWLEDGE = 'runtime/mcp/knowledge/twincat-knowledge.exe';
export const EMBEDDED_PYTHON = 'runtime/mcp/knowledge/python/python.exe';
export const KNOWLEDGE_MODULE = 'runtime/mcp/knowledge/site-packages/twincat_knowledge/__main__.py';
export const KNOWLEDGE_PYTHON_ARGS = Object.freeze(['-I', '-B', '-m', 'twincat_knowledge']);

export function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const normalize = value => process.platform === 'win32' ? resolve(value).toLowerCase() : resolve(value);
  return normalize(a) === normalize(b);
}

export function hasDotPathSegment(value) {
  const separator = process.platform === 'win32' ? /[\\/]/ : '/';
  return typeof value === 'string' && value.split(separator).some(segment => segment === '.' || segment === '..');
}

export function managedKnowledgeRoot(executable) {
  if (typeof executable !== 'string' || !isAbsolute(executable) || hasDotPathSegment(executable)) return null;
  for (const entry of [EMBEDDED_PYTHON, LEGACY_KNOWLEDGE]) {
    const root = resolve(executable, ...entry.split('/').map(() => '..'));
    if (samePath(executable, join(root, entry))) return root;
  }
  return null;
}

export function inventoriedKnowledgeEntry(manifest) {
  const paths = new Set(manifest.files.map(file => file.path));
  // Launcher-era packages also bundled Python as an implementation detail.
  if (paths.has(LEGACY_KNOWLEDGE)) return LEGACY_KNOWLEDGE;
  if (paths.has(EMBEDDED_PYTHON) && paths.has(KNOWLEDGE_MODULE)) return EMBEDDED_PYTHON;
  throw new Error('Missing packaged Knowledge entrypoint');
}

export function validateKnowledgeExecutable(executable) {
  const name = basename(executable).split(':')[0].replace(/[ .]+$/u, '');
  if (!/^(?:pythonw?|pyw?)(?:\d+(?:\.\d+)*)?t?(?:\.exe)?$/i.test(name)) return;
  const root = managedKnowledgeRoot(executable);
  const current = resolve(applicationRoot);
  const versions = dirname(dirname(current));
  const sibling = root && samePath(dirname(dirname(root)), versions)
    && basename(versions).toLowerCase() === 'versions' && basename(root).toLowerCase() === 'application';
  if (!requirePackage || !root || (!samePath(root, current) && !sibling)
      || !samePath(executable, join(root, EMBEDDED_PYTHON))) throw new Error('Python is only supported for packaged Knowledge');
}

// Other package roots are supplied by the inventory verifier when comparing
// a retained configuration. Live execution defaults to this package only.
export function knowledgeCommand(knowledge, args, packageRoot = requirePackage ? applicationRoot : undefined) {
  const { executable } = knowledge;
  validateKnowledgeExecutable(executable);
  const root = managedKnowledgeRoot(executable);
  if (!root || !samePath(executable, join(root, EMBEDDED_PYTHON))) return [executable, ...args];
  if (!packageRoot || !samePath(executable, join(packageRoot, EMBEDDED_PYTHON))) throw new Error('Unverified embedded Knowledge interpreter');
  for (const entry of [EMBEDDED_PYTHON, KNOWLEDGE_MODULE]) {
    if (!lstatSync(join(packageRoot, entry)).isFile()) throw new Error('Missing embedded Knowledge runtime file');
  }
  return [join(packageRoot, EMBEDDED_PYTHON), ...KNOWLEDGE_PYTHON_ARGS, ...args];
}

export function knowledgeServerCommand(knowledge, packageRoot) {
  const args = ['serve', '--transport', 'stdio', ...(knowledge.config ? ['--config', knowledge.config] : [])];
  // Policy comparison for an uninstalled package uses historical command
  // arguments without probing its files. The ordinary command path still
  // verifies the embedded files before returning arguments for execution.
  const policyRoot = packageRoot?.uninstalledPolicyRoot;
  if (policyRoot && samePath(knowledge.executable, join(policyRoot, EMBEDDED_PYTHON))) {
    validateKnowledgeExecutable(knowledge.executable);
    return [join(policyRoot, EMBEDDED_PYTHON), ...KNOWLEDGE_PYTHON_ARGS, ...args];
  }
  return knowledgeCommand(knowledge, args, packageRoot);
}
