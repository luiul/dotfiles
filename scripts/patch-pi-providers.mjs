#!/usr/bin/env node
// Explicit maintenance only. Normal startup checks hashes and never edits package files.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { approved, defaultPackage, inspect, readRegular, sha } from '../pi/.pi/agent/patches/provider-allowlist/check.mjs';
import { replacements, transform, launcherAnchor, launcherGuard } from '../pi/.pi/agent/patches/provider-allowlist/transforms.mjs';

function atomic(file, bytes, mode) {
  const temp = file + '.providers-' + process.pid;
  let owned = false;
  try {
    const fd = fs.openSync(temp, 'wx', mode);
    owned = true;
    try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(temp, file);
    owned = false;
  } finally {
    if (owned) fs.unlinkSync(temp);
  }
}
export function installerLock(pkg) {
  const root = path.resolve(pkg, '../../../../..');
  if (path.join(root, 'releases', approved.version, 'node_modules/@earendil-works/pi-coding-agent') !== pkg) return () => {};
  // Use the installer's own lock implementation, not a separate lock convention.
  const require = createRequire(path.join(pkg, 'package.json'));
  return require('proper-lockfile').lockSync(path.join(root, 'update'), { realpath: false });
}
export function patch({ pkg = defaultPackage(), launcher, mode = 'check' } = {}) {
  if (!['check', 'apply', 'restore'].includes(mode)) throw new Error('Unknown patch mode');
  const initial = inspect(pkg, mode === 'check');
  if (mode === 'check') {
    if (launcher && sha(readRegular(launcher)) !== approved.launcher.patched) throw new Error('Pi launcher guard is missing or changed');
    return 'patched';
  }
  // Never steal a lock. A killed maintenance process needs inspection before recovery.
  const lock = path.join(initial.pkg, '.provider-patch-lock');
  fs.mkdirSync(lock, { mode: 0o700 });
  const changed = [];
  let releaseInstaller;
  try {
    releaseInstaller = installerLock(initial.pkg);
    const state = inspect(initial.pkg);
    const updates = [];
    for (const [name, file] of Object.entries(state.files)) {
      const target = mode === 'apply' ? 'patched' : 'original';
      if (file.state === target) continue;
      const bytes = Buffer.from(transform(file.bytes.toString('utf8'), replacements[name], mode === 'restore'));
      if (sha(bytes) !== approved.files[name][target]) throw new Error('Unreviewed transformed bytes: ' + name);
      // Check all source and bundle outputs before replacing any file.
      execFileSync(process.execPath, ['--input-type=module', '--check'], { input: bytes, timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] });
      updates.push({ file: path.join(state.pkg, name), root: state.pkg, before: file.bytes, bytes, mode: file.mode });
    }
    if (launcher) {
      launcher = path.resolve(launcher);
      const before = readRegular(launcher), hash = sha(before);
      const target = mode === 'apply' ? 'patched' : 'original';
      if (![approved.launcher.original, approved.launcher.patched].includes(hash)) throw new Error('Unreviewed Pi launcher');
      if (hash !== approved.launcher[target]) {
        const bytes = Buffer.from(transform(before.toString('utf8'), [[launcherAnchor, launcherGuard]], mode === 'restore'));
        if (sha(bytes) !== approved.launcher[target]) throw new Error('Unreviewed launcher output');
        execFileSync('/bin/sh', ['-n'], { input: bytes, timeout: 10000, stdio: ['pipe', 'pipe', 'pipe'] });
        updates.push({ file: launcher, before, bytes, mode: fs.statSync(launcher).mode & 0o777 });
      }
    }
    for (const update of updates) {
      if (!readRegular(update.file, update.root).equals(update.before)) throw new Error('Patch input changed concurrently');
    }
    // The guard is installed last. Interrupted writes are recognizable by approved per-file hashes.
    for (const update of updates) {
      // Editors do not share the maintenance locks. Recheck each target at the write boundary.
      if (!readRegular(update.file, update.root).equals(update.before)) throw new Error('Patch input changed concurrently');
      atomic(update.file, update.bytes, update.mode);
      changed.push(update);
    }
    inspect(state.pkg, mode === 'apply');
    return mode === 'apply' ? 'patched' : 'original';
  } catch (error) {
    for (const update of changed.reverse()) {
      if (!readRegular(update.file, update.root).equals(update.bytes)) throw new Error('Concurrent patch change; manual recovery needed', { cause: error });
      atomic(update.file, update.before, update.mode);
    }
    throw error;
  } finally {
    try { releaseInstaller?.(); } finally { fs.rmdirSync(lock); }
  }
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    let mode = 'check', pkg, launcher = path.join(os.homedir(), '.pi/agent/bin/pi');
    const args = process.argv.slice(2);
    for (let i = 0; i < args.length; i++) {
      if (['--check', '--apply', '--restore'].includes(args[i])) mode = args[i].slice(2);
      else if (args[i] === '--package-dir' && args[i + 1]) pkg = args[++i];
      else if (args[i] === '--launcher' && args[i + 1]) launcher = args[++i];
      else throw new Error('Usage: patch-pi-providers.mjs [--check|--apply|--restore] [--package-dir PATH] [--launcher PATH]');
    }
    console.log('Pi provider policy: ' + patch({ pkg, launcher, mode }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
