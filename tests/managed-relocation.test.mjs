import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { EMBEDDED_PYTHON, KNOWLEDGE_MODULE, LEGACY_KNOWLEDGE } from '../src/knowledge-command.mjs';
import { createManifest } from '../scripts/application-manifest.mjs';
const run = promisify(execFile);

test('relocation accepts only inventoried sibling versions and exact packaged entry paths', {skip:process.platform !== 'win32',timeout:120000}, async () => {
  const temp = await mkdtemp(join(tmpdir(),'tc-relocation-contract-'));
  try {
    const install = join(temp,'install'), versions = join(install,'versions');
    const old = join(versions,'1.0.0','application'), current = join(versions,'2.0.0','application');
    for (const [root,version] of [[old,'1.0.0'],[current,'2.0.0']]) {
      for (const dir of ['src','scripts','runtime/node','runtime/mcp/knowledge','runtime/mcp/engineering/packages/mcp/dist']) await mkdir(join(root,dir),{recursive:true});
      for (const file of ['managed-relocation.mjs','knowledge-command.mjs','package-integrity.mjs','package-verification-scope.mjs']) await cp(resolve('src',file),join(root,'src',file));
      const integrity = join(root,'src/package-integrity.mjs');
      await writeFile(integrity,(await readFile(integrity,'utf8')).replace('const requirePackage = false;', 'const requirePackage = true;'));
      await writeFile(join(root,'scripts/application-manifest.mjs'), (await readFile(resolve('scripts/application-manifest.mjs'),'utf8')).replace('export async function verifyManifest(root, options = {}) {', 'export async function verifyManifest(root, options = {}) { globalThis.inventoryChecks = (globalThis.inventoryChecks ?? 0) + 1;'));
      await cp(process.execPath,join(root,'runtime/node/node.exe'));
      await writeFile(join(root,'src/package-runtime.json'),' {"version":1} ');
      await writeFile(join(root,'src/knowledge-client.mjs'),'// fixture');
      for (const entry of [EMBEDDED_PYTHON, KNOWLEDGE_MODULE, ...(root === old ? [LEGACY_KNOWLEDGE] : [])]) {
        const path = join(root,entry);
        await mkdir(join(path,'..'),{recursive:true});
        await writeFile(path,'fixture');
      }
      await writeFile(join(root,'runtime/mcp/engineering/packages/mcp/dist/index.js'),'fixture');
      await createManifest(root,{version,architecture:process.arch});
    }
    await writeFile(join(install,'.assistant-install-root'),'TwinCatAssistant installation v1');
    await writeFile(join(install,'state.json'),JSON.stringify({targetId:'tcxaeshell-x86-tc4024',current:'2.0.0'}));
    const config = {mcp:{servers:{knowledge:{command:[join(old,'runtime/node/node.exe'),join(old,'src/knowledge-client.mjs'),'broker']}}}};
    const settings = {knowledge:{executable:join(old,LEGACY_KNOWLEDGE),bridge:'broker'}};
    const code = `const {previousPackageRuntime}=await import(${JSON.stringify('file:///')}+process.argv[1].replaceAll('\\\\','/')); console.log(JSON.stringify(await previousPackageRuntime(JSON.parse(process.argv[2]),JSON.parse(process.argv[3]))));`;
    const check = async (c=config,s=settings) => JSON.parse((await run(join(current,'runtime/node/node.exe'),['--input-type=module','-e',code,join(current,'src/managed-relocation.mjs'),JSON.stringify(c),JSON.stringify(s)],{windowsHide:true})).stdout);
    assert.equal((await check()).node,join(old,'runtime/node/node.exe'));
    const checkCommands = `
      import assert from 'node:assert/strict';
      import { pathToFileURL } from 'node:url';
      import { join } from 'node:path';
      const [old, current, outside] = process.argv.slice(1);
      const { rebasePackageSettings } = await import(pathToFileURL(join(current,'src/managed-relocation.mjs')));
      const { knowledgeCommand, knowledgeServerCommand, EMBEDDED_PYTHON, LEGACY_KNOWLEDGE } =
        await import(pathToFileURL(join(current,'src/knowledge-command.mjs')));
      const previous = { executable: join(old,LEGACY_KNOWLEDGE), config: join(outside,'corpus.toml') };
      const knowledge = rebasePackageSettings({knowledge:previous}).knowledge;
      const python = join(current,EMBEDDED_PYTHON);
      assert.equal(knowledge.config,previous.config);
      assert.deepEqual(knowledgeServerCommand(knowledge),[python,'-I','-B','-m','twincat_knowledge','serve','--transport','stdio','--config',previous.config]);
      for (const args of [['--version'],['doctor'],['inspect-infosys'],['ingest'],['corpus','validate'],['corpus','activate']])
        assert.deepEqual(knowledgeCommand(knowledge,args),[python,'-I','-B','-m','twincat_knowledge',...args]);
      assert.deepEqual(knowledgeCommand(previous,['--version']),[previous.executable,'--version']);
      assert.throws(() => knowledgeCommand({executable:join(outside,EMBEDDED_PYTHON)},['--version']),/only supported for packaged Knowledge/);
      assert.throws(() => knowledgeCommand({executable:join(outside,'python.exe')},['--version']),/only supported for packaged Knowledge/);
      assert.throws(() => knowledgeCommand({executable:join(old,EMBEDDED_PYTHON)},['--version']),/Unverified embedded Knowledge/);
    `;
    await run(join(current,'runtime/node/node.exe'),['--input-type=module','-e',checkCommands,old,current,temp],{windowsHide:true});
    const scopedCode = `
      import assert from 'node:assert/strict';
      import { writeFile } from 'node:fs/promises';
      import { pathToFileURL } from 'node:url';
      const { previousPackageRuntime } = await import(pathToFileURL(process.argv[1]));
      const { withPackageVerificationScope: operation } = await import(new URL('./package-verification-scope.mjs', pathToFileURL(process.argv[1])));
      const { verifyPackageIfPresent } = await import(new URL('./package-integrity.mjs', pathToFileURL(process.argv[1])));
      const actual=JSON.parse(process.argv[2]), settings=JSON.parse(process.argv[3]);
      const check=()=>previousPackageRuntime(actual,settings);
      await operation(async()=>{
        await verifyPackageIfPresent();
        await Promise.all([check(),check(),check()]);
        assert.equal(globalThis.inventoryChecks,2);
        await writeFile(process.argv[4], JSON.stringify({targetId:'tcxaeshell-x86-tc4024',current:'1.0.0'}));
        await assert.rejects(check(), /selection mismatch/);
        await writeFile(process.argv[4], JSON.stringify({targetId:'tcxaeshell-x86-tc4024',current:'2.0.0'}));
      });
      await writeFile(process.argv[5], 'tampered non-entrypoint');
      await assert.rejects(operation(check), /inventory mismatch/);
      await assert.rejects(check(), /inventory mismatch/);
      await writeFile(process.argv[5], '// fixture');
    `;
    await run(join(current,'runtime/node/node.exe'),['--input-type=module','-e',scopedCode,join(current,'src/managed-relocation.mjs'),JSON.stringify(config),JSON.stringify(settings),join(install,'state.json'),join(old,'src/knowledge-client.mjs')],{windowsHide:true});
    const differentlyCased = await run(join(current,'runtime/node/node.exe'), ['--input-type=module','-e',code,join(current,'src/managed-relocation.mjs').toLowerCase(),JSON.stringify(config),JSON.stringify(settings)], { windowsHide:true });
    assert.equal(JSON.parse(differentlyCased.stdout).node, join(old,'runtime/node/node.exe'), 'Windows path casing does not make a valid installation foreign');
    const directSettings = { knowledge: { executable: settings.knowledge.executable } };
    const direct = { mcp: { servers: { knowledge: { command: [directSettings.knowledge.executable, 'serve'] } } } };
    assert.equal((await check(direct, directSettings)).node, join(old,'runtime/node/node.exe'), 'a direct Knowledge CLI profile also has a validated previous package');
    const currentOnly = `const x=await import(${JSON.stringify('file:///')}+process.argv[1].replaceAll('\\\\','/')); console.log(x.currentPackageSettings(JSON.parse(process.argv[2])));`;
    const currentResult = await run(join(current,'runtime/node/node.exe'),['--input-type=module','-e',currentOnly,join(current,'src/managed-relocation.mjs'),JSON.stringify(settings)],{windowsHide:true});
    assert.equal(currentResult.stdout.trim(),'false', 'current Node cannot make an old or foreign MCP path current');
    const foreign = structuredClone(config); foreign.mcp.servers.knowledge.command[0] = join(temp,'foreign','runtime/node/node.exe');
    assert.equal(await check(foreign),null);
    const wrong = structuredClone(settings); wrong.knowledge.executable = join(temp,'foreign.exe');
    assert.equal(await check(config,wrong),null);
    const source=join(old,'src/knowledge-client.mjs'); await writeFile(source,'changed');
    await assert.rejects(check()); await writeFile(source,'// fixture');
    const launcher = join(old, LEGACY_KNOWLEDGE);
    await rm(launcher);
    assert.equal((await check()).node, join(old, 'runtime/node/node.exe'));
    for (const entry of ['src/knowledge-client.mjs', EMBEDDED_PYTHON]) {
      const file = join(old, entry), bytes = await readFile(file);
      await rm(file);
      await assert.rejects(check(), /Package inventory mismatch/);
      await writeFile(file, bytes);
    }
    // A launcher-era destination must still verify the retained package strictly.
    await writeFile(join(current, LEGACY_KNOWLEDGE), 'launcher-era destination');
    await rm(join(current, 'application-manifest.json'));
    await createManifest(current, { version: '2.0.0', architecture: process.arch });
    await assert.rejects(check(), /Package inventory mismatch/);
    // The destination's own inventory must also always be verified strictly.
    await writeFile(launcher, 'fixture');
    await rm(join(current, LEGACY_KNOWLEDGE));
    await assert.rejects(check(), /Package inventory mismatch/);
    await writeFile(join(install,'state.json'),JSON.stringify({targetId:'tcxaeshell-x86-tc4024',current:'1.0.0'}));
    await assert.rejects(check(), /Installation selection mismatch/);
  } finally { await rm(temp,{recursive:true,force:true,maxRetries:15,retryDelay:200}); }
});
