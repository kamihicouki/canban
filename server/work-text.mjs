import { workObservation } from './skydive.mjs';
import { createHash } from 'node:crypto';

const digest = value => createHash('sha256').update(value).digest('hex');
const scopeOf = key => key.slice(0, key.lastIndexOf('/'));
const canonical = title => title.trim().normalize('NFC').replace(/\s+/gu, ' ');

export function parseWorkText(input, workspace, observedAt, agent = 'Skydive') {
  if (!/^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(agent)) throw new Error('エージェント名が不正です');
  const snapshot = { workspace, observedAt, active: [], next: [] };
  const sections = new Set();
  const titles = new Set();
  let section;
  for (const [index, raw] of input.split(/\r?\n/).entries()) {
    const invalid = () => new Error((index + 1) + '行目の見出し・箇条書き・ID・重複を確認してください');
    if (/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(raw)) throw invalid();
    const line = raw.trim();
    if (!line) continue;
    const heading = /^(進行中|次に行う|次に行う作業)[:：]?$/.exec(line);
    if (heading) {
      section = heading[1] === '進行中' ? snapshot.active : snapshot.next;
      if (sections.has(section)) throw invalid();
      sections.add(section);
      continue;
    }
    const bullet = /^(?:[-*]\s+|・\s*)(.+)$/u.exec(line);
    if (!section || !bullet || titles.size >= 200) throw invalid();
    const item = /^(?:\[([a-zA-Z0-9_-]{1,80})\]\s+)?([^\s\[].*)$/u.exec(bullet[1]);
    if (!item) throw invalid();
    const title = canonical(item[2]);
    if (/^(進行中|次に行う|次に行う作業|未定|保留|完了)[:：]?$/.test(title)) throw invalid();
    if (titles.has(title)) throw invalid();
    titles.add(title);
    const id = item[1] ?? 'text_' + digest(title);
    section.push({ id, title });
  }
  if (!titles.size) throw new Error('取り込む作業がありません');
  return { snapshot, agent };
}

// Only fields needed for the decision leave this function. Never print stored notes.
export function planWork(state, rows, textAgent, resolutions) {
  const scope = scopeOf(rows[0]?.key ?? '');
  const lists = new Map(state.lists.map(list => [list.id, list.title]));
  const imported = new Map();
  const candidates = new Map();
  const titles = new Set();
  for (const [id, card] of Object.entries(state.cards)) {
    if (card.kind !== 'task') continue;
    if (card.skydive) {
      if (imported.has(card.skydive.key)) throw new Error('取り込み済みの作業IDが重複しています');
      imported.set(card.skydive.key, { id, card });
      if (textAgent && scopeOf(card.skydive.key) !== scope) continue;
    }
    if (!textAgent) continue;
    for (const title of [card.title, card.skydive?.title]) {
      if (!title) continue;
      const normalized = canonical(title.replace(/^\[[^\]]+・(?:進行中|次 \d+)\] /, ''));
      titles.add(normalized);
      // A stripped prefix can warn of a collision, but must never make
      // an unrelated, agent-labelled manual card eligible for attachment.
      if (resolutions && !card.archived && !card.skydive && canonical(title) === normalized) {
        if (!candidates.has(normalized)) candidates.set(normalized, []);
        candidates.get(normalized).push({ id, list: lists.get(card.listId) });
      }
    }
  }
  const plan = rows.map(row => {
    let { id, card } = imported.get(row.key) ?? {};
    const title = textAgent && canonical(row.taskTitle);
    const ambiguous = !card && textAgent && titles.has(title);
    const choices = ambiguous && resolutions ? candidates.get(title) ?? [] : undefined;
    const choice = resolutions?.get(row.key);
    const attach = choice && choice !== 'new';
    if (choice) {
      if (!ambiguous || (attach && !choices.some(c => c.id === choice))) throw new Error('一致候補を再確認してください');
      if (attach) { id = choice; card = state.cards[id]; }
      resolutions.delete(row.key);
    }
    const prev = card?.skydive;
    const keepTitle = !!attach || !!prev && (prev.keepTitle || card.title !== prev.title);
    const keepDescription = !!attach || !!prev && (prev.keepDescription || card.description !== prev.description);
    const keepPosition = !!attach || !!prev && (prev.keepPosition || card.listId !== prev.listId || card.order !== prev.order);
    const requested = lists.has(row.listId) ? row.listId : state.defaultListId;
    const listId = keepPosition ? card.listId : requested;
    // Undated pastes and file mtimes only order other undated snapshots.
    const previousTime = prev?.timeKnown === false
      ? (row.timeKnown ? undefined : prev.referenceAt)
      : prev?.observedAt;
    let reason;
    if (card?.archived) reason = 'archived';
    else if (prev && row.timeKnown === false && prev.timeKnown !== false) reason = prev.title === row.title ? 'duplicate' : 'unknown-time';
    else if (previousTime > row.observedAt) reason = 'older';
    else if (previousTime === row.observedAt) reason = prev.title === row.title ? 'duplicate' : 'same-time-conflict';
    else if (ambiguous && !choice) reason = 'possible-duplicate';
    const action = reason ? 'skip' : card ? 'update' : 'create';
    const target = reason && card ? card.listId : listId;
    const preserved = [];
    if (keepTitle) preserved.push('title');
    if (keepDescription) preserved.push('description');
    if (keepPosition) preserved.push('position');
    const description = (textAgent ?? 'Skydive') + ' ' + row.key +
      (row.timeKnown ? ' 観測 ' + row.observedAt : ' 観測日時不明') + '\n' + row.title;
    const previousPhase = prev?.phase ?? prev?.title?.match(/^\[[^\]]+・(進行中|次 \d+)\] /)?.[1];
    const needsMove = !keepPosition && (card?.listId !== listId || row.phase !== previousPhase);
    const preview = {
      key: row.key, title: row.title, observedAt: row.timeKnown ? row.observedAt : null, action, reason,
      ...(!row.timeKnown ? { referenceAt: row.observedAt } : {}),
      listId: target, list: lists.get(target), fromListId: card?.listId,
      previousImport: prev?.title, previousObservation: prev?.observedAt,
      observation: workObservation(row), previousSource: prev && workObservation(prev),
      fromList: lists.get(card?.listId), choices, choice,
      changes: reason ? [] : [
        ...(!keepTitle && card?.title !== row.title ? ['title'] : []),
        ...(!keepDescription && card?.description !== description ? ['description'] : []),
        'observation'
      ],
      preserved
    };
    return { preview, id, row, listId, keepTitle, keepDescription, keepPosition, description, needsMove };
  });
  // A queue rank change may require moving the unchanged middle item too.
  // A newer observation by itself must not reorder tasks or claim manual ownership.
  const reorder = plan.some(i => i.row.listId === 'inbox' && i.needsMove && i.preview.action !== 'skip');
  for (const item of plan) {
    const { preview, row, keepPosition, needsMove } = item;
    if (preview.action === 'skip') continue;
    if (needsMove || (reorder && row.listId === 'inbox' && !keepPosition)) {
      preview.changes.push('position');
    } else if (row.source === 'paste' && !row.timeKnown && preview.previousImport === row.title) {
      Object.assign(preview, { action: 'skip', reason: 'duplicate', changes: [] });
    }
  }
  return plan;
}

export function workConfirmation(plan) {
  // Relative freshness can cross the 24-hour boundary between preview and apply.
  return digest(JSON.stringify(plan.map(({ preview, id }) => [preview, id]),
    (key, value) => key === 'freshness' ? undefined : value));
}
