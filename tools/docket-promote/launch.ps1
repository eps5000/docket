# Foreground wrapper only. Installation, registration and scheduling are separate owner actions.
param(
  [Parameter(Mandatory = $true)][string]$Node,
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$CapabilityFile,
  [Parameter(Mandatory = $true)][string]$StateDir,
  [Parameter(Mandatory = $true)][string]$CommandWorkdir,
  [Parameter(Mandatory = $true)][string]$Log
)

$runner = Join-Path $PSScriptRoot 'docket-promote.mjs'
if ((Test-Path -LiteralPath $Log) -and (Get-Item -LiteralPath $Log).Length -gt 1048576) {
  Move-Item -LiteralPath $Log -Destination "$Log.1" -Force
}
& $Node $runner serve --url $Url --capability-file $CapabilityFile --state-dir $StateDir --cwd $CommandWorkdir *>> $Log
if ($null -eq $LASTEXITCODE) { exit 1 }
exit $LASTEXITCODE
