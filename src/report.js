// Turns measurements into a readable terminal report.
const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const paint = (code) => (s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : String(s));
export const c = {
  bold: paint('1'), dim: paint('2'), red: paint('31'), green: paint('32'),
  yellow: paint('33'), cyan: paint('36'),
};

export const k = (n) => (n >= 1000 ? `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k` : String(n));
const pad = (s, w) => String(s) + ' '.repeat(Math.max(0, w - visible(s)));
const lpad = (s, w) => ' '.repeat(Math.max(0, w - visible(s))) + String(s);
const visible = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '').length;
const cut = (s, w) => (s.length > w ? s.slice(0, w - 1) + '…' : s);

function bar(value, max, width = 20) {
  const filled = max ? Math.max(value ? 1 : 0, Math.round((value / max) * width)) : 0;
  return '█'.repeat(filled) + c.dim('░'.repeat(width - filled));
}

function heat(pct) {
  if (pct >= 10) return c.red;
  if (pct >= 4) return c.yellow;
  return c.green;
}

export function render(result) {
  const { servers, failed, window, usage, tilde, sources } = result;
  const t = tilde ? '~' : '';
  const out = [];
  const line = (s = '') => out.push(s);

  line();
  line(`  ${c.bold('mcp-costs')}  ${c.dim('what your MCP servers cost before you type a word')}`);
  line();

  if (!servers.length && !failed.length) {
    line('  No MCP servers found.');
    line(c.dim(`  Looked in: ${sources.map((s) => s.file).join(', ') || 'the usual config files'}`));
    line(c.dim('  Point at a file with:  mcp-costs --config path/to/mcp.json'));
    line();
    return out.join('\n');
  }

  if (!servers.length) {
    line('  None of your MCP servers could be measured.');
    line();
  }
  const max = Math.max(...servers.map((s) => s.tokens), 1);
  const nameW = Math.min(24, Math.max(8, ...servers.map((s) => s.name.length)));
  const showCalls = Boolean(usage);
  if (servers.length) line(c.dim(`  ${pad('SERVER', nameW)}  ${lpad('TOOLS', 5)}  ${lpad('TOKENS', 7)}  ${lpad('%CTX', 6)}  ${pad('', 20)}${showCalls ? `  CALLS ${usage.days}d` : ''}`));
  for (const s of servers) {
    const pct = (s.tokens / window) * 100;
    const calls = !showCalls ? '' : s.calls === null ? c.dim('  n/a') : s.calls === 0 ? c.red('  never') : `  ${s.calls}`;
    line(`  ${pad(cut(s.name, nameW), nameW)}  ${lpad(s.tools.length, 5)}  ${lpad(t + k(s.tokens), 7)}  ${heat(pct)(lpad(pct.toFixed(1) + '%', 6))}  ${bar(s.tokens, max)}${calls}`);
  }
  const total = servers.reduce((a, s) => a + s.tokens, 0);
  const tools = servers.reduce((a, s) => a + s.tools.length, 0);
  const totalPct = (total / window) * 100;
  if (servers.length) line(c.dim(`  ${'─'.repeat(nameW + 46)}`));
  if (servers.length) line(`  ${c.bold(pad('TOTAL', nameW))}  ${lpad(tools, 5)}  ${c.bold(lpad(t + k(total), 7))}  ${heat(totalPct)(lpad(totalPct.toFixed(1) + '%', 6))}  ${c.dim(`of a ${k(window)} context, sent with every request`)}`);
  line();

  // Heaviest single tools.
  const all = servers.flatMap((s) => s.tools.map((tool) => ({ ...tool, server: s.name, tracked: s.calls !== null })));
  const heavy = [...all].sort((a, b) => b.tokens - a.tokens).slice(0, 8);
  if (heavy.length) {
    line(c.bold('  Heaviest tools'));
    const w = Math.min(48, Math.max(...heavy.map((x) => x.server.length + x.name.length + 3)));
    for (const x of heavy) {
      const used = !showCalls || !x.tracked ? '' : x.calls ? c.dim(`  used ${x.calls}x`) : c.red('  never used');
      line(`    ${pad(cut(`${x.server} · ${x.name}`, w), w)}  ${lpad(t + k(x.tokens), 6)}${used}`);
    }
    line();
  }

  // Dead weight: defined in Claude Code, never called in the window.
  if (showCalls) {
    const dead = all.filter((x) => x.tracked && !x.calls);
    const deadTokens = dead.reduce((a, x) => a + x.tokens, 0);
    const deadServers = servers.filter((s) => s.calls === 0);
    if (dead.length) {
      line(`  ${c.yellow('●')} ${c.bold(`${dead.length} of ${all.filter((x) => x.tracked).length} tools were never called in ${usage.days} days.`)}`);
      line(`    They cost ${c.bold(t + k(deadTokens))} tokens on every request${deadServers.length ? '.' : ' — consider turning them off in your client.'}`);
      if (deadServers.length) {
        line(`    Servers you never used: ${deadServers.map((s) => c.bold(s.name)).join(', ')}`);
        line(c.dim(`    Claude Code:  claude mcp remove <name>     Cursor / VS Code: toggle it off in MCP settings`));
      }
      line();
    } else if (all.some((x) => x.tracked)) {
      line(`  ${c.green('●')} Every tool was used at least once in ${usage.days} days. Nice and lean.`);
      line();
    }
    const outputs = all.filter((x) => x.resultTokens).sort((a, b) => b.resultTokens / b.calls - a.resultTokens / a.calls).slice(0, 3);
    if (outputs.length) {
      line(c.bold('  Biggest replies') + c.dim('  (average tokens a call adds to the chat)'));
      for (const x of outputs) line(`    ${pad(cut(`${x.server} · ${x.name}`, 48), 48)}  ${lpad('~' + k(Math.round(x.resultTokens / x.calls)), 6)}`);
      line();
    }
  }

  if (failed.length) {
    line(c.bold('  Could not measure'));
    for (const f of failed) line(`    ${c.red('✗')} ${pad(f.name, nameW)}  ${c.dim(f.error)}`);
    line();
  }

  const notes = [];
  if (tilde) notes.push('~ = offline estimate (±15%). Use --exact for real counts.');
  if (usage) notes.push(`Usage from ${usage.files} Claude Code session log${usage.files === 1 ? "" : "s"} on this machine.`);
  notes.push('Clients with tool search load some tools lazily, so they may pay less.');
  for (const n of notes) line(c.dim(`  ${n}`));
  line();
  return out.join('\n');
}
