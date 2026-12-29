'use strict';
// One entry point: scan this machine, optionally publish/merge via a sync dir,
// and build the dashboard dataset.

const { scan } = require('./parser');
const { build } = require('./aggregate');
const path = require('path');
const { makeSnapshot, writeSnapshot, readSnapshots, mergeSnapshots, unionSnapshot, readSnapshotFile, historyDir, safeFileName, deviceName } = require('./snapshot');

/**
 * opts: { roots?: string[], syncDir?: string, device?: string, useCache?: boolean,
 *         noLocal?: boolean,   // only merge the snapshots already in syncDir; never write
 *         historyDir?: string  // where this device's accumulated history lives (default ~/.local/share/cc-token-dash)
 * }
 */
async function loadDataset(opts = {}) {
  if (opts.noLocal) {
    if (!opts.syncDir) throw new Error('noLocal needs a syncDir');
    const merged = mergeSnapshots(readSnapshots(opts.syncDir));
    return build(merged, { roots: [], files: 0, device: null, syncDir: opts.syncDir, snapshotFile: null, devices: merged.devices });
  }
  const device = deviceName(opts.device);
  const local = await scan({ roots: opts.roots, useCache: opts.useCache });
  // Add to this device's saved history so usage survives Claude Code's transcript cleanup.
  const hdir = opts.historyDir || historyDir();
  const hfile = path.join(hdir, safeFileName(device));
  let prev = readSnapshotFile(hfile);
  if (!prev && opts.syncDir) prev = readSnapshotFile(path.join(opts.syncDir, safeFileName(device)));
  const mine = unionSnapshot(prev, makeSnapshot(local, device));
  try { writeSnapshot(hdir, mine); } catch { /* read-only home: keep going without history */ }
  let snaps = [mine];
  let wrote = null;
  if (opts.syncDir) {
    wrote = writeSnapshot(opts.syncDir, mine);
    const others = readSnapshots(opts.syncDir).filter((s) => s.device !== device);
    snaps = [mine, ...others];
  }
  const merged = mergeSnapshots(snaps);
  return build(merged, {
    roots: local.roots,
    files: local.fileCount,
    device,
    syncDir: opts.syncDir || null,
    snapshotFile: wrote,
    devices: merged.devices,
  });
}

module.exports = { loadDataset };
