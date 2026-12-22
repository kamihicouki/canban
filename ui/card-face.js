// Board cards and the inline reply ("peek") under a card. Included into board.html's script (shares its scope).
// A card's face follows its lifetime (lifetime-model.js), not a setting: a live card shows everything it is
// doing, a fresh or active one the standard face, a dormant one a single line. Drag, keys, ▶ resume and the
// overlay all come from attachCardBehavior(), so every face behaves the same.
const FACE_TONE = { running: 'run', waiting: 'wait', aborted: 'err', completed: 'done', idle: 'idle' };
const FACE_BY_LIFE = { live: 'rich', fresh: 'standard', active: 'standard', dormant: 'compact' };

// Observation age and agent activity are independent. Expire visible labels
// even while a dialog or composer prevents a normal board refresh.
function observationTime(at, label, now = Date.now()) {
  if (!Number.isFinite(at) || at <= 0 || at > now) return label + '日時不明';
  const staleAt = at + 86400000;
  const fresh = now < staleAt;
  return [h('span', { 'data-stale-at': fresh ? staleAt : null, text: fresh ? '最新' : '古い' }),
    ' · ' + label + ' ' + fmtDate(at)];
}

function expireObservations(now = Date.now()) {
  for (const node of document.querySelectorAll('[data-stale-at]')) {
    if (now < Number(node.dataset.staleAt)) continue;
    node.textContent = '古い';
    delete node.dataset.staleAt;
  }
}

function observationLabel(observation) {
  const source = { paste: '貼り付け', file: '手動ファイル', json: '手動JSON', legacy: '旧取り込み' }[observation.source];
  return h('span', { title: '最新は24時間未満の記録。稼働状態は別に表示します' },
    observation.agent || '担当不明', ' · ', source, ' · ',
    observationTime(Date.parse(observation.observedAt), '観測'),
    observation.phase && ' · 申告 ' + observation.phase);
}

function cloudCacheLabel(card) {
  return h('div', { class: 'work-observation' }, 'Codex Cloud 保存分 · ',
    observationTime(card.cloud?.cachedAt, '更新開始'), ' · 稼働不明');
}

// The status as one small mark: a spinner while it works, an amber dot while it waits for you.
function faceGlyph(status, statusKnown = true) {
  const tone = statusKnown === false ? 'idle' : FACE_TONE[status] || 'idle';
  const label = statusKnown === false ? '状態未取得' : STATUS_LABELS[status] || STATUS_LABELS.idle;
  const g = h('span', { class: `glyph g-${tone}`, role: 'img', title: label, 'aria-label': label });
  if (tone === 'done') g.innerHTML = picon('check', 12);
  else if (tone === 'err') g.innerHTML = picon('alert', 11);
  return g;
}
function faceWho(agent, card = null) {
  if (agent === 'task') return h('span', { class: 'who who-task', text: T.taskCard });
  const surf = card ? cardSurface(card) : null;
  const surfMeta = surf ? SURFACE_META[surf] : null;
  return h('span', { class: `who who-${agent}`, title: surfMeta ? `${agentAppLabel(agent)}（${surfMeta.title}）` : agentAppLabel(agent) },
    agentLabel(agent),
    surfMeta ? h('span', { class: 'who-surf', text: surfMeta.short }) : null);
}

function sessionKindLabel(card, { short = false } = {}) {
  if (card.sessionKind === 'subagent' || card.subagent) return 'サブエージェント';
  if (card.sessionKind === 'created' || card.createdParent || card.createdParentId) return short ? '作成チャット' : '作成されたチャット';
  return 'セッション';
}

function sessionKindPill(card, { compact = false } = {}) {
  if (card.kind === 'task') return null;
  const label = sessionKindLabel(card);
  if (compact && (label === 'セッション' || (card.createdParent && !card.createdChats?.total))) return null;
  return h('span', {
    class: 'pill session-kind',
    title: label,
    text: sessionKindLabel(card, { short: true }),
  });
}

const dotTitle = s => s.dot ? `${s.dot.name} ${s.dot.relation === 'created' ? 'が作成したセッション' : 'に関連するセッション'}` : '';
const dotPill = s => s.dot ? h('span', { class: 'pill dot-pill', title: dotTitle(s), text: s.dot.name === 'dot' ? 'dot' : `dot · ${s.dot.name}` }) : null;

