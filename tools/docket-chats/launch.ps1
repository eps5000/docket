# Scheduled Task entrypoint. The host key stays in its file, never in arguments.
param(
  [Parameter(Mandatory = $true)][string]$Node,
  [Parameter(Mandatory = $true)][string]$Config,
  [Parameter(Mandatory = $true)][string]$DocketUrl,
  [Parameter(Mandatory = $true)][string]$HostKeyFile
)
$env:DOCKET_CHATS_URL = $DocketUrl
$env:DOCKET_SYNC_HOST_KEY_FILE = $HostKeyFile
try {
  & $Node (Join-Path $PSScriptRoot 'docket-chats.mjs') $Config
  $code = $LASTEXITCODE
} catch {
  [Console]::Error.WriteLine('docket-chats launcher could not run Node.')
  exit 1
}
if ($null -eq $code) { exit 1 }
exit $code
