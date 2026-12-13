param(
  [Parameter(Mandatory = $true)][string]$TempRoot,
  [Parameter(Mandatory = $true)][string]$Source,
  [Parameter(Mandatory = $true)][string]$Node
)
$env:LOCALAPPDATA = Join-Path $TempRoot 'local'
New-Item -ItemType Directory -Path $env:LOCALAPPDATA -Force | Out-Null
$configPath = Join-Path $TempRoot 'config.json'
$keyPath = Join-Path $TempRoot 'host-capability'
Set-Content -LiteralPath $configPath -Value '{}'
Set-Content -LiteralPath $keyPath -Value 'fake-key'
. $Source -Action Install -Config $configPath -HostKeyFile $keyPath -Node $Node -TaskName 'Docket Chats Test'
$script:fakeTask = $null
$script:registerCount = 0
function Get-ScheduledTask { if ($script:fakeTask) { $script:fakeTask } }
function New-ScheduledTaskAction {
  param([string]$Execute, [string]$Argument, [string]$WorkingDirectory)
  return [pscustomobject]@{ Execute = $Execute; Arguments = $Argument; WorkingDirectory = $WorkingDirectory }
}
function New-ScheduledTaskTrigger { return @{ trigger = 'logon' } }
function New-ScheduledTaskPrincipal { return @{ principal = 'limited' } }
function New-ScheduledTaskSettingsSet { return @{ settings = 'one' } }
function Register-ScheduledTask {
  param([string]$TaskName, [string]$TaskPath, $Action)
  $script:registerCount += 1
  $script:fakeTask = [pscustomobject]@{ TaskName = 'Docket Chats Test'; TaskPath = '\'; State = 'Ready'; Actions = @($Action) }
  return $script:fakeTask
}
function Unregister-ScheduledTask { $script:fakeTask = $null }
function Stop-ScheduledTask { throw 'A ready task should not need stopping.' }
foreach ($action in @('Install', 'Install', 'Remove')) {
  $Action = $action
  $result = @(Invoke-Manage)
  if ($result[-1] -ne 0) { throw "$action failed: $($result -join ' ')" }
}
if ($script:registerCount -ne 2 -or $script:fakeTask) { throw 'Scheduler lifecycle did not register twice and remove once.' }
if (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'docket-chats')) { throw 'Installed app remains after Remove.' }
Remove-Item -LiteralPath $configPath
$script:Config = $null
$Action = 'Install'
$result = @(Invoke-Manage)
if ($result[-1] -ne 0) { throw "Default install failed: $($result -join ' ')" }
$defaultConfig = Join-Path $env:LOCALAPPDATA 'docket-chats/config.json'
if (-not (Test-Path -LiteralPath $defaultConfig)) { throw 'Default config was not created.' }
$configBefore = Get-Content -LiteralPath $defaultConfig -Raw
$result = @(Invoke-Manage)
if ($result[-1] -ne 0) { throw "Repeat default install failed: $($result -join ' ')" }
if ((Get-Content -LiteralPath $defaultConfig -Raw) -ne $configBefore) { throw 'Existing default config changed.' }
Write-Output 'PROVEN: install, repeat install, remove with fake task scheduler.'