// "+74 −5" (what the folder changed) or, without git numbers, the files this turn edited.
function faceStat(card) {
  const g = card.git;
  if (g && (g.added || g.removed)) return h('span', { class: 'fstat num', title: `コミットしていない変更 +${g.added} −${g.removed}（${g.changed + g.untracked} ファイル）` },
    h('span', { class: 'add', text: `+${g.added}` }), h('span', { class: 'del', text: `−${g.removed}` }));
  const f = card.signals?.files;
  return f ? h('span', { class: 'fstat', title: `このターンで編集したファイル\n${f.names.join('\n')}` }, h('span', { html: picon('file', 12) }), ` ${f.count}`) : null;
}
function faceLabels(card) {
  const byId = new Map(state.board.labels.map((l) => [l.id, l]));
  const ls = card.labels.map((id) => byId.get(id)).filter(Boolean);
  return ls.length ? h('span', { class: 'flabels', title: ls.map((l) => l.name).join('・') }, ls.slice(0, 4).map((l) => h('i', { style: { background: colorVar(l.color) } }))) : null;
}
// The line under the title: what it does now (a shimmer while it runs), what it waits for, or its last word.
function faceNow(card) {
  const busy = card.status === 'running' || card.status === 'waiting';
  if (busy) {
    const text = activityText(card.activity, card.status, card.signals) || (card.status === 'running' ? '作業中…' : STATUS_LABELS.waiting);
    return h('div', { class: `fnow fnow-${FACE_TONE[card.status]}`, title: text }, h('span', { class: card.status === 'running' ? 'shimmer' : '', text }));
  }
  if (card.status === 'aborted') return h('div', { class: 'fnow fnow-err', title: card.last || '', text: card.last ? `中断 · ${card.last}` : '中断しました' });
  if (card.last) return h('div', { class: 'fnow', title: card.last, text: card.last });
  return null;
}
function faceFlags(card) {
  const viewers = live.viewers.get(card.id);
  const flags = [
    card.unread ? h('span', { class: 'fflag fflag-new', title: '新しい動きがあります', text: '新着' }) : null,
    card.autoMoved ? h('span', { class: 'fflag', title: `${T.automation}で移動`, html: picon('zap', 12) }) : null,
    viewers ? h('span', { class: 'fflag', title: `${viewers.join('・')}で開いています`, html: picon('eye', 12) }) : null,
    card.pinnedInAgent ? h('span', { class: 'fflag', title: 'Codex アプリでピン留め', html: picon('bookmark', 12) }) : null,
  ].filter(Boolean);
  return flags.length ? h('span', { class: 'fflags' }, ...flags) : null;
}
function faceExtras(card) {
  const out = [];
  if (card.priority) out.push(h('span', { class: `pill prio-${card.priority}`, text: { high: '優先度 高', medium: '優先度 中', low: '優先度 低' }[card.priority] }));
  if (card.due) out.push(h('span', { class: `pill${Date.parse(card.due) < Date.now() - 86400000 ? ' due-over' : ''}`, text: `期限 ${new Date(card.due).toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' })}` }));
  if (card.note) out.push(h('span', { title: 'メモあり', html: picon('note', 12) }));
  if (card.requests) out.push(requestPill(card.requests));
  if (card.grouped?.length) out.push(h('span', { class: 'pill', title: card.grouped.map((g) => g.title).join('\n'), text: `＋${card.grouped.length}` }));
  if (card.subagents) out.push(h('span', { class: 'pill', title: 'このセッションが起動したサブエージェント', text: `サブ ${card.subagents.total}${card.subagents.running ? `（${card.subagents.running}）` : ''}` }));
  if (card.archived) out.push(h('span', { text: 'アーカイブ済み' }));
  if (card.hidden) out.push(h('span', { text: '非表示' }));
  return out;
}

