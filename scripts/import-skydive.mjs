import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { skydiveRows } from '../server/skydive.mjs';
import { parseWorkText, planWork, workConfirmation } from '../server/work-text.mjs';
import { Store, normalize } from '../server/store.mjs';

function boardSnapshot(directory) {
  const file = join(directory, 'canban.sqlite');
  if (!existsSync(file)) return normalize();
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const state = { lists: [], cards: {} };
    const query = db.prepare(`SELECT kind, id, payload FROM board_records
      WHERE kind = 'lists' OR (kind = 'cards' AND json_extract(payload, '$.kind') = 'task')
      OR (kind = 'settings' AND id = 'defaultListId') ORDER BY kind, position`);
    for (const { kind, id, payload } of query.all()) {
      const value = JSON.parse(payload);
      if (kind === 'lists') state.lists.push(value);
      else if (kind === 'cards') state.cards[id] = value;
      else state.defaultListId = value;
    }
    return normalize(state);
  } finally {
    db.close();
  }
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    text: { type: 'string' }, agent: { type: 'string' }, at: { type: 'string' },
    apply: { type: 'boolean' }, confirm: { type: 'string' }
  } });
  const [file] = positionals;
  const textMode = values.text !== undefined;
  const directory = process.env.CANBAN_DATA_DIR;
  if (positionals.length !== 1 || (!textMode && (values.agent !== undefined || values.at !== undefined || values.confirm !== undefined)) ||
      (textMode && values.apply && !values.confirm)) {
    throw new Error('引数またはプレビューの確認値を確認してください');
  }
  if ((values.apply || textMode) && !directory?.trim()) throw new Error('CANBAN_DATA_DIR を明示してください');
  const stat = statSync(file);
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error('入力ファイルを確認してください');
  const input = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(file));
  let snapshot, textOptions;
  if (textMode) {
    const observedAt = values.at ?? stat.mtime.toISOString();
    const parsed = parseWorkText(input, values.text, observedAt, values.agent);
    snapshot = parsed.snapshot;
    textOptions = { agent: parsed.agent, timeKnown: values.at !== undefined, confirmation: values.confirm };
  } else {
    snapshot = JSON.parse(input);
  }
  const rows = skydiveRows(snapshot, textOptions?.agent, undefined, textOptions?.timeKnown);
  if (textMode) {
    const plan = planWork(boardSnapshot(directory), rows, textOptions.agent);
    const confirmation = workConfirmation(plan);
    if (!values.apply) return { preview: plan.map(item => item.preview), confirmation };
    if (confirmation !== values.confirm) throw new Error('再度プレビューしてください');
  } else if (!values.apply) {
    return { preview: rows };
  }
  const store = new Store();
  try {
    return await store.importSkydive(snapshot, textOptions);
  } finally {
    await store.close();
  }
}

try {
  console.log(JSON.stringify(await main(), null, 2));
} catch (error) {
  // Parser, filesystem and database errors can contain private input.
  const line = /^(\d+)行目/.exec(error.message)?.[1];
  const hint = line ? line + '行目の見出し・箇条書き・重複を確認してください。' : '';
  console.error(hint + '取り込みを中止しました。JSON 形式またはテキスト、CANBAN_DATA_DIR、確認値を確認し、再度プレビューしてください。');
  process.exitCode = 1;
}
