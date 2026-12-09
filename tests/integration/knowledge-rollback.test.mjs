import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { createManifest } from '../../scripts/application-manifest.mjs';
import { EMBEDDED_PYTHON, KNOWLEDGE_MODULE, LEGACY_KNOWLEDGE } from '../../src/knowledge-command.mjs';

const exec = promisify(execFile);
const cleanup = { recursive: true, force: true, maxRetries: 12, retryDelay: 200 };
const candidateVersion = '0.2.3';
const released021 = '9bf728aeb6ce378a1a0ca37b380bf2b93645476d';
const helper = 'native/WindowsHost/bin/Release/net8.0-windows';
const releases = [
  '7dc06ea636c201f42583de9b6a91e80f107ed61a',
  'bd7572ef42bd1895eb3aaacb9b2c250e7ff37fb3',
  '408fb0a18c4ddf48b69610352bb264506e366ab3',
  '38913b1c63d43cdf18383869dc962ce422af8566',
  '1e3e0cb16e37e4a58f3ee22c7fdd6686b01bca4b',
  '8c482d72ff6110d72215f9b2c310a47084a90a4f',
  '201a9f0ccbbbc099ef5edc6a3675168c2f70536b',
  '95b2eab9b9d560e3a6752da4998a9d144f51165e',
  '60b3f037ed98c4631234de5f3a23e632c186aea0',
  '41a5a79e80f33baadb6afd383f43fd087c795834',
  '2ac20981aaa9d16d2bf7b184dcc063c2b026e46b',
  '23a35f1edfc7282c1fdbb1dd26c568bf67560bb5',
];
const policyCheckpoints = [
  '5704ba83c5966f327cf9b16797030c46dfe238e5',
  '714eff6144d05cd77d0111429da667873144833c',
  '9a269eb9b8f8d2e7f00d177b244589edc6fe0e28',
  '46f96a17697128721c6c1651a8a0f09dc2297d43',
];

const imports = `
  import { pathToFileURL } from 'node:url';
  import { join } from 'node:path';
  const [app, state, ...args] = process.argv.slice(1);
  const source = name => import(pathToFileURL(join(app,'src',name+'.mjs')));
`;
const prepare = `
  const { prepareNativeProject } = await source('native-mcp');
  console.log(JSON.stringify(await prepareNativeProject({
    state, mcpConfig: args[3] ?? join(app,'runtime/mcp/default-settings.json'), solution: args[0], project: args[1],
    ...(args[2] ? { twincatProject: args[2] } : {})
  })));
`;
const inspect = `
  const { inspectState } = await source('state');
  const { configurationCurrent, settings } = await inspectState(state);
  console.log(JSON.stringify({ configurationCurrent, executable: settings.knowledge.executable }));
`;

async function write(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
}
const json = (path, value) => write(path, JSON.stringify(value));

async function packaged(application, version, entries, revision, hostPayload) {
  await mkdir(application, { recursive: true });
  if (revision) {
    const archive = join(dirname(application), 'source.tar');
    await exec('git', ['archive', '--output=' + archive, revision, 'src', 'scripts/application-manifest.mjs'], { windowsHide: true });
    await exec('tar.exe', ['-xf', archive, '-C', application], { windowsHide: true });
  } else {
    await cp(resolve('src'), join(application,'src'), { recursive: true });
    await write(join(application,'scripts/application-manifest.mjs'), await readFile('scripts/application-manifest.mjs'));
  }
  const integrity = join(application,'src/package-integrity.mjs');
  await writeFile(integrity, (await readFile(integrity,'utf8')).replace('const requirePackage = false;', 'const requirePackage = true;'));
  await json(join(application,'src/package-runtime.json'), { version: 1 });
  await json(join(application,'runtime/mcp/default-settings.json'), { knowledge: {}, engineering: {} });
  for (const entry of [...entries, 'runtime/mcp/engineering/packages/mcp/dist/index.js']) {
    await write(join(application,entry), 'synthetic');
  }
  await mkdir(join(application,'runtime/node'), { recursive: true });
  await cp(process.execPath, join(application,'runtime/node/node.exe'));
  for (const file of ['WindowsHost.exe', 'WindowsHost.dll', 'WindowsHost.deps.json', 'WindowsHost.runtimeconfig.json']) {
    await mkdir(join(application,helper), { recursive: true });
    await cp(resolve(helper,file), join(application,helper,file));
  }
  if (hostPayload) await cp(hostPayload, join(application, 'host/x86'), { recursive: true });
  await createManifest(application, { version, architecture: process.arch });
}