function renderCard(card, list, opts = {}) {
  const life = lifeOf(card), kind = FACE_BY_LIFE[life];
  const task = card.kind === 'task';
  const nestedChild = !!opts.nestedChild;
  const el = cardShell(card, ` face face-${kind} life-${life}${task ? ' task' : ''}${nestedChild ? ' cc-nested' : ''}`);
  el.dataset.life = life;
  el.dataset.day = daysAgo(card.updatedAt);
  const rich = kind === 'rich', compact = kind === 'compact';
  if (!nestedChild && !compact && !task && card.createdParent && typeof renderCreatedParentBand === 'function') {
    const band = renderCreatedParentBand(card);
    if (band) el.append(band);
  }
  el.append(h('div', { class: 'frow' }, faceGlyph(card.status, card.statusKnown), h('div', { class: 'ftitle', text: card.title }), compact ? dotPill(card) : faceFlags(card),
    compact ? sessionKindPill(card, { compact: true }) : null,
    compact ? h('i', { class: `fagent fagent-${task ? 'task' : card.agent}`, title: task ? T.taskCard : agentAppLabel(card.agent) }) : null,
    compact ? h('span', { class: 'ftime', title: fmtDate(card.updatedAt), text: relTime(card.updatedAt) }) : null));
  if (card.sourceKind === 'codex-cloud') el.append(cloudCacheLabel(card));
  if (card.workObservation) el.append(h('div', { class: 'work-observation' }, observationLabel(card.workObservation)));
  if (compact) {
    if (card.archived) el.querySelector('.frow').append(h('span', { class: 'fflag', text: 'アーカイブ済み' }));
    if (!task && card.createdChats?.total) el.querySelector('.frow').append(h('span', { class: 'pill', title: `作成されたチャット ${card.createdChats.total}件`, text: `子 ${card.createdChats.total}` }));
    else if (!task && card.createdParent) el.querySelector('.frow').append(h('span', { class: 'pill', title: card.createdParent.title ? `作成されたチャット・親: ${card.createdParent.title}` : '作成されたチャット' }, h('span', { html: picon('branch', 11) }), '作成チャット'));
    const pill = exchangePill(card, true); if (pill) el.querySelector('.frow').append(pill);
    return finishFace(el, card, list);
  }
  const now = task ? faceTaskNow(card) : faceNow(card);
  if (now && !(rich && !task && !(card.status === 'running' || card.status === 'waiting') && card.last) && !(nestedChild && card.status === 'completed')) el.append(now);
  if (rich) {
    if (!task && card.last && card.status !== 'running' && card.status !== 'waiting') el.append(h('div', { class: 'fquote', title: card.last, text: card.last }));
    const plan = card.signals?.plan;
    if (plan?.total) el.append(h('div', { class: 'fprog', title: `計画 ${plan.done}/${plan.total}${plan.current ? `\nいま: ${plan.current}` : ''}` },
      h('span', { class: 'num', text: `${plan.done}/${plan.total}` }), h('span', { class: 'bar' }, h('i', { style: { width: `${Math.round(plan.done / plan.total * 100)}%` } }))));
    if (!task && card.status === 'waiting') el.append(h('div', { class: 'fask' },
      card.canDesktop ? h('button', { class: 'btn-primary', type: 'button', text: 'アプリで答える', onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); resume(card.id, { route: 'desktop' }); } }) : null,
      h('button', { class: 'btn', type: 'button', text: 'その場で読む', onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); togglePeek(card); } })));
    if (task && card.links.length) el.append(h('div', { class: 'flinks' }, ...card.links.slice(0, 3).map((l) => h('span', { class: 'flink', title: l.title }, faceGlyph(l.status, l.statusKnown), faceWho(l.agent, l), sessionKindPill(l), h('span', { class: 'ellipsis', text: l.title })))));
  }
  if (!task && card.createdChats?.total && typeof renderCreatedChatsBar === 'function') {
    el.append(renderCreatedChatsBar(card, opts.createdStack || null));
  }
  const foot = h('div', { class: 'ffoot-meta' }, faceWho(task ? 'task' : card.agent, card), sessionKindPill(card), dotPill(card), dirPill(card.directory || { name: 'カテゴリ無し' }));
  const source = visibleCardSourceRelations(card);
  if (source.length) foot.append(h('span', { class: 'pill ellipsis', title: sourceDetailRows(card).map(([k,v]) => `${k}: ${v}`).join('\n'), text: source.length > 1 ? `元アプリ 複数（${source.length}）` : sourceFacetLabel({ ref: source[0].ref, name: source[0].observation?.value?.name }) }));
  if (!task) {
    const exchanges = exchangePill(card); if (exchanges) foot.append(exchanges);
    const branch = card.worktreeName ? `${card.repoName || ''} (${card.worktreeName})` : (card.git?.branch || card.branch);
    if (branch) foot.append(h('span', { class: 'fbranch ellipsis', title: gitTitleOr(card), text: branch }));
    const stat = faceStat(card);
    if (stat) foot.append(stat);
    if (card.signals?.ctx && ctxPct(card.signals.ctx) >= 75) foot.append(h('span', { class: ctxPct(card.signals.ctx) >= 90 ? 'sig-hot' : 'sig-warn', title: ctxTitle(card.signals.ctx), text: `◔ ${ctxLabel(card.signals.ctx)}` }));
    if (rich && card.host) foot.append(h('span', { class: 'host-chip', title: `SSH: ${card.host.alias}`, text: card.host.label }));
    const acct = rich ? acctChip(card) : null;
    if (acct) foot.append(acct);
    if (card.pr) foot.append(prPill(card.pr));
  } else if (card.pr) foot.append(prPill(card.pr));
  const labels = faceLabels(card);
  if (labels) foot.append(labels);
  foot.append(...faceExtras(card));
  el.append(h('div', { class: 'ffoot' }, foot, h('span', { class: 'ftime', title: fmtDate(card.updatedAt), text: relTime(card.updatedAt) })));
  return finishFace(el, card, list);
}
const gitTitleOr = (card) => (card.git ? gitTitle(card.git) : card.branch || '');
function faceTaskNow(card) {
  if (card.loop?.cycles.length) {
    const c = card.loop.cycles.find(c => !c.parentId) || card.loop.cycles[0];
    return h('div', { class: 'fnow', text: `周回 ${c.count}/${c.maxRounds} · ${LOOP_STATUS[c.status]}${c.progress == null ? ' · 未確認' : ` · 前回の確認 ${Math.round(c.progress * 100)}%`}` });
  }
  if (!card.links.length) return h('div', { class: 'fnow', text: card.pending?.length ? '開始したセッションを待っています'
    : card.missingLinks ? '状態不明 ' + card.missingLinks : card.workObservation ? '稼働状態は不明' : 'セッションはまだありません' });
  const n = (s) => card.links.filter((l) => l.statusKnown !== false && l.status === s).length;
  const unknown = card.links.filter(l => l.statusKnown === false).length + (card.missingLinks || 0);
  const parts = [`${card.links.length} セッション`, unknown ? `状態不明 ${unknown}` : null, n('running') ? `実行中 ${n('running')}` : null, n('waiting') ? `入力待ち ${n('waiting')}` : null, n('aborted') ? `中断 ${n('aborted')}` : null].filter(Boolean);
  return h('div', { class: `fnow${n('waiting') ? ' fnow-wait' : n('running') ? ' fnow-run' : ''}`, text: parts.join(' · ') });
}
function finishFace(el, card, list) {
  const latest = card.kind === 'task' ? [...card.links].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0] : null;
  const onResume = card.kind === 'task' ? (latest ? (opts) => resume(latest.id, opts) : null) : (opts) => resume(card.id, opts);
  attachCardBehavior(el, card, list, onResume);
  return withPeek(el, card);
}

