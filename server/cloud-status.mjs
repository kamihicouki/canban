// Unified Gemini / Spark / Cloud status loader, prober, and atomic writer.
// Supports both Google Drive synced cloud-status.json (Phase 1) and live local canban state (Phase 2).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CLOUD_STATUS_SCHEMA_VERSION = '1.0.0';
const MAX_PAYLOAD_BYTES = 512 * 1024;
const PROBE_TIMEOUT_MS = 3000;

function existingFile(p) {
  try {
    if (p && fs.statSync(p).isFile()) return p;
  } catch {}
  return null;
}

function discoverDriveCloudStatusFiles(homeDir = os.homedir()) {
  const candidates = [
    path.join(homeDir, 'Google Drive', 'My Drive', 'canban', 'status', 'cloud-status.json'),
    path.join(homeDir, 'Google Drive', 'マイドライブ', 'canban', 'status', 'cloud-status.json'),
  ];
  const cloudStorage = path.join(homeDir, 'Library', 'CloudStorage');
  try {
    for (const entry of fs.readdirSync(cloudStorage, { withFileTypes: true })) {
      if (!entry.isDirectory() || !entry.name.startsWith('GoogleDrive-')) continue;
      candidates.push(path.join(cloudStorage, entry.name, 'My Drive', 'canban', 'status', 'cloud-status.json'));
      candidates.push(path.join(cloudStorage, entry.name, 'マイドライブ', 'canban', 'status', 'cloud-status.json'));
    }
  } catch {}
  return candidates;
}

export function resolveCloudStatusPath({ dataDir, envPath = process.env.CANBAN_CLOUD_STATUS_PATH, homeDir = os.homedir() } = {}) {
  if (envPath) {
    const resolved = path.resolve(envPath);
    if (existingFile(resolved)) return { path: resolved, source: 'env' };
  }
  if (dataDir) {
    const localPath = path.join(dataDir, 'cloud-status.json');
    if (existingFile(localPath)) return { path: localPath, source: 'local' };
  }
  for (const drivePath of discoverDriveCloudStatusFiles(homeDir)) {
    if (existingFile(drivePath)) return { path: drivePath, source: 'drive_sync' };
  }
  return {
    path: envPath ? path.resolve(envPath) : (dataDir ? path.join(dataDir, 'cloud-status.json') : null),
    source: 'none',
  };
}

function normalizeSchedule(s, idx) {
  if (!s || typeof s !== 'object') return null;
  return {
    id: String(s.id || `sched-${idx + 1}`),
    title: String(s.title || '無題のスケジュール'),
    trigger_description: String(s.trigger_description || s.schedule || '未設定'),
    cron_hint: s.cron_hint ? String(s.cron_hint) : null,
    timezone: String(s.timezone || 'Asia/Tokyo'),
    status: String(s.status || 'STATUS_ACTIVE'),
    channel: String(s.channel || 'CHANNEL_GEMINI_APP'),
    channel_conversation_id: s.channel_conversation_id ? String(s.channel_conversation_id) : null,
    on_trigger_prompt: s.on_trigger_prompt ? String(s.on_trigger_prompt) : '',
    executions: Array.isArray(s.executions) ? s.executions.slice(0, 20) : [],
  };
}

function normalizeJob(j, idx) {
  if (!j || typeof j !== 'object') return null;
  return {
    name: String(j.name || `job-${idx + 1}`),
    schedule: String(j.schedule || ''),
    timezone: String(j.timezone || 'Asia/Tokyo'),
    status: String(j.status || 'unpolled'),
    last_run_at: j.last_run_at ? String(j.last_run_at) : null,
  };
}

