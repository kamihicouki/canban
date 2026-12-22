// Optional browser smoke test: node --test tests/board-smoke.browser.mjs
// Drives the board in a headless Chrome over the DevTools protocol (no extra packages) with fictional
// source data, walks through every view and layer, and fails on any uncaught error in the page. Unit tests
// compile the script; this catches what only breaks at run time (a name left behind by a removed feature).
// CANBAN_BROWSER_EXECUTABLE selects the browser; without one, the test is skipped.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { makeFixtures } from './helpers.mjs';
import { captureWorkspace } from './workspace-capture.mjs';

const chromeBin = process.env.CANBAN_BROWSER_EXECUTABLE || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Every step runs in the page; a step that throws is reported like an uncaught error.
const WALK = `
const w = (t = 400) => new Promise((r) => setTimeout(r, t));
const key = (k, o = {}) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, ...o }));
const errs = [];
let fixtureQuestionTaskId;
const step = async (name, fn, t = 500) => { if (${JSON.stringify(process.env.CANBAN_SMOKE_STEP || '')} && !name.includes(${JSON.stringify(process.env.CANBAN_SMOKE_STEP || '')})) return; try { await fn(); } catch (e) { errs.push(name + ': ' + e.message); } await w(t); };
await step('default minimal chrome and explicit pinning', async () => {
  if(document.querySelectorAll('.topbar').length!==1)throw new Error('more than one app bar');
  if(document.querySelector('#ribbon').getBoundingClientRect().height!==0)throw new Error('ribbon reserves space before pinning');
  if(document.querySelector('.key-guide').dataset.min!=='true')throw new Error('key guide not minimal initially');
  document.querySelector('#auxiliaryBtn').click();
  if(document.querySelector('#ribbon').getBoundingClientRect().height<=0)throw new Error('pinning did not restore time controls');
});
await step('create task or direct session', async () => {
  const tasks = async () => {
    const packet = await fetch('/rpc', { method: 'POST', body: JSON.stringify({ name: 'canban_get_board', arguments: { days: 0 } }) }).then(r => r.json());
    return packet.result.structuredContent.lists.flatMap(l => l.cards).filter(c => c.kind === 'task').length;
  };
  const fill = (selector, value) => { const el = document.querySelector(selector); if (!el) throw new Error('missing ' + selector); el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };
  const before = await tasks();
  document.querySelector('#quickTaskBtn').click();
  try {
    const dialog = document.querySelector('.task-quick-dialog');
    if (!dialog.querySelector('[data-create-mode="session"]')) throw new Error('direct session choice missing');
    if (!dialog.querySelector('textarea').getBoundingClientRect().height) throw new Error('task description hidden');
    fill('.task-title', '作成UIの確認');
    document.querySelector('[data-create-mode="session"]').click();
    if (document.querySelectorAll('.session-destination input').length !== 4) throw new Error('agent destinations missing');
    fill('.session-prompt', 'README の構成を確認してください');
    fill('.session-cwd', '/r/web');
    for (const destination of ['claude-desktop', 'codex-terminal', 'claude-terminal', 'codex-desktop']) {
      document.querySelector('input[value="' + destination + '"]').click();
      if (!document.activeElement.matches('input[name="session-destination"]:checked')) throw new Error('destination change lost keyboard focus');
      if (!document.querySelector('.session-prompt').value.includes('README')) throw new Error('destination change lost request');
    }
    document.querySelector('.session-prompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, isComposing: true, bubbles: true }));
    if (!document.querySelector('.task-quick-feedback').hidden) throw new Error('IME Enter started a session');
    document.querySelector('[data-create-mode="task"]').click();
    if (document.querySelector('.task-title').value !== '作成UIの確認') throw new Error('task draft lost');
    document.querySelector('[data-create-mode="session"]').click();
    if (!document.querySelector('.session-prompt').value.includes('README')) throw new Error('session draft lost');
    for (let i = 0; i < 40 && document.querySelector('.task-quick-actions .btn-primary').disabled; i++) await w(100);
    if (document.querySelector('.task-quick-actions .btn-primary').disabled) throw new Error('desktop targets not ready');
    document.querySelector('.session-prompt').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true }));
    for (let i = 0; i < 40 && !document.querySelector('.task-quick-feedback').textContent.includes('新規画面'); i++) await w(100);
    if (!document.querySelector('.task-quick-feedback').textContent.includes('新規画面')) throw new Error('desktop opening result missing: ' + document.querySelector('.task-quick-feedback').textContent);
    if (await tasks() !== before) throw new Error('direct start created a task');
    document.querySelector('.task-quick-head button').click();
    document.querySelector('#quickTaskBtn').click();
    if (!document.querySelector('.session-prompt').value.includes('README')) throw new Error('closed session draft lost');
    document.querySelector('[data-create-mode="task"]').click();
    document.querySelector('.task-quick-actions .btn-primary').click();
    for (let i = 0; i < 40 && await tasks() === before; i++) await w(100);
    if (await tasks() !== before + 1) throw new Error('task creation failed');
  } finally { document.querySelector('.task-quick-dialog')?.close(); }
}, 300);
await step('unsupported environment keeps start controls visible', async () => {
  document.querySelector('#quickTaskBtn').click();
  document.querySelector('[data-create-mode="session"]').click();
  document.querySelector('.session-new-request:not([hidden])')?.click();
  document.querySelector('input[value="claude-desktop"]').click();
  for(let i=0;i<30&&!document.querySelector('select[aria-label="開始設定（Claudeの環境）"] option[value="fixture-env"]');i++) await w(100);
  const select=document.querySelector('select[aria-label="開始設定（Claudeの環境）"]'); select.value='fixture-env'; select.dispatchEvent(new Event('change',{bubbles:true}));
  const dialog=document.querySelector('.task-quick-dialog'), button=dialog.querySelector('.btn-primary');
  if(!dialog.textContent.includes('完全適用は未確認') || !button.disabled) throw new Error('unsupported preset is not explained and blocked');
  if(button.getBoundingClientRect().bottom>dialog.getBoundingClientRect().bottom) throw new Error('start action clipped by preset explanation');
  const folder=dialog.querySelector('select[aria-label="開始設定（Claudeの環境）"]');folder.value='__folder';folder.dispatchEvent(new Event('change',{bubbles:true}));
  const next=document.querySelector('.task-quick-dialog'); if(next.querySelector('.btn-primary').getBoundingClientRect().bottom>next.getBoundingClientRect().bottom) throw new Error('folder start action clipped');
  next.close();
});
await step('task start keeps unknown result and uses new payload only after an edited explicit submit', async () => {
  const taskId=document.querySelector('.card.task').dataset.cardId;
  const rpc=async(name,args)=>fetch('/rpc',{method:'POST',body:JSON.stringify({name,arguments:args})});
  await rpc('canban_link_session',{taskId,sessionId:'codex:t1'});key('r');await w(500);
  document.querySelector('[data-card-id="'+taskId+'"]').click();
  for(let i=0;i<30&&!document.querySelector('#paneLayer [data-sec="send"] textarea');i++) await w(100);
  const input=document.querySelector('#paneLayer [data-sec="send"] textarea');
  const send=document.querySelector('#paneLayer .send-round');
  const tool=window.openai.callTool, calls=[];
  window.openai.callTool=async(name,args)=>{
    if(name==='canban_acknowledge_desktop_launch')return {structuredContent:{state:'acknowledged'}};
    if(name!=='canban_start_session')return tool(name,args);
    calls.push(JSON.parse(JSON.stringify(args)));
    return {structuredContent:{state:'uncertain',note:'fixture: 開始結果は未確認です。元アプリを確認してください。',receipt:{requestId:args.clientRequestId,status:'unresolved'}}};
  };
  const submit=async()=>{for(let i=0;i<30&&send.disabled;i++) await w(50);if(send.disabled)throw new Error('task composer stayed disabled');send.click();for(let i=0;i<30&&send.disabled;i++) await w(50);};
  try {
    input.value='first fake task request';input.dispatchEvent(new Event('input',{bubbles:true}));await submit();
    if(!document.querySelector('.toast')?.textContent.includes('開始結果は未確認です'))throw new Error('existing launch result toast missing');
    if(!document.querySelector('#paneLayer').textContent.includes('前回の開始結果は未確認'))throw new Error('unknown result hint missing');
    await submit();
    if(calls[0].clientRequestId!==calls[1].clientRequestId)throw new Error('unchanged request lost idempotency');
    input.value='edited fake task request';input.dispatchEvent(new Event('input',{bubbles:true}));await w(100);
    if(calls.length!==2)throw new Error('editing automatically relaunched');
    await submit();
    if(!calls[2])throw new Error('edited request did not start; calls='+calls.length+'; ids='+[...document.querySelectorAll('.pane')].map(p=>p.dataset.cardId)+'; body='+document.querySelector('.pane')?.textContent.slice(-750)+'; toast='+document.querySelector('.toast')?.textContent);if(calls[2].prompt!==input.value||calls[2].clientRequestId===calls[1].clientRequestId)throw new Error('edited prompt reused old launch');
    const folder=document.querySelector('#paneLayer input[aria-label="作業フォルダ"]');folder.value='/r/other';folder.dispatchEvent(new Event('change',{bubbles:true}));await submit();
    if(!calls[3])throw new Error('changed folder did not start; calls='+calls.length+'; ids='+[...document.querySelectorAll('.pane')].map(p=>p.dataset.cardId)+'; body='+document.querySelector('.pane')?.textContent.slice(-750)+'; toast='+document.querySelector('.toast')?.textContent);if(calls[3].cwd!=='/r/other'||calls[3].clientRequestId===calls[2].clientRequestId)throw new Error('edited start setting reused old launch');
    document.querySelector('#paneLayer button[aria-label="開始する場所を選ぶ"]').click();
    const newRequestRow=[...document.querySelectorAll('.popover .menu-item')].find(button=>button.textContent.includes('新しい依頼に切り替える'));
    const rowRect=newRequestRow.getBoundingClientRect(), toastRect=document.querySelector('.toast').getBoundingClientRect();
    if(rowRect.left<toastRect.right&&rowRect.right>toastRect.left&&rowRect.top<toastRect.bottom&&rowRect.bottom>toastRect.top)throw new Error('new-request menu row is covered by the launch error toast');
    newRequestRow.click();
    if(calls.length!==4)throw new Error('new-request choice automatically launched');
    await submit();
    if(!calls[4])throw new Error('menu new request did not start; calls='+calls.length+'; ids='+[...document.querySelectorAll('.pane')].map(p=>p.dataset.cardId)+'; body='+document.querySelector('.pane')?.textContent.slice(-750)+'; toast='+document.querySelector('.toast')?.textContent);if(calls[4].prompt!==calls[3].prompt||calls[4].clientRequestId===calls[3].clientRequestId)throw new Error('unchanged explicit new request reused old ID');
    key('k',{metaKey:true});
    const fresh=[...document.querySelectorAll('.picker-row')].find(button=>button.textContent.includes('タスク: 新しい依頼に切り替える'));
    if(!fresh)throw new Error('palette new-request action missing');fresh.click();
    if(calls.length!==5)throw new Error('palette new-request action automatically launched');
    await submit();if(!calls[5])throw new Error('palette new request did not start; calls='+calls.length+'; ids='+[...document.querySelectorAll('.pane')].map(p=>p.dataset.cardId)+'; body='+document.querySelector('.pane')?.textContent.slice(-750)+'; toast='+document.querySelector('.toast')?.textContent);if(calls[5].clientRequestId===calls[4].clientRequestId)throw new Error('palette new-request action reused old ID');

  } finally {window.openai.callTool=tool;key('Escape');document.querySelector('.pane-close')?.click();await rpc('canban_unlink_session',{taskId,sessionId:'codex:t1'});key('r');await w(500);}
});
await step('today', () => document.querySelector('.rb-day.is-today').click());
await step('esc', () => key('Escape'));
for (const k of ['live', 'fresh', 'active', 'dormant']) await step('phase ' + k, () => document.querySelector('.rb-phase.life-' + k).click(), 150);
await step('period 7', () => [...document.querySelectorAll('.rb-period button')].find((b) => b.textContent === '7日').click(), 1200);
await step('period all', () => [...document.querySelectorAll('.rb-period button')].find((b) => b.textContent === '全期間').click(), 1200);
await step('fold', () => document.querySelector('.fold-head')?.click());
  await step('exchanges open', async () => {
    const button = document.querySelector('[data-card-id="codex:t1"] .exchange-pill');
    const count = button.querySelector('.exchange-count');
    if (!count || count.clientWidth < count.scrollWidth) throw new Error('card exchange count clipped');
    button.click();
    for (let i = 0; i < 40 && !document.querySelector('.exchange-history .exchange-event'); i++) await w(100);
    if (!document.querySelector('.exchange-history .exchange-event')) throw new Error('message history missing');
    if (!document.querySelector('.exchange-popover .close .keycap')) throw new Error('Esc key hint missing');
    if (!document.querySelector('.exchange-history').textContent.includes('サブエージェント')) throw new Error('agent provenance missing');
  });
  await step('exchanges counterpart view', () => {
    document.querySelector('[data-exchange-mode="peer"]').click();
    const groups = document.querySelectorAll('.exchange-group');
    if (groups.length !== 2) throw new Error('counterpart grouping lost a peer');
    if (document.querySelectorAll('.exchange-event').length !== 4) throw new Error('repeat message lost');
    groups[0].querySelector('summary').click();
  });
  await step('exchanges chronology', () => {
    document.querySelector('[data-exchange-mode="timeline"]').click();
    if (document.querySelectorAll('.exchange-event').length !== 4) throw new Error('switch lost history');
  });
  await step('exchanges esc', () => { key('Escape'); if (document.querySelector('.exchange-popover')) throw new Error('popup stayed open'); });
  await step('exchanges keyboard', async () => {
    document.querySelector('.rb-phase.life-fresh').click();
    const lens = document.querySelector('#board');
    if (!lens.classList.contains('lens-on')) throw new Error('time highlight missing before popup');
    document.querySelector('[data-card-id="codex:t1"]').focus();
    key('M', { shiftKey: true }); await w(500);
    if (!document.querySelector('.exchange-popover')) throw new Error('Shift+M did not open popup');
    if (!document.activeElement.closest('.exchange-popover')) throw new Error('keyboard focus stayed outside popup');
    key('Escape');
    if (!lens.classList.contains('lens-on')) throw new Error('Esc also cleared the time highlight');
    key('Escape');
  });
await step('lanes', () => [...document.querySelectorAll('.side-sec-lanes button')].find((b) => b.textContent === 'AI Apps').click(), 1000);
await step('lanes off', () => [...document.querySelectorAll('.side-sec-lanes button')].find((b) => b.textContent === 'なし').click(), 1000);
await step('theme', () => document.querySelector('[data-look]').click());
await step('esc', () => key('Escape'));
await step('palette', () => key('k', { metaKey: true }));
await step('esc', () => key('Escape'));
await step('group the fictional question with a task', async () => {
  const id = document.querySelector('.card.task').dataset.cardId;
  fixtureQuestionTaskId=id;
  const response = await fetch('/rpc', { method: 'POST', body: JSON.stringify({ name: 'canban_link_session', arguments: { taskId: id, sessionId: 'claude:c2' } }) });
  if (!response.ok) throw new Error('fixture link failed');
  key('r'); await w(900);
});
await step('time axis', () => key('i'), 1000);
await step('task Enter and Esc preserve the draft while changing card grouping', async () => {
  let row;for(let i=0;i<80;i++){row=document.querySelector('.iwork > .irow[data-card-id="'+fixtureQuestionTaskId+'"]');if(row)break;await w(100);}
  if (!row) throw new Error('task row missing after timeline refresh');
  row.click();
  for (let i=0;i<50&&!document.querySelector('.pane[data-kind="task"] [data-sec="send"] textarea');i++) await w(100);
  const task = document.querySelector('.pane[data-kind="task"]'), taskId = task.dataset.cardId;
  const draft = task.querySelector('[data-sec="send"] textarea');
  if (!draft) throw new Error('task composer missing');
  draft.value = '往復しても保持する下書き'; draft.dispatchEvent(new Event('input', { bubbles: true }));
  row.focus(); row.dispatchEvent(new KeyboardEvent('keydown', { key:'Enter', bubbles:true }));
  if(document.querySelector('#paneLayer').classList.contains('docked')||document.querySelectorAll('#paneLayer .pane').length!==2)throw new Error('expanded task did not restore its linked conversation');
  task.focus(); key('Escape'); await w(200);
  if(!document.querySelector('#paneLayer').classList.contains('docked')||document.querySelectorAll('#paneLayer .pane').length!==1)throw new Error('Esc left multiple docked cards');
  const restored=document.querySelector('.pane[data-card-id="'+taskId+'"]');
  if(restored?.querySelector('[data-sec="send"] textarea')?.value!=='往復しても保持する下書き')throw new Error('task draft lost on Enter/Esc');
  restored.querySelector('.task-related-row[data-session-id="claude:c2"] .link-btn').click();
  for(let i=0;i<50&&!document.querySelector('.pane[data-card-id="claude:c2"] .cx-wait-question:not([hidden])');i++)await w(100);
  if(document.querySelectorAll('#paneLayer .pane').length!==1||!document.querySelector('.pane[data-card-id="claude:c2"]'))throw new Error('task link restored multiple docked cards');
  row.click(); await w(300);
  if(document.querySelector('.pane[data-card-id="'+taskId+'"] [data-sec="send"] textarea')?.value!=='往復しても保持する下書き')throw new Error('returning from task link lost draft');
});
await step('read the linked question without answering it', async () => {
  document.querySelector('.iwork .irow-more')?.click();
  const child = document.querySelector('.irow-sub[data-card-id="claude:c2"]');
  if (!child?.closest('.iwork')) throw new Error('linked session is not under its task');
  if (!child.querySelector('.irow-w')?.textContent.includes('検証方法を選んでください')) throw new Error('waiting question missing from child row');
  if (document.querySelectorAll('.irow[data-card-id="claude:c2"]').length !== 1) throw new Error('linked session duplicated');
  child.click();
  for (let i=0;i<50&&!document.querySelector('.pane .cx-wait-question:not([hidden])');i++) await w(100);
  const question = document.querySelector('.pane .cx-wait-question:not([hidden])');
  if (!question?.textContent.includes('架空データ')) throw new Error('question choices unreadable');
  if (question.querySelector('button,input')) throw new Error('native approval became actionable here');
  const pane = question.closest('.pane');
  if (document.querySelectorAll('#paneLayer .pane').length !== 1) throw new Error('timeline selected more than one card');
  if (pane.getBoundingClientRect().right > 1280) throw new Error('selected conversation extends beyond viewport');
  if (!pane.querySelector('.th-head .resume-main')) throw new Error('continue missing from heading');
  const visibleRows=[...document.querySelectorAll('.irow')].filter(row=>row.checkVisibility());
  const nextId=visibleRows[Math.min(visibleRows.length-1,visibleRows.indexOf(child)+1)].dataset.cardId;
  child.focus(); key('j'); await w(700);
  if (document.querySelector('.irow[aria-selected="true"]')?.dataset.cardId !== nextId) throw new Error('j did not walk to the next visible work/session row');
});
await step('row', () => document.querySelector('.irow[data-card-id="codex:t1"]').click(), 1500);
await step('conversation labels and draft', async () => {
  const pane = document.querySelector('.pane[data-kind="session"]');
  if (!pane) throw new Error('selected session did not open');
  // Card content is fetched asynchronously; wait for the message, not a fixed click delay.
  for (let i = 0; i < 100 && !pane.querySelector('.fi-user .fi-content .raw'); i++) await w(100);
  const original = pane.querySelector('.fi-user .fi-content .raw');
  if (original?.textContent !== 'ログインを直して') throw new Error('original prompt changed: ' + JSON.stringify(original?.textContent));
  const stamp = pane.querySelector('.fi-user time');
  if (stamp?.getAttribute('datetime') !== '2026-09-20T00:00:01.000Z') throw new Error('message timestamp changed');
  if (!pane.querySelector('.fi-asst .fi-who')?.textContent.includes('Codex')) throw new Error('assistant speaker missing');
  const main = pane.querySelector('.th-head .resume-main');
  if (!main || pane.querySelectorAll('.resume-main').length !== 1) throw new Error('continue must have one entry in the heading');
  if (!main.getAttribute('aria-label')?.includes('Codex')) throw new Error('continue route has no accessible label');
  if (pane.querySelector('.th-side .resume-main')) throw new Error('primary continue left in details');
  const originalTool = window.openai.callTool, opens = [];
  window.openai.callTool = async (name,args) => {
    if (name === 'canban_open_session') { opens.push(args); return { structuredContent: { route: 'desktop', exact: true } }; }
    return originalTool(name,args);
  };
  try {
    pane.focus(); pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'o', bubbles: true })); await w(200);
    if (opens.length !== 1 || opens[0].cardId !== 'codex:t1') throw new Error('o did not use the unique continue action');
    if(pane.dataset.shape==='workspace' && pane.dataset.contextOpen==='false')pane.querySelector('.ws-context-open').click();
    const options = pane.querySelector('.continue-options');
    options.scrollIntoView({block:'nearest'});await w(100);const routeRect=options.getBoundingClientRect();
    if(!options.contains(document.elementFromPoint(routeRect.x+routeRect.width/2,routeRect.y+routeRect.height/2)))throw new Error('route selector obscured by a neighboring header action');
    options.focus(); options.click(); await w(100);
    if (!document.querySelector('.continue-menu button') || !document.activeElement.closest('.popover')) throw new Error('route menu focus missing');
    key('Escape'); await w(100);
    if (document.activeElement !== options) throw new Error('route menu lost return focus');
  } finally { window.openai.callTool = originalTool; }
  const input = pane.querySelector('.send-box textarea');
  if (!input) throw new Error('composer unavailable');
  input.value = '未送信の下書き';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const feed = pane.querySelector('.feed');
  feed.scrollTop = 0;
  const before = feed.scrollTop;
  pane.querySelector('[data-side-tab="details"]').click();
  pane.querySelector('[data-side-tab="details"]').click();
  await w(100);
  if (feed.scrollTop !== before) throw new Error('details changed reading position');
  document.querySelector('.irow[data-card-id="codex:t1"]').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  await w(400);
  document.querySelector('.pane-close').click();
  await w(400);
  const restored = document.querySelector('.pane[data-kind="session"] .send-box textarea');
  if (restored?.value !== '未送信の下書き') throw new Error('draft lost when returning to timeline');
  restored.value = '';
  restored.dispatchEvent(new Event('input', { bubbles: true }));
});
await step('timeline exchanges keyboard', async () => {
  document.querySelector('.irow[data-card-id="codex:t1"]').focus();
  key('M', { shiftKey: true }); await w(500);
  if (!document.querySelector('.exchange-popover')) throw new Error('timeline Shift+M did not open popup');
  key('Escape');
  if (!document.querySelector('#paneLayer').classList.contains('docked')) throw new Error('Esc closed the docked card');
});
await step('restore standalone fictional Claude session', async () => {
  const taskId = fixtureQuestionTaskId;
  if(!taskId)throw new Error('fictional linked task ID missing');
  await fetch('/rpc', { method: 'POST', body: JSON.stringify({ name: 'canban_unlink_session', arguments: { taskId, sessionId: 'claude:c2' } }) });
  key('r'); await w(700);
});
await step('observed gantt', async () => {
  key('i'); await w(500);
  const row = document.querySelector('.gantt-row');
  if (!row || document.querySelector('.gantt-sidebar')) throw new Error('gantt missing or fixed WBS remains');
  row.click(); await w(400);
  if (!document.querySelector('#paneLayer.docked')) throw new Error('gantt card not docked');
  row.focus(); row.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true})); await w(200);
  key('Escape'); await w(200);
  if (!document.querySelector('#paneLayer.docked') || !document.activeElement.matches('.gantt-row')) throw new Error('gantt Enter/Esc lost selected row');
  for (const bar of document.querySelectorAll('.gantt-bar-item')) if (Number(bar.dataset.observedEnd)>Date.now()) throw new Error('gantt invented future activity');
});
await step('board', () => key('i'), 800);
await step('session', () => document.querySelector('.card.face:not(.task)').click(), 3000);
await step('relationship card views, cycles, history and drafts', async () => {
  const rootCard = document.querySelector('.card[data-card-id="codex:t1"]');
  rootCard.click();
  for(let i=0;i<40&&!document.querySelector('.pane[data-card-id="codex:t1"] .exchange-touchpoint');i++) await w(100);
  const root = document.querySelector('.pane[data-card-id="codex:t1"]');
  if(!root.querySelector('.th-meta .exchange-pill')) throw new Error('detail message entry missing');
  if([...root.querySelectorAll('.fi-user .fi-content')].some(el=>el.textContent.includes('<codex_delegation>'))) throw new Error('delivery metadata leaked into conversation');
  if([...root.querySelectorAll('.fi-user .fi-content')].some(el=>el.textContent==='メッセージ s1')) throw new Error('delivery repeated outside the contact');
  const input = root.querySelector('.send-box textarea');
  input.value = '循環しても残る下書き'; input.dispatchEvent(new Event('input', {bubbles:true}));
  root.querySelector('.feed').scrollTop = 0;
  const received = [...root.querySelectorAll('.exchange-touchpoint')].find(el => el.textContent.includes('メッセージ s1'))?.querySelector('button');
  if (!received || received.disabled) throw new Error('available incoming touchpoint missing');
  received.click();
  for(let i=0;i<40&&!document.querySelector('.pane[data-card-id="codex:t2"] .exchange-touchpoint');i++) await w(100);
  const first = [...document.querySelectorAll('.pane-row > .pane')].map(el=>el.dataset.cardId);
  if (first.join() !== 'codex:t2,codex:t1') throw new Error('incoming peer did not open left: '+first);
  for (const view of ['spread', 'center', 'stack']) {
    const button = document.querySelector('[data-exchange-view="'+view+'"]:is(button)');
    button.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true})); button.click();
    if(document.querySelector('#paneLayer').hidden) throw new Error('view control closed the layer');
    if(document.querySelector('#paneLayer').dataset.exchangeView!==view) throw new Error('view did not change');
  }
  const peek = document.querySelector('.exchange-stack-peek');
  if (peek) {
    peek.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true})); peek.click(); await w(100);
    if(document.querySelector('#paneLayer').hidden) throw new Error('stack peek closed the layer');
    document.querySelector('[aria-label="前に見ていたカードへ戻る"]').click(); await w(100);
  }
  for(let i=0;i<8;i++) {
    const active = document.querySelector('.pane[data-trail-active="true"]');
    const next = active.querySelector('.exchange-touchpoint-peer:not(:disabled)');
    if(!next) throw new Error('cycle touchpoint unavailable');
    const sent = next.closest('.exchange-touchpoint').classList.contains('is-sent');
    const sourceId = active.dataset.cardId;
    next.click(); await w(100);
    const shown = [...document.querySelectorAll('.pane-row > .pane')].map(el=>el.dataset.cardId);
    const peerId = document.querySelector('.pane[data-trail-active="true"]').dataset.cardId;
    if ((shown.indexOf(peerId) > shown.indexOf(sourceId)) !== sent) throw new Error('event direction did not match side');
  }
  if(document.querySelectorAll('.exchange-trail-path button').length!==10) throw new Error('cycle added unexpected visits');
  if(document.querySelectorAll('.pane-row > .pane').length!==2) throw new Error('revisit duplicated feed DOM');
  if(root.querySelector('.send-box textarea').value!=='循環しても残る下書き') throw new Error('cycle lost draft');
  const before = document.querySelector('.exchange-trail-path [aria-current="step"]').dataset.exchangeVisit;
  document.querySelector('.pane[data-trail-active="true"]').focus(); key('Escape'); await w(100);
  if(document.querySelector('.exchange-trail-path [aria-current="step"]').dataset.exchangeVisit===before) throw new Error('Esc did not return one visit');
  document.querySelector('[aria-label="次に見ていたカードへ進む"]').click(); await w(100);
  if(document.querySelector('.exchange-trail-path [aria-current="step"]').dataset.exchangeVisit!==before) throw new Error('forward did not restore visit');
  document.querySelector('.exchange-trail-path button[data-exchange-visit="v0"]').click(); await w(100);
  if(root.querySelector('.send-box textarea').value!=='循環しても残る下書き') throw new Error('origin lost draft');
  if(root.querySelector('.feed').scrollTop !== 0) throw new Error('origin lost reading position');
  const mode = root.dataset.mode;
  key('2',{shiftKey:true,code:'Digit2'});
  if(root.dataset.mode!==mode || document.querySelector('#paneLayer').dataset.exchangeView!=='center') throw new Error('view shortcut also changed conversation mode');
  input.value=''; input.dispatchEvent(new Event('input',{bubbles:true}));
  root.querySelector('.pane-close').click();
  rootCard.click(); await w(500);
});
await step('details', () => key('d'));
await step('changes', () => key('f'), 1200);
await step('esc', () => key('Escape'), 600);
await step('analytics', () => key('a'), 2000);
await step('analytics off', () => key('a'));
await step('usage', () => key('u'), 1500);
await step('usage off', () => key('u'));
await step('Claude Desktop account selection owns its current-account explanation', async () => {
  document.querySelector('.pane-close')?.click();
  const tool=window.openai.callTool;
  window.openai.callTool=async(name,args)=>{
    const response=await tool(name,args);
    if(name==='canban_get_session'&&args.cardId==='claude:c2'){
      const detail=response.structuredContent||response.result;
      if(!detail?.launch?.desktop)throw new Error('Desktop launch fixture missing');
      detail.launch.desktop.note='fixture: outdated account mismatch';
      detail.launch.desktop.accountMismatch={session:'claude:a',active:'claude:old'};
    }
    return response;
  };
  try{
    document.querySelector('[data-card-id="claude:c2"]').click();
    for(let i=0;i<40&&!document.querySelector('.th-tool[data-side-tab="details"]');i++)await w(100);
    const details=document.querySelector('.th-tool[data-side-tab="details"]');if(details?.getAttribute('aria-pressed')!=='true')details?.click();
    for(let i=0;i<40&&!document.querySelector('.desktop-resume-control');i++)await w(100);
    const pane=document.querySelector('.desktop-resume-control')?.closest('.pane');
    if(!pane)throw new Error('managed Desktop account control missing');
    if(pane.textContent.includes('fixture: outdated account mismatch'))throw new Error('legacy account warning overrides the selected Desktop account');
  }finally{window.openai.callTool=tool;document.querySelector('.pane-close')?.click();}
});
await step('a saved new Desktop start restores its prompt and image before cancellation', async () => {
  document.querySelector('dialog[open]')?.close();
  document.querySelector('#quickTaskBtn').click();
  document.querySelector('[data-create-mode="session"]')?.click();
  const previous=document.querySelector('.session-prompt');previous.value='';previous.dispatchEvent(new Event('input',{bubbles:true}));
  document.querySelector('dialog[open]').close();
  const original=window.openai.callTool;
  const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jK1cAAAAASUVORK5CYII=';
  const bytes=Uint8Array.from(atob(data),c=>c.charCodeAt(0));
  const sha=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(x=>x.toString(16).padStart(2,'0')).join('');
  let cancelled=null;
  const result={clientRequestId:'recover-new',agent:'claude',account:'claude:restore-b',state:'waiting-for-quit',imageIds:['recover-image']};
  window.openai.callTool=async(name,args)=>{
    if(name==='canban_desktop_accounts')return {result:{accountSwitch:false,activeAccount:'claude:restore-a',profiles:[{account:'claude:restore-a',active:true}],pendingLaunches:cancelled?[]:[result]}};
    if(name==='canban_get_desktop_launch_draft')return {result:{input:{clientRequestId:'recover-new',agent:'claude',route:'desktop',account:'claude:restore-b',cwd:'/work',hostId:'local',prompt:'保存した依頼の本文',imageIds:['recover-image']},result}};
    if(name==='canban_read_prompt_image')return {result:{id:'recover-image',offset:0,data,size:bytes.length,sha256:sha,mime:'image/png',name:'sample.png',nextOffset:bytes.length,complete:true}};
    if(name==='canban_cancel_start_session'){cancelled=args.clientRequestId;return {result:{state:'cancelled'}};}
    return original(name,args);
  };
  try {
    document.querySelector('#accountsBtn').click();
    for(let i=0;i<40&&![...document.querySelectorAll('.desktop-pending-launch button')].some(b=>b.textContent.includes('依頼と画像を戻す'));i++)await w(100);
    [...document.querySelectorAll('.desktop-pending-launch button')].find(b=>b.textContent.includes('依頼と画像を戻す')).click();
    for(let i=0;i<40&&document.querySelector('.session-prompt')?.value!=='保存した依頼の本文';i++)await w(100);
    const input=document.querySelector('.session-prompt');if(input.value!=='保存した依頼の本文'||!input.readOnly)throw new Error('saved prompt not restored and locked');
    for(let i=0;i<40&&!document.querySelector('.prompt-image img');i++)await w(100);
    if(!document.querySelector('.prompt-image img'))throw new Error('saved image IDs were not restored');
    [...document.querySelectorAll('.task-quick-feedback button')].find(b=>b.textContent==='開始待機を取り消す').click();
    for(let i=0;i<40&&!cancelled;i++)await w(100);
    if(cancelled!=='recover-new')throw new Error('cancel did not keep saved request ID');
    document.querySelector('dialog[open]').close();
  } finally {window.openai.callTool=original;}
});
await step('search archived work outside the board without changing filters', async () => {
  document.querySelector('#viewSwitch [aria-label="ボード"]').click();
  document.querySelector('.pane-close')?.click(); await w(250);
  const filters=localStorage.getItem('sk:filters');
  const searchArchive=async()=>{
    key('k',{metaKey:true});await w(100);
    const input=document.querySelector('.popover.palette .picker-input');
    if(!input)throw new Error('palette input missing');
    input.value='調査';input.dispatchEvent(new Event('input',{bubbles:true}));
    let outside;
    for(let i=0;i<50;i++){outside=[...document.querySelectorAll('.popover.palette .picker-row')].find(row=>row.textContent.includes('アーカイブ済み')&&row.textContent.includes('調査'));if(outside)break;await w(100);}
    if(!outside)throw new Error('archived session not found outside board');
    if(!outside.classList.contains('active'))throw new Error('late card result did not replace the untouched label default');
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    for(let i=0;i<50&&!document.querySelector('.pane[data-card-id="codex:t3"] .th-conv');i++)await w(100);
    const pane=document.querySelector('.pane[data-card-id="codex:t3"]');
    if(!pane?.querySelector('.th-conv'))throw new Error('outside session not opened with Enter');
    if(localStorage.getItem('sk:filters')!==filters)throw new Error('default Enter changed a filter instead of opening a card');
    return pane;
  };
  const archive=await searchArchive();archive.focus();key('Escape');await w(150);
  if(!document.querySelector('#paneLayer').hidden)throw new Error('outside search with no source card did not close back to its board');
  document.querySelector('#viewSwitch [aria-label="時間軸"]').click();await w(300);
  const sourceRow=document.querySelector('.irow[data-card-id="claude:c2"]');
  if(!sourceRow)throw new Error('source timeline row missing');sourceRow.click();
  for(let i=0;i<50;i++){const content=document.querySelector('.pane[data-card-id="claude:c2"] .feed');if(content?.querySelector('.fi-user')&&content.scrollHeight-content.clientHeight>400)break;await w(100);}
  const sourcePane=document.querySelector('.pane[data-card-id="claude:c2"]'),draft=sourcePane.querySelector('.send-box textarea');
  draft.value='参照前の未送信下書き';draft.dispatchEvent(new Event('input',{bubbles:true}));draft.focus();draft.setSelectionRange(2,8);await w(80);
  const feed=sourcePane.querySelector('.feed');
  feed.scrollTop=Math.min(400,feed.scrollHeight-feed.clientHeight);
  const reading=feed.scrollTop,board=document.querySelector('#board'),list=document.querySelector('.inbox-list');
  if(reading<=0)throw new Error('long conversation did not create a meaningful reading position');
  const left=board.scrollLeft,top=list.scrollTop;
  const outside=await searchArchive();outside.focus();key('Escape');await w(200);
  const restored=document.querySelector('.pane[data-card-id="claude:c2"]'),input=restored?.querySelector('.send-box textarea');
  if(!restored)throw new Error('Escape did not restore the original card');
  if(document.querySelector('.irow[aria-selected="true"]')?.dataset.cardId!=='claude:c2')throw new Error('Escape did not restore the timeline selection');
  if(input.value!=='参照前の未送信下書き'||input.selectionStart!==2||input.selectionEnd!==8||document.activeElement!==input)throw new Error('outside search lost draft, caret or focus');
  if(Math.abs(restored.querySelector('.feed').scrollTop-reading)>1)throw new Error('outside search lost the reading position');
  if(board.scrollLeft!==left||list.scrollTop!==top||localStorage.getItem('sk:filters')!==filters)throw new Error('outside search changed board scope or scroll');
  input.value='';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.pane-close')?.click();
});
await step('task handoff keyboard quote and report keep the draft without launching an agent', async () => {
  document.querySelector('.pane-close')?.click();
  document.querySelector('#viewSwitch [aria-label="ボード"]').click();await w(200);
  const original=window.openai.callTool;let sends=0;
  const created=await original('canban_create_task',{title:'引継ぎの架空検証',description:'複数の会話を読み、次の仕事を引き継ぐ'});
  const taskId=(created.structuredContent||created.result||created).cardId;
  await original('canban_append_task_note',{taskId,text:'最初の架空報告A',nextAction:'古い提案Aを確認する',expectedRevision:0,clientRequestId:'smoke-initial-proposal'});
  document.querySelector('#refresh').click();
  for(let i=0;i<50&&!document.querySelector('.card[data-card-id="'+taskId+'"]');i++)await w(100);
  document.querySelector('.card[data-card-id="'+taskId+'"]').click();
  for(let i=0;i<50&&!document.querySelector('.pane[data-card-id="'+taskId+'"] [data-sec="send"] textarea');i++)await w(100);
  const pane=document.querySelector('.pane[data-card-id="'+taskId+'"]');
  let input=pane.querySelector('[data-sec="send"] textarea');
  window.openai.callTool=async(name,args)=>{
    if(['canban_dispatch','canban_start_session'].includes(name)){sends++;throw new Error('fixture forbids agent launch');}
    return original(name,args);
  };
  try {
    for(let i=0;i<50&&!pane.querySelector('[data-sec="handoff"] button.btn:not([disabled])');i++)await w(100);
    if(pane.querySelector('[data-sec="handoff"]').textContent.includes('null'))throw new Error('handoff exposed a raw null value');
    input=pane.querySelector('[data-sec="send"] textarea');
    input.value='手動で書いた未送信の下書き';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();
    key('H',{altKey:true,shiftKey:true,code:'KeyH'});await w(100);
    if(!input.value.startsWith('手動で書いた未送信の下書き')||input.value==='手動で書いた未送信の下書き')throw new Error('handoff quote replaced draft or did not append: '+document.querySelector('.toast')?.textContent);
    if(!input.value.includes('古い提案Aを確認する'))throw new Error('initial proposal A was not quoted');
    const quoted=input.value;key('N',{altKey:true,shiftKey:true,code:'KeyN'});
    for(let i=0;i<50&&!pane.querySelector('[data-sec="handoff"]')?.textContent.includes('報告を保存しました');i++)await w(100);
    const response=await original('canban_get_task',{taskId}),data=response.structuredContent||response.result||response;
    if(!(data.task||data.result?.task)?.notes?.some(note=>note.text===quoted))throw new Error('report was not read back from fictional task API');
    if(input.value!==quoted||sends!==0)throw new Error('report cleared draft or launched agent');
    const observed=data.task||data.result?.task;
    const draft='別クライアントの更新中も入力する下書き';
    input.value=draft;input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();input.setSelectionRange(3,8);
    const external=await fetch('/rpc',{method:'POST',body:JSON.stringify({name:'canban_append_task_note',arguments:{taskId,text:'別クライアントの架空報告B',nextAction:'新しい提案Bを検証する',expectedRevision:observed.revision,clientRequestId:'smoke-external-proposal'}})}).then(r=>r.json());
    if(external.error||external.result?.isError)throw new Error('external fixture report failed');
    document.querySelector('#refresh').click();
    for(let i=0;i<50;i++){
      const section=pane.querySelector('[data-sec="handoff"]');
      if(section?.textContent.includes('新しい提案Bを検証する')&&section.textContent.includes('別クライアントの架空報告B'))break;
      await w(100);
    }
    const section=pane.querySelector('[data-sec="handoff"]');
    const next=[...section.querySelectorAll('strong')].find(node=>node.textContent==='次の行動（提案）')?.parentElement;
    if(!next?.textContent.includes('新しい提案Bを検証する')||next.textContent.includes('古い提案Aを確認する'))throw new Error('open handoff did not follow external report revision');
    const kept=pane.querySelector('[data-sec="send"] textarea');
    if(kept!==input||kept.value!==draft||kept.selectionStart!==3||kept.selectionEnd!==8||document.activeElement!==kept)throw new Error('board refresh lost the handoff draft, caret or focus');
    key('H',{altKey:true,shiftKey:true,code:'KeyH'});await w(100);
    if(!kept.value.startsWith(draft)||!kept.value.includes('新しい提案Bを検証する')||kept.value.includes('古い提案Aを確認する')||sends!==0)throw new Error('handoff quote used stale proposal A or launched an agent');
  }finally{window.openai.callTool=original;document.querySelector('.pane-close')?.click();}
});
await step('failed detail retry preserves real composer draft, caret and reading position without sending', async () => {
  document.querySelector('.pane-close')?.click();
  document.querySelector('#viewSwitch [aria-label="ボード"]').click();await w(200);
  const original=window.openai.callTool;
  const detail=await original('canban_get_session',{cardId:'claude:retry-detail',messages:80});
  document.querySelector('.pane-close')?.click();await w(100);
  window.__canbanSmokeForgetPane('claude:retry-detail');
  let attempts=0,sends=0;
  window.openai.callTool=async(name,args)=>{
    if(name==='canban_dispatch'||name==='canban_send_prompt'||name==='canban_enqueue_prompt'){sends++;throw new Error('fixture forbids sending');}
    if(name==='canban_get_session'&&args.cardId==='claude:retry-detail'){
      attempts++;if(attempts===1)throw new Error('fixture tools/call failed');
      return detail;
    }
    return original(name,args);
  };
  try {
    document.querySelector('.card[data-card-id="claude:retry-detail"]').click();
    for(let i=0;i<50&&!document.querySelector('.pane[data-card-id="claude:retry-detail"] .conv-failed');i++)await w(100);
    const pane={el:document.querySelector('.pane[data-card-id="claude:retry-detail"]')};
    if(!pane?.el?.querySelector('.conv-failed'))throw new Error('real loadSession did not display detail failure; attempts='+attempts+'; panes='+document.querySelectorAll('.pane').length+'; ids='+[...document.querySelectorAll('.pane')].map(p=>p.dataset.cardId)+'; body='+document.querySelector('.pane')?.textContent.slice(-750)+'; toast='+document.querySelector('.toast')?.textContent);
    const input=pane.el.querySelector('.send-box textarea');
    if(!input)throw new Error('failure removed pending composer');
    if(pane.el.querySelector('.send-section').dataset.sessionLoad!=='failed')throw new Error('permission remained loading after failure');
    if(!pane.el.querySelector('.send-round')?.disabled)throw new Error('failed permission enabled sending');
    input.value='失敗後も保持する未送信の下書き';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();input.setSelectionRange(2,7);
    const board=document.querySelector('#board'),left=board.scrollLeft;
    pane.el.querySelector('.conv-failed button').click();
    for(let i=0;i<50&&pane.el.querySelector('.conv-failed, [data-session-load]');i++)await w(100);
    let restored=pane.el.querySelector('.send-box textarea');
    if(!pane.el.querySelector('.feed')||pane.el.querySelector('.conv-failed'))throw new Error('retry did not render actual session detail');
    if(restored?.value!==input.value||restored.selectionStart!==2||restored.selectionEnd!==7||document.activeElement!==restored)throw new Error('retry lost draft, caret or focus');
    if(!pane.el.querySelector('.perm-chip')||pane.el.querySelector('[data-session-load]'))throw new Error('retry did not replace pending permission with detail permission');
    const feed=pane.el.querySelector('.feed');
    feed.scrollTop=Math.min(350,feed.scrollHeight-feed.clientHeight);const reading=feed.scrollTop;
    if(reading<=0)throw new Error('fixture conversation did not produce a reading position');
    pane.el.focus({preventScroll:true});key('r');
    for(let i=0;i<50&&attempts<3;i++)await w(100);await w(100);
    restored=pane.el.querySelector('.send-box textarea');
    if(restored.value!==input.value||restored.selectionStart!==2||restored.selectionEnd!==7)throw new Error('detail refresh lost draft or caret');
    if(Math.abs(pane.el.querySelector('.feed').scrollTop-reading)>1||board.scrollLeft!==left)throw new Error('detail refresh moved conversation or board scroll');
    if(sends!==0||attempts<3)throw new Error('unexpected send or retry path bypass');
    restored.value='';restored.dispatchEvent(new Event('input',{bubbles:true}));
  } finally {window.openai.callTool=original;document.querySelector('.pane-close')?.click();}
});
await step('minimal secondary chrome keeps conversation space', async () => {
  if(document.body.dataset.auxiliaryMode!=='minimal')document.querySelector('#auxiliaryBtn').click();
  if(document.querySelector('#ribbon').getBoundingClientRect().height!==0)throw new Error('minimal ribbon still reserves space');
});
await step('headerless workspace, legacy shape, original prompt and live latest', async()=>{
  const api=window.__canbanSmokeWorkspace;api.shape('workspace');document.activeElement?.blur();
  await api.open('claude:c2',{dock:false});await w(250);
  const pane=document.querySelector('.pane[data-card-id="claude:c2"]'),feed=pane.querySelector('.feed'),input=pane.querySelector('.th-dock textarea');
  if(pane.dataset.shape!=='workspace'||pane.querySelector(':scope > .th-head'))throw new Error('header still above conversation');
  if(document.querySelector('.topbar').getBoundingClientRect().height>40)throw new Error('app bar is not compact');
  for(const b of pane.querySelectorAll('.th-tool[aria-pressed="true"]'))b.click();
  input.value='新ビューで保持する下書き';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();input.setSelectionRange(3,7);feed.scrollTop=120;
  const firstVisible=()=>[...feed.children].find(e=>e.getBoundingClientRect().bottom>feed.getBoundingClientRect().top);
  const anchor=firstVisible(),offset=anchor.getBoundingClientRect().top-feed.getBoundingClientRect().top;
  api.shape('card');await w(100);
  if(pane.querySelector(':scope > .th-head')==null)throw new Error('legacy header unavailable');
  const legacyHeight=feed.getBoundingClientRect().height;
  api.shape('workspace');await w(100);
  if(pane.querySelector('.th-dock textarea')!==input||input.value!=='新ビューで保持する下書き'||input.selectionStart!==3||input.selectionEnd!==7||document.activeElement!==input)throw new Error('view switch replaced draft or caret');
  if(Math.abs(anchor.getBoundingClientRect().top-feed.getBoundingClientRect().top-offset)>2)throw new Error('view switch lost reading anchor');
  if(feed.getBoundingClientRect().height<=legacyHeight)throw new Error('workspace did not recover header height');
  const original=window.openai.callTool;let originCalls=0;
  window.openai.callTool=async(name,args)=>{if(name==='canban_get_session'&&args.includeOrigin){originCalls++;if(originCalls===1)throw new Error('架空の起点取得エラー');}return original(name,args);};
  try{
    const top=feed.scrollTop;await api.origin();if(feed.scrollTop!==top||input.value!=='新ビューで保持する下書き')throw new Error('failed origin moved reading/draft');
    if(!pane.querySelector('.ws-context').textContent.includes('架空の起点取得エラー'))throw new Error('origin failure absent');
    await api.origin();
    if(originCalls!==2||!pane.querySelector('.ws-origin-message .raw')?.textContent.includes('README を直して'))throw new Error('tail message mistaken for original prompt: calls='+originCalls+'; origin='+pane.querySelector('.ws-origin-message .raw')?.textContent?.slice(0,100)+'; context='+pane.querySelector('.ws-context')?.textContent.slice(-350));
    if(!pane.querySelector('.ws-origin-gap')?.textContent.includes('中間の全発言'))throw new Error('history gap hidden');
  }finally{window.openai.callTool=original;}
  feed.scrollTop=120;input.focus();input.setSelectionRange(3,7);const top=feed.scrollTop;
  api.live('架空の最新返答。根拠を確認して報告しました。');await w(100);
  if(!pane.querySelectorAll('.ws-excerpt')[1]?.textContent.includes('架空の最新返答'))throw new Error('latest context stale');
  if(Math.abs(feed.scrollTop-top)>1||input.selectionStart!==3||document.activeElement!==input)throw new Error('live latest moved reading/draft');
  input.blur();pane.focus();key('e');await w(100);
  if(feed.scrollHeight-feed.scrollTop-feed.clientHeight>3)throw new Error('latest key missed tail');
  pane.focus();key('w');await w(50);if(pane.dataset.shape!=='card')throw new Error('shape key failed');pane.focus();key('w');await w(50);
  window.__canbanWorkspaceMeasured={legacyHeight,workspaceHeight:feed.getBoundingClientRect().height,headerHeight:document.querySelector('.topbar').getBoundingClientRect().height,originCalls,anchorDelta:anchor.isConnected?anchor.getBoundingClientRect().top-feed.getBoundingClientRect().top-offset:null};
});
await step('workspace hidden linked conversation retains its reading position', async()=>{
  const api=window.__canbanSmokeWorkspace;api.clear();api.shape('workspace');
  const rpc=async(name,args)=>(await(await fetch('/rpc',{method:'POST',body:JSON.stringify({name,arguments:args})})).json()).result.structuredContent;
  await rpc('canban_create_task',{title:'新しい2列の往復検証',description:'起点と末尾を読み、途中の会話位置と下書きを保つ。'});
  const board=await rpc('canban_get_board',{days:0});const task=board.lists.flatMap(l=>l.cards).find(c=>c.title==='新しい2列の往復検証');
  await rpc('canban_link_session',{taskId:task.id,sessionId:'claude:c2'});
  await api.open(task.id,{dock:false});
  const taskPane=document.querySelector('.pane[data-kind="task"]'),taskBody=taskPane.querySelector('.th-task');taskBody.scrollTop=taskBody.scrollHeight;taskPane.focus();key('s');await w(50);if(taskBody.scrollTop>4)throw new Error('task purpose key did not reach description');taskPane.focus();key('e');await w(50);if(document.activeElement!==taskPane.querySelector('.th-task > [data-sec="handoff"]'))throw new Error('task report key missed handoff');
  const titleInput=document.querySelector('.pane[data-kind="task"] .th-title .title-input');if(titleInput){titleInput.focus();titleInput.setSelectionRange(1,4);api.shape('card');api.shape('workspace');if(document.activeElement!==titleInput||titleInput.selectionStart!==1||titleInput.selectionEnd!==4)throw new Error('title focus lost on view switch');}
  await api.pair(task.id,'claude:c2');await w(150);
  const child=document.querySelector('.pane[data-card-id="claude:c2"]'),feed=child.querySelector('.feed'),input=child.querySelector('.th-dock textarea');
  input.value='非表示中も保つ下書き';input.dispatchEvent(new Event('input',{bubbles:true}));input.setSelectionRange(2,5);feed.scrollTop=180;
  const anchor=[...feed.children].find(e=>e.getBoundingClientRect().bottom>feed.getBoundingClientRect().top),offset=anchor.getBoundingClientRect().top-feed.getBoundingClientRect().top;
  child.focus();key('[');await w(100);if(!child.hidden)throw new Error('linked conversation not hidden');
  api.live('非表示中に追加された架空の返答','claude:c2');api.shape('card');await w(100);
  if(child.hidden||Math.abs(anchor.getBoundingClientRect().top-feed.getBoundingClientRect().top-offset)>2)throw new Error('hidden reading lost on legacy switch');
  if(input.value!=='非表示中も保つ下書き'||input.selectionStart!==2||input.selectionEnd!==5)throw new Error('hidden draft lost');
  api.shape('workspace');document.querySelector('.pane[data-kind="task"]').focus();key(']');await w(100);
  if(child.hidden||Math.abs(anchor.getBoundingClientRect().top-feed.getBoundingClientRect().top-offset)>2)throw new Error('hidden reading lost on peer return');
  child.focus();key('y');await w(50);child.focus();key('q');await w(50);
  if(child.querySelector('.th-timeline:not([hidden])'))throw new Error('context and steps became three columns');
  api.clear();
});
await step('manual work import', async () => {
  document.querySelector('#workImportBtn').click();
  const denied = await fetch('/rpc', {method:'POST',body:JSON.stringify({
    name:'canban_import_board_work',arguments:{workspace:'demo',groups:[{agent:'Dots',text:'進行中\\n- 未確認'}]}
  })}).then(r=>r.json());
  if (!denied.result?.isError) throw new Error('missing UI authorization');
  const d = document.querySelector('.work-import');
  const [close, preview, apply] = d.querySelectorAll('.task-quick-actions button');
  const status = d.querySelector('[role=status]');
  const waitUntil = async fn => {
    for (let i=0;i<100;i++) { if(fn()) return; await w(50); }
    throw new Error('import timed out: ' + status.textContent);
  };
  const edit = (el, value) => {
    el.value = value;
    el.dispatchEvent(new Event('input', {bubbles: true}));
  };
  const text = d.querySelector('textarea');
  edit(text, 'private-marker');
  preview.click();
  await waitUntil(() => !preview.disabled);
  if (!apply.disabled || status.textContent.includes('private-marker')) throw new Error('unsafe error');
  edit(text, '進行中\\n- [a] <img src=x>');
  d.querySelector('.creation-body > button').click();
  edit(d.querySelectorAll('section')[1].querySelector('input'), 'Dots');
  edit(d.querySelector('input[type=datetime-local]'), '2020-01-01T12:30');
  edit(d.querySelectorAll('textarea')[1], '次に行う\\n- [b] サンプル');
  preview.click();
  await waitUntil(() => !apply.disabled);
  if (d.querySelector('img') || d.querySelectorAll('article').length !== 2) throw new Error('unsafe preview');
  edit(text, '進行中\\n- [a] デモ');
  if (!apply.disabled || d.querySelector('article')) throw new Error('stale preview');
  preview.click();
  await waitUntil(() => !apply.disabled);
  await fetch('/rpc', { method: 'POST', body: JSON.stringify({ name: 'canban_create_task', arguments: {title:'サンプル'} }) });
  apply.click();
  await waitUntil(() => !preview.disabled);
  if (!apply.disabled || !status.textContent.includes('再度')) throw new Error('stale board');
  preview.click();
  await waitUntil(() => !apply.disabled);
  if (!d.textContent.includes('曖昧な一致')) throw new Error('expected ambiguity');
  const choice = d.querySelector('select');
  if (!choice || !d.textContent.includes('古い') || !d.textContent.includes('観測日時不明')) throw new Error('missing observation');
  choice.value = choice.options[2].value;
  choice.dispatchEvent(new Event('change', {bubbles:true}));
  if (!apply.disabled) throw new Error('resolution reused old preview');
  preview.click();
  await waitUntil(() => !apply.disabled);
  if (!d.textContent.includes('手動編集を保持')) throw new Error('missing preservation');
  apply.click();
  await waitUntil(() => status.textContent.includes('新規 1 件 ／ 更新 1 件'));
  close.click();
  await waitUntil(() => [...document.querySelectorAll('.work-observation')].some(el => el.textContent.includes('Skydive · 貼り付け · 古い')));
  if (![...document.querySelectorAll('.work-observation')].some(el => el.textContent.includes('Dots · 貼り付け · 観測日時不明 · 申告 次 1'))) throw new Error('unknown source time lost');
});
return { errs, sessionOpened: !!document.querySelector('.th-conv') || true };
`;

