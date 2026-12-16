import { readFileSync } from 'node:fs';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { tokenEntries } from './credentials.mjs';
import { inboxTools, toolError } from './inbox-tools.mjs';

const [name, tokenFile, portArg = '4518'] = process.argv.slice(2);
const port = Number(portArg);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('invalid port');
const tokens = JSON.parse(readFileSync(tokenFile, 'utf8'));
const entries = tokenEntries(tokens);
const legacy = Array.isArray(tokens);
const entry = legacy
  ? entries[['codex', 'antigravity'].indexOf(name)]
  : entries.length === 1 && entries[0].agent === name && entries[0];
if (!entry) throw new Error('no scoped token for local client');

const remote = new Client({name:'canban-local-'+name,version:'0.1.0'});
await remote.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`), {
  requestInit: { headers: { Authorization: 'Bearer ' + entry.token } }
}));
const server=new Server({name:'canban-agent-bridge',version:'0.1.0'},{capabilities:{tools:{}}});
const allowed = new Set(['canban_list_shared_cards']);
if (!legacy) for (const tool of inboxTools.keys()) allowed.add(tool);
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:(await remote.listTools()).tools.filter(t=>allowed.has(t.name))}));
server.setRequestHandler(CallToolRequestSchema,({params})=>{
  if (!allowed.has(params.name)) return toolError('Unsupported tool');
  return remote.callTool(params);
});
server.onclose=()=>{void remote.close();};
await server.connect(new StdioServerTransport());
