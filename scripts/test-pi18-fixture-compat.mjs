#!/usr/bin/env node
/** Offline regression checks for reviewed fixture guards and benchmark runtime selection. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';

const repo = resolve(import.meta.dirname, '..');
const piExtensions = resolve(process.env.PI_EXTENSIONS ?? join(homedir(), 'projects/personal/pi-extensions'));
const scripts = join(repo, 'scripts');
const extScripts = join(piExtensions, 'scripts');
const source = name => readFileSync(join(scripts, name), 'utf8');
const extSource = name => readFileSync(join(extScripts, name), 'utf8');
const between = (text, start, end) => {
  const from = text.indexOf(start), to = text.indexOf(end, from);
  assert(from >= 0 && to > from, `Missing fixture boundary: ${start} / ${end}`);
  return text.slice(from, to);
};
let checks = 0;
const check = (name, fn) => { fn(); checks++; console.log('PASS ' + name); };

const zen = extSource('test-zen-live.mjs');
const zenGuard = between(zen, 'const repo =', 'const owned =');
const setupGuard = between(source('bench-pi-setup.mjs'), 'const version =', 'const contextMode =');
for (const version of ['1.10.0', '1.9.0', '1.9.2']) {
  for (const [name, code] of [['Zen', zenGuard], ['setup benchmark', setupGuard]]) {
    check(`${name} ${version === '1.10.0' ? 'accepts' : 'rejects'} Pi ${version}`, () => {
      const run = () => runInNewContext(code.replaceAll('import.meta.url', JSON.stringify(pathToFileURL(join(extScripts, 'test-zen-live.mjs')).href)), {
        assert, join, dirname, resolve, fileURLToPath, homedir,
        readFileSync: () => version, process: { env: {}, versions: {} },
      });
      if (version === '1.10.0') run(); else assert.throws(run, /verify/i);
    });
  }
}
const fixtureGuard = between(extSource('fixtures/zen-live.ts'), 'const componentPath =', 'const { ToolExecutionComponent }')
  .replace('process.env.ZEN_LIVE_TOOL_COMPONENT!', 'process.env.ZEN_LIVE_TOOL_COMPONENT');
for (const version of ['1.10.0', '1.9.2']) {
  check(`Zen probe checks the selected package version ${version}`, () => {
    const run = () => runInNewContext(fixtureGuard, {
      assert, join, dirname,
      process: { env: { ZEN_LIVE_TOOL_COMPONENT: '/fixture/dist/modes/interactive/components/tool-execution.js' } },
      readFileSync: () => JSON.stringify({ version }),
    });
    if (version === '1.10.0') run(); else assert.throws(run, /1\.10\.0/);
  });
}

const managedVersion = readFileSync(join(homedir(), '.pi/agent/install/current-version'), 'utf8').trim();
const installedRoot = join(homedir(), '.pi/agent/install/releases', managedVersion, 'node_modules/@earendil-works/pi-coding-agent');
for (const [name, cliName, end] of [
  ['bench-pi-speed.mjs', 'runtime', 'const bolt='],
  ['bench-pi-cache-provider.mjs', 'cli', 'const root='],
]) {
  const text = source(name);
  const runtimeCode = between(text, 'const version=', end);
  check(`${name} pins one managed release for CLI and skills`, () => {
    let reads = 0;
    const live = join(homedir(), '.pi/agent');
    const result = runInNewContext(runtimeCode + `\n({version,runtimeRoot,cli:${cliName}})`, {
      join, live, fs: { readFileSync(path, encoding) {
        assert.equal(path, join(live, 'install/current-version'));
        assert.equal(encoding, 'utf8'); reads++; return managedVersion + '\n';
      } },
    });
    assert.equal(reads, 1, 'Resolve current-version once per run');
    assert.equal(result.version, managedVersion);
    assert.equal(result.runtimeRoot, installedRoot);
    assert.equal(result.cli, join(installedRoot, 'dist/cli.js'));
    const skillDeclaration = text.match(/const (?:skillScript|script)=(`[^`]+`);/);
    assert(skillDeclaration, 'Missing skills loader script');
    const skillScript = runInNewContext(skillDeclaration[1], { runtimeRoot: result.runtimeRoot, live, source: repo });
    assert(skillScript.includes(`from '${installedRoot}/dist/core/skills.js'`));
    assert(!/releases\/1\.6\.0/.test(text), 'Removed release must not remain in benchmark paths');
    assert(text.includes('JSON.stringify({pi:version,'), 'Report must name the selected Pi version');
  });
}
const skills = await import(pathToFileURL(join(installedRoot, 'dist/core/skills.js')).href);
check('The selected installed release exports loadSkills', () => assert.equal(typeof skills.loadSkills, 'function'));
console.log(`${checks} offline fixture compatibility checks passed; Pi ${managedVersion}`);
