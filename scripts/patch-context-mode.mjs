#!/usr/bin/env node
/**
 * Verify the installed context-mode v2 package against approved-files.json.
 * context-mode v2 runs in-process inside Pi with native process-group cleanup,
 * cancellation, and bounded pipe draining, so no upstream files are rewritten.
 * The CLI keeps --check, --apply, --restore, and --package-dir for existing hooks.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const approved = JSON.parse(
  fs.readFileSync(new URL('../pi/.pi/agent/patches/context-mode/approved-files.json', import.meta.url), 'utf8'),
);

export const VERSION = approved.version;
export const REVISION = approved.revision;
export const APPROVED_FILES = approved.files;
export const DEFAULT_PACKAGE = path.join(os.homedir(), '.pi/agent/npm/node_modules/context-mode');
export const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

function parseSha256Sums(root) {
  const sumsPath = path.join(root, 'SHA256SUMS');
  if (!fs.existsSync(sumsPath)) return null;
  const map = new Map();
  for (const line of fs.readFileSync(sumsPath, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^([0-9a-f]{64})\s+\*?(.+)$/);
    if (match) map.set(match[2], match[1]);
  }
  return map;
}

export function inspect(packageDir = DEFAULT_PACKAGE) {
  if (!fs.existsSync(packageDir)) {
    throw new Error(`context-mode package is missing at ${packageDir}`);
  }
  const root = fs.realpathSync(packageDir);
  const pkgPath = path.join(root, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    throw new Error(`context-mode package.json is missing at ${pkgPath}`);
  }
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  if (pkg.name !== 'context-mode') {
    throw new Error(`Expected package context-mode, found ${pkg.name}`);
  }
  if (pkg.version !== VERSION) {
    throw new Error(`Unsupported context-mode version ${pkg.version}; expected ${VERSION}`);
  }
  const sums = parseSha256Sums(root);
  const fileEntries = Object.entries(APPROVED_FILES);
  for (const [rel, expected] of fileEntries) {
    const candidate = path.resolve(root, rel);
    if (!fs.existsSync(candidate)) {
      throw new Error(`Missing reviewed file ${rel} in ${root}`);
    }
    const real = fs.realpathSync(candidate);
    if (!real.startsWith(root + path.sep)) {
      throw new Error(`Reviewed file escapes package root: ${rel}`);
    }
    const actual = sha(fs.readFileSync(real));
    if (actual !== expected) {
      throw new Error(`SHA-256 drift in ${rel}: expected ${expected}, got ${actual}`);
    }
    if (sums && sums.has(rel) && sums.get(rel) !== actual) {
      throw new Error(`Upstream SHA256SUMS mismatch for ${rel}`);
    }
  }
  return {
    version: pkg.version,
    revision: REVISION,
    state: 'verified',
    files: fileEntries.length,
    valid: true,
  };
}

export async function patch({ mode = 'check', packageDir = DEFAULT_PACKAGE } = {}) {
  const result = inspect(packageDir);
  if (mode === 'check') return result;
  if (mode === 'apply') {
    return {
      version: result.version,
      revision: result.revision,
      state: 'verified',
      unchanged: true,
      recovered: false,
    };
  }
  if (mode === 'restore') {
    return {
      version: result.version,
      revision: result.revision,
      state: 'verified',
      unchanged: true,
    };
  }
  throw new Error(`Unknown mode: ${mode}`);
}

export function parseArgs(args) {
  let mode = 'check';
  let packageDir = DEFAULT_PACKAGE;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--check') mode = 'check';
    else if (arg === '--apply') mode = 'apply';
    else if (arg === '--restore') mode = 'restore';
    else if (arg === '--package-dir' && args[i + 1]) packageDir = path.resolve(args[++i]);
    else if (arg === '--cache-dir' && args[i + 1]) i++;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return { mode, packageDir };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    const result = await patch(opts);
    console.log(JSON.stringify(result));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
