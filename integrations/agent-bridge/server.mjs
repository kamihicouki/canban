import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { tokenEntries } from './credentials.mjs';
import { openInbox } from './inbox.mjs';
import { callInboxTool, inboxTools, toolError, toolResult } from './inbox-tools.mjs';

const hash = s => createHash('sha256').update(s).digest();
const cardsTool = {
  name: 'canban_list_shared_cards',
  description: 'Read explicitly shared Canban task card titles only.',
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  inputSchema: { type: 'object', properties: {}, additionalProperties: false }
};
const inboxDefinitions = [...inboxTools].map(([name, { description, inputSchema, annotations }]) =>
  ({ name, description, inputSchema, annotations }));

export function sharedCards(dbPath, allowlistFile) {
  // No implicit export: a malformed or missing allowlist cannot expose a card.
  const ids = JSON.parse(readFileSync(allowlistFile, 'utf8'));
  if (!Array.isArray(ids) || ids.length > 50 || ids.some(id => typeof id !== 'string' || !/^task:[a-f0-9]{12}$/.test(id))) {
    throw new Error('invalid explicit allowlist');
  }
  if (!ids.length) return [];
  const db = new DatabaseSync(dbPath, {readOnly:true});
  try {
    const q = db.prepare("SELECT payload FROM board_records WHERE kind = 'cards' AND id = ?");
    return [...new Set(ids)].flatMap(id => {
      const row = q.get(id);
      if (!row) return [];
      const {kind, title} = JSON.parse(row.payload);
      return kind === 'task' && typeof title === 'string' ? [{id,title:title.slice(0,200)}] : [];
    });
  } finally { db.close(); }
}

export function makeBridge({ tokens, origin, listCards, dataDirectory }) {
  const expected = tokenEntries(tokens).map(({ agent, token }) => ({ agent, digest: hash('Bearer ' + token) }));
  const agents = new Set(expected.map(({ agent }) => agent).filter(agent => agent !== null));
  const inbox = agents.size ? openInbox(dataDirectory) : null;
  const server = createServer({requestTimeout:10000,headersTimeout:5000}, async (req,res) => {
    const reply = (status, message) => {
      res.writeHead(status, {'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store'});
      res.end(message);
    };
    res.setHeader('Cache-Control','no-store');
    if (!['/mcp','/v1/cards'].includes(req.url)) return reply(404,'Not found');
    if (req.headers.origin && req.headers.origin !== origin) return reply(403,'Forbidden');
    const supplied = hash(req.headers.authorization || '');
    const match = expected.map(({ digest }) => timingSafeEqual(supplied, digest)).indexOf(true);
    if (match < 0) {
      res.setHeader('WWW-Authenticate','Bearer');
      return reply(401,'Unauthorized');
    }
    const { agent } = expected[match];
    if (req.url === '/v1/cards') {
      if (req.method !== 'GET') { res.setHeader('Allow','GET'); return reply(405,'Method not allowed'); }
      try {
        const items = listCards(); res.setHeader('Content-Type','application/json'); return res.end(JSON.stringify({cards:items}));
      } catch { return reply(503,'Shared cards unavailable'); }
    }
    if (req.method !== 'POST') { res.setHeader('Allow','POST'); return reply(405,'Method not allowed'); }
    if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return reply(415,'Unsupported Media Type');
    const data = [];
    let bytes = 0, body;
    try {
      for await (const chunk of req.iterator({destroyOnReturn:false})) {
        bytes += chunk.length;
        if (bytes > 16384) return reply(413,'Request too large');
        data.push(chunk);
      }
      body = JSON.parse(Buffer.concat(data).toString('utf8'));
    } catch { return reply(400,'Invalid JSON'); }
    const mcp = new Server({name:'canban-agent-bridge',version:'0.1.0'}, {capabilities:{tools:{}}});
    mcp.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: agent === null ? [cardsTool] : [cardsTool, ...inboxDefinitions]
    }));
    mcp.setRequestHandler(CallToolRequestSchema, async ({params}) => {
      if (params.name === cardsTool.name && !Object.keys(params.arguments || {}).length) {
        try { return toolResult(listCards()); }
        catch { return toolError('Shared cards unavailable'); }
      }
      const tool = inboxTools.get(params.name);
      if (agent !== null && tool) return callInboxTool(tool, { inbox, agent, agents }, params.arguments);
      return toolError('Unsupported tool or arguments');
    });
    const transport = new StreamableHTTPServerTransport({enableJsonResponse:true});
    res.once('close', () => { void mcp.close(); });
    try { await mcp.connect(transport); await transport.handleRequest(req,res,body); }
    catch { if (!res.headersSent) reply(500,'Request failed'); else res.end(); }
  });
  if (inbox) server.once('close', () => inbox.close());
  return server;
}
