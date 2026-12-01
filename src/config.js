// Finds MCP servers in the config files of common AI coding clients.
import { readFileSync, existsSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';

/** Strip // and /* *\/ comments and trailing commas (VS Code style JSONC). */
export function parseJsonc(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const n = text[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += n ?? ''; i++; }
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === '/' && n === '/') { while (i < text.length && text[i] !== '\n') i++; out += '\n'; continue; }
    if (c === '/' && n === '*') { i += 2; while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++; i++; continue; }
    out += c;
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, '$1'));
}

function readJson(file) {
  try { return parseJsonc(readFileSync(file, 'utf8')); } catch { return null; }
}

function appData() {
  const home = homedir();
  if (platform() === 'win32') return process.env.APPDATA || join(home, 'AppData', 'Roaming');
  if (platform() === 'darwin') return join(home, 'Library', 'Application Support');
  return process.env.XDG_CONFIG_HOME || join(home, '.config');
}

/** Every place we look. `key` is where the server map lives inside the file. */
export function candidateFiles(cwd = process.cwd()) {
  const home = homedir();
  const app = appData();
  return [
    { client: 'Claude Code', file: join(home, '.claude.json'), key: 'claude-code' },
    { client: 'Claude Code', file: join(cwd, '.mcp.json'), key: 'mcpServers', scope: 'project' },
    { client: 'Claude Desktop', file: join(app, 'Claude', 'claude_desktop_config.json'), key: 'mcpServers' },
    { client: 'Cursor', file: join(home, '.cursor', 'mcp.json'), key: 'mcpServers' },
    { client: 'Cursor', file: join(cwd, '.cursor', 'mcp.json'), key: 'mcpServers', scope: 'project' },
    { client: 'VS Code', file: join(app, 'Code', 'User', 'mcp.json'), key: 'servers' },
    { client: 'VS Code', file: join(cwd, '.vscode', 'mcp.json'), key: 'servers', scope: 'project' },
    { client: 'Windsurf', file: join(home, '.codeium', 'windsurf', 'mcp_config.json'), key: 'mcpServers' },
    { client: 'Gemini CLI', file: join(home, '.gemini', 'settings.json'), key: 'mcpServers' },
    { client: 'Gemini CLI', file: join(cwd, '.gemini', 'settings.json'), key: 'mcpServers', scope: 'project' },
  ];
}

/** Expand ${VAR}, ${VAR:-default}, ${env:VAR} and ${workspaceFolder}. */
export function expand(value, cwd) {
  if (typeof value !== 'string') return value;
  return value.replace(/\$\{([^}]+)\}/g, (whole, expr) => {
    if (expr === 'workspaceFolder') return cwd;
    if (expr === 'userHome') return homedir();
    const [rawName, fallback] = expr.split(':-');
    const name = rawName.startsWith('env:') ? rawName.slice(4) : rawName;
    if (process.env[name] !== undefined) return process.env[name];
    return fallback !== undefined ? fallback : whole;
  });
}

function normalize(name, raw, cwd) {
  if (!raw || typeof raw !== 'object') return null;
  if (raw.disabled === true || raw.enabled === false) return { name, disabled: true };
  const url = raw.url || raw.httpUrl || raw.serverUrl;
  if (url) {
    const headers = {};
    for (const [k, v] of Object.entries(raw.headers || {})) headers[k] = expand(v, cwd);
    const type = raw.type === 'sse' ? 'sse' : 'http';
    return { name, type, url: expand(url, cwd), headers };
  }
  if (!raw.command) return null;
  const env = {};
  for (const [k, v] of Object.entries(raw.env || {})) env[k] = expand(String(v), cwd);
  return {
    name,
    type: 'stdio',
    command: expand(raw.command, cwd),
    args: (raw.args || []).map((a) => expand(String(a), cwd)),
    env,
    cwd: raw.cwd ? resolve(cwd, expand(raw.cwd, cwd)) : undefined,
  };
}

function serversIn(entry, json, cwd) {
  if (entry.key !== 'claude-code') {
    return Object.entries(json?.[entry.key] || {}).map(([n, r]) => normalize(n, r, cwd));
  }
  // ~/.claude.json: user scope at the top, local scope under projects[<cwd>].
  const list = Object.entries(json?.mcpServers || {}).map(([n, r]) => normalize(n, r, cwd));
  const project = json?.projects?.[cwd];
  for (const [n, r] of Object.entries(project?.mcpServers || {})) list.push(normalize(n, r, cwd));
  return list;
}

/** Stable identity so the same server listed in 3 clients is measured once. */
function identity(s) {
  return s.type === 'stdio' ? JSON.stringify([s.command, s.args]) : s.url;
}

/**
 * @param {{ files?: string[], cwd?: string }} opts
 * @returns {{ servers: object[], sources: object[], disabled: string[] }}
 */
export function discover({ files = [], cwd = process.cwd() } = {}) {
  const entries = files.length
    ? files.map((f) => ({ client: f, file: resolve(f), key: 'any' }))
    : candidateFiles(cwd);

  const byId = new Map();
  const sources = [];
  const disabled = [];
  for (const entry of entries) {
    if (!existsSync(entry.file)) continue;
    const json = readJson(entry.file);
    if (!json) { sources.push({ ...entry, error: 'could not parse' }); continue; }
    let found;
    if (entry.key === 'any') {
      const key = json.mcpServers ? 'mcpServers' : json.servers ? 'servers' : 'mcpServers';
      found = serversIn({ ...entry, key }, json, cwd);
    } else {
      found = serversIn(entry, json, cwd);
    }
    found = found.filter(Boolean);
    sources.push({ ...entry, count: found.length });
    for (const s of found) {
      if (s.disabled) { disabled.push(s.name); continue; }
      const id = identity(s);
      const existing = byId.get(id);
      if (existing) {
        if (!existing.clients.includes(entry.client)) existing.clients.push(entry.client);
      } else {
        byId.set(id, { ...s, clients: [entry.client] });
      }
    }
  }
  return { servers: [...byId.values()], sources, disabled };
}
