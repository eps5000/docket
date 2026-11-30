param([Parameter(Mandatory = $true)][string]$Node,
  [Parameter(Mandatory = $true)][string]$Config,
  [Parameter(Mandatory = $true)][string]$Log)

$app = Join-Path $PSScriptRoot 'docket-deploy.mjs'
try {
  $credential = [string]((Get-Content -LiteralPath $Config -Raw | ConvertFrom-Json).updaterCredential)
  if ((Test-Path -LiteralPath $Log) -and (Get-Item -LiteralPath $Log).Length -gt 10485760) {
    Move-Item -LiteralPath $Log -Destination "$Log.1" -Force
  }
  & $Node $app serve --config $Config 2>&1 | ForEach-Object {
    $line = [string]$_
    if ($credential) { $line = $line.Replace($credential, '<redacted>') }
    $line
  } | Out-File -LiteralPath $Log -Append -Encoding utf8
  $code = $LASTEXITCODE
} catch {
  [Console]::Error.WriteLine("Updater launcher failed: $($_.Exception.Message)")
  exit 1
}
if ($null -eq $code) { exit 1 }
exit $code