function normalizeNode(n, idx) {
  if (!n || typeof n !== 'object') return null;
  const healthUrl = typeof n.health_url === 'string' && /^https?:\/\//i.test(n.health_url.trim()) ? n.health_url.trim() : null;
  return {
    id: String(n.id || `node-${idx + 1}`),
    name: String(n.name || n.id || `Node ${idx + 1}`),
    kind: String(n.kind || 'cloud_node'),
    category: String(n.category || 'Cloud / Agent'),
    status: String(n.status || 'unpolled'),
    health_source: String(n.health_source || 'snapshot'),
    health_url: healthUrl,
    last_heartbeat: n.last_heartbeat ? String(n.last_heartbeat) : null,
    latency_ms: typeof n.latency_ms === 'number' && Number.isFinite(n.latency_ms) ? n.latency_ms : null,
    error: n.error ? String(n.error) : null,
    jobs: Array.isArray(n.jobs) ? n.jobs.map(normalizeJob).filter(Boolean) : [],
    notes: n.notes ? String(n.notes) : '',
  };
}

export function validateCloudStatusPayload(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('cloud-status JSON はオブジェクトである必要があります');
  }
  const serialized = JSON.stringify(raw);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_PAYLOAD_BYTES) {
    throw new Error(`cloud-status JSON のサイズ上限（${MAX_PAYLOAD_BYTES} バイト）を超えています`);
  }
  const spark = raw.spark_snapshot && typeof raw.spark_snapshot === 'object' ? raw.spark_snapshot : {};
  const schedules = Array.isArray(spark.schedules)
    ? spark.schedules.map(normalizeSchedule).filter(Boolean)
    : Array.isArray(raw.schedules)
      ? raw.schedules.map(normalizeSchedule).filter(Boolean)
      : [];
  const cloudNodes = Array.isArray(raw.cloud_nodes)
    ? raw.cloud_nodes.map(normalizeNode).filter(Boolean)
    : [];

  const normalized = {
    schema_version: String(raw.schema_version || CLOUD_STATUS_SCHEMA_VERSION),
    updated_at: String(raw.updated_at || new Date().toISOString()),
    collector: String(raw.collector || 'canban-local'),
    drive_folder_id: raw.drive_folder_id ? String(raw.drive_folder_id) : null,
    spark_snapshot: {
      captured_at: String(spark.captured_at || raw.updated_at || new Date().toISOString()),
      schedules,
      session_summary: spark.session_summary && typeof spark.session_summary === 'object' ? spark.session_summary : null,
    },
    cloud_nodes: cloudNodes,
  };
  if (Buffer.byteLength(JSON.stringify(normalized), 'utf8') > MAX_PAYLOAD_BYTES) {
    throw new Error(`正規化後の cloud-status JSON がサイズ上限（${MAX_PAYLOAD_BYTES} バイト）を超えています`);
  }
  return normalized;
}

