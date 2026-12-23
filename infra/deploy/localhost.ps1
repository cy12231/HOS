$ErrorActionPreference = "Stop"
$folder = Join-Path $PSScriptRoot "private\tls"
$rsa = [System.Security.Cryptography.RSACng]::new(3072)
try {
  $request = [System.Security.Cryptography.X509Certificates.CertificateRequest]::new("CN=localhost", $rsa, [System.Security.Cryptography.HashAlgorithmName]::SHA256, [System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
  $san = [System.Security.Cryptography.X509Certificates.SubjectAlternativeNameBuilder]::new()
  $san.AddDnsName("localhost")
  $san.AddIpAddress([System.Net.IPAddress]::Loopback)
  $request.CertificateExtensions.Add($san.Build())
  $certificate = $request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5), [DateTimeOffset]::UtcNow.AddDays(30))
  $pkcs = $rsa.Key.Export([System.Security.Cryptography.CngKeyBlobFormat]::Pkcs8PrivateBlob)
  $private = [Convert]::ToBase64String($pkcs, [Base64FormattingOptions]::InsertLineBreaks)
  $public = [Convert]::ToBase64String($certificate.RawData, [Base64FormattingOptions]::InsertLineBreaks)
  New-Item -Path (Join-Path $folder "privkey.pem") -ItemType File -Value "-----BEGIN PRIVATE KEY-----`n$private`n-----END PRIVATE KEY-----`n" | Out-Null
  New-Item -Path (Join-Path $folder "fullchain.pem") -ItemType File -Value "-----BEGIN CERTIFICATE-----`n$public`n-----END CERTIFICATE-----`n" | Out-Null
} finally {
  $rsa.Dispose()
}
