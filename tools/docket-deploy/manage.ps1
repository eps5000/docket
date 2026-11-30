# Manage the per-user updater task. A named proof task may use -Root and -Config.
# Stops are requested through docket-deploy; this script never terminates a process.
param(
  [ValidateSet('Install', 'Start', 'Stop', 'Disable', 'Verify', 'Remove')][string]$Action,
  [ValidateSet('Installed', 'Running', 'Stopped', 'Disabled', 'Removed')][string]$Expect = 'Installed',
  [string]$TaskName = 'Docket Updater',
  [string]$Root = (Join-Path $env:LOCALAPPDATA 'docket-updater'),
  [string]$Config = (Join-Path $env:LOCALAPPDATA 'docket-deploy/config.json'),
  [string]$Node
)

$ErrorActionPreference = 'Stop'
$script:AppFiles = @('docket-deploy.mjs', 'manage.ps1', 'launch.ps1')
$script:LibFiles = @('backup.mjs', 'census.mjs', 'config.mjs', 'deploy.mjs', 'dev-stage.mjs',
  'docket-api.mjs', 'expect.mjs', 'gates.mjs', 'proc.mjs', 'readback.mjs', 'releases.mjs',
  'rollback.mjs', 'state.mjs', 'swap.mjs', 'updater.mjs', 'version.mjs', 'watch.mjs')

