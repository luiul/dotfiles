#!/usr/bin/env node
// Source checks by default. --live also checks effective private web config without changing it.
// Stock Pi's catalog and historical evidence stay untouched.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
assert(args.every(arg => !arg.startsWith('--') || arg === '--live'), 'Unknown option');
const repo = resolve(args.find(arg => !arg.startsWith('--')) ?? join(dirname(fileURLToPath(import.meta.url)), '..'));
const piExtensions = resolve(process.env.PI_EXTENSIONS ?? join(homedir(), 'projects/personal/pi-extensions'));
const read = file => readFileSync(join(repo, file), 'utf8');
const readExtensions = file => readFileSync(join(piExtensions, file), 'utf8');
const json = file => JSON.parse(read(file));
const agent = 'pi/.pi/agent/';
const models = json(agent + 'models.json');
assert(!Object.hasOwn(models.providers, 'amazon-bedrock'), 'Retired provider overrides must not return');
// Only the retired map is forbidden. Grove may keep other current or future metadata.
assert(!Object.hasOwn(models.grove ?? {}, 'bedrock'), 'Retired region map must not return');
assert(models.providers['ai-model-router'].models.some(model => model.id === 'Claude Haiku 5.5'));
assert(models.providers['google-vertex'].modelOverrides['gemini-4-hydrogen']);
for (const file of ['settings.json', 'subagents.json', 'hermes-memory-config.json', 'model-guide.json', 'web-search.json', 'pi-blackhole/pi-blackhole-config.json']) {
  assert(!/amazon-bedrock|bedrock-converse|sso-bedrock/i.test(read(agent + file)), file);
}
const hermes = json(agent + 'hermes-memory-config.json');
assert(!Object.hasOwn(hermes, 'childExtensionPaths'), 'Router memory workers must not load retired auth extensions');
const settings = json(agent + 'settings.json');
assert(['ai-model-router', 'google-vertex'].includes(settings.defaultProvider));
assert(settings.enabledModels.some(id => id.startsWith('ai-model-router/')));
assert(settings.enabledModels.some(id => id.startsWith('google-vertex/')));
assert(!existsSync(join(repo, 'pi/.pi/web-search.json')), 'Unused legacy web config must not return');
const web = json(agent + 'web-search.json');
assert.equal(web.summaryModel, 'ai-model-router/GLM 5.3 Flash:off');
assert.equal(web.queryRewriteModel, 'ai-model-router/GPT-6 Luna:low');
const retired = ['aws-sso-refresh.ts', 'bedrock-region-sync.ts', 'bedrock-openai-reasoning.ts'];
for (const file of retired) {
  assert(!existsSync(join(repo, agent, 'extensions', file)), file);
  assert(!existsSync(join(piExtensions, 'extensions', file)), file);
  assert(!existsSync(join(piExtensions, 'extensions/setup', file)), file);
}
assert(!existsSync(join(repo, 'zsh/.zsh_config/funcs_pi_bedrock.zsh')));
for (const file of readdirSync(join(repo, 'zsh/.zsh_config')).filter(file => file.endsWith('.zsh'))) {
  assert(!/sso-bedrock|_pi_bedrock|grove\.bedrock|--provider\s+amazon-bedrock/.test(read('zsh/.zsh_config/' + file)), file);
}
for (const [reader, file] of [[read, 'scripts/bench-pi-setup.mjs'], [read, 'scripts/bench-pi-speed.mjs'], [readExtensions, 'scripts/test-pi-setup-types.mjs']]) {
  for (const entry of retired) assert(!reader(file).includes(entry), `${file}: ${entry}`);
}
assert(!read('brew/Brewfile').includes('uv "pi-model-sync"'));
assert(read('brew/Brewfile').includes('uv "proofd", source: "git+https://github.com/luiul/proofd"'), 'proofd installs must use the published router client');
assert(!read('aws/.aws/config.example').includes('sso-bedrock'));
assert(!/direct Bedrock ids/.test(read(agent + 'AGENTS.md')));
// A shell function shadows AWS, so this exercises precedence without credentials or a browser.
for (const [profile, args, expected] of [['', [], 'sso-bi'], ['existing-profile', [], 'existing-profile'], ['existing-profile', ['explicit-profile'], 'explicit-profile']]) {
  const output = execFileSync('zsh', ['-f', '-c', 'source "$1"; aws() { print -r -- "$*"; }; awslogin "${@:2}"', 'fixture', join(repo, 'zsh/.zsh_config/funcs_aws.zsh'), ...args], {
    encoding: 'utf8', timeout: 5000, env: { ...process.env, AWS_PROFILE: profile },
  });
  assert(output.includes(`sts get-caller-identity --profile ${expected} --query Account --output text`), output);
}
// Match pi-web-access getWebSearchConfigDir precedence. Fixtures include the
// XDG shadow that an explicit PI_CODING_AGENT_DIR in a model probe would hide.
function webConfigPath(env, home, exists) {
  if (env.PI_CODING_AGENT_DIR) return join(env.PI_CODING_AGENT_DIR, 'web-search.json');
  const legacy = join(home, '.pi/web-search.json');
  if (env.XDG_CONFIG_HOME) {
    const xdg = join(env.XDG_CONFIG_HOME, 'pi/web-search.json');
    return exists(xdg) ? xdg : exists(legacy) ? legacy : xdg;
  }
  const current = join(home, '.pi/agent/web-search.json');
  return exists(current) ? current : exists(legacy) ? legacy : current;
}
const home = '/fixture/home';
const current = join(home, '.pi/agent/web-search.json');
const legacy = join(home, '.pi/web-search.json');
const xdg = '/fixture/config/pi/web-search.json';
for (const [env, present, expected] of [
  [{ PI_CODING_AGENT_DIR: '/fixture/explicit', XDG_CONFIG_HOME: '/fixture/config' }, [xdg, current, legacy], '/fixture/explicit/web-search.json'],
  [{ XDG_CONFIG_HOME: '/fixture/config' }, [xdg, current, legacy], xdg],
  [{ XDG_CONFIG_HOME: '/fixture/config' }, [current, legacy], legacy],
  [{ XDG_CONFIG_HOME: '/fixture/config' }, [current], xdg],
  [{}, [current, legacy], current],
  [{}, [legacy], legacy],
  [{}, [], current],
]) {
  assert.equal(webConfigPath(env, home, path => present.includes(path)), expected);
}
console.log('PASS retired provider config, helpers and install entries absent; router and native Vertex retained; Hermes auth paths absent; AWS and web config precedence verified offline');
if (args.includes('--live')) {
  const path = webConfigPath(process.env, homedir(), existsSync);
  console.log(`Effective live web config: ${path}`);
  let effective;
  try { effective = JSON.parse(readFileSync(path, 'utf8')); }
  catch { throw new Error('Cannot read valid effective web config (contents withheld)'); }
  // Read only model selectors. Other keys can contain private credentials.
  assert.equal(effective.summaryModel, web.summaryModel, 'Effective live summary model differs from reviewed config');
  assert.equal(effective.queryRewriteModel, web.queryRewriteModel, 'Effective live query model differs from reviewed config');
  console.log('PASS effective live web model selectors match reviewed router roles');
}
