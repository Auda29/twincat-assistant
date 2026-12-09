import { mkdir, open, readFile, lstat, rm, rename, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve, join, dirname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createOpenCodeConfig, previousOpenCodeConfigs, validateSettings } from './config.mjs';
import { readWindowsJson, secureWindowsDirectory } from './windows-native.mjs';
import { currentPackageSettings, previousPackagePolicyRuntime, previousPackageRuntime } from './managed-relocation.mjs';
import { LEGACY_KNOWLEDGE, samePath } from './knowledge-command.mjs';
import { installTwinCatCommands } from './commands.mjs';
import { installTwinCatThemes, migrateTwinCatThemePreferences, withTwinCatThemes } from './themes.mjs';

export const MAX_SETTINGS_BYTES = 65536;
export const PROFILE_JOURNAL_NAME = '.profile-update.json';
export const MAX_PROFILE_JOURNAL_BYTES = 262144;
export async function readJsonFile(path) {
  const isProfileJournal = basename(path) === PROFILE_JOURNAL_NAME;
  const maxBytes = isProfileJournal ? MAX_PROFILE_JOURNAL_BYTES : MAX_SETTINGS_BYTES;
  if (process.platform === 'win32') return readWindowsJson(resolve(path), maxBytes, isProfileJournal);
  const metadata = await lstat(path);
  if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > maxBytes) {
    throw new Error('Expected a bounded regular settings file');
  }
  if (!constants.O_NOFOLLOW) throw new Error('Secure JSON reads require native no-follow support; this platform is not enabled');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes || stat.dev !== metadata.dev || stat.ino !== metadata.ino) throw new Error('Invalid settings file');
    const data = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await file.read(data, 0, data.length, 0);
    if (bytesRead > maxBytes) throw new Error('Settings file is too large');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, bytesRead)));
  } finally { await file.close(); }
}
export function statePaths(root) {
  root = resolve(root);
  return { root, configPath: join(root, 'config', 'opencode.json'), settingsPath: join(root, 'settings.json'), home: join(root, 'home'), data: join(root, 'data'), cache: join(root, 'cache'), state: join(root, 'state'), openchamber: join(root, 'openchamber'), workspace: join(root, 'workspace') };
}
async function exclusiveJson(path, value) {
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(JSON.stringify(value, null, 2) + '\n'); await file.sync(); }
  finally { await file.close(); }
}
function validateProfileSettings(input) {
  const settings = validateSettings(input);
  if (settings.projectDocs) throw new Error('Project documents require a managed project workspace');
  return settings;
}

export async function initializeState(root, input) {
  const settings = validateProfileSettings(input);
  const config = createOpenCodeConfig(settings);
  const paths = statePaths(root);
  await mkdir(dirname(paths.root), { recursive: true, mode: 0o700 });
  // Do not adopt or overwrite an existing operator directory.
  await mkdir(paths.root, { mode: 0o700 });
  try {
    if (process.platform === 'win32') await secureWindowsDirectory(paths.root);
    for (const directory of [dirname(paths.configPath), paths.home, paths.data, paths.cache, paths.state, paths.openchamber, paths.workspace]) await mkdir(directory, { mode: 0o700 });
    await exclusiveJson(paths.settingsPath, settings);
    await exclusiveJson(paths.configPath, config);
    return paths;
  } catch (error) {
    await rm(paths.root, { recursive: true, force: true });
    throw error;
  }
}
async function inspectProfileConfiguration(actualConfig, settings) {
  if (settings.projectDocs) throw new Error('Project documents require a managed project workspace');
  const actual = JSON.stringify(actualConfig);
  // Exact earlier managed permissions and prompts can be upgraded in place.
  const currentPaths = currentPackageSettings(settings);
  const configurationCurrent = currentPaths && actual === JSON.stringify(createOpenCodeConfig(settings));
  let managed = configurationCurrent || (currentPaths
    && previousOpenCodeConfigs(settings).some(config => JSON.stringify(config) === actual));
  let runtime;
  if (!configurationCurrent && !managed) {
    runtime = await previousPackageRuntime(actualConfig, settings);
    if (runtime) {
      const policyRuntime = previousPackagePolicyRuntime(runtime);
      managed = [createOpenCodeConfig(settings, policyRuntime), ...previousOpenCodeConfigs(settings, policyRuntime)].some(config => JSON.stringify(config) === actual);
    }
  }
  if (!configurationCurrent && !managed) {
    throw new Error('TwinCAT Assistant Core configuration modified: policy mismatch; restore or migrate the managed configuration');
  }
  return { configurationCurrent, runtime };
}

