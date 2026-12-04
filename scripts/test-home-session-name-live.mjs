#!/usr/bin/env node
/** Opt-in live RPC check. Uses real Hub settings and the configured model. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

assert(process.argv.includes('--live'), 'Pass --live to permit a real model turn.');
const hub = path.join(os.homedir(), 'projects/hub');
const evidence = path.join(os.homedir(), '.local/state/hub');
fs.mkdirSync(evidence, { recursive: true, mode: 0o700 });
const root = fs.mkdtempSync(path.join(evidence, 'session-name-'));
const probe = path.join(root, 'probe.ts');
fs.writeFileSync(probe, `import { loadUnifiedConfig } from ${JSON.stringify(path.join(os.homedir(), '.pi/agent/npm/node_modules/pi-blackhole/src/core/unified-config.ts'))};
export default function(pi) {
  pi.registerCommand('session-name-fixture-check', {handler: async(_args,ctx)=>{
    const tools=pi.getAllTools().map(t=>t.name);
    if(!ctx.isProjectTrusted()) throw new Error('Hub project trust is not active');
    if(tools.some(n=>/hermes|memory_(search|store|recall)/i.test(n))) throw new Error('Hermes tools are present');
    if(loadUnifiedConfig(ctx.cwd).memory!==false) throw new Error('Blackhole observational memory is on');
    if(!tools.includes('set_session_name')) throw new Error('Naming tool was not discovered');
    ctx.ui.notify('PASS trusted Hub, Hermes absent, observational memory off, naming tool discovered','info');
  }});
}`);
const env = { ...process.env };
for (const key of ['PI_SESSION_ID', 'PI_SESSION_FILE', 'PI_BLACKHOLE_ROOT_SESSIONS', 'PI_SUBAGENT']) delete env[key];
const child = spawn(path.join(os.homedir(), '.pi/agent/bin/pi'), ['--mode', 'rpc', '--session-dir', root, '--no-mcp', '--tools', 'set_session_name', '--thinking', 'off', '-e', probe], { cwd: hub, env, stdio: ['pipe', 'pipe', 'pipe'] });
const closed = once(child, 'close');
const records = [], pending = new Map();
let buffer = '', stderr = '', seq = 0;
child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-10000); });
child.stdout.on('data', chunk => {
  buffer += chunk.toString();
  let index;
  while ((index = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, index).replace(/\r$/, ''); buffer = buffer.slice(index + 1);
    if (!line) continue;
    let record;
    try { record = JSON.parse(line); } catch { continue; }
    records.push(record);
    if (record.type === 'response' && pending.has(record.id)) {
      const { resolve, reject } = pending.get(record.id); pending.delete(record.id);
      record.success ? resolve(record.data) : reject(new Error(record.error));
    }
  }
});
const deadline = Date.now() + 100000;
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const watchdog = setTimeout(() => child.kill('SIGTERM'), 105000);
async function request(type, data = {}) {
  const id = String(++seq);
  const result = new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
  const timer = setTimeout(() => { pending.get(id)?.reject(new Error(`RPC timeout: ${type}`)); pending.delete(id); }, Math.max(1, deadline - Date.now()));
  try { child.stdin.write(JSON.stringify({ id, type, ...data }) + '\n'); return await result; }
  finally { clearTimeout(timer); }
}
try {
  const commands = (await request('get_commands')).commands;
  const command = commands.find(c => c.name === 'name-session');
  assert.equal(command?.source, 'prompt');
  assert.equal(command.sourceInfo.scope, 'project');
  console.log('PASS /name-session auto-discovered with project scope using live settings');
  await request('prompt', { message: '/session-name-fixture-check' });
  assert(records.some(r => r.type === 'extension_ui_request' && /PASS trusted Hub/.test(r.message ?? '')), 'Effective startup controls were not verified');
  console.log('PASS effective trust and memory controls before model content');
  const before = await request('get_state');
  const result = await request('prompt', { message: '/name-session personal Obsidian task board' });
  assert.equal(result.disposition, 'started');
  while (!records.some(r => r.type === 'agent_settled') && Date.now() < deadline) await pause(100);
  assert(records.some(r => r.type === 'agent_settled'), 'Model turn did not settle');
  const after = await request('get_state');
  assert.equal(after.sessionId, before.sessionId, 'Naming must not replace the session');
  assert.match(after.sessionName, /^personal \/ [^/]+ \/ [^/]+$/);
  assert(after.sessionName.length <= 120);
  const messages = (await request('get_messages')).messages;
  const call = messages.flatMap(m => Array.isArray(m.content) ? m.content : []).find(c => c.type === 'toolCall' && c.name === 'set_session_name');
  assert(call, 'The model must actually call the naming tool');
  assert.equal(call.arguments.name, after.sessionName);
  console.log('PASS real command turn, naming tool call, unchanged session ID, API readback: ' + after.sessionName);
  fs.writeFileSync(path.join(root, 'result.json'), JSON.stringify({ name: after.sessionName, sessionId: after.sessionId, sessionFile: after.sessionFile, projectCommand: command.sourceInfo }, null, 2));
  console.log('Evidence: ' + root);
} catch (error) {
  fs.writeFileSync(path.join(root, 'failure.txt'), error.stack + '\n' + stderr);
  throw error;
} finally {
  child.stdin.end();
  const force = setTimeout(() => child.kill('SIGKILL'), 15000);
  try {
    const [code, signal] = await closed;
    assert.equal(code, 0, `Pi cleanup failed: ${signal ?? code}`);
    console.log('PASS child exited through orderly RPC shutdown');
  } finally { clearTimeout(force); clearTimeout(watchdog); }
}
