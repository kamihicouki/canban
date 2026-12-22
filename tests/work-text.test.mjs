import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../server/store.mjs';
import { parseWorkText } from '../server/work-text.mjs';
import { skydiveRows } from '../server/skydive.mjs';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'canban-text-'));
  const file = join(dir, 'work.txt');
  const data = join(dir, 'board');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function run(input, day, confirmation, fail = false, agent = 'Skydive') {
    writeFileSync(file, input);
    const args = ['scripts/import-skydive.mjs', file, '--text', 'demo', '--agent', agent,
      '--at', '2026-01-0' + day + 'T00:00:00.000Z'];
    if (confirmation !== undefined) args.push('--apply', '--confirm', confirmation);
    const result = spawnSync(process.execPath, args, {
      env: { CANBAN_DATA_DIR: data }, encoding: 'utf8', timeout: 10000
    });
    assert.equal(result.status, fail ? 1 : 0, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /private-marker/);
    if (fail) return assert.equal(result.stdout, '');
    return JSON.parse(result.stdout);
  }
  return { run, data };
}

test('text CLI compares the board, guards apply and preserves manual edits', async t => {
  const { run, data } = fixture(t);
  const input = '進行中：\r\n- [a] 調査\r\n\r\n次に行う\r\n- 集計\r\n- 報告';
  const first = run(input, 1);
  const missingConfirmation = spawnSync(process.execPath,
    ['scripts/import-skydive.mjs', join(data, '..', 'work.txt'), '--text', 'demo', '--apply'],
    { env: { CANBAN_DATA_DIR: data } });
  assert.equal(missingConfirmation.status, 1);
  assert.equal(existsSync(data), false);
  assert.deepEqual(first.preview.map(p => p.list), ['進行中', '受信箱', '受信箱']);
  assert.match(first.preview[2].title, /次 2/);
  assert.ok(first.preview.every(p => p.action === 'create'));
  run(input + '\n- 追加', 1, first.confirmation, true);
  assert.equal(existsSync(data), false);
  assert.equal(run(input, 1, first.confirmation).created, 3);
  const duplicate = run(input, 1);
  assert.ok(duplicate.preview.every(p => p.reason === 'duplicate'));
  assert.equal(run(input, 1, duplicate.confirmation).skipped, 3);

  const changed = '進行中\n- 集計\n次に行う\n- [a] 検証';
  const before = run(changed, 2);
  assert.deepEqual(before.preview.map(p => p.listId), ['doing', 'inbox']);
  assert.match(before.preview[1].previousImport, /調査/);
  const store = new Store(data);
  try {
    const cards = (await store.load()).cards;
    const a = Object.keys(cards).find(id => cards[id].skydive.key === 'demo/a');
    assert.ok(a);
    await store.updateTask({ cardId: a, title: 'private-marker', description: 'private-marker' });
    await store.moveCard({ cardId: a, toListId: 'review', order: 42 });
    await store.createTask({ title: '要確認', description: 'private-marker' });
    const saved = await store.load();
    run(changed, 2, before.confirmation, true);
    const after = run(changed, 2);
    assert.equal(after.preview[1].listId, 'review');
    assert.deepEqual(after.preview[1].preserved, ['title', 'description', 'position']);
    assert.deepEqual(await store.load(), saved);
    assert.equal(run(changed, 2, after.confirmation).updated, 2);
    const updated = (await store.load()).cards;
    assert.equal(updated[a].title, 'private-marker');
    assert.equal(updated[a].description, 'private-marker');
    assert.equal(updated[a].order, 42);
    assert.equal(Object.keys(updated).length, 4);
    assert.equal(run(input, 1).preview[0].reason, 'older');
    const conflict = run('進行中\n- 要確認', 3);
    assert.equal(conflict.preview[0].reason, 'possible-duplicate');
    assert.equal(run('進行中\n- 要確認', 3, conflict.confirmation).skipped, 1);
    const other = run('進行中\n- [a] 検証', 2, undefined, false, 'Claude');
    assert.equal(other.preview[0].action, 'create');
    assert.match(other.preview[0].title, /Claude/);
    assert.deepEqual(after.preview[1].changes, ['observation']);
    assert.equal(run('進行中\n- [a] 別名', 2).preview[0].reason, 'same-time-conflict');
  } finally {
    await store.close();
  }
});

