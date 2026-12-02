function Read-ReleaseSigningConfig([string]$Path, [string]$Mode) {
    $config = @{}
    $modes = @('None','CertStore','AzureArtifactSigning','ExternalCommand')
    if ($Path) {
        try {
            $rawConfig = Get-Content -LiteralPath $Path -Raw
            $parsed = $rawConfig | ConvertFrom-Json
        } catch { throw 'Signing configuration could not be read as JSON.' }
        if ($parsed -isnot [pscustomobject] -or $rawConfig -notmatch '^\s*\{') { throw 'Signing configuration must be a JSON object.' }
        foreach ($property in $parsed.PSObject.Properties) { $config[$property.Name] = $property.Value }
        if ($config.ContainsKey('AllowUntrustedRootForTests')) { throw 'Test-only signature settings are forbidden in signing configuration.' }
        if ($config['Mode'] -isnot [string] -or $config['Mode'] -notin $modes) { throw 'Unknown signing configuration mode.' }
        if ($Mode -and $Mode -ine $config['Mode']) { throw 'Explicit signing mode differs from the configuration.' }
        $Mode = $config['Mode']
    }
    if (!$Mode) { $Mode = 'None' }
    $config['Mode'] = $modes | Where-Object { $_ -ieq $Mode }
    return $config
}
