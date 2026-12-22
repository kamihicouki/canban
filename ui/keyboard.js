// Part of board.html: included into its script by server/ui.mjs and shares its scope.
// Keyboard: global shortcuts, command palette (⌘K) and the ? overlay
const typingIn = (t) => t?.closest?.('input, textarea, select, [contenteditable]');
document.addEventListener('keydown', e => {
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing && e.code === 'KeyD' && !document.querySelector('.popover')) {
    const picker = desktopPickerElement(true);
    if (picker && !picker.disabled) { e.preventDefault(); picker.click(); }
  }
  if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.isComposing || typingIn(e.target) || document.querySelector('dialog[open], .popover')) return;
  if (e.code === 'KeyO') { e.preventDefault(); toggleView('orbit'); }
  if (e.code === 'KeyC') { e.preventDefault(); toggleView('cloud'); }
  if (e.code === 'KeyG') { e.preventDefault(); laneAxisPicker($('#sideBtn')); }
  if (e.code === 'KeyP') {
    const fam = typeof selectedCreatedFamily === 'function' ? selectedCreatedFamily() : null;
    if (fam) {
      e.preventDefault();
      if (!paneLayer.hidden && !paneDocked() && fam.parentId && fam.parentAvailable) openCard(fam.parentId);
      else toggleFamilyLens(fam.familyId, fam.title);
    }
  }
  if (e.code === 'KeyL' && (openViewKind() === 'orbit' || focusedPane()?.kind === 'task' || document.activeElement?.closest?.('.card')?.dataset.cardId?.startsWith('task:'))) { e.preventDefault(); focusTaskLoop(); }
}, true);
document.addEventListener('keydown', e => {
  if (e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.isComposing && (e.code === 'KeyM' || e.key === 'm' || e.key === 'M') && !document.querySelector('.popover')) {
    if (!paneLayer.hidden || document.querySelector('.task-quick-dialog[open]') || voiceMode.active) {
      e.preventDefault();
      voiceMode.toggle();
      refreshShortcutHints();
      return;
    }
  }
  if (e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing && e.code === 'KeyA' && !typingIn(e.target) && !document.querySelector('.popover')) {
    const picker = claudeAccountPicker(focusedPane());
    if (picker) { e.preventDefault(); picker.click(); }
  }
  if (e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.isComposing && e.code === 'KeyC' && !laneHides('directory') && (document.querySelector('.category-picker') || !typingIn(e.target) && !document.querySelector('dialog[open], .popover'))) {
    e.preventDefault(); openCategoryPicker();
  }
  if (e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyU' && !e.isComposing && inboxOn() && paneLayer.hidden && !typingIn(e.target) && !document.querySelector('.popover, dialog[open]')) { e.preventDefault(); inboxToggleUnbundled(); }
  if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyU' && !e.isComposing && !e.target.closest?.('.term-host') && !document.querySelector('.popover, dialog[open]')) { e.preventDefault(); toggleAuxiliaryUi(); }
  if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.isComposing && ['KeyH', 'KeyN'].includes(e.code) && !e.target.closest?.('.term-host') && !document.querySelector('.popover, dialog[open]')) {
    const pane = focusedPane();
    const action = e.code === 'KeyH' ? pane?.quoteTaskHandoff : pane?.appendTaskReport;
    if (action && pane.kind === 'task') { e.preventDefault(); action(); }
  }
  if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && e.code === 'KeyR' && !e.isComposing && !e.target.closest?.('.term-host') && !document.querySelector('.popover, dialog[open]')) {
    const id = selectedRelatedCardId();
    if (id) { e.preventDefault(); openCardRelations(e.target.closest?.('[data-card-id]') || e.target, id); }
  }
  if (e.altKey && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.isComposing && e.code === 'KeyS'
    && !paneLayer.hidden && (!paneDocked() || inDockedPane(e.target))
    && !typingIn(e.target) && !e.target.closest?.('.term-host') && !document.querySelector('.popover, dialog[open]')) {
    if (focusSideChat()) e.preventDefault();
  }
  // Alt+1〜9: the agent's options into the input, also while typing there (⌥ digits would only type symbols).
  const digit = /^Digit([1-9])$/.exec(e.code);
  if (digit && e.altKey && !e.metaKey && !e.ctrlKey && !e.isComposing && !paneLayer.hidden && !document.querySelector('.popover')
    && (!typingIn(e.target) || e.target.closest('[data-sec="send"]'))) {
    const p = focusedPane()?.choices?.length ? focusedPane() : panes.find(x => x.choices?.length), choice = p?.choices?.[Number(digit[1]) - 1];
    if (choice) { e.preventDefault(); fillChoice(p, choice); }
  }
});
function focusedListId() {
  const a = document.activeElement;
  return a?.closest?.('.list')?.dataset.listId || state.board?.defaultListId;
}
function quickAdd() {
  const focused = document.activeElement;
  const laneName = focused?.closest?.('.lane')?.dataset.lane;
  const listId = focused?.closest?.('.list')?.dataset.listId;
  return taskQuickAdd.open({ listId, lane: state.lanes.find(l => l.key === laneName) });
}
const nextBoardViewLabel = () => ({ board: '時間軸', timeline: 'ガント', gantt: 'ボード' })[state.view] || 'ボード';
function shortcutHints(entries, className = '') {
  return h('div', { class: `shortcut-hints ${className}`, 'aria-label': 'この画面のキー' },
    ...entries.map(([key, label, disabled = false]) => h('span', { class: 'shortcut-hint', 'aria-disabled': disabled ? 'true' : null },
      h('kbd', { text: key }), h('span', { text: label }))));
}
// Read the rendered list, including its lane and pagination, rather than the unfiltered board data.
// The originating lane survives a board redraw even when the same card occurs in several label lanes.
function displayedListCards(id, origin = cardReturn) {
  if (inboxOn()) return inboxRows().filter(el => el.getClientRects().length);
  if (typeof ganttOn === 'function' && ganttOn()) return ganttRows().filter(el => el.getClientRects().length);
  const lists = $$('#board .list');
  const originList = origin?.closest?.('.list');
  const lane = originList?.closest('.lane')?.dataset.lane;
  const contains = list => $$('.card', list).some(el => el.dataset.cardId === id);
  const list = lists.find(el => originList && el.dataset.listId === originList.dataset.listId
    && el.closest('.lane')?.dataset.lane === lane && contains(el)) || lists.find(contains);
  return list ? $$('.card', list).filter(el => el.getClientRects().length) : [];
}
function stepDisplayedCard(delta) {
  const overlay = overlayOpen() || inDockedPane(document.activeElement);
  if (overlay) return stepOpenCard(delta);
  if (inboxOn()) return inboxStep(delta);
  if (typeof ganttOn === 'function' && ganttOn()) return ganttStep(delta);
  const focused = document.activeElement?.closest?.('#board .card');
  const id = overlay ? panes[0]?.id : focused?.dataset.cardId;
  const cards = id ? displayedListCards(id, overlay ? cardReturn : focused) : $$('#board .card').filter(el => el.getClientRects().length);
  const index = cards.findIndex(el => el.dataset.cardId === id);
  const next = index < 0 ? cards[delta > 0 ? 0 : cards.length - 1] : cards[index + delta];
  if (!next) return;
  next.focus({ preventScroll: true });
  next.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
function panePromptInput() {
  const active = document.activeElement?.closest?.('.pane');
  const ordered = active ? [active, ...panes.map(p => p.el).filter(el => el !== active)] : panes.map(p => p.el);
  return ordered.map(el => el.querySelector('[data-sec="send"] textarea:not([readonly]):not([disabled])')).find(Boolean);
}
function focusPanePrompt() {
  const input = panePromptInput();
  if (!input) return;
  input.focus({ preventScroll: true });
  input.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
// The key guide (key-guide.js) lists the keys of whatever has the focus: the board, the 時間軸 with its docked
// card, or the card overlay. One panel in one place; only its entries change.
function refreshShortcutHints() {
  const upper = document.querySelector('.popover, dialog[open]');
  const input = document.activeElement;
  const typing = typingIn(input);
  const modKey = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const globalKeys = [...(inboxOn() && paneLayer.hidden ? [['Alt+U', '未整理の会話']] : []),...(!laneHides('directory') ? [['Alt+C', 'カテゴリ']] : []), ['?', 'キー一覧'], [`${modKey}K`, 'コマンド']];
  const inCard = overlayOpen() || inDockedPane(input);
  let entries;
  if (upper) entries = [];
  else if (inCard && input.closest('.term-host')) entries = [['Shift+Esc', 'カードのキーへ戻る'], [`${modKey}K`, 'コマンド']];
  else if (inCard && typing) entries = [
    ...(input.closest('[data-sec="send"]') && input.closest('.prompt-composer') ? [
      [`${modKey}Enter`, input.closest('.pane').dataset.kind === 'task' ? 'セッション開始' : '送信'],
      ['Alt+M', '音声入力'],
    ] : []),
    ['Esc', '入力を抜ける'], [`${modKey}K`, 'コマンド'],
  ];
  else if (inCard && panes[0]?.kind === 'view') entries = [[{ analytics: 'a', usage: 'u', orbit: 'Shift+O', cloud: 'Shift+C' }[openViewKind()], '閉じる'], ['r', '更新'], ...globalKeys, ['Esc', '閉じる']];
  else if (inCard) {
    const docked = paneDocked();
    const cards = displayedListCards(panes[0]?.id), index = cards.findIndex(el => el.dataset.cardId === panes[0]?.id);
    entries = [['w', '2カラム / カード型'], ['q', '文脈'], ['s', focusedPane()?.kind === 'task' ? '目的' : '起点'], ['e', focusedPane()?.kind === 'task' ? '報告' : '最新'], ['n', '関連'], ...(focusedPane()?.sideChatSummary ? [['Alt+Shift+S', 'サイド会話']] : []), ['k', '前のカード', index <= 0], ['j', '次のカード', index < 0 || index === cards.length - 1],
      ['⇧←', '左のリストへ', !adjacentPaneList(focusedPane(), -1)], ['⇧→', '右のリストへ', !adjacentPaneList(focusedPane(), 1)],
      ...(panes.length > 1 ? [['[ / ]', '横のカード']] : []), ['1', 'テキスト'], ['2', 'プレビュー'], ['3', '要点'],
      ...(focusedPane()?.kind === 'session' ? [['o', '続ける'], ['x', '仕事にまとめる'], ['z', 'アーカイブ / 復元'], ['Delete', '履歴削除']] : []),
      ...(focusedPane()?.kind === 'task' ? [['Alt+Shift+H', '引継ぎを引用'], ['Alt+Shift+N', '報告を追記']] : []), ...(panePromptInput() ? [['i', '指示欄'], ['Alt+M', voiceMode.active ? '音声対話OFF' : '音声対話']] : []), ...(panes.some(x => x.choices?.length) ? [['Alt+1〜9', '選択肢で答える']] : []), ...(focusedPane()?.el.dataset.detail === 'thread' && focusedPane()?.kind === 'session' ? [['d', '詳細パネル'], ['f', '変更'], ...(terminalAvailable(focusedPane()) ? [['t', 'ターミナル'], ...(cardTerms.get(focusedPane().id)?.closed ? [['Shift+R', '開き直す']] : cardTerms.get(focusedPane().id)?.id ? [['Shift+X', 'シェルを終了']] : [])] : [])] : []), ['r', '更新'], ...(selectedExchangeCard() ? [['Shift+M', 'やり取り']] : []), ...globalKeys,
      ...(exchangeTrail ? [['Shift+1 / 2 / 3', '関連カードのビュー'], ['Esc / Shift+Esc', '訪問を戻る / 進む'], ['Shift+Home', '起点へ']] : typeof canReturnPaletteOutsideCard === 'function' && canReturnPaletteOutsideCard() ? [['Esc', '参照元のカードへ戻る']] : docked ? [['Enter', '大きく開く'], ['Esc', '一覧へ戻る']] : [['Esc', timelineOn() ? '時間軸へ戻す' : '閉じる']])];
  }
  else if (typing) entries = input.id === 'q' ? [['↓ / Enter', 'カードへ'], ['Esc', '検索をクリア']] : [['⌘K / Ctrl+K', 'コマンド']];
  else if (workspace.utilityPage()) entries = [...globalKeys, ['Esc', 'パネルを閉じる']];
  else if (input?.matches('.irow, .gantt-row')) entries = [['j / k', '次 / 前'], ['Enter', '大きく開く'], ...(panes[0]?.kind === 'session' ? [['o', '続ける'], ['x', '仕事にまとめる']] : []), ['r', '返信'], ['1 2 3', 'テキスト / プレビュー / 要点'], ['d', '詳細パネル'], ['l', 'ラベル'], ['m', 'リストへ移動'], ['i', nextBoardViewLabel()], ...(selectedExchangeCard() ? [['Shift+M', 'やり取り']] : []), ...globalKeys];
  else if (input?.matches('.card')) entries = [['j / k', '次 / 前'], ['Enter', '開く'], ['Space', 'その場で返信'], ['l', 'ラベル'], ['m', 'リストへ移動'], ...(typeof selectedCreatedFamily === 'function' && selectedCreatedFamily() ? [['Shift+P', '親子を照らす']] : []), ...(selectedExchangeCard() ? [['Shift+M', 'やり取り']] : []), ...globalKeys];
  else entries = [['j / k', 'カード選択'], ['/', '検索'], ['c', 'タスク追加'], ['i', nextBoardViewLabel()], ...(state.lens ? [['Esc', '照らすのをやめる']] : []), ['b', 'ナビゲーション'], ['a / u', '分析 / Usage'], ['r', '更新'], ...globalKeys];
  paintKeyGuide(entries);
}
document.addEventListener('focusin', refreshShortcutHints);
document.addEventListener('focusout', () => queueMicrotask(refreshShortcutHints));
document.addEventListener('click', refreshShortcutHints);
const SHORTCUTS = [
  ['全体', [
    ['/', '検索にフォーカス（Esc でクリア、↓ / Enter で最初のカードへ）'], ['⌘K / Ctrl+K', `コマンドパレット（カード・ビュー・${T.category}・操作を検索して実行）`],
    ['p', `${T.category}・元アプリで絞り込み`], ['b', 'サイドバーの開閉'], ['Shift+G', 'レーン（グループ分け）の軸を選ぶ'], ['[ / ]', '前 / 次のスイムレーンへ'],
    ['c', '作成ダイアログを開く'], ['1〜9', '保存したビューに切り替え'], ['a', '分析を開く / 閉じる'], ['Shift+O', '軌道シートを開く / 閉じる'], ['Shift+L', 'タスクの改善ループへ'], ['r', '再読み込み'], ['?', 'この一覧'],
    ['Shift+I', '作業を取り込む'],
  ]],
  ['時間（寿命）', [
    ['i', 'ボード → 時間軸 → ガント → ボードを切り替え'], ['時間の帯で ← →', '日を移動（Home / End で最古 / 今日）。Enter で照らす'],
    ['Esc', '照らすのをやめる（ボード）'], ['⌘K', '「期間: …」「…のカードを照らす」'],
    ['Alt+U', '時間軸: 未整理の会話を開閉'], ['Alt+Shift+U', '補助表示を固定 / 最小'], ['x', 'セッションを仕事にまとめる（⌘Kでも選択）'], ['Alt+Shift+R', '関連するカードを開く（⌘Kでも選択）'], ['補助表示の中で p', 'その部品を固定 / 最小'], ['時間軸の一覧で j / k', '選んだカードを右に開く'], ['時間軸の一覧で Enter', 'カードを大きく開く（Esc で右へ戻す）'], ['時間軸のセッションで o', '既定の経路で続ける（利用不可なら理由と経路選択）'], ['時間軸の一覧で r / 1 2 3 / d', '返信欄へ / 表示 / 詳細パネル'], ['時間軸のカードで Esc', '一覧へ戻る'],
  ]],
  ['キーの案内', [['見出しをドラッグ / 矢印キー', '置き場所: 右上・右下・下端・左下（Home で下端）'], ['– / 見出しで Enter', '畳む / 開く']]],
  ['dot', [['Shift+V', 'dotのセッションを含める / 除く（ボード・時間軸）'], ['⌘K', 'dotだけ / 含める / 除く']]],
  ['Slack', [['v', 'Slackタイムラインの表示 / 非表示（ボード）'], ['c / l / t', 'メッセージ上: タスク作成 / カードへ追加 / 返信'], ['Alt+s', 'カード内: Slack資料の追加ボタンへ'], ['Esc', 'タイムライン内: 非表示']]],
  ['カードを選択中', [
    ['Shift+M', 'セッション間のやり取り（時系列 / 相手別）'],
    ['Shift+P', '作成されたチャットの親子を照らす / 開く'],
    ['Shift+1 / 2 / 3', '関連カードの横展開 / 中央3枚 / 重ねる（やり取りを辿るとき）'],
    ['Esc / Shift+Esc', '前 / 次の訪問（やり取りを辿るとき）'],
    ['Shift+Home', 'やり取りの起点へ戻る'],
    ['Enter', '詳細を開く'], ['Space / r', 'その場で読んで返信（r は入力欄へ）'], ['l', 'ラベル'], ['g', `${T.category}`], ['m', 'リストへ移動'],
    ['← →', '隣のリストへ移動'], ['↑ ↓ / Home End', 'リスト内で移動'], ['⌥ + 矢印', 'フォーカスだけ移動'],
    ['o', '再開（既定）'], ['d / t', 'デスクトップ / ターミナルで再開'], ['w n s e', 'ターミナル: 新規ウィンドウ / 新規タブ / 分割 / 既存'],
  ]],
  ['カードを開いている間', [
    ['Alt+Shift+S', '親カードのサイド会話を読む（⌘Kでも選択）'],
    ['Alt+Shift+H', 'タスク: 引継ぎを依頼欄に引用追記'], ['Alt+Shift+N', 'タスク: 依頼欄を報告として追記（エージェント送信なし）'], ['Alt+D', 'Claude Desktop の起動アカウントを選ぶ（作成ダイアログでも共通）'],
    ['Alt+a', 'Claude の実行アカウントを選ぶ（このマシンのセッション）/ タスク: 開始するアカウントを選ぶ'],
    ['Shift+← / →', '左右の隣のリストへ移動（端で停止、入力中・配置調整中は無効）'],
    ['j / k', '表示リストの次 / 前のカードを開く（端で停止）'], ['[ / ]', '紐付いた前後のカードへ（2カラムでは切替）'], ['w', '2カラム / カード型を切替'], ['q', '文脈を開閉'], ['s / e / n', '起点 / 最新の発言 / 関連'], ['v', '配置切替: 全画面 / スプリット / シート'], ['1 2 3', '会話の表示: テキスト / プレビュー / 要点'], ['y', '思考・実行ステップタイムラインを開閉'],
    ['z', 'エージェントのセッションをアーカイブ / 復元'], ['Delete', 'セッションと会話履歴を削除（確認あり）'], ['i', '指示の入力欄へ'], ['Tab / Enter', 'タスクの開始メニュー: 新しい依頼に切り替える（開始は⌘Enter）'], ['Alt+1〜9', 'エージェントの選択肢を入力欄へ（送信は ⌘Enter）'], ['$', '入力欄: スキルを選ぶ（⌘Kからも選択）'], ['d / f / t', 'スレッド表示: 詳細パネル / 変更 / ターミナルを開閉'], ['Shift+Esc', 'ターミナル: カードのキーへ戻る（Esc はシェルへ送る）'], ['Shift+R / Shift+X', 'カード: 終了したターミナルを開き直す / シェルを終了'], ['⌥Enter', '入力欄: キューに追加（⌘Enter は送信）'], ['o', '再開'], ['l g m', 'ラベル / ' + T.category + ' / リスト移動'], ['c', '作成ダイアログを開く'], ['⌘K', 'コマンドパレット'], ['?', 'この一覧'], ['Esc', '入力欄を抜ける → 閉じる'],
  ]],
  ['作成ダイアログ', [['⌘Enter / Ctrl+Enter', 'タスクを作成 / アプリを開く'], ['Alt+D', 'Claude Desktop の起動アカウントを選ぶ'], ['Enter', 'タイトル欄: タスクを作成'], ['Esc', '下書きを残して閉じる']]],
  ['カードのサイズ', [['右端・下端 + 矢印', 'カードの幅と高さを調整（同じ種類のカードで共通）'], ['右端・下端 + Home', '既定のサイズへ戻す']]],
  ['カテゴリ一覧', [['Alt+C', 'すべてのカテゴリを開く（ボード・時間軸）'], ['↑ ↓ / Enter', '検索せずカテゴリを選ぶ'], ['Alt+P', '現在行を固定 / 解除'], ['Tab', '固定ボタンへ移る'], ['Esc', '閉じる']]],
  ['ピッカー', [['文字を入力', '絞り込み'], ['↑ ↓ / Enter', '選ぶ'], ['Space', '複数選択の切り替え（入力が空のとき）'], ['Esc', '閉じる']]],
];
function showShortcuts() {
  const body = h('div', { class: 'keys' }, SHORTCUTS.flatMap(([group, keys]) => [h('h4', { text: group }), ...keys.flatMap(([k, v]) => [h('kbd', { text: k }), h('span', { text: v })])]));
  const p = popover($('#q'), 'キーボードショートカット', body, { width: 520 });
  p.classList.add('palette');
  p.querySelector('.close').focus();
}
async function commandPalette() {
  const paletteOrigin = capturePaletteOrigin();
  if (!desktopAccounts.view) await desktopAccounts.refresh().catch(() => null);
  const exchangeCard = selectedExchangeCard();
  const createdFamily = typeof selectedCreatedFamily === 'function' ? selectedCreatedFamily() : null;
  const sessionPane = !paneLayer.hidden && focusedPane()?.kind === 'session' && focusedPane()?.d?.session ? focusedPane() : null;
  const b = state.board;
  if (!b) return;
  const f = state.filters;
  const workId = selectedWorkSessionId(), relationId = selectedRelatedCardId();
  const actions = [
    { label: state.auxiliaryMode === 'pinned' ? '補助表示をすべて最小にする' : '補助表示をすべて固定する', run: toggleAuxiliaryUi, hint: 'Alt+Shift+U' },
    ...auxiliaryCommands(),
    ...(!paneLayer.hidden && focusedPane()?.kind === 'task' && focusedPane()?.quoteTaskHandoff ? [
      { label: '引継ぎを依頼欄に引用追記', run: () => focusedPane().quoteTaskHandoff(), hint: 'Alt+Shift+H' },
      { label: '依頼欄を報告として追記（エージェント送信なし）', run: () => focusedPane().appendTaskReport(), hint: 'Alt+Shift+N' }
    ] : []),
    ...(inboxOn() && paneLayer.hidden ? [{ label: '未整理の会話を開く / 閉じる', run: inboxToggleUnbundled, hint: 'Alt+U' }] : []),
    ...(!paneLayer.hidden && focusedPane()?.el.querySelector('.cx-wait-question:not([hidden])') ? [{ label: '質問と選択肢を開く / 閉じる', run: () => { const q=focusedPane().el.querySelector('.cx-wait-question'); q.open=!q.open; q.querySelector('summary').focus(); }, hint: '質問内 Enter' }] : []),
    ...(relationId ? [{ label: '関連するカードを開く', run: () => openCardRelations(null, relationId), hint: 'Alt+Shift+R' }] : []),
    ...(workId ? [{ label: '仕事にまとめる', run: () => workBundlePicker(document.activeElement, workId), hint: 'x' }] : []),
    ...(workBundleUndoAvailable() ? [{ label: '仕事にまとめた操作を取り消す', run: undoWorkBundle }] : []),
    { label: openViewKind() === 'analytics' ? '分析を閉じる' : '分析を開く', run: toggleAnalytics, hint: 'a' },
    { label: openViewKind() === 'usage' ? 'Agent Usage を閉じる' : 'Agent Usage を開く', run: () => toggleView('usage'), hint: 'u' },
    { label: openViewKind() === 'orbit' ? '軌道を閉じる' : '軌道を開く', run: () => toggleView('orbit'), hint: 'Shift+O' },
    { label: openViewKind() === 'cloud' ? 'Spark / Cloud を閉じる' : 'Spark / Cloud を開く', run: () => toggleView('cloud'), hint: 'Shift+C' },
    { label: 'タスクの改善ループにフォーカス', run: focusTaskLoop, hint: 'Shift+L' },
    ...(exchangeTrail ? [
      ...EXCHANGE_TRAIL_VIEWS.map(([view, label], i) => ({ label: `関連カードを${label}`, run: () => setExchangeTrailView(view), hint: `Shift+${i + 1}` })),
      { label: '前の訪問へ戻る', run: () => moveExchangeVisit(-1), hint: 'Esc' },
      { label: '次の訪問へ進む', run: () => moveExchangeVisit(1), hint: 'Shift+Esc' },
      { label: 'やり取りの起点へ戻る', run: () => focusExchangeVisit(exchangeTrail.root), hint: 'Shift+Home' },
    ] : []),
    ...(exchangeCard ? [{ label: 'セッション間のやり取り', run: () => openSelectedExchanges(exchangeCard), hint: 'Shift+M' }] : []),
    ...(createdFamily ? [
      { label: state.lens?.family === createdFamily.familyId ? '親子の照らしを解除' : `親子「${createdFamily.title}」を照らす`, run: () => toggleFamilyLens(createdFamily.familyId, createdFamily.title), hint: 'Shift+P' },
      ...(createdFamily.hasChildren ? [{ label: state.collapsedCreatedParents.has(createdFamily.familyId) ? '作成されたチャットを展開' : '作成されたチャットを折りたたむ', run: () => toggleCreatedParent(createdFamily.familyId) }] : []),
      ...(createdFamily.parentId && createdFamily.parentAvailable ? [{ label: '作成元（親チャット）を開く', run: () => openCard(createdFamily.parentId) }] : []),
    ] : []),
    ...(state.lens?.family ? [{ label: '親子の照らしを解除', run: () => pinLens(null), hint: 'Esc' }] : []),
    ...(paneLayer.hidden || panes[0]?.kind !== 'view' ? [
      { label: paneLayer.hidden ? '次のカードにフォーカス' : '次のカードを開く', run: () => stepDisplayedCard(1), hint: 'j' },
      { label: paneLayer.hidden ? '前のカードにフォーカス' : '前のカードを開く', run: () => stepDisplayedCard(-1), hint: 'k' },
    ] : []),
    ...(!paneLayer.hidden && panes[0]?.kind !== 'view' ? [
      ...PANE_MODES.map(([mode, label], i) => ({ label: `会話を${label}で表示`, run: () => setPaneMode(mode), hint: String(i + 1) })),
      ...(panePromptInput() ? [
        { label: '指示欄にフォーカス', run: focusPanePrompt, hint: 'i' },
        { label: 'スキルを選ぶ（Meetingsなど）', run: () => {
          const input = panePromptInput();
          input?.closest('.prompt-composer')?.dispatchEvent(new Event('canban:pick-skill'));
          input?.closest('.prompt-composer')?.scrollIntoView({ block: 'nearest' });
        }, hint: '$' },
      ] : []),
      { label: canReturnPaletteOutsideCard() ? '参照元のカードへ戻る' : 'カードを閉じる', run: closeCards, hint: 'Esc' },
    ] : []),
    ...DRAWER_PAGES.map((page) => ({ label: `${WORKSPACE_PAGES.find(([id]) => id === page)[1]}を開く`, run: () => workspace.navigate(page) })),
    { label: '再読み込み', run: () => paneLayer.hidden ? load({ refresh: true }) : openCard(panes[0].id), hint: 'r' },
    { label: 'すべて既読にする', run: () => act('canban_mark_all_seen', {}, { okMsg: 'すべて既読にしました' }) },
    { label: state.sideOpen ? 'サイドバーを閉じる' : 'サイドバーを開く', run: () => toggleSidebar(), hint: 'b' },
    { label: '作業を取り込む（プレーンテキスト）', run: () => openWorkImport(), hint: 'Shift+I' },
    { label: '作成（タスクカード / 今すぐ始める）', run: () => taskQuickAdd.open(), hint: 'c' },
    ...(!paneLayer.hidden && focusedPane()?.canCopyTaskImages?.() ? [{ label: 'タスク: 添付画像をコピー', run: () => focusedPane()?.copyTaskImages(), hint: 'Tab → Enter' }] : []),
    ...(taskQuickAdd.sessionDraft?.startResult?.state === 'opened' && taskQuickAdd.sessionDraft.startResult.imageIds?.length && (taskQuickAdd.sessionDraft.startResult.attachmentCopyAvailable ?? taskQuickAdd.targets?.desktopCapabilities?.clipboardImages) ? [{ label: '添付画像をコピー', run: () => taskQuickAdd.copySessionImages(), hint: 'Tab → Enter' }] : []),
    ...(taskQuickAdd.sessionDraft?.startRequest && ['waiting-for-quit','waiting-for-login','prepared'].includes(taskQuickAdd.sessionDraft.startResult?.state) ? [{ label: 'Desktop の開始待機を取り消す', run: () => taskQuickAdd.cancelSessionWait(), hint: 'Tab → Enter' }] : []),
    { label: 'エージェントで今すぐ始める', run: () => taskQuickAdd.open({ mode: 'session' }) },
    ...(desktopPickerElement() || sessionPane?.id?.startsWith('claude:') ? [{ label: 'Claude Desktop の起動アカウントを選ぶ', run: () => desktopPickerElement(true)?.click(), hint: 'Alt+D' }] : []),
    { label: 'Claude Desktop の接続・保持確認', run: () => desktopAccounts.openSetup() },
    ...(desktopAccounts.view?.pendingLaunches || []).filter(p => p.agent === 'claude' && p.operation !== 'resume').flatMap(p => [
      { label: `Desktop の保存した開始依頼: ${accountName(p.account)}`, run: () => desktopAccounts.restoreStart(p.clientRequestId).catch(e => toast(e.message, true)) },
      { label: `${p.state === 'uncertain' ? 'Desktop で起動結果を確認した' : 'Desktop の開始待機を取り消す'}: ${accountName(p.account)}`, run: async () => {
        await bridge.callTool(p.state === 'uncertain' ? 'canban_acknowledge_desktop_launch' : 'canban_cancel_start_session', { clientRequestId: p.clientRequestId }); await desktopAccounts.refresh();
      } },
    ]),
    ...[['exclude', 'dotのセッションを除く'], ['all', 'dotのセッションを含める'], ['only', 'dotのセッションだけ表示']].map(([dotScope, label]) => ({ label, run: () => setScope({ dotScope }), hint: dotScope === 'only' ? '' : 'Shift+V' })),
    { label: slackUi.visible ? 'Slackタイムラインを隠す' : 'Slackタイムラインを表示', run: () => slackUi.toggle(), hint: 'v' },
    ...((slackUi.selected && slackUi.visible) ? [
      { label: '選択したSlackメッセージをタスクにする', run: () => slackUi.create(slackUi.selected), hint: 'c' },
      { label: '選択したSlackメッセージをカードに追加', run: () => slackUi.link(slackUi.el,slackUi.selected), hint: 'l' },
      { label: '選択したSlackメッセージの返信を読む', run: () => { const node = [...slackUi.el.querySelectorAll('[data-slack-key]')].find(n => n.dataset.slackKey === slackUi.selected.key); if (node) slackUi.thread(node,slackUi.selected); }, hint: 't' },
    ] : []),
    ...(!laneHides('directory') ? [{ label: 'すべてのカテゴリを選ぶ', run: () => openCategoryPicker(), hint: 'Alt+C' }] : []),
    ...(!laneHides('directory') && state.filters.directory ? [{ label: `選択中のカテゴリを${categoryIsPinned(state.filters.directory) ? '固定解除' : '固定'}`, run: () => setCategoryPin(state.filters.directory), hint: '一覧内 Alt+P' }] : []),
    { label: 'Slack資料の追加ボタンへ', run: () => focusedPane()?.el.querySelector('.slack-add-prompt')?.focus(), hint: 'Alt+s' },
    ...(document.querySelector('.prompt-mic') ? [{ label: voiceMode.active ? '音声対話モードを停止' : '音声対話モードを開始', run: () => voiceMode.toggle(), hint: 'Alt+M' }] : []),
    ...(!paneLayer.hidden && focusedPane()?.kind !== 'view' ? [
      { label: cardWorkspaceOn() ? 'カード型で表示' : '2カラムのワークスペースで表示', run: toggleCardShape, hint: 'w' },
      { label: focusedPane()?.kind === 'task' ? 'タスクの目的・説明を読む' : '起点の依頼を読む', run: () => jumpWorkspaceOrigin(focusedPane()), hint: 's' },
      { label: focusedPane()?.kind === 'task' ? 'タスクの最新の報告へ移動' : '最新の発言へ移動', run: () => jumpWorkspaceLatest(focusedPane()), hint: 'e' },
      { label: '関連する仕事と会話へ', run: () => focusWorkspaceRelated(focusedPane()), hint: 'n' },
      ...(focusedPane()?.sideChatSummary ? [{ label: 'サイド会話を読む', run: () => focusSideChat(), hint: 'Alt+Shift+S' }] : []),
      { label: '文脈を開閉', run: () => toggleWorkspaceContext(focusedPane()), hint: 'q' },
      ...[-1, 1].filter(step => adjacentPaneList(focusedPane(), step)).map(step => {
        const p = focusedPane(), target = adjacentPaneList(p, step);
        return { label: `カードを${step < 0 ? '左' : '右'}のリスト「${target.title}」へ移動`, run: () => movePaneAdjacent(p, step), hint: `Shift+${step < 0 ? '←' : '→'}` };
      }),
      ...(sessionPane ? [
        { label: 'セッションを続ける（既定の経路）', run: () => resume(sessionPane.id), hint: 'o' },
        ...(sessionPane.id?.startsWith('claude:') ? [
          { label: `${desktopAccounts.selected(sessionPane.id) ? accountName(desktopAccounts.selected(sessionPane.id)) : '選択アカウント'} で Claude Desktop を開く`, run: () => resume(sessionPane.id, { route: 'desktop' }) },
          ...(['prepared','waiting-for-quit','waiting-for-login','opening'].includes(desktopAccounts.resumes.get(sessionPane.id)?.result?.state) ? [{ label: 'Claude Desktop の再開待機を取り消す', run: () => desktopAccounts.cancelResume(sessionPane.id) }] : []),
        ] : []),
        ...(terminalAvailable(sessionPane) ? [
          { label: 'カードのターミナルを開閉', run: () => toggleThreadSide(sessionPane, 'terminal'), hint: 't' },
          ...(cardTerms.get(sessionPane.id)?.closed ? [{ label: 'ターミナルを開き直す', run: () => restartTerminal(sessionPane), hint: 'Shift+R' }] : cardTerms.get(sessionPane.id)?.id ? [{ label: 'ターミナルのシェルを終了', run: () => endTerminal(sessionPane), hint: 'Shift+X' }] : []),
        ] : []),
        { label: sessionPane.d?.card.archived ? 'セッションカードをアーカイブから戻す' : 'セッションをアーカイブ', run: () => paneKeyButton(sessionPane, 'z')?.click(), hint: 'z' },
        ...(sessionPane.d?.launch?.claudeAccounts?.length ? [{ label: 'Claude の実行アカウントを選ぶ', run: () => claudeAccountPicker(sessionPane)?.click(), hint: 'Alt+a' }] : []),
        { label: 'セッションと会話履歴を削除…', run: () => confirmSessionCardDelete(sessionPane), hint: 'Delete' },
      ] : []),
      ...(focusedPane()?.kind === 'task' && focusedPane()?.hasTaskLaunchRequest?.() ? [{ label: 'タスク: 新しい依頼に切り替える', run: () => focusedPane()?.newTaskRequest?.() }] : []),
      ...(focusedPane()?.kind === 'task' && claudeAccountPicker(focusedPane()) ? [{ label: '新しいセッションを開始するアカウントを選ぶ', run: () => claudeAccountPicker(focusedPane())?.click(), hint: 'Alt+a' }] : []),
      { label: 'カード: サイズを初期化', run: resetCardLayout },
      { label: 'カード: サイズを変更', run: () => focusedPane()?.el.querySelector('.pane-corner')?.focus() },
    ] : []),
    { label: '絞り込みをすべて解除', run: () => { $('#q').value = ''; f.q = ''; clearFilters(); } },
    { label: 'レーン（グループ分け）の軸を選ぶ…', run: () => laneAxisPicker($('#sideBtn')), hint: 'Shift+G' },
    ...Object.entries(LANE_MODES).map(([v, t]) => ({ label: `スイムレーン: ${t}`, run: () => setLaneAxis(v) })),
    ...Object.entries(LANE_HEIGHTS).map(([v, [t]]) => ({ label: `レーンの高さ: ${t}`, run: () => { f.laneHeight = v; saveFilters(); render(); } })),
    { label: 'キーボードショートカット', run: showShortcuts, hint: '?' },
    ...LAYOUTS.map(([id, name]) => ({ label: `レイアウト: ${name}`, run: () => setLayout(id) })),
    ...[['board', 'ボード'], ['timeline', '時間軸'], ['gantt', 'ガント']].map(([view, name]) => ({ label: name + 'で表示', run: () => setBoardView(view), hint: name === nextBoardViewLabel() ? 'i' : '' })),
    ...PERIODS.filter(([k]) => Number(f.days) !== k).map(([k, n]) => ({ label: `期間: ${n}`, run: () => setScope({ days: k }) })),
    ...Object.entries(LIFE_LABELS).map(([k, n]) => ({ label: `${n}のカードを照らす`, run: () => pinLens({ life: k }) })),
    ...[['light', 'ライト'], ['dark', 'ダーク'], ['system', 'システム']].map(([k, n]) => ({ label: `色: ${n}`, run: () => setThemePref(k) })),
  ];
  const run = new Map();
  const items = [];
  const add = (group, badge, label, fn, extra = {}) => { const value = `${items.length}`; run.set(value, fn); items.push({ value, label, group, badge, ...extra }); };
  actions.forEach((a) => add('操作', '操作', a.label, a.run, { hint: a.hint }));
  const answerAt = items.length;
  (b.settings.views || []).forEach((v, i) => add('ビュー', 'ビュー', v.name, () => applyView(v), { hint: i < 9 ? i + 1 : '' }));
  state.lanes.forEach((l) => add('レーン', 'レーン', l.name, () => jumpToLane(l.key), { hint: l.count, color: l.color }));
  if (!laneHides('directory')) b.directories.forEach((d) => add(`${T.category}`, '📂', d.name, () => setScope({ directory: d.id }), { hint: d.count, color: d.color }));
  if (!laneHides('repo')) (b.repos || []).forEach((r) => add('リポジトリ', '', r.name, () => setScope({ repo: r.name }), { hint: `${r.count}件` }));
  if (!laneHides('worktree')) (b.worktrees || []).forEach((w) => add('ワークツリー', '', w.name, () => setScope({ worktree: w.key }), { hint: `${w.count}件` }));
  if (!laneHides('dirName') && (b.dirNames || []).length > 1) (b.dirNames || []).forEach((dn) => add('ディレクトリ名', '', dn.name, () => setScope({ dirName: dn.name }), { hint: `${dn.count}件` }));
  (b.sourceFacets || []).filter(fc => (isPrimarySourceRef(fc.ref) || sourceFilterSelected(fc.ref)) && !laneHides(sourceAxis(fc.ref))).forEach(fc => add('元アプリ', '', sourceFacetLabel(fc, b.sourceFacets), () => toggleSourceFilter(fc.ref), { hint: `${fc.count}カード`, keywords: sourceFacetTitle(fc) }));
  if (!laneHides('label')) b.labels.forEach((l) => add('ラベルで絞り込み', '🏷', l.name, () => setScope({ label: l.id }), { color: l.color }));
  const paletteCards = paletteBoardCards(b);
  for (const c of paletteCards) {
    add('カード', c.paletteList, c.title, () => {
      openCard(c.id);
    }, { dot: c.statusKnown !== false && c.status !== 'idle' ? c.status : null, description: paletteCardDescription(c, c.archived ? 'アーカイブ済み' : ''), hint: c.updatedAt ? relTime(c.updatedAt) : '', keywords: `${c.branch || ''} ${c.agent || ''} ${c.project || ''}` });
  }
  const outside = createPaletteSearchView({ cards: paletteCards, filters: { ...f } });
  const currentItems = () => {
    const answers = (sessionPane?.choices || []).map((choice, i) => ({ value: `answer:${i}`, label: `答える: ${choice.key} ${choice.title}`, group: '操作', badge: '操作', hint: i < 9 ? `Alt+${i + 1}` : '', choice }));
    return [...outside.items(), ...items.slice(0, answerAt), ...answers, ...items.slice(answerAt)];
  };
  const p = picker(document.querySelector('dialog[open] .desktop-account-picker') || document.querySelector('dialog[open]') || $('#q'), {
    title: 'コマンド', items: currentItems, width: 560, placeholder: `カード・ビュー・${T.category}・操作を検索…`, limit: 200,
    onPick: (v, item) => {
      if (item.cardId) { openPaletteOutsideCard(item.cardId, paletteOrigin); }
      else if (item.choice) {
        if (sessionPane?.choices?.some(c => c.key === item.choice.key && c.title === item.choice.title && c.reply === item.choice.reply)) fillChoice(sessionPane, item.choice);
      } else run.get(v)?.();
    },
  });
  p.refreshChoices = p.refreshItems;
  p.classList.add('palette');
  outside.attach(p);
}
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || e.isComposing || e.keyCode === 229 || document.querySelector('dialog[open]')) return;
  if ((e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    const palette = document.querySelector('.popover.palette');
    if (palette) closePopover(palette); else commandPalette();
    return;
  }
  if (e.key === 'c' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !typingIn(e.target) && !taskQuickAdd.dialog?.open && !document.querySelector('.popover')) { e.preventDefault(); quickAdd(); return; }
  if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing || overlayOpen() || inDockedPane(e.target) || typingIn(e.target) || document.querySelector('.popover')) return;
  if (e.shiftKey && e.key.toLowerCase() === 'v') { e.preventDefault(); toggleDotScope(); return; }
  const onCard = e.target.classList?.contains('card');
  const k = e.key;
  const run = {
    j: () => stepDisplayedCard(1), k: () => stepDisplayedCard(-1),
    '/': focusSearch, '?': showShortcuts, b: () => toggleSidebar(), '[': () => stepLane(-1), ']': () => stepLane(1),
    r: refreshBoard, a: toggleAnalytics, u: () => toggleView('usage'),
    I: () => openWorkImport(), c: quickAdd, v: () => slackUi.toggle(), p: () => scopePicker($('#logo')), i: toggleBoardView,
    Escape: state.lens ? () => pinLens(null) : null,
  }[k];
  if (run) { e.preventDefault(); return run(); }
  // 1–9: switch saved views
  if (/^[1-9]$/.test(k) && !onCard) {
    const v = state.board?.settings?.views?.[Number(k) - 1];
    if (v) applyView(v);
  }
});
$('#seenBtn').addEventListener('click', () => act('canban_mark_all_seen', {}, { okMsg: 'すべて既読にしました' }));
$('#perfBtn').addEventListener('click', (e) => perfPanel(e.currentTarget));
$('#refresh').addEventListener('click', refreshBoard);