async function writeExtensionSelector(application, version, targetId) {
  await json(join(dirname(application), 'extension', 'assistant-installation.json'), {
    schemaVersion: 1, targetId, version, applicationRoot: application,
  });
}

test('0.2.1 policy rollback and managed relocation accept each supported host target and reject mismatches', { skip: process.platform !== 'win32' }, async t => {
  const installation = await mkdtemp(join(tmpdir(), 'tc-rollback-targets-'));
  try {
    await cp(resolve('node_modules'), join(installation, 'node_modules'), {
      recursive: true, filter: path => !path.split(/[\\/]/).includes('.bin'),
    });
    const currentVersion = '0.2.2';
    const previousVersion = '0.2.1';
    const current = join(installation, 'versions', currentVersion, 'application');
    const target = join(installation, 'versions', previousVersion, 'application');
    const entries = [EMBEDDED_PYTHON, KNOWLEDGE_MODULE];
    await write(join(installation, '.assistant-install-root'), 'TwinCatAssistant installation v1');
    await packaged(current, currentVersion, entries);
    await packaged(target, previousVersion, entries, released021);
    const policyRunner = join(installation, 'rollback.ps1');
    await write(policyRunner, `
param([string]$PolicyScript, [string]$PackageScript, [string]$Current, [string]$Target,
      [string]$Profile, [string]$Installation, [string]$TargetId)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell/v1.0/Modules'
. $PackageScript
. $PolicyScript
$process = Start-PolicyRollback $Current $Target $Profile $Installation $TargetId
if (!$process) { throw 'Expected a running policy helper.' }
Stop-PolicyRollback $process $true
`);
    const runPolicy = (from, to, profile, root, targetId) => exec('powershell.exe', [
      '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', policyRunner,
      '-PolicyScript', resolve('scripts/installer/PolicyRollback.ps1'),
      '-PackageScript', resolve('scripts/installer/PackageContract.ps1'),
      '-Current', from, '-Target', to, '-Profile', profile, '-Installation', root,
      ...(targetId ? ['-TargetId', targetId] : []),
    ], { windowsHide: true, timeout: 60000 });
    const select = async targetId => {
      await json(join(installation, 'state.json'), { targetId, current: currentVersion, previous: previousVersion });
      await writeExtensionSelector(current, currentVersion, targetId);
      await writeExtensionSelector(target, previousVersion, targetId);
    };
    const rollback = (profile, expectedTargetId) => exec(join(current, 'runtime/node/node.exe'), [
      '--input-type=module', '-e', imports + `
        const { holdPolicyRollback } = await source('rollback-policy');
        await holdPolicyRollback({ state, target: args[0], installation: args[1], ...(args[2] ? { targetId: args[2] } : {}) }, () => console.log('ready'));
      `, current, profile, target, installation, ...(expectedTargetId ? [expectedTargetId] : []),
    ], { windowsHide: true, timeout: 60000 });
    const solution = join(installation, 'Synthetic.sln');
    const project = join(installation, 'Synthetic.plcproj');
    const owningProject = join(installation, 'Synthetic.tsproj');
    for (const path of [solution, project, owningProject]) await write(path, 'synthetic');
    for (const id of ['tcxaeshell-x86-tc4024', 'tcxaeshell-x86-tc4026', 'tcxaeshell64-amd64-tc4026']) {
      await t.test(id, async () => {
        const profile = join(installation, 'profile-' + id);
        await select(id);
        // Exercise managed profile relocation across an upgrade on each target.
        await json(join(installation, 'state.json'), { targetId: id, current: previousVersion, previous: null });
        await exec(join(target, 'runtime/node/node.exe'), [
          '--input-type=module', '-e', imports + `const { initializeState } = await source('state'); await initializeState(state, {});`,
          target, profile,
        ], { windowsHide: true, timeout: 60000 });
        const before = JSON.parse((await exec(join(target, 'runtime/node/node.exe'), [
          '--input-type=module', '-e', imports + prepare, target, profile, solution, project, owningProject,
        ], { windowsHide: true, timeout: 60000 })).stdout);
        await select(id);
        const after = JSON.parse((await exec(join(current, 'runtime/node/node.exe'), [
          '--input-type=module', '-e', imports + prepare, current, profile, solution, project, owningProject,
        ], { windowsHide: true, timeout: 60000 })).stdout);
        assert.equal(after.workspace, before.workspace);
        const relocated = JSON.parse((await exec(join(current, 'runtime/node/node.exe'), [
          '--input-type=module', '-e', imports + inspect, current, profile,
        ], { windowsHide: true, timeout: 60000 })).stdout);
        assert.equal(relocated.configurationCurrent, true);
        assert.equal(relocated.executable, join(current, EMBEDDED_PYTHON));
        // The current CLI supports both envelopes. The installer uses the extended one
        // when it has a bound target ID and the installed helper supports it.
        await runPolicy(current, target, profile, installation, id === 'tcxaeshell-x86-tc4024' ? undefined : id);
      });
    }
    await t.test('refuses a supported-to-supported target mismatch between state and retained extension selector', async () => {
      await select('tcxaeshell64-amd64-tc4026');
      await writeExtensionSelector(target, previousVersion, 'tcxaeshell-x86-tc4026');
      await assert.rejects(() => rollback(join(installation, 'profile-mismatch'), 'tcxaeshell64-amd64-tc4026'), /Rollback selection mismatch/);
    });
    await t.test('refuses a supported-to-supported expected targetId mismatch', async () => {
      await select('tcxaeshell64-amd64-tc4026');
      await assert.rejects(() => rollback(join(installation, 'profile-expected'), 'tcxaeshell-x86-tc4026'), /Rollback selection mismatch/);
    });
    await t.test('refuses an extra key in the retained extension selector before policy changes', async () => {
      const id = 'tcxaeshell64-amd64-tc4026';
      await select(id);
      const selector = join(dirname(target), 'extension', 'assistant-installation.json');
      await json(selector, { ...JSON.parse(await readFile(selector, 'utf8')), unexpected: true });
      await assert.rejects(() => rollback(join(installation, 'profile-extra-selector-key'), id), /Rollback selection mismatch/);
    });
    await t.test('refuses an unrecognized host target', async () => {
      await select('visualstudio-2022-amd64');
      await assert.rejects(() => rollback(join(installation, 'profile-unknown')), /Rollback selection mismatch/);
    });
    await t.test('the installer rolls back the released 0.2.1 helper and swaps to 0.2.0', async () => {
      const root = join(installation, 'released-rollback');
      const from = join(root, 'versions', '0.2.1', 'application');
      const to = join(root, 'versions', '0.2.0', 'application');
      const profile = join(root, 'profile');
      const hostRoot = join(root, 'fixture-host');
      const extensions = join(hostRoot, 'Common7', 'IDE', 'Extensions');
      const liveExtension = join(extensions, 'TwinCatAssistant.Native.X86');
      const hostPayload = join(root, 'host-payload');
      const interop = join(root, 'TCatSysManagerLib.dll');
      const targetId = 'tcxaeshell-x86-tc4024';
      const statePath = join(root, 'state.json');
      const compiler = join(process.env.WINDIR, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
      const interopSource = join(root, 'interop.cs');
      const hostSource = join(root, 'host.cs');
      await write(interopSource, 'public class InteropType {}');
      await write(hostSource, 'public class HostType { public InteropType Value; }');
      await exec(compiler, ['/nologo', '/target:library', '/out:' + interop, interopSource], { windowsHide: true });
      await mkdir(hostPayload);
      await exec(compiler, [
        '/nologo', '/target:library', '/reference:' + interop,
        '/out:' + join(hostPayload, 'TwinCatAssistant.IdeHost.dll'), hostSource,
      ], { windowsHide: true });
      await cp(resolve('native/IdeHost/X86/source.extension.vsixmanifest'), join(hostPayload, 'extension.vsixmanifest'));
      for (const [app, version, revision] of [
        [from, '0.2.1', released021],
        [to, '0.2.0', '9a269eb9b8f8d2e7f00d177b244589edc6fe0e28'],
      ]) {
        await packaged(app, version, entries, revision, hostPayload);
        const snapshot = join(dirname(app), 'extension');
        await cp(hostPayload, snapshot, { recursive: true });
        await cp(interop, join(snapshot, 'TCatSysManagerLib.dll'));
        await write(join(snapshot, '.assistant-owner'), `${targetId}\n${version}\n`);
        await writeExtensionSelector(app, version, targetId);
      }
      await write(join(extensions, 'extensions.configurationchanged'), 'fixture');
      await cp(join(dirname(from), 'extension'), liveExtension, { recursive: true });
      await write(join(root, '.assistant-install-root'), 'TwinCatAssistant installation v1');
      await json(statePath, { targetId, hostRoot, current: '0.2.1', previous: '0.2.0', policyStateRoot: profile });
      await exec(join(from, 'runtime/node/node.exe'), [
        '--input-type=module', '-e', imports + `
          const { initializeState } = await source('state');
          await initializeState(state, { knowledge: { executable: join(app, args[0]) } });
        `, from, profile, EMBEDDED_PYTHON,
      ], { windowsHide: true, timeout: 60000 });
      const transactionRunner = join(root, 'transaction.ps1');
      await write(transactionRunner, `
param([string]$TransactionScript, [string]$TargetsPath, [string]$Root, [string]$HostRoot,
      [string]$Interop, [string]$Profile, [string]$TargetId)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell/v1.0/Modules'
. $TransactionScript
function Assert-HostClosed([string]$executable) {
    if ($executable -cne (Join-Path $HostRoot 'Common7/IDE/TcXaeShell.exe')) { throw 'Expected the synthetic host.' }
}
$target = (Get-Content -LiteralPath $TargetsPath -Raw | ConvertFrom-Json).targets | Where-Object id -CEQ $TargetId
$statePath = Join-Path $Root 'state.json'
$state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
try { $state | Add-Member -NotePropertyName policyUserSid -NotePropertyValue $identity.User.Value }
finally { $identity.Dispose() }
[IO.File]::WriteAllText($statePath, ($state | ConvertTo-Json))
$null = Invoke-HostTransaction -Action Rollback -InstallRoot $Root -HostRoot $HostRoot -Interop $Interop -Target $target -PolicyStateRoot $Profile
`);
      await exec('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', transactionRunner,
        '-TransactionScript', resolve('scripts/installer/HostTransaction.ps1'),
        '-TargetsPath', resolve('native/host-targets.json'),
        '-Root', root, '-HostRoot', hostRoot, '-Interop', interop, '-Profile', profile, '-TargetId', targetId,
      ], { windowsHide: true, timeout: 60000 });
      const state = JSON.parse(await readFile(statePath, 'utf8'));
      assert.equal(state.current, '0.2.0');
      assert.equal(state.previous, '0.2.1');
      assert.equal(state.targetId, targetId);
      assert.equal(JSON.parse(await readFile(join(liveExtension, 'assistant-installation.json'), 'utf8')).applicationRoot, to);
      await assert.rejects(readFile(join(root, 'transaction.pending')), { code: 'ENOENT' });
      const { stdout } = await exec(join(to, 'runtime/node/node.exe'), [
        '--input-type=module', '-e', imports + inspect, to, profile,
      ], { windowsHide: true, timeout: 60000 });
      assert.deepEqual(JSON.parse(stdout), { configurationCurrent: true, executable: join(to, EMBEDDED_PYTHON) });
    });
  } finally { await rm(installation, cleanup); }
});