function Say([string]$Message) { [Console]::Out.WriteLine($Message) }
function Paths([string]$InstallHome) {
  $full = [IO.Path]::GetFullPath($InstallHome)
  return @{ Root = $full; App = (Join-Path $full 'app'); Lib = (Join-Path $full 'app/lib');
    Program = (Join-Path $full 'app/docket-deploy.mjs'); Launch = (Join-Path $full 'app/launch.ps1');
    Log = (Join-Path $full 'updater.log') }
}
function Task([string]$Name) {
  return @(Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.TaskName -eq $Name -and $_.TaskPath -eq '\' })
}
function Assert-Ours($Paths, [string]$Name, [string]$ConfigPath) {
  $tasks = @(Task $Name)
  if ($tasks.Count -gt 1) { throw "Multiple tasks named $Name." }
  if ($tasks.Count -eq 1) {
    $arguments = [string]$tasks[0].Actions[0].Arguments
    if (-not $arguments.Contains(('"' + $Paths.Launch + '"')) -or
        -not $arguments.Contains(('"' + $ConfigPath + '"'))) {
      throw "Task '$Name' belongs to another installation."
    }
  }
  return $tasks
}
function StateDir([string]$ConfigPath) {
  $cfg = Get-Content -LiteralPath $ConfigPath -Raw | ConvertFrom-Json
  if ($cfg.stateDir) { return [IO.Path]::GetFullPath([string]$cfg.stateDir) }
  return (Join-Path $env:LOCALAPPDATA 'docket-deploy')
}
function ExactArgument([string]$Line, [string]$Value) {
  return [regex]::IsMatch($Line, '(^|\s)("' + [regex]::Escape($Value) + '"|' +
    [regex]::Escape($Value) + ')(?=\s|$)', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
}
function LiveUpdater($Paths, [string]$ConfigPath, [string]$NodePath) {
  $lock = Join-Path (StateDir $ConfigPath) 'updater.lock'
  if (-not (Test-Path -LiteralPath $lock)) { return $false }
  $pidText = (Get-Content -LiteralPath $lock -Raw).Trim()
  if ($pidText -notmatch '^[1-9][0-9]*$') { throw 'Updater lock has an invalid PID.' }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $pidText" -ErrorAction Stop
  if (-not $process) { return $false }
  $started = ([DateTimeOffset]$process.CreationDate).ToUnixTimeMilliseconds()
  $lockTime = ([DateTimeOffset](Get-Item -LiteralPath $lock).CreationTimeUtc).ToUnixTimeMilliseconds()
  $line = [string]$process.CommandLine
  if ([string]$process.ExecutablePath -ine $NodePath -or
      -not (ExactArgument $line $Paths.Program)) { throw 'Updater lock PID belongs to another process.' }
  if (-not (ExactArgument $line 'serve') -or -not (ExactArgument $line $ConfigPath)) {
    throw 'Updater process has another command or config.'
  }
  if ([Math]::Abs($started - $lockTime) -gt 60000) { throw 'Updater lock does not match the process start.' }
  return $true
}
function Verify([string]$Want, $Paths, [string]$Name, [string]$ConfigPath, [string]$NodePath) {
  $tasks = @(Assert-Ours $Paths $Name $ConfigPath)
  $state = if ($tasks.Count) { [string]$tasks[0].State } else { 'absent' }
  $alive = LiveUpdater $Paths $ConfigPath $NodePath
  $good = switch ($Want) {
    'Installed' { $state -eq 'Ready' -and -not $alive }
    'Running' { $state -eq 'Running' -and $alive }
    'Stopped' { $state -notin @('Running', 'Queued') -and -not $alive }
    'Disabled' { $state -eq 'Disabled' -and -not $alive }
    'Removed' { $state -eq 'absent' -and -not $alive -and -not (Test-Path -LiteralPath $Paths.Root) }
  }
  if (-not $good) { throw "Expected $Want; task is $state, updater alive=$alive." }
  Say "PROVEN: $Want; task $state; updater alive=$alive."
}
function Stop($Paths, [string]$Name, [string]$ConfigPath, [string]$NodePath) {
  $tasks = @(Assert-Ours $Paths $Name $ConfigPath)
  if (LiveUpdater $Paths $ConfigPath $NodePath) {
    & $NodePath $Paths.Program stop --config $ConfigPath | ForEach-Object { Say ([string]$_) }
    if ($LASTEXITCODE -ne 0) { throw "Updater refused stop (exit $LASTEXITCODE)." }
  } elseif ($tasks.Count -and [string]$tasks[0].State -in @('Running', 'Queued')) {
    throw 'Task is busy but its updater identity could not be proven.'
  }
  for ($i = 0; $i -lt 120; $i++) {
    $tasks = @(Assert-Ours $Paths $Name $ConfigPath)
    if (-not (LiveUpdater $Paths $ConfigPath $NodePath) -and
        (-not $tasks.Count -or [string]$tasks[0].State -notin @('Running', 'Queued'))) { return }
    Start-Sleep -Seconds 1
  }
  throw 'Updater did not stop in 120 seconds; task and files were left in place.'
}
function NoLinks($Paths) {
  foreach ($entry in @($Paths.Root, $Paths.App, $Paths.Lib)) {
    if (Test-Path -LiteralPath $entry) {
      if ((Get-Item -LiteralPath $entry -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Refusing reparse point $entry"
      }
    }
  }
}
function RemoveFiles($Paths) {
  NoLinks $Paths
  if (-not (Test-Path -LiteralPath $Paths.Root)) { return }
  foreach ($entry in @(Get-ChildItem -LiteralPath $Paths.Root -Recurse -Force)) {
    $relative = $entry.FullName.Substring($Paths.Root.Length).TrimStart('\', '/') -replace '\\', '/'
    $known = $relative -in @('app', 'app/lib', 'updater.log', 'updater.log.1') -or
      $relative -in @($script:AppFiles | ForEach-Object { "app/$_" }) -or
      $relative -in @($script:LibFiles | ForEach-Object { "app/lib/$_" })
    if (-not $known -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "Unexpected entry $($entry.FullName); nothing was deleted."
    }
  }
  foreach ($name in $script:LibFiles) { Remove-Item -LiteralPath (Join-Path $Paths.Lib $name) -Force -ErrorAction SilentlyContinue }
  foreach ($name in $script:AppFiles) { Remove-Item -LiteralPath (Join-Path $Paths.App $name) -Force -ErrorAction SilentlyContinue }
  foreach ($name in @('updater.log', 'updater.log.1')) {
    Remove-Item -LiteralPath (Join-Path $Paths.Root $name) -Force -ErrorAction SilentlyContinue
  }
  foreach ($dir in @($Paths.Lib, $Paths.App, $Paths.Root)) {
    if (Test-Path -LiteralPath $dir) { [IO.Directory]::Delete($dir, $false) }
  }
}
function Invoke-Manage {
  try {
    $paths = Paths $Root
    $configPath = [IO.Path]::GetFullPath($Config)
    $nodePath = if ($Node) { [IO.Path]::GetFullPath($Node) } else { (Get-Command node -ErrorAction Stop).Source }
    if (-not (Test-Path -LiteralPath $configPath)) { throw "Config missing: $configPath" }
    switch ($Action) {
      'Install' {
        if (@(Task $TaskName).Count) { throw "Task '$TaskName' already exists." }
        if (Test-Path -LiteralPath $paths.Root) { throw "Install root already exists: $($paths.Root)" }
        & $nodePath (Join-Path $PSScriptRoot 'docket-deploy.mjs') config --config $configPath | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Host config is invalid.' }
        New-Item -ItemType Directory -Path $paths.Lib -Force | Out-Null
        foreach ($name in $script:AppFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $paths.App }
        foreach ($name in $script:LibFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot "lib/$name") -Destination $paths.Lib }
        $powerShell = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
        $arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$($paths.Launch)`" -Node `"$nodePath`" -Config `"$configPath`" -Log `"$($paths.Log)`""
        $user = "$env:USERDOMAIN\$env:USERNAME"
        $taskAction = New-ScheduledTaskAction -Execute $powerShell -Argument $arguments -WorkingDirectory $paths.App
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
        Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -ErrorAction Stop | Out-Null
        Verify 'Installed' $paths $TaskName $configPath $nodePath
      }
      'Start' {
        $tasks = @(Assert-Ours $paths $TaskName $configPath)
        if (-not $tasks.Count -or [string]$tasks[0].State -eq 'Disabled') { throw 'Task is missing or disabled.' }
        Start-ScheduledTask -TaskName $TaskName -TaskPath '\'
        for ($i = 0; $i -lt 30; $i++) {
          try { Verify 'Running' $paths $TaskName $configPath $nodePath; return 0 } catch { Start-Sleep -Seconds 1 }
        }
        Verify 'Running' $paths $TaskName $configPath $nodePath
      }
      'Stop' { Stop $paths $TaskName $configPath $nodePath; Verify 'Stopped' $paths $TaskName $configPath $nodePath }
      'Disable' {
        Stop $paths $TaskName $configPath $nodePath
        Disable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
        Verify 'Disabled' $paths $TaskName $configPath $nodePath
      }
      'Verify' { Verify $Expect $paths $TaskName $configPath $nodePath }
      'Remove' {
        Stop $paths $TaskName $configPath $nodePath
        if (@(Assert-Ours $paths $TaskName $configPath).Count) {
          Unregister-ScheduledTask -TaskName $TaskName -TaskPath '\' -Confirm:$false -ErrorAction Stop
        }
        RemoveFiles $paths
        Verify 'Removed' $paths $TaskName $configPath $nodePath
      }
    }
    return 0
  } catch {
    Say "FAILED: $($_.Exception.Message)"
    return 1
  }
}

if ($MyInvocation.InvocationName -ne '.') { exit (Invoke-Manage) }
