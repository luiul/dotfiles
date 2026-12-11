#!/usr/bin/env node
// Real installed SDK and CLI in a private copy. Cloud calls require PI_PROVIDER_LIVE_TEST=1.
import assert from 'node:assert/strict';
import { before, after, test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { patch, installerLock } from './patch-pi-providers.mjs';
import { approved, defaultPackage, inspect, sha } from '../pi/.pi/agent/patches/provider-allowlist/check.mjs';
import { RexTestDriver } from './rex-test-driver.mjs';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-provider-test-'));
const source = defaultPackage();
const pkg = path.join(root, 'node_modules/@earendil-works/pi-coding-agent');
const agentDir = path.join(root, 'agent');
const launcher = path.join(agentDir, 'bin/pi');
const env = { ...process.env, HOME: root, PI_CODING_AGENT_DIR: agentDir, PI_CONFIG_DIR: agentDir, PI_OFFLINE: '1', AWS_PROFILE: 'unrelated-data-profile' };
// Never inherit real cloud credentials into a fixture.
for (const key of Object.keys(env)) if (/^(AWS_|GOOGLE_|GCLOUD_|ANTHROPIC_|OPENAI_|AI_MODEL_ROUTER_)/.test(key)) delete env[key];
env.AWS_PROFILE = 'unrelated-data-profile';
const importFile = rel => import(pathToFileURL(path.join(pkg, rel)).href);
const read = file => fs.readFileSync(file, 'utf8');
const json = (file, value) => fs.writeFileSync(file, JSON.stringify(value));
async function run(args, childEnv = env, input, command = process.execPath) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: root, env: childEnv, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('Fixture deadline exceeded')); }, 25000);
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    try {
      if (input === undefined) child.stdin.end();
      else child.stdin.end(input);
    } catch (error) { child.kill('SIGKILL'); clearTimeout(timer); reject(error); }
  });
}
let runtime, sdk, model, AuthStorage, ModelRuntime;
before(async () => {
  fs.mkdirSync(path.dirname(pkg), { recursive: true });
  fs.cpSync(source, pkg, { recursive: true });
  // Sibling symlinks share read-only dependencies, not the package under test.
  const dependencies = path.resolve(source, '../..');
  for (const entry of fs.readdirSync(dependencies)) {
    if (entry === '@earendil-works' || entry === '.bin') continue;
    fs.symlinkSync(path.join(dependencies, entry), path.join(root, 'node_modules', entry));
  }
  for (const entry of fs.readdirSync(path.dirname(source))) {
    if (entry !== 'pi-coding-agent') fs.symlinkSync(path.join(path.dirname(source), entry), path.join(path.dirname(pkg), entry));
  }
  fs.mkdirSync(path.dirname(launcher), { recursive: true });
  fs.copyFileSync(path.join(os.homedir(), '.pi/agent/bin/pi'), launcher);
  // A previous deployed patch is also a valid starting point for this suite.
  patch({ pkg, launcher, mode: 'restore' });
  fs.cpSync(path.join(repo, 'pi/.pi/agent/patches/provider-allowlist'), path.join(agentDir, 'patches/provider-allowlist'), { recursive: true });
  fs.mkdirSync(path.join(agentDir, 'install/releases'), { recursive: true });
  fs.writeFileSync(path.join(agentDir, 'install/current-version'), approved.version + '\n');
  fs.symlinkSync(root, path.join(agentDir, 'install/releases', approved.version));
  fs.mkdirSync(path.join(root, 'node_modules/.bin'), { recursive: true });
  fs.symlinkSync(path.join(pkg, 'dist/bundle/cli.js'), path.join(root, 'node_modules/.bin/pi'));
  const script = `import {ModelRuntime} from ${JSON.stringify(pathToFileURL(path.join(pkg, 'dist/core/model-runtime.js')).href)}; const r=await ModelRuntime.create({modelsPath:null,authPath:${JSON.stringify(path.join(root, 'empty-auth.json'))}}); console.log(JSON.stringify(r.getProviders().map(p=>p.id)));`;
  const baseline = await run(['--input-type=module', '-e', script]);
  assert.equal(baseline.code, 0, baseline.stderr);
  assert(JSON.parse(baseline.stdout).includes('amazon-bedrock'), 'Regression baseline must expose the retired provider');
  patch({ pkg, launcher, mode: 'apply' });
  ({ ModelRuntime } = await importFile('dist/core/model-runtime.js'));
  ({ AuthStorage } = await importFile('dist/core/auth-storage.js'));
  sdk = await importFile('dist/index.js');
  model = { id: 'fixture-router', name: 'Fixture', api: 'openai-completions', reasoning: false, input: ['text'], cost: { input: 1, output: 2, cacheRead: 0.5, cacheWrite: 0 }, contextWindow: 32000, maxTokens: 128 };
  json(path.join(agentDir, 'models.json'), { providers: {
    'ai-model-router': { baseUrl: 'http://127.0.0.1:1/v1', api: 'openai-completions', apiKey: 'fixture', models: [model] },
    'amazon-bedrock': { apiKey: 'fixture', models: [{ ...model, id: 'excluded' }] },
    'excluded-custom': { apiKey: 'fixture', api: 'openai-completions', baseUrl: 'http://127.0.0.1:1', models: [model] },
  } });
  json(path.join(agentDir, 'settings.json'), { defaultProvider: 'ai-model-router', defaultModel: model.id, defaultThinkingLevel: 'off' });
  runtime = await ModelRuntime.create({ modelsPath: path.join(agentDir, 'models.json'), credentials: AuthStorage.inMemory() });
});
after(() => fs.rmSync(root, { recursive: true, force: true }));