test('clean 0.2.2 reinstall relocates a 0.2.1 profile and project across host targets', {
  skip: process.platform !== 'win32', timeout: 120000,
}, async () => {
  const installation = await mkdtemp(join(tmpdir(), 'tc-reinstall-'));
  try {
    await cp(resolve('node_modules'), join(installation, 'node_modules'), {
      recursive: true, filter: path => !path.split(/[\\/]/).includes('.bin'),
    });
    const old = join(installation, 'versions', '0.2.1', 'application');
    const current = join(installation, 'versions', candidateVersion, 'application');
    const oldTarget = 'tcxaeshell-x86-tc4026';
    const currentTarget = 'tcxaeshell64-amd64-tc4026';
    const state = join(installation, 'operator-state');
    const directState = join(installation, 'direct-profile');
    const solution = join(installation, 'Synthetic.sln');
    const project = join(installation, 'Synthetic.plcproj');
    const owningProject = join(installation, 'Synthetic.tsproj');
    const userKnowledge = join(installation, 'corpus.toml');
    const userEngineering = join(installation, 'saved-files.json');
    const engineeringEntry = 'runtime/mcp/engineering/packages/mcp/dist/index.js';
    const select = (current, targetId) => json(join(installation, 'state.json'), { current, previous: null, targetId });
    const launch = async (app, profile, body, ...args) => JSON.parse((await exec(join(app, 'runtime/node/node.exe'), [
      '--input-type=module', '-e', imports + body, app, profile, ...args,
    ], { windowsHide: true, timeout: 60000 })).stdout);
    const initialize = `
      const { initializeState } = await source('state');
      await initializeState(state, JSON.parse(args[0]));
      console.log('{}');
    `;
    const upgrade = `
      const { upgradeProfileConfiguration } = await source('profile-update');
      console.log(JSON.stringify(await upgradeProfileConfiguration(state)));
    `;
    const projectArgs = [solution, project, owningProject];
    for (const path of projectArgs) await write(path, 'synthetic');
    await write(userKnowledge, '# Operator-owned corpus configuration\n');
    await json(userEngineering, { engineering: { enabled: true, backend: 'configuredProjectFiles' }, readOnly: true });
    await write(join(installation, '.assistant-install-root'), 'TwinCatAssistant installation v1');
    await packaged(old, '0.2.1', [EMBEDDED_PYTHON, KNOWLEDGE_MODULE], released021);
    await writeExtensionSelector(old, '0.2.1', oldTarget);
    await select('0.2.1', oldTarget);
    const consent = { provider: 'openai', model: 'openai/fixture-model', sourceCodeDisclosureAccepted: true };
    await launch(old, state, initialize, JSON.stringify(consent));
    const before = await launch(old, state, prepare, ...projectArgs);
    const receiptPath = join(before.workspace, 'project.json');
    const projectPolicyPath = join(before.workspace, 'opencode.json');
    const journalPath = join(before.workspace, '.configuration.json');
    const beforeReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    const customMcp = join(installation, 'mcp-settings.json');
    await json(customMcp, { knowledge: { config: userKnowledge }, engineering: {} });
    await launch(old, state, prepare, ...projectArgs, customMcp);
    const afterReceipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    assert.notDeepEqual(beforeReceipt.settings, afterReceipt.settings);
    const oldProjectPolicy = await readFile(projectPolicyPath);
    // Leave the new policy and the old receipt, as if 0.2.1 stopped between writes.
    await json(receiptPath, beforeReceipt);
    await json(journalPath, { version: 1, solution: beforeReceipt.solution, project: beforeReceipt.project,
      before: beforeReceipt.settings, after: afterReceipt.settings });
    await launch(old, directState, initialize, JSON.stringify({
      knowledge: { executable: join(old, EMBEDDED_PYTHON), config: userKnowledge },
      engineering: { entrypoint: join(old, engineeringEntry), config: userEngineering },
    }));

    const historyPath = join(state, 'data', 'opencode', 'opencode.db');
    await mkdir(dirname(historyPath), { recursive: true });
    const history = new DatabaseSync(historyPath);
    try {
      history.exec(`
        CREATE TABLE session_v2 (id TEXT PRIMARY KEY, directory TEXT);
        CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, data TEXT);
      `);
      history.prepare('INSERT INTO session_v2 VALUES (?, ?)').run('ses_reinstall', before.workspace);
      history.prepare('INSERT INTO session_message VALUES (?, ?, ?)').run('msg_reinstall', 'ses_reinstall', 'Existing project chat');
    } finally { history.close(); }
    const workspaceDocs = join(before.workspace, 'project-docs.json');
    await json(workspaceDocs, { version: 1, folders: [installation], exclusions: ['*.bak'] });
    const retainedFiles = [historyPath, workspaceDocs, join(before.workspace, 'engineering.json'),
      join(state, 'knowledge', 'knowledge.toml'), userKnowledge, userEngineering];
    const retainedBytes = await Promise.all(retainedFiles.map(path => readFile(path)));
    const oldProfileFiles = [join(state, 'settings.json'), join(state, 'config', 'opencode.json')];
    const oldProfileBytes = await Promise.all(oldProfileFiles.map(path => readFile(path)));

    await rm(dirname(old), cleanup);
    await assert.rejects(lstat(dirname(old)), { code: 'ENOENT' });
    await packaged(current, candidateVersion, [EMBEDDED_PYTHON, KNOWLEDGE_MODULE]);
    await writeExtensionSelector(current, candidateVersion, currentTarget);
    await select(candidateVersion, currentTarget);

    for (const config of [userKnowledge, userEngineering]) {
      await rename(config, config + '.saved');
      try { await assert.rejects(launch(current, directState, upgrade), /ENOENT/); }
      finally { await rename(config + '.saved', config); }
    }
    assert.equal(await launch(current, directState, upgrade), true);
    const direct = JSON.parse(await readFile(join(directState, 'settings.json'), 'utf8'));
    assert.deepEqual(direct.knowledge, { executable: join(current, EMBEDDED_PYTHON), config: userKnowledge });
    assert.deepEqual(direct.engineering, { entrypoint: join(current, engineeringEntry), config: userEngineering });
    assert.equal(await launch(current, state, upgrade), true);

    const tampered = JSON.parse(oldProjectPolicy);
    tampered.mcp.servers.engineering.timeout.execution += 1;
    await json(projectPolicyPath, tampered);
    await assert.rejects(launch(current, state, prepare, ...projectArgs), /Project configuration modified/);
    await write(projectPolicyPath, oldProjectPolicy);
    await rm(receiptPath);
    await assert.rejects(launch(current, state, prepare, ...projectArgs), /Project configuration modified/);
    await assert.rejects(lstat(receiptPath), { code: 'ENOENT' });
    await json(receiptPath, beforeReceipt);
    // Exercise the native entry point when it is first to see the old global profile.
    for (const [index, path] of oldProfileFiles.entries()) await write(path, oldProfileBytes[index]);
    const after = await launch(current, state, prepare, ...projectArgs);
    assert.equal(after.workspace, before.workspace);
    assert.deepEqual(await launch(current, state, inspect), {
      configurationCurrent: true, executable: join(current, EMBEDDED_PYTHON),
    });
    const profileSettings = JSON.parse(await readFile(oldProfileFiles[0], 'utf8'));
    for (const [key, value] of Object.entries(consent)) assert.equal(profileSettings[key], value);
    await assert.rejects(lstat(journalPath), { code: 'ENOENT' });
    const receipt = JSON.parse(await readFile(receiptPath, 'utf8'));
    assert.equal(receipt.settings.knowledge.executable, join(current, EMBEDDED_PYTHON));
    assert.equal(receipt.settings.engineering.entrypoint, join(current, engineeringEntry));
    for (const policy of [oldProfileFiles[1], projectPolicyPath, join(directState, 'config', 'opencode.json')]) {
      const contents = await readFile(policy, 'utf8');
      assert.equal(contents.includes(JSON.stringify(old).slice(1, -1)), false);
      const { mcp: { servers } } = JSON.parse(contents);
      for (const { command } of Object.values(servers)) assert.ok(command[0].startsWith(current + '\\'));
    }
    assert.deepEqual(await Promise.all(retainedFiles.map(path => readFile(path))), retainedBytes);
    assert.equal(await launch(current, state, upgrade), false);
    assert.equal((await launch(current, state, prepare, ...projectArgs)).workspace, before.workspace);
  } finally { await rm(installation, cleanup); }
});

