import { readFileSync } from 'node:fs';
import { discover } from './config.js';
import { fetchTools } from './client.js';
import { estimate, exactTotal, toolDefinition } from './tokens.js';
import { scanUsage } from './usage.js';
import { render, c } from './report.js';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

const HELP = `
  ${c.bold('mcp-costs')} — see how many tokens your MCP servers eat before you type a word.

  Usage
    npx mcp-costs [options]

  Options
    --config <file>   Read this MCP config instead of auto-detecting (repeatable)
    --days <n>        How far back to look in Claude Code logs (default 30)
    --no-usage        Skip reading Claude Code logs
    --window <n>      Context size for the % column (default 200000)
    --timeout <s>     Seconds to wait for each server (default 30)
    --exact           Real counts via Anthropic count_tokens (needs ANTHROPIC_API_KEY)
    --model <id>      Model for --exact (default claude-opus-5-5)
    --list            Only list the servers found, do not start them
    --json            Machine-readable output
    -h, --help        Show this help
    -v, --version     Show version

  Auto-detects: Claude Code, Claude Desktop, Cursor, VS Code, Windsurf, Gemini CLI.
  mcp-costs starts each server exactly like your client does, asks for its tool
  list, and stops it. It sends nothing anywhere (except --exact).
`;

function parseArgs(argv) {
  const o = { configs: [], days: 30, usage: true, window: 200000, timeout: 30, exact: false, model: 'claude-opus-5-5', list: false, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const val = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    const num = () => {
      const n = Number(val());
      if (!Number.isFinite(n) || n <= 0) throw new Error(`${a} needs a positive number`);
      return n;
    };
    switch (a) {
      case '--config': o.configs.push(val()); break;
      case '--days': o.days = num(); break;
      case '--no-usage': o.usage = false; break;
      case '--window': o.window = num(); break;
      case '--timeout': o.timeout = num(); break;
      case '--exact': o.exact = true; break;
      case '--model': o.model = val(); break;
      case '--list': o.list = true; break;
      case '--json': o.json = true; break;
      case '-h': case '--help': o.help = true; break;
      case '-v': case '--version': o.version = true; break;
      default: throw new Error(`unknown option: ${a}`);
    }
  }
  return o;
}

async function mapLimit(items, limit, fn) {
  const results = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const key = (s) => s.replace(/[^a-zA-Z0-9_-]/g, '_');

export async function main(argv) {
  let o;
  try { o = parseArgs(argv); } catch (e) { console.error(`mcp-costs: ${e.message}\nRun mcp-costs --help`); return 2; }
  if (o.help) { console.log(HELP); return 0; }
  if (o.version) { console.log(pkg.version); return 0; }

  const { servers, sources } = discover({ files: o.configs });

  if (o.list) {
    if (o.json) { console.log(JSON.stringify({ servers, sources }, null, 2)); return 0; }
    console.log();
    for (const s of servers) {
      const what = s.type === 'stdio' ? [s.command, ...s.args].join(' ') : s.url;
      console.log(`  ${c.bold(s.name)}  ${c.dim(s.clients.join(', '))}\n    ${what}`);
    }
    console.log(c.dim(`\n  ${servers.length} servers from ${sources.length} config files\n`));
    return 0;
  }

  const tty = process.stderr.isTTY && !o.json;
  let finished = 0;
  const progress = () => tty && process.stderr.write(`\r  Measuring ${servers.length} MCP servers… ${finished}/${servers.length}`);
  progress();

  const usagePromise = o.usage ? scanUsage({ days: o.days }).catch(() => null) : Promise.resolve(null);
  const measured = await mapLimit(servers, 6, async (s) => {
    try {
      const { tools, instructions } = await fetchTools(s, { timeoutMs: o.timeout * 1000 });
      return { ...s, tools, instructions };
    } catch (e) {
      return { ...s, error: e.message };
    } finally {
      finished++;
      progress();
    }
  });
  const usage = await usagePromise;
  if (tty) process.stderr.write('\r\x1b[2K');

  const ok = measured.filter((s) => !s.error);
  const failed = measured.filter((s) => s.error).map((s) => ({ name: s.name, error: s.error }));

  const rows = ok.map((s) => {
    const tracked = Boolean(usage) && s.clients.includes('Claude Code');
    const tools = s.tools.map((t) => {
      const u = tracked ? usage.calls.get(`${key(s.name)}__${t.name}`) : null;
      return {
        name: t.name,
        tokens: estimate(toolDefinition(t)),
        calls: tracked ? (u?.calls || 0) : null,
        resultTokens: u?.resultTokens || 0,
      };
    });
    const instructionTokens = s.instructions ? estimate(s.instructions) : 0;
    return {
      name: s.name,
      clients: s.clients,
      tools,
      instructionTokens,
      tokens: tools.reduce((a, t) => a + t.tokens, 0) + instructionTokens,
      calls: tracked ? tools.reduce((a, t) => a + t.calls, 0) : null,
    };
  });

  let tilde = true;
  if (o.exact && ok.length) {
    try {
      const real = await exactTotal(ok, o.model);
      const est = rows.reduce((a, r) => a + r.tokens - r.instructionTokens, 0);
      const ratio = est ? real / est : 1;
      for (const r of rows) {
        for (const t of r.tools) t.tokens = Math.round(t.tokens * ratio);
        r.tokens = r.tools.reduce((a, t) => a + t.tokens, 0) + r.instructionTokens;
      }
      tilde = false;
    } catch (e) {
      console.error(`mcp-costs: ${e.message}`);
      return 1;
    }
  }

  rows.sort((a, b) => b.tokens - a.tokens);
  const result = { servers: rows, failed, window: o.window, usage, tilde, sources };

  if (o.json) {
    const total = rows.reduce((a, r) => a + r.tokens, 0);
    console.log(JSON.stringify({
      estimated: tilde,
      totalTokens: total,
      contextWindow: o.window,
      servers: rows,
      failed,
      usage: usage && { days: usage.days, sessionFiles: usage.files },
    }, null, 2));
  } else {
    console.log(render(result));
  }
  return 0;
}