test('patch is version-pinned, idempotent and reversible', () => {
  const snapshot = Object.fromEntries(Object.keys(approved.files).map(name => [name, sha(fs.readFileSync(path.join(pkg, name)))]));
  patch({ pkg, launcher, mode: 'apply' });
  patch({ pkg, launcher, mode: 'check' });
  assert.deepEqual(Object.fromEntries(Object.keys(snapshot).map(name => [name, sha(fs.readFileSync(path.join(pkg, name)))])), snapshot);
  const metadata = read(path.join(pkg, 'package.json'));
  try {
    for (const version of ['1.9.0', '1.9.2']) {
      json(path.join(pkg, 'package.json'), { name: '@earendil-works/pi-coding-agent', version });
      assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /Unreviewed Pi version/);
      assert.deepEqual(Object.fromEntries(Object.keys(snapshot).map(name => [name, sha(fs.readFileSync(path.join(pkg, name)))])), snapshot);
    }
  } finally { fs.writeFileSync(path.join(pkg, 'package.json'), metadata); }
  patch({ pkg, launcher, mode: 'restore' });
  for (const [name, hashes] of Object.entries(approved.files)) assert.equal(sha(fs.readFileSync(path.join(pkg, name))), hashes.original);
  patch({ pkg, launcher, mode: 'apply' });
});

test('maintenance shares the managed updater lock', () => {
  const managed = path.join(root, 'managed-install/releases', approved.version, 'node_modules/@earendil-works/pi-coding-agent');
  fs.mkdirSync(managed, { recursive: true });
  fs.copyFileSync(path.join(pkg, 'package.json'), path.join(managed, 'package.json'));
  fs.symlinkSync(path.join(root, 'node_modules/proper-lockfile'), path.resolve(managed, '../../proper-lockfile'));
  const release = installerLock(managed);
  try { assert.throws(() => installerLock(managed), /already being held/); }
  finally { release(); }
  const again = installerLock(managed);
  again();
});

test('patch refuses a concurrent maintenance lock and rejects linked targets', () => {
  const lock = path.join(pkg, '.provider-patch-lock');
  fs.mkdirSync(lock);
  try { assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /EEXIST/); }
  finally { fs.rmdirSync(lock); }
  const file = path.join(pkg, Object.keys(approved.files)[0]);
  const bytes = fs.readFileSync(file), backup = path.join(root, 'linked-runtime.js');
  fs.renameSync(file, backup);
  fs.symlinkSync(backup, file);
  try { assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /linked or non-file/); }
  finally { fs.unlinkSync(file); fs.renameSync(backup, file); }
  fs.linkSync(file, backup);
  try { assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /linked or non-file/); }
  finally { fs.unlinkSync(backup); }
  assert.deepEqual(fs.readFileSync(file), bytes);
  const core = path.join(pkg, 'dist/core'), moved = path.join(root, 'external-core');
  fs.renameSync(core, moved);
  fs.symlinkSync(moved, core);
  try { assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /linked patch directory/); }
  finally { fs.unlinkSync(core); fs.renameSync(moved, core); }
});

