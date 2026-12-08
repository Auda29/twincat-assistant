import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, lstat, mkdir, mkdtemp, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { EMBEDDED_PYTHON, KNOWLEDGE_MODULE, LEGACY_KNOWLEDGE } from '../../src/knowledge-command.mjs';
import { createManifest, verifyIdeHostPayloads, verifyManifest } from '../../scripts/application-manifest.mjs';
import { ANALYSIS_PROFILE } from '../../src/agent-prompts.mjs';
import { runtimeEnvironment as checkoutRuntimeEnvironment } from '../../src/state.mjs';

const run = promisify(execFile);
const repo = resolve('.');
const sdk = resolve(process.env.TC_TEST_DOTNET_ROOT ?? 'local-data/dotnet8');
const helper = resolve('native/WindowsHost/bin/Release/net8.0-windows');
const canRunFixture = process.platform === 'win32' && existsSync(join(sdk, 'dotnet.exe')) && existsSync(join(helper, 'WindowsHost.exe'));
const env = Object.fromEntries(['SystemRoot','WINDIR','PATH','Path','PATHEXT','COMSPEC','TEMP','TMP','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramW6432','CommonProgramFiles','CommonProgramFiles(x86)','CommonProgramW6432','ProgramData','ALLUSERSPROFILE','OS','PROCESSOR_ARCHITECTURE'].filter(k => process.env[k] !== undefined).map(k => [k, process.env[k]]));
env.DOTNET_ROOT = sdk;

test('built package verification requires both host payloads and the same reviewed provider', () => {
  const provider = 'TwinCatMcp.Engineering.Host.dll';
  const files = [{ path: 'runtime/mcp/engineering/native/host/' + provider, sha256: 'a'.repeat(64) }];
  for (const [directory, runtime] of [['host/x86', 'win-x86'], ['host/amd64', 'win-x64']]) {
    for (const name of ['extension.vsixmanifest', 'TwinCatAssistant.IdeHost.dll', 'TwinCatAssistant.IdeHost.pkgdef',
      'Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.Wpf.dll', 'Microsoft.Web.WebView2.WinForms.dll',
      'en/TwinCatAssistant.IdeHost.resources.dll', `runtimes/${runtime}/native/WebView2Loader.dll`, provider])
      files.push({ path: directory + '/' + name, sha256: 'a'.repeat(64) });
  }
  verifyIdeHostPayloads({ files });
  for (const [directory, runtime] of [['host/x86', 'win-x86'], ['host/amd64', 'win-x64']]) {
    const loader = `${directory}/runtimes/${runtime}/native/WebView2Loader.dll`;
    assert.throws(() => verifyIdeHostPayloads({ files: files.filter(file => file.path !== loader) }), { message: 'Missing packaged IDE host asset: ' + loader });
    assert.throws(() => verifyIdeHostPayloads({ files: files.map(file => file.path === directory + '/' + provider
      ? { ...file, sha256: 'b'.repeat(64) } : file) }), { message: 'Packaged Engineering provider differs from the reviewed input: ' + directory });
  }
});