export async function verifyProfileConfiguration(actualConfig, settings) {
  return (await inspectProfileConfiguration(actualConfig, settings)).configurationCurrent;
}

// Each journal endpoint must pass both policy and reference checks before any write.
export async function verifyProfilePair(actualConfig, settings) {
  settings = validateSettings(settings);
  const { configurationCurrent, runtime } = await inspectProfileConfiguration(actualConfig, settings);
  return { configurationCurrent, files: await verifyProfileReferences(settings, runtime) };
}

async function verifyProfileReferences(settings, runtime) {
  const files = [];
  const uninstalled = runtime?.uninstalledPreviousPackage === true;
  // The retained inventory already checked this launcher if it existed.
  const legacyLauncherVerified = runtime && samePath(settings.knowledge?.executable, join(runtime.knowledgePackageRoot, LEGACY_KNOWLEDGE));
  const executable = uninstalled || legacyLauncherVerified ? undefined : settings.knowledge?.executable;
  const entrypoint = uninstalled ? undefined : settings.engineering?.entrypoint;
  for (const path of [executable, settings.knowledge?.config, entrypoint, settings.engineering?.config].filter(Boolean)) {
    const metadata = await lstat(path);
    if (!metadata.isFile()) throw new Error('Configured MCP path is not a regular file');
    files.push({ path, exists: true });
  }
  if (settings.engineering) {
    const config = await readJsonFile(settings.engineering.config);
    if (config?.engineering?.enabled !== true || config.engineering.backend !== 'configuredProjectFiles') {
      throw new Error('Engineering MCP requires the explicitly enabled configuredProjectFiles saved-file backend');
    }
    if (config.readOnly !== true || (config.writeAllowlist !== undefined && (!Array.isArray(config.writeAllowlist) || config.writeAllowlist.length !== 0))) {
      throw new Error('Engineering MCP configuration must be explicitly readOnly with no writeAllowlist');
    }
  }
  return files;
}

export async function inspectState(root, { recovery = true } = {}) {
  if (recovery) await (await import('./profile-update.mjs')).recoverProfile(root);
  const paths = statePaths(root);
  const settings = validateSettings(await readJsonFile(paths.settingsPath));
  const actualConfig = await readJsonFile(paths.configPath);
  for (const directory of [paths.root, dirname(paths.configPath), paths.home, paths.data, paths.cache, paths.state, paths.openchamber, paths.workspace]) {
    const metadata = await lstat(directory);
    if (!metadata.isDirectory() || metadata.isSymbolicLink()) throw new Error('State directory must not be replaced by a symlink');
  }
  const { configurationCurrent, files } = await verifyProfilePair(actualConfig, settings);
  return { configurationVerified: true, configurationCurrent, nativeEngineering: 'unavailable', corpus: settings.knowledge ? 'not_probed' : 'not_configured', modelCallsEnabled: settings.sourceCodeDisclosureAccepted === true && Boolean(settings.provider || settings.model), files, paths, settings };
}

