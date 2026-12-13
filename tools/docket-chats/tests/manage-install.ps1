param(
  [Parameter(Mandatory = $true)][string]$TempRoot,
  [Parameter(Mandatory = $true)][string]$Source,
  [Parameter(Mandatory = $true)][string]$Node
)
$env:LOCALAPPDATA = Join-Path $TempRoot 'local'
if (-not $env:WINDIR) { $env:WINDIR = $TempRoot }
New-Item -ItemType Directory -Path $env:LOCALAPPDATA -Force | Out-Null
$configPath = Join-Path $TempRoot 'config.json'
$keyPath = Join-Path $TempRoot 'host-capability'
Set-Content -LiteralPath $configPath -Value '{}'
Set-Content -LiteralPath $keyPath -Value 'fake-key'
. $Source -Action Install -Config $configPath -HostKeyFile $keyPath -Node $Node -TaskName 'Docket Chats Test'

$script:task = $null
$script:events = [Collections.Generic.List[string]]::new()
$script:leaveReady = $false
function Get-ScheduledTask { if ($script:task) { $script:task } }
function New-ScheduledTaskAction {
  param([string]$Execute, [string]$Argument, [string]$WorkingDirectory)
  [pscustomobject]@{ Execute = $Execute; Arguments = $Argument; WorkingDirectory = $WorkingDirectory }
}
function New-ScheduledTaskTrigger { @{ trigger = 'logon' } }
function New-ScheduledTaskPrincipal { @{ principal = 'limited' } }
function New-ScheduledTaskSettingsSet { @{ settings = 'one' } }
function Register-ScheduledTask {
  param([string]$TaskName, [string]$TaskPath, $Action)
  $script:events.Add('register')
  $script:task = [pscustomobject]@{ TaskName = $TaskName; TaskPath = '\'; State = 'Ready'; Actions = @($Action) }
  $script:task
}
function Start-ScheduledTask {
  $script:events.Add('start')
  if (-not $script:leaveReady) { $script:task.State = 'Running' }
}
function Stop-ScheduledTask {
  $script:events.Add('stop')
  $script:task.State = 'Ready'
}
function Assert-Events([string[]]$Expected) {
  if (($script:events -join ',') -ne ($Expected -join ',')) {
    throw "Expected $($Expected -join ','); got $($script:events -join ',')."
  }
}

$result = @(Invoke-Manage)
if ($result[-1] -ne 0 -or $script:task.State -ne 'Running') { throw "Install left runner stopped: $($result -join ' ')" }
if (@($result | Where-Object { $_ -is [string] }).Count -ne 1 -or $result[0] -notmatch 'running') { throw 'Install did not print one running result.' }
Assert-Events @('register', 'start')
foreach ($file in @('lib/workers/boxes.mjs', 'providers.json')) {
  if (-not (Test-Path -LiteralPath (Join-Path $env:LOCALAPPDATA "docket-chats/app/$file") -PathType Leaf)) {
    throw "Installed runner is missing $file."
  }
}

$installedReadme = Join-Path $env:LOCALAPPDATA 'docket-chats/app/README.md'
Set-Content -LiteralPath $installedReadme -Value 'stale'
$script:events.Clear()
$result = @(Invoke-Manage)
if ($result[-1] -ne 0 -or $script:task.State -ne 'Running') { throw "Reinstall did not restart runner: $($result -join ' ')" }
if ((Get-Content -LiteralPath $installedReadme -Raw) -eq 'stale') { throw 'Reinstall did not refresh files.' }
Assert-Events @('stop', 'register', 'start')

$script:events.Clear()
$ownedAction = $script:task.Actions[0]
$script:task.Actions = @([pscustomobject]@{
  Execute = 'C:\unrelated.exe'
  WorkingDirectory = $ownedAction.WorkingDirectory
  Arguments = $ownedAction.Arguments
})
$sentinel = Get-Content -LiteralPath $installedReadme -Raw
$originalError = [Console]::Error
$capturedError = [IO.StringWriter]::new()
[Console]::SetError($capturedError)
$result = @(Invoke-Manage)
[Console]::SetError($originalError)
if ($result[-1] -ne 1 -or $script:events.Count -ne 0 -or (Get-Content -LiteralPath $installedReadme -Raw) -ne $sentinel) {
  throw 'Different-executable task was stopped or changed.'
}
if ($capturedError.ToString().Trim() -ne 'FAILED: A task with this name is not this runner; nothing was changed.') {
  throw 'Different-executable task refusal was not one plain result line.'
}
$script:task.Actions = @($ownedAction)

$script:events.Clear()
$script:task.Actions = @([pscustomobject]@{
  Execute = $ownedAction.Execute
  WorkingDirectory = $ownedAction.WorkingDirectory
  Arguments = "$($ownedAction.Arguments) -ExtraAction"
})
$capturedError = [IO.StringWriter]::new()
[Console]::SetError($capturedError)
$result = @(Invoke-Manage)
[Console]::SetError($originalError)
if ($result[-1] -ne 1 -or $script:events.Count -ne 0 -or (Get-Content -LiteralPath $installedReadme -Raw) -ne $sentinel) {
  throw 'Different-arguments task was stopped or changed.'
}
if ($capturedError.ToString().Trim() -ne 'FAILED: A task with this name is not this runner; nothing was changed.') {
  throw 'Different-arguments task refusal was not one plain result line.'
}
$script:task.Actions = @($ownedAction)

$script:events.Clear()
$script:task.Actions = @([pscustomobject]@{ WorkingDirectory = 'C:\unrelated'; Arguments = '-File "C:\unrelated\launch.ps1"' })
$capturedError = [IO.StringWriter]::new()
[Console]::SetError($capturedError)
$result = @(Invoke-Manage)
[Console]::SetError($originalError)
if ($result[-1] -ne 1 -or ($script:events.Count -ne 0) -or (Get-Content -LiteralPath $installedReadme -Raw) -ne $sentinel) {
  throw 'Unrelated same-name task was changed.'
}
if ($capturedError.ToString().Trim() -ne 'FAILED: A task with this name is not this runner; nothing was changed.') {
  throw 'Unrelated task refusal was not one plain result line.'
}

$script:task = $null
$script:events.Clear()
$script:leaveReady = $true
$capturedError = [IO.StringWriter]::new()
[Console]::SetError($capturedError)
$result = @(Invoke-Manage)
[Console]::SetError($originalError)
if ($result[-1] -ne 1 -or $script:task.State -ne 'Ready') { throw 'A start that stayed Ready did not fail.' }
if ($capturedError.ToString().Trim() -ne 'FAILED: Task did not reach Running; check Task Scheduler history and run -Action Verify.') {
  throw 'Start failure was not one plain actionable result line.'
}
Assert-Events @('register', 'start')
Write-Output 'PROVEN: install, reinstall, ownership and start failure with fake task scheduler.'
