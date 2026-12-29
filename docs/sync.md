# Combining usage from several machines

Each machine writes one file, `<device>.json`, and the dashboard merges every file it finds in a folder. A snapshot holds token counts, timestamps, model names, project identifiers and each session's first-prompt title, not your code or conversations. Keep the folder private anyway.

There are two ways to get the files into one place:

- **A synced folder** (Dropbox, iCloud Drive, OneDrive, Syncthing, a network share). Use `--sync-dir` as shown in the [README](../README.md#tracking-usage-from-all-your-devices). You don't need this guide.
- **Push over SSH** to any machine that is usually on, here called the *server*. The rest of this guide covers that.

The examples use `user@server:/path/to/snapshots`. Replace it with your own login, host and folder.

## 1. Prepare the server

The server needs SSH access and a folder for the snapshots:

```bash
mkdir -p /path/to/snapshots
chmod 750 /path/to/snapshots
```

A separate user that can write only to this folder is a good idea, since the devices log in without a passphrase.

## 2. Push from each device

Each device needs Node.js 18 or later and a copy of this repository. The examples assume `~/claudecode-usage-dash`.

```bash
ssh-keygen -t ed25519 -f ~/.ssh/cc_sync -N "" -C cc-sync
ssh-copy-id -i ~/.ssh/cc_sync.pub user@server
ssh -i ~/.ssh/cc_sync user@server 'echo connected'    # also accepts the host key

export CC_SYNC_TARGET=user@server:/path/to/snapshots
export CC_SSH_KEY=~/.ssh/cc_sync
export CC_TOKEN_DASH_DEVICE=laptop                    # must be unique; defaults to the short hostname
bash ~/claudecode-usage-dash/scripts/push-snapshot.sh
```

The script uses `rsync`, or `scp` if `rsync` isn't installed. If the device is offline the push fails harmlessly, and the next run sends a fresh snapshot.

### Schedule it

**Linux or macOS (cron).** Run `crontab -e` and add this as one line, to push every 15 minutes:

```
*/15 * * * * CC_SYNC_TARGET=user@server:/path/to/snapshots CC_SSH_KEY=$HOME/.ssh/cc_sync CC_TOKEN_DASH_DEVICE=laptop bash $HOME/claudecode-usage-dash/scripts/push-snapshot.sh >> $HOME/.cache/cc-token-dash/push.log 2>&1
```

A systemd timer or launchd job works too. If the job can't find Node (common with nvm), also set `NODE` to the full path of the binary.

**Windows (Task Scheduler).** Windows 10 and 11 include `ssh` and `scp`. Create the key and add its public half to the server's `~/.ssh/authorized_keys`, connect once by hand, then run this in PowerShell:

```powershell
[Environment]::SetEnvironmentVariable('CC_SYNC_TARGET', 'user@server:/path/to/snapshots', 'User')
[Environment]::SetEnvironmentVariable('CC_SSH_KEY', "$HOME\.ssh\cc_sync", 'User')
[Environment]::SetEnvironmentVariable('CC_TOKEN_DASH_DEVICE', 'work-pc', 'User')

$action  = New-ScheduledTaskAction -Execute 'powershell.exe' `
  -Argument "-NoProfile -ExecutionPolicy Bypass -File `"$HOME\claudecode-usage-dash\scripts\push-snapshot.ps1`""
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 15)
Register-ScheduledTask -TaskName 'claudecode-usage-dash push' -Action $action -Trigger $trigger
```

## 3. Run the dashboard on the server

With Node.js:

```bash
node bin/claudecode-usage-dash.js --no-local --sync-dir /path/to/snapshots --refresh 5m --host 0.0.0.0
```

Or with Docker, from a copy of this repository:

```bash
CC_SNAPSHOTS=/path/to/snapshots CC_UID=$(id -u) CC_GID=$(id -g) docker compose up -d
```

Then open `http://server:3737`. `--no-local` shows only the pushed snapshots and writes nothing. `--refresh` sets how often they are re-read, and open tabs update on their own.

**The dashboard has no login.** With `0.0.0.0` or the default Docker port mapping, anyone who can reach port 3737 can see it, so use it only on a trusted network or VPN. Never expose it to the internet.

## Troubleshooting

| Symptom | Fix |
|---|---|
| `Host key verification failed` | Connect once by hand to accept the host key. |
| `Permission denied (publickey)` | Check that the device's public key is on the server and `CC_SSH_KEY` points at the private one. |
| `rsync: command not found` from the server | Install rsync on the server. |
| `node: command not found` in a scheduled job | Set `NODE` to the full path of your node binary. |
| Dashboard shows `none found yet` | Check the snapshot folder path and that the dashboard's user can read it. |
| Two machines overwrite each other | Give them different `CC_TOKEN_DASH_DEVICE` values. |
