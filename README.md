# mcp-costs

**See how many tokens your MCP servers eat before you type a word.**

Every MCP server you add sends its full tool list (names, descriptions, JSON schemas) to the model on **every request**. Five or six servers can quietly take 20–30k tokens of your context window, mostly for tools you never use.

`mcp-costs` reads your existing MCP config, asks each server for its tools, and shows you what it costs. If you use Claude Code, it also checks your session logs and points out the tools you never call.

```bash
npx mcp-costs
```

No install, no API key, no config. Node 18.17+.

![mcp-costs report](docs/report.png)

<sub>Six popular public servers on a demo machine. Call counts come from a sample session log.</sub>

## What it tells you

- **Tokens per server** and how much of a 200k context window that is.
- **Heaviest single tools.** One tool with a giant schema can cost more than a whole server.
- **Tools you never call** (Claude Code users): how many there are, and what they cost on every request.
- **Biggest replies:** which tools dump the most text into the chat when they run.
- **Servers that fail to start**, with the reason (missing command, needs sign-in, timeout).

## Where it looks

It finds servers in these places automatically. The same server listed in several clients is measured once.

| Client | Files |
|---|---|
| Claude Code | `~/.claude.json` (user and local scope), `.mcp.json` |
| Claude Desktop | `claude_desktop_config.json` |
| Cursor | `~/.cursor/mcp.json`, `.cursor/mcp.json` |
| VS Code | user `mcp.json`, `.vscode/mcp.json` |
| Windsurf | `~/.codeium/windsurf/mcp_config.json` |
| Gemini CLI | `~/.gemini/settings.json`, `.gemini/settings.json` |

Any other file: `npx mcp-costs --config path/to/mcp.json`

Local (stdio) and remote (Streamable HTTP) servers both work. Remote servers that need OAuth are listed as skipped.

## Options

```
--config <file>   Read this MCP config instead of auto-detecting (repeatable)
--days <n>        How far back to look in Claude Code logs (default 30)
--no-usage        Skip reading Claude Code logs
--window <n>      Context size for the % column (default 200000)
--timeout <s>     Seconds to wait for each server (default 30)
--exact           Real counts via Anthropic's count_tokens API
--model <id>      Model for --exact (default claude-opus-5-5)
--list            Only list the servers found, do not start them
--json            Machine-readable output
```

## How accurate is it?

The default numbers (marked `~`) are an offline estimate. The ratio was calibrated against real Claude input-token counts for five popular public servers (filesystem, memory, playwright, github, sequential-thinking) and landed within −11% to +6% of the real number.

Want exact numbers? With an Anthropic API key:

```bash
ANTHROPIC_API_KEY=sk-... npx -p @anthropic-ai/sdk -p mcp-costs mcp-costs --exact
```

This calls Anthropic's `count_tokens` endpoint once with and once without your tools, and scales the report to match.

Clients that support tool search (deferred loading) may load only part of the list up front, so they can pay less than this report shows. Think of the numbers as what you pay when every tool is loaded.

## Is it safe to run?

- It starts each server **exactly the way your client already does**, using the command in your config, asks for the tool list, and stops it. It does not call any tools.
- Want to see what it will start first? Run `npx mcp-costs --list`.
- Nothing leaves your machine, except remote MCP servers you already configured, and the token-count API if you pass `--exact`.
- Claude Code logs are read locally to count calls. Nothing is stored or uploaded.
- Zero dependencies. About 750 lines of plain JavaScript you can read in one sitting.

## How to slim down

- **Remove servers you never use.** Claude Code: `claude mcp remove <name>`. Cursor and VS Code: switch the server off in MCP settings.
- **Turn off single tools.** Cursor and VS Code let you untick individual tools per server.
- **Load per project, not globally.** Put project-only servers in that project's `.mcp.json` instead of your user config.

## License

MIT
