# All Scheduled Tasks calls are fakes; filesystem operations use TEST_ROOT only.
$ErrorActionPreference = 'Stop'
function Record([string]$Call) { Add-Content -LiteralPath $env:FAKE_CALLS -Value $Call }
function Get-ScheduledTask {
  if ($env:FAKE_STATUS_FAIL -eq '1') { throw 'scheduler unavailable' }
  if (Test-Path -LiteralPath $env:FAKE_TASK_STATE) {
    $s = Get-Content -LiteralPath $env:FAKE_TASK_STATE -Raw | ConvertFrom-Json
    [pscustomobject]@{ TaskName = $s.name; TaskPath = '\'; State = $s.state;
      Actions = @([pscustomobject]@{ Execute = $s.execute; Arguments = $s.arguments }) }
  }
}
function Save-State([string]$State) {
  $s = Get-Content -LiteralPath $env:FAKE_TASK_STATE -Raw | ConvertFrom-Json
  @{ name = $s.name; state = $State; execute = $s.execute; arguments = $s.arguments } | ConvertTo-Json |
    Set-Content -LiteralPath $env:FAKE_TASK_STATE
}
function New-ScheduledTaskAction { param($Execute, $Argument, $WorkingDirectory)
  [pscustomobject]@{ Execute = $Execute; Arguments = $Argument }
}
function New-ScheduledTaskTrigger { param([switch]$AtLogOn, $User) 'trigger' }
function New-ScheduledTaskPrincipal { param($UserId, $LogonType, $RunLevel) 'principal' }
function New-ScheduledTaskSettingsSet { 'settings' }
function Register-ScheduledTask {
  param($TaskName, $TaskPath, $Action, $Trigger, $Principal, $Settings, [switch]$Force)
  Record 'register'
  @{ name = $TaskName; state = 'Ready'; execute = $Action.Execute; arguments = $Action.Arguments } | ConvertTo-Json |
    Set-Content -LiteralPath $env:FAKE_TASK_STATE
}
function Start-ScheduledTask { Record 'start'; Save-State 'Running' }
function Disable-ScheduledTask { Record 'disable'; Save-State 'Disabled' }
function Unregister-ScheduledTask { Record 'unregister'; Remove-Item -LiteralPath $env:FAKE_TASK_STATE }
function Get-CimInstance { return $null }
function Start-Sleep { }

. $env:MANAGE_SCRIPT -Root $env:INSTALL_ROOT -Config $env:SOURCE_CONFIG -TaskName 'Docket Updater Test' -Node $env:TEST_NODE
if ($env:FAKE_UPDATER_LIVE -eq '1') {
  function LiveUpdater($Paths, [string]$NodePath) {
    $tasks = @(Task 'Docket Updater Test')
    return $tasks.Count -eq 1 -and [string]$tasks[0].State -eq 'Running'
  }
  function Stop($Paths, [string]$Name, [string]$NodePath) {
    Record 'stop'
    Save-State 'Ready'
  }
}
$Action = $env:TEST_ACTION
$Expect = if ($env:TEST_EXPECT) { $env:TEST_EXPECT } else { 'Installed' }
exit (Invoke-Manage)
