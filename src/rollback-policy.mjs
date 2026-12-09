import { readFile, lstat, realpath, readdir, open, unlink } from 'node:fs/promises';
import { join, dirname, resolve, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import { verifyManifest } from '../scripts/application-manifest.mjs';
import { applicationRoot, requirePackage, verifyPackageIfPresent } from './package-integrity.mjs';
import { readJsonFile, statePaths, inspectState } from './state.mjs';
import { createOpenCodeConfig, previousBeta16OpenCodeConfig, previousFocusOpenCodeConfig, previousBatchOpenCodeConfig, previousProjectDocsOpenCodeConfig, previousOpenCodeConfigs, previousPolicyConfig, validateSettings } from './config.mjs';
import { ANALYSIS_PROFILE } from './agent-prompts.mjs';
import { owningTwinCatProjectPath, previousProjectPolicies, projectConfiguration, savedEngineeringConfig, verifiedTwinCatProject } from './native-mcp.mjs';
import { C0_ANALYSIS_PROMPTS } from './analysis-prompts-c0.mjs';
import { atomicJson, recoverProfileLocked, withProfileLock, writeProfilePair } from './profile-update.mjs';
import { projectKey, withProjectDocsSettings, withProjectLock, updateProjectConfiguration } from './project-workspace.mjs';
import { EMBEDDED_PYTHON, inventoriedKnowledgeEntry } from './knowledge-command.mjs';

// Actual first CI 46f96a source, UTF-8 with CRLF normalized to LF. Full package
// byte inventories are verified first. No source from the target is imported.
const C0_SOURCES = {
 'agent-prompts':'0a551dda22e22dc14e81bcfb9be22cc33ffd12a71971a5ef25a335af6458c02e',
 config:'bdda27eb5457a708696f0ccc702fda6f62cde94c9c9879ca910021c633559c06',
 'native-mcp':'257b08ecc06a277c4e6977b77c11c8793ec115e3bd00da131a236b479bd63e7d',
 'project-workspace':'61af816e19d4bc095fe20e047f96131add63034687736653ae43416770fcc6df',
 state:'fb620bf4edd81924aa6d6aa4aab0945a679c0a7b47f0e5d9fec38b1a9d650005',
 'managed-relocation':'d2c4a092349ea852533cd96b39681664f65f7577204dba777cecec216c81304b',
 'profile-update':'fb201beee32d47a83cbd38fb06f24fc8b54a3187d3a14b1b1176814282dffea1',
};
// Released config.mjs hashes and the matching indexes in
// previousOpenCodeConfigs and previousProjectPolicies.
// Beta 7 through 9 shipped the same generator.
const LEGACY_BETA_POLICIES = new Map([
 ['23373d1896b458ccb1183de35bcb988de4007d8356d2af25b2beedf3806ddebc', { profile: 1, project: 3 }],
 ['8ddb1be9611017bddaa6489c97fa22b93f6dd400123067df60c8d21072646002', { profile: 2, project: 3 }],
 ['d311b5893235fddf07b1250e25dd67c45c58bd05a8f02ef63135d81d91a3e1a5', { profile: 3, project: 3 }],
 ['9a40dfa1e4e68c39aaafff56512bbe6e861831130fe3c85b6bd515eaf26547d5', { profile: 4, project: 3 }],
 ['9e3db0001b94d4dd9468e4f6ea19236cf17c8ed10d1cc0e597994c3730eba58f', { profile: 5, project: 3 }],
 ['caff53d96a5e5270a3b372082c17bfec60be087b35a78299e9579b5652149704', { profile: 6, project: 4, owningProject: true }],
 ['cc5d5092b6a5aa3e40ebe907603708eb005b6f8692e2acd1d84815adc007c8b9', { owningProject: true, legacyKnowledgeTimeouts: true }],
]);
// Beta 15 and 16 shipped the same generator and embedded Knowledge entrypoint.
const BETA16_CONFIG = '653dead6b630be8674e692edf6100873d069476c94ea08004631a325e106af41';
const BEFORE_FOCUS_CONFIG = '16ca61b13cdedede8f57a58fba299d369a97248b1a1c62fdf1e96a493d4089bd';
const BEFORE_BATCH_CONFIG = 'c46a9e68c6af976455eb64f455fcd4c5ce7e757eee3cd3ecc0f69ed8099c5fe3';
const BEFORE_PROJECT_DOCS_CONFIG = 'd8699729f413af31be359aa3cce3171fdab18ec36a9f7080b6710b6b8fb916d1';
const C0_COMPATIBLE_CONFIGS = new Set([
 BETA16_CONFIG,
 BEFORE_FOCUS_CONFIG,
 BEFORE_BATCH_CONFIG,
 BEFORE_PROJECT_DOCS_CONFIG,
 '3bda1d566edaf7e548e2ff3326aacf85ce0bc331f1fb319a316d06df72fe9c5a',
]);
const SUPPORTED_TARGETS = new Set([
 'tcxaeshell-x86-tc4024',
 'tcxaeshell-x86-tc4026',
 'tcxaeshell64-amd64-tc4026',
]);
const hash = text => createHash('sha256').update(text).digest('hex');
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const equalPath = (a,b) => typeof a === 'string' && typeof b === 'string'
  && (process.platform === 'win32' ? resolve(a).toLowerCase() === resolve(b).toLowerCase() : resolve(a) === resolve(b));
const source = async (root,name) => (await readFile(join(root,'src',name+'.mjs'),'utf8')).replaceAll('\r\n','\n');
async function directory(path) {
 const s=await lstat(path);
 if (!s.isDirectory() || s.isSymbolicLink() || !equalPath(await realpath(path),path)) throw new Error('Redirected rollback directory');
}
async function exists(path) {
 try { await lstat(path); return true; } catch(e) { if(e.code==='ENOENT') return false; throw e; }
}
async function verifyExtensionSelector(appRoot, version, targetId) {
 const extDir = join(dirname(appRoot), 'extension');
 await directory(extDir);
 const selectorPath = join(extDir, 'assistant-installation.json');
 const stat = await lstat(selectorPath);
 if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 65536) throw new Error('Invalid rollback extension selector');
 const selector = await readJsonFile(selectorPath);
 if (!selector || typeof selector !== 'object' || Array.isArray(selector)
   || Object.keys(selector).sort().join(',') !== 'applicationRoot,schemaVersion,targetId,version'
   || selector.schemaVersion !== 1 || selector.targetId !== targetId
   || selector.version !== version || !equalPath(selector.applicationRoot, appRoot)) {
   throw new Error('Rollback selection mismatch');
 }
}
export async function verifyRollbackTarget(target, installation, expectedTargetId) {
 if (!requirePackage || !equalPath(process.execPath,join(applicationRoot,'runtime/node/node.exe'))) throw new Error('Use the currently installed verified runtime');
 await verifyPackageIfPresent();
 for (const p of [installation,join(installation,'versions'),dirname(applicationRoot),applicationRoot,dirname(target),target]) await directory(p);
 if (!equalPath(dirname(dirname(target)),join(installation,'versions'))
     || !equalPath(dirname(dirname(applicationRoot)),join(installation,'versions'))
     || !equalPath(target,join(dirname(target),'application')) || equalPath(target,applicationRoot)) throw new Error('Rollback requires distinct owned sibling packages');
 const owner=await lstat(join(installation,'.assistant-install-root'));
 if(!owner.isFile() || owner.isSymbolicLink() || owner.size>128) throw new Error('Invalid rollback owner marker');
 if ((await readFile(join(installation,'.assistant-install-root'),'utf8')) !== 'TwinCatAssistant installation v1') throw new Error('Unowned rollback installation');
 const selected=await readJsonFile(join(installation,'state.json'));
 const current=await verifyManifest(applicationRoot), old=await verifyManifest(target);
 if (!SUPPORTED_TARGETS.has(selected.targetId) || (expectedTargetId !== undefined && selected.targetId !== expectedTargetId)
   || selected.current!==current.version || selected.previous!==old.version
   || dirname(target).split(/[\\/]/).at(-1)!==old.version || dirname(applicationRoot).split(/[\\/]/).at(-1)!==current.version
   || old.architecture!==current.architecture || old.platform!==current.platform) throw new Error('Rollback selection mismatch');
 await verifyExtensionSelector(applicationRoot, current.version, selected.targetId);
 await verifyExtensionSelector(target, old.version, selected.targetId);
 if (!same(await readJsonFile(join(target,'src/package-runtime.json')),{version:1})) throw new Error('Invalid rollback package marker');
 const required=['runtime/node/node.exe','src/knowledge-client.mjs','runtime/mcp/engineering/packages/mcp/dist/index.js'];
 for(const m of [current,old]) if(required.some(p=>!m.files.some(f=>f.path===p))) throw new Error('Missing rollback entrypoint');
 const currentEntry = inventoriedKnowledgeEntry(current), targetEntry = inventoriedKnowledgeEntry(old);
 const targetHash = hash(await source(target,'config'));
 let policy = LEGACY_BETA_POLICIES.get(targetHash);
 if (targetEntry === EMBEDDED_PYTHON) {
   if (targetHash !== BETA16_CONFIG && targetHash !== BEFORE_FOCUS_CONFIG && targetHash !== BEFORE_BATCH_CONFIG
       && targetHash !== BEFORE_PROJECT_DOCS_CONFIG
       && targetHash !== hash(await source(applicationRoot,'config')))
     throw new Error('Unknown embedded Knowledge target policy');
   policy = { owningProject: true, legacyKnowledgeTimeouts: targetHash === BETA16_CONFIG,
     beforeFocus: targetHash === BEFORE_FOCUS_CONFIG, beforeBatch: targetHash === BEFORE_BATCH_CONFIG,
     beforeProjectDocs: targetHash === BEFORE_PROJECT_DOCS_CONFIG };
 } else if (!policy) {
   for(const [name,digest] of Object.entries(C0_SOURCES)) if(hash(await source(target,name))!==digest) throw new Error('Unknown C0 target capability');
   if (!C0_COMPATIBLE_CONFIGS.has(hash(await source(applicationRoot,'config'))))
     throw new Error('Unreviewed configuration generator');
   policy = { c0: true };
 }
 return {current:applicationRoot,target,currentEntry,targetEntry,policy};
}
function settingsAt(settings, root, entry) {
 validateSettings(settings);
 return {...settings,
  ...(settings.knowledge ? {knowledge:{...settings.knowledge,executable:join(root,entry)}} : {}),
  ...(settings.engineering ? {engineering:{...settings.engineering,entrypoint:join(root,'runtime/mcp/engineering/packages/mcp/dist/index.js')}} : {})};
}
function runtime(root) {
 return {node:join(root,'runtime/node/node.exe'),knowledgeClient:join(root,'src/knowledge-client.mjs'),
  projectDocsClient:join(root,'src/project-docs-mcp.mjs'),knowledgePackageRoot:root};
}
function projectConfig(config, system) {
 return {mcp:config.mcp,agents:{[ANALYSIS_PROFILE]:{...config.agents[ANALYSIS_PROFILE],system}}};
}
function downgrade(settings, root, project) {
 const system=c0(settings,project);
 const config=previousPolicyConfig(settings,runtime(root),system);
 return project ? projectConfig(config,system) : config;
}
function targetConfiguration(settings, { target, policy }, workspace) {
 if (policy.c0) return downgrade(settings, target, Boolean(workspace));
 const run = runtime(target);
 if (workspace && policy.project !== undefined) return previousProjectPolicies(settings, run)[policy.project];
 if (!workspace && policy.profile !== undefined) return previousOpenCodeConfigs(settings, run)[policy.profile];
 const generate = policy.legacyKnowledgeTimeouts ? previousBeta16OpenCodeConfig
   : policy.beforeFocus ? previousFocusOpenCodeConfig : policy.beforeBatch ? previousBatchOpenCodeConfig
   : policy.beforeProjectDocs ? previousProjectDocsOpenCodeConfig : createOpenCodeConfig;
 const input = workspace && generate === createOpenCodeConfig ? withProjectDocsSettings(settings, workspace) : settings;
 const config = generate(input, run);
 const activeObjectFocus = !policy.legacyKnowledgeTimeouts && !policy.beforeFocus;
 return workspace ? projectConfiguration(config, activeObjectFocus) : config;
}
function c0(settings, project) {
 return C0_ANALYSIS_PROMPTS[project?'project':'profile'][project?Number(Boolean(settings.knowledge)):2*Number(Boolean(settings.knowledge))+Number(Boolean(settings.engineering))];
}
function rootsFor(settings, packages) {
 const matches=[[packages.current,packages.currentEntry],[packages.target,packages.targetEntry]]
   .filter(([root,entry])=>same(settingsAt(settings,root,entry),settings)).map(([root])=>root);
 if(!matches.length) throw new Error('Foreign executable settings');
 return matches;
}
function known(actual, settings, workspace, packages) {
 return rootsFor(settings,packages).some(root=>{
  const run=runtime(root), current=createOpenCodeConfig(workspace ? withProjectDocsSettings(settings, workspace) : settings,run);
  const candidates=workspace
   ? [projectConfiguration(current), ...previousProjectPolicies(settings,run)]
   : [current,...previousOpenCodeConfigs(settings,run)];
  return candidates.some(config=>same(actual,config));
 });
}
async function projectPlan(parent, entry, packages) {
 const workspace=join(parent,entry); await directory(workspace);
 const receipt=await readJsonFile(join(workspace,'project.json'));
 if(![1,2].includes(receipt.version) || Object.keys(receipt).some(k=>!['version','solution','project','settings'].includes(k))
   || !isAbsolute(receipt.solution??'') || !isAbsolute(receipt.project??'')) throw new Error('Unknown project receipt');
 if(await exists(join(workspace,'.configuration.json'))) throw new Error('Recover pending project journal with C1 before rollback');
 const selected=receipt.settings;
 if(!selected || Object.keys(selected).some(k=>!['knowledge','engineering'].includes(k))
   || !selected.knowledge || !selected.engineering || Object.keys(selected.engineering).join(',')!=='entrypoint')
  throw new Error('Native project rollback requires Knowledge and Engineering settings');
 const engineeringConfig=join(workspace,'engineering.json');
 const engineering=await readJsonFile(engineeringConfig);
 const plcOnly=savedEngineeringConfig({project:receipt.project});
 let downgradeEngineering = false;
 if(!same(engineering,plcOnly)) {
  const owning = engineering?.engineering?.projectFiles?.[0]?.path;
  downgradeEngineering = !packages.policy.owningProject;
  const twincatProject = downgradeEngineering
   ? await verifiedTwinCatProject(owning, receipt.solution)
   : owningTwinCatProjectPath(owning, receipt.solution);
  if (!same(engineering,savedEngineeringConfig({project:receipt.project,twincatProject}))) throw new Error('Project saved-file boundary modified');
 }
 const full=value=>({...value,engineering:{...value.engineering,config:engineeringConfig}});
 const actual=await readJsonFile(join(workspace,'opencode.json'));
 if(!known(actual,full(selected),workspace,packages)) throw new Error('Unknown project policy');
 const after=settingsAt(full(selected),packages.target,packages.targetEntry); delete after.engineering.config;
 const configuration=value=>targetConfiguration(full(value),packages,workspace);
 const previous=(value,config)=>known(config,full(value),workspace,packages)?[config]:[];
 return {workspace,receipt,after,configuration,previous,engineeringConfig,downgradeEngineering,plcOnly,key:projectKey(receipt.solution,receipt.project)};
}
export async function holdPolicyRollback({state,target,installation,targetId}, ready) {
 for(const value of [state,target,installation]) if(typeof value!=='string' || !isAbsolute(value) || value.length>2048 || value.includes('\0')) throw new Error('Absolute rollback paths required');
 if(targetId !== undefined && typeof targetId !== 'string') throw new Error('Invalid rollback target');
 const packages=await verifyRollbackTarget(resolve(target),resolve(installation),targetId);
 const paths=statePaths(state);
 try { await lstat(paths.root); } catch(e) { if(e.code==='ENOENT') return ready(); throw e; }
 await directory(paths.root);
 const launcherPath=join(paths.root,'launcher.lock');
 const launcher=await open(launcherPath,'wx',0o600);
 try {
  return await withProfileLock(state,async()=>{
   const parent=join(paths.root,'projects');
   let entries=[];
   try { await directory(parent); entries=await readdir(parent,{withFileTypes:true}); } catch(e) { if(e.code!=='ENOENT') throw e; }
   const dirs=entries.filter(e=>e.isDirectory() || e.isSymbolicLink());
   if(dirs.length>256 || dirs.some(e=>!e.isDirectory() || !/^[a-f0-9]{64}$/.test(e.name))) throw new Error('Unknown project directory');
   // Discover keys before acquiring all locks, then rebuild/validate each plan
   // under those locks and require the directory inventory to remain unchanged.
   const receipts=await Promise.all(dirs.map(e=>readJsonFile(join(parent,e.name,'project.json'))));
   const keys=[...new Set(receipts.map(r=>projectKey(r.solution,r.project)))].sort();
   async function locked(index) {
    if(index<keys.length) return withProjectLock(parent,keys[index],()=>locked(index+1));
    const fresh=(await readdir(parent).catch(e=>{if(e.code==='ENOENT')return [];throw e;})).filter(n=>/^[a-f0-9]{64}$/.test(n)).sort();
    if(!same(fresh,dirs.map(e=>e.name).sort())) throw new Error('Project inventory changed during rollback');
    const plans=[];
    for(const entry of dirs) {
     const plan=await projectPlan(parent,entry.name,packages);
     if(!keys.includes(plan.key)) throw new Error('Project lock identity changed');
     plans.push(plan);
    }
    // A pre-existing global journal can itself contain a downgrade. Do not
    // recover it until every project scope/journal has passed preflight.
    await recoverProfileLocked(state);
    const current=await inspectState(state,{recovery:false});
    const before={settings:current.settings,config:await readJsonFile(paths.configPath)};
    if(!known(before.config,before.settings,undefined,packages)) throw new Error('Unknown global policy');
    const settings=settingsAt(before.settings,packages.target,packages.targetEntry);
    const after={settings,config:targetConfiguration(settings,packages)};
    await writeProfilePair(state,before,after);
    for (const p of plans) {
     await updateProjectConfiguration(p.workspace,p.receipt,p.after,p.configuration,p.previous,()=>false);
     if (p.downgradeEngineering) await atomicJson(p.engineeringConfig,p.plcOnly);
    }
    return ready(); // installer keeps this promise pending until swap is confirmed
   }
   return locked(0);
  });
 } finally { await launcher.close(); await unlink(launcherPath); }
}
async function main() {
 const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
 const iterator=lines[Symbol.asyncIterator]();
 const first=await iterator.next();
 if(first.done || first.value.length>8192) throw new Error('Bounded rollback request required');
 try {
  const request=JSON.parse(first.value);
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('Unknown rollback request');
  const keys=Object.keys(request).sort().join(',');
  // rollback-request-supports-targetId
  if(keys!=='installation,state,target' && keys!=='installation,state,target,targetId') throw new Error('Unknown rollback request');
  await holdPolicyRollback(request,async()=>{
   process.stdout.write('{"status":"policy-ready"}\n');
   const result=await iterator.next();
   if(result.done || result.value!=='swap-complete') throw new Error('Installer swap not confirmed; only C1 may recover');
  });
 } finally { lines.close(); }
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 main().catch(()=>{process.stderr.write('Policy rollback refused or interrupted; retain journals and use C1 recovery.\n');process.exitCode=1;});
}