async function freePort() {
  const server = createServer(); await new Promise(r => server.listen(0, '127.0.0.1', r));
  const port = server.address().port; await new Promise(r => server.close(r)); return port;
}
async function fixture(parent) {
  const stage = join(parent, 'stage'); await mkdir(stage);
  await cp(join(repo, 'src'), join(stage, 'src'), { recursive: true });
  await cp(join(repo, 'node_modules'), join(stage, 'node_modules'), { recursive: true, filter: source => !source.split(/[\\/]/).includes('.bin') });
  await mkdir(join(stage, 'scripts'), { recursive: true });
  await cp(join(repo, 'scripts/application-manifest.mjs'), join(stage, 'scripts/application-manifest.mjs'));
  await cp(join(repo, 'package.json'), join(stage, 'package.json'));
  await mkdir(join(stage, 'upstream'), { recursive: true });
  await cp(join(repo, 'upstream/source-lock.json'), join(stage, 'upstream/source-lock.json'));
  const integrity = join(stage, 'src/package-integrity.mjs');
  await writeFile(integrity, (await readFile(integrity, 'utf8')).replace('const requirePackage = false;', 'const requirePackage = true;'));
  await writeFile(join(stage, 'src/package-runtime.json'), '{"version":1}\n');
  const fixtureDir = join(parent, 'fixture'); await mkdir(fixtureDir);
  await writeFile(join(fixtureDir, 'fixture.csproj'), '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><OutputType>Exe</OutputType><TargetFramework>net8.0</TargetFramework><AssemblyName>opencode</AssemblyName></PropertyGroup></Project>');
  await writeFile(join(fixtureDir, 'Program.cs'), 'System.Console.WriteLine("2.0.23");');
  await run(join(sdk, 'dotnet.exe'), ['build', join(fixtureDir, 'fixture.csproj'), '-o', join(fixtureDir, 'out'), '--nologo'], { env: { ...env, USERPROFILE: parent, HOMEDRIVE: parent.slice(0, 2), HOMEPATH: parent.slice(2), APPDATA: parent, LOCALAPPDATA: parent, NUGET_PACKAGES: join(parent, 'nuget'), DOTNET_CLI_HOME: parent, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_GENERATE_ASPNET_CERTIFICATE: 'false' }, cwd: parent });
  await mkdir(join(stage, 'runtime/opencode'), { recursive: true });
  await mkdir(join(stage, 'runtime/node'), { recursive: true });
  await cp(process.execPath, join(stage, 'runtime/node/node.exe'));
  const mcp = join(stage, 'runtime/mcp');
  await mkdir(join(mcp, 'knowledge'), { recursive: true });
  await mkdir(join(mcp, 'engineering/packages/mcp/dist'), { recursive: true });
  for (const entry of [EMBEDDED_PYTHON, KNOWLEDGE_MODULE]) {
    const path = join(stage, entry);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, 'synthetic fixture');
  }
  await writeFile(join(mcp, 'engineering/packages/mcp/dist/index.js'), '// synthetic fixture');
  await writeFile(join(mcp, 'default-settings.json'), '{"knowledge":{},"engineering":{}}');
  for (const name of ['opencode.exe','opencode.dll','opencode.deps.json','opencode.runtimeconfig.json']) await cp(join(fixtureDir, 'out', name), join(stage, 'runtime/opencode', name));
  const destination = join(stage, 'native/WindowsHost/bin/Release/net8.0-windows'); await mkdir(destination, { recursive: true });
  for (const name of ['WindowsHost.exe','WindowsHost.dll','WindowsHost.deps.json','WindowsHost.runtimeconfig.json']) await cp(join(helper, name), join(destination, name));
  const web = join(stage, 'upstream/node_modules/@openchamber/web/bin'); await mkdir(web, { recursive: true });
  await writeFile(join(web, 'cli.js'), `import http from 'node:http';
    if (process.argv.includes('--version')) console.log('2.1.1');
    else { const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
      http.createServer((req,res) => { res.writeHead(401, {'content-type':'application/json'}); res.end(JSON.stringify({authenticated:false,locked:true})); }).listen(port, '127.0.0.1'); }
  `);
  await writeFile(join(stage, 'upstream/node_modules/@openchamber/web/package.json'), '{"type":"module"}');
  await createManifest(stage, { version: '0.1.0-fixture', architecture: process.arch });
  const moved = join(parent, 'relocated'); await rename(stage, moved); return moved;
}

