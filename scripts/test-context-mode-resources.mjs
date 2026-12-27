#!/usr/bin/env node
/** Verify context-mode v2 integrity guard and real execution lifecycle bounds. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { patch, inspect, DEFAULT_PACKAGE, VERSION, REVISION, APPROVED_FILES } from './patch-context-mode.mjs';

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log(`PASS ${name}`);
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-v2-resources-'));
function copyFixture() {
  const dir = path.join(temp, 'pkg-' + Math.random().toString(36).slice(2));
  fs.mkdirSync(path.join(dir, 'pi'), { recursive: true });
  fs.copyFileSync(path.join(DEFAULT_PACKAGE, 'package.json'), path.join(dir, 'package.json'));
  fs.copyFileSync(path.join(DEFAULT_PACKAGE, 'SHA256SUMS'), path.join(dir, 'SHA256SUMS'));
  for (const rel of Object.keys(APPROVED_FILES)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.copyFileSync(path.join(DEFAULT_PACKAGE, rel), path.join(dir, rel));
  }
  return dir;
}

function isAlive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function loadExtension(workDir) {
  const mod = await import(pathToFileURL(path.join(DEFAULT_PACKAGE, 'pi/index.js')).href);
  const tools = new Map();
  const handlers = new Map();
  mod.default({
    registerTool: t => tools.set(t.name, t),
    on: (ev, fn) => {
      if (!handlers.has(ev)) handlers.set(ev, []);
      handlers.get(ev).push(fn);
    },
    getSettings: () => ({}),
  });
  const ctx = {
    cwd: workDir,
    hasUI: false,
    sessionManager: { getSessionId: () => 'test-session-' + Math.random().toString(36).slice(2) },
  };
  for (const fn of handlers.get('before_agent_start') ?? []) {
    await fn({ prompt: 'test', systemPrompt: '', systemPromptOptions: { sections: {} } }, ctx);
  }
  return {
    tools,
    shutdown: async () => {
      for (const fn of handlers.get('session_shutdown') ?? []) await fn({}, ctx);
    },
  };
}

try {
  await test('read-only check, apply, and restore verify installed package', async () => {
    const checked = inspect(DEFAULT_PACKAGE);
    assert.deepEqual(checked, { version: VERSION, revision: REVISION, state: 'verified', files: Object.keys(APPROVED_FILES).length, valid: true });
    assert.deepEqual(await patch({ mode: 'apply', packageDir: DEFAULT_PACKAGE }), {
      version: VERSION, revision: REVISION, state: 'verified', unchanged: true, recovered: false,
    });
    assert.deepEqual(await patch({ mode: 'restore', packageDir: DEFAULT_PACKAGE }), {
      version: VERSION, revision: REVISION, state: 'verified', unchanged: true,
    });
  });

  await test('missing package, wrong version, drift, and SHA256SUMS mismatch fail closed', () => {
    assert.throws(() => inspect(path.join(temp, 'does-not-exist')), /missing/i);
    const wrongVer = copyFixture();
    fs.writeFileSync(path.join(wrongVer, 'package.json'), JSON.stringify({ name: 'context-mode', version: '1.0.169' }));
    assert.throws(() => inspect(wrongVer), /Unsupported context-mode version/);

    const drifted = copyFixture();
    fs.writeFileSync(path.join(drifted, 'pi/index.js'), '// tampered\n');
    assert.throws(() => inspect(drifted), /drift/i);

    const badSums = copyFixture();
    fs.writeFileSync(path.join(badSums, 'SHA256SUMS'), '0'.repeat(64) + '  pi/index.js\n');
    assert.throws(() => inspect(badSums), /SHA256SUMS mismatch/);
  });

  const workDir = path.join(temp, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  const ext = await loadExtension(workDir);
  try {
    await test('ctx_execute enforces timeout and kills stubborn child process group', async () => {
      const pidFile = path.join(workDir, 'timeout-child.pid');
      await assert.rejects(
        () => ext.tools.get('ctx_execute').execute('t1', {
          language: 'shell',
          code: `sh -c 'echo $$ > "${pidFile}"; exec sleep 30' & wait`,
          timeoutMs: 400,
        }, new AbortController().signal),
        /timed out|TIMEOUT|400/i,
      );
      await delay(300);
      if (fs.existsSync(pidFile)) {
        const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        assert.ok(!isAlive(pid), `child process ${pid} survived timeout`);
      }
    });

    await test('ctx_execute abort cancels and kills child process group', async () => {
      const pidFile = path.join(workDir, 'abort-child.pid');
      const ac = new AbortController();
      const timer = setTimeout(() => ac.abort(), 350);
      try {
        await assert.rejects(
          () => ext.tools.get('ctx_execute').execute('t2', {
            language: 'shell',
            code: `sh -c 'echo $$ > "${pidFile}"; exec sleep 30' & wait`,
            timeoutMs: 10000,
          }, ac.signal),
          /cancel/i,
        );
      } finally {
        clearTimeout(timer);
      }
      await delay(400);
      if (fs.existsSync(pidFile)) {
        const pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
        assert.ok(!isAlive(pid), `child process ${pid} survived abort`);
      }
    });

    await test('ctx_execute background with explicit timeoutMs stops after deadline', async () => {
      const res = await ext.tools.get('ctx_execute').execute('t3', {
        language: 'shell',
        code: 'sleep 30',
        background: true,
        timeoutMs: 500,
      }, new AbortController().signal);
      const match = res.content[0].text.match(/(\d+)/);
      assert.ok(match, `expected background pid in: ${res.content[0].text}`);
      const pid = Number(match[1]);
      await delay(1100);
      assert.ok(!isAlive(pid), `background launcher ${pid} survived timeoutMs`);
    });

    await test('ctx_index, ctx_search, and ctx_batch work in-process', async () => {
      await ext.tools.get('ctx_index').execute('t4', {
        content: '# Check\nVerifyTokenCobalt99 is searchable.\n',
        source: 'resource-smoke',
      }, new AbortController().signal);
      const search = await ext.tools.get('ctx_search').execute('t5', { queries: ['VerifyTokenCobalt99'] }, new AbortController().signal);
      assert.ok(search.content[0].text.includes('VerifyTokenCobalt99'), search.content[0].text);
      const batch = await ext.tools.get('ctx_batch').execute('t6', {
        commands: ['echo cm-v2-batch-ok'],
        queries: ['cm-v2-batch-ok'],
      }, new AbortController().signal);
      assert.ok(batch.content[0].text.includes('cm-v2-batch-ok'), batch.content[0].text);
    });
  } finally {
    await ext.shutdown();
  }

  console.log(JSON.stringify({ passed, version: VERSION, revision: REVISION, livePackage: 'unchanged' }));
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
