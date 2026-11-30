#!/usr/bin/env node
// Shared read-only check for the launcher and maintenance command.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
export const approved = JSON.parse(fs.readFileSync(new URL('./approved-files.json', import.meta.url), 'utf8'));
export const sha = value => crypto.createHash('sha256').update(value).digest('hex');
export function defaultPackage() {
  const root = path.join(os.homedir(), '.pi/agent/install');
  const version = fs.readFileSync(path.join(root, 'current-version'), 'utf8').trim();
  if (!/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/.test(version)) throw new Error('Invalid managed Pi version');
  return path.join(root, 'releases', version, 'node_modules/@earendil-works/pi-coding-agent');
}
export function readRegular(file, root) {
  if (root) {
    const relative = path.relative(root, file);
    if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('Patch target escapes package');
    for (let parent = path.dirname(file); parent !== root; parent = path.dirname(parent)) {
      if (fs.lstatSync(parent).isSymbolicLink()) throw new Error('Refusing linked patch directory: ' + parent);
    }
  }
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Refusing linked or non-file patch target: ' + file);
  return fs.readFileSync(file);
}
export function inspect(pkg, requirePatched = false) {
  pkg = fs.realpathSync(pkg);
  const metadata = JSON.parse(readRegular(path.join(pkg, 'package.json'), pkg));
  if (metadata.name !== '@earendil-works/pi-coding-agent' || metadata.version !== approved.version) {
    throw new Error('Unreviewed Pi version. Review the provider patch before starting this release.');
  }
  const files = Object.fromEntries(Object.entries(approved.files).map(([name, hashes]) => {
    const bytes = readRegular(path.join(pkg, name), pkg);
    const hash = sha(bytes);
    const state = hash === hashes.patched ? 'patched' : hash === hashes.original ? 'original' : 'drift';
    if (state === 'drift' || (requirePatched && state !== 'patched')) {
      throw new Error('Pi provider patch is missing or changed: ' + name + '. Run pi-providers-patch after review.');
    }
    return [name, { bytes, state, mode: fs.statSync(path.join(pkg, name)).mode & 0o777 }];
  }));
  return { pkg, files };
}
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 2 || args[0] !== '--package-dir')) throw new Error('Usage: check.mjs [--package-dir PATH]');
    inspect(args[1] ?? defaultPackage(), true);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
