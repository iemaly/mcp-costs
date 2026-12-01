// Token math. The default is an offline estimate; --exact asks Anthropic's
// count_tokens endpoint and scales every number to match it.

// Calibrated against real Claude input-token counts for 5 popular public MCP
// servers (filesystem, memory, playwright, github, sequential-thinking):
// tool definitions came out at ~2.5 characters per token, within -11%..+6%.
// Plain prose (server instructions, text replies) packs more per token.
const JSON_CHARS_PER_TOKEN = 2.5;
const PROSE_CHARS_PER_TOKEN = 3.5;
// Typical cost of one screenshot-sized image in a tool result.
export const IMAGE_TOKENS = 1600;

/** What the model actually sees for one tool. */
export function toolDefinition(tool) {
  return {
    name: tool.name,
    description: tool.description || '',
    input_schema: tool.inputSchema || { type: 'object', properties: {} },
  };
}

/** Objects are measured as JSON; strings as prose. */
export function estimate(textOrObject) {
  if (typeof textOrObject === 'string') return Math.ceil(textOrObject.length / PROSE_CHARS_PER_TOKEN);
  return Math.ceil(JSON.stringify(textOrObject).length / JSON_CHARS_PER_TOKEN);
}

const safeName = (s) => s.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);

/**
 * Returns the real token count of all tool definitions combined, using the
 * official SDK. Needs ANTHROPIC_API_KEY and @anthropic-ai/sdk.
 */
export async function exactTotal(servers, model) {
  let Anthropic;
  try {
    ({ default: Anthropic } = await import('@anthropic-ai/sdk'));
  } catch {
    throw new Error('--exact needs the Anthropic SDK. Run:\n  npx -p @anthropic-ai/sdk -p mcp-costs mcp-costs --exact');
  }
  if (!process.env.ANTHROPIC_API_KEY) throw new Error('--exact needs ANTHROPIC_API_KEY in your environment.');
  const client = new Anthropic();
  const messages = [{ role: 'user', content: 'hi' }];
  const tools = [];
  const seen = new Set();
  for (const s of servers) {
    for (const t of s.tools) {
      const def = toolDefinition(t);
      let name = safeName(`${s.name}__${def.name}`);
      while (seen.has(name)) name = safeName(name.slice(0, 60) + Math.random().toString(36).slice(2, 5));
      seen.add(name);
      tools.push({ ...def, name });
    }
  }
  const base = await client.messages.countTokens({ model, messages });
  const withTools = await client.messages.countTokens({ model, messages, tools });
  return withTools.input_tokens - base.input_tokens;
}
