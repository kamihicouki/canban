// Local interchange format for a manually selected set of tasks.
export function skydiveRows(snapshot, textAgent, source = textAgent ? 'file' : 'json', timeKnown = true) {
  const { workspace, observedAt, active, next } = snapshot ?? {};
  const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
  const time = Date.parse(observedAt);
  if (!validId(workspace) || !Number.isFinite(time) || time > Date.now() ||
      !/^\d{4}-/.test(observedAt) || new Date(time).toISOString() !== observedAt ||
      !Array.isArray(active) || !Array.isArray(next) || active.length + next.length > 200) {
    throw new Error('Skydive の workspace・観測日時・作業一覧を確認してください');
  }
  const agent = textAgent ?? 'Skydive';
  const scope = agent === 'Skydive' ? workspace : agent + '/' + workspace;
  const ids = new Set();
  function row(item, phase, listId) {
    const { id, title } = item ?? {};
    if (!validId(id) || ids.has(id) || typeof title !== 'string' || !title.trim() ||
        title.length > 220 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(title)) {
      throw new Error('作業IDの重複・形式またはタイトルを確認してください');
    }
    ids.add(id);
    return {
      key: scope + '/' + id, observedAt, listId, source, timeKnown, phase,
      ...(textAgent ? { taskTitle: title.trim() } : {}),
      title: '[' + agent + '・' + phase + '] ' + title.trim()
    };
  }
  return [...active.map(item => row(item, '進行中', 'doing')), ...next.map((item, i) => row(item, '次 ' + (i + 1), 'inbox'))];
}

// Legacy records mixed paste time, file mtime and observation time. Do not
// infer a live observation from an old timestamp or from card.updatedAt.
export function workObservation(row, now = Date.now()) {
  const parts = String(row.key ?? '').split('/');
  const name = parts.length === 2 ? 'Skydive' : parts.length === 3 ? parts[0] : '';
  const agent = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/.test(name) ? name : null;
  const source = ['paste', 'file', 'json'].includes(row.source) ? row.source : 'legacy';
  const stamp = Date.parse(row.observedAt);
  const known = source !== 'legacy' && row.timeKnown === true && Number.isFinite(stamp) &&
    new Date(stamp).toISOString() === row.observedAt && stamp <= now;
  const phase = /^(進行中|次 [1-9][0-9]{0,2})$/.test(row.phase) ? row.phase : undefined;
  return { agent, source, ...(phase ? { phase } : {}), observedAt: known ? row.observedAt : null,
    freshness: !known ? 'unknown' : now - stamp < 86400000 ? 'fresh' : 'stale' };
}
