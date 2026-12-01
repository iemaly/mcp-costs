import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseJsonc, discover, expand } from '../src/config.js';
import { fetchTools } from '../src/client.js';
import { scanUsage, splitToolName } from '../src/usage.js';

const fake = new URL('./fixtures/fake-server.js', import.meta.url).pathname;
const bin = new URL('../bin/mcp-cost.js', import.meta.url).pathname;
const tmp = () => mkdtempSync(join(tmpdir(), 'mcp-cost-'));

test('parseJsonc handles comments, trailing commas and // inside strings', () => {
  const v = parseJsonc('{ // c\n "url": "http://x//y", /* b */ "a": [1,2,], }');
  assert.deepEqual(v, { url: 'http://x//y', a: [1, 2] });
});

test('expand fills env vars, defaults and workspaceFolder', () => {
  process.env.MCP_COST_T = 'yes';
  assert.equal(expand('${MCP_COST_T}-${NOPE_X:-def}-${workspaceFolder}', '/w'), 'yes-def-/w');
});

test('discover dedupes one server listed in two files and skips disabled', () => {
  const d = tmp();
  const srv = { command: 'node', args: ['s.js'] };
  writeFileSync(join(d, 'a.json'), JSON.stringify({ mcpServers: { one: srv, off: { ...srv, disabled: true } } }));
  writeFileSync(join(d, 'b.json'), JSON.stringify({ servers: { one: srv, web: { type: 'http', url: 'https://x/mcp' } } }));
  const { servers, disabled } = discover({ files: [join(d, 'a.json'), join(d, 'b.json')] });
  assert.equal(servers.length, 2);
  assert.equal(servers.find((s) => s.name === 'one').clients.length, 2);
  assert.equal(servers.find((s) => s.name === 'web').type, 'http');
  assert.deepEqual(disabled, ['off']);
});

test('fetchTools pages through tools/list and ignores stdout noise', async () => {
  const r = await fetchTools({ type: 'stdio', command: process.execPath, args: [fake], env: {} });
  assert.deepEqual(r.tools.map((t) => t.name), ['alpha', 'beta', 'gamma']);
  assert.equal(r.instructions, 'Use me wisely.');
});

test('fetchTools reports a missing command clearly', async () => {
  await assert.rejects(fetchTools({ type: 'stdio', command: 'definitely-not-a-cmd-xyz', args: [], env: {} }), /not found|exited/);
});

test('splitToolName keeps dashes in server names', () => {
  assert.deepEqual(splitToolName('mcp__claude-in-chrome__tabs_list'), ['claude-in-chrome', 'tabs_list']);
  assert.equal(splitToolName('Read'), null);
});

test('scanUsage counts calls and result tokens per tool', async () => {
  const d = tmp();
  mkdirSync(join(d, 'proj'));
  const now = new Date().toISOString();
  const lines = [
    { type: 'assistant', timestamp: now, message: { content: [{ type: 'tool_use', id: 't1', name: 'mcp__fake__alpha', input: {} }] } },
    { type: 'user', timestamp: now, message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: 'x'.repeat(350) }] }] } },
    { type: 'assistant', timestamp: '2001-01-01T00:00:00Z', message: { content: [{ type: 'tool_use', id: 't2', name: 'mcp__fake__beta', input: {} }] } },
  ];
  writeFileSync(join(d, 'proj', 's.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n'));
  const u = await scanUsage({ dir: d, days: 30 });
  assert.equal(u.calls.get('fake__alpha').calls, 1);
  assert.equal(u.calls.get('fake__alpha').resultTokens, 100);
  assert.equal(u.calls.has('fake__beta'), false); // older than the window
});

test('CLI end to end: measures, flags never-used tools, emits JSON', () => {
  const home = tmp();
  const cfg = { mcpServers: { fake: { command: process.execPath, args: [fake] } } };
  writeFileSync(join(home, '.claude.json'), JSON.stringify(cfg));
  mkdirSync(join(home, '.claude', 'projects', 'p'), { recursive: true });
  const use = { type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: 'a', name: 'mcp__fake__alpha', input: {} }] } };
  writeFileSync(join(home, '.claude', 'projects', 'p', 's.jsonl'), JSON.stringify(use) + '\n');
  const env = { ...process.env, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: '' , NO_COLOR: '1' };
  delete env.CLAUDE_CONFIG_DIR;
  const json = JSON.parse(execFileSync(process.execPath, [bin, '--json'], { cwd: home, env }).toString());
  const s = json.servers[0];
  assert.equal(s.tools.length, 3);
  assert.equal(s.tools.find((t) => t.name === 'alpha').calls, 1);
  assert.equal(s.tools.find((t) => t.name === 'gamma').calls, 0);
  assert.ok(json.totalTokens > 0);
  const text = execFileSync(process.execPath, [bin], { cwd: home, env }).toString();
  assert.match(text, /2 of 3 tools were never called in 30 days/);
});
