import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createManifest, verifyManifest } from './application-manifest.mjs';
import { probeServer } from '../src/probe.mjs';
import { createOpenCodeConfig } from '../src/config.mjs';
import { ownedEngineeringProfile } from '../src/editor-tools.mjs';
import { patchKnowledgeValidation } from './knowledge-validation-overlay.mjs';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const root = fileURLToPath(new URL('../', import.meta.url));
let inputRoot = join(root, 'artifacts/application-inputs');
async function engineeringLock() {
  const lock=JSON.parse(await readFile(join(root,'upstream/engineering-lock.json'),'utf8'));
  if(![1,2].includes(lock.schemaVersion) || !/^[a-f0-9]{40}$/.test(lock.revision ?? '') || lock.moduleVersion!=='1.0.0.0') throw new Error('Invalid reviewed Engineering lock');
  return lock;
}
const pyHash = '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3';
const sha = b => createHash('sha256').update(b).digest('hex');
const exists = p => lstat(p).then(() => true, e => { if (e.code === 'ENOENT') return false; throw e; });
const run = (exe, args, cwd, env, capture = false) => execFileSync(exe, args, { cwd, env, encoding: 'utf8', windowsHide: true, stdio: capture ? ['ignore','pipe','pipe'] : 'inherit', timeout: 600000 });
function signArtifact(path) {
  const config = values['signing-config'] ?? process.env.TWINCAT_ASSISTANT_SIGNING_CONFIG;
  if (!config && !values['require-signing']) return;
  const args = ['-NoProfile', '-NonInteractive', '-File', join(root, 'scripts/Sign-ReleaseArtifact.ps1'), '-Path', path];
  if (config) args.push('-SigningConfig', resolve(config));
  if (values['require-signing']) args.push('-RequireSigning');
  // Signing providers use the build account's certificate store or CI credentials.
  run('powershell.exe', args, root, process.env);
}
async function file(src, dst) { const s = await lstat(src); if (!s.isFile() || s.isSymbolicLink()) throw new Error('Required regular file: ' + src); await mkdir(dirname(dst), {recursive:true}); await cp(src,dst,{force:false,errorOnExist:true}); }
async function tree(src, dst, { workspaceLinks = false } = {}) {
  const s=await lstat(src); if(!s.isDirectory() || s.isSymbolicLink()) throw new Error('Redirected input directory: '+src);
  await mkdir(dst,{recursive:true});
  for(const name of await readdir(src)) {
    if(name === '.bin') continue;
    const a=join(src,name), b=join(dst,name), entry=await lstat(a);
    if(entry.isSymbolicLink()) { if(workspaceLinks && ['twincat-mcp','twincat-mcp-core','pi-twincat-ads'].includes(name)) continue; throw new Error('Unexpected link: '+a); }
    if(entry.isDirectory()) await tree(a,b); else if(entry.isFile()) await file(a,b); else throw new Error('Unexpected input: '+a);
  }
}
async function publish(name, version, work) {
  await mkdir(inputRoot,{recursive:true}); const target=join(inputRoot,name);
  if(await exists(target)) throw new Error('Output already exists: '+target);
  const scratch=await mkdtemp(join(inputRoot,'.build-'+name+'-'));
  try { const payload=join(scratch,'payload'); await mkdir(payload); await work(payload,scratch); await createManifest(payload,{version,architecture:process.arch}); await verifyManifest(payload); await rename(payload,target); console.log('Built '+target); }
  finally { await rm(scratch,{recursive:true,force:true,maxRetries:12,retryDelay:250}); }
}
function isolated(scratch) {
  const e=Object.fromEntries(['SystemRoot','WINDIR','PATH','Path','COMSPEC','PATHEXT','SystemDrive','ProgramFiles','ProgramFiles(x86)','ProgramData','OS'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
  return {...e, HOME:scratch,USERPROFILE:scratch,APPDATA:scratch,LOCALAPPDATA:scratch,TEMP:scratch,TMP:scratch,npm_config_cache:join(scratch,'npm-cache'),npm_config_userconfig:join(scratch,'npmrc'),UV_CACHE_DIR:join(scratch,'uv-cache'),UV_NO_CONFIG:'1',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL',GIT_TERMINAL_PROMPT:'0'};
}

async function verifiedEngineeringRelease(lock, directory) {
  if (typeof directory !== 'string' || !isAbsolute(directory)) throw new Error('Engineering release artifact directory must be absolute');
  const profiles = lock.schemaVersion === 2 ? ['analysis', 'build', 'editor', 'debug'] : ['build'];
  const catalogName = profile => profile === 'build' ? 'engineering-catalog.json' : `engineering-${profile}-catalog.json`;
  const names=[`${lock.tag}-runtime-win-x86.zip`, `${lock.tag}-sources.zip`, `${lock.tag}-receipt.json`, ...profiles.map(catalogName)];
  if (!/^engineering-v[0-9]+\.[0-9]+\.[0-9]+$/.test(lock.tag) || lock.tag !== 'engineering-v' + lock.version
      || !Array.isArray(lock.releaseArtifacts) || lock.releaseArtifacts.length !== names.length) throw new Error('Invalid Engineering release lock');
  const data=new Map();
  for (const item of lock.releaseArtifacts) {
    if (!item || !names.includes(item.name) || data.has(item.name) || !/^[a-f0-9]{64}$/.test(item.sha256 ?? '')) throw new Error('Invalid Engineering release artifact lock');
    const path=join(directory,item.name), stat=await lstat(path);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Engineering artifact is not a regular file: '+item.name);
    const bytes=await readFile(path);
    if (sha(bytes)!==item.sha256) throw new Error('Engineering release artifact checksum mismatch: '+item.name);
    data.set(item.name,bytes);
  }
  const receipt=JSON.parse(data.get(names[2]).toString('utf8'));
  const runtime=data.get(names[0]);
  const runtimeAssets=Array.isArray(receipt.assets) ? receipt.assets.filter(a=>a.filename===names[0]) : [];
  const featureScope = lock.schemaVersion === 2
    ? receipt.sourceFeatures === 'profile-scoped' && receipt.nativeFactory?.method === 'CreateWithInteropTypes'
      && receipt.nativeFactory?.parameterCount === 9 && receipt.nativeFactory?.getTextBuffer === 'editor-only'
      && receipt.nativeFactory?.getSectionEditor === 'editor-only' && receipt.nativeFactory?.getInteropType === 'required'
    : receipt.sourceFeatures === 'disabled' && receipt.nativeFactory?.method === 'CreateWithHostAccess'
      && receipt.nativeFactory?.parameterCount === 7 && receipt.nativeFactory?.getTextBuffer === null;
  if (receipt.schemaVersion!==lock.schemaVersion || receipt.version!==lock.version || receipt.tag!==lock.tag || receipt.sourceCommit!==lock.revision
      || receipt.module?.sourceTreeSha256!==lock.sourceTreeSha256
      || receipt.protocolVersion!==1 || !featureScope
      || receipt.nativeFactory?.type!=='TwinCatMcp.Engineering.Host.EngineeringProviderFactory'
      || receipt.module?.assembly!=='TwinCatMcp.Engineering.Host.dll' || receipt.module?.assemblyVersion!==lock.moduleVersion
      || !/^[a-f0-9]{64}$/.test(receipt.module?.sha256 ?? '') || !/^[a-f0-9]{64}$/.test(receipt.module?.sourceTreeSha256 ?? '')
      || receipt.runtimeEntry!=='packages/mcp/dist/index.js'
      || runtimeAssets.length!==1 || runtimeAssets[0].sha256!==sha(runtime) || runtimeAssets[0].size!==runtime.length)
    throw new Error('Engineering release receipt mismatch');
  const catalogs = {};
  for (const profile of profiles) {
    const path = catalogName(profile);
    const catalog = lock.schemaVersion === 2 ? receipt.catalogs?.[profile] : receipt.catalog;
    const expectedSha = lock.schemaVersion === 2 ? lock.catalogs?.[profile]?.sha256 : lock.catalogSha256;
    const bytes = data.get(path);
    if (!catalog || catalog.path !== path || !bytes || catalog.sha256 !== expectedSha || sha(bytes) !== expectedSha
        || (lock.schemaVersion === 2 && lock.catalogs?.[profile]?.path !== path))
      throw new Error('Engineering profile catalog checksum mismatch: ' + profile);
    const decoded = JSON.parse(bytes.toString('utf8'));
    const actual = decoded.tools?.map(tool => tool.name).sort();
    if (decoded.schemaVersion !== 1 || JSON.stringify(actual) !== JSON.stringify([...ownedEngineeringProfile(profile).names].sort()))
      throw new Error('Engineering profile tool catalog mismatch: ' + profile);
    catalogs[profile] = catalog;
  }
  return {receipt,runtime,catalogs};
}

// Extract only a hash-verified release archive, validating every entry before
// writing anything. A private scratch copy prevents a changed source archive.
async function extractEngineeringArchive(archive, destination, scratch, env) {
  const script = String.raw`Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($env:TC_RELEASE_ZIP)
try {
  $seen = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $files = [Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
  $total = [long]0
  foreach ($entry in $zip.Entries) {
    $name = $entry.FullName
    if (!$name -or $name.StartsWith('/') -or $name.Contains([char]92) -or $name.Contains(':') -or $name.EndsWith('/')) { throw 'Invalid ZIP path' }
    $parts = $name.Split('/')
    foreach ($part in $parts) {
      if (!$part -or $part -eq '.' -or $part -eq '..' -or $part.EndsWith('.') -or $part.EndsWith(' ') -or $part -match '[\x00-\x1f<>"|?*]' -or $part -match '^(?i:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\.|$)') { throw 'Invalid ZIP component' }
    }
    if (!$seen.Add($name)) { throw 'Duplicate ZIP path' }
    $unixType = (($entry.ExternalAttributes -shr 16) -band 0xf000)
    if (($unixType -ne 0 -and $unixType -ne 0x8000) -or (($entry.ExternalAttributes -band 0x400) -ne 0)) { throw 'ZIP contains a link or non-file' }
    if ($entry.Length -gt 67108864) { throw 'ZIP entry too large' }
    $total += $entry.Length
    if ($total -gt 268435456) { throw 'ZIP too large' }
    [void]$files.Add($name)
  }
  foreach ($name in $files) {
    $parts = $name.Split('/')
    for ($i = 1; $i -lt $parts.Length; $i++) {
      if ($files.Contains(($parts[0..($i-1)] -join '/'))) { throw 'ZIP file overlaps directory' }
    }
  }
  foreach ($entry in $zip.Entries) {
    $target = Join-Path $env:TC_RELEASE_DEST ($entry.FullName.Replace('/', [IO.Path]::DirectorySeparatorChar))
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target)) | Out-Null
    $input = $entry.Open(); $output = [IO.File]::Open($target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $input.CopyTo($output) } finally { $output.Dispose(); $input.Dispose() }
  }
} finally { $zip.Dispose() }
`;
  const path=join(scratch,'extract-release.ps1'); await writeFile(path,script);
  await mkdir(destination);
  run('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',path],scratch,
    {...env,TC_RELEASE_ZIP:archive,TC_RELEASE_DEST:destination});
}

async function engineering(checkout, artifacts) {
  if(!checkout || !isAbsolute(checkout)) throw new Error('Engineering checkout must be absolute');
  const lock=await engineeringLock(), engineeringRevision=lock.revision;
  const release = lock.tag ? await verifiedEngineeringRelease(lock, artifacts) : null;
  const revision=run('git',['rev-parse','HEAD'],checkout,isolated(root),true).trim();
  if(revision!==engineeringRevision) throw new Error('Engineering checkout revision mismatch');
  await publish('engineering',engineeringRevision,async(payload,scratch)=>{
    const env=isolated(scratch), source=join(scratch,'source');
    run('git',['clone','--no-hardlinks','--no-checkout',checkout,source],scratch,env);
    run('git',['-C',source,'checkout','--detach',engineeringRevision],scratch,env);
    if (release) {
      const sourceArchive=execFileSync('git',['archive','--format=tar',engineeringRevision,'native/Engineering.Host'],
        {cwd:source,env,windowsHide:true,maxBuffer:16*1024*1024});
      if (sha(sourceArchive)!==release.receipt.module.sourceTreeSha256)
        throw new Error('Engineering native source tree mismatch');
    }
    // Use the pinned SDK and installed net472 targeting pack. Build only the
    // provider from the clean clone; no vendor or SDK assemblies are copied.
    const localDotnet=join(root,'local-data/dotnet8/dotnet.exe');
    const dotnet=process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT,'dotnet.exe') : (await exists(localDotnet) ? localDotnet : 'dotnet');
    const dotnetEnv={...env, ...(isAbsolute(dotnet)?{DOTNET_ROOT:dirname(dotnet)}:{}), DOTNET_CLI_HOME:scratch,
      DOTNET_CLI_TELEMETRY_OPTOUT:'1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE:'1', DOTNET_GENERATE_ASPNET_CERTIFICATE:'false'};
    if(run(dotnet,['--version'],source,dotnetEnv,true).trim()!=='8.0.425') throw new Error('Engineering provider requires .NET SDK 8.0.425');
    run(dotnet,['build','native/Engineering.Host/TwinCatMcp.Engineering.Host.csproj','--configuration','Release','--nologo','-p:RestoreIgnoreFailedSources=true'],source,dotnetEnv);
    const dll=join(source,'native/Engineering.Host/bin/Release/net472/TwinCatMcp.Engineering.Host.dll');
    signArtifact(dll);
    const moduleIdentity=run('powershell.exe',['-NoProfile','-NonInteractive','-Command',
      '$a=[Reflection.AssemblyName]::GetAssemblyName($env:TC_ENGINEERING_MODULE); $a.Name + "|" + $a.Version.ToString()'],source,{...env,TC_ENGINEERING_MODULE:dll},true).trim();
    if(moduleIdentity!=='TwinCatMcp.Engineering.Host|'+lock.moduleVersion) throw new Error('Engineering provider module identity mismatch');
    await file(dll,join(payload,'native/host/TwinCatMcp.Engineering.Host.dll'));
    await writeFile(join(payload,'native/host/receipt.json'),JSON.stringify({schemaVersion:1,revision:engineeringRevision,moduleVersion:lock.moduleVersion,sha256:sha(await readFile(dll))},null,2)+'\n');
    if (release) {
      const archive=join(scratch,'engineering-runtime.zip'); await writeFile(archive,release.runtime);
      const unpacked=join(scratch,'engineering-runtime'); await extractEngineeringArchive(archive,unpacked,scratch,env);
      for (const {path,sha256} of Object.values(release.catalogs)) {
        if (sha(await readFile(join(unpacked,path))) !== sha256) throw new Error('Packaged Engineering catalog mismatch: ' + path);
      }
      if (sha(await readFile(join(unpacked,'host/x86/TwinCatMcp.Engineering.Host.dll')))!==release.receipt.module.sha256
          || sha(await readFile(join(unpacked,'LICENSE')))!==sha(await readFile(join(source,'LICENSE'))))
        throw new Error('Engineering runtime contents do not match release receipt or source');
      await file(join(source,'LICENSE'),join(payload,'LICENSE'));
      await file(join(unpacked,'package.json'),join(payload,'package.json'));
      await tree(join(unpacked,'node_modules'),join(payload,'node_modules'));
      for(const name of ['core','mcp']) {
        await file(join(unpacked,'packages',name,'package.json'),join(payload,'packages',name,'package.json'));
        await tree(join(unpacked,'packages',name,'dist'),join(payload,'packages',name,'dist'));
      }
      await writeFile(join(payload,'build-provenance.json'),JSON.stringify({schemaVersion:1,revision:engineeringRevision,
        tag:lock.tag,version:lock.version,sourceCommit:release.receipt.sourceCommit,releaseArtifacts:lock.releaseArtifacts,
        nativeSourceTreeSha256:release.receipt.module.sourceTreeSha256,node:process.versions.node},null,2)+'\n');
    } else {
    const npm=join(dirname(process.execPath),'node_modules/npm/bin/npm-cli.js');
    run(process.execPath,[npm,'ci','--no-audit','--no-fund'],source,env);
    run(process.execPath,[npm,'run','build'],source,env);
    // Resolve the two required workspaces in a fresh locked install. Pruning
    // the whole monorepo also retains the unrelated Pi workspace's dependencies.
    const production=join(scratch,'production'); await mkdir(production);
    for(const name of ['package.json','package-lock.json']) await file(join(source,name),join(production,name));
    for(const entry of await readdir(join(source,'packages'),{withFileTypes:true})) {
      if(entry.isDirectory() && await exists(join(source,'packages',entry.name,'package.json')))
        await file(join(source,'packages',entry.name,'package.json'),join(production,'packages',entry.name,'package.json'));
    }
    run(process.execPath,[npm,'ci','--omit=dev','--workspace=twincat-mcp','--workspace=twincat-mcp-core','--include-workspace-root=false','--no-audit','--no-fund'],production,env);
    await file(join(source,'LICENSE'),join(payload,'LICENSE'));
    await file(join(source,'package.json'),join(payload,'package.json'));
    await tree(join(production,'node_modules'),join(payload,'node_modules'),{workspaceLinks:true});
    for(const name of ['core','mcp']) {
      await file(join(source,'packages',name,'package.json'),join(payload,'packages',name,'package.json'));
      await tree(join(source,'packages',name,'dist'),join(payload,'packages',name,'dist'));
    }
    const core=join(payload,'node_modules/twincat-mcp-core');
    await file(join(source,'packages/core/package.json'),join(core,'package.json'));
    await tree(join(source,'packages/core/dist'),join(core,'dist'));
    await writeFile(join(payload,'build-provenance.json'),JSON.stringify({schemaVersion:1,revision:engineeringRevision,node:process.versions.node,packageLockSha256:sha(await readFile(join(source,'package-lock.json')))},null,2)+'\n');
    }
    const moved=join(scratch,'relocated'); await rename(payload,moved);
    const project=join(scratch,'Synthetic.plcproj'), pou=join(scratch,'FB_Station.TcPOU'), config=join(scratch,'engineering.json');
    await writeFile(project,'<Project><ItemGroup><Compile Include="FB_Station.TcPOU" /></ItemGroup></Project>');
    await writeFile(pou,'<TcPlcObject><POU Name="FB_Station" Id="synthetic"><Declaration><![CDATA[FUNCTION_BLOCK FB_Station\nVAR_INPUT\n Timeout : TIME := T#5s;\nEND_VAR]]></Declaration><Implementation><ST><![CDATA[// synthetic\n]]></ST></Implementation></POU></TcPlcObject>');
    await writeFile(config,JSON.stringify({targetAmsNetId:'127.0.0.1.1.1',readOnly:true,writeAllowlist:[],engineering:{enabled:true,backend:'configuredProjectFiles',projectFiles:[{path:project,type:'plc'}]}}));
    const settings={engineering:{entrypoint:join(moved,'packages/mcp/dist/index.js'),config}};
    const result=await probeServer('engineering',createOpenCodeConfig(settings).mcp.servers.engineering,{name:'plc_read_pou',arguments:{pou:'FB_Station'}},{env,cwd:scratch,timeout:30000});
    if(!JSON.stringify(result.result).includes('Timeout')) throw new Error('Relocated Engineering fixture failed');
    await rename(moved,payload);
  });
}
async function download(url, target, expected) {
  const response=await fetch(url,{signal:AbortSignal.timeout(120000)}); if(!response.ok) throw new Error('Download failed: '+url);
  const bytes=Buffer.from(await response.arrayBuffer()); if(expected && sha(bytes)!==expected) throw new Error('Download checksum mismatch: '+url);
  await writeFile(target,bytes); return bytes;
}
async function probeKnowledge(server, env, cwd) {
  const transport = new StdioClientTransport({ command:server.command[0], args:server.command.slice(1), env, cwd, stderr:'pipe' });
  let stderr=''; transport.stderr?.on('data', chunk => { stderr=(stderr+chunk).slice(-2000); });
  const client = new Client({name:'synthetic-input-probe',version:'1.0.0'},{capabilities:{},versionNegotiation:{mode:{pin:'2026-07-28'}}});
  try {
    await client.connect(transport,{timeout:30000});
    const catalog=await client.listTools({}, {timeout:30000});
    if(!catalog.tools.some(tool=>tool.name==='tc_get_corpus_status')) throw new Error('Knowledge catalog missing status');
    const result=await client.callTool({name:'tc_get_corpus_status',arguments:{}},{timeout:30000});
    if(client.getNegotiatedProtocolVersion()!=='2026-07-28' || result.isError || result.structuredContent?.status!=='not_available') throw new Error('Knowledge corpus status failed');
  } catch(error) { throw new Error('Relocated Knowledge MCP probe failed: '+error.message+' '+stderr); }
  finally { await client.close().catch(()=>{}); await transport.close().catch(()=>{}); }
}
async function knowledge(artifacts, license, licenseSha, probeOnly=false) {
  if(!isAbsolute(artifacts)) throw new Error('Knowledge release artifact directory must be absolute');
  const lock=JSON.parse(await readFile(join(root,'upstream/knowledge-lock.json'),'utf8'));
  for(const artifact of lock.artifacts) {
    const path=join(artifacts,artifact.name), s=await lstat(path);
    if(!s.isFile() || s.isSymbolicLink() || sha(await readFile(path))!==artifact.sha256) throw new Error('Knowledge release artifact checksum mismatch: '+artifact.name);
  }
  if(!probeOnly && (!license || !isAbsolute(license) || !/^[a-f0-9]{64}$/.test(licenseSha ?? ''))) throw new Error('Knowledge packaging requires a reviewed redistribution permission file and its SHA-256 explicitly');
  if(!probeOnly && sha(await readFile(license))!==licenseSha) throw new Error('Knowledge license checksum mismatch');
  if(process.arch!=='x64') throw new Error('Only the pinned x64 Python embedded archive is currently supported');
  const build = async(payload,scratch)=>{
    const env=isolated(scratch), archive=join(scratch,'python.zip');
    await download('https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip',archive,pyHash);
    const python=join(payload,'python'); await mkdir(python);
    run('tar.exe',['-xf',archive,'-C',python],scratch,env);
    await writeFile(join(python,'python312._pth'),'python312.zip\n.\n../site-packages\n../site-packages/win32\n../site-packages/win32/lib\n../site-packages/pythonwin\n../site-packages/pywin32_system32\n');
    const uv=run('where.exe',['uv.exe'],scratch,env,true).trim().split(/\r?\n/)[0];
    if(!uv) throw new Error('uv is required to install pinned wheels');
    const site=join(payload,'site-packages'); await mkdir(site);
    run(uv,['pip','install','--target',site,'--python',join(python,'python.exe'),'--require-hashes','--no-deps','--only-binary',':all:','-r',join(artifacts,lock.runtimeRequirements ?? 'runtime-requirements.txt')],scratch,env);
    const wheel=lock.artifacts.find(a=>a.name.endsWith('.whl'));
    run(uv,['pip','install','--target',site,'--python',join(python,'python.exe'),'--no-deps',join(artifacts,wheel.name)],scratch,env);
    await rm(join(site,`twincat_knowledge-${lock.version}.dist-info/direct_url.json`),{force:true});
    // Console-script wrappers produced by installers may contain absolute paths.
    await rm(join(site,'Scripts'),{recursive:true,force:true});
    const validationOverlay = await patchKnowledgeValidation(site, lock.version);
    await writeFile(join(payload,'assistant-validation-overlay.json'),JSON.stringify(validationOverlay,null,2)+'\n');
    if(!probeOnly) await file(license,join(payload,'LICENSE'));
    await writeFile(join(payload,'build-provenance.json'),JSON.stringify({schemaVersion:1,revision:lock.revision,version:lock.version,developmentOnly:lock.developmentOnly===true,python:lock.python,pythonEmbedSha256:pyHash,artifacts:lock.artifacts,licenseSha256:probeOnly?null:licenseSha},null,2)+'\n');
    const csc=join(process.env.SystemRoot,'Microsoft.NET/Framework/v4.0.30319/csc.exe');
    const launcher=join(payload,'twincat-knowledge.exe'), assemblyInfo=join(scratch,'AssemblyInfo.cs');
    run('powershell.exe',['-NoProfile','-NonInteractive','-File',join(root,'scripts/Write-ReleaseAssemblyInfo.ps1'),'-Kind','Knowledge','-Version',lock.version,'-Path',assemblyInfo],scratch,env);
    run(csc,['/nologo','/target:exe','/out:'+launcher,join(root,'scripts/KnowledgeLauncher.cs'),assemblyInfo],scratch,env);
    signArtifact(launcher);
    const moved=join(scratch,'relocated'); await rename(payload,moved);
    await createManifest(moved,{version:lock.version,architecture:process.arch});
    const version=run(join(moved,'twincat-knowledge.exe'),['--version'],scratch,env,true).trim();
    if(version!=='twincat-knowledge '+lock.version) throw new Error('Relocated Knowledge version mismatch');
    run(join(moved,'python/python.exe'),['-I','-B','-c','from twincat_knowledge.mcp_api.topic_server import run_topic_stdio'],scratch,env);
    const settings={knowledge:{executable:join(moved,'twincat-knowledge.exe')}};
    await probeKnowledge(createOpenCodeConfig(settings).mcp.servers.knowledge,env,scratch);
    await verifyManifest(moved);
    await rm(join(moved,'application-manifest.json'));
    await rename(moved,payload);
  };
  if(probeOnly) {
    await mkdir(inputRoot,{recursive:true}); const scratch=await mkdtemp(join(inputRoot,'.probe-knowledge-'));
    try { const payload=join(scratch,'payload'); await mkdir(payload); await build(payload,scratch); console.log('Relocated Knowledge corpus-status probe passed; no application input published.'); }
    finally { await rm(scratch,{recursive:true,force:true,maxRetries:12,retryDelay:250}); }
  } else await publish('knowledge',lock.version,build);
}
async function licenses() {
  if(process.arch!=='x64') throw new Error('Node license extraction currently supports x64');
  await mkdir(inputRoot,{recursive:true});
  for(const name of ['node','webview2']) if(await exists(join(inputRoot,name))) throw new Error('Output already exists: '+join(inputRoot,name));
  const scratch=await mkdtemp(join(inputRoot,'.build-licenses-'));
  try {
    const env=isolated(scratch), version=process.versions.node, zipName=`node-v${version}-win-x64.zip`, base=`https://nodejs.org/dist/v${version}/`;
    const sums=(await download(base+'SHASUMS256.txt',join(scratch,'SHASUMS256.txt'))).toString('utf8');
    const lines=sums.split(/\r?\n/).filter(l=>l.endsWith('  '+zipName));
    if(lines.length!==1 || !/^[a-f0-9]{64}  /.test(lines[0])) throw new Error('Official Node checksum entry missing');
    const zip=join(scratch,zipName); await download(base+zipName,zip,lines[0].slice(0,64));
    const extracted=join(scratch,'node-extracted'); await mkdir(extracted); run('tar.exe',['-xf',zip,'-C',extracted],scratch,env);
    const nodeDist=join(extracted,`node-v${version}-win-x64`);
    if(sha(await readFile(join(nodeDist,'node.exe')))!==sha(await readFile(process.execPath))) throw new Error('Running Node differs from the official distribution');
    const nuget=process.env.NUGET_PACKAGES || join(process.env.USERPROFILE,'.nuget/packages');
    const ver='1.0.4258.31', packageRoot=join(nuget,'microsoft.web.webview2',ver);
    const nugetMetadata=JSON.parse(await readFile(join(packageRoot,'.nupkg.metadata'),'utf8'));
    const projectLock=JSON.parse(await readFile(join(root,'native/IdeHost/X86/packages.lock.json'),'utf8'));
    const expected=projectLock.dependencies['.NETFramework,Version=v4.7.2']['Microsoft.Web.WebView2'];
    if(expected.resolved!==ver || nugetMetadata.contentHash!==expected.contentHash) throw new Error('WebView2 NuGet restore does not match the host lock');
    const nupkg=join(packageRoot,`microsoft.web.webview2.${ver}.nupkg`), hash=join(packageRoot,`microsoft.web.webview2.${ver}.nupkg.sha512`);
    const actual=createHash('sha512').update(await readFile(nupkg)).digest('base64');
    if(actual!==(await readFile(hash,'utf8')).trim()) throw new Error('WebView2 archive checksum mismatch');
    const localDotnet=join(root,'local-data/dotnet8/dotnet.exe');
    const dotnet=process.env.DOTNET_ROOT ? join(process.env.DOTNET_ROOT,'dotnet.exe') : (await exists(localDotnet) ? localDotnet : 'dotnet');
    run(dotnet,['nuget','verify',nupkg],scratch,{...env, ...(isAbsolute(dotnet)?{DOTNET_ROOT:dirname(dotnet)}:{}), DOTNET_CLI_HOME:scratch, DOTNET_GENERATE_ASPNET_CERTIFICATE:'false', DOTNET_CLI_TELEMETRY_OPTOUT:'1'});
    const extractedNuget=join(scratch,'webview2-extracted'); await mkdir(extractedNuget); run('tar.exe',['-xf',nupkg,'-C',extractedNuget],scratch,env);
    const node=join(scratch,'node'), web=join(scratch,'webview2'); await mkdir(node); await mkdir(web);
    await file(join(nodeDist,'LICENSE'),join(node,'LICENSE'));
    for(const name of ['LICENSE.txt','NOTICE.txt']) await file(join(extractedNuget,name),join(web,name));
    await rename(node,join(inputRoot,'node')); await rename(web,join(inputRoot,'webview2'));
    console.log('Sourced exact Node and locked WebView2 licenses.');
  } finally { await rm(scratch,{recursive:true,force:true}); }
}
const {values}=parseArgs({options:{component:{type:'string'},engineering:{type:'string'},'engineering-artifacts':{type:'string'},'knowledge-artifacts':{type:'string'},'knowledge-license':{type:'string'},'knowledge-license-sha256':{type:'string'},'output-root':{type:'string'},'signing-config':{type:'string'},'require-signing':{type:'boolean'}},strict:true});
try {
  if(process.platform!=='win32' || process.arch!=='x64' || Number(process.versions.node.split('.')[0])<22) throw new Error('Build inputs with Windows x64 Node 22+');
  if(values['output-root']) { if(!isAbsolute(values['output-root']) || resolve(values['output-root'])!==values['output-root']) throw new Error('OutputRoot must be absolute and normalized'); inputRoot=values['output-root']; }
  const component=(values.component??'All').toLowerCase();
  if(!['all','engineering','knowledge','knowledgeprobe','licenses'].includes(component)) throw new Error('Unknown component');
  if(component==='all' && (!values['knowledge-license'] || !isAbsolute(values['knowledge-license']) || !/^[a-f0-9]{64}$/.test(values['knowledge-license-sha256'] ?? ''))) throw new Error('Knowledge packaging requires a reviewed redistribution permission file and its SHA-256 explicitly');
  if(component==='all') {
    if(sha(await readFile(values['knowledge-license']))!==values['knowledge-license-sha256']) throw new Error('Knowledge license checksum mismatch');
    const lock=JSON.parse(await readFile(join(root,'upstream/knowledge-lock.json'),'utf8'));
    if(!isAbsolute(values['knowledge-artifacts'])) throw new Error('Knowledge release artifact directory must be absolute');
    for(const artifact of lock.artifacts) {
      const path=join(values['knowledge-artifacts'],artifact.name), stat=await lstat(path);
      if(!stat.isFile() || stat.isSymbolicLink() || sha(await readFile(path))!==artifact.sha256) throw new Error('Knowledge release artifact checksum mismatch: '+artifact.name);
    }
    for(const name of ['engineering','knowledge','node','webview2']) if(await exists(join(inputRoot,name))) throw new Error('Output already exists: '+join(inputRoot,name));
  }
  if(component==='all' || component==='engineering') await engineering(values.engineering,values['engineering-artifacts']);
  if(component==='all' || component==='knowledge') await knowledge(values['knowledge-artifacts'],values['knowledge-license'],values['knowledge-license-sha256']);
  if(component==='knowledgeprobe') await knowledge(values['knowledge-artifacts'],undefined,undefined,true);
  if(component==='all' || component==='licenses') await licenses();
} catch(error) { console.error('Application input build failed: '+error.message); process.exitCode=1; }
