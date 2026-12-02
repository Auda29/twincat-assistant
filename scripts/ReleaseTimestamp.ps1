function Read-DerValue([byte[]]$Data, [ref]$Offset, [int]$Tag, [int]$Limit) {
    $start = [int]$Offset.Value
    if ($start + 2 -gt $Limit -or $Data[$start] -ne $Tag) { throw 'Malformed Authenticode DER data.' }
    $length = [long]$Data[$start + 1]
    $start += 2
    if ($length -ge 128) {
        $lengthBytes = $length -band 127
        if ($lengthBytes -notin 1..4 -or $start + $lengthBytes -gt $Limit -or $Data[$start] -eq 0) {
            throw 'Malformed Authenticode DER length.'
        }
        $length = [long]0
        for ($i = 0; $i -lt $lengthBytes; $i++) { $length = ($length -shl 8) + $Data[$start++] }
        if ($length -lt 128) { throw 'Non-minimal Authenticode DER length.' }
    }
    if ($start + $length -gt $Limit) { throw 'Truncated Authenticode DER data.' }
    $Offset.Value = [int]($start + $length)
    @{ Start=$start; End=$Offset.Value; Length=[int]$length }
}

function Assert-Rfc3161Timestamp($Signer, $TimeStamperCertificate, [string]$File) {
    $attributes = $Signer.UnsignedAttributes
    if ($Signer.CounterSignerInfos.Count -or @($attributes | Where-Object { $_.Oid.Value -eq '1.2.840.113549.1.9.6' }).Count) {
        throw "Legacy Authenticode countersignatures are unsupported: $File"
    }
    $timestamp = @($attributes | Where-Object { $_.Oid.Value -eq '1.3.6.1.4.1.311.3.3.1' })
    if (!$TimeStamperCertificate -or $timestamp.Count -ne 1 -or $timestamp[0].Values.Count -ne 1) {
        throw "RFC 3161 timestamp required: $File"
    }

    $token = $timestamp[0].Values[0].RawData
    $offset = 0
    $null = Read-DerValue $token ([ref]$offset) 0x30 $token.Length
    if ($offset -ne $token.Length) { throw "Unexpected trailing RFC 3161 token data: $File" }
    $cms = [Security.Cryptography.Pkcs.SignedCms]::new()
    $cms.Decode($token)
    if ($cms.ContentInfo.ContentType.Value -ne '1.2.840.113549.1.9.16.1.4' -or
        $cms.SignerInfos.Count -ne 1 -or !$cms.SignerInfos[0].Certificate -or
        $cms.SignerInfos[0].Certificate.Thumbprint -ine $TimeStamperCertificate.Thumbprint) {
        throw "Unexpected RFC 3161 token type or signer: $File"
    }
    $cms.CheckSignature($true)

    $data = $cms.ContentInfo.Content
    $offset = 0
    $info = Read-DerValue $data ([ref]$offset) 0x30 $data.Length
    if ($offset -ne $data.Length) { throw "Unexpected trailing TSTInfo data: $File" }
    $offset = $info.Start
    $version = Read-DerValue $data ([ref]$offset) 0x02 $info.End
    $policy = Read-DerValue $data ([ref]$offset) 0x06 $info.End
    if ($version.Length -ne 1 -or $data[$version.Start] -ne 1 -or !$policy.Length) {
        throw "Invalid RFC 3161 TSTInfo version or policy: $File"
    }
    $imprint = Read-DerValue $data ([ref]$offset) 0x30 $info.End
    $null = Read-DerValue $data ([ref]$offset) 0x02 $info.End # serialNumber
    $null = Read-DerValue $data ([ref]$offset) 0x18 $info.End # genTime
    $offset = $imprint.Start
    $algorithm = Read-DerValue $data ([ref]$offset) 0x30 $imprint.End
    $digest = Read-DerValue $data ([ref]$offset) 0x04 $imprint.End
    if ($offset -ne $imprint.End) { throw "Unexpected RFC 3161 messageImprint data: $File" }
    $offset = $algorithm.Start
    $oid = Read-DerValue $data ([ref]$offset) 0x06 $algorithm.End
    if ($offset -lt $algorithm.End) {
        $parameters = Read-DerValue $data ([ref]$offset) 0x05 $algorithm.End
        if ($parameters.Length -or $offset -ne $algorithm.End) { throw "Invalid RFC 3161 digest parameters: $File" }
    }
    $hash = switch ([BitConverter]::ToString($data, $oid.Start, $oid.Length)) {
        '60-86-48-01-65-03-04-02-01' { [Security.Cryptography.SHA256]::Create() }
        '60-86-48-01-65-03-04-02-02' { [Security.Cryptography.SHA384]::Create() }
        '60-86-48-01-65-03-04-02-03' { [Security.Cryptography.SHA512]::Create() }
        default { throw "Unsupported RFC 3161 messageImprint digest algorithm: $File" }
    }
    try { $expected = $hash.ComputeHash($Signer.GetSignature()) }
    finally { $hash.Dispose() }
    if ([BitConverter]::ToString($expected) -cne [BitConverter]::ToString($data, $digest.Start, $digest.Length)) {
        throw "RFC 3161 messageImprint does not match the primary signature: $File"
    }
}
