#!/usr/bin/env node
/** Focused tests for pi/.local/bin/ve-render. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const veRender = path.join(root, 'pi', '.local', 'bin', 've-render');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'test-ve-render-'));

try {
  const fakeHome = path.join(tmpRoot, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  const kitPath = path.join(
    os.homedir(),
    '.pi/agent/git/github.com/nicobailon/visual-explainer/plugins/visual-explainer/kit/render.mjs',
  );
  assert(fs.existsSync(kitPath), `Missing visual-explainer kit at ${kitPath}`);

  const srcGood = path.join(tmpRoot, 'sample-linear.src.html');
  fs.writeFileSync(
    srcGood,
    `<!doctype html>
<html lang="en" data-register="paper">
<head>
<title>Sample Linear</title>
<link rel="stylesheet" href="kit.css" data-ve-kit>
</head>
<body>
<main>
  <h1>Sample Linear</h1>
  <section id="flow">
    <h2>Flow</h2>
    <figure>
      <div class="frame">
        <pre class="mermaid" aria-label="Simple two-step flow">flowchart LR
  A[Input] --> B[Output]</pre>
      </div>
      <figcaption><span class="fig-n">Fig. 1</span> Auto-sized Mermaid flow.</figcaption>
    </figure>
    <figure>
      <ve-flow label="Two-box flow">
        <ve-node id="a" at="1 1">Alpha</ve-node>
        <ve-node id="b" at="2 1">Beta</ve-node>
        <ve-edge from="a" to="b" label="next"/>
      </ve-flow>
      <figcaption><span class="fig-n">Fig. 2</span> Simple ve-flow.</figcaption>
    </figure>
  </section>
</main>
</body>
</html>
`,
    'utf8',
  );

  // 1. Default output path writes into $HOME/.agents/diagrams/<name>.html
  const runDefault = spawnSync(process.execPath, [veRender, srcGood], {
    encoding: 'utf8',
    env: { ...process.env, HOME: fakeHome, VISUAL_EXPLAINER_KIT: kitPath, VISUAL_EXPLAINER_OUTPUT_DIR: '' },
  });
  assert.equal(runDefault.status, 0, `ve-render default failed: ${runDefault.stderr}`);
  const defaultOut = path.join(fakeHome, '.agents', 'diagrams', 'sample-linear.html');
  assert(fs.existsSync(defaultOut), `Expected default output at ${defaultOut}`);

  const html = fs.readFileSync(defaultOut, 'utf8');
  assert(html.includes('data-register="paper"'), 'Missing paper register');
  assert(html.includes('class="pele'), 'Missing compiled Pele Mermaid SVG');
  assert(html.includes('class="ve-svg ve-flow"'), 'Missing expanded ve-flow SVG');
  assert(html.includes('data-ve-kit'), 'Missing inlined kit style/script');
  assert(html.includes('veReply'), 'Missing reply.js commenting runtime');
  assert(!/fonts\.(?:googleapis|gstatic)\.com/i.test(html), 'Google Fonts links must be stripped');
  const cspMatches = html.match(/http-equiv="Content-Security-Policy"/gi) || [];
  assert.equal(cspMatches.length, 1, 'Expected exactly one offline CSP meta tag');
  assert(html.includes("default-src 'none'"), 'Expected strict offline CSP');

  // 2. Explicit -o output path works
  const explicitOut = path.join(tmpRoot, 'nested', 'custom.html');
  const runExplicit = spawnSync(process.execPath, [veRender, srcGood, '-o', explicitOut], {
    encoding: 'utf8',
    env: { ...process.env, HOME: fakeHome, VISUAL_EXPLAINER_KIT: kitPath },
  });
  assert.equal(runExplicit.status, 0, `ve-render -o failed: ${runExplicit.stderr}`);
  assert(fs.existsSync(explicitOut), `Expected explicit output at ${explicitOut}`);

  // 3. Invalid Mermaid fails closed without writing output
  const srcBad = path.join(tmpRoot, 'bad.src.html');
  const badOut = path.join(tmpRoot, 'bad.html');
  fs.writeFileSync(
    srcBad,
    `<!doctype html>
<html lang="en" data-register="paper">
<head><title>Bad</title><link rel="stylesheet" href="kit.css" data-ve-kit></head>
<body><main><figure><pre class="mermaid" aria-label="Broken">not a valid diagram ???</pre><figcaption>Bad</figcaption></figure></main></body>
</html>
`,
    'utf8',
  );
  const runBad = spawnSync(process.execPath, [veRender, srcBad, '-o', badOut], {
    encoding: 'utf8',
    env: { ...process.env, HOME: fakeHome, VISUAL_EXPLAINER_KIT: kitPath },
  });
  assert.notEqual(runBad.status, 0, 'Expected non-zero exit for invalid Mermaid');
  assert(!fs.existsSync(badOut), 'Failed render must not write output');

  // 4. Executable model block is refused (models: false)
  const srcModel = path.join(tmpRoot, 'model.src.html');
  const modelOut = path.join(tmpRoot, 'model.html');
  fs.writeFileSync(
    srcModel,
    `<!doctype html>
<html lang="en" data-register="paper">
<head><title>Model</title><link rel="stylesheet" href="kit.css" data-ve-kit></head>
<body><main><figure><ve-flow label="Model"><script type="text/plain" model>import x from "./x.mjs";</script></ve-flow><figcaption>Model</figcaption></figure></main></body>
</html>
`,
    'utf8',
  );
  const runModel = spawnSync(process.execPath, [veRender, srcModel, '-o', modelOut], {
    encoding: 'utf8',
    env: { ...process.env, HOME: fakeHome, VISUAL_EXPLAINER_KIT: kitPath },
  });
  assert.notEqual(runModel.status, 0, 'Expected models:false to reject script[model]');
  assert(!fs.existsSync(modelOut), 'Rejected model source must not write output');

  console.log('test-ve-render: PASS (4 cases)');
} finally {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
}
