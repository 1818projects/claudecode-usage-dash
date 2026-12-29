#!/usr/bin/env bash
# Write this machine's Claude Code usage snapshot and copy it to another machine over SSH.
# Meant to run on a schedule (launchd / systemd timer / cron). Safe to run
# while offline: the snapshot stays in the local outbox and goes next time.
#
# Required:  CC_SYNC_TARGET  user@host:/path  e.g. user@server:/path/to/snapshots
# Optional:  CC_TOKEN_DASH_DEVICE  name for this machine (default: short hostname)
#            CC_SSH_KEY            private key to use (default: ssh's usual keys)
#            CC_OUTBOX             local staging folder (default: ~/.cache/cc-token-dash/outbox)
#            NODE                  node binary (default: first `node` on PATH)
set -euo pipefail

# launchd/systemd start with a minimal PATH; add the usual Node locations.
export PATH="/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/.volta/bin:$PATH"

: "${CC_SYNC_TARGET:?Set CC_SYNC_TARGET, e.g. user@server:/path/to/snapshots}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NODE="${NODE:-node}"
DEVICE="${CC_TOKEN_DASH_DEVICE:-$(hostname -s 2>/dev/null || hostname)}"
OUTBOX="${CC_OUTBOX:-$HOME/.cache/cc-token-dash/outbox}"
SSH_CMD=(ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15)
[[ -n "${CC_SSH_KEY:-}" ]] && SSH_CMD+=(-i "$CC_SSH_KEY")

mkdir -p "$OUTBOX"
"$NODE" "$REPO/bin/claudecode-usage-dash.js" --snapshot --sync-dir "$OUTBOX" --device "$DEVICE"

shopt -s nullglob
files=("$OUTBOX"/*.json)
(( ${#files[@]} )) || { echo "No snapshot in $OUTBOX" >&2; exit 1; }

if command -v rsync >/dev/null 2>&1; then
  # rsync writes to a hidden temp file and renames it, so the dashboard never reads a half-copied file.
  rsync -az --timeout=60 -e "${SSH_CMD[*]}" "${files[@]}" "$CC_SYNC_TARGET/"
else
  host="${CC_SYNC_TARGET%%:*}"; dir="${CC_SYNC_TARGET#*:}"
  for f in "${files[@]}"; do
    name="$(basename "$f")"
    scp -q -o BatchMode=yes -o ConnectTimeout=15 ${CC_SSH_KEY:+-i "$CC_SSH_KEY"} "$f" "$host:$dir/.$name.part"
    "${SSH_CMD[@]}" "$host" "mv -f '$dir/.$name.part' '$dir/$name'"
  done
fi
echo "$(date '+%Y-%m-%d %H:%M:%S') pushed ${files[*]##*/} to $CC_SYNC_TARGET"
