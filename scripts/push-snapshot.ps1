# Write this machine's Claude Code usage snapshot and copy it to another machine over SSH (Windows).
# Uses the OpenSSH client built into Windows 10/11. Run from Task Scheduler.
#
# Required:  $env:CC_SYNC_TARGET  user@host:/path  e.g. user@server:/path/to/snapshots
# Optional:  $env:CC_TOKEN_DASH_DEVICE, $env:CC_SSH_KEY, $env:CC_OUTBOX
$ErrorActionPreference = 'Stop'
if (-not $env:CC_SYNC_TARGET) { throw 'Set CC_SYNC_TARGET, e.g. user@server:/path/to/snapshots' }
$repo   = Split-Path -Parent $PSScriptRoot
$device = if ($env:CC_TOKEN_DASH_DEVICE) { $env:CC_TOKEN_DASH_DEVICE } else { $env:COMPUTERNAME.ToLower() }
$outbox = if ($env:CC_OUTBOX) { $env:CC_OUTBOX } else { Join-Path $env:LOCALAPPDATA 'cc-token-dash\outbox' }
$target = $env:CC_SYNC_TARGET
$sshHost = $target.Substring(0, $target.IndexOf(':'))
$dir    = $target.Substring($target.IndexOf(':') + 1)
$keyArgs = @(); if ($env:CC_SSH_KEY) { $keyArgs = @('-i', $env:CC_SSH_KEY) }

New-Item -ItemType Directory -Force -Path $outbox | Out-Null
& node (Join-Path $repo 'bin\claudecode-usage-dash.js') --snapshot --sync-dir $outbox --device $device
if ($LASTEXITCODE -ne 0) { throw 'Snapshot failed' }

foreach ($f in Get-ChildItem -Path $outbox -Filter *.json) {
  # Upload under a temp name, then rename, so the dashboard never reads a partial file.
  & scp -q -o BatchMode=yes -o ConnectTimeout=15 @keyArgs $f.FullName "${sshHost}:$dir/.$($f.Name).part"
  if ($LASTEXITCODE -ne 0) { throw "Upload of $($f.Name) failed" }
  & ssh -o BatchMode=yes -o ConnectTimeout=15 @keyArgs $sshHost "mv -f '$dir/.$($f.Name).part' '$dir/$($f.Name)'"
  if ($LASTEXITCODE -ne 0) { throw "Rename of $($f.Name) failed" }
}
Write-Output "$(Get-Date -Format s) pushed snapshot for $device to $target"