test('concurrent edits survive a failed multi-file patch and prior writes roll back', () => {
  patch({ pkg, launcher, mode: 'restore' });
  const first = fs.realpathSync(path.join(pkg, Object.keys(approved.files)[0]));
  const second = fs.realpathSync(path.join(pkg, Object.keys(approved.files)[1]));
  const before = read(second), originalRename = fs.renameSync;
  fs.renameSync = function(from, to) {
    const result = originalRename(from, to);
    if (to === first && String(from).includes('.providers-')) fs.writeFileSync(second, before + '\n// concurrent owner');
    return result;
  };
  try {
    assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /changed concurrently/);
    assert.equal(read(second), before + '\n// concurrent owner');
    assert.equal(sha(fs.readFileSync(first)), approved.files[Object.keys(approved.files)[0]].original);
  } finally {
    fs.renameSync = originalRename;
    fs.writeFileSync(second, before);
    patch({ pkg, launcher, mode: 'apply' });
  }
});

test('a preexisting temporary file is preserved on write failure', () => {
  patch({ pkg, launcher, mode: 'restore' });
  const file = path.join(pkg, Object.keys(approved.files)[0]);
  const collision = file + '.providers-' + process.pid;
  fs.writeFileSync(collision, 'preserve');
  try {
    assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /EEXIST/);
    assert.equal(read(collision), 'preserve');
    for (const [name, hashes] of Object.entries(approved.files)) assert.equal(sha(fs.readFileSync(path.join(pkg, name))), hashes.original);
  } finally { fs.unlinkSync(collision); patch({ pkg, launcher, mode: 'apply' }); }
});

test('approved partial package state can recover without touching unrelated files', () => {
  const first = Object.keys(approved.files)[0], before = fs.readFileSync(path.join(pkg, first));
  patch({ pkg, launcher, mode: 'restore' });
  fs.writeFileSync(path.join(pkg, first), before);
  assert.throws(() => patch({ pkg, launcher, mode: 'check' }), /missing or changed/);
  patch({ pkg, launcher, mode: 'apply' });
  inspect(pkg, true);
});

test('source drift and launcher drift fail before any package writes', () => {
  const name = Object.keys(approved.files).at(-1), file = path.join(pkg, name), before = read(file);
  fs.writeFileSync(file, before + '\n// drift');
  const bytes = Object.fromEntries(Object.keys(approved.files).map(n => [n, read(path.join(pkg, n))]));
  assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /missing or changed/);
  for (const [n, content] of Object.entries(bytes)) assert.equal(read(path.join(pkg, n)), content);
  fs.writeFileSync(file, before);
  const launchBefore = read(launcher);
  fs.writeFileSync(launcher, launchBefore + '\n# drift');
  assert.throws(() => patch({ pkg, launcher, mode: 'apply' }), /Unreviewed Pi launcher/);
  assert.equal(read(file), before);
  fs.writeFileSync(launcher, launchBefore);
});

test('cached, configured and ambient-auth providers cannot return on refresh', async () => {
  assert.deepEqual(runtime.getProviders().map(p => p.id).sort(), ['ai-model-router', 'google-vertex']);
  assert.deepEqual(runtime.getModels('ai-model-router')[0].cost, model.cost);
  assert(runtime.getModels('google-vertex').length > 0);
  assert.equal(runtime.getModel('amazon-bedrock', 'excluded'), undefined);
  assert.equal(await runtime.checkAuth('amazon-bedrock'), undefined);
  await runtime.refresh({ allowNetwork: false });
  await runtime.refresh({ providers: ['amazon-bedrock', 'excluded-custom'], allowNetwork: false });
  assert(runtime.getAvailableSnapshot().every(m => ['ai-model-router', 'google-vertex'].includes(m.provider)));
  assert.equal(runtime.getProvider('amazon-bedrock'), undefined);
  assert.equal(runtime.getProvider('excluded-custom'), undefined);
});

test('config, native, legacy and virtual registrations cannot restore excluded providers', async () => {
  for (const id of ['amazon-bedrock', 'excluded-custom', 'llama.cpp', 'google-ai-ultra', 'radius']) {
    runtime.registerNativeProvider({ id });
    runtime.registerProvider(id, { apiKey: 'fixture', models: [model] });
    runtime.registerVirtualModel({ provider: id, id: 'virtual' });
    assert.equal(runtime.getProvider(id), undefined);
    assert.equal(runtime.getRegisteredProviderConfig(id), undefined);
    assert.equal(runtime.getRegisteredNativeProvider(id), undefined);
    runtime.unregisterProvider(id);
  }
  await runtime.refresh({ allowNetwork: false });
  assert(runtime.getModels().every(m => ['ai-model-router', 'google-vertex'].includes(m.provider)));
});

