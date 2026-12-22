// 時間軸: the board by time, with the selected card docked on its right (the view switch, `i`; ui/lifetime.js).
// Included into board.html's script (shares its scope). Work comes first with observed context and next action;
// urgent standalone sessions stay visible, and inactive unbundled conversations fold at the end. The right side is the card itself — the same card as the overlay (card-overlay.js),
// docked on the pane layer over .inbox-main — so reading, answering and the details panel work as they do there.
// The list follows the same filters as the board; Enter opens the card large, Esc puts it back.
state.inbox = { sel: null, expanded: new Set(), createdExpanded: new Set(), unbundled: false, automationExpanded: new Set(), order: new Map() };
const inboxOn = () => timelineOn();
const inboxRows = () => $$('#board .irow').filter(row => row.checkVisibility ? row.checkVisibility() : !row.getClientRects || row.getClientRects().length > 0);
function inboxRow(x) {
  const { card, list, parentId } = x, task = card.kind === 'task';
  const status = task ? null : card.status;
  const statusKnown = !task && card.statusKnown !== false;
  const waiting = task ? workAttention(card) : rowWaitLine(card);
  const overview = task ? workOverview(card) : null;
  const familyId = typeof createdFamilyIdOf === 'function' ? createdFamilyIdOf(card) : null;
  const familyTone = familyId && typeof createdFamilyTone === 'function' ? createdFamilyTone(familyId) : null;
  const row = h('article', { class: `card irow${parentId ? ' irow-sub' : ''}${task ? ' irow-work' : ''}`, tabindex: 0, role: 'option', 'data-card-id': card.id, 'data-parent-id': parentId || '', 'data-family-id': familyId || null, 'data-family-tone': familyTone || null, 'data-life': lifeOf(card), 'data-day': daysAgo(card.updatedAt), 'data-status': statusKnown ? status || '' : 'unknown', 'aria-selected': String(state.inbox.sel === card.id), title: [card.title, waiting].filter(Boolean).join('\n') },
    task ? h('span', { class: 'irow-work-mark', html: picon('note', 14), 'aria-hidden': 'true' }) : faceGlyph(status, statusKnown),
    h('div', { class: 'irow-body grow' }, h('div', { class: 'irow-t', text: card.title }),
      h('div', { class: 'irow-s' }, faceWho(task ? 'task' : card.agent, card), sessionKindPill(card), dotPill(card), h('span', { class: 'ellipsis', text: (task ? `${list.title || list.name || '仕事'}${card.autoMoved ? '（自動移動）' : ''}` : (typeof cardLocationText === 'function' ? cardLocationText(card) : card.git?.branch || card.branch || '') || card.directory?.name || '') }), card.unread ? h('span', { class: 'fflag fflag-new', text: '新着' }) : null, card.archived ? h('span', { class: 'fflag', text: 'アーカイブ済み' }) : null),
      card.sourceKind === 'codex-cloud' && cloudCacheLabel(card),
      card.workObservation && h('div', { class: 'work-observation' }, observationLabel(card.workObservation)),
      waiting ? h('div', { class: 'irow-w', text: waiting }) : null,
      ...(task ? [
        h('div', { class: 'irow-fact', title: overview.purpose }, h('span', { text: '目的' }), h('span', { text: overview.purpose })),
        h('div', { class: 'irow-fact', title: [overview.current, overview.summary, overview.currentSource && (overview.currentAt ? fmtDate(overview.currentAt) : '発言時刻は未取得')].filter(Boolean).join(' · ') }, h('span', { text: '現在地' }), h('span', { text: overview.currentSource ? `${overview.currentAt ? relTime(overview.currentAt) : '発言時刻未取得'} · ${overview.current}` : overview.current })),
        h('div', { class: 'irow-fact', title: [overview.next, overview.nextSource, overview.nextAt && fmtDate(overview.nextAt)].filter(Boolean).join(' · ') }, h('span', { text: '次' }), h('span', { text: overview.nextSource ? `${overview.nextSource}${overview.nextAt ? '・' + relTime(overview.nextAt) : ''}: ${overview.next}` : overview.next })),
      ] : [])),
    h('span', { class: 'irow-time', title: fmtDate(card.updatedAt), text: relTime(card.updatedAt) }));
  const exchanges = task ? null : exchangePill(card); if (exchanges) $('.irow-s', row).append(exchanges);
  row.addEventListener('click', () => inboxSelect(card.id));
  row.addEventListener('dblclick', () => inboxExpand(card.id));
  row.addEventListener('keydown', (e) => {
    if (e.target !== row || e.metaKey || e.ctrlKey || e.altKey) return;
    const p = paneDocked() && panes[0]?.id === card.id ? panes[0] : null;
    const run = {
      Enter: () => inboxExpand(card.id),
      ...(!task ? { o: () => resume(card.id), x: () => workBundlePicker(row, card.id) } : {}),
      r: () => p?.el.querySelector('[data-sec="send"] textarea')?.focus(),
      m: () => listPicker(row, card, list.id),
      l: () => labelPicker(row, card.id, card, () => {}),
      d: () => p && toggleThreadSide(p, 'details'),
      f: () => p && p.kind === 'session' && !p.d?.session?.host && toggleThreadSide(p, 'changes'),
      ...Object.fromEntries(['w','q','s','e','n'].map(key => [key, () => p && cardWorkspaceAction(key, p)])),
      ...Object.fromEntries(PANE_MODES.map(([mode], i) => [String(i + 1), () => setPaneMode(mode)])),
    }[e.key];
    if (!run) return;
    e.preventDefault(); e.stopPropagation(); run();
  });
  return row;
}
function inboxGroups(b) {
  // A linked session belongs under its visible task, never also as a standalone row.
  const linked = new Set(b.lists.flatMap((l) => l.cards.filter((c) => c.kind === 'task').flatMap((c) => (c.links || []).map((s) => s.id))));
  const visibleSessions = new Map();
  for (const l of b.lists) for (const c of l.cards) if (c.kind !== 'task' && !linked.has(c.id)) visibleSessions.set(c.id, { card: c, list: l });
  // 作成された子チャットは親チャットが独立セッションとして表示されているならその配下にまとめる。
  const createdChildrenByParent = new Map();
  const nestedCreatedIds = new Set();
  for (const { card, list } of visibleSessions.values()) {
    const pid = card.createdParent?.id;
    if (!pid || pid === card.id || card.createdChats?.total > 0 || !visibleSessions.has(pid)) continue;
    if (!createdChildrenByParent.has(pid)) createdChildrenByParent.set(pid, []);
    createdChildrenByParent.get(pid).push({ card, list });
    nestedCreatedIds.add(card.id);
  }
  state.inbox.createdByParent = createdChildrenByParent;
  const groups = timelineGroups({ ...b, lists: b.lists.map((l) => ({ ...l, cards: l.cards.filter((c) => c.kind === 'task' || (!linked.has(c.id) && !nestedCreatedIds.has(c.id))) })) });
  // Preserve relative order inside a section across refreshes. New work joins at its end.
  const previous = state.inbox.order;
  for (const [,xs,,key] of groups) {
    const old = previous.get(key) || [];
    const positions = new Map(old.map((id,i) => [id,i]));
    xs.sort((a,b) => (positions.get(a.card.id) ?? Infinity) - (positions.get(b.card.id) ?? Infinity));
    previous.set(key, xs.map(x => x.card.id));
  }
  return groups;
}
function inboxTaskRows(x) {
  const { card, list } = x;
  const row = inboxRow(x);
  if (card.kind !== 'task') {
    const kids = state.inbox.createdByParent?.get(card.id) || [];
    if (!kids.length) return row;
    const hasActive = kids.some((k) => k.card.status === 'running' || k.card.status === 'waiting');
    const expanded = state.inbox.createdExpanded.has(card.id) ? true : (hasActive && !state.inbox.createdExpanded.has(`!${card.id}`));
    const shown = expanded ? kids : kids.filter((k) => k.card.id === state.inbox.sel);
    const more = kids.length - shown.length;
    const group = h('div', { class: 'iwork iwork-created', role: 'group', 'aria-label': `${card.title}の作成されたチャット`, 'data-task-id': card.id },
      row,
      ...(more || expanded ? [h('button', {
        class: 'irow-more', type: 'button', 'data-task-id': card.id, 'aria-expanded': String(expanded),
        text: expanded ? `作成されたチャットを折りたたむ（${kids.length}件）` : `作成されたチャット ${more} 件を表示`,
        onclick: () => {
          if (expanded) { state.inbox.createdExpanded.delete(card.id); state.inbox.createdExpanded.add(`!${card.id}`); }
          else { state.inbox.createdExpanded.delete(`!${card.id}`); state.inbox.createdExpanded.add(card.id); }
          refreshInboxList();
        },
      })] : []),
      ...shown.map((k) => inboxRow({ card: k.card, list: k.list, parentId: card.id })));
    return group;
  }
  if (!card.links?.length) return row;
  const expanded = state.inbox.expanded.has(card.id);
  const result = timelineChildren(card, { expanded: true, selected: state.inbox.sel });
  const children = expanded ? result.children : result.children.filter(c => c.id === state.inbox.sel);
  const more = result.children.length - children.length;
  const group = h('div', { class: 'iwork', role: 'group', 'aria-label': card.title, 'data-task-id': card.id }, row,
    ...children.map((child) => inboxRow({ card: { ...child, directory: child.directory ?? card.directory }, list, parentId: card.id })));
  if (more || expanded) group.append(h('button', {
    class: 'irow-more', type: 'button', 'data-task-id': card.id, 'aria-expanded': String(expanded),
    'aria-label': `${card.title}に紐付いたセッションを${expanded ? '折りたたむ' : `ほか${more}件表示`}`,
    text: expanded ? '紐付いた会話を折りたたむ' : `紐付いた会話 ${more} 件を表示`,
    onclick: () => { if (expanded) state.inbox.expanded.delete(card.id); else state.inbox.expanded.add(card.id); refreshInboxList(); },
  }));
  return group;
}
function paintInboxList(list, groups) {
  const first = groups.flatMap((g) => g[1])[0];
  // A card opened from inside the docked one (a parent, a linked session) may not be a row: it stays where it is.
  if (!groups.some((g) => g[1].some((x) => x.card.id === state.inbox.sel || x.card.links?.some((c) => c.id === state.inbox.sel) || state.inbox.createdByParent?.get(x.card.id)?.some((c) => c.card.id === state.inbox.sel))) && !paneDocked()) state.inbox.sel = first?.card.id ?? null;
  list.replaceChildren();
  for (const [name, xs, more, key] of groups) {
    if (key === 'unbundled') {
      if (!xs.length && !more) continue;
      const fold = h('details', { class: 'inbox-unbundled', open: state.inbox.unbundled, 'data-count': String(xs.length + more) });
      fold.append(h('summary', { text: `${name} ${xs.length + more}件`, title: 'Enter / Space で開閉' }));
      fold.addEventListener('toggle', () => { if (fold.isConnected) state.inbox.unbundled = fold.open; });
      // Only confirmed automations share a display group; underlying cards stay distinct.
      const automationGroups = new Map();
      for (const x of xs) {
        if (x.card.automation === true) {
          const k = `${x.card.agent || ''}:${x.card.title}`;
          if (!automationGroups.has(k)) automationGroups.set(k, []);
          automationGroups.get(k).push(x);
        } else fold.append(inboxTaskRows(x));
      }
      for (const grouped of automationGroups.values()) {
        if (grouped.length === 1) fold.append(inboxTaskRows(grouped[0]));
        else {
          const key = `${grouped[0].card.agent || ''}:${grouped[0].card.title}`;
          const group = h('details', { class: 'inbox-automation', 'data-automation-key': key, open: state.inbox.automationExpanded.has(key) || grouped.some(x => x.card.id === state.inbox.sel) }, h('summary', { text: `${grouped[0].card.title} · 定期実行 ${grouped.length}件` }), ...grouped.map(inboxTaskRows));
          group.addEventListener('toggle', () => { if (group.open) state.inbox.automationExpanded.add(key); else state.inbox.automationExpanded.delete(key); });
          fold.append(group);
        }
      }
      if (more > 0) fold.append(h('div', { class: 'muted inbox-more', text: `ほか ${more} 件（検索で探せます）` }));
      list.append(fold);
      continue;
    }
    if (!xs.length && key !== 'need') continue;
    list.append(h('div', { class: `inbox-gh tg-${key}` }, h('i'), name, h('span', { class: 'n', text: String(xs.length + Math.max(0, more)) })), ...xs.map(inboxTaskRows));
    if (!xs.length && key === 'need') list.append(h('div', { class: 'muted inbox-more', text: '取得済みの状態に要対応はありません' }));
    if (more > 0) list.append(h('div', { class: 'muted inbox-more', text: `ほか ${more} 件（検索で探せます）` }));
  }
  if (!first) list.append(h('div', { class: 'muted inbox-more', text: '表示するカードがありません' }));
  return first;
}
// Repaint only the list: an open conversation, draft and reading position stay intact.
function refreshInboxList() {
  const list = $('#board .inbox-list');
  if (!list || !inboxOn() || !state.board) return;
  const scroll = list.scrollTop, focused = document.activeElement;
  const top = list.getBoundingClientRect?.().top;
  const anchor = top == null ? null : [...list.querySelectorAll('.irow')].find(row => (!row.checkVisibility || row.checkVisibility()) && row.getBoundingClientRect().bottom > top && row.getBoundingClientRect().height > 0);
  const anchorId = anchor?.dataset.cardId, anchorOffset = anchor ? anchor.getBoundingClientRect().top - top : 0;
  const focusedFold = list.contains(focused) && focused?.tagName === 'SUMMARY' ? focused.parentElement?.className : null;
  const focusedAutomation = focusedFold === 'inbox-automation' ? focused.parentElement.dataset.automationKey : null;
  const focusedId = list.contains(focused) ? focused.closest('.irow')?.dataset.cardId : null;
  const focusedTask = list.contains(focused) ? focused.closest('.irow-more')?.dataset.taskId : null;
  const focusedParent = list.contains(focused) ? focused.closest('.irow')?.dataset.parentId : null;
  const groups = inboxGroups(state.board);
  paintInboxList(list, groups);
  const focus = (focusedId ? list.querySelector(`.irow[data-card-id="${CSS.escape(focusedId)}"]`) : focusedTask ? list.querySelector(`.irow-more[data-task-id="${CSS.escape(focusedTask)}"]`) : null)
    || ((focusedTask || focusedParent) ? list.querySelector(`.irow[data-card-id="${CSS.escape(focusedTask || focusedParent)}"]`) : null)
    || ((focusedId || focusedTask) ? list.querySelector('.irow') : null);
  const foldFocus = focusedAutomation ? list.querySelector(`.inbox-automation[data-automation-key="${CSS.escape(focusedAutomation)}"] > summary`) : focusedFold === 'inbox-unbundled' ? list.querySelector('.inbox-unbundled > summary') : null;
  (focus || foldFocus)?.focus({ preventScroll: true });
  list.scrollTop = scroll;
  const restored = anchorId ? list.querySelector(`.irow[data-card-id="${CSS.escape(anchorId)}"]`) : null;
  if (restored && top != null) list.scrollTop += restored.getBoundingClientRect().top - top - anchorOffset;
  const total = $('.inbox-heading > span', list.closest('.inbox-side'));
  if (total) total.textContent = `${groups.reduce((n, [, xs, more]) => n + xs.length + Math.max(0, more || 0), 0)}件`;
}
function renderInbox(b) {
  const groups = inboxGroups(b);
  const list = h('div', { class: 'inbox-list', role: 'listbox', 'aria-label': '仕事と会話' });
  const first = paintInboxList(list, groups);
  const main = h('section', { class: 'inbox-main', 'aria-label': '選んだカード' }, h('div', { class: 'inbox-empty', text: first ? 'カードを選ぶと、ここで読んで返信できます' : '' }));
  const count = groups.reduce((n, [, xs, more]) => n + xs.length + Math.max(0, more || 0), 0);
  const heading = h('div', { class: 'inbox-heading' }, h('h2', { text: '仕事と会話' }), h('span', { text: `${count}件` }));
  return h('div', { class: 'inbox' }, h('aside', { class: 'inbox-side', 'aria-label': 'カード一覧' }, heading, list), main);
}
// After every drawing of the board: the docked card follows the 時間軸 — docked on its right while it is shown,
// gone with it when the board comes back. A card opened large stays large.
function syncDockedCard() {
  if (typeof ganttOn === 'function' && ganttOn()) return syncGanttDockedCard();
  if (!inboxOn() || !$('#board .inbox-main')) {
    if (paneDocked()) {
      const selected = panes[0]?.id;
      closeCards({ dock: false });
      state.inbox.sel = selected || null;
      if (typeof state.gantt === 'object') state.gantt.sel = selected || null;
    }
    return;
  }
  if (paneDocked()) {
    const id = panes[0]?.id;
    if (id && state.inbox.sel !== id) markInboxSel(id);
    return paneMetrics();
  }
  if (paneLayer.hidden && state.inbox.sel && findCard(state.inbox.sel)) openCard(state.inbox.sel, { dock: true });
}
// The row of the card on the layer is the selected one.
function markInboxSel(id) {
  state.inbox.sel = id;
  if (!$(`#board .irow[data-card-id="${CSS.escape(id)}"]`)) refreshInboxList();
  const selected = $(`#board .irow[data-card-id="${CSS.escape(id)}"]`);
  for (let parent = selected?.parentElement; parent; parent = parent.parentElement) if (parent.tagName === 'DETAILS') { parent.open = true; if (parent.classList.contains('inbox-unbundled')) { state.inbox.unbundled = true; parent.querySelector('summary').textContent = `仕事にまとめていない会話 ${parent.dataset.count}件 · 選択中: ${selected.querySelector('.irow-t')?.textContent || ''}`; } }
  for (const r of inboxRows()) r.setAttribute('aria-selected', String(r.dataset.cardId === id));
  $(`#board .irow[data-card-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'nearest' });
}
function inboxSelect(id, { focus = false } = {}) {
  markInboxSel(id);
  if (focus) $(`#board .irow[data-card-id="${CSS.escape(id)}"]`)?.focus({ preventScroll: true });
  if (!(paneDocked() && panes[0]?.id === id)) openCard(id, { dock: true });
}
function inboxStep(delta) {
  const rows = inboxRows(), i = rows.findIndex((r) => r.dataset.cardId === state.inbox.sel);
  const next = rows[Math.max(0, Math.min(rows.length - 1, (i < 0 ? 0 : i + delta)))];
  if (!next) return;
  inboxSelect(next.dataset.cardId, { focus: true });
  prefetchSession(rows[rows.indexOf(next) + Math.sign(delta)]?.dataset.cardId);
}
// Enter / double click: the same card, large over the board (Esc puts it back on the right).
function inboxExpand(id) {
  markInboxSel(id);
  if (paneDocked() && panes[0]?.id === id) expandCards();
  else openCard(id, { dock: false });
}

function inboxToggleUnbundled() {
  const fold = $('#board .inbox-unbundled');
  if (!fold) return;
  fold.open = !fold.open;
  state.inbox.unbundled = fold.open;
}
