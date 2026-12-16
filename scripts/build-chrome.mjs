#!/usr/bin/env node
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardHtml } from '../server/ui.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const outIndex = args.indexOf('--outdir');
const branchIndex = args.indexOf('--branch');
const sanitizeBranch = (b) => String(b || 'main').trim().replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'main';
const detectBranch = () => {
  try { return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(); } catch { return 'main'; }
};
const branchMode = branchIndex >= 0;
const branchName = branchMode ? (args[branchIndex + 1] && !args[branchIndex + 1].startsWith('--') ? args[branchIndex + 1] : detectBranch()) : null;
const safeBranch = branchMode ? sanitizeBranch(branchName) : null;
const outDir = path.resolve(outIndex >= 0 ? args[outIndex + 1] : (branchMode ? path.join(root, 'dist', safeBranch) : path.join(root, 'dist', 'chrome')));
if (outIndex >= 0 && (!args[outIndex + 1] || args[outIndex + 1].startsWith('--'))) throw new Error('--outdir needs a path');

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
let html = boardHtml({ version: pkg.version, embedFonts: false });
const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/gi)];
const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/gi)];
if (styles.length !== 1 || scripts.length !== 1) throw new Error('Chrome build expects one inline style block and one inline board script');
const statusCss = '.canban-update-status{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;border:0}';
const css = styles[0][1].trim() + (branchMode ? '\n' + statusCss : '');
const updateScript = branchMode ? fs.readFileSync(path.join(root, 'chrome', 'local-update.js'), 'utf8').trim() : '';
const js = [scripts[0][1].trim(), updateScript].filter(Boolean).join('\n;\n');
html = html.replace(styles[0][0], '<link rel="stylesheet" href="board.css">');
html = html.replace(scripts[0][0], '<script src="board.js" defer></script>');

const manifest = {
  manifest_version: 3,
  name: `Canban ${pkg.version}`,
  version: pkg.version,
  description: 'Codex / Claude Code のセッションをカンバンで管理します。',
  permissions: ['nativeMessaging'],
  background: { service_worker: 'service-worker.js' },
  action: { default_title: `Canban ${pkg.version}` },
  icons: { 128: 'canban.png' },
};

fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
fs.writeFileSync(path.join(outDir, 'board.html'), html);
fs.writeFileSync(path.join(outDir, 'board.css'), `${css}\n`);
fs.writeFileSync(path.join(outDir, 'board.js'), `${js}\n`);
fs.copyFileSync(path.join(root, 'chrome', 'service-worker.js'), path.join(outDir, 'service-worker.js'));
fs.copyFileSync(path.join(root, 'assets', 'canban.png'), path.join(outDir, 'canban.png'));
fs.copyFileSync(path.join(root, 'assets', 'fonts', 'noto-sans-jp.woff2'), path.join(outDir, 'noto-sans-jp.woff2'));
fs.copyFileSync(path.join(root, 'assets', 'fonts', 'OFL.txt'), path.join(outDir, 'NotoSansJP-OFL.txt'));
if (branchMode) {
  const files = ['manifest.json', 'board.html', 'board.css', 'board.js', 'service-worker.js', 'canban.png', 'noto-sans-jp.woff2', 'NotoSansJP-OFL.txt'];
  const hashes = Object.fromEntries(files.map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(outDir, f))).digest('hex')]));
  const info = { name: pkg.name, version: pkg.version, branch: branchName, safeBranch, builtAt: new Date().toISOString(), files: hashes };
  fs.writeFileSync(path.join(outDir, 'build-info.json'), `${JSON.stringify(info, null, 2)}\n`);
}
process.stdout.write(`${outDir}\n`);