export function saveCloudStatus({ dataDir, envPath = process.env.CANBAN_CLOUD_STATUS_PATH, payload }) {
  const validated = validateCloudStatusPayload(payload);
  const target = envPath ? path.resolve(envPath) : (dataDir ? path.join(dataDir, 'cloud-status.json') : null);
  if (!target) throw new Error('cloud-status.json の保存先ディレクトリが解決できません');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(validated, null, 2)}\n`, 'utf8');
  fs.renameSync(tmp, target);
  return { path: target, data: validated };
}

async function probeNodeHealth(node, fetchImpl = globalThis.fetch) {
  if (!node.health_url || typeof fetchImpl !== 'function') return node;
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
  try {
    const res = await fetchImpl(node.health_url, {
      method: 'GET',
      signal: ac.signal,
      headers: { accept: 'application/json, text/plain, */*' },
    });
    const latency = Date.now() - started;
    return {
      ...node,
      status: res.ok ? 'healthy' : (res.status >= 500 ? 'error' : 'degraded'),
      health_source: 'live_http_probe',
      last_heartbeat: new Date().toISOString(),
      latency_ms: latency,
      error: res.ok ? null : `HTTP ${res.status}`,
    };
  } catch (err) {
    return {
      ...node,
      status: 'error',
      health_source: 'live_http_probe',
      last_heartbeat: new Date().toISOString(),
      latency_ms: Date.now() - started,
      error: err?.name === 'AbortError' ? `Timeout (${PROBE_TIMEOUT_MS}ms)` : (err?.message || 'Probe failed'),
    };
  } finally {
    clearTimeout(timer);
  }
}

function mapHostStateToStatus(hostState) {
  if (hostState === 'ok') return 'healthy';
  if (hostState === 'error') return 'error';
  if (hostState === 'cached') return 'snapshot';
  if (hostState === 'off') return 'paused';
  return 'unpolled';
}

function summarizeLiveSessions(sessions = []) {
  const counts = { total: 0, running: 0, waiting: 0, completed: 0, aborted: 0, idle: 0, gemini: 0, cloud: 0 };
  const attention = [];
  for (const s of sessions) {
    counts.total++;
    const st = s?.status || 'idle';
    if (Object.hasOwn(counts, st)) counts[st]++;
    if (s?.agent === 'gemini') counts.gemini++;
    if (s?.cloud || s?.host?.cloud) counts.cloud++;
    if (st === 'running' || st === 'waiting' || st === 'aborted') {
      attention.push({
        id: s.id,
        title: s.title || s.id,
        agent: s.agent || 'unknown',
        status: st,
        host: s.host?.label || s.host?.id || 'local',
        updatedAt: s.updatedAt || null,
      });
    }
  }
  attention.sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')));
  return { counts, attention: attention.slice(0, 12) };
}

export async function loadCloudStatus({
  dataDir,
  envPath = process.env.CANBAN_CLOUD_STATUS_PATH,
  homeDir = os.homedir(),
  hosts = [],
  sessions = [],
  probe = false,
  fetchImpl = globalThis.fetch,
} = {}) {
  const located = resolveCloudStatusPath({ dataDir, envPath, homeDir });
  let base = {
    schema_version: CLOUD_STATUS_SCHEMA_VERSION,
    updated_at: null,
    collector: 'canban-live',
    drive_folder_id: null,
    spark_snapshot: { captured_at: null, schedules: [], session_summary: null },
    cloud_nodes: [],
  };
  let fileError = null;
  if (located.source !== 'none' && located.path) {
    try {
      const parsed = JSON.parse(fs.readFileSync(located.path, 'utf8'));
      base = validateCloudStatusPayload(parsed);
    } catch (err) {
      fileError = err?.message || 'cloud-status.json の読み込みに失敗しました';
    }
  }

  // Merge live SSH/cloud hosts discovered by canban into cloud_nodes.
  const nodes = base.cloud_nodes.map((n) => ({ ...n }));
  for (const h of hosts || []) {
    if (!h || h.id === 'local') continue;
    const liveStatus = mapHostStateToStatus(h.status?.state);
    const match = nodes.find((n) => n.id === h.id || n.name === h.label || n.id.endsWith(`-${h.id}`));
    if (match) {
      match.status = liveStatus;
      match.health_source = 'canban_host_live';
      match.last_heartbeat = new Date().toISOString();
      match.error = h.status?.error || null;
    } else {
      nodes.push({
        id: String(h.id),
        name: String(h.label || h.id),
        kind: h.cloud ? 'cloud_session_host' : 'ssh_remote',
        category: h.cloud ? 'Cloud Host' : 'SSH Remote (Canban)',
        status: liveStatus,
        health_source: 'canban_host_live',
        health_url: null,
        last_heartbeat: new Date().toISOString(),
        latency_ms: null,
        error: h.status?.error || null,
        jobs: [],
        notes: h.enabled ? 'Canban リモート監視有効' : 'Canban リモート監視オフ',
      });
    }
  }

  const finalNodes = probe && process.env.CANBAN_LAUNCH_DRYRUN !== '1'
    ? await Promise.all(nodes.map((n) => probeNodeHealth(n, fetchImpl)))
    : nodes;

  const liveSessions = summarizeLiveSessions(sessions);

  return {
    schema_version: base.schema_version,
    generated_at: new Date().toISOString(),
    source: located.source,
    source_path: located.path,
    file_error: fileError,
    updated_at: base.updated_at,
    collector: base.collector,
    drive_folder_id: base.drive_folder_id,
    spark_snapshot: base.spark_snapshot,
    cloud_nodes: finalNodes,
    live_sessions: liveSessions,
  };
}
