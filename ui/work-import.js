// The paste and its confirmation live only while this dialog is open.
$('#workImportBtn').addEventListener('click', openWorkImport);
function openWorkImport() {
  if (document.querySelector('dialog[open]')) return;
  const dialog = h('dialog', { class: 'task-quick-dialog work-import', 'aria-labelledby': 'work-heading' });
  const field = (text, control) => h('label', { class: 'creation-field' }, h('span', { class: 'creation-label', text }), control);
  const input = attrs => h('input', { class: 'text-input', autocomplete: 'off', spellcheck: 'false', ...attrs });
  const workspace = input({ value: 'default' });
  const groups = h('div');
  const add = h('button', { class: 'btn', onclick: () => addGroup('').focus() }, '＋ エージェントを追加');
  const results = h('div', { class: 'work-results' });
  const status = h('p', { role: 'status' });
  const preview = h('button', { class: 'btn', onclick: () => run(false) }, 'プレビュー');
  const apply = h('button', { class: 'btn-primary', disabled: true, onclick: () => run(true) }, '反映する');
  const close = h('button', { class: 'btn', onclick: () => dialog.close() }, '閉じる');
  let reviewed, busy = false;
  const decisions = new Map();
  function invalidate() {
    status.textContent = reviewed ? '入力が変わりました。再度プレビューしてください。' : '';
    reviewed = null;
    results.replaceChildren();
    apply.disabled = true;
  }
  function resetInput() {
    decisions.clear();
    invalidate();
  }
  function addGroup(value) {
    resetInput();
    const agent = input({ value, placeholder: 'Codex / Dots など' });
    const text = h('textarea', { class: 'note', rows: 4, autocomplete: 'off', spellcheck: 'false',
      placeholder: '進行中\n- [a1] 画面を設計\n次に行う\n- 表示を確認' });
    const block = h('section', {}, field('エージェント名（半角英字で開始）', agent),
      h('button', { class: 'btn', onclick: () => {
        block.remove(); resetInput(); add.disabled = false; add.focus();
      } }, '削除'),
      field('観測日時（現地時刻・不明なら空欄）', input({ type: 'datetime-local', step: 1 })),
      field('作業一覧', text));
    groups.append(block);
    add.disabled = groups.childElementCount >= 12;
    return agent;
  }
  function read() {
    return { workspace: workspace.value,
      resolutions: [...decisions].map(([key, choice]) => ({ key, choice })),
      groups: [...groups.children].map(block => {
        const date = block.querySelector('[type=datetime-local]');
        const observedAt = date.validity.badInput ? 'invalid' : date.value ? new Date(date.value).toISOString() : undefined;
        return { agent: block.querySelector('input').value, text: block.querySelector('textarea').value, observedAt };
      }) };
  }
  function resolution(item) {
    if (!item.choices) return null;
    const select = h('select', { class: 'text-input', onchange: () => {
      if (select.value) decisions.set(item.key, select.value);
      else decisions.delete(item.key);
      reviewed = null;
      apply.disabled = true;
      status.textContent = '一致候補の扱いが変わりました。再度プレビューしてください。';
    } }, h('option', { value: '' }, '除外する'), h('option', { value: 'new' }, '別件として新規作成'),
      item.choices.map(c => h('option', { value: c.id }, '既存に紐付け · ' + c.list + ' · ' + c.id)));
    select.value = item.choice || '';
    return field('同名の作業 · ' + item.title, select);
  }
  function render(items) {
    const reasons = { 'unknown-time': '観測日時が必要', duplicate: '重複', older: '古い観測', archived: '保管済み',
      'possible-duplicate': '曖昧な一致（同名）', 'same-time-conflict': '同時刻の競合' };
    const names = { title: 'タイトル', description: '説明', position: '配置', observation: '観測日時' };
    const fields = keys => keys.map(key => names[key]).join('・');
    let count = 0;
    for (const item of items) {
      const skip = item.action === 'skip';
      if (!skip) count++;
      const label = skip ? '除外 · ' + reasons[item.reason] : item.choice && item.choice !== 'new' ? '紐付け' : item.action === 'update' ? '更新' : '新規';
      results.append(h('article', {}, h('strong', {}, label), h('div', {},
        h('b', {}, item.title), h('div', {}, observationLabel(item.observation)),
        item.previousSource && h('div', {}, '前回　', observationLabel(item.previousSource)),
        !skip && h('div', {}, '配置先　' + (item.fromList && item.fromList !== item.list ? item.fromList + ' → ' : '') + item.list),
        item.action === 'update' && h('div', {}, (item.previousImport ? '前回　' + item.previousImport + ' ／ ' : '') + '変更　' + fields(item.changes)),
        item.preserved.length > 0 && h('div', {}, '手動編集を保持　' + fields(item.preserved)), resolution(item))));
    }
    status.textContent = '候補 ' + items.length + ' 件 ／ 反映 ' + count + ' 件 ／ 除外 ' + (items.length - count) + ' 件';
    apply.disabled = !count;
    results.scrollIntoView({ block: 'start' });
  }
  async function run(write) {
    if (busy) return;
    let args;
    try { args = read(); } catch { resetInput(); status.textContent = '観測日時を確認してください。'; return; }
    const raw = JSON.stringify(args);
    if (write && reviewed?.raw !== raw) return invalidate();
    if (write) Object.assign(args, { confirmation: reviewed.confirmation, observedAt: reviewed.observedAt });
    invalidate();
    if (!args.groups.length || args.groups.reduce((sum, g) => sum + g.text.length, 0) > 80000) {
      status.textContent = 'エージェントを追加し、合計8万文字以内で入力してください。';
      return;
    }
    busy = true;
    body.inert = preview.disabled = close.disabled = true;
    status.textContent = write ? '反映中…' : '照合中…';
    try {
      const { result } = await bridge.callTool('canban_import_board_work', args);
      if (write) {
        body.replaceChildren();
        const refreshed = await load().catch(() => false);
        status.textContent = (refreshed ? '反映しました。' : '保存済みです。ボードの再読み込みを確認できません。再取り込みは不要です。') + '新規 ' + result.created + ' 件 ／ 更新 ' + result.updated + ' 件';
        preview.hidden = apply.hidden = true;
        close.disabled = false;
        close.focus();
      } else if (JSON.stringify(read()) === raw) {
        reviewed = { raw, confirmation: result.confirmation, observedAt: result.observedAt };
        render(result.items);
      } else status.textContent = '再度プレビューしてください。';
    } catch {
      decisions.clear();
      status.textContent = write ? '入力やボードが変わった可能性があります。反映状況を確認し、再度プレビューしてください。'
        : '照合できません。観測日時（未来不可）・名前・見出し・ID・一致候補の重複と件数を確認してください。';
    } finally {
      busy = false;
      body.inert = preview.disabled = close.disabled = false;
    }
  }
  const body = h('div', { class: 'creation-body', oninput: e => { if (!results.contains(e.target)) resetInput(); } },
    h('p', {}, '手動取り込みです。最新は観測から24時間未満を示します。稼働状態は取得しません。会話や秘密情報を除き、カードに残す作業だけを貼り付けてください。'),
    field('ワークスペース（英数字・_・-）', workspace),
    h('p', {}, '「進行中」「次に行う」の下に「- 作業名」を1行ずつ。改名する場合は初回から「- [ID] 作業名」を使います。12人・合計200件まで。'),
    groups, add, results);
  dialog.append(h('h2', { id: 'work-heading' }, '作業を取り込む'), body, status,
    h('div', { class: 'task-quick-actions' }, close, preview, apply));
  addGroup('Skydive');
  dialog.addEventListener('cancel', e => { if (busy) e.preventDefault(); });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
  groups.querySelector('textarea').focus();
}
