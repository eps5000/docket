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
function Start-ScheduledTask { $script:fakeTask.State = 'Running' }
function Stop-ScheduledTask { $script:fakeTask.State = 'Ready' }
foreach ($action in @('Install', 'Install', 'Remove')) {
  $Action = $action
  $result = @(Invoke-Manage)
  if ($result[-1] -ne 0) { throw "$action failed: $($result -join ' ')" }
}
if ($script:registerCount -ne 2 -or $script:fakeTask) { throw 'Scheduler lifecycle did not register twice and remove once.' }
if (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA 'docket-chats')) { throw 'Installed app remains after Remove.' }
Remove-Item -LiteralPath $configPath
$script:Config = $null
$script:HostKeyFile = $null
$standardKey = Join-Path $env:LOCALAPPDATA 'docket-sync/host-capability'
New-Item -ItemType Directory -Path (Split-Path $standardKey) -Force | Out-Null
Set-Content -LiteralPath $standardKey -Value 'fake-key'
$Action = 'Install'
$result = @(Invoke-Manage)
if ($result[-1] -ne 0) { throw "Default install failed: $($result -join ' ')" }
$defaultConfig = Join-Path $env:LOCALAPPDATA 'docket-chats/config.json'
if (-not (Test-Path -LiteralPath $defaultConfig)) { throw 'Default config was not created.' }
$defaultConfigObject = Get-Content -LiteralPath $defaultConfig -Raw | ConvertFrom-Json
if (@($defaultConfigObject.agents).Count -ne 2) { throw 'Default config does not have both presets.' }
if ([IO.Path]::GetFullPath($defaultConfigObject.chatsFolder) -ne [IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'docket-chats/chats'))) { throw 'Default chats folder is wrong.' }
if ((Get-Content -LiteralPath $defaultConfig -Raw) -match 'fake-key|host-capability') {
  throw 'Host capability leaked into default config.'
}
& $Node --check $defaultConfigObject.bridgePath
if ($LASTEXITCODE -ne 0) { throw 'Generated Docket MCP bridge is invalid.' }
$configBefore = Get-Content -LiteralPath $defaultConfig -Raw
$result = @(Invoke-Manage)
if ($result[-1] -ne 0) { throw "Repeat default install failed: $($result -join ' ')" }
if ((Get-Content -LiteralPath $defaultConfig -Raw) -ne $configBefore) { throw 'Existing default config changed.' }
$legacy = Get-Content -LiteralPath $defaultConfig -Raw | ConvertFrom-Json
$legacy.agents[1] = [pscustomobject]@{ name='Codex'; command='npx'; args=@('-y', '@agentclientprotocol/codex-acp@2.14.0') }
[IO.File]::WriteAllText($defaultConfig, ($legacy | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
$result = @(Invoke-Manage)
if ($result[-1] -ne 0) { throw "Legacy preset install failed: $($result -join ' ')" }
$migrated = Get-Content -LiteralPath $defaultConfig -Raw | ConvertFrom-Json
if ($migrated.agents[1].args[1] -ne '@agentclientprotocol/codex-acp@2.12.0') { throw 'Shipped Codex preset was not migrated.' }
if ($migrated.agents[1].tested_node_min -ne '22.12.0') { throw 'Migrated Codex preset lacks its tested Node minimum.' }
if ($result[0] -notmatch 'Codex.*2\.14\.0.*2\.12\.0') { throw 'Install did not report the Codex preset migration.' }
$migrated.agents[1] = [pscustomobject]@{ name='Codex'; command='npx'; args=@('-y', '@agentclientprotocol/codex-acp@2.14.0', '--owner-choice') }
[IO.File]::WriteAllText($defaultConfig, ($migrated | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
$customBefore = Get-Content -LiteralPath $defaultConfig -Raw
$result = @(Invoke-Manage)
if ($result[-1] -ne 0) { throw "Custom preset install failed: $($result -join ' ')" }
if ((Get-Content -LiteralPath $defaultConfig -Raw) -ne $customBefore) { throw 'Owner-customized Codex entry changed.' }
Write-Output 'PROVEN: install, repeat install, remove with fake task scheduler.'
