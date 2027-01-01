# Headless per-user Scheduled Task. Install copies only the named runner files;
# Remove unregisters the task and deletes only those installed code files.
param(
  [ValidateSet('Install', 'Remove', 'Verify', 'CheckMachine', 'GitHubToken', 'save-provider-key')][string]$Action,
  [string]$Config,
  [string]$DocketUrl = 'http://127.0.0.1:7420',
  [string]$HostKeyFile,
  [string]$Node,
  [string]$Target,
  [string]$WorkDir,
  [string]$TaskName = 'Docket Chats',
  [string]$Project,
  [switch]$Clear
)

$script:TopFiles = @('docket-chats.mjs', 'agents.json', 'providers.json', 'check-ssh.mjs', 'save-github-token.mjs', 'launch.ps1', 'launch.sh', 'manage.ps1', 'README.md')
$script:LibFiles = @('acp-client.mjs', 'agent-checks.mjs', 'bridge.mjs', 'config.mjs', 'docket.mjs', 'fallback.mjs', 'mcp-stdio.cjs', 'mention-files.mjs', 'node-requirement.mjs', 'permissions.mjs', 'runner.mjs', 'worktree.mjs')
$script:WorkerFiles = @('dispatch-loop.mjs', 'machines.mjs', 'state.mjs', 'ssh.mjs', 'stream-link.mjs', 'gateway.mjs', 'remote-agent.cjs', 'remote-proxy.cjs', 'remote-bridge.cjs', 'box-record.mjs', 'box-state.mjs', 'boxes.mjs', 'box-loop.mjs', 'box-sweep.mjs', 'credentials.mjs', 'held-rename.mjs', 'providers/daytona.mjs')
$script:VendorFiles = @('acp-sdk.mjs', 'LICENSE', 'README.md', 'daytona-sdk.mjs', 'DAYTONA-LICENSE')

