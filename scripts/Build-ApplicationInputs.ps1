param(
  [ValidateSet('All','Engineering','Knowledge','KnowledgeProbe','Licenses')][string]$Component = 'All',
  [string]$EngineeringCheckout = (Join-Path (Split-Path $PSScriptRoot -Parent) 'local-data\upstream\engineering'),
  [string]$EngineeringArtifacts,
  [string]$KnowledgeArtifacts,
  [string]$OutputRoot = (Join-Path (Split-Path $PSScriptRoot -Parent) 'artifacts\application-inputs'),
  [string]$SigningConfig,
  [switch]$RequireSigning
)
$ErrorActionPreference = 'Stop'
if (-not $KnowledgeArtifacts -and $Component -in @('All','Knowledge','KnowledgeProbe')) {
    $pin = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../upstream/knowledge-lock.json') -Raw | ConvertFrom-Json
    $KnowledgeArtifacts = Join-Path $env:LOCALAPPDATA ("TwinCatAssistant\knowledge-runtime\$($pin.version)\packages")
}
$arguments = @((Join-Path $PSScriptRoot 'build-application-inputs.mjs'), '--component', $Component, '--engineering', $EngineeringCheckout, '--output-root', $OutputRoot)
if ($KnowledgeArtifacts) { $arguments += @('--knowledge-artifacts', $KnowledgeArtifacts) }
if ($EngineeringArtifacts) { $arguments += @('--engineering-artifacts', $EngineeringArtifacts) }
if ($SigningConfig) { $arguments += @('--signing-config', (Resolve-Path -LiteralPath $SigningConfig).Path) }
if ($RequireSigning) { $arguments += '--require-signing' }
& node @arguments
if ($LASTEXITCODE -ne 0) { throw 'Application input build failed; inspect the specific error above.' }
