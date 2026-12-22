import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { uploadBeta } from '../scripts/upload-chrome-web-store-beta.mjs';

const root = new URL('../', import.meta.url);
const stable = 'kmnkdbmckholannmfhjfmceofmjdbndh';
const beta = 'b'.repeat(32);
const version = JSON.parse(readFileSync(new URL('../package.json', import.meta.url))).version;
const run = (args, cmd = process.execPath) => spawnSync(cmd, args, { cwd: root, encoding: 'utf8' });

test('Canban BETA has test labeling, least privilege, and a separate native host', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'canban-beta-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zip = join(dir, 'beta.zip');
  const result = run(['scripts/package-chrome-web-store.mjs', '--beta', zip]);
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(run(['-p', zip, 'manifest.json'], 'unzip').stdout);
  assert.equal(manifest.name, 'Canban BETA');
  assert.equal(manifest.version, version);
  assert.match(manifest.description, /^THIS EXTENSION IS FOR BETA TESTING\./);
  assert.deepEqual(manifest.permissions, ['nativeMessaging']);
  const board = spawnSync('unzip', ['-p', zip, 'board.js'], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).stdout;
  assert.match(board, /connectNative\('com\.kamihicouki\.canban_beta'\)/);
  assert.doesNotMatch(board, /connectNative\('com\.kamihicouki\.canban'\)|localUpdateBtn/);
  const install = run(['scripts/install-chrome-native-host.mjs', '--beta', '--dry-run', '--extension-id', beta]);
  assert.equal(install.status, 0, install.stderr);
  const { manifest: host, manifestPath } = JSON.parse(install.stdout);
  assert.equal(host.name, 'com.kamihicouki.canban_beta');
  assert.deepEqual(host.allowed_origins, [`chrome-extension://${beta}/`]);
  assert.match(manifestPath, /com\.kamihicouki\.canban_beta\.json$/);
  assert.notEqual(run(['scripts/install-chrome-native-host.mjs', '--beta', '--dry-run', '--extension-id', stable]).status, 0);

  const checksum = readFileSync(zip + '.sha256', 'utf8').split(/\s/)[0];
  const env = { GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_REF: 'refs/heads/main',
    CWS_BETA_EXTENSION_ID: beta, CWS_PRODUCTION_EXTENSION_ID: stable, CWS_PACKAGE_SHA256: checksum,
    CWS_PACKAGE_PATH: zip, CWS_PUBLISHER_ID: 'tester', CWS_CLIENT_ID: 'example',
    CWS_CLIENT_SECRET: 'example', CWS_REFRESH_TOKEN: 'example' };
  for (const [override, expected] of [
    [{ GITHUB_REF: 'refs/heads/production' }, /only allowed from main/],
    [{ GITHUB_EVENT_NAME: 'push' }, /only allowed from main/],
    [{ CWS_BETA_EXTENSION_ID: stable, CWS_PRODUCTION_EXTENSION_ID: 'c'.repeat(32) }, /separate Canban BETA/],
    [{ CWS_BETA_EXTENSION_ID: beta, CWS_PRODUCTION_EXTENSION_ID: beta }, /separate Canban BETA/],
    [{ CWS_PRODUCTION_EXTENSION_ID: '' }, /separate Canban BETA/],
    [{ CWS_MODE: 'publish' }, /never submits or publishes/],
    [{ CWS_PACKAGE_SHA256: 'different' }, /checksum mismatch/],
  ]) {
    await assert.rejects(uploadBeta({ env: { ...env, ...override }, repoVersion: version,
      fetchImpl: () => assert.fail('must fail before OAuth') }), expected);
  }
  await assert.rejects(uploadBeta({ env, repoVersion: '0.0.1',
    fetchImpl: () => assert.fail('must fail before OAuth') }), /not the expected/);

  const seen = [];
  const mock = [{ access_token: 'dummy' }, {}, { uploadState: 'SUCCEEDED', crxVersion: version }];
  const receipt = await uploadBeta({ env: { ...env, CWS_EXTENSION_ID: stable }, repoVersion: version, log() {},
    fetchImpl: async url => { seen.push(url); return { ok: true, json: async () => mock.shift() }; } });
  assert.equal(receipt.state, 'UPLOADED');
  assert.equal(receipt.extensionId, beta);
  assert.equal(seen.length, 3);
  assert.ok(seen.slice(1).every(url => url.includes('/items/' + beta) && !url.endsWith(':publish')));
});
