import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.mjs';

test('Skydive CLI previews, imports once and preserves local work on refresh', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'canban-skydive-'));
  const file = join(dir, 'sample.json');
  const data = join(dir, 'board');
  const snapshot = { workspace: 'demo', observedAt: '2026-01-01T00:00:00.000Z',
    active: [{ id: 'x', title: '調査', secret: 'private-marker' }],
    next: [{ id: 'y', title: '確認' }, { id: 'z', title: '整理' }] };
  const run = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/import-skydive.mjs', file, ...args],
    { env: { ...process.env, CANBAN_DATA_DIR: data }, encoding: 'utf8', stdio: 'pipe' }));
  writeFileSync(file, 'private-marker invalid');
  assert.throws(() => run('--apply'), error =>
    error.stderr.includes('JSON 形式') && !error.stderr.includes('private-marker'));
  writeFileSync(file, JSON.stringify(snapshot));
  const preview = run().preview;
  assert.equal(preview.length, 3);
  assert.ok(!JSON.stringify(preview).includes('private-marker'));
  assert.equal(existsSync(data), false);
  assert.equal(run('--apply').created, 3);
  assert.equal(run('--apply').skipped, 3);
  const store = new Store(data);
  t.after(async () => {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const cards = (await store.load()).cards;
  assert.ok(!JSON.stringify(cards).includes('private-marker'));
  const [x,y,z] = Object.keys(cards).sort((a,b) => cards[a].order - cards[b].order);
  assert.equal(cards[x].listId, 'doing');
  assert.match(cards[y].title, /次 1/);
  assert.ok(cards[y].order < cards[z].order);
  await store.linkSession({ taskId: y, sessionId: 'codex:fixture' });
  await store.moveCard({ cardId: x, toListId: 'review' });
  await store.updateTask({ cardId: x, title: '手動' });
  const newer = { ...snapshot, observedAt: '2026-01-02T00:00:00.000Z',
    active: [snapshot.next[0]], next: snapshot.active };
  await store.importSkydive(newer);
  await assert.rejects(store.importSkydive({ ...newer, next: newer.active }), /重複/);
  assert.equal((await store.importSkydive(snapshot)).skipped, 3);
  const updated = (await store.load()).cards;
  assert.equal(updated[x].listId, 'review');
  assert.equal(updated[x].title, '手動');
  assert.equal(updated[y].listId, 'doing');
  assert.deepEqual(updated[y].links, ['codex:fixture']);
  assert.deepEqual(updated[z], cards[z]);
});

test('concurrent imports and later matching source titles preserve manual ownership', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'canban-refresh-'));
  const store = new Store(dir);
  t.after(async () => {
    await store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const sample = (day, title) => ({ workspace: 'demo', observedAt: '2026-02-0' + day + 'T00:00:00.000Z',
    active: [{ id: 'a', title }], next: [] });
  const results = await Promise.all([1, 1, 1].map(day => store.importSkydive(sample(day, '初期'))));
  assert.equal(results.filter(r => r.created).length, 1);
  const [cardId] = Object.keys((await store.load()).cards);
  const title = '[Skydive・進行中] 手動';
  await store.updateTask({ cardId, title, description: 'メモ' });
  await store.moveCard({ cardId, toListId: 'doing', order: 42 });
  await store.importSkydive(sample(3, '手動'));
  await store.importSkydive(sample(2, '古い'));
  await store.importSkydive(sample(4, '変更'));
  const card = (await store.load()).cards[cardId];
  assert.equal(card.title, title);
  assert.equal(card.description, 'メモ');
  assert.equal(card.order, 42);
  assert.equal(card.skydive.observedAt, sample(4).observedAt);
  assert.equal((await store.importSkydive({ ...sample(4, '別件'), workspace: 'other' })).created, 1);
  assert.equal(Object.keys((await store.load()).cards).length, 2);
});
