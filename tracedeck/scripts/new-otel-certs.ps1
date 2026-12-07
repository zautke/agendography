#!/usr/bin/env pwsh
# Generate the private CA + server cert for the OTel gateway's TLS OTLP/HTTP
# receiver (otlp/tls in otel/collector.yaml). adagio-only: the gateway runs here.
# Defaults come from tracedeck/.env (OTEL_CERT_DIR, OTEL_TLS_HOST) -- Config SSoT.
# Pure .NET (pwsh 7+): no openssl dependency.
using namespace System.Security.Cryptography
using namespace System.Security.Cryptography.X509Certificates

param(
    [Alias('o')][string]$OutDir,
    [Alias('n')][string]$DnsName,
    [Alias('e')][string]$EnvFile = (Join-Path $PSScriptRoot '..\.env'),
    [Alias('f')][switch]$Force,
    [Alias('h')][switch]$Help
)

function Usage {
    @'
Usage: new-otel-certs.ps1 [-OutDir|-o <dir>] [-DnsName|-n <host>] [-EnvFile|-e <path>] [-Force|-f] [-Help|-h|--help]

Writes ca.pem, ca-key.pem (CA, 10 y) and server.pem, server-key.pem (SAN <host>, 825 d)
into <dir>. Defaults: OTEL_CERT_DIR and OTEL_TLS_HOST from tracedeck/.env.
An existing CA is reused (server cert re-issued) unless -Force; a new CA means every
client must get the new ca.pem.
After renewing: docker compose --env-file .env -f compose.yml up -d --force-recreate otel-gateway
'@
}

if ($Help -or $args -contains '--help') { Usage; exit 0 }
$ErrorActionPreference = 'Stop'

$envMap = @{}
if (Test-Path $EnvFile) {
    Get-Content $EnvFile | Where-Object { $_ -match '^\s*([A-Z0-9_]+)=(.*)$' } | ForEach-Object { $envMap[$Matches[1]] = $Matches[2].Trim() }
}
if (-not $OutDir) { $OutDir = $envMap['OTEL_CERT_DIR'] }
if (-not $DnsName) { $DnsName = $envMap['OTEL_TLS_HOST'] }
if (-not $OutDir -or -not $DnsName) { Usage; throw 'OTEL_CERT_DIR / OTEL_TLS_HOST unset (pass -OutDir / -DnsName or set them in .env)' }

New-Item -ItemType Directory -Force $OutDir | Out-Null
$caPath = Join-Path $OutDir 'ca.pem'; $caKeyPath = Join-Path $OutDir 'ca-key.pem'
$now = [DateTimeOffset]::UtcNow.AddMinutes(-5)

if ((Test-Path $caPath) -and -not $Force) {
    Write-Host "Reusing CA $caPath (pass -Force to replace)."
    $ca = [X509Certificate2]::CreateFromPemFile($caPath, $caKeyPath)
} else {
    $caKey = [RSA]::Create(3072)
    $req = [CertificateRequest]::new('CN=agendography OTel gateway CA', $caKey, [HashAlgorithmName]::SHA256, [RSASignaturePadding]::Pkcs1)
    $req.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($true, $false, 0, $true))
    $req.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]'KeyCertSign, CrlSign', $true))
    $req.CertificateExtensions.Add([X509SubjectKeyIdentifierExtension]::new($req.PublicKey, $false))
    $ca = $req.CreateSelfSigned($now, $now.AddYears(10))
    Set-Content $caPath $ca.ExportCertificatePem() -Encoding ascii
    Set-Content $caKeyPath $caKey.ExportPkcs8PrivateKeyPem() -Encoding ascii
}

$key = [RSA]::Create(2048)
$req = [CertificateRequest]::new("CN=$DnsName", $key, [HashAlgorithmName]::SHA256, [RSASignaturePadding]::Pkcs1)
$san = [SubjectAlternativeNameBuilder]::new(); $san.AddDnsName($DnsName)
$req.CertificateExtensions.Add($san.Build($false))
$req.CertificateExtensions.Add([X509BasicConstraintsExtension]::new($false, $false, 0, $true))
$req.CertificateExtensions.Add([X509KeyUsageExtension]::new([X509KeyUsageFlags]'DigitalSignature, KeyEncipherment', $true))
$eku = [OidCollection]::new(); [void]$eku.Add([Oid]::new('1.3.6.1.5.5.7.3.1'))
$req.CertificateExtensions.Add([X509EnhancedKeyUsageExtension]::new($eku, $false))
$req.CertificateExtensions.Add([X509SubjectKeyIdentifierExtension]::new($req.PublicKey, $false))
$req.CertificateExtensions.Add([X509AuthorityKeyIdentifierExtension]::CreateFromCertificate($ca, $true, $false))
$serial = [byte[]]::new(16); [RandomNumberGenerator]::Fill($serial); $serial[0] = $serial[0] -band 0x7F
$srv = $req.Create($ca, $now, $now.AddDays(825), $serial)
Set-Content (Join-Path $OutDir 'server.pem') $srv.ExportCertificatePem() -Encoding ascii
Set-Content (Join-Path $OutDir 'server-key.pem') $key.ExportPkcs8PrivateKeyPem() -Encoding ascii

# Self-check: chain builds against ONLY our CA.
$chain = [X509Chain]::new()
$chain.ChainPolicy.TrustMode = [X509ChainTrustMode]::CustomRootTrust
$chain.ChainPolicy.RevocationMode = [X509RevocationMode]::NoCheck
[void]$chain.ChainPolicy.CustomTrustStore.Add($ca)
if (-not $chain.Build($srv)) { throw "chain check failed: $($chain.ChainStatus.StatusInformation -join '; ')" }
Write-Host "Wrote $caPath, server.pem, server-key.pem in $OutDir (SAN DNS:$DnsName, expires $($srv.NotAfter.ToString('yyyy-MM-dd')))"