test('reject ambiguous sections, duplicate identities and unsafe input without echoing it', t => {
  const { run, data } = fixture(t);
  for (const input of ['', '- 作業', '進行中\n- ', '保留\n- 作業', '進行中\n進行中\n- 作業',
    '進行中\n- 作業\n次に行う\n- 作業', '進行中\n- [a] 甲\n- [a] 乙',
    '進行中\n- [ ] 未定', '進行中\n- a\u001bb', '進行中\n- ' + '字'.repeat(221)]) {
    assert.throws(() => skydiveRows(parseWorkText(input, 'demo', '2026-01-01T00:00:00.000Z').snapshot));
  }
  run('進行中\n- private-marker\n状態不明', 1, undefined, true);
  assert.equal(existsSync(data), false);
});

test('a new observation reorders the queue including the unchanged middle card', async t => {
  const { run, data } = fixture(t);
  const original = '次に行う作業\n・甲\n・乙\n・丙';
  const reversed = '次に行う作業\n・丙\n・乙\n・甲';
  run(original, 1, run(original, 1).confirmation);
  run(reversed, 3, run(reversed, 3).confirmation);
  assert.ok(run(original, 2).preview.every(row => row.reason === 'older'));
  const store = new Store(data);
  try {
    const cards = Object.values((await store.load()).cards).sort((a, b) => a.order - b.order);
    assert.deepEqual(cards.map(c => c.skydive.taskTitle), ['丙', '乙', '甲']);
  } finally {
    await store.close();
  }
});

test('board paste is preview-only until confirmed and rejects stale input or board atomically', async t => {
  const { data } = fixture(t);
  const store = new Store(data);
  const groups = [
    { agent: 'Skydive', text: '進行中\n- [a] デモ' },
    { agent: 'Dots', text: '次に行う\n- [a] デモ\n- 保留候補' }
  ];
  const paste = (extra = {}) => store.importBoardWork({ workspace: 'demo', groups, ...extra });
  const confirm = ({ confirmation, observedAt }) => ({ confirmation, observedAt });
  try {
    await store.createTask({ title: '保留候補', description: 'private-marker' });
    const before = await store.load();
    const first = await paste();
    assert.deepEqual(await store.load(), before);
    assert.deepEqual(first.items.map(i => i.reason ?? i.action), ['create', 'create', 'possible-duplicate']);
    assert.ok(!JSON.stringify(first).includes('private-marker'));
    const changed = [{ ...groups[0], text: groups[0].text + ' ' }, groups[1]];
    await assert.rejects(paste({ ...confirm(first), groups: changed }), /再度/);
    assert.deepEqual(await store.load(), before);
    await store.createTask({ title: '別件' });
    await assert.rejects(paste(confirm(first)), /再度/);
    const fresh = await paste();
    assert.deepEqual(await paste(confirm(fresh)), { created: 2, updated: 0, skipped: 1 });
    await assert.rejects(paste(confirm(fresh)), /再度/);
    assert.deepEqual((await paste()).items.map(i => i.reason), ['duplicate', 'duplicate', 'possible-duplicate']);
    const [id] = Object.entries((await store.load()).cards).find(([, c]) => c.skydive?.key === 'demo/a');
    await store.updateTask({ cardId: id, title: '手動', description: 'private-marker' });
    await store.moveCard({ cardId: id, toListId: 'review', order: 42 });
    groups[0].text = '次に行う\n- [a] 改名';
    const update = await paste();
    assert.deepEqual(update.items[0].preserved, ['title', 'description', 'position']);
    assert.equal(update.items[0].listId, 'review');
    assert.ok(!JSON.stringify(update).includes('private-marker'));
    await paste(confirm(update));
    const saved = await store.load();
    const card = saved.cards[id];
    assert.deepEqual([card.title, card.description, card.listId, card.order], ['手動', 'private-marker', 'review', 42]);
    for (const bad of [[], [groups[0], groups[0]], [groups[0], { agent: 'Dots', text: 'private-marker' }],
      [{ agent: 'Dots', text: '未定\n- private-marker' }], [{ agent: 'Dots', text: '進行中\n- x\u202eprivate-marker' }]]) {
      await assert.rejects(paste({ groups: bad }), e => !e.message.includes('private-marker'));
    }
    assert.deepEqual(await store.load(), saved);
  } finally {
    await store.close();
  }
});

