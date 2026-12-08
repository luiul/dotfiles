#!/usr/bin/env node
/** Private Rex Pi TUI checks. No network, global config changes, or user-session input.
 * Run: node scripts/test-filechanges-live.mjs
 * Optional: FC_LIVE_BASELINE=/path/to/baseline FC_LIVE_REPEATS=3
 * FC_LIVE_CANDIDATE selects a source for baseline regression checks.
 * FC_LIVE_PI_CLI overrides the installed Pi dist/cli.js path.
 * FC_LIVE_BENCH_ONLY=1 skips behavior checks. Set FC_LIVE_REPEATS=7 for timings.
 * Main timings disable ANSI logging. FC_LIVE_BENCH_WRITES=1 is a separate write probe.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RexTestDriver } from './rex-test-driver.mjs';

assert(!process.versions.bun, 'Run this live harness with native Node');
const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const candidate = process.env.FC_LIVE_CANDIDATE ?? join(repo, 'pi/.pi/agent/extensions/filechanges.ts');
const current = join(homedir(), 'dotfiles/pi/.pi/agent/extensions/filechanges.ts');
const zen = join(homedir(), 'dotfiles/pi/.pi/agent/extensions/zen.ts');
const fixture = join(repo, 'scripts/fixtures/filechanges-live.ts');
const clipboardPreload = join(repo, 'scripts/fixtures/status-bar-clipboard.cjs');
// Managed Pi updates can leave install/current stale. Read the active release,
// never repair install links or change the running user's configuration.
const versionFile = join(homedir(), '.pi/agent/install/current-version');
const version = existsSync(versionFile) ? readFileSync(versionFile, 'utf8').trim() : null;
const cli = process.env.FC_LIVE_PI_CLI ?? join(homedir(), '.pi/agent/install', version ? `releases/${version}` : 'current', 'node_modules/@earendil-works/pi-coding-agent/dist/cli.js');
const baseline = process.env.FC_LIVE_BASELINE;
const repeats = Number(process.env.FC_LIVE_REPEATS ?? 3);
const benchmarkOnly = process.env.FC_LIVE_BENCH_ONLY === '1';
const benchmarkWrites = process.env.FC_LIVE_BENCH_WRITES === '1';
assert(Number.isInteger(repeats) && repeats >= 0 && repeats <= 10, 'FC_LIVE_REPEATS must be 0 through 10');
for (const file of [candidate, zen, fixture, cli]) assert(existsSync(file), `Missing ${file}`);
const root = mkdtempSync(join(homedir(), '.fc-live-'));
const owned = new Map();
const pids = new Set();
let driver;
const report = { runtime: process.execPath, cli, version, zen, backend: 'private Rex',
  comparability: 'same-run Rex variants only; not comparable with historic tmux startup measurements', checks: [], failures: [], skips: [], startup: {}, idle: [], exits: [], navigation: {},
  measurement: { repeats, pollingMs: 120, statistic: 'median, MAD and paired sample deltas', startup: 'Rex target creation to first captured model/footer paint, excludes private server registration', pane: '100x32', tuiMode: 'fullscreen', benchmarkOnly, benchmarkWrites,
    limits: ['Same local provider fixture in all arms, no network model calls.', 'First observed paint uses 120 ms polling plus terminal capture. Sub-100 ms deltas are noise; event timings are primary.', 'Tool turns use a real write tool in an initially clean Git repo.', 'Fresh hosts with warm shared transpile caches, not cold-install startup.', 'Pi CPU and RSS exclude Git children, Rex and the controller.', 'ps cumulative CPU resolution is 10 ms. Zero means below this resolution.', 'Write logging is disabled during main timings and enabled only with FC_LIVE_BENCH_WRITES=1.'] }, sources: {} };
const suiteDeadline = Date.now() + 24 * 60_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hash = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const baselineSource = baseline ? (statSync(baseline).isDirectory() ? join(baseline, 'filechanges.ts') : baseline) : undefined;
const sourceFiles = [candidate, current, zen, fixture, clipboardPreload, join(repo, 'rex/.config/rex/init.lua'), fileURLToPath(import.meta.url), cli, process.execPath,
  join(dirname(candidate), 'filechanges-tracker.ts'), join(dirname(current), 'filechanges-tracker.ts'),
  ...(baselineSource ? [baselineSource, join(dirname(baselineSource), 'filechanges-tracker.ts')] : [])].filter(existsSync);
const sourceHashes = new Map(sourceFiles.map((p) => [p, hash(p)]));
report.sources = Object.fromEntries(sourceHashes);
let sequence = 0;
function run(command, args, optional = false) {
  try { return execFileSync(command, args, { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] }); }
  catch (error) { if (optional) return ''; throw new Error(`${command} ${args.join(' ')}: ${error.stderr ?? error.message}`); }
}
function events(host) {
  if (!existsSync(host.events)) return [];
  return readFileSync(host.events, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
}
function capture(host, ansi = false) {
  // Assertions use only the current viewport. Style probes use the VT redraw;
  // idle byte measurements still use Pi's original write log, not this capture.
  return driver.capture(host, ansi ? { format: 'vt', history: true } : {});
}
function styledPanel(host) { return panel(capture(host, true).replaceAll('\r\n', '\n').split('\n').slice(-host.rows).join('\n')); }
// Compare actual terminal foregrounds with the host's active semantic theme.
// VT capture normalizes styling, so original ANSI byte equality is not reliable.
function foregroundAt(line, needle) {
  let foreground = 'default', text = '';
  const colors = [];
  for (const token of line.matchAll(/\x1b\[([\d;]*)m|([^\x1b]+)/g)) {
    if (token[1] !== undefined) {
      const codes = token[1] ? token[1].split(';').map(Number) : [0];
      for (let i = 0; i < codes.length; i++) {
        if (codes[i] === 0 || codes[i] === 39) foreground = 'default';
        else if (codes[i] === 38 && codes[i + 1] === 2) { foreground = codes.slice(i, i + 5).join(';'); i += 4; }
        else if (codes[i] === 38 && codes[i + 1] === 5) { foreground = codes.slice(i, i + 3).join(';'); i += 2; }
        else if ((codes[i] >= 30 && codes[i] <= 37) || (codes[i] >= 90 && codes[i] <= 97)) foreground = String(codes[i]);
      }
    } else {
      text += token[2];
      colors.push(...Array(token[2].length).fill(foreground));
    }
  }
  const at = text.indexOf(needle);
  return at < 0 ? undefined : colors[at];
}
function assertRole(host, needle, role) {
  const list = events(host);
  const themed = list.filter((event) => event.styles).at(-1);
  const expected = foregroundAt(themed.styles[role], 'FC_STYLE');
  let rows = driver.capture(host, { format: 'vt' }).split('\n');
  // The overlay can leave Transcript rows visible. Do not mistake an old tool
  // call's filename for a path in the current List.
  const header = rows.findIndex((line) => foregroundAt(line, 'Session set:') !== undefined);
  if (header >= 0) {
    const footer = rows.findIndex((line, index) => index > header && (foregroundAt(line, 'Escape') !== undefined || foregroundAt(line, '╰') !== undefined));
    assert(footer > header, 'List style assertions need a complete overlay');
    rows = rows.slice(header, footer + 1);
  } else {
    rows = rows.filter((line) => foregroundAt(line, '│ Changes:') !== undefined);
  }
  const actual = rows.map((line) => foregroundAt(line, needle)).find((color) => color !== undefined);
  assert.notEqual(actual, undefined, `Missing styled text: ${needle}`);
  assert.equal(actual, expected, `${needle} must use ${role}, not ${actual}`);
}
function panel(text) { return text.split('\n').filter((line) => line.replace(/\x1b\[[\d;]*m/g, '').includes('│ Changes:')).join('\n'); }
function listBody(text) {
  const rows = text.split('\n');
  const first = rows.findIndex((row) => row.includes('╭'));
  const last = rows.findIndex((row, index) => index > first && row.includes('╰'));
  if (first < 0 || last <= first) return '';
  return rows.slice(first + 1, last).map((row) => row.trim().replace(/^│ ?/, '').replace(/ ?│$/, '').trimEnd()).join('\n');
}
function assertFrame(text, rows) {
  const lines = text.split('\n');
  const top = lines.findIndex((line) => line.includes('╭') && line.includes('/filechanges'));
  const bottom = lines.findIndex((line, index) => index > top && line.includes('╰'));
  assert(top >= 0 && bottom > top, `List frame missing:\n${text}`);
  assert(bottom >= rows - 8 && bottom < rows - 3, `List must sit near the editor, row ${bottom} of ${rows}`);
  assert(lines.slice(top, bottom + 1).some((line) => line.includes('Escape')), 'Close hint must fit inside the frame');
}
function failOnHostErrors(text) {
  assert(!/Extension error|Extension ".*" error:|Failed to load extension|Unhandled|uncaughtException|TypeError:|Error in render|exceeds terminal width/i.test(text), `Host error:\n${text}`);
}
async function wait(host, predicate, description, ms = 45_000) {
  const until = Math.min(Date.now() + ms, suiteDeadline);
  let last = '';
  while (Date.now() < until) {
    last = capture(host);
    failOnHostErrors(last);
    assert(!driver.process(host).last_exit && alive(host.pid), `Pi exited before ${description}:\n${last}`);
    const list = events(host);
    assert(!list.some((e) => e.type === 'fixture-error'), JSON.stringify(list));
    if (predicate(last, list)) return last;
    await sleep(120);
  }
  throw new Error(`Timed out: ${description}\n${last}\nEvents: ${JSON.stringify(events(host))}`);
}
function input(host, text) { driver.text(host, text); }
function key(host, name) { driver.key(host, name.replace(/^C-/, 'ctrl+')); }
async function command(host, text) { key(host, 'C-u'); input(host, text); key(host, 'Enter'); await sleep(150); }
async function stable(host) {
  let previous = '';
  for (let i = 0; i < 40; i++) {
    const now = capture(host);
    failOnHostErrors(now);
    assert(!driver.process(host).last_exit && alive(host.pid), `Pi exited while settling:\n${now}`);
    if (now === previous) return now;
    previous = now;
    await sleep(150);
  }
  throw new Error('TUI failed to settle');
}
function alive(pid) { try { process.kill(pid, 0); return true; } catch { return false; } }
async function stop(host) {
  if (host.closed) return;
  // Keep the block until its target has exited. Rex's outer login PID is not Pi.
  // The driver owns identity-checked forced cleanup if graceful shutdown fails.
  if (host.pid && alive(host.pid)) {
    key(host, 'Escape');
    await sleep(40);
    key(host, 'C-u');
    key(host, 'C-d');
  }
  const until = Date.now() + 5000;
  let state = driver.process(host);
  while ((!state.last_exit || (host.pid && alive(host.pid))) && Date.now() < until) {
    await sleep(100);
    state = driver.process(host);
  }
  const retained = capture(host);
  // These captures are terminal frames. ansi.log remains the original write log.
  writeFileSync(join(host.area, 'exit.txt'), retained);
  writeFileSync(join(host.area, 'exit.ansi'), capture(host, true));
  report.exits.push({ label: host.label, mode: host.mode, pid: host.pid, lastExit: state.last_exit, retainedBytes: Buffer.byteLength(retained) });
  assert(state.last_exit && (!host.pid || !alive(host.pid)), `Pi failed to exit: ${host.pid}\n${retained}`);
  assert(retained.length > 0, 'Exit output was not retained');
  driver.close(host);
  host.closed = true;
  owned.delete(host.name);
}
function seed(dir, count = 40, { tracked = false, mixed = false } = {}) {
  const sessions = join(dir, 'sessions');
  mkdirSync(sessions, { recursive: true });
  const file = join(sessions, 'seed.jsonl');
  const timestamp = new Date().toISOString();
  const items = Array.from({ length: count }, (_, i) => {
    const name = `seed-${String(i + 1).padStart(2, '0')}.txt`;
    writeFileSync(join(dir, name), `seed ${i + 1}\n`);
    return { path: name, absPath: join(dir, name), kind: mixed ? ['created', 'modified', 'deleted'][i % 3] : 'created', added: i % 3 === 2 && mixed ? 0 : 1,
      removed: mixed && i % 3 !== 0 ? 1 : 0, binary: false, updatedAt: count - i };
  });
  if (tracked) {
    const gitAt = (...args) => run('git', ['-C', dir, '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args]);
    gitAt('init', '-q');
    if (items.length) gitAt('add', ...items.map((item) => item.path));
    gitAt('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '--allow-empty', '-qm', 'baseline');
    for (const item of items) {
      item.kind = 'modified';
      writeFileSync(item.absPath, `seed changed ${item.path}\n`);
    }
  }
  const entries = [
    { type: 'session', version: 3, id: randomUUID(), timestamp, cwd: dir },
    { type: 'model_change', id: 'm1', parentId: null, timestamp, provider: 'ai-model-router', modelId: 'fixture' },
    { type: 'message', id: 'u1', parentId: 'm1', timestamp, message: { role: 'user', content: [{ type: 'text', text: 'FC_SEEDED' }], timestamp: Date.now() } },
    { type: 'message', id: 'a1', parentId: 'u1', timestamp, message: { role: 'assistant', api: 'fc-live-stream', provider: 'ai-model-router', model: 'fixture', timestamp: Date.now(), content: [{ type: 'text', text: 'FC_SEED_DONE' }], stopReason: 'stop', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } },
    { type: 'custom', id: 'c1', parentId: 'a1', timestamp, customType: 'filechanges:session-set', data: { items, promptPaths: [] } },
  ];
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return file;
}
async function start(label, extension, { dir, session, width = 100, height = 32, mode = 'fullscreen', withZen = true, writeLog = true, measureIdle = false, countGit = false, isolateClipboard = false } = {}) {
  const area = join(root, `host-${++sequence}`);
  mkdirSync(area);
  dir ??= join(area, 'files');
  mkdirSync(dir, { recursive: true });
  const config = join(area, 'agent');
  mkdirSync(config);
  writeFileSync(join(config, 'settings.json'), JSON.stringify({ quietStartup: true, theme: 'dark', defaultProvider: 'ai-model-router', defaultModel: 'fixture', enableAnalytics: false, enableInstallTelemetry: false, cacheWarming: 'off', fullscreenCopyOnSelect: false, compaction: { enabled: false }, retry: { enabled: false } }));
  if (isolateClipboard) writeFileSync(join(config, 'keybindings.json'), JSON.stringify({ 'app.message.copy': ['ctrl+x', 'super+c', 'super+shift+c'] }));
  const host = { label, mode, name: `ag-fc-${process.pid}-${sequence}`, dir, events: join(area, 'events.jsonl'), log: join(area, 'ansi.log'), area };
  const env = { HOME: area, PATH: process.env.PATH, TERM: 'xterm-256color', COLORTERM: 'truecolor', LANG: 'en_US.UTF-8',
    PI_CODING_AGENT_DIR: config, PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', PI_OFFLINE: '1', PI_TRUE_COLOR: '1', PI_IMAGE_PROTOCOL: 'none',
    PI_PROGRAM_STATUS: '0', ...(writeLog ? { PI_TUI_WRITE_LOG: host.log } : {}), FC_LIVE_EVENTS: host.events, FC_LIVE_COUNT_GIT: countGit ? '1' : '0',
    ...(isolateClipboard ? { SB_LIVE_EVENTS: host.events, NODE_OPTIONS: `--require ${JSON.stringify(clipboardPreload)}` } : {}),
    ...(extension ? { FC_LIVE_EXTENSION: extension } : {}) };
  const sessionArg = session ? (relative(dir, session) || session) : null;
  const args = [process.execPath, cli, '--offline', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-approve', '--no-mcp', '--no-themes', '--thinking', 'off', '--provider', 'ai-model-router', '--model', 'fixture', '--tui-mode', mode, '--use-theme', 'dark', '--session-dir', join(dir, 'sessions'),
    ...(withZen ? ['-e', zen, '--zen'] : []), '-e', fixture, ...(sessionArg ? ['--session', sessionArg] : [])];
  // The suite owns one private server and broker. Each host is an argv launch
  // with isolated config and HOME, never a GUI or an inherited model account.
  const t0 = performance.now();
  const wallStart = Date.now();
  Object.assign(host, driver.create({ name: host.name, command: args, cwd: dir, env, columns: width, rows: height }));
  owned.set(host.name, host);
  try {
    const pidDeadline = Math.min(Date.now() + 10_000, suiteDeadline);
    while (!(host.pid = driver.pid(host)) && Date.now() < pidDeadline) await sleep(100);
    assert(Number.isSafeInteger(host.pid) && host.pid > 1, `Target PID missing: ${host.name}`);
    pids.add(host.pid);
    const expectedTracked = extension && session ? readFileSync(session, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
      .filter((entry) => entry.customType === 'filechanges:session-set').at(-1)?.data?.items?.length ?? 0 : 0;
    const first = await wait(host, (text, list) => list.some((e) => e.type === 'ready') && /fixture|FC Live Fixture/.test(text) && /%\//.test(text)
      && (!expectedTracked || panel(text).includes(`Changes: ${expectedTracked} ${expectedTracked === 1 ? 'file' : 'files'}`)), 'first interactive paint');
    host.startupMs = Math.round(performance.now() - t0);
    const ready = events(host).find((e) => e.type === 'ready');
    if (benchmarkOnly) assert(!writeLog || benchmarkWrites, 'Main startup timings must not use write logging');
    host.hookReadyMs = ready.at - wallStart;
    assert.equal(ready.mode, 'tui');
    assert.equal(ready.pid, host.pid, 'Driver PID must name the actual Pi target');
    host.session = ready.session;
    host.gitCalls = ready.gitCalls;
    const expectedCommands = [...(withZen ? ['zen'] : []), 'fc-live-draft', 'fc-live-theme', 'fc-live-stats', ...(extension ? ['filechanges', 'filechanges-clear'] : [])];
    const variantSource = extension ? readFileSync(extension, 'utf8') : '';
    for (const match of variantSource.matchAll(/registerCommand\(\s*["']([^"']+)["']/g)) if (!expectedCommands.includes(match[1])) expectedCommands.push(match[1]);
    assert.deepEqual([...ready.commands].sort(), expectedCommands.sort(), 'Unexpected inherited extension commands');
    assert(!ready.commands.includes('filechange'), 'Only the plural filechanges command is registered');
    failOnHostErrors(first);
    await stable(host);
    const fields = run('/bin/ps', ['-p', String(host.pid), '-o', '%cpu=', '-o', 'rss=', '-o', 'time=']).trim().split(/\s+/);
    host.resources = { cpuPercent: Number(fields[0]), rssKiB: Number(fields[1]), cumulativeCpuTime: fields.slice(2).join(' '), observed: 'after first stable paint' };
    if (measureIdle) {
      const before = cpuMillis(host.resources.cumulativeCpuTime);
      const logStart = writeLog ? statSync(host.log).size : null;
      const start = performance.now();
      await sleep(5000);
      const after = run('/bin/ps', ['-p', String(host.pid), '-o', 'time=']).trim();
      host.resources.idleCpuMs = cpuMillis(after) - before;
      host.resources.idleWallMs = performance.now() - start;
      host.resources.idleAnsiBytes = writeLog ? statSync(host.log).size - logStart : null;
    }
    return host;
  } catch (error) {
    // Preserve a retained exit frame in the error before fixture cleanup.
    const retained = capture(host);
    try { await stop(host); } catch (cleanupError) { report.failures.push({ name: `stop ${label}`, error: String(cleanupError) }); }
    throw new Error(`${error.message}\nRetained output:\n${retained}`);
  }
}
function cpuMillis(value) {
  const [minutes, seconds] = value.trim().split(':').map(Number);
  assert(Number.isFinite(minutes) && Number.isFinite(seconds), `Unexpected ps CPU time: ${value}`);
  return (minutes * 60 + seconds) * 1000;
}
async function prompt(host, text) {
  const count = events(host).filter((e) => e.type === 'settled').length;
  await command(host, text);
  await wait(host, (_text, list) => list.filter((e) => e.type === 'settled').length > count, text + ' settles');
  return stable(host);
}
function check(name) { report.checks.push(name); console.log(`PASS ${name}`); }
function verify(name, fn) {
  try { fn(); check(name); }
  catch (error) { report.failures.push({ name, error: String(error).slice(0, 2000) }); console.error(`FAIL ${name}: ${error.message}`); }
}
async function scenario(name, fn) {
  try { await fn(); }
  catch (error) { report.failures.push({ name, error: String(error).slice(0, 2500) }); console.error(`FAIL ${name}: ${error.message}`); }
}
async function idle(host, label) {
  await stable(host);
  await sleep(300);
  const a = statSync(host.log).size;
  await sleep(1200);
  const b = statSync(host.log).size;
  await sleep(1200);
  const c = statSync(host.log).size;
  const bytes = readFileSync(host.log).subarray(a, c);
  report.idle.push({ label, sliceMs: 1200, bytes: [b - a, c - b], panelTextWrites: (bytes.toString().match(/Changes:|Session changes|seed-\d+\.txt/g) ?? []).length });
  assert.deepEqual([b - a, c - b], [0, 0], 'Static fixture wrote ANSI bytes while idle');
  check(`${host.mode}: static candidate Panel writes zero bytes in two 1.2-second idle slices`);
}
async function runCopy() {
  const dir = join(root, 'copy-files');
  mkdirSync(dir);
  const session = seed(dir, 1);
  const host = await start('copy-list', candidate, { dir, session, isolateClipboard: true });
  try {
    await command(host, '/filechanges');
    let screen = await wait(host, (text) => listBody(text).includes('seed-01.txt'), 'copy List');
    assert(events(host).some((event) => event.type === 'clipboard-preload'), 'Private clipboard guard must load first');
    driver.key(host, 'ctrl+x');
    await sleep(150);
    assert(!events(host).some((event) => event.type === 'clipboard'), 'No selection must not copy the previous reply');
    const rexConfig = join(repo, 'rex/.config/rex/init.lua');
    writeFileSync(join(driver.root, 'init.lua'), readFileSync(rexConfig));
    const reload = driver.api('server.config_reload', {});
    assert.equal(Object.keys(reload.diagnostics ?? {}).length, 0, 'Private Rex config reload');
    for (const [name, copyKey] of [['Rex copy action', 'rex'], ['direct Cmd+C', 'super+c']]) {
      const lines = screen.split('\n');
      const row = lines.findIndex((line) => line.includes('created') && line.includes('seed-01.txt'));
      assert(row >= 0, 'Copy target must be inside the List');
      const col = lines[row].indexOf('seed-01.txt') + 1;
      const before = events(host).filter((event) => event.type === 'clipboard').length;
      input(host, `\x1b[<0;${col};${row + 1}M\x1b[<32;${col + 11};${row + 1}M\x1b[<0;${col + 11};${row + 1}m`);
      await sleep(150);
      assert.equal(events(host).filter((event) => event.type === 'clipboard').length, before, 'Mouse release must not enable copy-on-select');
      if (copyKey === 'rex') {
        const action = driver.api('client.action', { action: 'copy_selection', session_id: host.sessionId, block_id: host.blockId });
        assert.deepEqual(action.client_actions, [{ action: 'pane.send_key', args: { key: 'ctrl+x' } }]);
        driver.key(host, action.client_actions[0].args.key);
      } else input(host, '\x1b[99;9u');
      screen = await wait(host, (_text, records) => records.filter((event) => event.type === 'clipboard').length > before, name);
      assert.equal(events(host).filter((event) => event.type === 'clipboard').at(-1).text, 'seed-01.txt', 'Copy selected filename, not a reply or frame');
      assert(screen.includes('Escape closes'), 'Copy must keep the List open');
      assert(!events(host).some((event) => event.type === 'clipboard-blocked'), 'Never use desktop or terminal clipboard fallbacks');
      check(`${name} copies selected List text through Pi's clipboard path`);
    }
    key(host, 'Escape');
    await wait(host, (text) => panel(text).includes('1 file') && !text.includes('Escape closes'), 'copy List closes');
  } finally { await stop(host); }
}
async function runEmpty(mode) {
  const host = await start('empty-list', candidate, { mode });
  try {
    const before = events(host).filter((event) => event.type === 'response').length;
    await command(host, '/filechanges');
    await wait(host, (text) => text.includes('No files changed this session.') && text.includes('Escape closes'), 'persistent empty List');
    await sleep(3500);
    const retained = capture(host);
    assert(retained.includes('No files changed this session.') && retained.includes('Escape closes'), retained);
    assert.equal(panel(retained), '');
    assertFrame(retained, 32);
    assertRole(host, 'Session set: 0 files', 'accent');
    assertRole(host, 'No files changed this session.', 'muted');
    key(host, 'Escape');
    await wait(host, (text) => !text.includes('No files changed this session.') && !text.includes('Escape closes'), 'Escape dismisses empty List');
    await command(host, '/fc-live-draft');
    await wait(host, (text) => text.includes('No files changed this session.'), 'empty List with draft');
    key(host, 'C-c');
    const text = await wait(host, (screen, list) => screen.includes('DRAFT keep this text') && list.some((event) => event.type === 'draft-after'), 'Ctrl+C dismisses empty List');
    assert(!text.includes('Escape closes'), text);
    assert.equal(events(host).find((event) => event.type === 'draft-after').text, 'DRAFT keep this text');
    assert.equal(events(host).filter((event) => event.type === 'response').length, before, 'Empty List must never submit a model prompt');
    check(`${mode}: empty /filechanges stays visible, keeps semantic colors and draft, and closes with Escape or Ctrl+C`);
  } finally { await stop(host); }
}
async function runBehavior() {
  let host = await start('candidate', candidate);
  try {
    let text = await prompt(host, 'FC_CREATE');
    assert.equal(readFileSync(join(host.dir, 'alpha.txt'), 'utf8'), 'alpha.txt\n');
    assert.equal(readFileSync(join(host.dir, 'beta.txt'), 'utf8'), 'beta.txt\n');
    assert.equal(panel(text).split('\n').length, 1);
    assert(panel(text).includes('Changes: 2 files') && panel(text).includes('Round 1: 2 files'));
    assert(!panel(text).includes('alpha.txt'));
    assert(panel(text).includes('+2/-0') && panel(text).includes('2 new'), panel(text));
    assertRole(host, 'Changes: 2 files', 'accent');
    assertRole(host, '+2', 'toolDiffAdded');
    assertRole(host, '2 new', 'success');
    assertRole(host, 'Round 1: 2 files', 'muted');
    assertRole(host, '/filechanges', 'dim');
    check('real write tools create two files with a one-line semantic-color round summary');
    text = await prompt(host, 'accidental no-edit prompt');
    assert(panel(text).includes('Changes: 2 files') && panel(text).includes('Round 2: 0 files'));
    check('no-edit prompt preserves Session set without creating a history group');
    text = await prompt(host, 'FC_MUTATE');
    assert(panel(text).includes('Changes: 2 files') && panel(text).includes('Round 3: 1 file'));
    await command(host, '/filechanges');
    text = await wait(host, screen => screen.includes('Round 3: 1 file touched') && screen.includes('Session set (cumulative)'), 'grouped List');
    assert.equal(panel(text), '');
    assertFrame(text, 32);
    assert(text.indexOf('Round 3:') < text.indexOf('Round 1:'));
    assert(!text.includes('Round 2:'));
    const border = text.indexOf('╭');
    const detail = text.slice(text.indexOf('Round 3:', border), text.indexOf('Escape closes', border));
    assert.equal((detail.match(/alpha\.txt/g) ?? []).length, 3, detail);
    assert(detail.includes('alpha.txt +2/-0') && detail.includes('beta.txt +1/-0'));
    const cumulative = text.indexOf('Session set (cumulative)');
    const history = text.slice(text.indexOf('Round 3:'), cumulative);
    assert(!/[+-]\d/.test(history), 'Round paths must not claim cumulative counts');
    assertRole(host, 'Round 3', 'accent');
    assertRole(host, 'Session set (cumulative)', 'accent');
    assertRole(host, 'alpha.txt', 'text');
    assertRole(host, 'created', 'success');
    assertRole(host, '+2', 'toolDiffAdded');
    check('real List uses accent headings, neutral historical paths and green cumulative additions');
    key(host, 'Escape');
    await stable(host);
    check('real List separates repeated paths by round and keeps counts cumulative');
    const session = host.session;
    const dir = host.dir;
    await stop(host);
    host = await start('resume', candidate, { dir, session });
    text = await stable(host);
    assert(panel(text).includes('Changes: 2 files') && panel(text).includes('Round 3: 1 file'));
    check('resume restores the persisted Session set and rounds');
    const readyCount = events(host).filter((e) => e.type === 'ready').length;
    await command(host, '/reload');
    await wait(host, (_text, list) => list.filter((e) => e.type === 'ready').length > readyCount, 'reload');
    text = await stable(host);
    assert(panel(text).includes('Changes: 2 files') && panel(text).includes('Round 3: 1 file'));
    await command(host, '/filechanges');
    await wait(host, screen => screen.includes('Round 3: 1 file touched') && screen.includes('Round 1: 2 files touched'), 'history after reload');
    key(host, 'Escape');
    await stable(host);
    check('reload restores round history without user-session changes');
    // Restore has no content snapshots outside a repo. Remove fixture files,
    // then Clear and create again to capture fresh Originals for the revert.
    await prompt(host, 'FC_REVERT');
    await command(host, '/filechanges-clear');
    await prompt(host, 'FC_CREATE');
    text = await prompt(host, 'FC_REVERT');
    assert(panel(text).includes('Changes: 0 files') && panel(text).includes('Round 2: 2 files'), text);
    await command(host, '/filechanges');
    await wait(host, screen => screen.includes('Round 2: 2 files touched') && screen.includes('No remaining session changes.'), 'history after complete revert');
    key(host, 'Escape');
    await stable(host);
    check('complete real Bash revert preserves history with no current changes');
    await prompt(host, 'FC_CREATE');
    const before = ['alpha.txt', 'beta.txt'].map((name) => hash(join(dir, name)));
    await command(host, '/filechanges-clear');
    text = await wait(host, (screen) => !panel(screen).includes('Changes:'), 'Clear hides Panel');
    assert.deepEqual(['alpha.txt', 'beta.txt'].map((name) => hash(join(dir, name))), before);
    const records = readFileSync(host.session, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(records.filter((e) => e.type === 'custom' && e.customType === 'filechanges:session-set').at(-1).data.items.length, 0);
    check('Clear persists an empty set and leaves file bytes unchanged');
  } finally { await stop(host); }
}
async function runList(mode) {
  const checkList = name => check(`${mode}: ${name}`);
  const verifyList = (name, fn) => verify(`${mode}: ${name}`, fn);
  const dir = join(root, `list-files-${mode}`);
  mkdirSync(dir);
  const session = seed(dir, 40, { mixed: true });
  const host = await start('seeded-list', candidate, { dir, session, mode });
  try {
    let text = await stable(host);
    assert(panel(text).includes('40 files') && panel(text).includes('/filechanges'));
    assert.equal(panel(text).split('\n').length, 1);
    assert(!panel(text).includes('seed-01.txt'));
    checkList('40-file restored Session set uses exactly one Panel row');
    assertRole(host, 'Changes: 40 files', 'accent');
    assertRole(host, '14 new', 'success');
    assertRole(host, '13 mod', 'warning');
    assertRole(host, '13 del', 'error');
    assertRole(host, '+27', 'toolDiffAdded');
    assertRole(host, '-26', 'toolDiffRemoved');
    assertRole(host, '/filechanges', 'dim');
    checkList('widget exposes colored kind counts and cumulative text totals');
    await idle(host, `${mode}: candidate seeded static Panel`);
    const settledBefore = events(host).filter((e) => e.type === 'settled').length;
    await command(host, '/filechanges');
    text = await wait(host, (screen) => screen.includes('seed-01.txt') && /^created\s+seed-/m.test(listBody(screen)), '/filechanges List');
    verifyList('full List hides the persistent Panel', () => assert.equal(panel(text), ''));
    verifyList('List frame and close hint fit near the editor', () => assertFrame(text, 32));
    assertRole(host, 'modified', 'warning');
    assertRole(host, 'deleted', 'error');
    assertRole(host, '-1', 'toolDiffRemoved');
    const seen = new Set();
    for (let i = 0; i < 7; i++) {
      for (const match of listBody(capture(host)).matchAll(/seed-\d+\.txt/g)) seen.add(match[0]);
      input(host, '\x1b[6~');
      await sleep(180);
    }
    const pagingSeen = new Set(seen);
    verifyList('real /filechanges and PageDown expose all 40 files', () => assert.equal(pagingSeen.size, 40, `List page traversal missed files: ${[...pagingSeen].join(', ')}`));
    key(host, 'Home');
    await stable(host);
    for (let i = 0; i < 40; i++) {
      for (const match of listBody(capture(host)).matchAll(/seed-\d+\.txt/g)) seen.add(match[0]);
      key(host, 'Down');
      await sleep(30);
    }
    verifyList('arrow-key List traversal exposes all 40 files', () => assert.equal(seen.size, 40, `Visible filenames: ${[...seen].join(', ')}`));
    key(host, 'End');
    text = await stable(host);
    verifyList('End exposes the final List file', () => assert(text.includes('seed-40.txt'), text));
    input(host, '\x1b[5~');
    text = await stable(host);
    verifyList('PageUp leaves the final List page', () => assert(!text.includes('seed-40.txt') && /seed-\d+\.txt/.test(listBody(text)), text));
    key(host, 'Home');
    await wait(host, (screen) => listBody(screen).includes('seed-01.txt'), 'Home returns to the first List file');
    key(host, 'Escape');
    text = await stable(host);
    verifyList('Escape restores the one-line cumulative Panel', () => {
      assert(panel(text).includes('40 files') && panel(text).includes('/filechanges'));
      assert.equal(panel(text).split('\n').length, 1);
    });
    await command(host, '/fc-live-draft');
    await wait(host, (screen) => /^created\s+seed-/m.test(listBody(screen)), 'draft List opens');
    key(host, 'End');
    await stable(host);
    key(host, 'Escape');
    text = await wait(host, (_screen, list) => list.some((e) => e.type === 'draft-after'), 'draft List closes');
    verifyList('registered List handler preserves the real editor draft on Escape', () => {
      assert.equal(events(host).find((e) => e.type === 'draft-after').text, 'DRAFT keep this text');
      assert(text.includes('DRAFT keep this text'));
    });
    key(host, 'C-u');
    driver.resize(host, 40, 24);
    text = await wait(host, (screen) => panel(screen).includes('40 files') && screen.split('\n').length === 24, '40-column Panel resize');
    assert(panel(text).includes('40 files'));
    const dark = styledPanel(host);
    await command(host, '/fc-live-theme light');
    await wait(host, (_screen, list) => list.some((e) => e.type === 'theme' && e.success), 'theme switch');
    await stable(host);
    const light = styledPanel(host);
    verifyList('40-column resize and real theme switch keep Panel visible', () => {
      assert.notEqual(light, dark, 'Panel ANSI colors did not change with theme');
      assert(panel(capture(host)).includes('40 files'));
    });
    assertRole(host, 'Changes: 40 files', 'accent');
    assertRole(host, '/filechanges', 'dim');
    await command(host, '/filechanges');
    await wait(host, (screen) => /^created\s+seed-/m.test(listBody(screen)), 'narrow List');
    assertRole(host, 'created', 'success');
    report.navigation[mode] = { observedBeforeFinalEnd: events(host).filter((e) => e.type === 'navigation'),
      sentPageDown: 7, reachedExtensionInputListener: events(host).filter((e) => e.type === 'navigation' && e.data === '\x1b[6~').length };
    key(host, 'End');
    text = await stable(host);
    verifyList('List End exposes the tail at 40 columns after theme switch', () => assert(text.includes('seed-40.txt'), text));
    key(host, 'Escape');
    await stable(host);
    driver.resize(host, 80, 12);
    await wait(host, (screen) => panel(screen).includes('40 files') && screen.split('\n').length === 12, 'short terminal resize');
    await command(host, '/filechanges');
    text = await wait(host, (screen) => listBody(screen).includes('seed-01.txt'), 'short framed List');
    assertFrame(text, 12);
    key(host, 'End');
    await wait(host, (screen) => listBody(screen).includes('seed-40.txt'), 'short List End');
    key(host, 'Escape');
    await stable(host);
    checkList('short-terminal frame keeps its close hint and final file reachable');
    assert.equal(events(host).filter((e) => e.type === 'settled').length, settledBefore, 'List or draft accidentally submitted a model prompt');
    checkList('List navigation and draft probe never submit a model prompt');
  } finally { await stop(host); }
}
async function measureTurn(host) {
  const before = events(host).filter((event) => event.type === 'settled').length;
  const started = Date.now();
  await command(host, 'FC_MUTATE');
  await wait(host, (screen, list) => screen.includes('FC_DONE') && list.filter((event) => event.type === 'settled').length > before, 'benchmark tool turn settles');
  const observed = Date.now();
  const turn = events(host).filter((event) => event.at >= started);
  const response = turn.find((event) => event.type === 'response');
  const settled = turn.find((event) => event.type === 'settled');
  assert(response && settled && readFileSync(join(host.dir, 'alpha.txt'), 'utf8') === 'alpha\nchanged\n', 'Benchmark turn must run the real write tool');
  return { inputToResponseMs: response.at - started, inputToSettledMs: settled.at - started,
    settledToObservedMs: observed - settled.at, inputToObservedMs: observed - started,
    toolTurnGitLaunches: settled.gitCalls.length - host.gitCalls.length };
}
async function measureStartup() {
  const variants = [
    { name: 'bare', extension: null, withZen: false },
    { name: 'zen', extension: null, withZen: true },
    { name: 'filechanges', extension: candidate, withZen: false },
    { name: 'zen+filechanges', extension: candidate, withZen: true },
    { name: 'zen+published-filechanges', extension: baselineSource ?? current, withZen: true },
  ];
  report.measurement.baseline = baselineSource ?? current;
  if (repeats === 0) { report.skips.push('startup measurements: FC_LIVE_REPEATS=0'); console.log('SKIP startup measurements: FC_LIVE_REPEATS=0'); return; }
  // All arms use the same cwd and session data. Distinct cwd paths would change
  // the system prompt and make a bare-Pi comparison less useful.
  for (const count of [0, 40]) {
    const dir = join(root, `bench-shared-${count}`);
    mkdirSync(dir);
    const session = seed(dir, count, { tracked: true });
    const sessionSeed = readFileSync(session);
    for (let trial = -1; trial < repeats; trial++) {
      const offset = (trial + 1) % variants.length;
      const order = variants.slice(offset).concat(variants.slice(0, offset));
      for (const variant of order) {
        assert(Date.now() < suiteDeadline - 30_000, 'Suite deadline reached before measurement');
        let host;
        try {
          writeFileSync(session, sessionSeed);
          rmSync(join(dir, 'alpha.txt'), { force: true });
          host = await start(variant.name, variant.extension, { dir, session, withZen: variant.withZen,
            writeLog: benchmarkWrites, countGit: true, measureIdle: trial >= 0 && count === 40 });
          if (trial < 0) continue;
          const turn = count === 0 ? await measureTurn(host) : undefined;
          const beforeProbe = events(host).filter((event) => event.type === 'stats').length;
          await command(host, '/fc-live-stats');
          await wait(host, (_screen, list) => list.filter((event) => event.type === 'stats').length > beforeProbe, 'final Git count');
          const finalGit = events(host).filter((event) => event.type === 'stats').at(-1).gitCalls;
          assert.equal(finalGit.length, host.gitCalls.length + (turn?.toolTurnGitLaunches ?? 0), 'Late Git launch outside measured startup or tool turn');
          (report.startup[`${variant.name}/${count ? 'restored40' : 'empty0'}`] ??= []).push({ trial, firstPaintMs: host.startupMs, hookReadyMs: host.hookReadyMs, gitCalls: host.gitCalls, ...host.resources, ...(turn ?? {}) });
        } finally { if (host) await stop(host); }
      }
    }
  }
  const median = (values) => { const sorted = [...values].sort((a, b) => a - b); const mid = Math.floor(sorted.length / 2); return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2; };
  const stats = (values) => { const mid = median(values); return { median: mid, mad: median(values.map((value) => Math.abs(value - mid))), n: values.length }; };
  report.statistics = Object.fromEntries(Object.entries(report.startup).map(([name, samples]) => [name, {
    gitLaunches: stats(samples.map((sample) => sample.gitCalls.length)),
    firstPaintMs: stats(samples.map((sample) => sample.firstPaintMs)),
    hookReadyMs: stats(samples.map((sample) => sample.hookReadyMs)),
    startupCpuMs: stats(samples.map((sample) => cpuMillis(sample.cumulativeCpuTime))),
    rssKiB: stats(samples.map((sample) => sample.rssKiB)),
    ...(samples[0].inputToSettledMs === undefined ? {} : { inputToSettledMs: stats(samples.map((sample) => sample.inputToSettledMs)),
      inputToObservedMs: stats(samples.map((sample) => sample.inputToObservedMs)),
      toolTurnGitLaunches: stats(samples.map((sample) => sample.toolTurnGitLaunches)) }),
    ...(samples[0].idleCpuMs === undefined ? {} : { idleCpuMs: stats(samples.map((sample) => sample.idleCpuMs)),
      idleAnsiBytes: benchmarkWrites ? stats(samples.map((sample) => sample.idleAnsiBytes)) : null }),
  }]));
  report.paired = {};
  for (const state of ['empty0', 'restored40']) {
    for (const [left, right] of [['bare', 'zen'], ['bare', 'filechanges'], ['zen', 'zen+filechanges'], ['zen+published-filechanges', 'zen+filechanges']]) {
      const a = report.startup[`${left}/${state}`], b = report.startup[`${right}/${state}`];
      report.paired[`${right} minus ${left}/${state}`] = {
        hookReadyMs: stats(a.map((sample, i) => b[i].hookReadyMs - sample.hookReadyMs)),
        firstPaintMs: stats(a.map((sample, i) => b[i].firstPaintMs - sample.firstPaintMs)),
        ...(state === 'empty0' ? { inputToSettledMs: stats(a.map((sample, i) => b[i].inputToSettledMs - sample.inputToSettledMs)) } : {
          idleCpuMs: stats(a.map((sample, i) => b[i].idleCpuMs - sample.idleCpuMs)),
          rssKiB: stats(a.map((sample, i) => b[i].rssKiB - sample.rssKiB)),
        }),
      };
    }
  }
  for (const [name, value] of Object.entries(report.statistics)) console.log(`STARTUP ${name}: ${JSON.stringify(value)}`);
  for (const [name, value] of Object.entries(report.paired)) console.log(`PAIRED ${name}: ${JSON.stringify(value)}`);
}
try {
  const registrationStart = performance.now();
  driver = await RexTestDriver.start({ deadlineMs: Math.max(1000, suiteDeadline - Date.now()) });
  report.measurement.privateServerRegistrationMs = Math.round(performance.now() - registrationStart);
  if (!benchmarkOnly) {
    await scenario('fullscreen selection copy', runCopy);
    for (const mode of ['fullscreen', 'regular']) await scenario(`${mode}: persistent empty List`, () => runEmpty(mode));
    await scenario('prompt lifecycle, resume, reload and Clear', runBehavior);
    for (const mode of ['fullscreen', 'regular']) await scenario(`${mode}: List, draft, resize and theme`, () => runList(mode));
  }
  await scenario('startup measurements', measureStartup);
} catch (error) {
  report.failures.push({ name: 'private Rex setup', error: String(error) });
  console.error(`FAIL private Rex setup: ${error.message}`);
} finally {
  for (const host of owned.values()) {
    try { await stop(host); } catch (error) { report.failures.push({ name: `stop ${host.label}`, error: String(error) }); }
  }
  let cleanupComplete = !driver;
  try { if (driver) { report.cleanup = await driver.stop(); cleanupComplete = true; } }
  catch (error) { report.failures.push({ name: 'private Rex cleanup', error: String(error) }); }
  verify('owned Pi processes exited', () => { for (const pid of pids) assert(!alive(pid), `Test-owned Pi process ${pid} leaked`); });
  verify('owned Rex server, broker and fixture removed', () => assert(cleanupComplete && (!driver || !existsSync(driver.root)), `Private fixture retained: ${driver?.root}`));
  if (cleanupComplete && [...pids].every(pid => !alive(pid))) rmSync(root, { recursive: true, force: true });
  else report.retainedRoot = root;
  verify('owned fixture directories removed', () => assert(!existsSync(root), `Fixture retained: ${root}`));
  const changedSources = [...sourceHashes].filter(([file, digest]) => hash(file) !== digest).map(([file]) => file);
  report.measurement.sourcesHeldConstant = !changedSources.length;
  if (changedSources.length) {
    report.measurement.invalidReason = `Sources changed during run: ${changedSources.join(', ')}`;
    report.statistics = {};
    report.paired = {};
  }
  for (const [file, digest] of sourceHashes) verify(`source fingerprint held constant: ${file}`, () => assert.equal(hash(file), digest, `Source changed during test: ${file}`));
}
if (process.env.FC_LIVE_REPORT) {
  assert(process.env.FC_LIVE_REPORT.startsWith('/'), 'FC_LIVE_REPORT must be absolute');
  writeFileSync(process.env.FC_LIVE_REPORT, JSON.stringify(report, null, 2) + '\n');
}
console.log(JSON.stringify(report, null, 2));
if (report.failures.length) process.exitCode = 1;
