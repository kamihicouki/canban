// Part of board.html: included into its script by server/ui.mjs and shares its scope.
// Spark / Cloud Operations Sheet (layer 2 overlay, next to Analytics & Agent Usage).
let cloudStatusSeq = 0;
const cloudUiState = { importOpen: false, importDraft: null, expandedPrompts: new Set(), lastData: null, error: '', probing: false };

function cloudToneClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'healthy' || s === 'ok' || s === 'status_active' || s === 'active' || s === 'running' || s === 'verified') return 'ok';
  if (s === 'degraded' || s === 'warning' || s === 'waiting' || s === 'paused' || s === 'status_paused' || s === 'blocked') return 'warn';
  if (s === 'error' || s === 'aborted' || s === 'failed') return 'err';
  return 'idle';
}

function cloudStatusLabel(status) {
  const map = {
    STATUS_ACTIVE: 'Active',
    STATUS_PAUSED: 'Paused',
    STATUS_COMPLETED: 'Completed',
    healthy: 'Healthy',
    degraded: 'Degraded',
    error: 'Error',
    unpolled: 'Snapshot',
    snapshot: 'Snapshot',
    paused: 'Paused',
  };
  return map[status] || String(status || 'Unknown');
}

function parseCronHourMinute(cronHint, triggerText) {
  const cron = String(cronHint || '').trim().split(/\s+/);
  if (cron.length >= 2 && /^\d+$/.test(cron[0]) && /^\d+$/.test(cron[1])) {
    return { hour: Number(cron[1]), minute: Number(cron[0]) };
  }
  const m = String(triggerText || '').match(/(\d{1,2}):(\d{2})/);
  if (m) return { hour: Number(m[1]), minute: Number(m[2]) };
  return null;
}

