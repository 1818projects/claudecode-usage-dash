# Claude Code Usage Dashboard

A local dashboard for your Claude Code token usage. It reads Claude Code session transcripts, works out what each request would have cost at Anthropic API list prices, and points out where you could use fewer tokens.

- **Daily heatmap** in the style of GitHub's contribution graph, over a week, month, year or your whole history. Click a day to see that day's sessions.
- **Stacked daily or weekly chart** split by input, cache write, cache read and output, shown as tokens or as cost.
- **Filters** for project or repo, model, device and subagents. Click a project row to filter by it.
- **Estimated API spend** per day, project, model, device and session.
- **Where to economize**: ranked suggestions with estimated dollar savings. They cover oversized contexts, repeated cache rebuilds, the mix of models used by the main thread and by subagents, how much thinking goes into output, fast mode, and which tools push the most output into context.

There are no dependencies and nothing to install beyond Node.js 18 or later. By default the server listens only on `127.0.0.1`, and your data never leaves your machine unless you set up a sync folder (see below).

## Run it

```bash
git clone https://github.com/1818projects/claudecode-usage-dash.git
cd claudecode-usage-dash
node bin/claudecode-usage-dash.js --open        # or: npm start
```

The dashboard opens at <http://localhost:3737>. **Refresh** reads the logs again. The first run parses every transcript, and later runs only re-read files that have changed (the cache lives in `~/.cache/cc-token-dash/`).

To make a single HTML file you can open offline or share:

```bash
node bin/claudecode-usage-dash.js --export usage.html
```

## Where the data comes from

Claude Code writes one JSONL transcript per session to `~/.claude/projects/<encoded-folder>/<session-id>.jsonl`, and subagent transcripts go next to it. Every API response in a transcript records its `usage`: input, cache-write (5-minute and 1-hour), cache-read and output tokens, plus thinking tokens, web searches and the speed setting. The tool reads `~/.claude/projects`, `~/.config/claude/projects` and `$CLAUDE_CONFIG_DIR/projects`. Use `--dir` to read other folders.

Counting is careful in three places:

- **Streamed responses** are written as several lines that repeat the same usage. **Resumed sessions** copy earlier messages into a new file. Every request is counted once, keyed by message id and request id.
- **Projects** are identified by the git remote (`github.com/owner/repo`) when there is one, and otherwise by the repo root. Worktrees and subfolders roll up into their repo, so the same repo matches across machines even when its local path differs.
- **Cost** uses list prices from `src/pricing.js`: 5-minute cache writes at 1.25× input, 1-hour writes at 2×, per-model cache-read prices, fast mode at 2×, and $10 per 1,000 web searches. It is the *equivalent API price*. It is not what a Pro or Max subscription charges you. Edit the table if prices change.

## History beyond Claude Code's log cleanup

Claude Code deletes transcripts older than its `cleanupPeriodDays` setting, which is 30 days by default. Every time the dashboard reads your logs, it adds what it finds to a usage history in `~/.local/share/cc-token-dash/<device>.json`. That way the year view keeps data whose transcripts are gone. Usage from before you first ran the tool can't be recovered. To keep transcripts longer as well, raise `cleanupPeriodDays` in `~/.claude/settings.json`.

## Tracking usage from all your devices

**Claude Code does not sync usage between devices.** Each install writes transcripts only to its own machine, so a dashboard on one computer sees only the sessions run there. Sessions in Claude Code on the web run in temporary cloud containers, and their transcripts are discarded with the container.

To combine machines, point every machine at one shared folder: Dropbox, iCloud Drive, OneDrive, Syncthing, or a private git repo you pull and push.

```bash
# on each machine (any of these commands writes this machine's snapshot)
node bin/claudecode-usage-dash.js --sync-dir ~/Dropbox/cc-usage --device laptop --open
```

Each machine writes `<sync-dir>/<device>.json`, a de-duplicated snapshot of its requests, and the dashboard merges every snapshot it finds there. A **Device** filter and a Devices table appear once two or more devices are present. Merging never double-counts: the same request id seen on two machines counts once.

Snapshots hold token counts, timestamps, model names, project identifiers (the git remote or path) and the first line of each session's first prompt, which is used as its title. They do not hold your code or conversations. Even so, keep the sync folder private.

**Without a shared folder:** [docs/sync.md](docs/sync.md) shows how to push each device's snapshot over SSH to any always-on machine and run the dashboard there, with or without Docker.

To keep snapshots current without opening the dashboard, set `CC_TOKEN_DASH_SYNC_DIR` and run the snapshot step on a schedule, for example from cron or launchd:

```bash
export CC_TOKEN_DASH_SYNC_DIR=~/Dropbox/cc-usage
node /path/to/claudecode-usage-dash/bin/claudecode-usage-dash.js --snapshot
```

You can also run it from a Claude Code `SessionEnd` hook in `~/.claude/settings.json`:

```json
{
  "hooks": {
    "SessionEnd": [
      { "hooks": [ { "type": "command", "command": "node /path/to/claudecode-usage-dash/bin/claudecode-usage-dash.js --snapshot --sync-dir ~/Dropbox/cc-usage" } ] }
    ]
  }
}
```

## Options

```
--port <n>          Port for the local server (default 3737)
--host <addr>       Address to listen on (default 127.0.0.1; use 0.0.0.0 in a container)
--refresh <every>   Reload data on this interval and update open pages (30s, 5m, 1h…)
--open              Open the dashboard in your browser
--dir <path>        Transcript folder(s) to read instead of the defaults (repeatable)
--sync-dir <path>   Shared folder for combining devices (see above)
--device <name>     Name for this machine in the sync folder (default: hostname)
--export <file>     Write a self-contained HTML snapshot and exit
--snapshot          Only write this machine's snapshot to --sync-dir and exit
--no-local          Only show the snapshots in --sync-dir (for a server); writes nothing
--no-cache          Re-parse every transcript
```

Environment variables `CC_TOKEN_DASH_SYNC_DIR`, `CC_TOKEN_DASH_DEVICE`, `CC_TOKEN_DASH_REFRESH`, `CC_TOKEN_DASH_HOST` and `CC_TOKEN_DASH_PORT` set the same options.

## Development

```bash
npm test
```

The code lives in four places:

- `src/parser.js` reads the transcripts.
- `src/snapshot.js` handles cross-device snapshots.
- `src/aggregate.js` builds the dataset the dashboard filters in the browser.
- `public/` holds the dashboard itself, in vanilla JS and SVG.