test('relocated package resolves and starts the protected launcher with synthetic state and processes', { skip: !canRunFixture, timeout: 120000 }, async () => {
  const parent = await mkdtemp(join(tmpdir(), 'tc-package-'));
  let child;
  try {
    const root = await fixture(parent);
    const lookup = await run(process.execPath, ['--input-type=module', '-e', `const x=await import(${JSON.stringify('file:///' )}+process.argv[1].replaceAll('\\\\','/')); console.log(JSON.stringify(await x.runtimePaths()));`, join(root, 'src/runtime-paths.mjs')], { env, cwd: parent });
    const paths = JSON.parse(lookup.stdout); assert.equal(paths.opencode, join(root, 'runtime/opencode/opencode.exe')); assert.equal(paths.sourceContract, 1);
    const node = join(root, 'runtime/node/node.exe');
    const corpus = join(parent, 'corpus.toml'); await writeFile(corpus, '# synthetic corpus configuration');
    const mcpSettings = join(parent, 'old-mcp.json');
    await writeFile(mcpSettings, JSON.stringify({ knowledge: { executable: join(parent, 'removed-dev-knowledge.exe'), config: corpus }, engineering: { entrypoint: join(parent, 'removed-dev-engineering.js') } }));
    const resolved = await run(node, ['--input-type=module', '-e', `const x=await import(${JSON.stringify('file:///')}+process.argv[2].replaceAll('\\\\','/')); console.log(JSON.stringify(await x.readNativeMcpSettings(process.argv[3])));`, 'fixture', join(root, 'src/native-mcp.mjs'), mcpSettings], { env, cwd: parent, timeout: 30000 });
    const settings = JSON.parse(resolved.stdout);
    assert.equal(settings.knowledge.executable, join(root, EMBEDDED_PYTHON)); assert.equal(settings.knowledge.config, corpus);
    assert.equal(settings.engineering.entrypoint, join(root, 'runtime/mcp/engineering/packages/mcp/dist/index.js'));
    await assert.rejects(run(process.execPath, ['--input-type=module', '-e', `const x=await import(${JSON.stringify('file:///')}+process.argv[1].replaceAll('\\\\','/')); await x.runtimePaths('distribution');`, join(root, 'src/runtime-paths.mjs')], { env, cwd: parent }));
    const state = join(parent, 'state'); const port = await freePort();
    child = spawn(node, [join(root, 'src/native-chat.mjs')], { env, cwd: parent, stdio: ['pipe','pipe','pipe'], windowsHide: true });
    let out = '', err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    child.stdin.write(JSON.stringify({ state, port, password: 'synthetic-password-123' }) + '\n');
    const limit = Date.now() + 30000;
    while (!out.includes('\n') && child.exitCode === null && Date.now() < limit) await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(JSON.parse(out.trim()), { status: 'ready', port }, err);
    const response = await fetch(`http://127.0.0.1:${port}/auth/session`); assert.equal(response.status, 401);
    const history = join(state, 'data', 'synthetic-history'); await writeFile(history, 'preserved');
    child.stdin.end(); await once(child, 'exit'); assert.equal(await readFile(history, 'utf8'), 'preserved');
    child = spawn(node, [join(root, 'src/native-chat.mjs')], { env, cwd: parent, stdio: ['pipe','pipe','pipe'], windowsHide: true });
    out = ''; err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    child.stdin.write(JSON.stringify({ state, port, password: 'synthetic-password-123' }) + '\n');
    const restartLimit = Date.now() + 30000;
    while (!out.includes('\n') && child.exitCode === null && Date.now() < restartLimit) await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(JSON.parse(out.trim()), { status: 'ready', port }, err);
    assert.equal(await readFile(history, 'utf8'), 'preserved');
    child.stdin.end(); await once(child, 'exit');
    await writeFile(join(root, 'src/commands.mjs'), 'tampered');
    await assert.rejects(run(process.execPath, [join(root, 'src/cli.mjs'), '--help'], { env, cwd: parent }));
    assert.equal(await readFile(history, 'utf8'), 'preserved');
    await rm(join(root, 'application-manifest.json')); await rm(join(root, 'src/package-runtime.json'));
    await assert.rejects(run(process.execPath, [join(root, 'src/cli.mjs'), '--help'], { env, cwd: parent }));
  } finally {
    if (child && child.exitCode === null) { child.stdin.end(); await Promise.race([once(child, 'exit'), new Promise(r => setTimeout(r, 5000))]); if (child.exitCode === null) child.kill(); }
    await rm(parent, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 });
  }
});


