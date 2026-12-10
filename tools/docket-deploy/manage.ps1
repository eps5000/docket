# Manage the per-user updater task. A named proof task may use -Root and -Config.
# Stops are requested through docket-deploy; this script never terminates a process.
param(
  [ValidateSet('Install', 'Start', 'Stop', 'Disable', 'Verify', 'Status', 'Remove')][string]$Action,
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
    Log = (Join-Path $full 'updater.log'); Config = (Join-Path $full 'config.json');
    State = (Join-Path $full 'state'); Marker = (Join-Path $full '.docket-updater-owner.json') }
}
function Task([string]$Name) {
  return @(Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.TaskName -eq $Name -and $_.TaskPath -eq '\' })
}
function Assert-Ours($Paths, [string]$Name) {
  $tasks = @(Task $Name)
  if ($tasks.Count -gt 1) { throw "Multiple tasks named $Name." }
  if ($tasks.Count -eq 1) {
    $arguments = [string]$tasks[0].Actions[0].Arguments
    if (-not $arguments.Contains(('"' + $Paths.Launch + '"')) -or
        -not $arguments.Contains(('"' + $Paths.Config + '"'))) {
      throw "Task '$Name' belongs to another installation."
    }
  }
  return $tasks
}
function Read-Owner($Paths, [string]$Name) {
  if (-not (Test-Path -LiteralPath $Paths.Marker)) { throw "Refusing unowned installation at $($Paths.Root)." }
  NoLinks $Paths
  $owner = Get-Content -LiteralPath $Paths.Marker -Raw | ConvertFrom-Json
  if ($owner.format -ne 1 -or $owner.root -ine $Paths.Root -or $owner.task -ine $Name -or
      -not $owner.node -or -not $owner.source -or -not $owner.hash) {
    throw 'Ownership marker does not match this installation.'
  }
  return $owner
}
function ExactArgument([string]$Line, [string]$Value) {
  return [regex]::IsMatch($Line, '(^|\s)("' + [regex]::Escape($Value) + '"|' +
    [regex]::Escape($Value) + ')(?=\s|$)', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
}
function LiveUpdater($Paths, [string]$NodePath) {
  $lock = Join-Path $Paths.State 'updater.lock'
  if (-not (Test-Path -LiteralPath $lock)) { return $false }
  $pidText = (Get-Content -LiteralPath $lock -Raw).Trim()
  if ($pidText -notmatch '^[1-9][0-9]*$') { throw 'Updater lock has an invalid PID.' }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $pidText" -ErrorAction Stop
  if (-not $process) { return $false }
  $started = ([DateTimeOffset]$process.CreationDate).ToUnixTimeMilliseconds()
  # NTFS may retain an old creation time when the lock's PID is rewritten.
  $lockTime = ([DateTimeOffset](Get-Item -LiteralPath $lock).LastWriteTimeUtc).ToUnixTimeMilliseconds()
  $line = [string]$process.CommandLine
  if ([string]$process.ExecutablePath -ine $NodePath -or
      -not (ExactArgument $line $Paths.Program)) { throw 'Updater lock PID belongs to another process.' }
  if (-not (ExactArgument $line 'serve') -or -not (ExactArgument $line $Paths.Config)) {
    throw 'Updater process has another command or config.'
  }
  if ([Math]::Abs($started - $lockTime) -gt 60000) { throw 'Updater lock does not match the process start.' }
  return $true
}
function OnlyLogsRemain($Paths) {
  if (-not (Test-Path -LiteralPath $Paths.Root)) { return $true }
  $rootItem = Get-Item -LiteralPath $Paths.Root -Force
  if (-not $rootItem.PSIsContainer -or ($rootItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  foreach ($entry in @(Get-ChildItem -LiteralPath $Paths.Root -Force)) {
    if ($entry.PSIsContainer -or $entry.Name -notin @('updater.log', 'updater.log.1') -or
        ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { return $false }
  }
  return $true
}
function FileHash([string]$Path) {
  $sha = [Security.Cryptography.SHA256]::Create()
  try { return [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($Path))).Replace('-', '') }
  finally { $sha.Dispose() }
}
function AssertSourceAppFiles {
  $sources = @($script:AppFiles | ForEach-Object { Join-Path $PSScriptRoot $_ }) +
    @($script:LibFiles | ForEach-Object { Join-Path $PSScriptRoot "lib/$_" })
  foreach ($source in $sources) {
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { throw "Source app file missing: $source" }
    if ((Get-Item -LiteralPath $source -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw "Refusing source reparse point $source"
    }
  }
}
function AppFilesMatch($Paths) {
  foreach ($name in $script:AppFiles) {
    $source = Join-Path $PSScriptRoot $name
    $installed = Join-Path $Paths.App $name
    if (-not (Test-Path -LiteralPath $source -PathType Leaf) -or
        -not (Test-Path -LiteralPath $installed -PathType Leaf)) { return $false }
    if ((Get-Item -LiteralPath $installed -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw "Refusing reparse point $installed"
    }
    if ((FileHash $source) -ne (FileHash $installed)) { return $false }
  }
  foreach ($name in $script:LibFiles) {
    $source = Join-Path $PSScriptRoot "lib/$name"
    $installed = Join-Path $Paths.Lib $name
    if (-not (Test-Path -LiteralPath $source -PathType Leaf) -or
        -not (Test-Path -LiteralPath $installed -PathType Leaf)) { return $false }
    if ((Get-Item -LiteralPath $installed -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
      throw "Refusing reparse point $installed"
    }
    if ((FileHash $source) -ne (FileHash $installed)) { return $false }
  }
  return $true
}
function Verify([string]$Want, $Paths, [string]$Name, [string]$NodePath) {
  $tasks = @(Assert-Ours $Paths $Name)
  $state = if ($tasks.Count) { [string]$tasks[0].State } else { 'absent' }
  $alive = LiveUpdater $Paths $NodePath
  $good = switch ($Want) {
    'Installed' { $state -eq 'Ready' -and -not $alive -and (Test-Path -LiteralPath $Paths.Config) }
    'Running' { $state -eq 'Running' -and $alive }
    'Stopped' { $state -notin @('Running', 'Queued') -and -not $alive }
    'Disabled' { $state -eq 'Disabled' -and -not $alive }
    'Removed' { $state -eq 'absent' -and -not $alive -and (OnlyLogsRemain $Paths) }
  }
  if (-not $good) { throw "Expected $Want; task is $state, updater alive=$alive." }
  if ($Want -ne 'Removed' -and -not (AppFilesMatch $Paths)) {
    throw 'Installed app file mismatch with this checkout.'
  }
  Say "PROVEN: $Want; task $state; updater alive=$alive."
}
function Stop($Paths, [string]$Name, [string]$NodePath) {
  $tasks = @(Assert-Ours $Paths $Name)
  if (LiveUpdater $Paths $NodePath) {
    & $NodePath $Paths.Program stop --config $Paths.Config | ForEach-Object { Say ([string]$_) }
    if ($LASTEXITCODE -ne 0) { throw "Updater refused stop (exit $LASTEXITCODE)." }
  } elseif ($tasks.Count -and [string]$tasks[0].State -in @('Running', 'Queued')) {
    throw 'Task is busy but its updater identity could not be proven.'
  }
  for ($i = 0; $i -lt 120; $i++) {
    $tasks = @(Assert-Ours $Paths $Name)
    if (-not (LiveUpdater $Paths $NodePath) -and
        (-not $tasks.Count -or [string]$tasks[0].State -notin @('Running', 'Queued'))) { return }
    Start-Sleep -Seconds 1
  }
  throw 'Updater did not stop in 120 seconds; task and files were left in place.'
}
function NoLinks($Paths) {
  $entries = @($Paths.Root, $Paths.App, $Paths.Lib, $Paths.State, $Paths.Marker, $Paths.Config) +
    @($script:AppFiles | ForEach-Object { Join-Path $Paths.App $_ }) +
    @($script:LibFiles | ForEach-Object { Join-Path $Paths.Lib $_ })
  foreach ($entry in $entries) {
    $item = Get-Item -LiteralPath $entry -Force -ErrorAction SilentlyContinue
    if ($item -and ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "Refusing reparse point $entry"
    }
  }
}
function RemoveFiles($Paths) {
  NoLinks $Paths
  if (-not (Test-Path -LiteralPath $Paths.Root)) { return }
  foreach ($entry in @(Get-ChildItem -LiteralPath $Paths.Root -Recurse -Force)) {
    $relative = $entry.FullName.Substring($Paths.Root.Length).TrimStart('\', '/') -replace '\\', '/'
    $known = $relative -in @('app', 'app/lib', 'state', 'config.json', '.docket-updater-owner.json', 'updater.log', 'updater.log.1') -or
      $relative -in @($script:AppFiles | ForEach-Object { "app/$_" }) -or
      $relative -in @($script:LibFiles | ForEach-Object { "app/lib/$_" }) -or
      $relative.StartsWith('state/')
    if (-not $known -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw "Unexpected entry $($entry.FullName); nothing was deleted."
    }
  }
  if (Test-Path -LiteralPath $Paths.State) {
    $entries = @(Get-ChildItem -LiteralPath $Paths.State -Recurse -Force | Sort-Object { $_.FullName.Length } -Descending)
    foreach ($entry in $entries) {
      if ($entry.PSIsContainer) { [IO.Directory]::Delete($entry.FullName, $false) }
      else { Remove-Item -LiteralPath $entry.FullName -Force -ErrorAction Stop }
    }
    [IO.Directory]::Delete($Paths.State, $false)
  }
  foreach ($name in $script:LibFiles) { Remove-Item -LiteralPath (Join-Path $Paths.Lib $name) -Force -ErrorAction SilentlyContinue }
  foreach ($name in $script:AppFiles) { Remove-Item -LiteralPath (Join-Path $Paths.App $name) -Force -ErrorAction SilentlyContinue }
  Remove-Item -LiteralPath $Paths.Config, $Paths.Marker -Force -ErrorAction Stop
  foreach ($dir in @($Paths.Lib, $Paths.App)) {
    if (Test-Path -LiteralPath $dir) { [IO.Directory]::Delete($dir, $false) }
  }
  if (@(Get-ChildItem -LiteralPath $Paths.Root -Force).Count -eq 0) { [IO.Directory]::Delete($Paths.Root, $false) }
}
function Invoke-Manage {
  try {
    $paths = Paths $Root
    $configPath = [IO.Path]::GetFullPath($Config)
    switch ($Action) {
      'Install' {
        $nodePath = if ($Node) { [IO.Path]::GetFullPath($Node) } else { (Get-Command node -ErrorAction Stop).Source }
        if (-not (Test-Path -LiteralPath $configPath)) { throw "Source config missing: $configPath" }
        $rootPrefix = ($paths.Root -replace '[\\/]+$', '') + [IO.Path]::DirectorySeparatorChar
        $pathComparison = if ([IO.Path]::DirectorySeparatorChar -eq '\') {
          [StringComparison]::OrdinalIgnoreCase
        } else { [StringComparison]::Ordinal }
        if ($configPath.StartsWith($rootPrefix, $pathComparison)) {
          throw 'Source config must be outside the owned install root.'
        }
        & $nodePath (Join-Path $PSScriptRoot 'docket-deploy.mjs') config --config $configPath | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Source host config is invalid.' }
        # Preflight before stopping or copying: an unsupported headless host must
        # leave the existing updater task and installation untouched.
        $powerShell = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
        $arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$($paths.Launch)`" -Node `"$nodePath`" -Config `"$($paths.Config)`" -Log `"$($paths.Log)`""
        $encodedArguments = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($arguments))
        $conhost = if ($env:WINDIR) { Join-Path $env:WINDIR 'System32\conhost.exe' } else { '/windows/System32/conhost.exe' }
        $actionJson = & $nodePath (Join-Path $PSScriptRoot '../windows-task-action.mjs') `
          --powershell $powerShell --arguments-base64 $encodedArguments --conhost $conhost `
          --build ([Environment]::OSVersion.Version.Build)
        if ($LASTEXITCODE -ne 0) { throw 'Cannot register a safe scheduled-task action.' }
        $taskSpec = $actionJson | ConvertFrom-Json
        AssertSourceAppFiles
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $hash = [BitConverter]::ToString($sha.ComputeHash([IO.File]::ReadAllBytes($configPath))).Replace('-', '') }
        finally { $sha.Dispose() }
        if (Test-Path -LiteralPath $paths.Marker) {
          $owner = Read-Owner $paths $TaskName
          $tasks = @(Assert-Ours $paths $TaskName)
          if (-not $tasks.Count) { throw 'Owned installation is incomplete; remove it before reinstalling.' }
          $registeredAction = $tasks[0].Actions[0]
          $sameAction = ([string]$registeredAction.Execute -ieq [string]$taskSpec.execute) -and
            ([string]$registeredAction.Arguments -ceq [string]$taskSpec.arguments)
          if ($owner.source -ieq $configPath -and $owner.hash -eq $hash -and
              $owner.node -ieq $nodePath -and $sameAction) {
            if (-not (Test-Path -LiteralPath $paths.Config) -or -not (Test-Path -LiteralPath $paths.State)) {
              throw 'Owned installation is incomplete.'
            }
            if (AppFilesMatch $paths) {
              Say "PROVEN: $TaskName already installed with identical settings and app files; no changes."
              return 0
            }
            NoLinks $paths
            $wasRunning = [string]$tasks[0].State -eq 'Running'
            Stop $paths $TaskName ([string]$owner.node)
            foreach ($name in $script:AppFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $paths.App -Force }
            foreach ($name in $script:LibFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot "lib/$name") -Destination $paths.Lib -Force }
            if (-not (AppFilesMatch $paths)) { throw 'Installed app file mismatch after copy.' }
            if ($wasRunning) {
              Start-ScheduledTask -TaskName $TaskName -TaskPath '\'
              for ($i = 0; $i -lt 30; $i++) {
                try { Verify 'Running' $paths $TaskName $nodePath; return 0 } catch { Start-Sleep -Seconds 1 }
              }
              Verify 'Running' $paths $TaskName $nodePath
            } elseif ([string]$tasks[0].State -eq 'Disabled') {
              Verify 'Disabled' $paths $TaskName $nodePath
            } else {
              Verify 'Installed' $paths $TaskName $nodePath
            }
            return 0
          }
          Stop $paths $TaskName ([string]$owner.node)
          RemoveFiles $paths
        } elseif ((Test-Path -LiteralPath $paths.Root) -and -not (OnlyLogsRemain $paths)) {
          throw "Refusing unowned installation at $($paths.Root)."
        } elseif (@(Task $TaskName).Count) {
          throw "Task '$TaskName' belongs to another installation."
        }
        NoLinks $paths
        New-Item -ItemType Directory -Path $paths.Lib -Force | Out-Null
        New-Item -ItemType Directory -Path $paths.State -Force | Out-Null
        try {
          $cfg = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
        } catch { throw 'Source host config is not valid JSON.' }
        $cfg | Add-Member -NotePropertyName stateDir -NotePropertyValue $paths.State -Force
        $cfg | ConvertTo-Json -Depth 25 | Set-Content -LiteralPath $paths.Config -Encoding UTF8
        & $nodePath (Join-Path $PSScriptRoot 'docket-deploy.mjs') config --config $paths.Config | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Installed host config is invalid.' }
        foreach ($name in $script:AppFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $paths.App -Force }
        foreach ($name in $script:LibFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot "lib/$name") -Destination $paths.Lib -Force }
        @{ format = 1; root = $paths.Root; task = $TaskName; source = $configPath; hash = $hash; node = $nodePath } |
          ConvertTo-Json | Set-Content -LiteralPath $paths.Marker -Encoding UTF8
        $user = "$env:USERDOMAIN\$env:USERNAME"
        $taskAction = New-ScheduledTaskAction -Execute $taskSpec.execute -Argument $taskSpec.arguments -WorkingDirectory $paths.App
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
        Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
        Verify 'Installed' $paths $TaskName $nodePath
      }
      'Start' {
        $owner = Read-Owner $paths $TaskName
        $tasks = @(Assert-Ours $paths $TaskName)
        if (-not $tasks.Count -or [string]$tasks[0].State -eq 'Disabled') { throw 'Task is missing or disabled.' }
        Start-ScheduledTask -TaskName $TaskName -TaskPath '\'
        for ($i = 0; $i -lt 30; $i++) {
          try { Verify 'Running' $paths $TaskName ([string]$owner.node); return 0 } catch { Start-Sleep -Seconds 1 }
        }
        Verify 'Running' $paths $TaskName ([string]$owner.node)
      }
      'Stop' {
        $owner = Read-Owner $paths $TaskName
        Stop $paths $TaskName ([string]$owner.node)
        Verify 'Stopped' $paths $TaskName ([string]$owner.node)
      }
      'Disable' {
        $owner = Read-Owner $paths $TaskName
        Stop $paths $TaskName ([string]$owner.node)
        Disable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
        Verify 'Disabled' $paths $TaskName ([string]$owner.node)
      }
      'Status' {
        $owner = Read-Owner $paths $TaskName
        $tasks = @(Assert-Ours $paths $TaskName)
        if (-not $tasks.Count) { throw 'Owned task is missing.' }
        $alive = LiveUpdater $paths ([string]$owner.node)
        if ([string]$tasks[0].State -eq 'Running' -and -not $alive) { throw 'Task is running but updater process is not proven.' }
        Say "PROVEN: task $([string]$tasks[0].State); updater alive=$alive."
      }
      'Verify' {
        if ($Expect -eq 'Removed' -and -not (Test-Path -LiteralPath $paths.Marker)) {
          Verify 'Removed' $paths $TaskName ''
        } else {
          $owner = Read-Owner $paths $TaskName
          Verify $Expect $paths $TaskName ([string]$owner.node)
        }
      }
      'Remove' {
        if (-not (Test-Path -LiteralPath $paths.Marker)) {
          Verify 'Removed' $paths $TaskName ''
          return 0
        }
        $owner = Read-Owner $paths $TaskName
        Stop $paths $TaskName ([string]$owner.node)
        $tasks = @(Assert-Ours $paths $TaskName)
        if ($tasks.Count) { Unregister-ScheduledTask -TaskName $TaskName -TaskPath '\' -Confirm:$false -ErrorAction Stop }
        RemoveFiles $paths
        Verify 'Removed' $paths $TaskName ''
      }
    }
    return 0
  } catch {
    Say "FAILED: $($_.Exception.Message)"
    return 1
  }
}

if ($MyInvocation.InvocationName -ne '.') { exit (Invoke-Manage) }
