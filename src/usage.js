// Reads Claude Code session logs to see which MCP tools you actually call,
// and how many tokens their results put into the context.
import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { estimate, IMAGE_TOKENS } from './tokens.js';

export function logsDir() {
  const base = process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
  return join(base, 'projects');
}

function* jsonlFiles(dir, since) {
  if (!existsSync(dir)) return;
  for (const project of readdirSync(dir, { withFileTypes: true })) {
    if (!project.isDirectory()) continue;
    const pdir = join(dir, project.name);
    for (const f of readdirSync(pdir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
      const file = join(pdir, f.name);
      if (statSync(file).mtimeMs >= since) yield file;
    }
  }
}

/** "mcp__my-server__do_thing" -> ["my-server", "do_thing"] */
export function splitToolName(name) {
  if (!name.startsWith('mcp__')) return null;
  const rest = name.slice(5);
  const i = rest.indexOf('__');
  return i < 0 ? null : [rest.slice(0, i), rest.slice(i + 2)];
}

function resultTokens(content) {
  if (typeof content === 'string') return estimate(content);
  if (!Array.isArray(content)) return 0;
  let n = 0;
  for (const part of content) {
    if (part.type === 'text') n += estimate(part.text || '');
    else if (part.type === 'image') n += IMAGE_TOKENS;
  }
  return n;
}

/**
 * @returns {Promise<{ files: number, calls: Map<string, {calls:number, resultTokens:number}> } | null>}
 * Keys are "server__tool" exactly as Claude Code names them.
 */
export async function scanUsage({ days = 30, dir = logsDir() } = {}) {
  if (!existsSync(dir)) return null;
  const since = Date.now() - days * 86400000;
  const calls = new Map();
  const idToKey = new Map();
  let files = 0;
  for (const file of jsonlFiles(dir, since)) {
    files++;
    const rl = createInterface({ input: createReadStream(file), crlfDelay: Infinity });
    for await (const line of rl) {
      const isUse = line.includes('"mcp__');
      const isResult = idToKey.size > 0 && line.includes('"tool_result"');
      if (!isUse && !isResult) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { continue; }
      if (entry.timestamp && Date.parse(entry.timestamp) < since) continue;
      const content = entry.message?.content;
      if (!Array.isArray(content)) continue;
      for (const part of content) {
        if (part.type === 'tool_use' && typeof part.name === 'string') {
          const split = splitToolName(part.name);
          if (!split) continue;
          const key = split.join('__');
          const stat = calls.get(key) || { calls: 0, resultTokens: 0 };
          stat.calls++;
          calls.set(key, stat);
          idToKey.set(part.id, key);
        } else if (part.type === 'tool_result' && idToKey.has(part.tool_use_id)) {
          const key = idToKey.get(part.tool_use_id);
          idToKey.delete(part.tool_use_id);
          calls.get(key).resultTokens += resultTokens(part.content);
        }
      }
    }
  }
  return { files, days, calls };
}