// board: wheel over empty space scrolls horizontally like Trello
$('#board').addEventListener('wheel', (e) => {
  if (e.target.closest('.cards, .inbox-list, .gantt-list') || state.filters.swimlane) return;
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) { $('#board').scrollLeft += e.deltaY; e.preventDefault(); }
}, { passive: false });

function selectedWorkSessionId() {
  const pane = !paneLayer.hidden && (!paneDocked() || inDockedPane(document.activeElement)) ? focusedPane() : null;
  if (pane?.kind === 'session') return pane.id;
  const id = document.activeElement?.closest?.('[data-card-id]')?.dataset.cardId
    || (inboxOn() ? state.inbox.sel : typeof ganttOn === 'function' && ganttOn() ? state.gantt.sel : null);
  return id && cardKind(id) === 'session' ? id : null;
}
document.addEventListener('keydown', e => {
  if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey || e.key !== 'x' || typingIn(e.target) || document.querySelector('.popover, dialog[open]')) return;
  const id = selectedWorkSessionId();
  if (id) { e.preventDefault(); workBundlePicker(e.target.closest('[data-card-id]') || e.target, id); }
});

function selectedRelatedCardId() {
  const pane = !paneLayer.hidden && (!paneDocked() || inDockedPane(document.activeElement)) ? focusedPane() : null;
  const id = pane?.kind !== 'view' ? pane?.id : null;
  const selected = id || document.activeElement?.closest?.('[data-card-id]')?.dataset.cardId
    || (inboxOn() ? state.inbox.sel : typeof ganttOn === 'function' && ganttOn() ? state.gantt.sel : null);
  return selected && cardKind(selected) !== 'view' ? selected : null;
}
