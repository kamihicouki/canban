// The board page is assembled from ui/board.html and the files it includes; hosts and
// the Chrome build expect exactly one inline <style> and one inline <script>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { boardHtml } from '../server/ui.mjs';

const ui = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'ui');

test('assembled board: one style, one script, every include inlined, script compiles', () => {
  const html = boardHtml({ version: '9.9.9' });
  const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/gi)];
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
  assert.equal(styles.length, 1);
  assert.equal(scripts.length, 1);
  assert.doesNotMatch(html, /@include|__CANBAN_VERSION__/);
  assert.match(html, /9\.9\.9/);
  new vm.Script(scripts[0][1]); // throws on a syntax error
  const src = fs.readFileSync(path.join(ui, 'board.html'), 'utf8');
  const included = [...src.matchAll(/@include ([\w-]+\.(?:css|js))/g)].map((m) => m[1]).sort();
  assert.deepEqual(included, ['accounts.css', 'accounts.js', 'analytics.js', 'app-bar.js', 'auxiliary-ui.css', 'auxiliary-ui.js', 'base.css', 'board-render.js', 'board.css', 'boot.js', 'bridge.js', 'card-board.js', 'card-face.css', 'card-face.js', 'card-interior.css', 'card-overlay-layer.js', 'card-overlay-model.js', 'card-overlay-setup.js', 'card-overlay.css', 'card-overlay.js', 'card-relations-model.js', 'card-relations.css', 'card-relations.js', 'card-terminal.css', 'card-terminal.js', 'card-workspace.css', 'card-workspace.js', 'cloud-status.css', 'cloud-status.js', 'created-chats-model.js', 'created-chats.css', 'created-chats.js', 'desktop-accounts.js', 'drag.js', 'exchanges-model.js', 'exchanges-trail-model.js', 'exchanges-trail.css', 'exchanges-trail.js', 'exchanges.css', 'exchanges.js', 'gantt-model.js', 'gantt.css', 'gantt.js', 'header.css', 'header.js', 'icons.js', 'inbox.css', 'inbox.js', 'key-guide.css', 'key-guide.js', 'keyboard.js', 'lanes.js', 'layouts.css', 'layouts.js', 'lifetime-model.js', 'lifetime.css', 'lifetime.js', 'load.js', 'loop-model.js', 'loop.css', 'loop.js', 'message-preview.js', 'palette-search-model.js', 'palette-search.js', 'popover.js', 'prompt-composer.css', 'prompt-composer.js', 'realtime.js', 'requests.js', 'resume.js', 'search.js', 'settings.js', 'sidebar-categories.js', 'sidebar.js', 'slack.css', 'slack.js', 'source-facets.js', 'state.js', 'status.js', 'task-detail.js', 'task-quick-add-model.js', 'task-quick-add.css', 'task-quick-add.js', 'thread.css', 'thread.js', 'vendor-xterm.css', 'vendor-xterm.js', 'work-bundle-model.js', 'work-bundle.js', 'work-import.js', 'workspace-model.js', 'workspace.css', 'workspace.js']);
  for (const f of included) assert.ok(html.includes(fs.readFileSync(path.join(ui, f), 'utf8').trimEnd().replaceAll('__CANBAN_VERSION__', '9.9.9').replaceAll('__CANBAN_UI_TOKEN__', '')), f);
  // board.html is the page's skeleton: markup and the order of its parts, no code of its own.
  assert.ok(src.length < 12000, `board.html grew to ${src.length} bytes; put code in a part of its own`);
});

test('only plain file names are included (no paths)', () => {
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'canban-ui-'));
  try {
    fs.writeFileSync(path.join(dir, 'board.html'), '<style>\n/* @include ../x.css */\n</style><script>\n// @include a.js\n</script>');
    fs.writeFileSync(path.join(dir, 'a.js'), 'const a = 1;\n');
    const html = boardHtml({ dir });
    assert.match(html, /@include \.\.\/x\.css/); // left alone
    assert.match(html, /const a = 1;/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('rule replay prevents duplicate clicks, reports zero moves and restores buttons after an error', async () => {
  const html = boardHtml();
  const source = html.slice(html.indexOf('const runningRules ='), html.indexOf('function rulesMenu('));
  const button = { dataset: { runRule: 'r1' }, setAttribute(key, value) { this[key] = value; } };
  let calls = 0, finish;
  const messages = [];
  const context = vm.createContext({ document: { querySelectorAll: () => [button] },
    act: async (name, args) => {
      assert.equal(name, 'canban_run_rule');
      assert.equal(args.ruleId, 'r1');
      calls++;
      return new Promise((resolve, reject) => { finish = { resolve, reject }; });
    }, toast: (message) => messages.push(message) });
  vm.runInContext(source, context);
  const pending = vm.runInContext("runRuleNow('r1')", context);
  assert.equal(button.disabled, true);
  assert.equal(button['aria-busy'], 'true');
  await vm.runInContext("runRuleNow('r1')", context);
  assert.equal(calls, 1);
  finish.resolve({ result: { moved: 0, errors: [] } });
  await pending;
  assert.equal(button.disabled, false);
  assert.equal(button.textContent, '今すぐ実行');
  assert.equal(messages[0], '0 件のカードを移動しました');
  const failed = vm.runInContext("runRuleNow('r1')", context);
  finish.reject(new Error('fixture failure'));
  await failed;
  assert.equal(button.disabled, false);
  assert.equal(button['aria-busy'], 'false');
  assert.equal(messages.length, 1); // failure must not announce success
  const partial = vm.runInContext("runRuleNow('r1')", context);
  finish.resolve({ result: { moved: 1, errors: ['host unavailable'] } });
  await partial;
  assert.match(messages[1], /1 件.*一部のセッション/);
});


test('thinking timeline click and y retain the button and announce the current toggle state', () => {
  const thread = fs.readFileSync(path.join(ui, 'thread.js'), 'utf8');
  const overlay = fs.readFileSync(path.join(ui, 'card-overlay.js'), 'utf8');
  const button = { pressed: 'false', setAttribute(name, value) { assert.equal(name, 'aria-pressed'); this.pressed = value; } };
  const p = { timelineHidden: true, timelineEl: { hidden: true }, el: {} };
  let paints = 0;
  const context = vm.createContext({ p, $$: (selector, el) => { assert.equal(el, p.el); return [button]; },
    paintThreadTimeline: pane => { assert.equal(pane, p); pane.timelineEl.hidden = pane.timelineHidden; paints++; } });
  const helper = thread.match(/function toggleThreadTimeline\(p\) \{[\s\S]*?\n\}/)?.[0];
  if (helper) vm.runInContext(helper, context);
  const click = thread.split('function renderThreadPane')[1].match(/data-side-tab': 'timeline'[^\n]*?onclick: (\(\) => .*?) }, h\('span'/)[1];
  const key = overlay.match(/k === 'y'\) run = (.*);/)[1];
  vm.runInContext('(' + click + ')()', context);
  assert.equal(p.timelineHidden, false);
  assert.equal(p.timelineEl.hidden, false);
  assert.equal(button.pressed, 'true', 'click announces the open timeline');
  vm.runInContext('(' + key + ')()', context);
  assert.equal(p.timelineHidden, true);
  assert.equal(p.timelineEl.hidden, true);
  assert.equal(button.pressed, 'false', 'y announces the closed timeline');
  assert.equal(paints, 2);
});
