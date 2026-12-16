// Only bundled in unpacked branch builds. Read package-local bytes, never Drive over HTTP.
(() => {
  'use strict';
  const runtime = globalThis.chrome?.runtime;
  const refresh = document.getElementById('refresh');
  if (!runtime?.reload || !refresh) return;
  const installed = runtime.getManifest().version;
  const files = ['manifest.json', 'board.html', 'board.css', 'board.js', 'service-worker.js',
    'canban.png', 'noto-sans-jp.woff2', 'NotoSansJP-OFL.txt'];
  const versionParts = (version) => {
    if (typeof version !== 'string' || !/^\d{1,5}(\.\d{1,5}){0,3}$/.test(version)) return null;
    const parts = version.split('.').map(Number);
    return parts.some(n => n > 65535) ? null : parts;
  };
  const newer = (version) => {
    const next = versionParts(version);
    const current = versionParts(installed);
    if (!next || !current) return false;
    for (let i = 0; i < 4; i++) {
      const diff = (next[i] || 0) - (current[i] || 0);
      if (diff) return diff > 0;
    }
    return false;
  };

  const button = document.createElement('button');
  button.id = 'localUpdateBtn';
  button.className = 'hbtn';
  button.type = 'button';
  button.hidden = true;
  refresh.before(button);
  const status = document.createElement('span');
  status.className = 'canban-update-status';
  status.setAttribute('role', 'status');
  button.after(status);

  let available = null;
  let checking = false;
  let applying = false;
  let lastCheck = -Infinity;
  let readId = 0;
  const readFile = async (name, signal) => {
    // A distinct URL matters for unpacked resources, including on mounted/synced folders.
    const url = new URL(runtime.getURL(name));
    url.searchParams.set('canban-update-read', `${Date.now()}-${++readId}`);
    const response = await fetch(url, { cache: 'no-store', signal });
    if (!response.ok) throw new Error('Local extension file unavailable');
    return response.arrayBuffer();
  };
  const parse = bytes => JSON.parse(new TextDecoder().decode(bytes));
  const equals = (a, b) => a && b && a.version === b.version && files.every(f => a.files[f] === b.files[f]);
  const readReadyBuild = async (alreadyChecked) => {
    const signal = AbortSignal.timeout(8000);
    const info = parse(await readFile('build-info.json', signal));
    if (info?.name !== 'canban' || !newer(info.version) ||
        !files.every(f => typeof info.files?.[f] === 'string' && /^[a-f0-9]{64}$/.test(info.files[f]))) return null;
    if (equals(info, alreadyChecked)) return alreadyChecked;

    // Drive can deliver build-info before any of the files it describes.
    const matches = await Promise.all(files.map(async f => {
      const bytes = await readFile(f, signal);
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
        b => b.toString(16).padStart(2, '0')).join('');
      if (f === 'manifest.json' && parse(bytes).version !== info.version) return false;
      return hash === info.files[f];
    }));
    if (!matches.every(Boolean)) return null;
    const latest = parse(await readFile('build-info.json', signal));
    return latest?.name === 'canban' && latest.files && equals(latest, info) ? info : null;
  };

  const show = (info) => {
    if (info && !equals(info, available)) {
      button.textContent = `更新 ${info.version}`;
      button.title = `Canban を ${installed} から ${info.version} に更新`;
      status.textContent = `Canban ${info.version} に更新できます。`;
    } else if (!info) {
      status.textContent = '';
    }
    available = info;
    button.hidden = !info;
  };
  const check = async () => {
    if (document.hidden || applying || checking || performance.now() - lastCheck < 1000) return;
    lastCheck = performance.now();
    checking = true;
    try {
      const result = await readReadyBuild(available);
      if (!applying) show(result);
    } catch { if (!applying) show(null); }
    finally { checking = false; }
  };
  button.addEventListener('click', async () => {
    const target = available;
    if (!target || applying) return;
    if (!globalThis.confirm(`Canban を ${installed} から ${target.version} に更新しますか？\n開いている Canban の画面が閉じます。未保存の入力は先に保存してください。`)) return;
    applying = true;
    button.disabled = true;
    try {
      const current = await readReadyBuild(null);
      if (!equals(target, current)) {
        show(current);
        status.textContent = '同期内容が変わりました。同期が完了したら、もう一度更新してください。';
        return;
      }
      runtime.reload();
    } catch {
      show(null);
      status.textContent = '更新できませんでした。同期が完了したら、もう一度お試しください。';
    } finally {
      applying = false;
      button.disabled = false;
    }
  });
  document.addEventListener('visibilitychange', check);
  globalThis.addEventListener('focus', check);
  setInterval(check, 30000);
  check();
})();
