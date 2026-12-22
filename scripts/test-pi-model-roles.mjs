#!/usr/bin/env node
// Config and invariant checks only. No network, model calls, or live file writes.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';

const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dir = path.join(repo, 'pi/.pi/agent');
const json = name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
const settings = json('settings.json');
const models = json('models.json');
const guide = json('model-guide.json');
const router = models.providers['ai-model-router'];
const vertex = models.providers['google-vertex'];

const roles = {
  'google-vertex/gemini-helium': ['Daily', 'high', 'Fast coding, vision and docs'],
  'ai-model-router/GPT-6.2 Sol': ['Review', 'medium', 'OpenAI second opinions'],
  'ai-model-router/Claude Sonnet 5.5': ['Craft', 'high', 'Writing, UI and >272k context'],
  'ai-model-router/DeepSeek V4.1 Flash': ['Budget', 'high', 'Fast router loops and images'],
};
const scope = Object.keys(roles);

assert.equal(settings.defaultProvider, 'google-vertex');
assert.equal(settings.defaultModel, 'gemini-helium');
// Git intentionally strips the session-wide defaultThinkingLevel. Model pins persist.
assert(settings.defaultThinkingLevel === undefined || settings.defaultThinkingLevel === 'high');
assert.equal(settings.modelThinkingLevels[settings.defaultProvider + '/' + settings.defaultModel], 'high');
assert.deepEqual(settings.enabledModels, scope);
assert(settings.enabledModels.length <= 8, 'Keep Ctrl+P scope compact');
assert.equal(new Set(router.models.map(m => m.id)).size, router.models.length);

// Validate Role | Purpose uniqueness and compat for shortlisted models.
const allCatalog = [
  ...router.models.map(m => ({ ...m, provider: 'ai-model-router' })),
  ...(vertex.models ?? []).map(m => ({ ...m, provider: 'google-vertex' })),
  { id: 'gemini-4-hydrogen', provider: 'google-vertex', name: vertex.modelOverrides['gemini-4-hydrogen']?.name },
];
const roleCounts = new Map();
for (const m of allCatalog) {
  const match = m.name?.match(/^([A-Za-z][A-Za-z0-9-]{0,15})\s*\|\s*\S/);
  if (match) roleCounts.set(match[1], (roleCounts.get(match[1]) ?? 0) + 1);
}
for (const [role, count] of roleCounts) {
  assert.equal(count, 1, `Duplicate Role | Purpose prefix: ${role}`);
}

for (const [key, [role, thinking, description]] of Object.entries(roles)) {
  const slash = key.indexOf('/');
  const provider = key.slice(0, slash), id = key.slice(slash + 1);
  const model = (provider === 'ai-model-router' ? router.models : vertex.models).find(m => m.id === id);
  assert(model, `Missing ${key}`);
  assert.equal(model.name, role + ' | ' + description);
  assert.equal(settings.modelThinkingLevels[key], thinking);
  assert(guide.models[key], `Missing model-guide evidence for ${key}`);
}

const helium = vertex.models.find(m => m.id === 'gemini-helium');
assert(helium.reasoning === true, 'Pi 1.11.0 gemini-helium uses reasoning:true');
assert.equal(helium.compat?.thinkingConfig, 'level');
assert.equal(helium.compat?.requiresToolCallId, true);
assert.equal(helium.compat?.supportsStrictMode, true);
assert.equal(helium.thinkingLevelMap?.high, 'high');
assert.equal(helium.thinkingLevelMap?.xhigh, 'xhigh');

assert.equal(vertex.modelOverrides['gemini-4-hydrogen'].name, 'Gemini 4 Hydrogen');
assert(!Object.hasOwn(settings.modelThinkingLevels, 'google-vertex/gemini-4-argon'));
assert(!Object.hasOwn(vertex.modelOverrides, 'gemini-4-argon'));
assert(router.models.some(m => m.id === 'Kimi K3.1 Pro'), 'Full catalog preserves Kimi K3.1 Pro');
assert(router.models.some(m => m.id === 'Claude Opus 5.5'), 'Full catalog preserves Claude Opus 5.5');
assert(router.models.some(m => m.id === 'DeepSeek V4 Flash'), 'Worker catalog preserves DeepSeek V4 Flash');