test('only the allowed catalog is read or fetched even with excluded cached entries', async () => {
  const requested = [], accessed = [];
  const server = http.createServer((req, res) => { requested.push(req.url); res.writeHead(404); res.end(); });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { InMemoryCodingAgentModelsStore } = await importFile('dist/core/models-store.js');
  const store = new InMemoryCodingAgentModelsStore();
  await store.write('amazon-bedrock', { models: [{ ...model, provider: 'amazon-bedrock' }], lastModified: Date.now() + 86400000 });
  const cached = await store.read('amazon-bedrock');
  const tracked = { read: async (...args) => { accessed.push(args[0]); return store.read(...args); }, write: (...args) => store.write(...args), delete: (...args) => store.delete(...args) };
  try {
    const r = await ModelRuntime.create({ modelsPath: path.join(agentDir, 'models.json'), credentials: AuthStorage.inMemory({ 'google-vertex': { type: 'api_key', key: 'fixture' }, 'amazon-bedrock': { type: 'api_key', key: 'fixture' } }), modelsStore: tracked, allowModelNetwork: true, catalogBaseUrl: `http://127.0.0.1:${server.address().port}` });
    await r.refresh({ force: true, allowNetwork: true });
    assert(requested.length > 0, 'An allowed network refresh must actually run');
    assert(requested.every(url => url.startsWith('/api/models/providers/google-vertex?')), JSON.stringify(requested));
    assert(!accessed.includes('amazon-bedrock'));
    assert.deepEqual(await store.read('amazon-bedrock'), cached, 'Historical cache must not be rewritten');
    assert.deepEqual(r.getProviders().map(p => p.id).sort(), ['ai-model-router', 'google-vertex']);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('the real all-model picker has no excluded entries after toggling scope', async () => {
  const { ModelSelectorComponent } = await importFile('dist/modes/interactive/components/model-selector.js');
  const { initTheme } = await importFile('dist/modes/interactive/theme/theme.js');
  initTheme('dark');
  const current = runtime.getModels('ai-model-router')[0];
  const excluded = { model: { ...current, provider: 'amazon-bedrock' }, thinkingLevel: 'off' };
  const selector = new ModelSelectorComponent({ requestRender() {} }, current, runtime, [excluded, { model: current, thinkingLevel: 'off' }], () => {}, () => {});
  try {
    assert(selector.activeModels.every(item => ['ai-model-router', 'google-vertex'].includes(item.provider)));
    selector.scope = 'all';
    selector.loadModelsFromSnapshot();
    assert(selector.allModels.length > 0);
    assert(selector.allModels.every(item => ['ai-model-router', 'google-vertex'].includes(item.provider)));
    assert(selector.activeModels.every(item => ['ai-model-router', 'google-vertex'].includes(item.provider)));
    selector.scope = 'scoped';
    selector.loadModelsFromSnapshot();
    assert(selector.activeModels.every(item => ['ai-model-router', 'google-vertex'].includes(item.provider)));
  } finally {
    selector.closed = true;
    selector.refreshAbortController.abort();
    clearTimeout(selector.refreshTimeout);
  }
});

test('SDK worker setup and history fallback preserve historical messages', async () => {
  const settingsManager = sdk.SettingsManager.inMemory({ defaultProvider: 'ai-model-router', defaultModel: model.id, defaultThinkingLevel: 'off' });
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd: root, agentDir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, noThemes: true });
  await resourceLoader.reload();
  const history = sdk.SessionManager.inMemory(root);
  history.appendModelChange('amazon-bedrock', 'historical-model');
  history.appendMessage({ role: 'user', content: 'Keep historical input', timestamp: 1 });
  const originalBranch = structuredClone(history.getBranch());
  const historicalPath = path.join(root, 'historical-session.jsonl');
  const historicalBytes = JSON.stringify({ type: 'session', version: 3, id: '01234567-89ab-4cde-8f01-23456789abcd', timestamp: '2026-01-01T00:00:00.000Z', cwd: root }) + '\n' + history.getBranch().map(entry => JSON.stringify(entry)).join('\n') + '\n';
  fs.writeFileSync(historicalPath, historicalBytes);
  const storedHistory = sdk.SessionManager.open(historicalPath);
  const worker = await sdk.createAgentSession({ cwd: root, agentDir, settingsManager, resourceLoader, sessionManager: storedHistory, scopedModels: [{ model: { ...model, provider: 'amazon-bedrock' } }, { model: { ...model, provider: 'ai-model-router' } }], noTools: true });
  try {
    assert.equal(worker.session.model.provider, 'ai-model-router');
    assert(worker.session.scopedModels.every(item => item.model.provider === 'ai-model-router'));
    worker.session.setScopedModels([{ model: { ...model, provider: 'amazon-bedrock' } }, { model: { ...model, provider: 'ai-model-router' } }]);
    assert(worker.session.scopedModels.every(item => item.model.provider === 'ai-model-router'));
    assert.match(worker.modelFallbackMessage, /Could not restore model amazon-bedrock\/historical-model/);
    assert.deepEqual(storedHistory.getBranch().slice(0, originalBranch.length), originalBranch);
    assert(read(historicalPath).startsWith(historicalBytes), 'Historical session bytes must remain an unchanged prefix');
    assert(worker.session.messages.some(m => m.role === 'user' && m.content === 'Keep historical input'));
    assert.equal(worker.session.modelRuntime.getProvider('amazon-bedrock'), undefined);
    await assert.rejects(() => worker.session.setModel({ ...model, provider: 'amazon-bedrock' }), /No API key/);
    await worker.session.setModel({ ...model, provider: 'ai-model-router' });
    assert.equal(worker.session.model.id, model.id);
  } finally { worker.session.dispose(); }
  await assert.rejects(() => sdk.createAgentSession({ model: { ...model, provider: 'amazon-bedrock' } }), /not supported/);
});

test('allowed router and Vertex transports still complete and report cache reads', async () => {
  const { createAssistantMessageEventStream } = await import(pathToFileURL(path.join(root, 'node_modules/@earendil-works/pi-ai/dist/index.js')).href);
  const calls = [];
  const r = await ModelRuntime.create({ modelsPath: null, credentials: AuthStorage.inMemory() });
  for (const provider of ['ai-model-router', 'google-vertex']) {
    r.registerProvider(provider, {
      baseUrl: 'http://fixture.invalid', api: 'fixture', apiKey: 'fixture', models: [{ ...model, api: 'fixture' }],
      streamSimple(selected) {
        calls.push(selected.provider);
        const stream = createAssistantMessageEventStream();
        queueMicrotask(() => {
          stream.push({ type: 'done', reason: 'stop', message: { role: 'assistant', provider: selected.provider, model: selected.id, api: selected.api, timestamp: 1, content: [{ type: 'text', text: 'fixture OK' }], stopReason: 'stop', usage: { input: 1, output: 1, cacheRead: 4, cacheWrite: 0, totalTokens: 6, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } } });
          stream.end();
        });
        return stream;
      },
    });
  }
  await r.refresh({ allowNetwork: false });
  for (const provider of ['ai-model-router', 'google-vertex']) {
    const result = await r.completeSimple(r.getModel(provider, model.id), { messages: [{ role: 'user', content: 'fixture', timestamp: 1 }] });
    assert.equal(result.stopReason, 'stop');
    assert.equal(result.provider, provider);
    assert.equal(result.usage.cacheRead, 4);
  }
  assert.deepEqual(calls, ['ai-model-router', 'google-vertex']);
});

test('bundled CLI rejects explicit excluded selection without a model request', async () => {
  const args = [path.join(pkg, 'dist/bundle/cli.js'), '--offline', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-mcp', '--no-tools', '--no-session', '--no-approve'];
  const listing = await run([...args, '--list-models']);
  assert.equal(listing.code, 0, listing.stderr);
  assert.match(listing.stdout, /ai-model-router/);
  assert(!listing.stdout.includes('amazon-bedrock'));
  const excluded = await run([...args, '--provider', 'amazon-bedrock', '--model', 'excluded', '-p', 'Do not send']);
  assert.notEqual(excluded.code, 0);
  assert.match(excluded.stderr, /not found|Unknown provider|No models|No model/i);
});

test('bundled startup keeps built-in extensions enabled without restoring excluded providers', async () => {
  const fixture = path.join(root, 'registration-probe.ts');
  fs.writeFileSync(fixture, `export default function(pi) { pi.on('session_start', (_event, ctx) => { const models = ctx.modelRegistry.getAll(); if (models.some(model => !['ai-model-router','google-vertex'].includes(model.provider))) throw new Error('Excluded provider returned'); ctx.ui.notify('REGISTRY_POLICY_READY', 'info'); }); }`);
  const result = await run([path.join(pkg, 'dist/bundle/cli.js'), '--offline', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-mcp', '--no-tools', '--no-session', '--no-approve', '--mode', 'rpc', '-e', fixture], env, JSON.stringify({ id: 'ready', type: 'get_state' }) + '\n');
  assert.equal(result.code, 0, result.stderr);
  assert(!/Extension .*error|Failed to load|Excluded provider returned/.test(result.stdout + result.stderr), result.stdout + result.stderr);
  const records = result.stdout.split('\n').filter(Boolean).map(JSON.parse);
  assert(records.some(record => record.type === 'response' && record.id === 'ready' && record.success));
});

test('private Rex exercises both picker scopes, selection, resize and exit', { timeout: 70000 }, async () => {
  const driver = await RexTestDriver.start({ deadlineMs: 60000 });
  const fixture = path.join(root, 'fixture.ts');
  const vertex = { ...model, id: 'fixture-vertex', name: 'Vertex fixture' };
  const stateFile = path.join(root, 'terminal-state.json');
  fs.writeFileSync(fixture, `import {writeFileSync} from 'node:fs'; export default function(pi) { for(const [provider, model] of ${JSON.stringify([['ai-model-router', model], ['google-vertex', vertex]])}) pi.registerProvider(provider, {api:'openai-completions',baseUrl:'http://fixture.invalid',apiKey:'fixture',models:[model]}); pi.registerCommand('fixture-state',{handler:(_args,ctx)=>writeFileSync(${JSON.stringify(stateFile)},JSON.stringify({provider:ctx.model.provider,id:ctx.model.id}))}); }`);
  const settings = read(path.join(agentDir, 'settings.json'));
  json(path.join(agentDir, 'settings.json'), { defaultProvider: 'ai-model-router', defaultModel: model.id, enabledModels: ['ai-model-router/' + model.id], quietStartup: true, radiusIntroShown: true, cacheWarming: 'off', theme: 'dark' });
  const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
  let capture = () => '';
  async function wait(fn) {
    const end = Date.now() + 15000;
    do { const result = fn(); if (result) return result; await delay(100); } while (Date.now() < end);
    throw new Error('Terminal fixture readiness deadline exceeded\n' + capture());
  }
  try {
    const host = driver.create({ command: ['/bin/sh', launcher, '--offline', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-mcp', '--no-tools', '--no-session', '-e', fixture], cwd: root, env, columns: 120, rows: 40 });
    const screen = () => driver.capture(host);
    capture = screen;
    const send = async command => { driver.text(host, command); await delay(100); driver.key(host, 'escape'); driver.key(host, 'enter'); };
    await wait(() => screen().includes('fixture-router'));
    await send('/model');
    await wait(() => screen().includes('Scope:'));
    assert(!screen().includes('amazon-bedrock'));
    driver.key(host, 'tab');
    await wait(() => screen().includes('fixture-vertex'));
    assert(!screen().includes('amazon-bedrock'));
    assert(!screen().includes('excluded-custom'));
    driver.text(host, 'fixture-vertex');
    await delay(100);
    driver.key(host, 'enter');
    await wait(() => !screen().includes('Scope:') && screen().includes('fixture-vertex'));
    await send('/fixture-state');
    await wait(() => fs.existsSync(stateFile));
    assert.deepEqual(JSON.parse(read(stateFile)), { provider: 'google-vertex', id: 'fixture-vertex' });
    driver.resize(host, 40, 24);
    await wait(() => screen().includes('fixture-vertex'));
    assert(!/Failed to load|Extension error/.test(screen()));
    driver.key(host, 'ctrl+d');
    const exit = await wait(() => driver.method(host, 'process').last_exit);
    assert.equal(exit.exit_code, 0);
  } finally {
    await driver.stop();
    fs.writeFileSync(path.join(agentDir, 'settings.json'), settings);
  }
});

test('real router and native Vertex preserve read-tool calls and warm requests', { skip: process.env.PI_PROVIDER_LIVE_TEST !== '1', timeout: 240000 }, async () => {
  const { ReadOnlyAuthStorage } = await importFile('dist/core/auth-storage.js');
  const liveAgent = path.join(os.homedir(), '.pi/agent');
  const config = JSON.parse(read(path.join(liveAgent, 'models.json')));
  // Keep model contracts and auth unchanged, but bound the fixture output.
  for (const selected of config.providers['ai-model-router'].models) selected.maxTokens = Math.min(selected.maxTokens, 256);
  config.providers['google-vertex'].modelOverrides['gemini-4-argon'].maxTokens = 256;
  const configFile = path.join(root, 'live-models.json');
  json(configFile, config);
  const auth = new ReadOnlyAuthStorage(path.join(liveAgent, 'auth.json'));
  const liveRuntime = await ModelRuntime.create({ modelsPath: configFile, credentials: auth });
  const input = path.join(root, 'read-fixture.txt');
  fs.writeFileSync(input, 'PROVIDER_ALLOWLIST_FIXTURE_OK');
  const settingsManager = sdk.SettingsManager.inMemory({ cacheWarming: 'off', compaction: { enabled: false }, retry: { enabled: false } });
  const resourceLoader = new sdk.DefaultResourceLoader({ cwd: root, agentDir, settingsManager, noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, noThemes: true, systemPrompt: 'Use the read tool when asked. Return short answers. ' + 'Reference material for the repeated request. '.repeat(500) });
  await resourceLoader.reload();
  for (const [provider, id] of [['ai-model-router', 'GPT-6.1 Sol'], ['google-vertex', 'gemini-4-argon']]) {
    const selected = liveRuntime.getModel(provider, id);
    assert(selected);
    const { session } = await sdk.createAgentSession({ cwd: root, agentDir, modelRuntime: liveRuntime, model: selected, settingsManager, resourceLoader, sessionManager: sdk.SessionManager.inMemory(root), tools: ['read'], thinkingLevel: 'off' });
    let reads = 0;
    session.subscribe(event => { if (event.type === 'tool_execution_end' && event.toolName === 'read' && !event.isError) reads++; });
    const deadline = setTimeout(() => session.abort(), 100000);
    try {
      await session.prompt(`Read ${input}. Reply with its exact contents only.`);
      assert(reads > 0, 'Provider must complete a real read-tool call');
      const first = session.messages.filter(m => m.role === 'assistant');
      assert(first.length > 0 && first.every(m => m.provider === provider && m.model === id && m.stopReason !== 'error'));
      assert.match(session.getLastAssistantText(), /PROVIDER_ALLOWLIST_FIXTURE_OK/);
      const before = session.messages.length;
      await session.prompt('Repeat the same exact contents. No tool call is needed.');
      const warm = session.messages.slice(before).filter(m => m.role === 'assistant');
      assert(warm.length > 0 && warm.every(m => m.provider === provider && m.model === id && m.stopReason === 'stop'));
      assert.match(session.getLastAssistantText(), /PROVIDER_ALLOWLIST_FIXTURE_OK/);
      const cacheRead = warm.reduce((sum, m) => sum + m.usage.cacheRead, 0);
      console.log(`LIVE ${provider}/${id}: read calls=${reads}, warm cacheRead=${cacheRead}`);
      assert(cacheRead > 0, 'Warm request must report cache reads');
    } finally { clearTimeout(deadline); await session.abort(); session.dispose(); }
  }
});

test('managed launcher starts the patched CLI and blocks a replaced runtime', async () => {
  const started = await run([launcher, '--offline', '--no-extensions', '--no-skills', '--no-prompt-templates', '--no-context-files', '--no-mcp', '--list-models'], env, undefined, '/bin/sh');
  assert.equal(started.code, 0, started.stderr);
  assert.match(started.stdout, /ai-model-router/);
  assert(!started.stdout.includes('amazon-bedrock'));
  const file = path.join(pkg, Object.keys(approved.files)[0]), bytes = fs.readFileSync(file);
  fs.writeFileSync(file, bytes.toString() + '\n// reinstall drift');
  try {
    const result = await run([launcher, '--version'], env, undefined, '/bin/sh');
    assert.notEqual(result.code, 0);
    assert.equal(result.stdout, '');
    assert.match(result.stderr, /missing or changed/);
  } finally { fs.writeFileSync(file, bytes); }
  inspect(pkg, true);
});