// ---- inline reply: Space opens a card in place, r goes straight to the input ----
const peekDrafts = new Map();
state.peek = null; // { id, d, loading, error }
function withPeek(el, card) {
  if (card.kind === 'task') return el;
  el.append(h('button', { class: 'card-peek', type: 'button', title: 'その場で読んで返信（Space / r）', 'aria-label': `${card.title} をその場で返信`, 'aria-expanded': String(state.peek?.id === card.id), html: picon('message', 14),
    onpointerdown: (e) => e.stopPropagation(), onclick: (e) => { e.stopPropagation(); togglePeek(card); } }));
  if (state.peek?.id === card.id) { el.classList.add('peeking'); el.append(peekBox(card)); }
  return el;
}
function repaintCard(id, { focusInput = false } = {}) {
  const hit = findCard(id), el = document.querySelector(`.card[data-card-id="${CSS.escape(id)}"]`);
  if (!hit || hit.link || !el || state.drag) return;
  const had = el.contains(document.activeElement);
  const nestedChild = el.classList.contains('cc-nested');
  let createdStack = null;
  if (hit.card.createdChats?.total && typeof groupListWithCreatedChats === 'function') {
    const { awake, dormant } = splitByLife(hit.list.cards);
    const n = state.shown[hit.list.id] || PAGE;
    createdStack = groupListWithCreatedChats(awake.slice(0, n), {
      listId: hit.list.id,
      allLists: state.board?.lists || [],
      dormantIds: new Set(dormant.map((c) => c.id)),
      collapsedParents: state.collapsedCreatedParents,
    }).find((item) => item.card.id === id) || null;
  }
  const next = renderCard(hit.card, hit.list, { nestedChild, createdStack });
  el.replaceWith(next);
  if (focusInput) next.querySelector('.peek-input')?.focus();
  else if (had) next.focus({ preventScroll: true });
}
async function togglePeek(card, { focusInput = false } = {}) {
  if (state.peek?.id === card.id) {
    if (focusInput) return document.querySelector(`.card[data-card-id="${CSS.escape(card.id)}"] .peek-input`)?.focus();
    state.peek = null; repaintCard(card.id); return;
  }
  const before = state.peek?.id;
  state.peek = { id: card.id, d: null, loading: true, error: null };
  if (before) repaintCard(before);
  repaintCard(card.id);
  try {
    const d = await bridge.callTool('canban_get_session', { cardId: card.id, messages: 4 });
    if (state.peek?.id !== card.id) return;
    state.peek.d = d; state.peek.loading = false;
    const hit = findCard(card.id); if (hit) hit.card.unread = false;
  } catch (e) {
    if (state.peek?.id !== card.id) return;
    state.peek.loading = false; state.peek.error = e.message;
  }
  repaintCard(card.id, { focusInput });
}
function closePeek() { if (!state.peek) return false; const id = state.peek.id; state.peek = null; repaintCard(id); refocus(document.querySelector(`.card[data-card-id="${CSS.escape(id)}"]`)); return true; }
function peekBox(card) {
  const box = h('div', { class: 'peek-box', onpointerdown: (e) => e.stopPropagation(), onclick: (e) => e.stopPropagation(), onkeydown: (e) => { if (e.key !== 'Escape') e.stopPropagation(); } });
  const pk = state.peek;
  if (pk.loading) return (box.append(h('div', { class: 'muted', text: '読み込み中…' })), box);
  if (pk.error || !pk.d) return (box.append(h('div', { class: 'muted', text: `読み込めませんでした: ${pk.error || ''}` })), box);
  box.append(...peekContent(card, pk.d, { limit: 3, onClose: closePeek, onSent: async () => {
    state.peek = { id: card.id, d: null, loading: true, error: null };
    repaintCard(card.id); load();
    const d2 = await bridge.callTool('canban_get_session', { cardId: card.id, messages: 4 }).catch(() => null);
    if (state.peek?.id === card.id) { state.peek.loading = false; state.peek.d = d2; repaintCard(card.id); }
  } }));
  requestAnimationFrame(() => $('.peek-input', box)?.dispatchEvent(new Event('input')));
  return box;
}
// What a reply shows: the last messages, what the session waits for, and the input. Shared by the card's
// inline reply and the inbox preview (onSent refreshes whichever shows it; onClose is the Esc of an empty input).
function peekContent(card, d, { limit = 3, onSent, onClose }) {
  const out = [], s = d.session, D = d.dispatch;
  const said = d.recentMessages.length ? d.recentMessages : (d.feed?.items || []).filter((it) => (it.k === 'user' || it.k === 'assistant') && it.text).map((it) => ({ role: it.k, text: it.text }));
  for (const m of said.slice(-limit)) {
    out.push(h('div', { class: `pmsg ${m.role}` }, h('span', { class: `pwho${m.role === 'user' ? '' : ` who-${s.agent}`}`, text: m.role === 'user' ? 'あなた' : agentLabel(s.agent) }),
      // A card's reply shows a short excerpt; the inbox reads whole messages (cut when extreme) with their paragraphs and lists.
      limit <= 3 ? h('div', { class: 'ptext', html: mdInline(m.text.length > 420 ? `${m.text.slice(0, 420)}…` : m.text) })
        : h('div', { class: 'ptext md', html: mdHtml(m.text.length > 3000 ? `${m.text.slice(0, 3000)}\n\n…（長いため途中までを表示しています。続きはカードで）` : m.text) })));
  }
  if (!said.length) out.push(h('div', { class: 'muted', text: d.messagesError ? `メッセージを取得できませんでした: ${d.messagesError}` : 'メッセージはありません' }));
  if (s.status === 'waiting') {
    const what = activityText(s.activity, 'waiting', s.signals) || STATUS_LABELS.waiting;
    out.push(h('div', { class: 'pwait' }, h('b', { text: what }), h('span', { text: 'Canban からは答えられません。アプリで答えてください。' }),
      h('div', { class: 'row' }, d.launch?.desktop ? h('button', { class: 'btn-primary', type: 'button', text: 'アプリで開く', onclick: () => resume(card.id, { route: 'desktop' }) }) : null,
        h('button', { class: 'btn', type: 'button', text: '詳細を開く', onclick: () => openCard(card.id) }))));
  } else if (s.status === 'aborted') out.push(h('div', { class: 'pwait pwait-err' }, h('b', { text: '中断しました' }), h('span', { text: '続けるには指示を送ってください。' })));
  if (D.unavailableReason || !D.settings.enabled) {
    out.push(h('div', { class: 'muted', text: D.unavailableReason || '指示の送信は設定でオフになっています。' }));
    if (d.launch?.desktop) out.push(h('button', { class: 'btn', type: 'button', text: `${agentLabel(s.agent)}で開く`, onclick: () => resume(card.id, { route: 'desktop' }) }));
    return out;
  }
  const elevated = !!D.permission?.elevated;
  const busy = s.status === 'running' || s.status === 'waiting' || !!s.codexFollowUps;
  const ta = h('textarea', { class: 'peek-input', rows: 1, 'aria-label': '返信', placeholder: elevated ? '制限なしのセッションです。詳細で確認してから送ってください' : busy ? '実行中です。送ると順番待ちに入ります' : 'このセッションに返信', disabled: elevated });
  ta.value = peekDrafts.get(card.id) || '';
  const sendBtn = h('button', { class: 'send-round', type: 'button', title: busy ? 'キューに追加（Enter）' : '送信（Enter）', 'aria-label': busy ? 'キューに追加' : '送信', disabled: !ta.value.trim(), html: picon(busy ? 'queue' : 'send', 14) });
  const fit = () => { ta.style.height = 'auto'; ta.style.height = `${Math.min(ta.scrollHeight, 140)}px`; sendBtn.disabled = !ta.value.trim() || elevated; };
  ta.addEventListener('input', () => { peekDrafts.set(card.id, ta.value); fit(); });
  const send = async () => {
    const prompt = ta.value.trim();
    if (!prompt || sendBtn.disabled) return;
    sendBtn.disabled = true; ta.disabled = true;
    try {
      await bridge.callTool('canban_dispatch', { cardId: card.id, prompt, imageIds: [], skills: [], when: busy ? 'queue' : 'now', expectedUpdatedAt: s.updatedAt || null, allowElevated: false });
      peekDrafts.delete(card.id);
      toast(busy ? 'キューに追加しました' : '送信しました');
      await onSent?.();
    } catch (e) { toast(e.message, true); ta.disabled = false; fit(); ta.focus(); }
  };
  sendBtn.onclick = send;
  ta.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey || !e.shiftKey)) { e.preventDefault(); e.stopPropagation(); send(); }
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (!ta.value) onClose?.(); else ta.blur(); }
  });
  out.push(h('div', { class: 'peek-compose' }, ta, sendBtn),
    h('div', { class: 'peek-foot' }, h('span', { class: 'peek-keys' }, keyHint(['Enter'], '送信'), keyHint(['Esc'], '閉じる')),
      h('button', { class: 'link-btn', type: 'button', text: 'カードを開く', onclick: () => openCard(card.id) })));
  return out;
}
