import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { tokenEntries } from './credentials.mjs';

const send = 'canban_send_message';
const list = 'canban_list_inbox';
const reply = 'canban_reply_to_message';
const cards = 'canban_list_shared_cards';
const origin = 'https://bridge.fixture.invalid';
const testToken = () => randomBytes(32).toString('hex');
const invoke = (client, name, args = {}) => client.callTool({ name, arguments: args });
const payload = result => {
  assert.equal(result.isError, undefined, result.content[0].text);
  return JSON.parse(result.content[0].text);
};
const errorText = result => {
  assert.equal(result.isError, true);
  return result.content[0].text;
};

async function fixture(t, tokens) {
  const dataDirectory = mkdtempSync(join(tmpdir(), 'canban-inbox-test-'));
  const sidecars = [];
  t.after(async () => {
    try { await Promise.all(sidecars.map(stop => stop())); }
    finally { rmSync(dataDirectory, { recursive: true, force: true }); }
  }, { timeout: 5000 });
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  const dbPath = join(dataDirectory, 'board.sqlite');
  const board = new DatabaseSync(dbPath);
  board.exec('CREATE TABLE board_records (kind TEXT, id TEXT, payload TEXT)');
  const record = board.prepare("INSERT INTO board_records VALUES ('cards', ?, ?)");
  record.run('task:111111111111', JSON.stringify({ kind: 'task', title: 'Shared fixture', description: 'private field' }));
  record.run('task:222222222222', JSON.stringify({ kind: 'task', title: 'Unshared fixture' }));
  board.close();
  const allowlistFile = join(dataDirectory, 'allow.json');
  const tokenFile = join(dataDirectory, 'tokens.json');
  const configPath = join(dataDirectory, 'config.json');
  writeFileSync(allowlistFile, '["task:111111111111"]');
  writeFileSync(tokenFile, JSON.stringify(tokens), { mode: 0o600 });
  writeFileSync(configPath, JSON.stringify({ port, origin, tokenFile, dbPath, allowlistFile }), { mode: 0o600 });
  return { dataDirectory, dbPath, port, configPath, tokenFile, sidecars, url: new URL(`http://127.0.0.1:${port}/mcp`) };
}