test('two installed versions rebase managed profile and project on update and rollback', { skip: !canRunFixture, timeout: 300000 }, async t => {
  const parent = await mkdtemp(join(tmpdir(), 'tc-two-versions-'));
  let child;
  async function invoke(root, module, input, confirmation = '') {
    const p = spawn(join(root, 'runtime/node/node.exe'), [join(root, 'src', module)], { env, cwd: parent, stdio: ['pipe','pipe','pipe'], windowsHide: true });
    let out = '', err = ''; p.stdout.on('data', d => { out += d; }); p.stderr.on('data', d => { err += d; });
    p.stdin.end(JSON.stringify(input) + '\n' + confirmation);
    const [code] = await once(p, 'exit'); assert.equal(code, 0, err + out); return JSON.parse(out.trim());
  }
  async function start(root, state, mcpConfig) {
    const port = await freePort();
    child = spawn(join(root, 'runtime/node/node.exe'), [join(root, 'src/native-chat.mjs')], { env, cwd: parent, stdio: ['pipe','pipe','pipe'], windowsHide: true });
    let out = '', err = ''; child.stdout.on('data', d => { out += d; }); child.stderr.on('data', d => { err += d; });
    child.stdin.write(JSON.stringify({ state, port, password: 'synthetic-password-123', mcpConfig }) + '\n');
    const limit = Date.now() + 45000;
    while (!out.includes('\n') && child.exitCode === null && Date.now() < limit) await new Promise(r => setTimeout(r, 100));
    assert.deepEqual(JSON.parse(out.trim()), { status:'ready', port }, err);
    child.stdin.end(); await once(child, 'exit'); child = null;
  }
  try {
    const staged = await fixture(parent);
    const installation = join(parent, 'installation'); const versions = join(installation, 'versions');
    const version1 = '0.2.1', version2 = '0.2.1+relocated';
    const v1 = join(versions, version1, 'application'), v2 = join(versions, version2, 'application');
    await mkdir(join(versions, version1), { recursive:true }); await rename(staged, v1);
    await rm(join(v1, 'application-manifest.json')); await createManifest(v1, {version:version1, architecture:process.arch});
    await mkdir(join(versions, version2), {recursive:true}); await cp(v1, v2, {recursive:true});
    await rm(join(v2, 'application-manifest.json')); await createManifest(v2, {version:version2, architecture:process.arch});
    await writeFile(join(installation, '.assistant-install-root'), 'TwinCatAssistant installation v1');
    const select = async (version, previous = version === version1 ? version2 : version1) =>
      writeFile(join(installation, 'state.json'), JSON.stringify({targetId:'tcxaeshell-x86-tc4024',current:version,previous}));
    const state = join(parent, 'state'), settings = join(parent, 'mcp.json');
    await writeFile(settings, JSON.stringify({knowledge:{},engineering:{}}));
    const solution = join(parent, 'Synthetic.sln'), project = join(parent, 'Synthetic.plcproj');
    await writeFile(solution, 'synthetic'); await writeFile(project, '<Project/>');
    const request = {state, mcpConfig:settings, solution, project};
    await select(version1); await start(v1,state,settings);
    const first = await invoke(v1, 'native-mcp.mjs', request);
    await t.test('packaged runtime environment accepts persisted embedded Python settings', async () => {
      await verifyManifest(v1);
      const { runtimeEnvironment } = await import(pathToFileURL(join(v1, 'src/state.mjs')).href);
      const persisted = JSON.parse(await readFile(join(state, 'settings.json'), 'utf8'));
      assert.equal(persisted.knowledge.executable, join(v1, EMBEDDED_PYTHON));
      assert.equal(runtimeEnvironment(state, persisted, {}).OPENCODE_CONFIG_DIR, join(state, 'config'));
      assert.throws(() => checkoutRuntimeEnvironment(state, persisted, {}), /Python is only supported for packaged Knowledge/);
    });
    const sentinels = [join(state,'data','chat-sentinel'),join(state,'home','login-sentinel'),join(first.workspace,'binding-sentinel')];
    for (const path of sentinels) await writeFile(path,'preserved');
    const docsFile = join(first.workspace, 'project-docs.json');
    const folderSelection = JSON.stringify({ version: 1, folders: [parent], exclusions: ['*.bak'] });
    await writeFile(docsFile, folderSelection);
    const globalPath = join(state,'config/opencode.json'), scopedPath = join(first.workspace,'opencode.json');
    const olderGlobal = JSON.parse(await readFile(globalPath,'utf8'));
    const olderProject = JSON.parse(await readFile(scopedPath,'utf8'));
    await select(version2);
    const widened = structuredClone(olderGlobal); widened.agents[ANALYSIS_PROFILE].permissions.push({action:'edit',resource:'*',effect:'allow'});
    await writeFile(globalPath,JSON.stringify(widened));
    await assert.rejects(invoke(v2,'native-mcp.mjs',request));
    await writeFile(globalPath,JSON.stringify(olderGlobal));
    const oldFile = join(v1,'src/commands.mjs'), original = await readFile(oldFile);
    await writeFile(oldFile,'tampered');
    await assert.rejects(invoke(v2,'native-mcp.mjs',request));
    await writeFile(oldFile,original);
    // CLI-style start has no MCP setup callback to repair old settings first.
    await start(v2,state);
    await start(v2,state,settings);
    const foreign = structuredClone(olderProject); foreign.agents[ANALYSIS_PROFILE].system = 'unknown prompt';
    await writeFile(scopedPath,JSON.stringify(foreign));
    await assert.rejects(invoke(v2,'native-mcp.mjs',request));
    await writeFile(scopedPath,JSON.stringify(olderProject));
    const second = await invoke(v2, 'native-mcp.mjs', request); assert.equal(second.workspace,first.workspace);
    let global = JSON.parse(await readFile(join(state,'config/opencode.json'),'utf8'));
    let scoped = JSON.parse(await readFile(join(first.workspace,'opencode.json'),'utf8'));
    assert.equal(global.mcp.servers.knowledge.command[0],join(v2,'runtime/node/node.exe'));
    assert.equal(scoped.mcp.servers.engineering.command[0],join(v2,'runtime/node/node.exe'));
    assert.equal(global.mcp.servers.project_docs, undefined);
    assert.deepEqual(scoped.mcp.servers.project_docs.command, [join(v2,'runtime/node/node.exe'), join(v2,'src/project-docs-mcp.mjs'), docsFile]);
    await select(version1); await start(v1,state,settings);
    const rolled = await invoke(v1, 'native-mcp.mjs', request); assert.equal(rolled.workspace,first.workspace);
    global = JSON.parse(await readFile(join(state,'config/opencode.json'),'utf8'));
    scoped = JSON.parse(await readFile(join(first.workspace,'opencode.json'),'utf8'));
    assert.equal(global.mcp.servers.knowledge.command[0],join(v1,'runtime/node/node.exe'));
    assert.equal(scoped.mcp.servers.engineering.command[0],join(v1,'runtime/node/node.exe'));
    assert.deepEqual(scoped.mcp.servers.project_docs.command, [join(v1,'runtime/node/node.exe'), join(v1,'src/project-docs-mcp.mjs'), docsFile]);
    assert.equal(await readFile(docsFile, 'utf8'), folderSelection);

    await t.test('0.2.0 rollback and re-upgrade preserve the folder selection', async () => {
      const released = '0.2.0';
      const old = join(versions, released, 'application');
      await cp(v1, old, { recursive: true, filter: path => path !== join(v1, 'src') && path !== join(v1, 'application-manifest.json') });
      const archive = join(parent, 'released-source.tar');
      await run('git', ['archive', '--output=' + archive, '9a269eb9b8f8d2e7f00d177b244589edc6fe0e28', 'src', 'scripts/application-manifest.mjs'], { cwd: repo });
      await run('tar.exe', ['-xf', archive, '-C', old], { cwd: parent });
      const integrity = join(old, 'src/package-integrity.mjs');
      await writeFile(integrity, (await readFile(integrity, 'utf8')).replace('const requirePackage = false;', 'const requirePackage = true;'));
      await writeFile(join(old, 'src/package-runtime.json'), '{"version":1}\n');
      await createManifest(old, { version: released, architecture: process.arch });
      for (const [appRoot, ver] of [[v1, version1], [old, released]]) {
        await mkdir(join(appRoot, '..', 'extension'), { recursive: true });
        await writeFile(join(appRoot, '..', 'extension', 'assistant-installation.json'), JSON.stringify({
          schemaVersion: 1, targetId: 'tcxaeshell-x86-tc4024', version: ver, applicationRoot: appRoot,
        }));
      }
      await select(version1, released);
      assert.deepEqual(await invoke(v1, 'rollback-policy.mjs', { state, target: old, installation }, 'swap-complete\n'),
        { status: 'policy-ready' });
      await select(released, version1);
      assert.equal((await invoke(old, 'native-mcp.mjs', request)).workspace, first.workspace);
      assert.equal(JSON.parse(await readFile(scopedPath)).mcp.servers.project_docs, undefined);
      assert.equal(await readFile(docsFile, 'utf8'), folderSelection);
      await select(version1, released);
      assert.equal((await invoke(v1, 'native-mcp.mjs', request)).workspace, first.workspace);
      assert.deepEqual(JSON.parse(await readFile(scopedPath)).mcp.servers.project_docs.command,
        [join(v1,'runtime/node/node.exe'), join(v1,'src/project-docs-mcp.mjs'), docsFile]);
      assert.equal(await readFile(docsFile, 'utf8'), folderSelection);
    });
    for (const path of sentinels) assert.equal(await readFile(path,'utf8'),'preserved');
  } finally {
    if (child && child.exitCode === null) { child.stdin.end(); await Promise.race([once(child,'exit'),new Promise(r => setTimeout(r,5000))]); if (child.exitCode === null) child.kill(); }
    await rm(parent,{recursive:true,force:true,maxRetries:15,retryDelay:200});
  }
});

