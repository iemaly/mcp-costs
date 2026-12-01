// A tiny MCP server for tests: 3 tools, paginated in 2 pages, logs noise to stdout.
import { createInterface } from 'node:readline';
const tools = ['alpha', 'beta', 'gamma'].map((name) => ({
  name,
  description: `Does ${name} things. `.repeat(name === 'gamma' ? 20 : 1),
  inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
}));
process.stdout.write('starting up (not json)\n');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\n');
createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' }, instructions: 'Use me wisely.' } });
  else if (msg.method === 'tools/list') {
    const page = msg.params?.cursor === 'p2' ? tools.slice(2) : tools.slice(0, 2);
    send({ jsonrpc: '2.0', id: msg.id, result: { tools: page, ...(msg.params?.cursor ? {} : { nextCursor: 'p2' }) } });
  }
});
