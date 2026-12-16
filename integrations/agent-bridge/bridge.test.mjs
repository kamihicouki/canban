import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { makeBridge } from './server.mjs';

test('loopback projection, authentication, origin and tool isolation', async () => {
  const token = randomBytes(32).toString('hex');
  const origin = 'https://approved.example';
  const server = makeBridge({tokens:[token], origin, listCards:()=>[{id:'demo',title:'Public sample'}]});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url = new URL('http://127.0.0.1:'+server.address().port+'/mcp');
  const headers = {Authorization:'Bearer '+token};
  const client = new Client({name:'test',version:'1'});
  try {
    assert.equal((await fetch(url,{method:'POST'})).status,401);
    assert.equal((await fetch(url,{method:'POST',headers:{...headers,Origin:'https://other.example'}})).status,403);
    assert.equal((await fetch(new URL('/admin',url),{headers})).status,404);
    assert.equal((await fetch(url,{headers})).status,405);
    assert.equal((await fetch(url,{method:'POST',headers:{...headers,'Content-Type':'application/json'},body:'x'.repeat(17000)})).status,413);
    const rest = await fetch(new URL('/v1/cards',url),{headers});
    assert.deepEqual(await rest.json(),{cards:[{id:'demo',title:'Public sample'}]});
    await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers}}));
    assert.deepEqual((await client.listTools()).tools.map(t=>t.name),['canban_list_shared_cards']);
    const listed = await client.callTool({name:'canban_list_shared_cards',arguments:{}});
    assert.deepEqual(JSON.parse(listed.content[0].text),[{id:'demo',title:'Public sample'}]);
    assert.equal((await client.callTool({name:'canban_send_prompt',arguments:{}})).isError,true);
    assert.equal((await client.callTool({name:'canban_list_inbox',arguments:{}})).isError,true);
  } finally {
    await client.close(); server.closeAllConnections(); await new Promise(resolve=>server.close(resolve));
  }
});

import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import {sharedCards} from './server.mjs';

test('board projection never returns unlisted, linked sessions or private fields',()=>{
  const dir=mkdtempSync(join(tmpdir(),'canban-agent-test-'));
  try {
    const file=join(dir,'fixture.sqlite');
    const allow=join(dir,'allow.json');
    const db=new DatabaseSync(file);
    db.exec('CREATE TABLE board_records(kind TEXT,id TEXT,payload TEXT)');
    const insert=db.prepare('INSERT INTO board_records VALUES(?,?,?)');
    insert.run('cards','task:aaaaaaaaaaaa',JSON.stringify({kind:'task',title:'Fixture',description:'not shared',links:['private-session']}));
    insert.run('cards','task:bbbbbbbbbbbb',JSON.stringify({kind:'task',title:'unlisted'}));
    insert.run('cards','task:cccccccccccc',JSON.stringify({kind:'session',title:'not a task'}));
    db.close();
    writeFileSync(allow,JSON.stringify(['task:aaaaaaaaaaaa','task:cccccccccccc']));
    assert.deepEqual(sharedCards(file,allow),[{id:'task:aaaaaaaaaaaa',title:'Fixture'}]);
    writeFileSync(allow,'["*"]');
    assert.throws(()=>sharedCards(file,allow),/allowlist/);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