test('a quarantined Beta 13 launcher permits profile and project migration but blocks rollback', { skip: !canRunFixture, timeout: 120000 }, async t => {
  const parent = await mkdtemp(join(tmpdir(), 'tc-quarantined-launcher-'));
  t.after(() => rm(parent, { recursive: true, force: true, maxRetries: 15, retryDelay: 200 }));
  const staged = await fixture(parent);
  const installation = join(parent, 'installation');
  const oldVersion = '0.2.0-beta.13';
  const { version: currentVersion } = JSON.parse(await readFile(join(staged, 'package.json'), 'utf8'));
  const old = join(installation, 'versions', oldVersion, 'application');
  const current = join(installation, 'versions', currentVersion, 'application');
  await mkdir(join(current, '..'), { recursive: true });
  await rename(staged, current);
  await rm(join(current, 'application-manifest.json'));
  await createManifest(current, { version: currentVersion, architecture: process.arch });
  const engineering = 'runtime/mcp/engineering/packages/mcp/dist/index.js';
  for (const entry of ['runtime/node/node.exe', 'src/knowledge-client.mjs', 'src/package-runtime.json', EMBEDDED_PYTHON, KNOWLEDGE_MODULE, engineering]) {
    await mkdir(join(old, entry, '..'), { recursive: true });
    await cp(join(current, entry), join(old, entry));
  }
  await writeFile(join(old, LEGACY_KNOWLEDGE), 'synthetic legacy launcher');
  await createManifest(old, { version: oldVersion, architecture: process.arch });
  await writeFile(join(installation, '.assistant-install-root'), 'TwinCatAssistant installation v1');
  await writeFile(join(installation, 'state.json'), JSON.stringify({
    targetId: 'tcxaeshell-x86-tc4024', current: currentVersion, previous: oldVersion,
  }));
  const probe = join(parent, 'upgrade.mjs');
  await writeFile(probe, `
    import assert from 'node:assert/strict';
    import { lstat, readFile, rm, writeFile } from 'node:fs/promises';
    import { join } from 'node:path';
    import { pathToFileURL } from 'node:url';
    const [current, old, parent, engineering] = process.argv.slice(2);
    const load = name => import(pathToFileURL(join(current, 'src', name + '.mjs')));
    const { initializeState } = await load('state');
    const { prepareLaunch } = await load('launcher');
    const { prepareNativeProject, previousProjectPolicies } = await load('native-mcp');
    const { BETA13_ANALYSIS_PROMPTS } = await load('analysis-prompts-beta13');
    const { ANALYSIS_PROFILE } = await load('agent-prompts');
    const { previousOpenCodeConfigs } = await load('config');
    const { EMBEDDED_PYTHON, LEGACY_KNOWLEDGE } = await load('knowledge-command');
    const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
    const writeJson = (file, value) => writeFile(file, JSON.stringify(value));
    const runtime = { node: join(old, 'runtime/node/node.exe'), knowledgeClient: join(old, 'src/knowledge-client.mjs') };
    const legacy = join(old, LEGACY_KNOWLEDGE);
    const python = join(current, EMBEDDED_PYTHON);
    const config = join(parent, 'corpus.toml');
    await writeFile(config, '# synthetic corpus');
    const oldProfile = settings => previousOpenCodeConfigs(settings, runtime).find(
      profile => profile.agents[ANALYSIS_PROFILE].system === BETA13_ANALYSIS_PROMPTS.profile[2]);

    const direct = join(parent, 'direct-state');
    const directSettings = { knowledge: { executable: legacy, config } };
    const directPaths = await initializeState(direct, directSettings);
    await writeJson(directPaths.configPath, oldProfile(directSettings));

    const state = join(parent, 'operator-state');
    const mcpConfig = join(parent, 'mcp.json');
    const solution = join(parent, 'Synthetic.sln'), project = join(parent, 'Synthetic.plcproj');
    await writeJson(mcpConfig, { knowledge: { config }, engineering: {} });
    await writeFile(solution, 'synthetic');
    await writeFile(project, '<Project/>');
    const statePaths = await initializeState(state, {});
    const request = { state, mcpConfig, solution, project };
    const { workspace } = await prepareNativeProject(request);
    const receiptPath = join(workspace, 'project.json'), projectConfig = join(workspace, 'opencode.json');
    const receipt = await readJson(receiptPath);
    const bridged = { knowledge: { ...receipt.settings.knowledge, executable: legacy } };
    receipt.settings = { ...bridged, engineering: { entrypoint: join(old, engineering) } };
    await writeJson(receiptPath, receipt);
    await writeJson(projectConfig, previousProjectPolicies({
      ...receipt.settings, engineering: { ...receipt.settings.engineering, config: join(workspace, 'engineering.json') },
    }, runtime).find(policy => policy.agents[ANALYSIS_PROFILE].system === BETA13_ANALYSIS_PROMPTS.project[1]));
    await writeJson(statePaths.settingsPath, bridged);
    await writeJson(statePaths.configPath, oldProfile(bridged));
    const sentinel = join(workspace, 'conversation-sentinel');
    await writeFile(sentinel, 'preserved');

    await rm(legacy);
    const launchOptions = { openchamber: join(current, 'upstream/node_modules/@openchamber/web/bin/cli.js'),
      opencode: join(current, 'runtime/opencode/opencode.exe'), port: 43210 };
    await prepareLaunch(direct, launchOptions, { ...process.env, OPENCHAMBER_UI_PASSWORD: 'synthetic-password' });
    assert.deepEqual((await readJson(directPaths.settingsPath)).knowledge, { executable: python, config });
    assert.deepEqual((await readJson(directPaths.configPath)).mcp.servers.knowledge.command,
      [python, '-I', '-B', '-m', 'twincat_knowledge', 'serve', '--transport', 'stdio', '--config', config]);

    assert.equal((await prepareNativeProject(request)).workspace, workspace);
    assert.equal((await readJson(statePaths.settingsPath)).knowledge.executable, python);
    const global = await readJson(statePaths.configPath);
    const scoped = await readJson(projectConfig);
    assert.deepEqual(scoped.mcp.servers.knowledge.command, global.mcp.servers.knowledge.command);
    assert.deepEqual(scoped.mcp.servers.knowledge.command,
      [process.execPath, join(current, 'src/knowledge-client.mjs'), bridged.knowledge.bridge]);
    assert.equal(scoped.mcp.servers.engineering.command[0], process.execPath);
    const saved = await readJson(receiptPath);
    assert.equal(saved.settings.knowledge.executable, python);
    assert.equal(saved.settings.knowledge.config, config);
    assert.equal(saved.settings.engineering.entrypoint, join(current, engineering));
    assert.equal(await readFile(sentinel, 'utf8'), 'preserved');
    await assert.rejects(lstat(legacy), { code: 'ENOENT' });
  `);
  await run(join(current, 'runtime/node/node.exe'), [probe, current, old, parent, engineering], { env, cwd: parent, timeout: 90000 });

  const packageContract = join(repo, 'scripts/installer/PackageContract.ps1');
  await assert.rejects(run('powershell.exe', ['-NoProfile', '-Command',
    '. $env:TC_FIXTURE_PACKAGE_CONTRACT; Test-ApplicationPackage $env:TC_FIXTURE_OLD_PACKAGE'], {
    env: { ...env, TC_FIXTURE_PACKAGE_CONTRACT: packageContract, TC_FIXTURE_OLD_PACKAGE: old }, cwd: parent,
  }), /Missing or modified file: runtime\/mcp\/knowledge\/twincat-knowledge\.exe/);
});