export async function prepareChatWorkspace(root) {
  const status = await inspectState(root);
  // The pinned UI bootstraps its legacy chats location even with a relocated
  // OPENCHAMBER_DATA_DIR. Both roots must exist before the first browser login.
  // Walk one component at a time so an existing file or redirected directory
  // fails before any descendant is created. Existing chats are never replaced.
  for (const [base, segments] of [
    [status.paths.home, ['.config', 'openchamber', 'chats']],
    [status.paths.openchamber, ['chats']],
  ]) {
    let directory = base;
    for (const segment of segments) {
      directory = join(directory, segment);
      try { await mkdir(directory, { mode: 0o700 }); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
      const metadata = await lstat(directory);
      if (!metadata.isDirectory() || metadata.isSymbolicLink()) {
        throw new Error('Chat workspace must contain regular directories, not files or redirected directories');
      }
    }
  }
  // OpenChamber otherwise asks for a generic repository on first login. Its
  // default project is our empty private chat workspace, never the PLC folder.
  // Existing operator projects and all other preferences are preserved.
  const settingsPath = join(status.paths.openchamber, 'settings.json');
  let preferences;
  try { preferences = await readJsonFile(settingsPath); }
  catch (error) {
    if (!(await lstat(settingsPath).catch(failure => { if (failure.code === 'ENOENT') return null; throw failure; }))) preferences = {};
    else throw error;
  }
  if (!preferences || typeof preferences !== 'object' || Array.isArray(preferences)
      || (preferences.projects !== undefined && !Array.isArray(preferences.projects))) throw new Error('Invalid TwinCAT Assistant Chat project preferences');
  await installTwinCatThemes(status.paths.openchamber);
  await migrateTwinCatThemePreferences(status.paths.openchamber, readJsonFile);
  let value = withTwinCatThemes(preferences);
  if (!preferences.projects?.length) {
    const path = status.paths.workspace.replace(/\\/g, '/');
    const id = 'path_' + Buffer.from(path).toString('base64url');
    value = { ...value, projects: [{ id, path, label: 'TwinCAT Assistant', addedAt: Date.now(), lastOpenedAt: Date.now() }],
      activeProjectId: id, lastDirectory: path };
  }
  if (JSON.stringify(value) !== JSON.stringify(preferences)) {
    const temporary = join(status.paths.openchamber, '.workspace-' + randomUUID() + '.tmp');
    try {
      await exclusiveJson(temporary, value);
      await rename(temporary, settingsPath);
    } finally { await unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; }); }
  }
  await installTwinCatCommands(dirname(status.paths.configPath));
  return status;
}

export function runtimeEnvironment(root, input, inherited = process.env) {
  const settings = validateSettings(input);
  const paths = statePaths(root);
  const env = {};
  for (const key of ['PATH', 'Path', 'SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'TEMP', 'TMP', 'TMPDIR', 'LANG', 'LC_ALL']) {
    if (inherited[key] !== undefined) env[key] = inherited[key];
  }
  Object.assign(env, {
    HOME: paths.home, USERPROFILE: paths.home,
    APPDATA: paths.configPath.replace(/[\\/]opencode\.json$/, ''), LOCALAPPDATA: paths.data,
    XDG_CONFIG_HOME: dirname(paths.configPath), XDG_DATA_HOME: paths.data,
    XDG_CACHE_HOME: paths.cache, XDG_STATE_HOME: paths.state,
    OPENCODE_CONFIG_DIR: dirname(paths.configPath), OPENCHAMBER_DATA_DIR: paths.openchamber,
    OPENCHAMBER_RELAY_HOST: 'off', OPENCHAMBER_HOST: '127.0.0.1',
    OPENCHAMBER_OPENCODE_HOSTNAME: '127.0.0.1',
  });
  const keys = { openai: 'OPENAI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', google: 'GOOGLE_GENERATIVE_AI_API_KEY' };
  const key = keys[settings.provider ?? settings.model?.split('/')[0]];
  if (settings.sourceCodeDisclosureAccepted === true && key && inherited[key] !== undefined) env[key] = inherited[key];
  return env;
}