function fmtIsoShort(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

async function loadCloudStatus(p, { probe = false } = {}) {
  if (!probe && cloudUiState.probing) return;
  const seq = ++cloudStatusSeq;
  if (probe) cloudUiState.probing = true;
  const body = $('.sheet-b', p.el);
  if (!body) {
    if (probe) cloudUiState.probing = false;
    return;
  }
  if (!cloudUiState.lastData) {
    body.replaceChildren(h('div', { class: 'loading', text: probe ? 'クラウドノードへ疎通確認中…' : 'Spark / Cloud 状態を読み込み中…' }));
  }
  try {
    const data = await bridge.callTool('canban_get_cloud_status', { probe });
    if (seq !== cloudStatusSeq || !panes.includes(p)) return;
    cloudUiState.lastData = data;
    cloudUiState.error = '';
    renderCloudStatus(data, p);
  } catch (e) {
    if (seq === cloudStatusSeq && body) {
      body.replaceChildren(h('div', { class: 'loading', text: `Spark / Cloud 状態を読み込めませんでした: ${e.message}` }));
    }
  } finally {
    if (probe && seq === cloudStatusSeq) cloudUiState.probing = false;
  }
}

function renderCloudTimeline(schedules, nodes) {
  const items = [];
  for (const s of schedules || []) {
    const hm = parseCronHourMinute(s.cron_hint, s.trigger_description);
    if (hm) items.push({ title: s.title, time: `${String(hm.hour).padStart(2, '0')}:${String(hm.minute).padStart(2, '0')}`, pct: ((hm.hour * 60 + hm.minute) / 1440) * 100, spark: true });
  }
  for (const n of nodes || []) {
    for (const j of n.jobs || []) {
      const hm = parseCronHourMinute(j.schedule, '');
      if (hm) items.push({ title: `${j.name} (${n.name})`, time: `${String(hm.hour).padStart(2, '0')}:${String(hm.minute).padStart(2, '0')}`, pct: ((hm.hour * 60 + hm.minute) / 1440) * 100, spark: false });
    }
  }
  const nowJst = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const jstH = nowJst.getUTCHours(), jstM = nowJst.getUTCMinutes();
  const nowPct = ((jstH * 60 + jstM) / 1440) * 100;
  const track = h('div', { class: 'cloud-timeline' },
    h('div', { class: 'cloud-tl-now', style: { left: `${nowPct.toFixed(2)}%` }, title: `現在時刻 ${String(jstH).padStart(2, '0')}:${String(jstM).padStart(2, '0')} JST` }),
    ...items.map((it, idx) => {
      const pct = Math.min(100, Math.max(0, it.pct));
      const tx = pct > 80 ? 'translateX(-100%)' : pct > 15 ? 'translateX(-50%)' : 'none';
      return h('div', {
        class: `cloud-tl-pill${it.spark ? ' spark' : ''}`,
        style: { left: `${pct.toFixed(2)}%`, top: idx % 2 === 0 ? '8px' : '34px', transform: tx },
        title: `${it.time} JST ${it.title}`,
        text: `${it.time} ${it.title.slice(0, 22)}`,
      });
    })
  );
  const axis = h('div', { class: 'cloud-tl-axis' }, ...['00:00', '04:00', '08:00', '12:00', '16:00', '20:00', '24:00'].map((t) => h('span', { text: t })));
  return [track, axis];
}

function renderCloudStatus(data, p) {
  const body = $('.sheet-b', p.el);
  if (!body) return;
  const schedules = data?.spark_snapshot?.schedules || [];
  const nodes = data?.cloud_nodes || [];
  const liveCounts = data?.live_sessions?.counts || { total: 0, running: 0, waiting: 0, gemini: 0, cloud: 0 };
  const activeSchedules = schedules.filter((s) => s.status === 'STATUS_ACTIVE').length;
  const healthyNodes = nodes.filter((n) => n.status === 'healthy').length;
  const errNodes = nodes.filter((n) => n.status === 'error').length;

  const sourceLabel = {
    env: '環境変数 JSON',
    local: 'ローカル cloud-status.json',
    drive_sync: 'Google Drive 同期 JSON',
    none: '未設定（ライブホストのみ）',
  }[data?.source] || data?.source || '—';

  const toolbar = h('div', { class: 'cloud-toolbar' },
    h('div', { class: 'cloud-meta' },
      h('span', { class: `cloud-pill ${data?.source === 'none' ? 'idle' : 'ok'}`, text: sourceLabel }),
      h('span', { text: `最終更新: ${fmtIsoShort(data?.updated_at || data?.generated_at)}` }),
      data?.source_path ? h('span', { title: data.source_path, text: `パス: ${data.source_path.split('/').slice(-2).join('/')}` }) : null
    ),
    h('div', { class: 'cloud-actions' },
      h('button', { class: 'cloud-btn', type: 'button', onclick: () => loadCloudStatus(p, { probe: false }) },
        h('span', { html: picon('refresh', 14) }), h('span', { text: '再読込' })),
      h('button', { class: 'cloud-btn primary', type: 'button', onclick: () => loadCloudStatus(p, { probe: true }) },
        h('span', { html: picon('zap', 14) }), h('span', { text: 'ライブ疎通確認' })),
      h('button', { class: 'cloud-btn', type: 'button', onclick: () => { cloudUiState.importOpen = !cloudUiState.importOpen; renderCloudStatus(data, p); } },
        h('span', { html: picon('file', 14) }), h('span', { text: cloudUiState.importOpen ? 'JSON取込を閉じる' : 'JSON取込' }))
    )
  );

  const importPanel = cloudUiState.importOpen ? (() => {
    const defaultDraft = JSON.stringify({
      schema_version: data?.schema_version || '1.0.0',
      updated_at: data?.updated_at || new Date().toISOString(),
      spark_snapshot: data?.spark_snapshot || { schedules: [] },
      cloud_nodes: nodes,
    }, null, 2);
    const ta = h('textarea', {
      class: 'cloud-import-ta',
      placeholder: 'Google Drive の cloud-status.json の内容を貼り付けて保存します…',
      value: cloudUiState.importDraft != null ? cloudUiState.importDraft : defaultDraft,
      oninput: (e) => { cloudUiState.importDraft = e.target.value; },
    });
    return h('div', { class: 'cloud-import-box' },
      h('div', { class: 'cloud-sec-sub', text: 'cloud-status.json を保存すると、Canban 起動時に自動で読み込まれます。' }),
      ta,
      cloudUiState.error ? h('div', { class: 'cloud-err', text: cloudUiState.error }) : null,
      h('div', { class: 'cloud-actions' },
        h('button', {
          class: 'cloud-btn primary',
          type: 'button',
          text: '保存して反映',
          onclick: async () => {
            cloudUiState.importDraft = ta.value;
            try {
              const parsed = JSON.parse(ta.value);
              await bridge.callTool('canban_save_cloud_status', { payload: parsed });
              cloudUiState.importOpen = false;
              cloudUiState.importDraft = null;
              cloudUiState.error = '';
              if (panes.includes(p)) await loadCloudStatus(p, { probe: false });
            } catch (err) {
              cloudUiState.error = `保存失敗: ${err.message}`;
              if (panes.includes(p)) renderCloudStatus(data, p);
            }
          },
        }),
        h('button', { class: 'cloud-btn', type: 'button', text: 'キャンセル', onclick: () => { cloudUiState.importOpen = false; cloudUiState.importDraft = null; cloudUiState.error = ''; renderCloudStatus(data, p); } })
      )
    );
  })() : null;

  const kpis = h('div', { class: 'cloud-kpis' },
    h('div', { class: 'cloud-kpi' },
      h('span', { class: 'cloud-kpi-label', text: 'Spark スケジュール' }),
      h('span', { class: 'cloud-kpi-val', text: String(activeSchedules) }),
      h('span', { class: 'cloud-kpi-sub', text: `全 ${schedules.length} 件登録` })
    ),
    h('div', { class: 'cloud-kpi' },
      h('span', { class: 'cloud-kpi-label', text: 'Cloud / Remote ノード' }),
      h('span', { class: 'cloud-kpi-val', text: String(nodes.length) }),
      h('span', { class: 'cloud-kpi-sub', text: `正常 ${healthyNodes} / 異常 ${errNodes}` })
    ),
    h('div', { class: 'cloud-kpi' },
      h('span', { class: 'cloud-kpi-label', text: '稼働中・待機セッション' }),
      h('span', { class: 'cloud-kpi-val', text: `${liveCounts.running} / ${liveCounts.waiting}` }),
      h('span', { class: 'cloud-kpi-sub', text: `ローカル全 ${liveCounts.total} セッション` })
    ),
    h('div', { class: 'cloud-kpi' },
      h('span', { class: 'cloud-kpi-label', text: 'Gemini / Cloud 対象' }),
      h('span', { class: 'cloud-kpi-val', text: `${liveCounts.gemini} / ${liveCounts.cloud}` }),
      h('span', { class: 'cloud-kpi-sub', text: 'Gemini CLI・Cloud ホスト' })
    )
  );

  const timelineSec = h('section', { class: 'cloud-section' },
    h('div', { class: 'cloud-sec-head' },
      h('h3', { class: 'cloud-sec-title', text: '24時間 スケジュールタイムライン (JST)' }),
      h('span', { class: 'cloud-sec-sub', text: 'Spark 定時実行 + Cloud Cron' })
    ),
    ...renderCloudTimeline(schedules, nodes)
  );

  const schedulesSec = h('section', { class: 'cloud-section' },
    h('div', { class: 'cloud-sec-head' },
      h('h3', { class: 'cloud-sec-title', text: `Gemini / Spark スケジュール (${schedules.length})` }),
      h('span', { class: 'cloud-sec-sub', text: data?.spark_snapshot?.captured_at ? `取得: ${fmtIsoShort(data.spark_snapshot.captured_at)}` : 'JSON取込またはDrive同期で反映' })
    ),
    schedules.length === 0
      ? h('div', { class: 'cloud-notes', text: '登録済みの Spark スケジュールはまだ同期されていません。Google Drive の cloud-status.json を同期するか「JSON取込」から取り込んでください。' })
      : h('div', { class: 'cloud-grid' }, ...schedules.map((s) => {
          const expanded = cloudUiState.expandedPrompts.has(s.id);
          return h('div', { class: 'cloud-card' },
            h('div', { class: 'cloud-card-head' },
              h('div', {},
                h('div', { class: 'cloud-card-title', text: s.title }),
                h('div', { class: 'cloud-card-cat', text: `${s.trigger_description} · ${s.channel}` })
              ),
              h('span', { class: `cloud-pill ${cloudToneClass(s.status)}`, text: cloudStatusLabel(s.status) })
            ),
            s.channel_conversation_id ? h('div', { class: 'cloud-notes', text: `会話ID: ${s.channel_conversation_id}` }) : null,
            s.on_trigger_prompt ? h('div', { class: 'cloud-actions' },
              h('button', {
                class: 'cloud-btn',
                type: 'button',
                text: expanded ? 'プロンプトを閉じる' : 'プロンプトを表示',
                onclick: () => {
                  if (expanded) cloudUiState.expandedPrompts.delete(s.id);
                  else cloudUiState.expandedPrompts.add(s.id);
                  renderCloudStatus(data, p);
                },
              })
            ) : null,
            expanded && s.on_trigger_prompt ? h('pre', { class: 'cloud-prompt', text: s.on_trigger_prompt }) : null
          );
        }))
  );

  const nodesSec = h('section', { class: 'cloud-section' },
    h('div', { class: 'cloud-sec-head' },
      h('h3', { class: 'cloud-sec-title', text: `Cloud / Remote インスタンス (${nodes.length})` }),
      h('span', { class: 'cloud-sec-sub', text: 'SSH リモート + cloud-status.json 統合' })
    ),
    nodes.length === 0
      ? h('div', { class: 'cloud-notes', text: 'クラウドノードは未登録です。' })
      : h('div', { class: 'cloud-grid' }, ...nodes.map((n) => h('div', { class: 'cloud-card' },
          h('div', { class: 'cloud-card-head' },
            h('div', {},
              h('div', { class: 'cloud-card-title', text: n.name }),
              h('div', { class: 'cloud-card-cat', text: n.category })
            ),
            h('span', { class: `cloud-pill ${cloudToneClass(n.status)}`, text: `${cloudStatusLabel(n.status)}${n.latency_ms != null ? ` ${n.latency_ms}ms` : ''}` })
          ),
          n.error ? h('div', { class: 'cloud-err', text: n.error }) : null,
          n.notes ? h('div', { class: 'cloud-notes', text: n.notes }) : null,
          (n.jobs && n.jobs.length > 0) ? h('ul', { class: 'cloud-jobs' }, ...n.jobs.map((j) => h('li', { class: 'cloud-job' },
            h('span', { text: j.name }),
            h('span', { class: 'cloud-job-sched', text: j.schedule })
          ))) : null,
          h('div', { class: 'cloud-sec-sub', text: `ソース: ${n.health_source}${n.last_heartbeat ? ` · ${fmtIsoShort(n.last_heartbeat)}` : ''}` })
        )))
  );

  const page = h('div', { class: 'cloud-sheet' },
    toolbar,
    data?.file_error ? h('div', { class: 'cloud-err', text: `cloud-status.json 読込警告: ${data.file_error}` }) : null,
    importPanel,
    kpis,
    timelineSec,
    schedulesSec,
    nodesSec
  );
  body.replaceChildren(page);
}