function Get-Paths {
  if (-not $env:LOCALAPPDATA) { throw 'LOCALAPPDATA is not set.' }
  $root = Join-Path $env:LOCALAPPDATA 'docket-chats'
  $app = Join-Path $root 'app'
  return @{ Root=$root; App=$app; Lib=(Join-Path $app 'lib'); Workers=(Join-Path $app 'lib/workers'); Providers=(Join-Path $app 'lib/workers/providers'); Vendor=(Join-Path $app 'vendor'); Launcher=(Join-Path $app 'launch.ps1') }
}
function Get-Task([string]$Name) {
  return @(Get-ScheduledTask -ErrorAction Stop | Where-Object { $_.TaskName -eq $Name -and $_.TaskPath -eq '\' })
}
function Test-OwnedTask($Task, $Paths, $ExpectedAction) {
  $actions = @($Task.Actions)
  if ($actions.Count -ne 1 -or -not $actions[0]) { return $false }
  $action = $actions[0]
  $powershell = Join-Path $PSHOME 'powershell.exe'
  $conhost = Join-Path $env:WINDIR 'System32\conhost.exe'
  if ([string]$action.Execute -ieq $conhost) { $prefix = "--headless `"$powershell`" " }
  elseif ([string]$action.Execute -ieq $powershell) { $prefix = '' }
  else { return $false }
  $pattern = '^' + [regex]::Escape($prefix + "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$($Paths.Launcher)`" -Node `"") +
    '[^"\r\n]+' + [regex]::Escape('" -Config "') + '[^"\r\n]+' +
    [regex]::Escape('" -DocketUrl "') + 'http://(127\.0\.0\.1|\[::1\])(:\d+)?/?' +
    [regex]::Escape('" -HostKeyFile "') + '[^"\r\n]+' + '"$'
  if ([string]$action.WorkingDirectory -ine [string]$Paths.App -or
      [string]$action.Arguments -notmatch $pattern) { return $false }
  if ($ExpectedAction) {
    return ([string]$action.Execute -ieq [string]$ExpectedAction.execute) -and
      ([string]$action.Arguments -ceq [string]$ExpectedAction.arguments)
  }
  return $true
}
function Assert-Plain([string]$Path, [bool]$Directory) {
  try { $attributes = [IO.File]::GetAttributes($Path) }
  catch [IO.FileNotFoundException] { return }
  catch [IO.DirectoryNotFoundException] { return }
  if (($attributes -band [IO.FileAttributes]::ReparsePoint) -or
      ([bool]($attributes -band [IO.FileAttributes]::Directory) -ne $Directory)) {
    throw "Unsafe install path: $Path"
  }
}
function Copy-Known($paths) {
  foreach ($dir in @($paths.Root, $paths.App, $paths.Lib, $paths.Workers, $paths.Providers, $paths.Vendor)) { Assert-Plain $dir $true }
  foreach ($group in @(@($PSScriptRoot, $paths.App, $script:TopFiles),
                     @((Join-Path $PSScriptRoot 'lib'), $paths.Lib, $script:LibFiles),
                     @((Join-Path $PSScriptRoot 'lib/workers'), $paths.Workers, $script:WorkerFiles),
                     @((Join-Path $PSScriptRoot 'vendor'), $paths.Vendor, $script:VendorFiles))) {
    foreach ($file in $group[2]) { Assert-Plain (Join-Path $group[1] $file) $false }
  }
  foreach ($dir in @($paths.Lib, $paths.Workers, $paths.Providers, $paths.Vendor)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
  foreach ($file in $script:TopFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $paths.App -Force -ErrorAction Stop }
  foreach ($file in $script:LibFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot "lib/$file") -Destination $paths.Lib -Force -ErrorAction Stop }
  foreach ($file in $script:WorkerFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot "lib/workers/$file") -Destination (Join-Path $paths.Workers $file) -Force -ErrorAction Stop }
  foreach ($file in $script:VendorFiles) { Copy-Item -LiteralPath (Join-Path $PSScriptRoot "vendor/$file") -Destination $paths.Vendor -Force -ErrorAction Stop }
}
function Use-DefaultConfig($paths) {
  $configPath = Join-Path $paths.Root 'config.json'
  $bridgePath = Join-Path $paths.Root 'docket-mcp.cjs'
  Assert-Plain $paths.Root $true
  Assert-Plain $configPath $false
  Assert-Plain $bridgePath $false
  New-Item -ItemType Directory -Path $paths.Root -Force | Out-Null
  $sourcePath = Join-Path $PSScriptRoot '../../server/src/domain/mcp-client-script.ts'
  if (-not (Test-Path -LiteralPath $sourcePath -PathType Leaf)) { throw 'The Docket MCP bridge source is missing from this checkout.' }
  $source = [IO.File]::ReadAllText([IO.Path]::GetFullPath($sourcePath))
  $marker = 'String.raw' + [char]96
  $begin = $source.IndexOf($marker, [StringComparison]::Ordinal)
  $end = $source.LastIndexOf(([string][char]96) + ';', [StringComparison]::Ordinal)
  if ($begin -lt 0 -or $end -le ($begin + $marker.Length)) { throw 'The Docket MCP bridge source cannot be read.' }
  $bridge = $source.Substring($begin + $marker.Length, $end - $begin - $marker.Length)
  [IO.File]::WriteAllText($bridgePath, $bridge, (New-Object Text.UTF8Encoding($false)))
  if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) {
    $repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../..'))
    $presets = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'agents.json') -Raw | ConvertFrom-Json
    $settings = @{
      agents = @($presets)
      repository = $repo
      chatsFolder = (Join-Path $paths.Root 'chats')
      bridgePath = $bridgePath
      home = (Join-Path $paths.Root 'home')
    }
    [IO.File]::WriteAllText($configPath, ($settings | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
  }
  return $configPath
}
function Update-ShippedPreset([string]$ConfigPath) {
  Assert-Plain $ConfigPath $false
  $config = Get-Content -LiteralPath $ConfigPath -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
  if (-not $config -or $config.agents -isnot [array]) { return $false }
  $presets = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'agents.json') -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
  $preset = $null
  foreach ($entry in $presets) { if ($entry.name -ceq 'Codex') { $preset = $entry; break } }
  if (-not $preset) { throw 'Codex preset is missing from the runner source.' }
  $changed = $false
  for ($i = 0; $i -lt @($config.agents).Count; $i++) {
    $agent = $config.agents[$i]
    if (@($agent.PSObject.Properties.Name | Sort-Object) -join ',' -cne 'args,command,name') { continue }
    if ($agent.name -cne 'Codex' -or $agent.command -cne 'npx') { continue }
    $argsList = @($agent.args)
    if ($argsList.Count -ne 2 -or $argsList[0] -cne '-y' -or $argsList[1] -cne '@agentclientprotocol/codex-acp@2.14.0') { continue }
    $config.agents[$i] = $preset
    $changed = $true
  }
  if (-not $changed) { return $false }
  $temporary = Join-Path (Split-Path -Parent $ConfigPath) ('.' + [IO.Path]::GetRandomFileName())
  $backup = Join-Path (Split-Path -Parent $ConfigPath) ('.' + [IO.Path]::GetRandomFileName())
  try {
    [IO.File]::WriteAllText($temporary, ($config | ConvertTo-Json -Depth 8), (New-Object Text.UTF8Encoding($false)))
    [IO.File]::Replace($temporary, $ConfigPath, $backup)
  } finally {
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    if (Test-Path -LiteralPath $backup) { Remove-Item -LiteralPath $backup -Force }
  }
  return $true
}
function Invoke-Manage {
  try {
    $paths = Get-Paths
    if ($Action -eq 'CheckMachine') {
      if (-not $Config -or -not $Target -or -not $WorkDir) { throw 'CheckMachine needs -Config, -Target and -WorkDir.' }
      if (-not $Node) { $Node = (Get-Command node -ErrorAction Stop).Source }
      & $Node (Join-Path $PSScriptRoot 'check-ssh.mjs') $Config $Target $WorkDir
      if ($LASTEXITCODE -ne 0) { throw 'SSH machine check failed.' }
      return 0
    }
    if ($Action -eq 'save-provider-key') {
      # The second positional argument is the provider for this action.
      if ($Config -cnotmatch '^[a-z][a-z0-9-]{0,39}$') { throw 'Use save-provider-key followed by a provider such as daytona.' }
      if (-not $Node) { $Node = (Get-Command node -ErrorAction Stop).Source }
      # Follow the same configuration as the installed runner, including Install -Config.
      $task = @(Get-Task $TaskName)
      if ($task.Count -ne 1 -or -not (Test-OwnedTask $task[0] $paths)) {
        throw 'Cannot identify the installed runner. Check the task name with -Action Verify.'
      }
      if ($task[0].Actions[0].Arguments -notmatch ' -Config "([^"]+)" -DocketUrl ') {
        throw 'Cannot identify the installed runner configuration.'
      }
      $runnerConfig = $Matches[1]
      $save = Join-Path $PSScriptRoot 'lib/workers/credentials.mjs'
      $secure = Read-Host -AsSecureString "API key for $Config"
      [Net.NetworkCredential]::new('', $secure).Password | & $Node $save $runnerConfig $Config | Out-Host
      if ($LASTEXITCODE -ne 0) { throw 'The provider key was not saved.' }
      return 0
    }
    if ($Action -eq 'GitHubToken') {
      # DKT-451: one project's token into the runner's private home; asked for hidden, sent on stdin.
      if (-not $Project) { throw 'GitHubToken needs -Project, such as -Project DKT.' }
      if (-not $Node) { $Node = (Get-Command node -ErrorAction Stop).Source }
      $runnerHome = Join-Path $paths.Root 'home'
      if ($Config) { $runnerHome = (Get-Content -LiteralPath $Config -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop).home }
      $save = Join-Path $PSScriptRoot 'save-github-token.mjs'
      if ($Clear) { '' | & $Node $save $runnerHome $Project --remove }
      else {
        $secure = Read-Host -AsSecureString "GitHub token for $Project (fine-grained, this project's repositories only)"
        [Net.NetworkCredential]::new('', $secure).Password | & $Node $save $runnerHome $Project
      }
      if ($LASTEXITCODE -ne 0) { throw 'The GitHub token was not saved.' }
      return 0
    }
    if ($Action -eq 'Verify') {
      $task = @(Get-Task $TaskName)
      if ($task.Count -ne 1) { throw 'Scheduled task is missing.' }
      if (-not (Test-OwnedTask $task[0] $paths)) { throw 'Scheduled task is not this runner.' }
      Write-Output "PROVEN: task $($task[0].State)."
      return 0
    }
    if ($Action -eq 'Install') {
      $defaultConfig = -not $Config
      if ($defaultConfig) { $Config = Join-Path $paths.Root 'config.json' }
      elseif (-not (Test-Path -LiteralPath $Config -PathType Leaf)) { throw 'Install needs an existing -Config file.' }
      if ($DocketUrl -notmatch '^http://(127\.0\.0\.1|\[::1\])(:\d+)?/?$') { throw 'Docket URL must be loopback HTTP.' }
      if (-not $HostKeyFile) { $HostKeyFile = Join-Path (Join-Path $env:LOCALAPPDATA 'docket-sync') 'host-capability' }
      if (-not (Test-Path -LiteralPath $HostKeyFile -PathType Leaf)) { throw 'Host key file is missing.' }
      if (-not $Node) { $Node = (Get-Command node -ErrorAction Stop).Source }
      elseif (-not [IO.Path]::IsPathRooted($Node)) { $Node = (Get-Command $Node -ErrorAction Stop).Source }
      $Config = [IO.Path]::GetFullPath($Config)
      $HostKeyFile = [IO.Path]::GetFullPath($HostKeyFile)
      $Node = [IO.Path]::GetFullPath($Node)
      foreach ($value in @($Config, $HostKeyFile, $Node)) {
        if ($value -match '["\r\n]') { throw 'Install paths cannot contain quotes or line breaks.' }
      }
      if ($PSScriptRoot.TrimEnd('\','/') -ieq $paths.App.TrimEnd('\','/')) { throw 'Install from a checkout, not the installed app.' }
      $powershell = Join-Path $PSHOME 'powershell.exe'
      $arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$($paths.Launcher)`" -Node `"$Node`" -Config `"$Config`" -DocketUrl `"$DocketUrl`" -HostKeyFile `"$HostKeyFile`""
      $encodedArguments = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($arguments))
      $conhost = Join-Path $env:WINDIR 'System32\conhost.exe'
      $actionJson = & $Node (Join-Path $PSScriptRoot '../windows-task-action.mjs') `
        --powershell $powershell --arguments-base64 $encodedArguments --conhost $conhost `
        --build ([Environment]::OSVersion.Version.Build)
      if ($LASTEXITCODE -ne 0) { throw 'Cannot register a safe headless task action.' }
      $taskSpec = $actionJson | ConvertFrom-Json
      $existing = @(Get-Task $TaskName)
      if ($existing.Count -gt 1 -or ($existing.Count -eq 1 -and -not (Test-OwnedTask $existing[0] $paths $taskSpec))) {
        throw 'A task with this name is not this runner; nothing was changed.'
      }
      if ($existing.Count -eq 1 -and $existing[0].State -in @('Running','Queued')) {
        Stop-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop
        $stopped = $false
        for ($attempt = 0; $attempt -lt 20; $attempt++) {
          $current = @(Get-Task $TaskName)
          if ($current.Count -eq 1 -and $current[0].State -notin @('Running','Queued')) { $stopped = $true; break }
          Start-Sleep -Milliseconds 250
        }
        if (-not $stopped) { throw 'Task did not stop; check Task Scheduler and retry Install.' }
      }
      if ($defaultConfig) { $Config = Use-DefaultConfig $paths }
      $presetMigrated = Update-ShippedPreset $Config
      Copy-Known $paths
      $action = New-ScheduledTaskAction -Execute $taskSpec.execute -Argument $taskSpec.arguments -WorkingDirectory $paths.App
      $user = "$env:USERDOMAIN\$env:USERNAME"
      $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
      $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
      $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero)
      Register-ScheduledTask -TaskName $TaskName -TaskPath '\' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force -ErrorAction Stop | Out-Null
      $registered = @(Get-Task $TaskName)
      if ($registered.Count -ne 1) { throw 'Task registration could not be verified.' }
      if (-not (Test-OwnedTask $registered[0] $paths $taskSpec)) { throw 'Task action could not be verified.' }
      Start-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop
      $running = $false
      for ($attempt = 0; $attempt -lt 20; $attempt++) {
        $current = @(Get-Task $TaskName)
        if ($current.Count -eq 1 -and $current[0].State -eq 'Running') { $running = $true; break }
        Start-Sleep -Milliseconds 250
      }
      if (-not $running) { throw 'Task did not reach Running; check Task Scheduler history and run -Action Verify.' }
      $migration = if ($presetMigrated) { ' Codex ACP preset migrated from 2.14.0 to 2.12.0.' } else { '' }
      Write-Output "PROVEN: installed $($paths.App) and started $TaskName; task Running.$migration"
      return 0
    }
    if ($Action -eq 'Remove') {
      foreach ($dir in @($paths.Root, $paths.App, $paths.Lib, $paths.Workers, $paths.Providers, $paths.Vendor)) { Assert-Plain $dir $true }
      $task = @(Get-Task $TaskName)
      if ($task.Count -gt 0) {
        if ($task.Count -ne 1 -or -not (Test-OwnedTask $task[0] $paths)) { throw 'Scheduled task is not this runner; nothing was removed.' }
        if ($task[0].State -in @('Running','Queued')) {
          Stop-ScheduledTask -TaskName $TaskName -TaskPath '\' -ErrorAction Stop
          $task = @(Get-Task $TaskName)
          if ($task[0].State -in @('Running','Queued')) { throw 'Task has not stopped; nothing was removed.' }
        }
        Unregister-ScheduledTask -TaskName $TaskName -TaskPath '\' -Confirm:$false -ErrorAction Stop
      }
      if (@(Get-Task $TaskName).Count -gt 0) { throw 'Task removal could not be verified.' }
      foreach ($group in @(@($paths.App, $script:TopFiles), @($paths.Lib, $script:LibFiles), @($paths.Workers, $script:WorkerFiles), @($paths.Vendor, $script:VendorFiles))) {
        foreach ($file in $group[1]) {
          $target = Join-Path $group[0] $file
          Assert-Plain $target $false
          if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Force -ErrorAction Stop }
        }
      }
      foreach ($dir in @($paths.Providers, $paths.Workers, $paths.Lib, $paths.Vendor, $paths.App, $paths.Root)) {
        if (Test-Path -LiteralPath $dir) {
          if ($dir -eq $paths.Root -and (Test-Path -LiteralPath (Join-Path $paths.Root 'config.json'))) { continue }
          [IO.Directory]::Delete($dir, $false)
        }
      }
      Write-Output 'PROVEN: task and known runner files removed.'
      return 0
    }
    throw 'Use -Action Install, Remove, Verify or CheckMachine.'
  } catch {
    [Console]::Error.WriteLine("FAILED: $($_.Exception.Message)")
    return 1
  }
}
if ($MyInvocation.InvocationName -ne '.') { exit (Invoke-Manage) }