// The installed resolver proves scope patterns select the exact four canonical IDs.
const managed = path.join(homedir(), '.pi/agent/install');
const runtimeDir = path.join(managed, 'releases', fs.readFileSync(path.join(managed, 'current-version'), 'utf8').trim(), 'node_modules/@earendil-works/pi-coding-agent');
const { resolveModelScopeFromModels } = await import(path.join(runtimeDir, 'dist/core/model-resolver.js'));
const resolved = resolveModelScopeFromModels(settings.enabledModels, allCatalog);
assert.deepEqual(resolved.diagnostics, []);
assert.deepEqual(resolved.scopedModels.map(({ model }) => model.provider + '/' + model.id), scope);
assert(!resolved.scopedModels.some(({ model }) => model.id === 'DeepSeek V4 Flash'));

// Optional live-settings parity check for the 5 model-policy keys.
const livePath = path.join(homedir(), '.pi/agent/settings.json');
if (fs.existsSync(livePath)) {
  const live = JSON.parse(fs.readFileSync(livePath, 'utf8'));
  assert.equal(live.defaultProvider, settings.defaultProvider);
  assert.equal(live.defaultModel, settings.defaultModel);
  assert.equal(live.defaultThinkingLevel, settings.defaultThinkingLevel ?? 'high');
  assert.deepEqual(live.enabledModels, settings.enabledModels);
  assert.deepEqual(live.modelThinkingLevels, settings.modelThinkingLevels);
}

// Optional real merged settings check, including the specialist project default.
if (process.argv[2]) {
  const project = JSON.parse(fs.readFileSync(path.join(process.argv[2], '.pi/settings.json'), 'utf8'));
  assert.equal(project.defaultProvider, 'google-vertex');
  assert.equal(project.defaultModel, 'gemini-4-argon');
  assert.equal(project.defaultThinkingLevel, 'high');
  assert(!Object.hasOwn(project, 'enabledModels'), 'Project must inherit compact scope');
  const { SettingsManager } = await import(path.join(runtimeDir, 'dist/core/settings-manager.js'));
  const merged = SettingsManager.create(process.argv[2], dir);
  assert.deepEqual(merged.getEnabledModels(), scope);
  assert.equal(merged.getDefaultProvider(), 'google-vertex');
  assert.equal(merged.getDefaultModel(), 'gemini-4-argon');
  for (const [key, [, thinking]] of Object.entries(roles)) {
    const slash = key.indexOf('/');
    assert.equal(merged.getModelThinkingLevel(key.slice(0, slash), key.slice(slash + 1)), thinking, key);
  }
}

const hermes = json('hermes-memory-config.json');
assert.equal(hermes.reviewTransport, 'direct');
assert.equal(hermes.llmModelOverride, 'ai-model-router/GLM 5.3 Flash');
assert.deepEqual(hermes.llmFallbackModels, ['ai-model-router/GPT-6 Luna']);
assert.equal(hermes.llmThinkingOverride, 'off');
const web = json('web-search.json');
assert.equal(web.workflow, 'none');
assert.equal(web.summaryModel, 'ai-model-router/GLM 5.3 Flash:off');
assert.equal(web.queryRewriteModel, 'ai-model-router/GPT-6 Luna:low');
assert(!Object.keys(web).some(k => /key|token|secret/i.test(k)));
const explore = fs.readFileSync(path.join(dir, 'agents/Explore.md'), 'utf8');
assert(explore.includes('model: ai-model-router/GPT-6 Luna'));
assert(explore.includes('thinking: low'));
const blackhole = json('pi-blackhole/pi-blackhole-config.json');
assert.equal(blackhole.sessionFallback, false);
for (const role of ['observer', 'reflector', 'dropper']) {
  assert.equal(blackhole[role + 'Model'].id, 'DeepSeek V4 Flash');
  assert.equal(blackhole[role + 'FallbackModels'][0].id, 'GLM 5.3 Flash');
}
console.log('PASS four-model shortlist, gemini-helium high default, Pi 1.11.0 compat, unique roles, model-guide coverage and worker parity');