test('C0, Beta 6–17 and 0.2.0 round-trip through the current policy', {
  skip: process.platform !== 'win32', timeout: 720000,
}, async t => {
  const parent = await mkdtemp(join(tmpdir(),'tc-knowledge-rollback-'));
  try {
    // Both fixture runtimes resolve the current locked test dependencies.
    await cp(resolve('node_modules'), join(parent,'node_modules'), {
      recursive: true, filter: path => !path.split(/[\\/]/).includes('.bin'),
    });
    for (const [index, revision] of [...releases, ...policyCheckpoints].entries()) {
      const beforeFocus = index === releases.length;
      const beforeBatch = index === releases.length + 1;
      const beforeProjectDocs = index === releases.length + 2;
      const c0 = index === releases.length + 3;
      const beta = index < releases.length ? index + 6 : 16;
      const release = c0 ? 'C0' : beforeProjectDocs ? '0.2.0' : beforeBatch ? 'Slice 2 before staged change-sets'
        : beforeFocus ? 'Policy before active-object focus' : 'Beta ' + beta;
      await t.test(release, async () => {
        const installation = join(parent, 'release-' + index);
        const oldVersion = c0 ? '0.1.0-dev.1' : beforeProjectDocs ? '0.2.0' : '0.2.0-beta.' + beta;
        const oldEntry = !c0 && beta >= 15 ? EMBEDDED_PYTHON : LEGACY_KNOWLEDGE;
        const old = join(installation,'versions',oldVersion,'application');
        const current = join(installation,'versions',candidateVersion,'application');
        const state = join(installation,'profile');
        const solution = join(installation,'Synthetic.sln');
        const project = join(installation,'Synthetic.plcproj');
        const owningProject = join(installation,'Synthetic.tsproj');
        const select = (current, previous) => json(join(installation,'state.json'), {
          targetId: 'tcxaeshell-x86-tc4024', current, previous,
        });
        const run = async (app, body, ...args) => JSON.parse((await exec(join(app,'runtime/node/node.exe'),
          ['--input-type=module','-e',imports + body,app,state,...args],
          { windowsHide: true, timeout: 60000, env: { ...process.env,
            DOTNET_ROOT: process.env.TC_TEST_DOTNET_ROOT ?? process.env.DOTNET_ROOT,
          } })).stdout);
        try {
          for (const path of [solution, project, owningProject]) await write(path, 'synthetic');
          await write(join(installation,'.assistant-install-root'), 'TwinCatAssistant installation v1');
          await packaged(old, oldVersion, [...new Set([oldEntry, EMBEDDED_PYTHON, KNOWLEDGE_MODULE])], revision);
          await packaged(current, candidateVersion, [EMBEDDED_PYTHON, KNOWLEDGE_MODULE]);
          await writeExtensionSelector(old, oldVersion, 'tcxaeshell-x86-tc4024');
          await writeExtensionSelector(current, candidateVersion, 'tcxaeshell-x86-tc4024');
          await select(oldVersion, null);
          await run(old, `const { initializeState } = await source('state'); await initializeState(state,{}); console.log('{}');`);
          const before = await run(old, prepare, solution, project);
          const history = join(before.workspace,'synthetic-history.txt');
          await write(history, 'preserved');
          const policyPaths = [join(state, 'config', 'opencode.json'), join(before.workspace, 'opencode.json')];
          const promptTexts = async () => Promise.all(policyPaths.map(async path => {
            const { agents } = JSON.parse(await readFile(path, 'utf8'));
            return Object.fromEntries(Object.entries(agents).map(([id, agent]) => [id, agent.system]));
          }));
          const releasedPrompts = await promptTexts();
          const policyTexts = () => Promise.all(policyPaths.map(path => readFile(path, 'utf8').then(JSON.parse)));
          const releasedPolicies = c0 || beforeProjectDocs || beforeBatch || beta === 17 ? await policyTexts() : null;

          const assertTimeouts = async (catalog, execution) => {
            for (const dir of [join(state, 'config'), before.workspace]) {
              const { mcp } = JSON.parse(await readFile(join(dir, 'opencode.json'), 'utf8'));
              assert.deepEqual(mcp.servers.knowledge.timeout, { startup: 600000, catalog, execution });
            }
          };
          const priorTimeouts = beforeFocus || beforeBatch || beforeProjectDocs || beta === 17 ? [60000, 90000] : [15000, 30000];
          await assertTimeouts(...priorTimeouts);
          const projectDocs = join(before.workspace, 'project-docs.json');
          await json(projectDocs, { version: 1, folders: [installation], exclusions: ['*.bak'] });
          const folderSelection = await readFile(projectDocs);
          const currentProjectArgs = [solution, project, owningProject];
          const engineeringPath = join(before.workspace, 'engineering.json');
          const readEngineering = () => readFile(engineeringPath, 'utf8').then(JSON.parse);
          const plcOnly = c0 ? await readEngineering() : null;
          const assertProjectDocs = async enabled => {
            const [general, projectPolicy] = await policyTexts();
            assert.equal(general.mcp.servers.project_docs, undefined);
            assert.deepEqual(projectPolicy.mcp.servers.project_docs?.command, enabled
              ? [join(current, 'runtime/node/node.exe'), join(current, 'src/project-docs-mcp.mjs'), projectDocs] : undefined);
            assert.deepEqual(await readFile(projectDocs), folderSelection);
          };
          await select(candidateVersion, oldVersion);
          assert.equal((await run(current, prepare, ...currentProjectArgs)).workspace, before.workspace);
          if (c0) assert.deepEqual((await readEngineering()).engineering.projectFiles, [
            { path: owningProject.toLowerCase(), type: 'sysManager' },
            ...plcOnly.engineering.projectFiles,
          ]);
          await assertProjectDocs(true);
          await assertTimeouts(60000, 90000);
          assert.match((await promptTexts())[1]['twincat-readonly'], /Read the source directly before asking for an attachment/);
          assert.match((await promptTexts())[0]['twincat-editor'], /engineering_editor_plc_source_apply_batch/);
          assert.deepEqual(await run(current, inspect), {
            configurationCurrent: true, executable: join(current,EMBEDDED_PYTHON),
          });
          let offline;
          if (beta === 14) {
            const files = ['Offline.sln', 'Offline.plcproj', 'Offline.tsproj'].map(file => join(installation, 'offline', file));
            for (const file of files) await write(file, 'synthetic');
            const { workspace } = await run(current, prepare, ...files);
            assert.notEqual(workspace, before.workspace);
            const engineering = join(workspace, 'engineering.json');
            offline = { files, workspace, engineering, policy: await readFile(engineering, 'utf8') };
            await rm(files[2]);
          }
          await run(current, `
            const { holdPolicyRollback } = await source('rollback-policy');
            await holdPolicyRollback({ state, target: args[0], installation: args[1] }, () => console.log('{}'));
          `, old, installation);

          await select(oldVersion, candidateVersion);
          if (c0) assert.deepEqual(await readEngineering(), plcOnly);
          await assertTimeouts(...priorTimeouts);
          await assertProjectDocs(false);
          assert.deepEqual(await promptTexts(), releasedPrompts);
          if (releasedPolicies) assert.deepEqual(await policyTexts(), releasedPolicies);
          assert.deepEqual(await run(old, inspect), {
            configurationCurrent: true, executable: join(old,oldEntry),
          });
          if (offline) {
            assert.equal(await readFile(offline.engineering, 'utf8'), offline.policy);
            const receipt = JSON.parse(await readFile(join(offline.workspace, 'project.json'), 'utf8'));
            const config = JSON.parse(await readFile(join(offline.workspace, 'opencode.json'), 'utf8'));
            assert.equal(receipt.settings.knowledge.executable, join(old, LEGACY_KNOWLEDGE));
            assert.deepEqual(config.mcp.servers.knowledge.command, [
              join(old, 'runtime/node/node.exe'), join(old, 'src/knowledge-client.mjs'), receipt.settings.knowledge.bridge,
            ]);
            await assert.rejects(run(old, prepare, ...offline.files), /ENOENT/);
          }
          const oldProjectArgs = !c0 && beta >= 13 ? [solution, project, owningProject] : [solution, project];
          assert.equal((await run(old, prepare, ...oldProjectArgs)).workspace, before.workspace);

          await select(candidateVersion, oldVersion);
          assert.equal((await run(current, prepare, ...currentProjectArgs)).workspace, before.workspace);
          await assertProjectDocs(true);
          await assertTimeouts(60000, 90000);
          assert.deepEqual(await run(current, inspect), {
            configurationCurrent: true, executable: join(current,EMBEDDED_PYTHON),
          });
          assert.equal(await readFile(history,'utf8'), 'preserved');
        } finally { await rm(installation, cleanup); }
      });
    }
  } finally { await rm(parent, cleanup); }
});
