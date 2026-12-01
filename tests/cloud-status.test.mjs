import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadCloudStatus, saveCloudStatus, resolveCloudStatusPath, validateCloudStatusPayload } from '../server/cloud-status.mjs';
import { boardHtml } from '../server/ui.mjs';

test('saveCloudStatus and loadCloudStatus round-trip and merge live hosts and sessions', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canban-cloud-status-'));
  try {
    const payload = {
      schema_version: '1.0.0',
      updated_at: '2026-12-01T08:15:04+09:00',
      spark_snapshot: {
        captured_at: '2026-12-01T08:15:04+09:00',
        schedules: [
          {
            id: 'sched-1',
            title: 'ディーター・ラムスの人となりを報告',
            trigger_description: '毎日 9:00 頃',
            cron_hint: '0 9 * * *',
            status: 'STATUS_ACTIVE',
            channel: 'CHANNEL_GEMINI_APP',
          },
        ],
      },
      cloud_nodes: [
        {
          id: 'hermes-worker-v3',
          name: 'Hermes Agent (worker-v3)',
          status: 'unpolled',
          jobs: [{ name: 'povo-c2-promo-scheduler', schedule: '5 0 * * *' }],
        },
      ],
    };

    const saved = saveCloudStatus({ dataDir: tmp, envPath: '', payload });
    assert.equal(fs.existsSync(saved.path), true);

    const loaded = await loadCloudStatus({
      dataDir: tmp,
      envPath: '',
      homeDir: tmp,
      hosts: [
        { id: 'worker-v3', label: 'Hermes Agent (worker-v3)', enabled: true, status: { state: 'ok' } },
        { id: 'dokploy', label: 'Dokploy Host', enabled: true, status: { state: 'error', error: 'ssh timeout' } },
      ],
      sessions: [
        { id: 's1', agent: 'gemini', status: 'running', title: 'Gemini Task' },
        { id: 's2', agent: 'codex', status: 'waiting', cloud: true, title: 'Cloud Task' },
        { id: 's3', agent: 'claude', status: 'completed', title: 'Done Task' },
      ],
      probe: false,
    });

    assert.equal(loaded.source, 'local');
    assert.equal(loaded.spark_snapshot.schedules.length, 1);
    assert.equal(loaded.cloud_nodes.length, 2);

    const worker = loaded.cloud_nodes.find((n) => n.id === 'hermes-worker-v3');
    assert.equal(worker.status, 'healthy');
    assert.equal(worker.health_source, 'canban_host_live');

    const dokploy = loaded.cloud_nodes.find((n) => n.id === 'dokploy');
    assert.equal(dokploy.status, 'error');
    assert.equal(dokploy.error, 'ssh timeout');

    assert.equal(loaded.live_sessions.counts.total, 3);
    assert.equal(loaded.live_sessions.counts.gemini, 1);
    assert.equal(loaded.live_sessions.counts.cloud, 1);
    assert.equal(loaded.live_sessions.counts.running, 1);
    assert.equal(loaded.live_sessions.counts.waiting, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('loadCloudStatus performs live HTTP health probe when probe=true', async () => {
  const server = http.createServer((req, res) => {
    if (req.url === '/ok') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    } else {
      res.writeHead(503);
      res.end('down');
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canban-cloud-probe-'));
  const prevDry = process.env.CANBAN_LAUNCH_DRYRUN;
  delete process.env.CANBAN_LAUNCH_DRYRUN;
  try {
    saveCloudStatus({
      dataDir: tmp,
      envPath: '',
      payload: {
        cloud_nodes: [
          { id: 'n-ok', name: 'OK Node', health_url: `http://127.0.0.1:${port}/ok` },
          { id: 'n-bad', name: 'Bad Node', health_url: `http://127.0.0.1:${port}/down` },
        ],
      },
    });
    const loaded = await loadCloudStatus({ dataDir: tmp, envPath: '', homeDir: tmp, probe: true });
    const okNode = loaded.cloud_nodes.find((n) => n.id === 'n-ok');
    const badNode = loaded.cloud_nodes.find((n) => n.id === 'n-bad');
    assert.equal(okNode.status, 'healthy');
    assert.equal(okNode.health_source, 'live_http_probe');
    assert.equal(typeof okNode.latency_ms, 'number');
    assert.equal(badNode.status, 'error');
    assert.equal(badNode.error, 'HTTP 503');
  } finally {
    if (prevDry !== undefined) process.env.CANBAN_LAUNCH_DRYRUN = prevDry;
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolveCloudStatusPath discovers Google Drive synced cloud-status.json', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canban-drive-home-'));
  try {
    const driveFile = path.join(tmp, 'Library', 'CloudStorage', 'GoogleDrive-test@example.com', 'My Drive', 'canban', 'status', 'cloud-status.json');
    fs.mkdirSync(path.dirname(driveFile), { recursive: true });
    fs.writeFileSync(driveFile, '{"cloud_nodes":[]}\n');
    const found = resolveCloudStatusPath({ dataDir: path.join(tmp, 'empty-data'), envPath: '', homeDir: tmp });
    assert.equal(found.source, 'drive_sync');
    assert.equal(found.path, driveFile);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('validateCloudStatusPayload rejects invalid payloads and boardHtml includes cloud-status UI', () => {
  assert.throws(() => validateCloudStatusPayload(null), /オブジェクト/);
  assert.throws(() => validateCloudStatusPayload([]), /オブジェクト/);
  const html = boardHtml({ version: '0.30.10', embedFonts: false });
  assert.match(html, /canban_get_cloud_status/);
  assert.match(html, /Spark \/ Cloud/);
  assert.match(html, /\.cloud-sheet/);
});