test('board queue refresh preserves the middle rank and replay writes nothing', async t => {
  const { data } = fixture(t);
  const store = new Store(data);
  const request = { workspace: 'demo', groups: [{ agent: 'Codex', text: '次に行う\n- 甲\n- 乙\n- 丙' }] };
  async function apply() {
    const { observedAt, confirmation } = await store.importBoardWork(request);
    return store.importBoardWork({ ...request, observedAt, confirmation });
  }
  try {
    assert.equal((await apply()).created, 3);
    request.groups[0].text = '次に行う\n- 丙\n- 乙\n- 甲';
    assert.equal((await apply()).updated, 3);
    const saved = await store.load();
    const sorted = Object.values(saved.cards).sort((a, b) => a.order - b.order);
    assert.deepEqual(sorted.map(c => c.skydive.taskTitle), ['丙', '乙', '甲']);
    assert.deepEqual(await apply(), { created: 0, updated: 0, skipped: 3 });
    assert.deepEqual(await store.load(), saved);
  } finally {
    await store.close();
  }
});

test('source age is independent of paste time, activity and private metadata', async t => {
  const { workObservation } = await import('../server/skydive.mjs');
  const now = Date.parse('2026-01-02T00:00:00.000Z');
  const record = { key: 'Dots/demo/id', source: 'paste', timeKnown: true, description: 'private-marker' };
  for (const [age, freshness] of [[-1, 'unknown'], [0, 'fresh'], [86399999, 'fresh'], [86400000, 'stale']]) {
    const observedAt = new Date(now - age).toISOString();
    assert.deepEqual(workObservation({ ...record, observedAt }, now), {
      agent: 'Dots', source: 'paste', observedAt: age < 0 ? null : observedAt, freshness
    });
  }
  assert.deepEqual(workObservation({ key: 'demo/a', observedAt: new Date(now).toISOString() }, now),
    { agent: 'Skydive', source: 'legacy', observedAt: null, freshness: 'unknown' });

  const store = new Store(fixture(t).data);
  const old = '2020-01-01T00:00:00.000Z';
  const recent = new Date(Date.now() - 60000).toISOString();
  const groups = ['Skydive','Codex','Dots'].map((agent, i) => ({ agent, text: '進行中\n- [a] 確認', observedAt: [old, recent, undefined][i] }));
  const paste = (extra = {}) => store.importBoardWork({ workspace: 'demo', groups, ...extra });
  try {
    const { confirmation, observedAt, items } = await paste();
    assert.deepEqual(items.map(i => i.observation.freshness), ['stale','fresh','unknown']);
    groups[0].observedAt = recent;
    await assert.rejects(paste({ confirmation, observedAt }), /再度/);
    groups[0].observedAt = old;
    await paste({ confirmation, observedAt });
    const saved = await store.load();
    assert.equal(Object.values(saved.cards).find(c => c.skydive.key.startsWith('Dots/')).skydive.observedAt, null);
    groups[0].text = groups[1].text = '進行中\n- [a] 新名称';
    groups[0].observedAt = undefined;
    groups[1].observedAt = old;
    groups[2].observedAt = old;
    const retry = await paste();
    assert.deepEqual(retry.items.map(i => i.reason || i.action), ['unknown-time','older','update']);
    assert.equal(retry.items[2].previousSource.freshness, 'unknown');
    for (const bad of ['invalid', '2099-01-01T00:00:00.000Z', '2020-02-31T00:00:00.000Z']) {
      groups[0].observedAt = bad;
      await assert.rejects(paste());
    }
    assert.deepEqual(await store.load(), saved);
  } finally { await store.close(); }
});

