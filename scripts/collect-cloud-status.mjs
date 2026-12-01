#!/usr/bin/env node
// Collects cloud / remote node health and optional scheduler-state.json into the unified cloud-status.json schema.
// Usage:
//   node scripts/collect-cloud-status.mjs --out ~/Library/CloudStorage/GoogleDrive-*/My\ Drive/canban/status/cloud-status.json
//   node scripts/collect-cloud-status.mjs --node-id hermes-worker-v3 --state-file /path/to/scheduler-state.json --out ~/.canban/cloud-status.json
import fs from 'node:fs';
import path from 'node:path';
import { CLOUD_STATUS_SCHEMA_VERSION, validateCloudStatusPayload } from '../server/cloud-status.mjs';

function parseArgs(argv) {
  const out = { probes: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--out') out.out = argv[++i];
    else if (a === '--in') out.in = argv[++i];
    else if (a === '--node-id') out.nodeId = argv[++i];
    else if (a === '--state-file') out.stateFile = argv[++i];
    else if (a === '--probe') out.probes.push(argv[++i]); // format: nodeId=https://...
  }
  return out;
}

async function probeUrl(url) {
  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 5000);
  try {
    const res = await fetch(url, { signal: ac.signal });
    return {
      status: res.ok ? 'healthy' : (res.status >= 500 ? 'error' : 'degraded'),
      latency_ms: Date.now() - started,
      error: res.ok ? null : `HTTP ${res.status}`,
      last_heartbeat: new Date().toISOString(),
    };
  } catch (err) {
    return {
      status: 'error',
      latency_ms: Date.now() - started,
      error: err?.message || 'probe failed',
      last_heartbeat: new Date().toISOString(),
    };
  } finally {
    clearTimeout(timer);
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const targetPath = args.out ? path.resolve(args.out) : null;
  const inputPath = args.in ? path.resolve(args.in) : (targetPath && fs.existsSync(targetPath) ? targetPath : null);

  let doc = {
    schema_version: CLOUD_STATUS_SCHEMA_VERSION,
    updated_at: new Date().toISOString(),
    collector: 'canban-collect-cloud-status/1.0',
    spark_snapshot: { captured_at: new Date().toISOString(), schedules: [] },
    cloud_nodes: [],
  };

  if (args.in && !fs.existsSync(inputPath)) {
    throw new Error(`Input file not found: ${inputPath}`);
  }
  if (inputPath && fs.existsSync(inputPath)) {
    doc = validateCloudStatusPayload(JSON.parse(fs.readFileSync(inputPath, 'utf8')));
  }

  if (args.stateFile && fs.existsSync(args.stateFile)) {
    const st = JSON.parse(fs.readFileSync(args.stateFile, 'utf8'));
    const nodeId = args.nodeId || 'hermes-worker-v3';
    let node = doc.cloud_nodes.find((n) => n.id === nodeId);
    if (!node) {
      node = { id: nodeId, name: nodeId, kind: 'remote_host', category: 'Hermes Scheduler', jobs: [] };
      doc.cloud_nodes.push(node);
    }
    node.status = st.error || st.last_error ? 'degraded' : 'healthy';
    node.health_source = 'scheduler_state_json';
    node.last_heartbeat = new Date().toISOString();
    node.error = st.error || st.last_error || null;
    if (st.updated_at) node.notes = `scheduler-state updated: ${st.updated_at}`;
  }

  for (const spec of args.probes) {
    const eq = spec.indexOf('=');
    if (eq <= 0) continue;
    const nodeId = spec.slice(0, eq);
    const url = spec.slice(eq + 1);
    const result = await probeUrl(url);
    let node = doc.cloud_nodes.find((n) => n.id === nodeId);
    if (!node) {
      node = { id: nodeId, name: nodeId, kind: 'http_endpoint', category: 'Cloud Endpoint', jobs: [] };
      doc.cloud_nodes.push(node);
    }
    Object.assign(node, result, { health_url: url, health_source: 'collector_http_probe' });
  }

  doc.updated_at = new Date().toISOString();
  doc.collector = 'canban-collect-cloud-status/1.0';
  const validated = validateCloudStatusPayload(doc);
  const outText = `${JSON.stringify(validated, null, 2)}\n`;

  if (targetPath) {
    fs.mkdirSync(path.dirname(targetPath), { recursive: true });
    const tmp = `${targetPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, outText, 'utf8');
    fs.renameSync(tmp, targetPath);
    process.stdout.write(`Wrote ${targetPath}\n`);
  } else {
    process.stdout.write(outText);
  }
}

main().catch((err) => {
  process.stderr.write(`${err.stack || err.message}\n`);
  process.exit(1);
});
