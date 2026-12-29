'use strict';
// Resolves a working directory to a project identity that is stable across
// machines: the git remote URL when there is one, else the repo root path.

const fs = require('fs');
const path = require('path');

const cache = new Map();

function gitRoot(cwd) {
  // Worktrees created by Claude Code live under <repo>/.claude/worktrees/<name>.
  const wt = cwd.match(/^(.*?)[\\/]\.claude[\\/]worktrees[\\/]/);
  let dir = wt ? wt[1] : cwd;
  while (dir) {
    const g = path.join(dir, '.git');
    let st = null;
    try { st = fs.statSync(g); } catch {}
    if (st && st.isDirectory()) return { root: dir, gitDir: g };
    if (st && st.isFile()) {
      try {
        const m = fs.readFileSync(g, 'utf8').match(/gitdir:\s*(.*?)[\\/]\.git[\\/]worktrees[\\/]/);
        if (m) return { root: m[1], gitDir: path.join(m[1], '.git') };
      } catch {}
      return { root: dir, gitDir: null };
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return { root: wt ? wt[1] : cwd, gitDir: null };
}

function normalizeRemote(url) {
  // git@github.com:owner/repo.git | https://github.com/owner/repo(.git) -> github.com/owner/repo
  let u = url.trim().replace(/\.git$/, '');
  let m = u.match(/^[\w.-]+@([^:]+):(.+)$/);
  if (m) return `${m[1]}/${m[2]}`.toLowerCase();
  m = u.match(/^[a-z+]+:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+)$/i);
  if (m) return `${m[1]}/${m[2]}`.toLowerCase();
  return null;
}

function remoteOf(gitDir) {
  if (!gitDir) return null;
  try {
    const cfg = fs.readFileSync(path.join(gitDir, 'config'), 'utf8');
    const sections = cfg.split(/^\[/m);
    const origin = sections.find((s) => /^remote "origin"\]/.test(s)) || sections.find((s) => /^remote "/.test(s));
    const m = origin && origin.match(/^\s*url\s*=\s*(.+)$/m);
    return m ? normalizeRemote(m[1]) : null;
  } catch { return null; }
}

function projectInfo(cwd) {
  if (!cwd) return { key: '(unknown)', name: '(unknown)' };
  if (cache.has(cwd)) return cache.get(cwd);
  const { root, gitDir } = gitRoot(cwd);
  const remote = remoteOf(gitDir);
  const info = remote
    ? { key: remote, name: remote.split('/').pop() }
    : { key: root, name: path.basename(root) || root };
  cache.set(cwd, info);
  return info;
}

module.exports = { projectInfo, normalizeRemote };
