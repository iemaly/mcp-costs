// Minimal MCP client: initialize, then page through tools/list. Nothing else.
import { spawn } from 'node:child_process';
import net from 'node:net';

// Node tries IPv6/IPv4 addresses with only 250ms each, which fails on slow
// or VPN links where curl works fine. Give each attempt a fair chance.
net.setDefaultAutoSelectFamilyAttemptTimeout?.(2500);

const PROTOCOL = '2025-06-18';
const CLIENT_INFO = { name: 'mcp-cost', version: '1.0.0' };

function initParams() {
  return { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: CLIENT_INFO };
}

async function listAll(request) {
  const init = await request('initialize', initParams());
  await request('notifications/initialized', undefined, true);
  const tools = [];
  let cursor;
  for (let page = 0; page < 50; page++) {
    const res = await request('tools/list', cursor ? { cursor } : {});
    tools.push(...(res?.tools || []));
    cursor = res?.nextCursor;
    if (!cursor) break;
  }
  return {
    tools,
    instructions: typeof init?.instructions === 'string' ? init.instructions : '',
    serverInfo: init?.serverInfo,
  };
}

/** Talk to a stdio server: newline-delimited JSON-RPC over stdin/stdout. */
function fromStdio(server, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(server.command, server.args, {
      env: { ...process.env, ...server.env },
      cwd: server.cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      windowsHide: true,
    });
    let stderr = '';
    let buffer = '';
    let nextId = 1;
    const pending = new Map();
    let done = false;

    const finish = (err, value) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      for (const p of pending.values()) p.reject(err || new Error('closed'));
      try { child.stdin.end(); } catch {}
      child.kill();
      err ? reject(err) : resolve(value);
    };
    const timer = setTimeout(() => finish(new Error(`timed out after ${timeoutMs / 1000}s`)), timeoutMs);

    child.on('error', (e) => finish(new Error(e.code === 'ENOENT' ? `command not found: ${server.command}` : e.message)));
    child.on('exit', (code) => finish(new Error(`exited with code ${code}${lastLine(stderr)}`)));
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-2000); });
    child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let nl;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { continue; } // servers sometimes log to stdout
        if (msg.id !== undefined && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          msg.error ? p.reject(new Error(msg.error.message || 'server error')) : p.resolve(msg.result);
        } else if (msg.method && msg.id !== undefined) {
          // Server asked us something (roots/list, ping...). Answer politely.
          const result = msg.method === 'roots/list' ? { roots: [] } : {};
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n');
        }
      }
    });

    const request = (method, params, notify = false) => {
      const msg = { jsonrpc: '2.0', method, ...(params !== undefined && { params }) };
      if (notify) { child.stdin.write(JSON.stringify(msg) + '\n'); return Promise.resolve(); }
      const id = nextId++;
      return new Promise((res, rej) => {
        pending.set(id, { resolve: res, reject: rej });
        child.stdin.write(JSON.stringify({ ...msg, id }) + '\n');
      });
    };

    listAll(request).then((v) => finish(null, v), (e) => finish(e));
  });
}

function lastLine(text) {
  const line = text.trim().split('\n').pop();
  return line ? `: ${line.slice(0, 200)}` : '';
}

/** Talk to a Streamable HTTP server. Handles JSON and SSE replies. */
async function fromHttp(server, timeoutMs) {
  const signal = AbortSignal.timeout(timeoutMs);
  let sessionId;
  let nextId = 1;
  const request = async (method, params, notify = false) => {
    const body = { jsonrpc: '2.0', method, ...(params !== undefined && { params }) };
    const id = notify ? undefined : nextId++;
    if (id !== undefined) body.id = id;
    const res = await fetch(server.url, {
      method: 'POST',
      signal,
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': PROTOCOL,
        ...(sessionId && { 'mcp-session-id': sessionId }),
        ...server.headers,
      },
      body: JSON.stringify(body),
    });
    if (res.status === 401 || res.status === 403) throw new Error('needs sign-in (OAuth or token), skipped');
    if (!res.ok && res.status !== 202) throw new Error(`HTTP ${res.status}`);
    sessionId = res.headers.get('mcp-session-id') || sessionId;
    if (notify) return;
    const type = res.headers.get('content-type') || '';
    const text = await res.text();
    const messages = type.includes('text/event-stream')
      ? text.split('\n').filter((l) => l.startsWith('data:')).map((l) => JSON.parse(l.slice(5)))
      : [JSON.parse(text)];
    const reply = messages.find((m) => m.id === id);
    if (!reply) throw new Error('no reply from server');
    if (reply.error) throw new Error(reply.error.message || 'server error');
    return reply.result;
  };
  try {
    return await listAll(request);
  } catch (e) {
    if (e.name === 'TimeoutError') throw new Error(`timed out after ${timeoutMs / 1000}s`);
    const code = e.cause?.code || e.cause?.errors?.[0]?.code;
    if (code) throw new Error(`could not connect (${code})`);
    throw e;
  }
}

export function fetchTools(server, { timeoutMs = 30000 } = {}) {
  if (server.type === 'stdio') return fromStdio(server, timeoutMs);
  if (server.type === 'http') return fromHttp(server, timeoutMs);
  return Promise.reject(new Error('legacy SSE transport is not supported yet'));
}