test('ambiguous names require a reviewed decision and can only bind a matching free task once', async t => {
  const store = new Store(fixture(t).data);
  const groups = ['Dots','Codex'].map(agent => ({ agent, text: '進行中\n- [a] 調査' }));
  const paste = (resolutions = [], extra = {}) => store.importBoardWork({ workspace: 'demo', groups, resolutions, ...extra });
  const confirm = ({ confirmation, observedAt }) => ({ confirmation, observedAt });
  try {
    const { cardId } = await store.createTask({ title: '調査', description: 'private-marker', listId: 'review' });
    await store.createTask({ title: '調査' });
    const other = await store.createTask({ title: '別件' });
    const before = await store.load();
    const first = await paste();
    assert.equal(first.items[0].choices.length, 2);
    assert.ok(first.items.every(i => i.reason === 'possible-duplicate'));
    const choices = first.items.map(({key},i) => ({ key, choice: i ? 'new' : cardId }));
    await assert.rejects(paste(choices, confirm(first)), /再度/);
    await assert.rejects(paste(choices.map(c => ({...c, choice:cardId}))));
    await assert.rejects(paste([{...choices[0], choice:other.cardId}]));
    const approved = await paste(choices);
    assert.deepEqual(approved.items.map(i => i.action), ['update','create']);
    assert.deepEqual(approved.items[0].preserved, ['title','description','position']);
    assert.equal(approved.items[0].list, 'レビュー');
    assert.ok(!JSON.stringify(approved).includes('private-marker'));
    assert.deepEqual(await store.load(), before);
    await paste(choices, confirm(approved));
    const saved = await store.load();
    const { skydive, ...untouched } = saved.cards[cardId];
    assert.equal(skydive.key, 'Dots/demo/a');
    assert.deepEqual(untouched, before.cards[cardId]);
    await assert.rejects(paste(choices, confirm(approved)));
    assert.ok((await paste()).items.every(i => i.reason === 'duplicate'));
    assert.deepEqual(await store.load(), saved);
  } finally { await store.close(); }
});

test('an agent label on a manual card is not silently stripped for attachment', async t => {
  const store = new Store(fixture(t).data);
  try {
    const { cardId } = await store.createTask({ title: '[Codex・進行中] 調査', description: 'private-marker' });
    const args = { workspace: 'demo', groups: [{ agent: 'Dots', text: '進行中\n- [x] 調査' }] };
    const before = await store.load();
    const [item] = (await store.importBoardWork(args)).items;
    assert.equal(item.reason, 'possible-duplicate');
    assert.deepEqual(item.choices, []);
    assert.ok(!JSON.stringify(item).includes('private-marker'));
    await assert.rejects(store.importBoardWork({ ...args, resolutions: [{ key: item.key, choice: cardId }] }), /再確認/);
    assert.deepEqual(await store.load(), before);
  } finally { await store.close(); }
});

test('refreshing one observation keeps its order, then a real phase change still moves it', async t => {
  const store = new Store(fixture(t).data);
  try {
    const group = { agent: 'Dots', text: '進行中\n- [x] 作業', observedAt: '2024-01-01T00:00:00.000Z' };
    const paste = extra => store.importBoardWork({ workspace: 'demo', groups: [group], ...extra });
    const apply = ({ confirmation, observedAt }) => paste({ confirmation, observedAt });
    await apply(await paste());
    const [[id, original]] = Object.entries((await store.load()).cards);
    await new Promise(resolve => setTimeout(resolve, 5));
    await store.createTask({ title: '後続', listId: 'doing' });
    group.observedAt = '2024-01-02T00:00:00.000Z';
    const refresh = await paste();
    assert.deepEqual(refresh.items[0].changes, ['description', 'observation']);
    await apply(refresh);
    const card = (await store.load()).cards[id];
    assert.ok(Date.parse(card.updatedAt) > Date.parse(original.updatedAt));
    assert.equal(card.order, original.order);
    assert.deepEqual(card.history, original.history);
    assert.equal(card.skydive.order, original.order);
    assert.match(card.description, /2024-01-02/);
    group.observedAt = '2024-01-03T00:00:00.000Z';
    group.text = '次に行う\n- [x] 作業';
    const move = await paste();
    assert.ok(move.items[0].changes.includes('position'));
    await apply(move);
    assert.equal((await store.load()).cards[id].listId, 'inbox');
  } finally { await store.close(); }
});

test('CLI rejects future dates and invisible controls without writing or echoing input', t => {
  const { data } = fixture(t);
  const file = join(data, '..', 'bad.txt');
  const future = new Date(Date.now() + 86400000).toISOString();
  for (const [input, args] of [
    ['進行中\n- private-marker', ['--text', 'demo', '--at', future]],
    ...[future, '2024-01-01T00:00:00.000Z'].map(observedAt => [
      JSON.stringify({ workspace:'demo', observedAt, active:[{ id:'a', title: 'private-marker' + (observedAt === future ? '' : '\u202e') }], next:[] }),
      ['--apply']
    ])
  ]) {
    writeFileSync(file, input);
    const result = spawnSync(process.execPath, ['scripts/import-skydive.mjs', file, ...args],
      { env: { CANBAN_DATA_DIR: data }, encoding: 'utf8' });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /private-marker/);
    assert.equal(existsSync(data), false);
  }
});
