import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

// Host-target contracts and synthetic host classification. These checks are a
// static preflight, never live host acceptance (docs/HOST_ACCEPTANCE_MATRIX.md).
const root = fileURLToPath(new URL('..', import.meta.url));
const script = join(root, 'scripts', 'Get-AssistantHostInventory.ps1');
const targets = JSON.parse(await readFile(join(root, 'native', 'host-targets.json'), 'utf8'));

function findPowerShell() {
  const preferred = process.env.TC_TEST_POWERSHELL ? [process.env.TC_TEST_POWERSHELL] : [];
  for (const candidate of [...preferred, ...(process.platform === 'win32' ? ['powershell.exe', 'pwsh'] : ['pwsh'])]) {
    const probe = spawnSync(candidate, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.Major'], { encoding: 'utf8' });
    if (probe.status === 0) return candidate;
  }
  return null;
}
const powershell = findPowerShell();
const skipShell = powershell ? false : 'PowerShell is not available';

function runScript(args) {
  const result = spawnSync(powershell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...args],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  return { status: result.status, stderr: result.stderr, document: result.stdout.trim() ? JSON.parse(result.stdout) : null };
}

let scratch;
test.before(async () => { scratch = await mkdtemp(join(tmpdir(), 'tc-host-inventory-')); });
test.after(async () => { if (scratch) await rm(scratch, { recursive: true, force: true }); });

let counter = 0;
async function evaluate(facts, extra = []) {
  const path = join(scratch, `facts-${counter++}.json`);
  await writeFile(path, JSON.stringify(facts));
  return runScript(['-InventoryPath', path, ...extra]);
}

// Sanitized shape of the verified 2026-11-05 machine.
function shell(overrides = {}) {
  return {
    id: 'tcxaeshell:TcXaeShell\\15.0', kind: 'TcXaeShell', displayName: 'TwinCAT XAE Shell', productVersion: '1.22.0.0',
    discoverySource: 'registry', registryView: 'Registry32', registryKey: 'SOFTWARE\\Beckhoff\\TcXaeShell\\15.0', registeredRoot: 'C:\\Fixture\\Shell15',
    executable: { name: 'TcXaeShell.exe', fileVersion: '15.0.0.0', architecture: 'x86' },
    shellBase: { msenvVersion: '15.0.35826.140 built by: D15.9', major: 15, minor: 0 },
    dte: { progId: 'TcXaeShell.DTE.15.0', registered: true, matchesExecutable: true },
    twinCatIntegration: { present: true, xaeBase: true, xaePlc: true, supportedVisualStudioVersion: '15.0' },
    configurationChangedMarker: { present: true },
    assistantPayloads: [{ identity: 'TwinCatAssistant.Native.X86', version: '0.1.9', productArchitecture: 'x86',
      installationTargetId: 'Microsoft.VisualStudio.IntegratedShell', installationTargetVersion: '[15.0,17.0)' }],
    running: [],
    ...overrides,
  };
}
function shell64(overrides = {}) {
  return shell({
    id: 'tcxaeshell:TcXaeShell\\17.0', kind: 'TcXaeShell64', productVersion: '9.0.2.0',
    registryView: 'Registry64', registryKey: 'SOFTWARE\\Beckhoff\\TcXaeShell\\17.0', registeredRoot: 'C:\\Fixture\\Shell17',
    executable: { name: 'TcXaeShell.exe', fileVersion: '17.0.0.0', architecture: 'amd64' },
    shellBase: { msenvVersion: '17.0.37328.7 built by: d17.12', major: 17, minor: 0 },
    dte: { progId: 'TcXaeShell.DTE.17.0', registered: true, matchesExecutable: true },
    assistantPayloads: [],
    ...overrides,
  });
}
const classicInterop = {
  path: 'C:\\TwinCAT\\3.1\\Components\\TcBlockDiagram\\Common\\TCatSysManagerLib.dll', source: 'twincat-install-dir', valid: true,
};
const gacInterop = {
  path: 'C:\\Windows\\Microsoft.NET\\assembly\\GAC_MSIL\\TCatSysManagerLib\\v4.0_3.4.0.0__180016cd49e5e8c3\\TCatSysManagerLib.dll', source: 'dotnet-gac', valid: true,
};

function facts({ version = '3.1.4024.78', mechanism = 'classic-setup', hosts = [shell()],
  netfx = 533509, webView2 = [{ version: '156.0.4314.58' }], automationInterop = classicInterop } = {}) {
  const family = /^3\.1\.(\d{4})/.exec(version ?? '')?.[1] ?? null;
  return {
    windows: { productName: 'Windows 11 Enterprise', displayVersion: '25H2', build: '26200', architecture: 'amd64' },
    twinCat: { version, family, installationMechanism: mechanism, automationInterop },
    prerequisites: { netFrameworkRelease: netfx, webView2 },
    hosts,
  };
}
function dualShellFacts(overrides = {}) {
  return facts({
    version: '3.1.4026.29', mechanism: 'package-manager', automationInterop: gacInterop,
    hosts: [shell({ productVersion: '1.23.0.0', assistantPayloads: [] }), shell64()],
    ...overrides,
  });
}
const only = document => { assert.equal(document.evaluation.hosts.length, 1); return document.evaluation.hosts[0]; };

test('target description lists the three alpha target configurations', () => {
  assert.equal(targets.schemaVersion, 1);
  assert.deepEqual(targets.policy.installerEligibleClassifications, ['alpha-target']);
  const alpha = targets.targets.filter(target => target.status === 'alpha-target');
  assert.deepEqual(alpha.map(target => [target.id, target.payload.packageDirectory, target.twinCat.verifiedBuilds]), [
    ['tcxaeshell-x86-tc4024', 'host/x86', ['3.1.4024.78']],
    ['tcxaeshell-x86-tc4026', 'host/x86', ['3.1.4026.29']],
    ['tcxaeshell64-amd64-tc4026', 'host/amd64', ['3.1.4026.29']],
  ]);
  for (const { match, twinCat, prerequisites } of alpha) {
    assert.equal(prerequisites.webView2Runtime.minimumVersion, '111.0.0.0');
    const shellMajor = match.processArchitecture === 'amd64' ? 17 : 15;
    assert.equal(match.twinCatFamily, twinCat.family);
    assert.equal(match.shellBaseMajor, shellMajor);
    assert.equal(match.dteProgId, `TcXaeShell.DTE.${shellMajor}.0`);
    assert.deepEqual(match.registryKey, {
      view: shellMajor === 17 ? 'Registry64' : 'Registry32',
      path: `SOFTWARE\\Beckhoff\\TcXaeShell\\${shellMajor}.0`, installDirValue: 'InstallDir',
    });
  }
  for (const claim of ['TcXaeShell64', 'TwinCAT 3.1.4026', 'full Visual Studio']) assert.ok(targets.policy.noGlobalSupportClaims.includes(claim));
  const ids = new Set(targets.targets.map(target => target.id));
  assert.equal(ids.size, targets.targets.length);
  for (const target of targets.targets) assert.ok(['alpha-target', 'unaccepted', 'blocked', 'out-of-scope'].includes(target.status), target.id);
});

test('alpha acceptance records every gate with a defined status and evidence', () => {
  const statuses = Object.keys(targets.gateStatuses);
  const alpha = targets.targets.find(target => target.status === 'alpha-target');
  assert.deepEqual(Object.keys(alpha.acceptance).sort(), targets.gates.map(gate => gate.id).sort());
  for (const [gate, record] of Object.entries(alpha.acceptance)) {
    assert.ok(statuses.includes(record.status), gate);
    assert.match(record.evidence, /^docs\/[A-Z_]+\.md$/, gate);
    if (!['passed', 'passed-user-reported'].includes(record.status)) assert.ok(record.status === 'open' || record.open, `${gate} must say what is open`);
  }
  // The known restored-editor hang has no established cause and keeps this gate open.
  assert.equal(alpha.acceptance['cold-start-restored-editors'].status, 'open');
  assert.notEqual(alpha.acceptance['update-rollback'].status, 'passed');
});

test('payload installation targets match the source VSIX manifests', async () => {
  const manifest = async architecture => {
    const text = await readFile(join(root, 'native', 'IdeHost', architecture, 'source.extension.vsixmanifest'), 'utf8');
    const [, id, versionRange] = text.match(/<InstallationTarget\s+Id="([^"]+)"\s+Version="([^"]+)"/);
    return { identity: text.match(/<Identity\s+Id="([^"]+)"/)[1], id, versionRange, productArchitecture: text.match(/<ProductArchitecture>([^<]+)</)[1] };
  };
  const byId = id => targets.targets.find(target => target.id === id);
  for (const [architecture, targetId] of [['X86', 'tcxaeshell-x86-tc4024'], ['X86', 'tcxaeshell-x86-tc4026'], ['Amd64', 'tcxaeshell64-amd64-tc4026']]) {
    const { identity, ...installationTarget } = await manifest(architecture);
    assert.equal(byId(targetId).payload.identity, identity);
    assert.deepEqual(byId(targetId).payload.vsixInstallationTarget, installationTarget);
  }
});

test('inventory script is read-only by construction', async () => {
  const source = (await readFile(script, 'utf8')).replace(/<#[\s\S]*?#>/, '').replace(/#.*$/gm, '');
  for (const forbidden of [/Start-Process/i, /Stop-Process/i, /Invoke-Expression|\biex\b/i, /-ComObject/i, /GetActiveObject|GetRunningObjectTable|BindToMoniker/i,
    /Set-Item|New-ItemProperty|Remove-Item|Rename-Item|Move-Item|Copy-Item|Clear-Content|Set-Content|Add-Content/i,
    /CreateSubKey|DeleteSubKey|\.SetValue\(|DeleteValue/i, /&\s*\$?tcpkg|tcpkg(\.exe)?\s+(list|config|install|update|uninstall)/i,
    /OpenSubKey\([^)]*\$true/i, /Add-Type/i, /\.Kill\(|CloseMainWindow/i]) {
    assert.doesNotMatch(source, forbidden);
  }
  const writes = source.match(/WriteAll\w+\(/g) ?? [];
  assert.equal(writes.length, 1, 'only -OutputPath may be written');
});

test('verified TcXaeShell x86 with TwinCAT 4024.78 is the alpha target, without claiming acceptance', { skip: skipShell }, async () => {
  const { status, document } = await evaluate(facts(), ['-RequireAlphaTarget']);
  assert.equal(status, 0);
  assert.equal(document.collection.mode, 'supplied');
  const host = only(document);
  assert.equal(host.classification, 'alpha-target');
  assert.equal(host.installerDecision, 'eligible');
  assert.equal(host.targetId, 'tcxaeshell-x86-tc4024');
  assert.deepEqual(host.warnings, []);
  assert.equal(document.evaluation.liveAcceptance, false);
  assert.ok(host.openGates.includes('cold-start-restored-editors'));
  assert.ok(host.openGates.includes('update-rollback'));
  const alpha = targets.targets.find(target => target.id === 'tcxaeshell-x86-tc4024');
  for (const [gate, record] of Object.entries(alpha.acceptance)) assert.equal(host.gates[gate], record.status);
});

test('another 4024 sub-build is only an unverified candidate and is refused', { skip: skipShell }, async () => {
  const { status, document } = await evaluate(facts({ version: '3.1.4024.62' }), ['-RequireAlphaTarget']);
  assert.equal(status, 3);
  const host = only(document);
  assert.equal(host.classification, 'alpha-target-unverified-build');
  assert.equal(host.installerDecision, 'refuse');
  assert.match(host.reasons.join(' '), /3\.1\.4024\.62.*not a verified build/);
});

test('verified 4026 with GAC interop lists both shell registrations as eligible', { skip: skipShell }, async () => {
  const { status, document, stderr } = await evaluate(dualShellFacts(), ['-RequireAlphaTarget']);
  assert.equal(status, 0, stderr);
  assert.deepEqual(document.evaluation.eligibleHosts, ['tcxaeshell:TcXaeShell\\15.0', 'tcxaeshell:TcXaeShell\\17.0']);
  assert.deepEqual(document.evaluation.hosts.map(host => host.targetId), ['tcxaeshell-x86-tc4026', 'tcxaeshell64-amd64-tc4026']);
  assert.equal(document.facts.twinCat.automationInterop.source, 'dotnet-gac');
  assert.equal(document.evaluation.liveAcceptance, false);
  for (const host of document.evaluation.hosts) {
    assert.equal(host.classification, 'alpha-target');
    assert.equal(host.installerDecision, 'eligible');
    assert.deepEqual(host.warnings, []);
    assert.deepEqual(host.openGates, targets.gates.map(gate => gate.id));
  }
});

test('preflight refuses mismatched discovery evidence and invalid interop', { skip: skipShell }, async () => {
  for (const [fixture, reason] of [
    [dualShellFacts({ hosts: [shell64({ registryView: 'Registry32' })] }), /Registry64/],
    [dualShellFacts({ hosts: [shell64({ registryKey: 'SOFTWARE\\Beckhoff\\TcXaeShell64\\17.0' })] }), /TcXaeShell\\17\.0/],
    [facts({ hosts: [shell({ discoverySource: 'fallback' })] }), /Registry32/],
    [facts({ automationInterop: gacInterop }), /assembly is invalid/],
    [dualShellFacts({ hosts: [shell64()], automationInterop: { ...gacInterop, valid: false, reason: 'Rejected reparse point.' } }), /reparse point/],
  ]) {
    const { document, status } = await evaluate(fixture, ['-RequireAlphaTarget']);
    assert.equal(status, 3);
    assert.match(only(document).reasons.join(' '), reason);
  }
});

test('unverified 4026 builds and full Visual Studio variants are refused', { skip: skipShell }, async () => {
  const cases = [
    [dualShellFacts({ version: '3.1.4026.17', hosts: [shell()] }), 'tcxaeshell-x86-tc4026', 'alpha-target-unverified-build'],
    [dualShellFacts({ version: '3.1.4026.17', hosts: [shell64()] }), 'tcxaeshell64-amd64-tc4026', 'alpha-target-unverified-build'],
    [facts({ hosts: [shell({ id: 'vs:2019', kind: 'VisualStudio', executable: { name: 'devenv.exe', fileVersion: '16.11.37827.8', architecture: 'x86' }, shellBase: { major: 16 }, assistantPayloads: [] })] }),
      'visualstudio-2017-2019-x86', 'unaccepted'],
    [facts({ version: '3.1.4026.17', hosts: [shell({ id: 'vs:2022', kind: 'VisualStudio', executable: { name: 'devenv.exe', fileVersion: '17.14.0', architecture: 'amd64' }, shellBase: { major: 17 }, assistantPayloads: [] })] }),
      'visualstudio-2022-amd64', 'unaccepted'],
    [facts({ version: '3.1.4026.17', hosts: [shell({ id: 'vs:2026', kind: 'VisualStudio', executable: { name: 'devenv.exe', fileVersion: '18.0.0', architecture: 'amd64' }, shellBase: { major: 18 }, assistantPayloads: [] })] }),
      'visualstudio-2026', 'out-of-scope'],
  ];
  for (const [input, targetId, classification] of cases) {
    const host = only((await evaluate(input)).document);
    assert.equal(host.targetId, targetId);
    assert.equal(host.classification, classification);
    assert.equal(host.installerDecision, 'refuse');
    assert.ok(host.reasons.length > 0);
    assert.ok(Object.values(host.gates).every(gate => gate === 'open'), targetId);
  }
});

test('mismatched shell identity or missing preflight requirements fail closed', { skip: skipShell }, async () => {
  const cases = [
    [facts({ hosts: [shell({ twinCatIntegration: { present: false, xaeBase: false, xaePlc: false } })] }), 'not-usable', /XAE Base\/Plc integration/],
    [facts({ netfx: 461308 }), 'prerequisite-missing', /\.NET Framework/],
    [facts({ webView2: [] }), 'prerequisite-missing', /No WebView2 runtime is registered\./],
    [facts({ version: null }), 'unknown', /not identified/],
    [facts({ hosts: [shell({ executable: { name: 'TcXaeShell.exe', fileVersion: '15.0.1.0', architecture: 'x86' } })] }), 'unknown', /executable version/],
    [dualShellFacts({ hosts: [shell64({ executable: { ...shell64().executable, architecture: 'x86' } })] }), 'unknown', /kind\/architecture/],
    [dualShellFacts({ hosts: [shell64({ executable: { ...shell64().executable, fileVersion: '17.0.1.0' } })] }), 'unknown', /executable version/],
    [dualShellFacts({ hosts: [shell64({ dte: { ...shell64().dte, matchesExecutable: false } })] }), 'not-usable', /TcXaeShell\.DTE\.17\.0/],
    [dualShellFacts({ hosts: [shell64({ dte: shell().dte })] }), 'not-usable', /TcXaeShell\.DTE\.17\.0/],
    [dualShellFacts({ hosts: [shell64({ configurationChangedMarker: { present: false } })] }), 'not-usable', /configuration change marker/],
    [dualShellFacts({ hosts: [shell64()], automationInterop: null }), 'not-usable', /Automation Interface assembly/],
  ];
  for (const [input, classification, reason] of cases) {
    const host = only((await evaluate(input)).document);
    assert.equal(host.classification, classification);
    assert.equal(host.installerDecision, 'refuse');
    assert.match(host.reasons.join(' '), reason);
  }
});

test('WebView2 preflight requires at least one valid runtime at or above the minimum', { skip: skipShell }, async () => {
  for (const versions of [['105.0.1343.27'], ['110.99'], ['not-a-version'], [''], ['105.0.1343.27', 'not-a-version']]) {
    const result = await evaluate(facts({ webView2: versions.map(version => ({ version })) }), ['-RequireAlphaTarget']);
    assert.equal(result.status, 3, result.stderr);
    const host = only(result.document);
    assert.equal(host.classification, 'prerequisite-missing');
    assert.equal(host.installerDecision, 'refuse');
    assert.deepEqual(host.reasons, [
      'WebView2 runtime minimum is 111.0.0.0 (Chromium 111+ required for the embedded chat UI). ' +
      `Detected versions: ${versions.map(version => version || '(empty)').join(', ')}.`,
    ]);
  }
  for (const versions of [['111.0'], ['111.0.0'], ['111.0.0.0'], ['105.0.1343.27', '130.0.0.0']]) {
    const result = await evaluate(facts({ webView2: versions.map(version => ({ version })) }), ['-RequireAlphaTarget']);
    assert.equal(result.status, 0, result.stderr);
    const host = only(result.document);
    assert.equal(host.classification, 'alpha-target');
    assert.equal(host.installerDecision, 'eligible');
  }
});

test('installation-state anomalies are reported as warnings', { skip: skipShell }, async () => {
  const amd64Payload = { identity: 'TwinCatAssistant.Native.Amd64', version: '0.1.9', productArchitecture: 'amd64' };
  const input = facts({ mechanism: 'unknown', hosts: [shell({ assistantPayloads: [...shell().assistantPayloads, amd64Payload] })] });
  const host = only((await evaluate(input)).document);
  assert.equal(host.classification, 'alpha-target');
  const warnings = host.warnings.join('\n');
  assert.match(warnings, /2 Assistant payloads are discoverable/);
  assert.match(warnings, /declares amd64 but the host runs x86/);
  assert.match(warnings, /not the payload for tcxaeshell-x86-tc4024/);
  assert.match(warnings, /Installation mechanism 'unknown'/);
});

test('a recorded full inventory document can be re-evaluated', { skip: skipShell }, async () => {
  const first = (await evaluate(facts())).document;
  const second = (await evaluate(first)).document;
  assert.deepEqual(second.evaluation.hosts, first.evaluation.hosts);
  const none = await evaluate(facts({ hosts: [] }), ['-RequireAlphaTarget']);
  assert.equal(none.status, 3);
  assert.equal(none.document.evaluation.eligibleForAlphaInstaller, false);
});

function hostProcesses() {
  const output = execFileSync('tasklist.exe', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' });
  return output.split(/\r?\n/).filter(line => /^"(TcXaeShell|TcXaeShell64|devenv)\.exe"/i.test(line))
    .map(line => line.split('","')[1]).sort().join(',');
}

test('live collection is read-only and keeps user paths out of the record', { skip: process.platform !== 'win32' || skipShell, timeout: 60000 }, async () => {
  const before = hostProcesses();
  const { status, document, stderr } = runScript([]);
  assert.equal(status, 0, stderr);
  assert.equal(hostProcesses(), before, 'no IDE process may be started or stopped');
  assert.equal(document.kind, 'twincat-assistant-host-inventory');
  assert.equal(document.collection.mode, 'live-read-only');
  assert.equal(document.facts.twinCat.tcpkg.executed, false);
  assert.ok(Array.isArray(document.facts.hosts));
  assert.equal(document.evaluation.hosts.length, document.facts.hosts.length);
  assert.equal(document.evaluation.liveAcceptance, false);
  if (Number(document.facts.windows.build) >= 22000) assert.match(document.facts.windows.productName, /^Windows 11/);
  assert.ok(!JSON.stringify(document).toLowerCase().includes(homedir().toLowerCase().replace(/\\/g, '\\\\')), 'user profile paths must be redacted');
  for (const host of document.facts.hosts) assert.ok(host.running.every(instance => Object.keys(instance).sort().join() === 'pid,sessionId,startTimeUtc'));
});

test('in-process host classification mirrors the alpha target description', async () => {
  const source = await readFile(join(root, 'native', 'Shared', 'HostIdentity.cs'), 'utf8');
  const shellTargets = [...source.matchAll(/new ShellTarget\(([^\n]+)\)/g)].map(([, args]) => JSON.parse('[' + args + ']'));
  assert.deepEqual(shellTargets, targets.targets.filter(target => target.status === 'alpha-target').map(({ id, match, twinCat, payload }) =>
    [id, match.hostKind, match.processArchitecture, match.executableName, match.executableFileVersion, match.shellBaseMajor,
      match.twinCatFamily, payload.packageDirectory, ...twinCat.verifiedBuilds]));
  for (const target of targets.targets.filter(target => target.status !== 'alpha-target')) {
    assert.ok(source.includes(`"${target.id}", "${target.status}"`), `${target.id} must classify as ${target.status} in process`);
  }
});
