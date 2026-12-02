[CmdletBinding()]
param(
    [Parameter(Mandatory)][string[]]$Path,
    [ValidateSet('None','CertStore','AzureArtifactSigning','ExternalCommand')][string]$Mode,
    [string]$SigningConfig,
    [switch]$RequireSigning,
    [switch]$VerifyOnly,
    [string]$ExpectedThumbprint,
    [string]$ExpectedSubject,
    [switch]$AllowUntrustedRootForTests
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Find-SignTool {
    if ($config['SignToolPath']) {
        return (Get-Command $config['SignToolPath'] -CommandType Application).Source
    }
    $command = Get-Command signtool.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($command) { return $command.Source }
    $kits = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'Windows Kits/10/bin'
    Get-ChildItem -LiteralPath $kits -Directory -ErrorAction SilentlyContinue |
        Where-Object Name -Match '^\d+\.\d+\.\d+\.\d+$' |
        Sort-Object { [version]$_.Name } -Descending |
        ForEach-Object { Join-Path $_.FullName 'x64/signtool.exe' } |
        Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
}

function Invoke-SigningTool([string]$Tool, [string[]]$Arguments) {
    # Quote each argument for the Windows executable argument parser directly.
    $commandLine = ($Arguments | ForEach-Object {
        '"' + ($_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"'
    }) -join ' '
    $info = [Diagnostics.ProcessStartInfo]::new($Tool, $commandLine)
    $info.UseShellExecute = $false
    $process = [Diagnostics.Process]::Start($info)
    try {
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw "Signing command exited with code $($process.ExitCode)." }
    } finally { $process.Dispose() }
}

function Read-EmbeddedSignature([string]$File) {
    if ([IO.Path]::GetExtension($File) -ieq '.ps1') {
        $source = [IO.File]::ReadAllText($File)
        $block = [regex]::Match($source, '(?m)^# SIG # Begin signature block\r?\n((?:# [A-Za-z0-9+/=]+\r?\n)+)# SIG # End signature block\s*\z')
        if (!$block.Success) { throw "Missing embedded script signature: $File" }
        return ,([Convert]::FromBase64String(($block.Groups[1].Value -replace '(?m)^# ', '')))
    }
    $reader = [IO.BinaryReader]::new([IO.File]::OpenRead($File))
    try {
        if ($reader.ReadUInt16() -ne 0x5a4d) { throw "Expected a PE file: $File" }
        $reader.BaseStream.Position = 0x3c
        $header = $reader.ReadUInt32()
        $reader.BaseStream.Position = $header
        if ($reader.ReadUInt32() -ne 0x4550) { throw "Invalid PE header: $File" }
        $reader.BaseStream.Position = $header + 24
        $directories = switch ($reader.ReadUInt16()) {
            0x10b { 96 }
            0x20b { 112 }
            default { throw "Unsupported PE optional header: $File" }
        }
        $reader.BaseStream.Position = $header + 24 + $directories + 4 * 8
        $offset = $reader.ReadUInt32()
        $size = $reader.ReadUInt32()
        if (!$offset -or $size -lt 8 -or $size -gt 16MB -or ([long]$offset + $size) -gt $reader.BaseStream.Length) {
            throw "Invalid PE certificate table: $File"
        }
        $reader.BaseStream.Position = $offset
        $length = $reader.ReadUInt32()
        $revision = $reader.ReadUInt16()
        $type = $reader.ReadUInt16()
        if ($length -lt 8 -or $length -gt $size -or ($size - $length) -gt 7 -or $revision -ne 0x200 -or $type -ne 2) {
            throw "Expected one embedded PE Authenticode signature: $File"
        }
        return ,($reader.ReadBytes($length - 8))
    } finally { $reader.Dispose() }
}

function Read-DerValue([byte[]]$Data, [ref]$Offset, [int]$Tag, [int]$Limit) {
    $start = [int]$Offset.Value
    if ($start + 2 -gt $Limit -or $Data[$start] -ne $Tag) { throw 'Malformed Authenticode digest data.' }
    $length = [long]$Data[$start + 1]
    $start += 2
    if ($length -ge 128) {
        $lengthBytes = $length -band 127
        if ($lengthBytes -notin 1..4 -or $start + $lengthBytes -gt $Limit) { throw 'Malformed Authenticode digest length.' }
        $length = 0
        for ($i = 0; $i -lt $lengthBytes; $i++) { $length = ($length -shl 8) + $Data[$start++] }
    }
    if ($start + $length -gt $Limit) { throw 'Truncated Authenticode digest data.' }
    $Offset.Value = [int]($start + $length)
    @{ Start=$start; End=$Offset.Value; Length=[int]$length }
}

function Assert-Sha256FileDigest($ContentInfo) {
    if ($ContentInfo.ContentType.Value -ne '1.3.6.1.4.1.311.2.1.4') { throw 'Expected Authenticode indirect data.' }
    $data = $ContentInfo.Content
    $offset = 0
    $indirectData = Read-DerValue $data ([ref]$offset) 0x30 $data.Length
    $offset = $indirectData.Start
    $null = Read-DerValue $data ([ref]$offset) 0x30 $indirectData.End
    $digestInfo = Read-DerValue $data ([ref]$offset) 0x30 $indirectData.End
    $offset = $digestInfo.Start
    $algorithm = Read-DerValue $data ([ref]$offset) 0x30 $digestInfo.End
    $digest = Read-DerValue $data ([ref]$offset) 0x04 $digestInfo.End
    $offset = $algorithm.Start
    $oid = Read-DerValue $data ([ref]$offset) 0x06 $algorithm.End
    if ($digest.Length -ne 32 -or [BitConverter]::ToString($data, $oid.Start, $oid.Length) -cne '60-86-48-01-65-03-04-02-01') {
        throw 'Expected a SHA-256 Authenticode file digest.'
    }
}

function Assert-Signature([string]$File) {
    $signature = Get-AuthenticodeSignature -LiteralPath $File
    $syntheticRoot = $false
    if ($AllowUntrustedRootForTests -and $signature.Status -in @('NotTrusted','UnknownError') -and $signature.SignerCertificate) {
        # Windows PowerShell may report an untrusted self-signed root as UnknownError.
        $chain = [Security.Cryptography.X509Certificates.X509Chain]::new()
        try {
            $chain.ChainPolicy.RevocationMode = 'NoCheck'
            [void]$chain.Build($signature.SignerCertificate)
            $syntheticRoot = $chain.ChainElements.Count -eq 1 -and $chain.ChainStatus.Count -eq 1 -and
                $chain.ChainStatus[0].Status -eq 'UntrustedRoot'
        } finally { $chain.Dispose() }
    }
    if (($signature.Status -ne 'Valid' -and !$syntheticRoot) -or
        !$signature.SignerCertificate -or $signature.SignatureType -ne 'Authenticode') {
        throw "Authenticode verification failed ($($signature.Status)): $File"
    }
    if ($ExpectedThumbprint -and $signature.SignerCertificate.Thumbprint -ine $ExpectedThumbprint) { throw "Unexpected signer thumbprint: $File" }
    if ($ExpectedSubject -and $signature.SignerCertificate.Subject -cne $ExpectedSubject) { throw "Unexpected signer subject: $File" }
    $cms = [Security.Cryptography.Pkcs.SignedCms]::new()
    $cms.Decode((Read-EmbeddedSignature $File))
    if ($syntheticRoot) { $cms.CheckSignature($true) }
    if ($cms.SignerInfos.Count -ne 1 -or $cms.SignerInfos[0].DigestAlgorithm.Value -ne '2.16.840.1.101.3.4.2.1' -or
        $cms.SignerInfos[0].Certificate.Thumbprint -ine $signature.SignerCertificate.Thumbprint) {
        throw "Expected one primary SHA-256 Authenticode signer: $File"
    }
    Assert-Sha256FileDigest $cms.ContentInfo
    $attributes = $cms.SignerInfos[0].UnsignedAttributes
    if (@($attributes | Where-Object { $_.Oid.Value -eq '1.3.6.1.4.1.311.2.4.1' }).Count) {
        throw "Nested Authenticode signatures are unsupported: $File"
    }
    if (!$signature.TimeStamperCertificate -or
        @($attributes | Where-Object { $_.Oid.Value -eq '1.3.6.1.4.1.311.3.3.1' }).Count -ne 1) {
        throw "RFC 3161 timestamp required: $File"
    }
    if ($signTool -and !$AllowUntrustedRootForTests) {
        Invoke-SigningTool $signTool @('verify','/pa','/tw',$File)
    }
    $signature
}

$config = @{}
$configuredPath = if ($PSBoundParameters.ContainsKey('SigningConfig')) { $SigningConfig } else { $env:TWINCAT_ASSISTANT_SIGNING_CONFIG }
if ($configuredPath) {
    try {
        $rawConfig = Get-Content -LiteralPath $configuredPath -Raw
        $parsed = $rawConfig | ConvertFrom-Json
    }
    catch { throw 'Signing configuration could not be read as JSON.' }
    if ($parsed -isnot [pscustomobject] -or $rawConfig -notmatch '^\s*\{') { throw 'Signing configuration must be a JSON object.' }
    foreach ($property in $parsed.PSObject.Properties) { $config[$property.Name] = $property.Value }
    if ($config.ContainsKey('AllowUntrustedRootForTests')) { throw 'Test-only signature settings are forbidden in signing configuration.' }
    if ($config['Mode'] -isnot [string] -or $config['Mode'] -notin @('None','CertStore','AzureArtifactSigning','ExternalCommand')) { throw 'Unknown signing configuration mode.' }
    if ($Mode -and $Mode -ine $config['Mode']) { throw 'Explicit signing mode differs from the configuration.' }
    $Mode = $config['Mode']
}
if (!$Mode) { $Mode = 'None' }
$Mode = @('None','CertStore','AzureArtifactSigning','ExternalCommand') | Where-Object { $_ -ieq $Mode }
if ($Mode -eq 'None' -and $RequireSigning) { throw 'Signing is required but the signing mode is None.' }
if (!$ExpectedThumbprint) { $ExpectedThumbprint = $config['ExpectedThumbprint'] }
if (!$ExpectedThumbprint -and $Mode -eq 'CertStore') { $ExpectedThumbprint = $config['CertificateThumbprint'] }
if (!$ExpectedSubject) { $ExpectedSubject = $config['ExpectedSubject'] }
if ($ExpectedThumbprint -and $ExpectedThumbprint -notmatch '^[a-fA-F0-9]{40}$') { throw 'ExpectedThumbprint must contain 40 hexadecimal digits.' }

$result = [pscustomobject]@{
    enabled = $VerifyOnly.IsPresent -or $Mode -ne 'None'
    mode = $Mode
    signerSubject = $null
    signerThumbprint = $null
    timestampAuthority = $null
    signedFiles = @()
}
if (!$result.enabled) { return $result }

Add-Type -AssemblyName System.Security
$files = @(foreach ($file in $Path) {
    $item = Get-Item -LiteralPath $file
    if ($item -isnot [IO.FileInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.Extension -notin @('.exe','.dll','.ps1')) {
        throw "Expected a regular release PE or PowerShell script: $file"
    }
    $item.FullName
})
$signTool = Find-SignTool
if (!$VerifyOnly) {
    switch ($Mode) {
        { $_ -in @('CertStore','AzureArtifactSigning') } {
            if (!$signTool) { throw 'SignTool is required for the selected signing mode.' }
            if ($config['TimestampUrl'] -isnot [string] -or $config['TimestampUrl'] -notmatch '^https?://') { throw 'An RFC 3161 TimestampUrl is required.' }
            $options = @('sign','/fd','SHA256','/tr',$config['TimestampUrl'],'/td','SHA256')
            if ($Mode -eq 'CertStore') {
                if ($config['CertificateThumbprint'] -isnot [string] -or $config['CertificateThumbprint'] -notmatch '^[a-fA-F0-9]{40}$') { throw 'A certificate store thumbprint is required.' }
                if ($config['StoreName']) { $options += @('/s',$config['StoreName']) }
                if ($config['MachineStore'] -is [bool] -and $config['MachineStore']) { $options += '/sm' }
                elseif ($config.ContainsKey('MachineStore') -and $config['MachineStore'] -isnot [bool]) { throw 'MachineStore must be a JSON boolean.' }
            } else {
                $options += @('/dlib', (Get-Item -LiteralPath $config['DlibPath']).FullName, '/dmdf', (Get-Item -LiteralPath $config['MetadataPath']).FullName)
            }
            foreach ($file in $files) { Invoke-SigningTool $signTool ($options + $file) }
        }
        'ExternalCommand' {
            $command = Get-Command $config['Command'] -CommandType Application,ExternalScript
            $arguments = @()
            if ($config.ContainsKey('Arguments')) {
                if ($config['Arguments'] -isnot [array] -or @($config['Arguments'] | Where-Object { $_ -isnot [string] }).Count) { throw 'ExternalCommand Arguments must be an array of strings.' }
                $arguments = @($config['Arguments'])
            }
            $arguments += $files
            if (([IO.Path]::GetExtension($command.Source)) -ieq '.ps1') {
                $LASTEXITCODE = 0
                & $command.Source @arguments | Out-Host
                if (!$? -or $LASTEXITCODE -ne 0) { throw 'External signing script failed.' }
            } elseif (([IO.Path]::GetExtension($command.Source)) -ieq '.exe') {
                Invoke-SigningTool $command.Source $arguments
            } else { throw 'ExternalCommand must be an executable or a PowerShell script.' }
        }
    }
}

$signatures = @(foreach ($file in $files) { Assert-Signature $file })
$result.signedFiles = $files
$result.signerSubject = (@($signatures.SignerCertificate.Subject | Sort-Object -Unique) -join '; ')
$result.signerThumbprint = (@($signatures.SignerCertificate.Thumbprint | Sort-Object -Unique) -join '; ')
$result.timestampAuthority = (@($signatures.TimeStamperCertificate.Subject | Sort-Object -Unique) -join '; ')
$result
