import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';

const source = readFileSync(new URL('../chrome/local-update.js', import.meta.url), 'utf8');
const root = new URL('../', import.meta.url);
const files = ['manifest.json', 'board.html', 'board.css', 'board.js', 'service-worker.js',
  'canban.png', 'noto-sans-jp.woff2', 'NotoSansJP-OFL.txt'];

const harness = (installed = '0.30.13') => {
  const disk = new Map();
  const seen = [];
  const elements = [];
  const listeners = {};
  const document = {
    hidden: true,
    getElementById: () => ({ before() {} }),
    createElement: () => {
      const element = { setAttribute() {}, after() {}, addEventListener(e, fn) { listeners[e] = fn; } };
      elements.push(element);
      return element;
    },
    addEventListener(e, fn) { listeners[e] = fn; },
  };
  let relaunches = 0, confirm = false, clock = 10000, nextTick;
  const manifest = { name: 'Canban', version: installed, manifest_version: 3 };
  const ctx = {
    document,
    chrome: { runtime: {
      getManifest: () => manifest,
      getURL: f => 'chrome-extension://fake/' + f,
      reload() { relaunches++; },
    } },
    performance: { now: () => clock },
    setInterval(fn, ms) { assert.equal(ms, 30000); nextTick = fn; },
    addEventListener(e, fn) { listeners[e] = fn; },
    confirm: () => confirm,
    URL, AbortSignal, TextDecoder, crypto: webcrypto,
    async fetch(url, options) {
      assert.equal(url.protocol, 'chrome-extension:');
      assert.equal(options.cache, 'no-store');
      assert.ok(url.searchParams.has('canban-update-read'));
      const file = url.pathname.slice(1);
      seen.push(file);
      return new Response(disk.get(file), { status: disk.has(file) ? 200 : 404 });
    },
  };
  vm.runInNewContext(source, ctx);
  document.hidden = false;
  const stage = (version, { omit, manifestVersion = version } = {}) => {
    const info = { name: 'canban', version, files: {} };
    for (const f of files) {
      const bytes = f === 'manifest.json' ? JSON.stringify({...manifest, version: manifestVersion}) : f + version;
      info.files[f] = createHash('sha256').update(bytes).digest('hex');
      if (f !== omit) disk.set(f, bytes);
      else disk.delete(f);
    }
    disk.set('build-info.json', JSON.stringify(info));
  };
  return {
    disk, seen, document, button: elements[0], status: elements[1], stage,
    tick: async (event) => { clock += 30000; await (event ? listeners[event] : nextTick)(); },
    click: async accept => { confirm = accept; await listeners.click(); },
    relaunches: () => relaunches,
  };
};

test('branch build bundles the updater; normal and store builds do not', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'canban-update-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const branch of [true, false]) {
    const out = path.join(dir, branch ? 'main' : 'store');
    const p = spawnSync(process.execPath, ['scripts/build-chrome.mjs', '--outdir', out, ...(branch ? ['--branch','main'] : [])], { cwd: root });
    assert.equal(p.status, 0, p.stderr?.toString());
    assert.equal(readFileSync(path.join(out, 'board.js'), 'utf8').includes('localUpdateBtn'), branch);
    assert.deepEqual(JSON.parse(readFileSync(path.join(out, 'manifest.json'))).permissions, ['nativeMessaging']);
  }
});

test('newer synchronized files are needed; detection does not reload', async () => {
  const app = harness();
  await app.tick();
  assert.equal(app.button.hidden, true);
  app.stage('0.30.9');
  await app.tick('focus');
  assert.equal(app.button.hidden, true);
  app.stage('0.30.13');
  await app.tick();
  assert.equal(app.button.hidden, true);
  app.stage('0.30.14', { omit: 'board.js' });
  await app.tick();
  assert.equal(app.button.hidden, true);
  app.stage('0.30.14', { manifestVersion: '0.30.13' });
  await app.tick();
  assert.equal(app.button.hidden, true);
  app.stage('0.30.14');
  await app.tick('visibilitychange');
  assert.equal(app.button.hidden, false);
  assert.equal(app.button.textContent, '更新 0.30.14');
  assert.equal(app.relaunches(), 0);
  const now = app.seen.length;
  app.document.hidden = true;
  await app.tick();
  assert.equal(app.seen.length, now);
});

test('declining does not restart; confirmation revalidates disk once more', async () => {
  const app = harness();
  app.stage('0.30.14');
  await app.tick();
  await app.click(false);
  assert.equal(app.relaunches(), 0);
  app.disk.set('service-worker.js','not yet synchronized');
  await app.click(true);
  assert.equal(app.relaunches(), 0);
  assert.equal(app.button.hidden, true);
  app.stage('0.30.14');
  await app.tick();
  app.stage('0.30.15');
  await app.click(true);
  assert.equal(app.relaunches(), 0);
  assert.equal(app.button.textContent, '更新 0.30.15');
  await app.click(true);
  assert.equal(app.relaunches(), 1);
});
