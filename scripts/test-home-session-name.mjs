#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import extension, { normalizeSessionName } from '../pi/.pi/agent/home/extensions/name-session.ts';

const valid = 'personal / notes / Obsidian task board';

test('normalizes a short three-part name', () => {
  assert.equal(normalizeSessionName(`  ${valid}\n`), valid);
  assert.equal(normalizeSessionName('work / schema-registry / Review   compatibility'), 'work / schema-registry / Review compatibility');
  assert.equal(normalizeSessionName('mixed / tools / Shared setup'), 'mixed / tools / Shared setup');
});

test('rejects malformed, oversized and terminal-control names', () => {
  for (const value of ['', 'personal / notes', 'personal / / topic', 'other / notes / topic', 'personal / notes / topic / extra', 'personal / notes / ' + 'x'.repeat(120), 'personal / notes / \x1b[31mred', 'personal / notes / \u009btitle']) {
    assert.throws(() => normalizeSessionName(value), Error, JSON.stringify(value));
  }
});

function fixture({ readback } = {}) {
  let tool, current = 'Previous name', changes = 0;
  extension({
    registerTool(value) { assert.equal(tool, undefined); tool = value; },
    setSessionName(value) { current = value; changes++; },
    getSessionName() { return readback ?? current; },
  });
  return { tool, name: () => current, changes: () => changes };
}

test('registers one tool with no startup rename or other resources', () => {
  const f = fixture();
  assert.equal(f.tool.name, 'set_session_name');
  assert.equal(f.changes(), 0);
  assert.equal(f.name(), 'Previous name');
  assert.deepEqual(f.tool.parameters.required, ['name']);
  assert.equal(f.tool.parameters.additionalProperties, false);
});

test('uses the supported current-session API and verifies its result', async () => {
  const f = fixture();
  const result = await f.tool.execute('fixture', { name: valid });
  assert.equal(f.changes(), 1);
  assert.equal(f.name(), valid);
  assert.equal(result.details.name, valid);
  assert.equal(result.content[0].text, `Session named: ${valid}`);
});

test('invalid input does not rename; incorrect API readback is an error', async () => {
  const f = fixture();
  await assert.rejects(f.tool.execute('fixture', { name: 'wrong' }));
  assert.equal(f.changes(), 0);
  const wrong = fixture({ readback: 'Other name' });
  await assert.rejects(wrong.tool.execute('fixture', { name: valid }), /did not apply/);
});

test('prompt instructs topic inference, narrow access, and actual rename', () => {
  const prompt = readFileSync(new URL('../pi/.pi/agent/home/prompts/name-session.md', import.meta.url), 'utf8');
  for (const text of ['set_session_name', 'domain / project / workstream', 'existing conversation only', 'If the conversation has no clear goal', '$ARGUMENTS', 'Rename only the current session']) {
    assert(prompt.includes(text), text);
  }
});