test('builder rejects missing source assets without creating output', { skip: process.platform !== 'win32' }, async () => {
  const parent = await mkdtemp(join(tmpdir(), 'tc-build-refuse-')); const output = join(parent, 'output');
  try {
    const checkout = join(parent, 'checkout'); await mkdir(checkout);
    await cp(join(repo, 'src'), join(checkout, 'src'), { recursive: true });
    await mkdir(join(checkout, 'scripts'));
    for (const name of ['Build-ApplicationPackage.ps1', 'build-application-package.mjs', 'application-manifest.mjs',
      'source-overlay.mjs', 'trim-chat-package.mjs', 'knowledge-validation-overlay.mjs'])
      await cp(join(repo, 'scripts', name), join(checkout, 'scripts', name));
    await symlink(join(repo, 'node_modules'), join(checkout, 'node_modules'), 'junction');
    const builder = join(checkout, 'scripts/Build-ApplicationPackage.ps1');
    await assert.rejects(run('powershell.exe', ['-NoProfile','-File',builder,'-OutputDirectory',output], { cwd: parent, env }), /Source runtime has not been built/);
    await assert.rejects(lstat(output), { code: 'ENOENT' });
    await mkdir(output); await writeFile(join(output, 'keep'), 'untouched');
    await assert.rejects(run('powershell.exe', ['-NoProfile','-File',builder,'-OutputDirectory',output], { cwd: parent, env }));
    assert.equal(await readFile(join(output, 'keep'), 'utf8'), 'untouched');
  } finally { await rm(parent, { recursive: true, force: true }); }
});