test('the board, the ribbon, the time axis and the card layers run without page errors', { timeout: 120000, skip: !fs.existsSync(chromeBin) && 'no Chrome' }, async (t) => {
  const fx = makeFixtures();
  if(process.env.CANBAN_WORKSPACE_SHOTS){const file=path.join(fx.desktopDir,'a','b','local_2.json');const session=JSON.parse(fs.readFileSync(file,'utf8'));session.title='複数のエージェントを横断して仕事の起点と最新の状態を正確に把握するための長い題名';fs.writeFileSync(file,JSON.stringify(session));}
  const longStamp=new Date().toISOString();
  for(let i=0;i<220;i++)fs.appendFileSync(path.join(fx.claudeHome,'projects','-r-web','c2.jsonl'),JSON.stringify({type:i%2?'assistant':'user',timestamp:longStamp,message:{content:[{type:'text',text:'架空の長会話 '+i+'。'+('会話の読む位置と下書きを維持します。'.repeat(12))}]}})+'\n');
  if(process.env.CANBAN_WORKSPACE_SHOTS){
    const file=path.join(fx.claudeHome,'projects','-r-web','c2.jsonl');
    fs.appendFileSync(file,JSON.stringify({type:'user',permissionMode:'bypassPermissions',timestamp:longStamp,message:{content:'架空のツール表示と権限表示の確認。実行や送信はしません。'}})+'\n');
    for(let i=0;i<3;i++)fs.appendFileSync(file,JSON.stringify({type:'assistant',timestamp:longStamp,message:{content:[{type:'tool_use',id:'workspace-read-'+i,name:'Read',input:{file_path:'/fictional/README.md'}}]}})+'\n'+JSON.stringify({type:'user',timestamp:longStamp,message:{content:[{type:'tool_result',tool_use_id:'workspace-read-'+i,content:'架空のREADMEの内容'}]}})+'\n');
    fs.appendFileSync(file,JSON.stringify({type:'assistant',timestamp:longStamp,message:{content:[{type:'text',text:'架空の表示検証です。ツール3件と制限なしの表示を確認してください。'}]}})+'\n');
  }
  fs.appendFileSync(path.join(fx.claudeHome, 'projects', '-r-web', 'c2.jsonl'), JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [{ type: 'tool_use', id: 'fixture-question', name: 'AskUserQuestion', input: { questions: [{ question: '検証方法を選んでください', options: [{ label: '実機' }, { label: '架空データ' }] }] } }] } }) + '\n');
  fs.copyFileSync(path.join(fx.claudeHome,'projects','-r-web','c2.jsonl'),path.join(fx.claudeHome,'projects','-r-web','retry-detail.jsonl'));
  const appDir = path.dirname(fx.desktopDir);
  fs.writeFileSync(path.join(appDir,'config.json'),JSON.stringify({lastKnownAccountUuid:'fixture-account'}));
  fs.writeFileSync(path.join(appDir,'ccd-session-presets.json'),JSON.stringify({byAccount:{'fixture-account':{presets:[{id:'fixture-env',name:'複数フォルダの環境',target:{kind:'local',cwd:'/r/web',additionalFolders:['/r/api']}}]}}}));
  const edgeDb = new DatabaseSync(path.join(fx.codexHome, 'state_5.sqlite'));
  edgeDb.exec("CREATE TABLE thread_spawn_edges (parent_thread_id TEXT, child_thread_id TEXT); INSERT INTO thread_spawn_edges VALUES ('t1','t2')");
  edgeDb.prepare("UPDATE threads SET title='リリースの確認', name='リリースの確認', updated_at_ms=? WHERE id='t1'").run(Date.now() - 120000);
  const peerRollout = path.join(fx.codexHome, 'sessions', 'rollout-peer.jsonl');
  fs.writeFileSync(peerRollout, JSON.stringify({ timestamp: '2026-10-14T01:44:00Z', type: 'event_msg', payload: { type: 'item_completed', item: { type: 'UserMessage', id: 'peer-request', content: [{type:'text',text:'<codex_delegation><source_thread_id>t1</source_thread_id><input>レビューしてください</input></codex_delegation>'}] } } })+'\n');
  edgeDb.prepare("UPDATE threads SET title='検証', name='検証', rollout_path=? WHERE id='t2'").run(peerRollout);
  edgeDb.exec('ALTER TABLE threads ADD COLUMN attached_thread_parent_id TEXT');
  const sideRollout = path.join(fx.codexHome, 'sessions', 'side-chat.jsonl');
  const sideRecord = (type, payload) => JSON.stringify({ timestamp: longStamp, type, payload });
  const sideMessage = (role, text) => sideRecord('response_item', {
    type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }],
  });
  fs.writeFileSync(sideRollout, [
    sideRecord('session_meta', { id: 'side-fixture', attached_thread: true }),
    sideMessage('user', '引き継いだ親の質問'),
    sideMessage('user', 'Side conversation boundary.\n\nEverything before this boundary is inherited history from the parent thread.'),
    sideMessage('user', 'リリース前に、どのブラウザで確認すればよいですか？'),
    sideMessage('assistant', '登録済みのChromeと、隔離したChromeで確認します。'),
  ].join('\n') + '\n');
  edgeDb.prepare("INSERT INTO threads (id, rollout_path, title, updated_at_ms, archived, attached_thread_parent_id) VALUES (?, ?, ?, ?, 0, ?)")
    .run('side-fixture', sideRollout, 'リリースの確認環境', Date.now() - 60000, 't1');
  edgeDb.close();
  for (const [source, id, minute] of [['peer-x', 'x1', 40], ['t2', 's1', 45], ['peer-x', 'x2', 48]]) {
    const envelope = `<codex_delegation><source_thread_id>${source}</source_thread_id><input>メッセージ ${id}</input></codex_delegation>`;
    const item = id === 'x2' ? { type: 'FunctionCallOutput', id, namespace: 'codex_app', name: 'send_message_to_thread', output: envelope }
      : { type: 'UserMessage', id, content: [{ type: 'text', text: envelope }] };
    fs.appendFileSync(fx.rollout, JSON.stringify({ timestamp: `2026-10-14T01:${minute}:00Z`, type: 'event_msg', payload: { type: 'item_completed', item } }) + '\n');
  }
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canban-smoke-'));
  const port = 4700 + Math.floor(Math.random() * 200);
  const host = spawn(process.execPath, ['tests/dev-host.mjs', String(port)], { cwd: root, stdio: 'ignore',
    env: { ...process.env, CANBAN_DATA_DIR: dataDir, CANBAN_CODEX_HOME: fx.codexHome, CANBAN_CLAUDE_HOME: fx.claudeHome, CANBAN_CLAUDE_DESKTOP_DIR: fx.desktopDir,
      ...Object.fromEntries(['ANTIGRAVITY_DIR', 'GEMINI_HOME', 'CURSOR_HOME', 'CURSOR_WORKSPACE_DIR', 'CHATGPT_DIR', 'GROK_HOME']
        .map(key => ['CANBAN_' + key, path.join(fx.root, 'empty')])),
      CANBAN_LAUNCH_DRYRUN: '1', CANBAN_SEARCH_INDEX: '0', CANBAN_BACKGROUND: '0', CANBAN_BROWSER_SMOKE: '1' } });
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'canban-smoke-chrome-'));
  const cdpPort = port + 1000;
  const chrome = spawn(chromeBin, ['--headless=new', ...(process.env.CI ? ['--no-sandbox'] : []), `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profile}`, '--no-first-run', 'about:blank'], { stdio: 'ignore' });
  t.after(() => {
    host.kill(); chrome.kill(); fx.cleanup?.();
    setTimeout(() => { for (const d of [dataDir, profile]) try { fs.rmSync(d, { recursive: true, force: true }); } catch {} }, 300);
  });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(`http://localhost:${port}`)).ok) break; } catch {} await sleep(100); }
  let target;
  for (let i = 0; i < 50 && !target; i++) { await sleep(200); try { target = (await (await fetch(`http://127.0.0.1:${cdpPort}/json`)).json()).find((x) => x.type === 'page'); } catch {} }
  assert.ok(target, 'Chrome started');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => (ws.onopen = r));
  let id = 0; const pending = new Map(); const pageErrors = [];
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const cdp = (method, params = {}) => new Promise((r) => { const i = ++id; pending.set(i, r); ws.send(JSON.stringify({ id: i, method, params })); });
  await cdp('Runtime.enable');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: `http://localhost:${port}/direct` });
  for (let i = 0; i < 80; i++) {
    const r = await cdp('Runtime.evaluate', { expression: '!!document.querySelector(".card.face") && !!document.querySelector("#ribbon .rb-day")', returnByValue: true });
    if (r.result?.result?.value) break;
    await sleep(250);
  }
  const r = await cdp('Runtime.evaluate', { expression: `(async () => { ${WALK} })()`, awaitPromise: true, returnByValue: true });
  assert.equal(r.result?.exceptionDetails, undefined, JSON.stringify(r.result?.exceptionDetails));
  assert.deepEqual(r.result.result.value.errs, []);
  if (process.env.CANBAN_WORKSPACE_SHOTS) await captureWorkspace(cdp,process.env.CANBAN_WORKSPACE_SHOTS);
  if (process.env.CANBAN_READING_SHOTS) {
    const dir=path.resolve(process.env.CANBAN_READING_SHOTS);fs.mkdirSync(dir,{recursive:true});
    const baseline=process.env.CANBAN_READING_BASELINE ? fs.readFileSync(process.env.CANBAN_READING_BASELINE,'utf8') : null;
    const rows=[];
    for (const view of ['board','timeline','gantt']) for (const theme of ['light','dark']) {
      const setup=await cdp('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(async()=>{
        document.activeElement?.blur();document.querySelector('.pane-close')?.click();
        for(let i=0;i<3;i++){
          const current=document.querySelector('.gantt-view')?'gantt':document.querySelector('.inbox')?'timeline':'board';
          if(current===${JSON.stringify(view)})break;
          document.dispatchEvent(new KeyboardEvent('keydown',{key:'i',bubbles:true}));await new Promise(r=>setTimeout(r,150));
        }
        if(document.querySelector('#sideBtn').getAttribute('aria-pressed')==='true')document.querySelector('#sideBtn').click();
        document.documentElement.dataset.theme=${JSON.stringify(theme)};
        const card=document.querySelector('[data-card-id="claude:c2"]');if(!card)throw new Error('reading fixture absent');card.click();
        for(let i=0;i<60&&!document.querySelector('.pane .feed .fi-asst');i++)await new Promise(r=>setTimeout(r,100));
        for(const button of document.querySelectorAll('.pane .th-tool[aria-pressed="true"]'))button.click();
        window.__canbanSmokeReadingGroups();
        await document.fonts.load('16px "Canban Noto Sans JP"','会話を読む');await document.fonts.ready;
        return {fontLoaded:[...document.fonts].some(f=>f.family.includes('Canban Noto Sans JP')&&f.status==='loaded')};
      })()`});
      assert.equal(setup.result.exceptionDetails,undefined,JSON.stringify(setup.result.exceptionDetails));assert.equal(setup.result.result.value.fontLoaded,true);
      const currentCss=await cdp('Runtime.evaluate',{expression:`document.querySelector('style').textContent`,returnByValue:true});
      for(const phase of baseline?['before','after']:['after']){
        const css=phase==='before'?baseline:currentCss.result.result.value;
        await cdp('Runtime.evaluate',{awaitPromise:true,expression:`(async()=>{
          const pane=document.querySelector('.pane'),head=pane.querySelector('.th-head'),meta=pane.querySelector('.th-meta'),title=pane.querySelector('.th-title'),crumb=pane.querySelector('.card-crumb');
          if(${JSON.stringify(phase)}==='before'){head.prepend(crumb);head.after(title);}else{meta.prepend(crumb);head.prepend(title);}
          document.querySelector('style').textContent=${JSON.stringify(css)};document.querySelector('#sideBtn').click();await new Promise(r=>setTimeout(r,100));document.querySelector('#sideBtn').click();await new Promise(r=>setTimeout(r,100));
        })()`});
        const measured=await cdp('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(async()=>{
          await document.fonts.ready;await new Promise(r=>setTimeout(r,300));
          const pane=document.querySelector('.pane'),feed=pane.querySelector('.feed'),input=pane.querySelector('.th-dock textarea');
          if(!feed||!input)throw new Error('reading content missing');
          const f=feed.getBoundingClientRect(),p=pane.getBoundingClientRect();
          input.value='保持する未送信の下書き';input.dispatchEvent(new Event('input',{bubbles:true}));input.focus();input.setSelectionRange(2,5);
          feed.scrollTop=0;const top=feed.scrollTop;
          window.dispatchEvent(new Event('resize'));await new Promise(r=>setTimeout(r,100));
          if(input.value!=='保持する未送信の下書き'||input.selectionStart!==2||input.selectionEnd!==5||document.activeElement!==input)throw new Error('draft/caret/focus lost');
          if(Math.abs(feed.scrollTop-top)>1)throw new Error('reading position moved');
          if(p.right>innerWidth+1||p.bottom>innerHeight+1)throw new Error('card outside viewport');
          if(f.height<250)throw new Error('conversation too short: '+f.height);
          if(${JSON.stringify(phase)}==='after' && document.querySelector('.gantt-view')){const a=document.querySelector('.gantt-calendar-track').getBoundingClientRect(),b=document.querySelector('.gantt-row-track').getBoundingClientRect();if(Math.abs(a.left-b.left)>1||Math.abs(a.right-b.right)>1)throw new Error('Gantt calendar and ranges disagree');}
          input.blur();
          if(${JSON.stringify(phase)}==='after'){
            const crumb=pane.querySelector('.th-meta .card-crumb'),link=document.createElement('button');
            link.className='link-btn';link.textContent='長い親タスクの題名'.repeat(40);crumb.append(link);
            if(crumb.getBoundingClientRect().height>40||crumb.getBoundingClientRect().right>pane.getBoundingClientRect().right)throw new Error('long breadcrumb consumes conversation');
            link.remove();
          }
          window.__canbanSmokeReadingGroups();const group=feed.querySelector('.reading-fixture-group');if(!group)throw new Error('reading group fixture absent');const button=group.querySelector('button');button.click();if(button.getAttribute('aria-expanded')!=='true')throw new Error('tool fold cannot open');button.click();
          return {toolHeadHeight:button.getBoundingClientRect().height,toolCount:feed.querySelectorAll('.reading-fixture-group').length,feedHeight:f.height,paneWidth:p.width,feedWidth:f.width,readingFont:getComputedStyle(feed).fontFamily,fontSize:getComputedStyle(feed).fontSize,scrollDelta:feed.scrollTop-top};
        })()`});
        assert.equal(measured.result.exceptionDetails,undefined,JSON.stringify(measured.result.exceptionDetails));rows.push({view,theme,phase,...measured.result.result.value});
        const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(dir,`${view}-${theme}-${phase}.png`),Buffer.from(shot.result.data,'base64'));
      }
      const taskCheck=await cdp('Runtime.evaluate',{awaitPromise:true,expression:`(async()=>{
        document.querySelector('.pane-close')?.click();
        const card=document.querySelector('#board [data-card-id^="task:"]');if(!card)throw new Error('task absent');card.click();
        for(let i=0;i<40&&!document.querySelector('.pane[data-kind="task"] .th-conv');i++)await new Promise(r=>setTimeout(r,100));
        const task=document.querySelector('.pane[data-kind="task"]');if(!task)throw new Error('task detail absent');
        const input=task.querySelector('.th-conv textarea');if(input&&!getComputedStyle(input).fontFamily.includes('Canban Noto'))throw new Error('task description lacks reading face');
        await document.fonts.ready;await new Promise(r=>setTimeout(r,200));
      })()`});assert.equal(taskCheck.result.exceptionDetails,undefined,JSON.stringify(taskCheck.result.exceptionDetails));
      const taskShot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});fs.writeFileSync(path.join(dir,`${view}-${theme}-task.png`),Buffer.from(taskShot.result.data,'base64'));
    }
    fs.writeFileSync(path.join(dir,'metrics.json'),JSON.stringify({scope:'isolated fictional data,1280x800; baseline CSS and restored header structure with current behavior; sidebar closed using existing b control; not registered Chrome',rows},null,2));
  }
  if (process.env.CANBAN_WORK_SHOTS) {
    const dir=path.resolve(process.env.CANBAN_WORK_SHOTS);fs.mkdirSync(dir,{recursive:true});
    for (const theme of ['light','dark']) {
      const rendered=await cdp('Runtime.evaluate',{expression: `(async()=>{
        document.querySelector('.pane-close')?.click();
        document.documentElement.dataset.theme=${JSON.stringify(theme)};
        document.querySelector('#viewSwitch [aria-label="時間軸"]').click();await new Promise(r=>setTimeout(r,250));
        [...document.querySelectorAll('.irow-work')].find(row=>row.textContent.includes('引継ぎの架空検証')).click();
        for(let i=0;i<50&&!document.querySelector('.pane[data-kind="task"] [data-sec="handoff"]');i++)await new Promise(r=>setTimeout(r,100));
        const pane=document.querySelector('.pane[data-kind="task"]');
        if(!pane?.querySelector('[data-sec="send"] textarea'))throw new Error('task screenshot lacks composer');
        for(let i=0;i<50&&!pane.querySelector('[data-sec="handoff"]').textContent.includes('手動で書いた未送信の下書き');i++)await new Promise(r=>setTimeout(r,100));
        if(pane.querySelector('[data-sec="handoff"]').textContent.includes('null'))throw new Error('screenshot handoff contains raw null');
        return {theme:${JSON.stringify(theme)},viewport:[innerWidth,innerHeight],taskId:pane.dataset.cardId};
      })()`,awaitPromise:true,returnByValue:true});
      assert.equal(rendered.result.exceptionDetails,undefined,JSON.stringify(rendered.result.exceptionDetails));
      const shot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      fs.writeFileSync(path.join(dir,`task-work-${theme}.png`),Buffer.from(shot.result.data,'base64'));
    }
    await cdp('Runtime.evaluate',{expression: `document.querySelector('.pane-close')?.click();document.querySelector('#viewSwitch [aria-label="ボード"]').click()`});
  }
  const openLive = await cdp('Runtime.evaluate', { expression: `(async()=>{document.querySelector('.card[data-card-id="codex:t1"]').click();for(let i=0;i<40&&!document.querySelector('.pane[data-card-id="codex:t1"] .exchange-touchpoint');i++)await new Promise(r=>setTimeout(r,100));return !!document.querySelector('.pane[data-card-id="codex:t1"] .exchange-touchpoint')})()`, awaitPromise:true, returnByValue:true });
  assert.equal(openLive.result?.result?.value,true,'open existing card before live receipt');
  fs.appendFileSync(fx.rollout, JSON.stringify({timestamp:new Date().toISOString(),type:'event_msg',payload:{type:'item_completed',item:{type:'UserMessage',id:'live-receipt',content:[{type:'text',text:'<codex_delegation><source_thread_id>t2</source_thread_id><input>開いたまま届いた結果</input></codex_delegation>'}]}}})+'\n');
  const liveReceipt = await cdp('Runtime.evaluate', { expression: `(async()=>{for(let i=0;i<100;i++){if([...document.querySelectorAll('.pane[data-card-id="codex:t1"] .exchange-touchpoint')].some(el=>el.textContent.includes('開いたまま届いた結果')))return true;await new Promise(r=>setTimeout(r,100));}return false;})()`, awaitPromise:true, returnByValue:true });
  assert.equal(liveReceipt.result?.result?.value,true,'live receipt adds a contact without reopening');
  const closeLive = await cdp('Runtime.evaluate', {expression:`document.querySelector('.pane-close')?.click()`,returnByValue:true});
  assert.equal(closeLive.result?.exceptionDetails,undefined);

  assert.deepEqual(pageErrors.filter((e) => !/ResizeObserver/.test(e)), []);
  if (process.env.CANBAN_UNIFIED_SHOTS) {
    const dir = path.resolve(process.env.CANBAN_UNIFIED_SHOTS);
    fs.mkdirSync(dir, { recursive: true });
    const measurements = [];
    for (const view of ['board', 'timeline']) for (const theme of ['light', 'dark']) {
      const capture = await cdp('Runtime.evaluate', { expression: `(async()=>{
        const w=ms=>new Promise(r=>setTimeout(r,ms));
        document.querySelector('.pane-close')?.click(); await w(200);
        const rpc=async(name,args)=>fetch('/rpc',{method:'POST',body:JSON.stringify({name,arguments:args})}).then(r=>r.json());
        const packet=await rpc('canban_get_board',{days:0});
        const task=packet.result.structuredContent.lists.flatMap(l=>l.cards).find(c=>c.kind==='task');
        await rpc(${JSON.stringify(view === 'timeline' ? 'canban_link_session' : 'canban_unlink_session')},{taskId:task.id,sessionId:'claude:c2'});
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'r',bubbles:true})); await w(600);
        document.querySelector('#viewSwitch [aria-label="'+(${JSON.stringify(view === 'timeline' ? '時間軸' : 'ボード')})+'"]').click();
        document.documentElement.dataset.theme=${JSON.stringify(theme)}; await w(500);
        for(const b of document.querySelectorAll('.fold-head[aria-expanded="false"]'))b.click();
        const row=document.querySelector('#board .card[data-card-id="claude:c2"]');
        if(!row)throw new Error('fictional question card missing');
        const started=performance.now();row.click();
        for(let i=0;i<100&&!document.querySelector('.pane .cx-wait-question:not([hidden])');i++)await w(50);
        const pane=document.querySelector('.pane[data-card-id="claude:c2"]');
        if(!pane?.querySelector('.cx-wait-question:not([hidden])'))throw new Error('question not visible');
        if(${view === 'timeline'}&&document.querySelectorAll('#paneLayer .pane').length!==1)throw new Error('timeline must show only its selected card');
        if(pane.getBoundingClientRect().right>1280)throw new Error('selected card outside viewport');
        const header=pane.querySelector('.th-head'),button=header.querySelector('.resume-main');
        const route=header.querySelector('.continue-options'),rect=route.getBoundingClientRect();
        if(!route.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2)))throw new Error('route selector not reachable by pointer');
        const b=button.getBoundingClientRect(),h=header.getBoundingClientRect();
        if(b.right>h.right+1||b.left<h.left-1||b.bottom>800)throw new Error('continue button clipped');
        return {view:${JSON.stringify(view)},theme:${JSON.stringify(theme)},cardUsableMs:Math.round(performance.now()-started),headerActions:1,questionText:pane.querySelector('.cx-wait-question').textContent};
      })()`, awaitPromise: true, returnByValue: true });
      assert.equal(capture.result.exceptionDetails, undefined, JSON.stringify(capture.result.exceptionDetails));
      measurements.push(capture.result.result.value);
      const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(dir, `${view}-${theme}.png`), Buffer.from(shot.result.data, 'base64'));
    }
    fs.writeFileSync(path.join(dir, 'measurements.json'), JSON.stringify({ viewport: [1280,800], fixture: 'makeFixtures + real unanswered question; no real sends', samples: measurements, baseline: null, limitation: 'No paired baseline timing; timings are observations, not a speedup claim.' }, null, 2));
  }
  if (process.env.CANBAN_SMOKE_SHOTS) {
    const dir = path.resolve(process.env.CANBAN_SMOKE_SHOTS);
    fs.mkdirSync(dir, { recursive: true });
    for (const layout of ['board', 'timeline']) for (const theme of ['light', 'dark']) for (const mode of ['timeline', 'peer']) {
      const capture = await cdp('Runtime.evaluate', { expression: `(async()=>{
        document.querySelector('.exchange-popover .close')?.click();
        if(!document.querySelector('#paneLayer').classList.contains('docked'))document.querySelector('.pane-close')?.click();
        await new Promise(r=>setTimeout(r,200));
        if(!document.querySelector('#paneLayer').hidden&&!document.querySelector('#paneLayer').classList.contains('docked'))throw new Error('sheet still overlays the board');
        if (!!document.querySelector('.inbox') !== ${layout === 'timeline'}) document.dispatchEvent(new KeyboardEvent('keydown',{key:'i',bubbles:true}));
        await new Promise(r=>setTimeout(r,400));
        if(!!document.querySelector('.inbox') !== ${layout === 'timeline'})throw new Error('wrong board view');
        document.documentElement.dataset.theme=${JSON.stringify(theme)};
        for(const b of document.querySelectorAll('.fold-head[aria-expanded="false"]')) b.click();
        const button=document.querySelector('[data-card-id="codex:t1"] .exchange-pill');
        const card=button?.closest('.card'),time=card?.querySelector('.ffoot .ftime');
        if(time&&time.getBoundingClientRect().right>card.getBoundingClientRect().right)throw new Error('card time clipped by exchange badge');
        if(!button)throw new Error('exchange button missing in ${layout}');button.click();
        for(let i=0;i<40&&!document.querySelector('.exchange-event');i++)await new Promise(r=>setTimeout(r,100));
        if(!document.querySelector('.exchange-event'))throw new Error('history not loaded');
        document.querySelector('[data-exchange-mode="${mode}"]').click();
        return true;
      })()`, awaitPromise: true, returnByValue: true });
      assert.equal(capture.result.exceptionDetails, undefined, JSON.stringify(capture.result.exceptionDetails));
      const shot = await cdp('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(dir, `${layout}-${theme}-${mode}.png`), Buffer.from(shot.result.data, 'base64'));
    }
  }
  if (process.env.CANBAN_CREATION_SHOTS) {
    const dir = path.resolve(process.env.CANBAN_CREATION_SHOTS);
    fs.mkdirSync(dir, { recursive: true });
    for (const view of ['board', 'timeline']) for (const theme of ['light', 'dark']) for (const mode of ['task', 'session']) {
      const capture = await cdp('Runtime.evaluate', { expression: `(async()=>{
        document.querySelector('.task-quick-dialog')?.close();
        document.querySelector('.exchange-popover .close')?.click();
        if(!document.querySelector('#paneLayer').hidden && !document.querySelector('#paneLayer').classList.contains('docked')) document.querySelector('.pane-close')?.click();
        if (!!document.querySelector('.inbox') !== ${view === 'timeline'}) document.dispatchEvent(new KeyboardEvent('keydown',{key:'i',bubbles:true}));
        await new Promise(r=>setTimeout(r,400));
        document.documentElement.dataset.theme=${JSON.stringify(theme)};
        document.querySelector('#quickTaskBtn').click();
        document.querySelector('[data-create-mode="${mode}"]').click();
        document.querySelector('.session-new-request:not([hidden])')?.click();
        for (const [selector,value] of ${JSON.stringify(mode === 'task' ? [['.task-title','リリース前の確認'],['.task-description','変更内容を確認して、公開前のチェック項目をまとめる。']] : [['.session-prompt','READMEの構成を確認して、改善点をまとめてください。'],['.session-cwd','/work/canban']])}) {
          const el=document.querySelector(selector); el.value=value; el.dispatchEvent(new Event('input',{bubbles:true}));
        }
        const dialog=document.querySelector('.task-quick-dialog'); dialog.scrollTop=0;
        const rect=dialog.getBoundingClientRect(), action=dialog.querySelector('.btn-primary').getBoundingClientRect();
        if(rect.top<(document.querySelector('.topbar')?.getBoundingClientRect().bottom || 40)-1 || rect.bottom>innerHeight || action.bottom>rect.bottom || dialog.scrollWidth>dialog.clientWidth+1) throw new Error('creation controls overflow at 1280x800: '+JSON.stringify({rect:rect.toJSON(),action:action.toJSON(),scrollWidth:dialog.scrollWidth,clientWidth:dialog.clientWidth}));
        if(!!document.querySelector('.inbox') !== ${view === 'timeline'}) throw new Error('wrong screenshot view');
      })()`, awaitPromise:true, returnByValue:true });
      const shot=await cdp('Page.captureScreenshot',{format:'png'});
      fs.writeFileSync(path.join(dir,`${view}-${theme}-${mode}.png`),Buffer.from(shot.result.data,'base64'));
      assert.equal(capture.result.exceptionDetails, undefined, JSON.stringify(capture.result.exceptionDetails));
    }
  }
  if (process.env.CANBAN_PROMPT_IMAGE_SHOTS) {
    const dir=path.resolve(process.env.CANBAN_PROMPT_IMAGE_SHOTS);fs.mkdirSync(dir,{recursive:true});
    const data=fs.readFileSync(path.join(root,'assets','canban.png')).toString('base64');
    for (const view of ['board','timeline']) for (const theme of ['light','dark']) {
      const capture=await cdp('Runtime.evaluate',{expression:`(async()=>{
        document.querySelector('.task-quick-dialog')?.close();document.querySelector('.exchange-popover .close')?.click();
        if(!document.querySelector('#paneLayer').hidden && !document.querySelector('#paneLayer').classList.contains('docked'))document.querySelector('.pane-close')?.click();
        if(!!document.querySelector('.inbox')!==${view==='timeline'})document.dispatchEvent(new KeyboardEvent('keydown',{key:'i',bubbles:true}));
        await new Promise(r=>setTimeout(r,400));document.documentElement.dataset.theme=${JSON.stringify(theme)};
        document.querySelector('#quickTaskBtn').click();document.querySelector('[data-create-mode="session"]').click();
        document.querySelector('.session-new-request:not([hidden])')?.click();
        let d=document.querySelector('.task-quick-dialog');for(const button of d.querySelectorAll('.prompt-image button'))button.click();
        const input=d.querySelector('.session-prompt');input.value='添付した画面を確認してください。';input.dispatchEvent(new Event('input',{bubbles:true}));
        const bytes=Uint8Array.from(atob(${JSON.stringify(data)}),c=>c.charCodeAt(0)),transfer=new DataTransfer();
        for(let i=0;i<8;i++)transfer.items.add(new File([bytes],'画面'+(i+1)+'.png',{type:'image/png'}));
        const file=d.querySelector('input[type="file"]');file.files=transfer.files;file.dispatchEvent(new Event('change',{bubbles:true}));
        for(let i=0;i<100;i++){d=document.querySelector('.task-quick-dialog');if(d.querySelectorAll('.prompt-image img').length===8 && !d.textContent.includes('添付中'))break;await new Promise(r=>setTimeout(r,100));}
        if(d.querySelectorAll('.prompt-image img').length!==8)throw new Error('8th image preview missing: '+JSON.stringify({count:d.querySelectorAll('.prompt-image img').length,notice:d.querySelector('.prompt-notice')?.textContent,readOnly:d.querySelector('.session-prompt').readOnly,fileDisabled:file.disabled}));
        d.querySelector('.creation-body').scrollTop=d.querySelector('.creation-body').scrollHeight;
        const action=d.querySelector('.task-quick-actions').getBoundingClientRect(),rect=d.getBoundingClientRect();
        if(action.bottom>rect.bottom+1)throw new Error('image composer actions overflow');
      })()`,awaitPromise:true,returnByValue:true});
      assert.equal(capture.result.exceptionDetails,undefined,JSON.stringify(capture.result.exceptionDetails));
      const shot=await cdp('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(dir,`${view}-${theme}-images.png`),Buffer.from(shot.result.data,'base64'));
    }
  }
  if (process.env.CANBAN_DESKTOP_ACCOUNT_SHOTS) {
    const dir = path.resolve(process.env.CANBAN_DESKTOP_ACCOUNT_SHOTS); fs.mkdirSync(dir, { recursive: true });
    const fixture = await cdp('Runtime.evaluate', { expression: `(async()=>{
      const original = window.openai.callTool;
      const response=await original('canban_desktop_accounts',{});
      const payload=response.structuredContent||response.result||response;
      const current=(payload.result||payload).activeAccount||'claude:account-a';
      const profiles=[...new Set([current,'claude:a','claude:account-a'])].map(account=>({account,active:account===current}));
      window.desktopShotView={accountSwitch:true,activeAccount:current,lastAccount:current,profiles,pending:{account:'claude:account-b',active:false}};
      window.openai.callTool = (name,args) => name === 'canban_desktop_accounts'
        ? Promise.resolve({result:window.desktopShotView})
        : original(name,args);
    })()`,awaitPromise:true });
    assert.equal(fixture.result?.exceptionDetails, undefined);
    for (const view of ['board','timeline']) for (const theme of ['light','dark']) {
      const capture = await cdp('Runtime.evaluate', { expression: `(async()=>{
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        document.querySelector('.popover .close')?.click();
        if(!document.querySelector('#paneLayer').hidden&&!document.querySelector('#paneLayer').classList.contains('docked'))document.querySelector('.pane-close')?.click();
        document.activeElement?.blur();
        if(!!document.querySelector('.inbox') !== ${view === 'timeline'})document.dispatchEvent(new KeyboardEvent('keydown',{key:'i',bubbles:true}));
        document.documentElement.dataset.theme=${JSON.stringify(theme)};
        await new Promise(r=>setTimeout(r,300));
        if(!!document.querySelector('.inbox') !== ${view === 'timeline'})throw new Error('wrong Desktop account screenshot view');
        document.querySelector('#accountsBtn').click();
        for(let i=0;i<40&&!document.querySelector('.acct-desktop-resume');i++)await new Promise(r=>setTimeout(r,100));
        const resume=[...document.querySelectorAll('.acct-desktop-actions button')].find(b=>b.textContent.includes('初回接続を再開'));
        if(!resume)throw new Error('cancelled Desktop connection cannot resume');
        const rect=resume.getBoundingClientRect();if(rect.top<0||rect.bottom>innerHeight)throw new Error('Desktop reconnect action clipped');
        const boundary=document.querySelector('.acct-desktop').getBoundingClientRect();
        for(const control of document.querySelectorAll('.acct-desktop-actions button,.acct-desktop-actions select'))if(control.getBoundingClientRect().right>boundary.right+1)throw new Error('Desktop connection action overflows its section');
      })()`, awaitPromise:true });
      assert.equal(capture.result?.exceptionDetails, undefined, JSON.stringify(capture.result?.exceptionDetails));
      const shot = await cdp('Page.captureScreenshot', { format:'png',captureBeyondViewport:false });
      fs.writeFileSync(path.join(dir,`${view}-${theme}-accounts.png`),Buffer.from(shot.result.data,'base64'));
      const pickerCapture = await cdp('Runtime.evaluate', { expression: `(async()=>{
        document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
        const card=document.querySelector('[data-card-id="claude:c2"]');if(!card)throw new Error('Claude card not found');card.click();
        for(let i=0;i<40&&!document.querySelector('.th-tool[data-side-tab="details"]');i++)await new Promise(r=>setTimeout(r,100));
        const details=document.querySelector('.th-tool[data-side-tab="details"]');if(details?.getAttribute('aria-pressed')!=='true')details?.click();
        const control=document.querySelector('.desktop-resume-control');if(!control)throw new Error('Desktop account picker absent');
        for(let parent=control.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
        control.scrollIntoView({block:'nearest'});
        control.querySelector('.desktop-account-picker').click();
        for(let i=0;i<40&&!document.querySelector('input[aria-label="Desktop の起動アカウントを絞り込み"]');i++)await new Promise(r=>setTimeout(r,100));
        const search=document.querySelector('input[aria-label="Desktop の起動アカウントを絞り込み"]');
        search.value='claude:account-a';search.dispatchEvent(new Event('input',{bubbles:true}));
        document.querySelector('.popover .picker-row')?.click();
        for(let i=0;i<40&&!control.textContent.includes('Claude を開く');i++)await new Promise(r=>setTimeout(r,100));
        await new Promise(r=>setTimeout(r,400));
        const visibleControl=document.querySelector('.desktop-resume-control');
        for(let parent=visibleControl.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
        const button=visibleControl.querySelector('[data-resume-desktop]');if(!button.textContent.includes('Claude を開く'))throw new Error('selected Desktop name absent');
        button.scrollIntoView({behavior:'instant',block:'center'});await new Promise(r=>setTimeout(r,200));
        const buttonRect=button.getBoundingClientRect();if(!button.isConnected||buttonRect.height<1||buttonRect.bottom>innerHeight-60||buttonRect.top<0)throw new Error('Desktop launch action is not visible');
        visibleControl.querySelector('.desktop-account-picker').click();
        await new Promise(r=>setTimeout(r,200));
        if(!document.querySelector('.popover'))throw new Error('Desktop account choices are not visible');
      })()`, awaitPromise:true });
      assert.equal(pickerCapture.result?.exceptionDetails,undefined,JSON.stringify(pickerCapture.result?.exceptionDetails));
      const pickerShot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      fs.writeFileSync(path.join(dir,`${view}-${theme}-desktop-picker.png`),Buffer.from(pickerShot.result.data,'base64'));
      const unverifiedCapture=await cdp('Runtime.evaluate',{expression:`(async()=>{
        document.querySelector('.popover .close')?.click();window.desktopShotView.accountSwitch=false;
        window.dispatchEvent(new Event('focus'));await new Promise(r=>setTimeout(r,300));
        const control=document.querySelector('.desktop-resume-control'),button=control.querySelector('[data-resume-desktop]');
        button.scrollIntoView({behavior:'instant',block:'center'});
        if(!button.disabled||!button.textContent.includes('保持確認が必要'))throw new Error('unverified Desktop launch is misleading');
        if(!control.textContent.includes('Desktop の現在のアカウント:'))throw new Error('current Desktop account is absent');
      })()`,awaitPromise:true});
      assert.equal(unverifiedCapture.result?.exceptionDetails,undefined,JSON.stringify(unverifiedCapture.result?.exceptionDetails));
      const unverifiedShot=await cdp('Page.captureScreenshot',{format:'png',captureBeyondViewport:false});
      fs.writeFileSync(path.join(dir,`${view}-${theme}-desktop-unverified.png`),Buffer.from(unverifiedShot.result.data,'base64'));
      await cdp('Runtime.evaluate',{expression:`window.desktopShotView.accountSwitch=true;window.dispatchEvent(new Event('focus'));`});
    }
  }
  const sideShots = process.env.CANBAN_SIDE_CHAT_SHOTS;
  if (sideShots) fs.mkdirSync(sideShots, { recursive: true });
  for (const view of ['board', 'timeline']) {
    const checked = await cdp('Runtime.evaluate', { expression: `(async () => {
      const api = window.__canbanSmokeWorkspace;
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const until = async (condition, label) => {
        for (let i = 0; i < 60; i++) {
          const result = condition();
          if (result) return result;
          await wait(60);
        }
        throw new Error(label);
      };
      api.clear();
      api.board(${JSON.stringify(view)});
      api.shape('workspace');
      if (document.querySelector('[data-card-id="codex:side-fixture"]')) throw new Error('Side Chat became a card');
      await api.open('codex:t1', { dock: ${view === 'timeline'} });
      const pane = await until(() => document.querySelector('.pane[data-card-id="codex:t1"]'), 'missing parent pane');
      const summary = await until(() => pane.querySelector('.side-chat > summary') || (pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true })), pane.querySelector('.side-chat > summary')), 'missing side chat disclosure');
      const detail = summary.parentElement;
      pane.querySelector('[data-side-tab="changes"][aria-pressed="true"]')?.click();
      if (detail.open || detail.querySelector('.msg')) throw new Error('Side Chat body loaded before expansion');
      if (${view === 'timeline'}) {
        summary.parentElement.parentElement.closest('details')?.removeAttribute('open');
        pane.focus();
        pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'S', code: 'KeyS', altKey: true, shiftKey: true, bubbles: true }));
        if (document.activeElement !== summary) throw new Error('Side Chat shortcut did not focus summary');
      } else summary.click();
      await until(() => detail.querySelectorAll('.msg').length === 2, 'Side Chat body did not load');
      if (!detail.textContent.includes('隔離したChrome') || detail.textContent.includes('引き継いだ親の質問')) throw new Error('wrong Side Chat body');
      if (detail.querySelector('textarea, input, button, [contenteditable]')) throw new Error('Side Chat has a mutation control');
      summary.scrollIntoView({ block: 'center' });
      return true;
    })()`, awaitPromise: true, returnByValue: true });
    assert.equal(checked.result?.exceptionDetails, undefined, JSON.stringify(checked.result?.exceptionDetails));
    if (sideShots) for (const theme of ['light', 'dark']) {
      await cdp('Runtime.evaluate', { expression: `document.documentElement.dataset.theme = "${theme}"` });
      const shot = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(sideShots, `${view}-${theme}.png`), Buffer.from(shot.result.data, 'base64'));
    }
  }
  assert.deepEqual(pageErrors, []);
  ws.close();
});