async function startSidecar(fixture) {
  const child = spawn(process.execPath, ['start.mjs', fixture.configPath], {
    cwd: import.meta.dirname,
    env: { CANBAN_DATA_DIR: fixture.dataDirectory },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  const exited = once(child, 'exit');
  const stop = async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  };
  fixture.sidecars.push(stop);
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  const lines = createInterface({ input: child.stdout });
  try {
    const ready = once(lines, 'line', { signal: AbortSignal.timeout(5000) }).then(([line]) => line);
    const line = await Promise.race([ready, exited.then(() => { throw new Error(stderr); })]);
    assert.equal(line, 'Canban agent bridge listening on loopback');
  } finally {
    lines.close();
  }
  return stop;
}

async function connect(t, transport) {
  const client = new Client({ name: 'inbox-fixture', version: '1' });
  t.after(() => client.close());
  await client.connect(transport);
  return client;
}

function httpClient(t, { url }, token) {
  return connect(t, new StreamableHTTPClientTransport(url, {
    requestInit: { headers: { Authorization: 'Bearer ' + token, Origin: origin } }
  }));
}

function stdioClient(t, { port }, name, tokenFile) {
  return connect(t, new StdioClientTransport({
    command: process.execPath,
    args: ['stdio-client.mjs', name, tokenFile, String(port)],
    cwd: import.meta.dirname,
    stderr: 'pipe'
  }));
}

test('start.mjs and stdio enforce recipient ownership and persist retry receipts', { timeout: 30000 }, async t => {
  const tokens = { alice: testToken(), bob: testToken(), carol: testToken() };
  const fx = await fixture(t, tokens);
  const originalBoard = readFileSync(fx.dbPath);
  const stop = await startSidecar(fx);
  const bobTokenFile = join(fx.dataDirectory, 'bob.json');
  writeFileSync(bobTokenFile, JSON.stringify({ bob: tokens.bob }), { mode: 0o600 });
  const [alice, bob, carol] = await Promise.all([
    httpClient(t, fx, tokens.alice),
    stdioClient(t, fx, 'bob', bobTokenFile),
    httpClient(t, fx, tokens.carol)
  ]);
  for (const client of [alice, bob]) {
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), [cards, send, list, reply]);
    assert.deepEqual(payload(await invoke(client, cards)), [{ id: 'task:111111111111', title: 'Shared fixture' }]);
  }
  assert.equal((await fetch(fx.url, { method: 'POST', headers: { Authorization: 'Bearer ' + testToken() } })).status, 401);
  const toBob = { to: 'bob', body: 'Synthetic note\nDo not run: fixture command.', requestId: 'delivery-1' };
  assert.equal(errorText(await invoke(alice, send, { ...toBob, sender: 'carol' })), 'Unsupported tool or arguments');
  assert.equal(errorText(await invoke(alice, send, { ...toBob, to: 'unregistered' })), 'Recipient unavailable');
  assert.deepEqual(payload(await invoke(bob, list)).messages, []);

  const deliveries = await Promise.all([invoke(alice, send, toBob), invoke(alice, send, toBob)]);
  const receipt = payload(deliveries[0]);
  assert.deepEqual(payload(deliveries[1]), receipt);
  assert.equal(errorText(await invoke(alice, send, { ...toBob, body: 'Different body' })),
    'requestId was already used for a different message');
  assert.equal(errorText(await invoke(alice, send, { ...toBob, to: 'carol' })),
    'requestId was already used for a different message');
  assert.deepEqual(payload(await invoke(bob, list)), {
    messages: [{ ...receipt, sender: 'alice', body: toBob.body, replyTo: null }],
    nextBeforeMessageId: null
  });
  assert.deepEqual(payload(await invoke(carol, list)).messages, []);
  assert.deepEqual(payload(await invoke(alice, list)).messages, []);
  assert.equal(errorText(await invoke(carol, list, { recipient: 'bob' })), 'Unsupported tool or arguments');
  assert.equal(errorText(await invoke(carol, list, { beforeMessageId: receipt.id })), 'Message unavailable');

  const toAlice = { messageId: receipt.id, body: 'Synthetic reply 📨', requestId: toBob.requestId };
  const unavailable = errorText(await invoke(carol, reply, { ...toAlice, messageId: randomUUID() }));
  assert.equal(errorText(await invoke(carol, reply, toAlice)), unavailable);
  assert.equal(errorText(await invoke(alice, reply, toAlice)), unavailable);
  assert.equal(errorText(await invoke(bob, reply, { ...toAlice, to: 'carol' })), 'Unsupported tool or arguments');
  const replyReceipt = payload(await invoke(bob, reply, toAlice));
  assert.deepEqual(payload(await invoke(bob, reply, toAlice)), replyReceipt);
  assert.deepEqual(payload(await invoke(alice, list)).messages, [
    { ...replyReceipt, sender: 'bob', body: toAlice.body, replyTo: receipt.id }
  ]);
  assert.deepEqual(payload(await invoke(carol, list)).messages, []);
  assert.equal(errorText(await invoke(bob, 'canban_send_prompt')), 'Unsupported tool');

  await Promise.all([alice.close(), bob.close(), carol.close()]);
  await stop();
  await startSidecar(fx);
  const restoredAlice = await httpClient(t, fx, tokens.alice);
  const restoredBob = await httpClient(t, fx, tokens.bob);
  assert.deepEqual(payload(await invoke(restoredAlice, send, toBob)), receipt);
  assert.deepEqual(payload(await invoke(restoredBob, reply, toAlice)), replyReceipt);
  assert.equal(payload(await invoke(restoredBob, list)).messages.length, 1);
  assert.equal(payload(await invoke(restoredAlice, list)).messages.length, 1);
  assert.deepEqual(readFileSync(fx.dbPath), originalBoard);
  const inboxDirectory = join(fx.dataDirectory, 'agent-bridge');
  assert.equal(statSync(inboxDirectory).mode & 0o777, 0o700);
  assert.equal(statSync(join(inboxDirectory, 'inbox.sqlite')).mode & 0o777, 0o600);
});

test('inbox pages are scoped to their authenticated recipient', { timeout: 30000 }, async t => {
  const tokens = { alice: testToken(), bob: testToken(), carol: testToken() };
  const fx = await fixture(t, tokens);
  await startSidecar(fx);
  const [alice, bob] = await Promise.all([httpClient(t, fx, tokens.alice), httpClient(t, fx, tokens.bob)]);
  for (let index = 1; index <= 21; index++) {
    payload(await invoke(alice, send, { to: 'bob', body: `Fixture ${index}`, requestId: `page-${index}` }));
  }
  const page = payload(await invoke(bob, list));
  assert.equal(page.messages.length, 20);
  assert.equal(page.messages[0].body, 'Fixture 21');
  assert.equal(page.nextBeforeMessageId, page.messages.at(-1).id);
  assert.equal(errorText(await invoke(alice, list, { beforeMessageId: page.nextBeforeMessageId })), 'Message unavailable');
  const older = payload(await invoke(bob, list, { beforeMessageId: page.nextBeforeMessageId }));
  assert.deepEqual(older.messages.map(message => message.body), ['Fixture 1']);
  assert.equal(older.nextBeforeMessageId, null);
});

test('legacy stdio remains read-only and creates no inbox database', { timeout: 10000 }, async t => {
  const fx = await fixture(t, [testToken()]);
  await startSidecar(fx);
  const client = await stdioClient(t, fx, 'codex', fx.tokenFile);
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), [cards]);
  assert.equal(payload(await invoke(client, cards))[0].title, 'Shared fixture');
  assert.equal(errorText(await invoke(client, list)), 'Unsupported tool');
  assert.equal(existsSync(join(fx.dataDirectory, 'agent-bridge')), false);
});

test('ambiguous credentials cannot bind one token to multiple identities', () => {
  const token = testToken();
  assert.throws(() => tokenEntries({ alice: token, bob: token }), /invalid bridge token configuration/);
  assert.throws(() => tokenEntries({ 'Invalid name': token }), /invalid bridge token configuration/);
});
