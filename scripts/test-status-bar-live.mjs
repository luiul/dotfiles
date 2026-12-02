#!/usr/bin/env node
/** Real Pi footer checks. No network, global config changes, or system clipboard writes.
 * Run after the candidate is ready: node scripts/test-status-bar-live.mjs
 * SB_LIVE_PI_CLI and SB_LIVE_CANDIDATE accept absolute file paths.
 * SB_LIVE_PROVIDER defaults to an isolated ai-model-router fixture (sb-live also works).
 * SB_LIVE_REPORT optionally writes the results to an absolute path.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { RexTestDriver } from './rex-test-driver.mjs';

assert(!process.versions.bun, 'Run this live harness with Node, not Bun');
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const candidate = process.env.SB_LIVE_CANDIDATE ?? join(repo, 'pi/.pi/agent/extensions/status-bar.ts');
const fixture = join(repo, 'scripts/fixtures/status-bar-live.ts');
const preload = join(repo, 'scripts/fixtures/status-bar-clipboard.cjs');
const install = join(homedir(), '.pi/agent/install');
// The release marker remains usable when the managed current link is broken.
const release = process.env.SB_LIVE_PI_CLI ? null : readFileSync(join(install, 'current-version'), 'utf8').trim();
const cli = process.env.SB_LIVE_PI_CLI ?? join(install, 'releases', release, 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js');
const provider = process.env.SB_LIVE_PROVIDER ?? 'ai-model-router';
assert(['ai-model-router', 'sb-live'].includes(provider), 'Use only an isolated fixture provider');
for (const path of [candidate, fixture, preload, cli]) assert(existsSync(path), `Missing ${path}`);
const { visibleWidth } = await import(pathToFileURL(join(dirname(dirname(cli)), '../pi-tui/dist/index.js')).href);
const root = mkdtempSync(join(tmpdir(), 'sb-live-'));
const startedAt = Date.now();
const deadline = startedAt + 8 * 60_000;
let driver;
const owned = new Map();
const pids = new Set();
const hashes = new Map([candidate, fixture, preload].map((file) => [file, digest(file)]));
const report = { cli, candidate, provider, backend: 'RexTestDriver',
  timingBaseline: 'Direct create starts Pi once. It replaces the sleep, remain-on-exit and respawn sequence, so elapsed time is not comparable to the old tmux baseline.',
  checks: [], failures: [], screens: [], sources: Object.fromEntries(hashes) };
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
let sequence = 0;
function digest(file) { return createHash('sha256').update(readFileSync(file)).digest('hex'); }
function run(binary, args, optional = false) {
  try { return execFileSync(binary, args, { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { if (optional) return ''; throw new Error(`${binary} ${args.join(' ')}: ${error.stderr ?? error.message}`); }
}
const [checkoutRoot, commonGit, ownGit] = run('git', ['-C', repo, 'rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir', '--git-dir']).trimEnd().split('\n');
const repository = commonGit.split('/').at(-1) === '.git' ? dirname(commonGit).split('/').at(-1) : checkoutRoot.split('/').at(-1);
const worktree = commonGit === ownGit ? 'main' : checkoutRoot.split('/').at(-1) === repository ? dirname(checkoutRoot).split('/').at(-1) : checkoutRoot.split('/').at(-1);
const branch = run('git', ['-C', repo, 'branch', '--show-current']).trim();
function events(host) {
  if (!existsSync(host.events)) return [];
  // Ignore an incomplete final write, never discard earlier events.
  const text = readFileSync(host.events, 'utf8');
  return text.slice(0, text.lastIndexOf('\n') + 1).split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
function capture(host) { return driver.capture(host).replaceAll('\r\n', '\n'); }
function assertIdentityStyles(host, modelName = 'GPT-6.1 Sol') {
  // Rex VT capture is a linear styled redraw, not the original output stream.
  // Normalize its CRLF separators before indexing cells. Preserve every SGR.
  const raw = driver.capture(host, { format: 'vt', history: true }).replaceAll('\r\n', '\n');
  const cells = [];
  let bold = false, color = 'default';
  for (const match of raw.matchAll(/\x1b\[([0-9;]*)m|([^\x1b])/g)) {
    if (match[1] !== undefined) {
      const codes = (match[1] || '0').split(';').map(Number);
      for (let i = 0; i < codes.length; i++) {
        const code = codes[i];
        if (code === 0) { bold = false; color = 'default'; }
        else if (code === 1) bold = true;
        else if (code === 22) bold = false;
        else if (code === 39) color = 'default';
        else if (code >= 30 && code <= 37 || code >= 90 && code <= 97) color = String(code);
        else if (code === 38 && [2, 5].includes(codes[i + 1])) {
          const count = codes[i + 1] === 2 ? 4 : 2;
          color = codes.slice(i + 1, i + 1 + count).join(';'); i += count;
        }
      }
    } else cells.push({ text: match[2], color, bold });
  }
  const rawText = cells.map(c => c.text).join('');
  const lines = rawText.split('\n');
  const sessionRow = lines.findLastIndex(line => line.includes(current(host).uuid));
  const firstRow = Math.max(0, sessionRow - (host.width >= 80 ? 2 : 3));
  const start = lines.slice(0, firstRow).reduce((n, line) => n + line.length + 1, 0);
  const end = start + lines.slice(firstRow, sessionRow + 1).reduce((n, line) => n + line.length + 1, 0);
  const footerCells = cells.slice(start, end);
  const text = footerCells.map(c => c.text).join('');
  const segment = (value) => {
    const at = text.lastIndexOf(value);
    assert(at >= 0, `Missing styled ${value}: ${text}`);
    return footerCells.slice(at, at + value.length);
  };
  const model = segment(modelName), tag = segment(`[${provider}]`);
  assert(model.every(c => c.bold && c.color === model[0].color), 'Model must be uniformly bold');
  assert(tag.every(c => !c.bold && c.color === tag[0].color), 'Provider must not inherit model bold');
  assert.notEqual(model[0].color, tag[0].color, 'Model accent must differ from muted provider');
  const project = segment(host.cwd === repo ? repository : host.cwd.split('/').at(-1));
  assert(project.every(c => c.bold && c.color === project[0].color), 'Location must be uniformly bold');
  assert.notEqual(project[0].color, model[0].color, 'Location and model must use distinct colors');
  const uuid = segment(current(host).uuid);
  assert(uuid.every(c => !c.bold && c.color === tag[0].color), 'UUID must share muted provider role');
  const amount = text.match(/\$\d+\.\d{3}/)?.[0];
  assert(amount, 'Footer cost missing');
  const cost = segment(amount);
  assert(cost.every(c => c.bold && c.color === project[0].color), 'Cost must be bold neutral text, not dim');
  check(`${host.mode}: ${host.width}-column real footer preserves prominent model/cost and quiet provider/UUID styles`);
  return { model: model[0].color, provider: tag[0].color, project: project[0].color };
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
function hostErrors(host, text) {
  assert(!/Extension error|Extension ".*" error:|Failed to load extension|Unhandled|uncaughtException|TypeError:|Error in render|exceeds terminal width/i.test(text), `Host error:\n${text}`);
  const list = events(host);
  for (const event of list) if (Number.isInteger(event.pid)) pids.add(event.pid);
  assert(!list.some((event) => ['fixture-error', 'clipboard-blocked'].includes(event.type)), JSON.stringify(list));
  return list;
}
async function wait(host, predicate, description, ms = 35_000) {
  const until = Math.min(Date.now() + ms, deadline);
  let last = '';
  while (Date.now() < until) {
    last = capture(host);
    const list = hostErrors(host, last);
    host.pid ??= driver.pid(host);
    if (host.pid) pids.add(host.pid);
    assert(!driver.process(host).last_exit, `Pi host exited:\n${last}`);
    if (predicate(last, list)) return last;
    await sleep(100);
  }
  throw new Error(`Timed out: ${description}\n${last}\nEvents: ${JSON.stringify(events(host))}`);
}
function key(host, name) { driver.key(host, name); }
async function command(host, text) {
  key(host, 'ctrl+u');
  driver.text(host, text);
  key(host, 'enter');
  await sleep(120);
}
function current(host) {
  return events(host).filter((event) => ['ready', 'settled', 'snapshot', 'model'].includes(event.type)).at(-1);
}
async function snapshot(host) {
  const count = events(host).filter((e) => e.type === 'snapshot').length;
  await command(host, '/sb-live-snapshot');
  await wait(host, (_screen, list) => list.filter((e) => e.type === 'snapshot').length > count, 'snapshot fence');
  return current(host);
}
function check(name, details) { report.checks.push({ name, ...(details ? { details } : {}) }); console.log(`PASS ${name}`); }
async function scenario(name, fn) {
  try { await fn(); }
  catch (error) { report.failures.push({ name, error: String(error).slice(0, 6000) }); console.error(`FAIL ${name}: ${error.message}`); }
}
function seed(area, cwd, { unknown = false, accounting = false } = {}) {
  const timestamp = new Date().toISOString();
  const uuid = randomUUID();
  const usage = { input: 30000, output: 1000, cacheRead: 40000, cacheWrite: 0, totalTokens: 71000,
    cost: { input: 0.03, output: 0.002, cacheRead: 0.004, cacheWrite: 0, total: 0.036 } };
  const records = [
    { type: 'session', version: 3, id: uuid, timestamp, cwd },
    { type: 'model_change', id: 'm0000001', parentId: null, timestamp, provider, modelId: 'fixture' },
    { type: 'message', id: 'u0000001', parentId: 'm0000001', timestamp,
      message: { role: 'user', content: [{ type: 'text', text: 'SB_SEEDED' }], timestamp: Date.now() } },
    { type: 'message', id: 'a0000001', parentId: 'u0000001', timestamp,
      message: { role: 'assistant', api: 'sb-live-stream', provider, model: 'fixture', timestamp: Date.now(),
        content: [{ type: 'text', text: 'SB_SEED_DONE' }], stopReason: 'stop', usage } },
  ];
  if (accounting) {
    const paid = { ...usage, cost: { ...usage.cost, total: 0.1 } };
    // An abandoned sibling is persisted but must not enter SELECTED branch totals.
    records.push({ ...records[3], id: 'abandoned', parentId: 'u0000001', message: { ...records[3].message,
      usage: { ...paid, cost: { ...paid.cost, total: 9 } } } });
    // Place the compaction before the paid real response so context remains known.
    records.splice(3, 0, { type: 'compaction', id: 'paid-compact', parentId: 'u0000001', timestamp,
      summary: 'Paid fixture summary', firstKeptEntryId: 'u0000001', tokensBefore: 71000, usage: paid });
    records.find(r => r.id === 'a0000001').parentId = 'paid-compact';
    records.push(
      { type: 'usage', id: 'warm', parentId: 'a0000001', timestamp, kind: 'cache_warm', provider, model: 'fixture', usage: paid },
      { type: 'message', id: 'nested', parentId: 'warm', timestamp, message: { role: 'toolResult', toolCallId: 'fixture-tool', toolName: 'fixture',
        content: [{ type: 'text', text: 'Paid nested result' }], isError: false, timestamp: Date.now(), usage: paid } },
      { type: 'branch_summary', id: 'paid-branch', parentId: 'nested', timestamp, fromId: 'abandoned', summary: 'Paid branch summary', usage: paid },
    );
  }
  if (unknown) records.push({ type: 'compaction', id: 'c0000001', parentId: 'a0000001', timestamp,
    summary: 'Fixture summary', firstKeptEntryId: 'c0000001', tokensBefore: 71000 });
  const file = join(area, 'sessions', `seed_${uuid}.jsonl`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, records.map((record) => JSON.stringify(record)).join('\n') + '\n');
  return { file, uuid };
}
async function start(mode, { cwd = repo, width = 160, seeded = true, unknown = false, compact = true, accounting = false } = {}) {
  assert(Date.now() < deadline - 35_000, 'Suite deadline reached');
  const area = join(root, `host-${++sequence}`);
  const home = join(area, 'home');
  const config = join(home, '.pi/agent');
  mkdirSync(config, { recursive: true });
  const settings = { quietStartup: true, theme: 'dark', defaultProvider: provider, defaultModel: 'fixture',
    compaction: { enabled: compact, reserveTokens: 16384 }, retry: { enabled: false }, cacheWarming: 'off',
    enableInstallTelemetry: false, enableAnalytics: false, fullscreenCopyOnSelect: false };
  if (accounting) settings.compaction.modelOverrides = { [`${provider}/fixture`]: { reserveTokens: 0 }, [`${provider}/alternate`]: { reserveTokens: 32000 } };
  writeFileSync(join(config, 'settings.json'), JSON.stringify(settings));
  const initial = seeded ? seed(area, cwd, { unknown, accounting }) : undefined;
  const host = { name: `ag-sb-${process.pid}-${sequence}`, mode, width, cwd, area,
    events: join(area, 'events.jsonl'), log: join(area, 'ansi.log'), pid: undefined, initial };
  const env = { HOME: home, PATH: process.env.PATH, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8',
    PI_CODING_AGENT_DIR: config, PI_SKIP_VERSION_CHECK: '1', PI_OFFLINE: '1', PI_TRUE_COLOR: '1', PI_IMAGE_PROTOCOL: 'none',
    PI_TUI_WRITE_LOG: host.log, SB_LIVE_EVENTS: host.events, SB_LIVE_PROVIDER: provider,
    NODE_OPTIONS: `--require ${JSON.stringify(preload)}` };
  // The driver launches with env -i, dropping credentials, SSH and clipboard markers.
  // The preload also blocks OSC 52 and the real native clipboard.
  const args = [process.execPath, cli, '--offline', '--no-extensions', '--no-skills', '--no-prompt-templates',
    '--no-context-files', '--no-approve', '--no-mcp', '--no-themes', '--no-tools', '--thinking', 'high',
    '--provider', provider, '--model', 'fixture', '--tui-mode', mode, '--use-theme', 'dark',
    '--session-dir', join(area, 'sessions'), '-e', fixture, '-e', candidate,
    ...(initial ? ['--session', initial.file] : [])];
  // Direct create replaces the placeholder and respawn. It changes startup timing.
  Object.assign(host, driver.create({ name: host.name, command: args, cwd, env, columns: width, rows: 32 }));
  owned.set(host.name, host);
  try {
    // The driver records the exec target, not Rex's outer login child.
    host.pid = driver.pid(host);
    if (host.pid) pids.add(host.pid);
    await wait(host, (text, list) => list.some((e) => e.type === 'ready') && /\bsession\b/.test(text) && (cwd !== repo || (width < 80 ? /\bworktree\s+\S/.test(text) : text.includes(`worktree ${worktree}`))), 'first custom footer paint');
    const list = events(host);
    const ready = list.find((e) => e.type === 'ready');
    assert.equal(ready.pid, host.pid, 'Rex target PID must be the actual Pi host');
    assert.equal(ready.mode, 'tui');
    assert.equal(ready.provider, provider);
    assert.equal(ready.cwd, cwd);
    assert(list.some((e) => e.type === 'clipboard-preload') && list.some((e) => e.type === 'clipboard-safe'));
    assert.deepEqual([...ready.commands].sort(), ['sb-live-model', 'sb-live-snapshot', 'sb-live-theme', 'session-ref', 'statusbar'].sort(), 'Inherited extension commands');
    if (initial) assert.equal(ready.uuid, initial.uuid);
    return host;
  } catch (error) { await stop(host); throw error; }
}
async function stop(host) {
  if (!owned.has(host.name)) return;
  host.pid ??= driver.pid(host);
  if (host.pid) pids.add(host.pid);
  // An exited retained terminal needs no input. Always close its owned session.
  if (!driver.process(host).last_exit) {
    key(host, 'escape');
    key(host, 'ctrl+u');
    key(host, 'ctrl+d');
    const until = Date.now() + 2500;
    while (host.pid && alive(host.pid) && Date.now() < until) await sleep(100);
  }
  driver.close(host);
  owned.delete(host.name);
  // The driver's final stop owns identity-checked termination of survivors.
}
function footer(text, width) {
  const rows = text.split('\n').map((line) => line.trimEnd());
  const last = rows.findLastIndex((line) => /^\s*session(?:\s|$)/i.test(line) || (width < 44 && /^[0-9a-f]{8}-[0-9a-f-]{27}(?:\s|$)/i.test(line)));
  assert(last >= 0, `Missing session row:\n${text}`);
  const count = width >= 80 ? 3 : 4;
  const lines = rows.slice(last - count + 1, last + 1);
  assert.equal(lines.length, count);
  assert(lines.every((line) => line.trim()), `Footer has blank or missing rows:\n${lines.join('\n')}`);
  assert(rows.slice(last + 1).every((line) => !line.trim()), `Session row is not the final painted row:\n${text}`);
  for (const line of lines) assert(visibleWidth(line) <= width, `Footer wraps at ${width}: ${line}`);
  return lines;
}
// Footer rows omit trailing spaces. A painted right group must end at width.
// Use display columns rather than string offsets so wide glyphs cannot hide overlap.
function assertGroups(line, width, marker, row, groups) {
  const match = line.match(marker);
  assert(match, `Missing right group on row ${row} at ${width}: ${line}`);
  const prefix = line.slice(0, match.index);
  const left = prefix.trimEnd();
  const right = line.slice(match.index);
  const leftColumns = visibleWidth(left);
  const rightColumn = visibleWidth(prefix);
  const rightColumns = visibleWidth(right);
  const gap = rightColumn - leftColumns;
  assert(leftColumns > 0, `Missing left group on row ${row}: ${line}`);
  assert(!/^\s/.test(left), `Left group is not anchored at column 0 on row ${row}: ${line}`);
  assert(gap >= 2, `Groups overlap or lack a two-column gap on row ${row}: ${line}`);
  assert.equal(rightColumn, width - rightColumns, `Right group starts at the wrong column on row ${row}: ${line}`);
  assert.equal(visibleWidth(line), width, `Right group does not end at column ${width} on row ${row}: ${line}`);
  groups.push({ row, leftColumns, rightColumn, rightColumns, gap });
  return { left, right };
}
function assertFooter(host, text, { working = false, context = 'known', identity = true, compact = true } = {}) {
  const lines = footer(text, host.width);
  const full = lines.join('\n');
  const state = current(host);
  const groups = [];
  // Preserve the exact capture even when a column assertion fails.
  report.screens.push({ mode: host.mode, width: host.width, context, working, rows: lines, groups });
  const wide = host.width >= 80;
  const contextRow = wide ? 1 : 2;
  const sessionRow = lines.length - 1;
  const timer = /\bworking\s+\d+(?:s|m|h|d)/;
  const git = /\b(?:changed|ahead|behind)\s+\d+\b/;
  const traffic = /\b(?:in|out|cache)\s+\d/;
  const metrics = /\$\d+\.\d+|\bhit\s+\d+%|\b(?:in|out|cache)\s+\d/;
  for (const [index, line] of lines.entries()) {
    assert(!/^\s/.test(line), `Footer row ${index + 1} is not left-anchored at ${host.width}: ${line}`);
    if (index !== 0) assert(!git.test(line) && !timer.test(line), `Git or timer is not on row 1: ${line}`);
    if (index !== 1) assert(!/GPT-6\.1 Sol|\[(?:ai-model-router|sb-live)\]|\bthinking\b/.test(line), `Model, provider or thinking is not on row 2: ${line}`);
    if (index !== contextRow) assert(!/\bcontext\b|until compact|auto compact off|[█░▏]/.test(line), `Context is on the wrong row: ${line}`);
    if (index !== sessionRow) assert(!line.includes(state.uuid) && !/\bhit\s+\d+%/.test(line), `UUID or cache hit is not on the final row: ${line}`);
    if (index !== 0) assert(!/\$\d+\.\d+/.test(line) && !traffic.test(line), `Cost or traffic is not on row 1: ${line}`);
  }
  if (host.width >= 44) {
    assert(lines[sessionRow].startsWith(`session ${state.uuid}`), `Full session UUID is not at column 0 at ${host.width}: ${lines[sessionRow]}`);
  } else if (host.width >= 36) {
    assert(lines[sessionRow].startsWith(state.uuid), '36-column UUID must remain complete at column 0');
  }
  if (host.width >= 60) {
    assert(lines[1].startsWith(`GPT-6.1 Sol [${provider}]`), `Model and immediate bracketed provider are not at column 0:\n${full}`);
  }
  if (identity) {
    assert(lines[0].startsWith(repository), `Repository identity is not at column 0:\n${full}`);
    if (host.width >= 100) {
      // Identity may truncate before right-side state. Require exact values at ample widths.
      assert(lines[0].includes('worktree '), `Worktree identity missing:\n${full}`);
      if (host.width >= 160) {
        assert(lines[0].includes(`worktree ${worktree}`), `Wrong worktree identity:\n${full}`);
        assert(!branch || lines[0].includes(`branch ${branch}`), `Wrong branch identity:\n${full}`);
      }
    }
  } else assert(lines[0].startsWith(host.cwd.split('/').at(-1)), `Cwd fallback is not at column 0:\n${full}`);
  if (git.test(lines[0]) || timer.test(lines[0]) || /\$\d+\.\d+/.test(lines[0])) {
    const { left, right } = assertGroups(lines[0], host.width, /\$\d+\.\d+/, 1, groups);
    assert(!/\b(?:worktree|branch|dir)\b/.test(right), `Checkout identity leaked into the right group: ${right}`);
    if (working) assert(timer.test(right) && !timer.test(left), `Working timer is not in the right group: ${lines[0]}`);
  }
  if (host.width >= 60) {
    const row = lines[contextRow];
    if (context === 'known') {
      assert(/\bcontext\b/.test(row), `Context missing:\n${full}`);
      assert(!/context (unknown|unavailable)/.test(row), `Known context lost:\n${full}`);
      assert(row.includes(compact ? 'until compact' : 'auto compact off'), `Compaction explanation missing:\n${full}`);
    } else assert(row.includes(`context ${context}`), `Context state missing:\n${full}`);
    if (wide) {
      const { left, right } = assertGroups(row, host.width, /\bcontext\b|until compact|auto compact off/, 2, groups);
      assert(left.startsWith(`GPT-6.1 Sol [${provider}]`), `Model is not in the left group: ${left}`);
      assert(!/\bthinking\b/.test(right), `Thinking leaked into the context group: ${right}`);
      if (host.width >= 100) assert(/\bthinking high\b/.test(left), `Thinking reservation missing from the model left group: ${left}`);
      if (host.width < 140) assert(!/\d+%|[█░▏]/.test(right), `Context details appeared below 140 columns: ${right}`);
      else if (context === 'known') assert(/\d+%/.test(right) && /\[[█░▏]+\]/.test(right), `Ample context group lost its percentage or bar: ${right}`);
    } else {
      assert(/^context\b/.test(row), `Narrow context is not at column 0: ${row}`);
      if (/until compact|auto compact off/.test(row)) assertGroups(row, host.width, /until compact|auto compact off/, 3, groups);
      assert(/\bthinking high\b/.test(lines[1]), `Thinking missing from the narrow model right group: ${lines[1]}`);
      const modelGroups = assertGroups(lines[1], host.width, /\bthinking\b/, 2, groups);
      assert.equal(modelGroups.right, 'thinking high', 'Narrow thinking must end the model row');
    }
  }
  if (host.width < 140) assert(!traffic.test(full), `Traffic details appeared below 140 columns:\n${full}`);
  if (metrics.test(lines[sessionRow])) {
    const { left, right } = assertGroups(lines[sessionRow], host.width, metrics, sessionRow + 1, groups);
    assert(left.includes(state.uuid), `UUID is not in the left group: ${left}`);
    assert(!/\bname\b/.test(right), `Session name leaked into the right group: ${right}`);
  }
  assert(/\$\d+\.\d+/.test(lines[0]), `Checkout right group lost cost:\n${full}`);
  if (wide && host.initial && context !== 'unavailable') assert(/\bhit\s+\d+%/.test(lines[sessionRow]), `Session right group lost cache hit rate:\n${full}`);
  assert.equal(timer.test(lines[0]), working, `Working timer state is wrong on row 1:\n${full}`);
  assert(!/\b(?:last|elapsed)\s+\d+(?:s|m|h|d)/.test(full), `Settled elapsed time leaked:\n${full}`);
  return lines;
}
async function resize(host, width, options) {
  host.width = width;
  driver.resize(host, width, 32);
  // A complete repaint can follow the first width signal. Require two matching captures.
  let previous = '';
  const text = await wait(host, (screen) => {
    let lines;
    try { lines = footer(screen, width); } catch { previous = ''; return false; }
    // A stale four-row capture can look like three rows after enlargement.
    // Fence on row positions before treating repeated captures as a repaint.
    const project = host.cwd === repo ? repository : host.cwd.split('/').at(-1);
    if (!lines[0].startsWith(project) || !lines[1].startsWith('GPT-6.1 Sol') ||
      !lines.at(-1).startsWith(width >= 44 ? `session ${current(host).uuid}` : current(host).uuid) ||
      (width >= 80 && !/\bcontext\b/.test(lines[1]))) {
      previous = '';
      return false;
    }
    const now = lines.join('\n');
    const stable = now === previous;
    previous = now;
    return stable;
  }, `${width}-column footer`);
  assertFooter(host, text, options);
  if (width >= 60) assertIdentityStyles(host);
  check(`${host.mode}: ${width}-column footer fits with ${width >= 80 ? 3 : 4} rows`);
}
async function copy(host, expected) {
  const before = events(host).filter((e) => e.type === 'clipboard').length;
  await command(host, '/session-ref');
  await snapshot(host);
  const copies = events(host).filter((e) => e.type === 'clipboard');
  assert.equal(copies.length, before + (expected ? 1 : 0), 'Unexpected clipboard write count');
  if (!expected) return;
  const text = copies.at(-1).text;
  const state = current(host);
  assert(state.persisted && existsSync(state.session), 'Clipboard reference must use a real persisted file');
  for (const value of [state.uuid, state.session, state.cwd, state.leaf]) assert(text.includes(value), `Copied reference missing ${value}:\n${text}`);
  assert(text.includes(`Current branch leaf: ${state.leaf}`), `Reference must pin the captured branch leaf:\n${text}`);
  const records = readFileSync(state.session, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(records[0].id, state.uuid);
  const entries = new Map(records.slice(1).map((entry) => [entry.id, entry]));
  const visited = new Set();
  for (let leaf = state.leaf; leaf !== null; leaf = entries.get(leaf).parentId) {
    assert(entries.has(leaf) && !visited.has(leaf), `Captured leaf has a broken parentId chain: ${leaf}`);
    visited.add(leaf);
  }
  assert(visited.size > 0, 'Copied reference has no captured branch');
  assert(/read[ -]only|Read the transcript without changing it/i.test(text), `Reference must prohibit transcript writes:\n${text}`);
  assert(/Do not resume this session/.test(text), `Reference must prohibit resume:\n${text}`);
  assert(!/\bpi\s+(?:--session|--resume|--continue|-r|-c)\b/i.test(text), `Reference contains resume command:\n${text}`);
  assert(!events(host).some((e) => e.type === 'clipboard-blocked'), 'Unsafe clipboard route attempted');
  check(`${host.mode}: actual /session-ref copied a persisted read-only reference to the fake native backend`);
}
async function lifecycle(mode) {
  const host = await start(mode);
  try {
    const first = capture(host);
    const startupRows = assertFooter(host, first)[0];
    assertIdentityStyles(host);
    await command(host, '/sb-live-snapshot statuses');
    await wait(host, screen => footer(screen, host.width)[2].includes('MCP 2/2'), 'extension statuses painted');
    const statusRows = footer(capture(host), host.width);
    assert(statusRows[2].includes('blackhole') && statusRows[2].includes('hit 57%'), 'Third row retains extension status and hit rate');
    assert(!/\$|\bin\s+\d|\bout\s+\d|\bcache\s+\d/.test(statusRows[2]), 'Third row must not repeat cost or traffic');
    assert(statusRows[0].includes('$0.036'), 'Extension statuses must not hide cost');
    check(`${mode}: realistic MCP/memory statuses stay on row 3 without cost or traffic clutter`);
    await command(host, '/sb-live-snapshot clear-statuses');
    await wait(host, screen => !footer(screen, host.width)[2].includes('MCP 2/2'), 'extension statuses cleared');
    for (const value of ['in 30k', 'out 1.0k', 'cache 40k', '$0.036']) {
      assert(startupRows.includes(value), `Seeded usage or cost missing from footer: ${value}\n${startupRows}`);
    }
    assert(current(host).usage?.tokens > 70000, 'Seed usage did not reach the real context accountant');
    check(`${mode}: startup paints model, provider, repository, worktree, branch, context and full UUID`);
    await copy(host, true);
    const savedFile = current(host).session;
    const unavailableFile = `${savedFile}.unavailable`;
    renameSync(savedFile, unavailableFile);
    try {
      await copy(host, false);
      assert.equal(current(host).persisted, false);
      if (mode === 'regular') assert(capture(host).includes('No saved transcript is available for this session.'), 'Missing saved transcript warning');
      check(`${mode}: /session-ref refuses a file that no longer exists`);
    } finally { renameSync(unavailableFile, savedFile); }
    for (const width of [140, 139, 100, 80, 79, 60, 44, 36, 160]) await resize(host, width);
    for (const width of [160, 140, 100, 80, 79]) {
      if (host.width !== width) await resize(host, width);
      const settledCount = events(host).filter((e) => e.type === 'settled').length;
      const responseCount = events(host).filter((e) => e.type === 'response-start').length;
      await command(host, 'SB_LIVE_TURN');
      const active = await wait(host, (screen, list) => list.filter((e) => e.type === 'response-start').length > responseCount && /working\s+\d+s/.test(screen), 'active timer', 4000);
      assertFooter(host, active, { working: true });
      check(`${mode}: ${width}-column active footer keeps the timer on row 1 with separated, anchored groups`);
      await wait(host, (_screen, list) => list.filter((e) => e.type === 'settled').length > settledCount, 'deterministic turn settles');
      const settled = await wait(host, (screen) => !/working\s+\d+(?:s|m|h|d)/.test(footer(screen, host.width).join('\n')), 'settled timer disappears');
      assertFooter(host, settled);
    }
    await resize(host, 160);
    const darkColors = assertIdentityStyles(host);
    await command(host, '/sb-live-model alternate');
    await wait(host, (screen) => footer(screen, host.width)[1].startsWith('Kimi K3 Preview'), 'distinct model footer identity');
    assertIdentityStyles(host, 'Kimi K3 Preview');
    assert(!footer(capture(host), host.width)[1].includes('GPT-6.1 Sol'), 'Previous model identity survived switch');
    await command(host, '/sb-live-theme light');
    await wait(host, (screen, list) => list.some(e => e.type === 'theme' && e.theme === 'light') && footer(screen, host.width)[1].startsWith('Kimi K3 Preview'), 'light theme repaint');
    const lightColors = assertIdentityStyles(host, 'Kimi K3 Preview');
    assert.notDeepEqual(lightColors, darkColors, 'Theme switch retained dark footer colors');
    await command(host, '/sb-live-theme dark');
    await command(host, '/sb-live-model fixture');
    await wait(host, screen => footer(screen, host.width)[1].startsWith('GPT-6.1 Sol'), 'original model/theme restored');
    assert.deepEqual(assertIdentityStyles(host), darkColors, 'Restored theme retained light colors');
    check(`${mode}: model identity and real theme changes repaint without stale footer styles`);
    await command(host, '/sb-live-model GPT-6.1 Terra');
    await wait(host, screen => footer(screen, host.width)[1].startsWith('GPT-6.1 Terra'), 'role alias retains canonical model');
    const roleRow = footer(capture(host), host.width)[1];
    assert(roleRow.includes('Daily') && !roleRow.includes('Coding and admin'), 'Only short role belongs in footer');
    assertIdentityStyles(host, 'GPT-6.1 Terra');
    for (const width of [80, 79, 60]) {
      host.width = width;
      driver.resize(host, width, 32);
      await wait(host, screen => {
        const rows = footer(screen, width);
        return rows[0].startsWith(repository) && rows[1].startsWith('GPT-6.1 Terra') && rows[0].includes('$');
      }, 'role alias resize');
      assertIdentityStyles(host, 'GPT-6.1 Terra');
    }
    await command(host, '/sb-live-model fixture');
    await wait(host, screen => screen.includes('GPT-6.1 Sol'), 'fixture restored');
    await resize(host, 160);
    check(`${mode}: role description shows canonical Terra plus short role, including narrow layouts`);
    const records = readFileSync(current(host).session, 'utf8').trim().split('\n').map(JSON.parse);
    const usage = records.filter((e) => e.type === 'message' && e.message.role === 'assistant').at(-1).message.usage;
    assert.deepEqual([usage.input, usage.output, usage.cacheRead, usage.cost.total], [30000, 1000, 40000, 0.036]);
    check(`${mode}: real streamed turn shows working, records known usage and hides the timer on settlement`);
    const old = current(host).uuid;
    const readyCount = events(host).filter((e) => e.type === 'ready').length;
    await command(host, '/clone');
    await wait(host, (_screen, list) => list.filter((e) => e.type === 'ready').length > readyCount, 'actual /clone session lifecycle');
    const cloned = await snapshot(host);
    assert.notEqual(cloned.uuid, old);
    assert(cloned.persisted);
    const clonedText = await wait(host, (screen) => {
      const rows = footer(screen, host.width);
      return rows.at(-1).includes(cloned.uuid) && rows[0].includes(`worktree ${worktree}`);
    }, 'cloned UUID and asynchronous checkout identity footer');
    assertFooter(host, clonedText);
    await copy(host, true);
    check(`${mode}: /clone changes the UUID and the copied session file`);
    await command(host, '/statusbar');
    await snapshot(host);
    assert(!capture(host).includes(`session ${cloned.uuid}`), 'Toggle did not remove custom footer');
    await copy(host, true);
    check(`${mode}: /session-ref still works with the enhanced footer disabled`);
    await command(host, '/statusbar');
    await wait(host, (screen) => screen.includes(`session ${cloned.uuid}`), 'footer enabled again');
  } finally { await stop(host); }
}
async function namedSession(mode) {
  const host = await start(mode, { width: 160 });
  try {
    await command(host, '/sb-live-snapshot statuses');
    const name = 'personal / notes / Obsidian task board';
    const id = current(host).uuid;
    await command(host, `/name ${name}`);
    for (const width of [160, 100, 80, 60]) {
      host.width = width;
      driver.resize(host, width, 32);
      const screen = await wait(host, text => {
        const rows = footer(text, width);
        const row = rows.at(-1);
        return row.includes(id) && row.includes(width >= 100 ? name : 'name personal');
      }, `named session at ${width} columns`);
      const rows = footer(screen, width);
      assert(rows.at(-1).startsWith(`session ${id}`));
      assert(rows[0].includes('$0.036'), 'Name must not hide cost');
      check(`${mode}: named session remains visible beside full UUID at ${width} columns`);
    }
    const next = 'personal / notes / Updated board topic';
    await command(host, `/name ${next}`);
    await wait(host, text => footer(text, 60).at(-1).includes('name personal'), 'renamed narrow footer');
    host.width = 100;
    driver.resize(host, 100, 32);
    await wait(host, text => footer(text, 100).at(-1).includes(next), 'updated name after resize');
    const records = readFileSync(current(host).session, 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(records.findLast(e => e.type === 'session_info').name, next);
    assert.equal(records[0].id, id);
    check(`${mode}: rename updates the footer and persisted name without replacing the session`);
  } finally { await stop(host); }
}
async function fresh(mode) {
  const host = await start(mode, { width: 44, seeded: false });
  try {
    assertFooter(host, capture(host), { context: 'known' });
    assert.equal(current(host).persisted, false, 'Fresh session unexpectedly persisted');
    await copy(host, false);
    check(`${mode}: fresh 44-column startup keeps the UUID and refuses an unpersisted session reference`);
    await resize(host, 160);
    await command(host, '/sb-live-model unavailable');
    await wait(host, (screen, list) => list.some((e) => e.type === 'model' && e.model === 'unavailable') && screen.includes('context unavailable'), 'unavailable context');
    assertFooter(host, capture(host), { context: 'unavailable' });
    check(`${mode}: missing model context limits show context unavailable`);
  } finally { await stop(host); }
}
async function fallback(mode, compact) {
  const cwd = join(root, `nongit-${mode}-${compact}`);
  mkdirSync(cwd);
  const host = await start(mode, { cwd, unknown: compact, compact });
  try {
    assert.equal(run('git', ['-C', cwd, 'rev-parse', '--is-inside-work-tree'], true), '', 'Fallback fixture is unexpectedly a Git repository');
    const options = { context: compact ? 'unknown' : 'known', identity: false, compact };
    const text = capture(host);
    assertFooter(host, text, options);
    assert(text.includes(cwd.split('/').at(-1)), 'Non-Git cwd fallback missing');
    assert(!/\bworktree\s|\bbranch\s/.test(footer(text, 160).join('\n')), 'Non-Git host inherited worktree state');
    await resize(host, 60, options);
    await resize(host, 160, options);
    await copy(host, true);
    check(`${mode}: non-Git identity and ${compact ? 'post-compaction unknown context' : 'auto compact off'} survive resize`);
  } finally { await stop(host); }
}
async function accounting(mode) {
  const host = await start(mode, { width: 200, accounting: true });
  try {
    const verify = async (reserve) => {
      const state = await snapshot(host);
      const headroom = Math.max(0, state.usage.contextWindow - reserve - state.usage.tokens);
      const format = n => n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`;
      await wait(host, screen => {
        const rows = footer(screen, host.width);
        return rows[0].includes('$0.436') && rows.at(-1).includes('hit 57%') && rows[1].includes(`until compact ${format(headroom)}`);
      }, 'native summary/tool/cache-warm totals and per-model headroom');
      assert(!events(host).some(e => e.type === 'response-start'), 'Accounting smoke must not invoke a model');
    };
    await verify(0);
    check(`${mode}: Pi 1.6 persisted selected-branch usage includes tool, compaction, branch summary and cache warm, excludes abandoned $9`);
    await command(host, '/sb-live-model alternate');
    await wait(host, screen => screen.includes('Kimi K3 Preview'), 'accounting model change');
    await verify(32000);
    check(`${mode}: exact model reserve switches from zero to 32k without restart or model call`);
  } finally { await stop(host); }
}
try {
  driver = await RexTestDriver.start({ deadlineMs: Math.max(1000, deadline - Date.now()) });
  for (const mode of ['regular', 'fullscreen']) {
    await scenario(`${mode} selected branch accounting`, () => accounting(mode));
    await scenario(`${mode} footer lifecycle`, () => lifecycle(mode));
    await scenario(`${mode} session name visibility`, () => namedSession(mode));
    await scenario(`${mode} fresh and unavailable context`, () => fresh(mode));
    await scenario(`${mode} unknown context and cwd fallback`, () => fallback(mode, true));
    await scenario(`${mode} auto compaction off`, () => fallback(mode, false));
  }
} catch (error) {
  report.failures.push({ name: 'private Rex runtime', error: String(error).slice(0, 6000) });
} finally {
  for (const host of owned.values()) await scenario(`close ${host.name}`, () => stop(host));
  if (driver) await scenario('private Rex runtime stops', () => driver.stop());
  await sleep(300);
  await scenario('recorded Pi host PIDs exited', async () => {
    for (const pid of pids) assert(!alive(pid), `Test-owned Pi host ${pid} leaked`);
    check('recorded Pi host PIDs exited');
  });
  await scenario('owned Rex sessions removed', async () => {
    assert.equal(owned.size, 0, 'Owned Rex sessions remain');
    if (driver) assert(!existsSync(driver.root), 'Private Rex runtime remains');
    check('owned Rex sessions removed');
  });
  await scenario('source files unchanged during the run', async () => {
    for (const [file, expected] of hashes) assert.equal(digest(file), expected, `Source changed: ${file}`);
    check('source files unchanged during the run');
  });
  rmSync(root, { recursive: true, force: true });
  await scenario('fixture directories removed', async () => { assert(!existsSync(root)); check('fixture directories removed'); });
  // Local dry-run diagnostics only. Do not reap unrelated sessions or processes.
  const audit = run('reap-strays', ['--dry-run', '--report'], true);
  report.straysAudit = audit.slice(-4000);
}
report.elapsedMs = Date.now() - startedAt;
if (process.env.SB_LIVE_REPORT) {
  assert(process.env.SB_LIVE_REPORT.startsWith('/'), 'SB_LIVE_REPORT must be absolute');
  writeFileSync(process.env.SB_LIVE_REPORT, JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
if (report.failures.length) process.exitCode = 1;
