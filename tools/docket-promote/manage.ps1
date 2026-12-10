# Install and inspect the host promote task. Host installation belongs to the owner.
# No action terminates a process or deletes the durable cursor and started markers.
param(
  [ValidateSet('Install','Start','Stop','Disable','Verify','Status','Remove')][string]$Action,
  [ValidateSet('Installed','Running','Stopped','Disabled','Removed')][string]$Expect = 'Installed',
  [string]$Root = (Join-Path $env:LOCALAPPDATA 'docket-promote'),
  [string]$TaskName = 'Docket Promote',
  [string]$ReviewedCommit,
  [string]$DeployLiveConfig,
  [string]$CapabilityFile = (Join-Path $env:LOCALAPPDATA 'docket-sync/host-capability'),
  [string]$Node
)
$ErrorActionPreference = 'Stop'

function Say([string]$Text) { [Console]::Out.WriteLine($Text) }
function Paths([string]$InstallRoot) {
  $full = [IO.Path]::GetFullPath($InstallRoot)
  return @{
    Root = $full
    App = Join-Path $full 'app'
    Deploy = Join-Path $full 'app/deploy'
    Lib = Join-Path $full 'app/deploy/lib'
    Program = Join-Path $full 'app/docket-promote.mjs'
    Launch = Join-Path $full 'app/launch.ps1'
    Helper = Join-Path $full 'app/install-files.mjs'
    Manifest = Join-Path $full 'manifest.json'
    Marker = Join-Path $full '.docket-promote-owner.json'
    Config = Join-Path $full 'deploy-live.json'
    Stop = Join-Path $full 'stop.requested'
    Log = Join-Path $full 'promote.log'
  }
}
function NoLinks($Paths) {
  foreach ($path in @($Paths.Root,$Paths.App,$Paths.Deploy,$Paths.Lib,$Paths.Program,$Paths.Launch,$Paths.Helper,$Paths.Manifest,$Paths.Marker,$Paths.Config,$Paths.Stop,$Paths.Log)) {
    if (Test-Path -LiteralPath $path) {
      if ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
        throw "Refusing linked entry $path"
      }
    }
  }
}
function Task([string]$Name) {
  return @(Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.TaskName -eq $Name -and $_.TaskPath -eq '\' })
}
function Owner($Paths,[string]$Name) {
  NoLinks $Paths
  if (-not (Test-Path -LiteralPath $Paths.Marker)) { throw 'No owned promote installation.' }
  $o = Get-Content -LiteralPath $Paths.Marker -Raw | ConvertFrom-Json
  if ($o.format -ne 1 -or $o.root -ine $Paths.Root -or $o.task -ine $Name -or
      $o.commit -notmatch '^[0-9a-f]{40}$' -or -not $o.source -or -not $o.node -or
      -not $o.capability -or -not $o.config_hash -or -not $o.deploy_live_source) {
    throw 'Promote ownership marker is invalid.'
  }
  return $o
}
function AssertTask($Paths,[string]$Name,$Owner) {
  $tasks = @(Task $Name)
  if ($tasks.Count -gt 1) { throw 'Multiple promote tasks have the same identity.' }
  if ($tasks.Count -eq 1) {
    $action = $tasks[0].Actions[0]
    if ([string]$action.Execute -ine [string]$Owner.execute -or
        [string]$action.Arguments -cne [string]$Owner.arguments -or
        [string]$action.WorkingDirectory -ine $Paths.App) {
      throw 'Scheduled Task action belongs to another installation.'
    }
  }
  return $tasks
}
function ExactArgument([string]$Line,[string]$Value) {
  return [regex]::IsMatch($Line, '(^|\s)("' + [regex]::Escape($Value) + '"|' +
    [regex]::Escape($Value) + ')(?=\s|$)', [Text.RegularExpressions.RegexOptions]::IgnoreCase)
}
function Live($Paths,$Owner) {
  $processes = @(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop)
  $found = @($processes | Where-Object {
    $line = [string]$_.CommandLine
    (ExactArgument $line $Paths.Program) -and (ExactArgument $line 'serve')
  })
  if ($found.Count -gt 1) { throw 'More than one promote runner process is present.' }
  if ($found.Count -eq 1 -and [string]$found[0].ExecutablePath -ine [string]$Owner.node) {
    throw 'Promote process uses a different Node executable.'
  }
  return $found.Count -eq 1
}
function SourceProof($Paths,$Owner) {
  $blob = ('{0}:tools/docket-promote/install-files.mjs' -f $Owner.commit)
  $reviewedHash = & git -C $Owner.source rev-parse $blob
  if ($LASTEXITCODE -ne 0 -or $reviewedHash -notmatch '^[0-9a-f]{40}$') {
    throw 'Reviewed installer identity is unavailable.'
  }
  $installedHash = & git hash-object -- $Paths.Helper
  if ($LASTEXITCODE -ne 0 -or $installedHash -ne $reviewedHash) {
    throw 'Installed verifier differs from reviewed commit.'
  }
  $raw = & $Owner.node $Paths.Helper verify --source $Owner.source --root $Paths.Root
  if ($LASTEXITCODE -ne 0) { throw 'Installed files differ from reviewed commit.' }
  $proof = $raw | ConvertFrom-Json
  if (-not $proof.integrity -or $proof.commit -ne $Owner.commit) {
    throw 'Installed files differ from reviewed commit.'
  }
  return $proof
}
function CompareDeployLive($Paths,$Owner) {
  if (-not (Test-Path -LiteralPath $Owner.deploy_live_source)) {
    throw 'Source deploy-live config is missing.'
  }
  & $Owner.node $Paths.Helper config-verify --source-config $Owner.deploy_live_source --root $Paths.Root 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) {
    throw 'Private promote config differs from deploy-live source or dev stage is not required.'
  }
}
function ConfigProof($Paths,$Owner) {
  if (-not (Test-Path -LiteralPath $Paths.Config)) { throw 'Private promote config is missing.' }
  $hash = (Get-FileHash -LiteralPath $Paths.Config -Algorithm SHA256).Hash
  if ($hash -ne $Owner.config_hash) { throw 'Private promote config differs from installed settings.' }
  $cfg = Get-Content -LiteralPath $Paths.Config -Raw | ConvertFrom-Json
  if ($cfg.runsRule -ne 'live') { throw 'Promote config must use runsRule live.' }
  CompareDeployLive $Paths $Owner
  & $Owner.node (Join-Path $Paths.Deploy 'docket-deploy.mjs') config --config $Paths.Config 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Bundled deploy engine rejects the private config.' }
  if (-not (Test-Path -LiteralPath $Owner.capability)) { throw 'Private host capability is missing.' }
  if ((Get-Content -LiteralPath $Owner.capability -Raw).Trim().Length -lt 32) {
    throw 'Private host capability is too short.'
  }
}
function HostAccess() {
  & docker info --format '{{.ServerVersion}}' 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Task account cannot access Docker.' }
  & gh auth status 2>&1 | Out-Null
  if ($LASTEXITCODE -ne 0) { throw 'Task account cannot access GitHub.' }
}
function Verify([string]$Want,$Paths,[string]$Name) {
  if ($Want -eq 'Removed') {
    $matching=@(Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" -ErrorAction Stop |
      Where-Object { [string]$_.CommandLine -like "*$($Paths.Program)*" })
    if (@(Task $Name).Count -or (Test-Path -LiteralPath $Paths.Marker) -or
        (Test-Path -LiteralPath $Paths.App) -or $matching.Count) {
      throw 'Promote task, process or app remains.'
    }
    Say 'PROVEN: promote task, process and app removed; durable cursor and markers retained.'
    return
  }
  $o = Owner $Paths $Name
  $tasks = @(AssertTask $Paths $Name $o)
  if ($tasks.Count -ne 1) { throw 'Owned Scheduled Task is missing.' }
  $state = [string]$tasks[0].State
  $alive = Live $Paths $o
  $good = switch ($Want) {
    'Installed' { $state -eq 'Ready' -and -not $alive }
    'Running' { $state -eq 'Running' -and $alive }
    'Stopped' { $state -notin @('Running','Queued') -and -not $alive }
    'Disabled' { $state -eq 'Disabled' -and -not $alive }
  }
  if (-not $good) { throw "Expected $Want; task=$state runner_alive=$alive." }
  $proof = SourceProof $Paths $o
  ConfigProof $Paths $o
  HostAccess
  if ($proof.drift) { throw 'Bundled deploy engine differs from origin/main; reinstall after engine changes (DKT-382).' }
  Say "PROVEN: $Want; task=$state; reviewed commit=$($o.commit); engine current with origin/main."
}
function Stop($Paths,[string]$Name,$Owner) {
  $tasks = @(AssertTask $Paths $Name $Owner)
  if ($tasks.Count -eq 0 -or (-not (Live $Paths $Owner) -and [string]$tasks[0].State -notin @('Running','Queued'))) { return }
  Set-Content -LiteralPath $Paths.Stop -Value 'stop' -Encoding Ascii
  for ($i=0; $i -lt 120; $i++) {
    if (-not (Live $Paths $Owner) -and @((AssertTask $Paths $Name $Owner) | Where-Object { [string]$_.State -in @('Running','Queued') }).Count -eq 0) { return }
    Start-Sleep -Seconds 1
  }
  throw 'Promote runner did not stop; active command may still be finishing. Nothing was terminated.'
}
function Manage {
  try {
    $p = Paths $Root
    switch ($Action) {
      'Install' {
        if ($ReviewedCommit -notmatch '^[0-9a-fA-F]{40}$' -or -not $DeployLiveConfig) {
          throw 'Install needs -ReviewedCommit and -DeployLiveConfig.'
        }
        $source = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
        $nodePath = if ($Node) { [IO.Path]::GetFullPath($Node) } else { (Get-Command node -ErrorAction Stop).Source }
        $configSource = [IO.Path]::GetFullPath($DeployLiveConfig)
        if ($configSource.StartsWith(($p.Root + [IO.Path]::DirectorySeparatorChar),[StringComparison]::OrdinalIgnoreCase)) {
          throw 'DeployLiveConfig must be an independent source outside the promote installation.'
        }
        if (-not (Test-Path -LiteralPath $configSource) -or -not (Test-Path -LiteralPath $CapabilityFile)) {
          throw 'Private deploy config or host capability is missing.'
        }
        $config = Get-Content -LiteralPath $configSource -Raw | ConvertFrom-Json
        if ($config.devStage -ne 'required') { throw 'DeployLiveConfig must require the dev stage.' }
        $config | Add-Member -NotePropertyName runsRule -NotePropertyValue 'live' -Force
        $powerShell = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
        $arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$($p.Launch)`" -Node `"$nodePath`" -Url `"http://127.0.0.1:7420`" -CapabilityFile `"$CapabilityFile`" -StateDir `"$($p.Root)`" -CommandWorkdir `"$($p.App)`" -Log `"$($p.Log)`""
        $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($arguments))
        $conhost = Join-Path $env:WINDIR 'System32/conhost.exe'
        $actionJson = & $nodePath (Join-Path $PSScriptRoot '../windows-task-action.mjs') --powershell $powerShell --arguments-base64 $encoded --conhost $conhost --build ([Environment]::OSVersion.Version.Build)
        if ($LASTEXITCODE -ne 0) { throw 'Headless task action is unavailable.' }
        $action = $actionJson | ConvertFrom-Json
        NoLinks $p
        if (Test-Path -LiteralPath $p.Marker) {
          $old = Owner $p $TaskName
          $tasks = @(AssertTask $p $TaskName $old)
          if ($tasks.Count -and [string]$tasks[0].State -in @('Running','Queued')) {
            throw 'Stop the owned runner before reinstalling.'
          }
        } elseif ((Test-Path -LiteralPath $p.Root) -or @(Task $TaskName).Count) {
          throw 'Refusing unowned task or install root.'
        }
        New-Item -ItemType Directory -Path $p.Root -Force | Out-Null
        [IO.File]::WriteAllText($p.Config,($config | ConvertTo-Json -Depth 32),[Text.UTF8Encoding]::new($false))
        $hash = (Get-FileHash -LiteralPath $p.Config -Algorithm SHA256).Hash
        @{ format=1; root=$p.Root; task=$TaskName; commit=$ReviewedCommit.ToLower(); source=$source;
          node=$nodePath; capability=[IO.Path]::GetFullPath($CapabilityFile); config_hash=$hash;
          deploy_live_source=$configSource;
          execute=$action.execute; arguments=$action.arguments } |
          ConvertTo-Json | Set-Content -LiteralPath $p.Marker -Encoding UTF8
        & $nodePath (Join-Path $PSScriptRoot 'install-files.mjs') install --source $source --root $p.Root --commit $ReviewedCommit
        if ($LASTEXITCODE -ne 0) { throw 'Reviewed source copy failed.' }
        ConfigProof $p (Owner $p $TaskName)
        $user = "$env:USERDOMAIN\$env:USERNAME"
        $taskAction = New-ScheduledTaskAction -Execute $action.execute -Argument $action.arguments -WorkingDirectory $p.App
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
        $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
        $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1)
        Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $taskAction -Trigger $trigger -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
        Verify 'Installed' $p $TaskName
      }
      'Start' {
        $o = Owner $p $TaskName
        $preflight = SourceProof $p $o
        ConfigProof $p $o
        HostAccess
        if ($preflight.drift) { throw 'Bundled deploy engine differs from origin/main; reinstall after engine changes (DKT-382).' }
        Remove-Item -LiteralPath $p.Stop -Force -ErrorAction SilentlyContinue
        Start-ScheduledTask -TaskName $TaskName -TaskPath '\'
        for ($i=0; $i -lt 30; $i++) {
          try { Verify 'Running' $p $TaskName; return 0 } catch { Start-Sleep -Seconds 1 }
        }
        Verify 'Running' $p $TaskName
      }
      'Stop' { $o=Owner $p $TaskName; Stop $p $TaskName $o; Verify 'Stopped' $p $TaskName }
      'Disable' {
        $o=Owner $p $TaskName; Stop $p $TaskName $o
        Disable-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop | Out-Null
        Verify 'Disabled' $p $TaskName
      }
      'Verify' { Verify $Expect $p $TaskName }
      'Status' {
        $o=Owner $p $TaskName
        $tasks=@(AssertTask $p $TaskName $o)
        if ($tasks.Count -ne 1) { throw 'Owned Scheduled Task is missing.' }
        $proof=SourceProof $p $o
        ConfigProof $p $o
        Say "PROVEN: task=$([string]$tasks[0].State); runner_alive=$(Live $p $o); commit=$($o.commit)."
        if ($proof.drift) { Say 'WARNING: bundled deploy engine differs from origin/main; reinstall after engine changes (DKT-382).' }
      }
      'Remove' {
        $o=Owner $p $TaskName; Stop $p $TaskName $o
        $null=SourceProof $p $o
        $manifest=Get-Content -LiteralPath $p.Manifest -Raw | ConvertFrom-Json
        foreach ($file in $manifest.files) {
          $target=[IO.Path]::GetFullPath((Join-Path $p.Root $file.installed))
          if (-not $target.StartsWith(($p.App + [IO.Path]::DirectorySeparatorChar),[StringComparison]::OrdinalIgnoreCase)) {
            throw 'Install manifest has a path outside the owned app.'
          }
        }
        if (@(AssertTask $p $TaskName $o).Count) {
          Unregister-ScheduledTask -TaskName $TaskName -TaskPath '\' -Confirm:$false -ErrorAction Stop
        }
        foreach ($file in $manifest.files) {
          $target=Join-Path $p.Root $file.installed
          if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force -ErrorAction Stop }
        }
        foreach ($dir in @($p.Lib,$p.Deploy,$p.App)) {
          if (Test-Path -LiteralPath $dir) { [IO.Directory]::Delete($dir,$false) }
        }
        Remove-Item -LiteralPath $p.Config,$p.Marker,$p.Manifest -Force -ErrorAction Stop
        Verify 'Removed' $p $TaskName
      }
      default { throw 'Use Install, Start, Stop, Disable, Verify, Status or Remove.' }
    }
    return 0
  } catch {
    Say "FAILED: $($_.Exception.Message)"
    return 1
  }
}
if ($MyInvocation.InvocationName -ne '.') { exit (Manage) }
