import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
test('TwinCAT collection identifies classic and Package Manager installs and uses the matching interop source', {skip:process.platform!=='win32'},async()=>{
  const path=new URL('../scripts/Get-AssistantHostInventory.ps1',import.meta.url);
  const source=await readFile(path,'utf8');
  // Exercise only the collector function with registry/file/command providers
  // replaced in this child process. No real collection, registry write or IDE.
  const select=name=>source.match(new RegExp(`function ${name}[^]*?(?=\\nfunction |\\n# -)`))?.[0];
  const functions=[select('Get-TwinCatFamily'),select('Get-TwinCatFacts')];
  assert.ok(functions.every(Boolean));
  const code=`$ErrorActionPreference='Stop'
function Get-RegistryValue($h,$v,$p,$n) {
    if ($n -eq 'TcVersion' -and $v -eq 'Registry32') { return $script:fixtureVersion }
    if ($n -eq 'InstallDir' -and $v -eq 'Registry64') { return 'C:\\Fixture' }
}
function Get-FileFacts($p) { return $null }
function Get-AutomationInteropFacts($p,$source) {
    if (($p -eq $script:classicInterop -and $script:classicPresent) -or ($p -eq $script:gacInterop -and $script:gacPresent)) {
        return [ordered]@{path=$p;source=$source;valid=$true}
    }
    return $null
}
function Protect-Path($p){return $p}
function Get-Command{param($Name,$ErrorAction);return @{Source='C:\\Fixture\\tcpkg.exe'}}
${functions.join('\n')}
$setup=@([pscustomobject]@{displayName='Beckhoff TwinCAT 3.1 (Build 4024)';displayVersion='3.1.4024.78';installDate='20261110';publisher='Beckhoff'})
$classicInterop='C:\\Fixture\\Components\\TcBlockDiagram\\Common\\TCatSysManagerLib.dll'
$gacInterop=Join-Path $env:WINDIR 'Microsoft.NET\\assembly\\GAC_MSIL\\TCatSysManagerLib\\v4.0_3.4.0.0__180016cd49e5e8c3\\TCatSysManagerLib.dll'
$gacPresent=$true
$classicPresent=$true
$fixtureVersion='3.1.4024.78';$classic=Get-TwinCatFacts $setup
$classicPresent=$false;$classicNoInterop=Get-TwinCatFacts $setup
$fixtureVersion='3.1.4026.29';$modern=Get-TwinCatFacts $setup
$gacPresent=$false;$missing=Get-TwinCatFacts $setup
@{classic=$classic;classicNoInterop=$classicNoInterop.automationInterop;modern=$modern;missing=$missing.automationInterop;gacPath=$gacInterop}|ConvertTo-Json -Depth 6 -Compress`;
  const run=spawnSync('powershell.exe',['-NoProfile','-EncodedCommand',Buffer.from(code,'utf16le').toString('base64')],{encoding:'utf8',windowsHide:true});
  assert.equal(run.status,0,run.stderr);
  const { classic, classicNoInterop, modern, missing, gacPath } = JSON.parse(run.stdout);
  assert.equal(classic.installationMechanism, 'classic-setup');
  assert.equal(classic.tcpkg.found, true);
  assert.deepEqual(classic.automationInterop, {
    path: 'C:\\Fixture\\Components\\TcBlockDiagram\\Common\\TCatSysManagerLib.dll', source: 'twincat-install-dir', valid: true,
  });
  assert.equal(modern.installationMechanism, 'package-manager');
  assert.equal(modern.version, '3.1.4026.29');
  assert.deepEqual(modern.automationInterop, { path: gacPath, source: 'dotnet-gac', valid: true });
  assert.equal(classicNoInterop, null);
  assert.equal(missing, null);
});
