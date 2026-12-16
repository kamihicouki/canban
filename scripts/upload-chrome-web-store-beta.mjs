#!/usr/bin/env node
import { publishChromeWebStore } from './publish-chrome-web-store.mjs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const stableCanbanId = 'kmnkdbmckholannmfhjfmceofmjdbndh';
const extensionId = /^[a-p]{32}$/;

export async function uploadBeta({ env = process.env, repoVersion, fetchImpl, log } = {}) {
  if (env.GITHUB_EVENT_NAME !== 'workflow_dispatch' || env.GITHUB_REF !== 'refs/heads/main') {
    throw new Error('Canban BETA upload is manual and only allowed from main');
  }
  const beta = env.CWS_BETA_EXTENSION_ID;
  const stable = env.CWS_PRODUCTION_EXTENSION_ID;
  if (!extensionId.test(beta || '') || !extensionId.test(stable || '') || beta === stable || beta === stableCanbanId) {
    throw new Error('Set a separate Canban BETA extension ID and the production extension ID');
  }
  if (env.CWS_MODE && env.CWS_MODE !== 'upload') throw new Error('Canban BETA CI never submits or publishes');
  const zip = env.CWS_PACKAGE_PATH;
  if (!path.isAbsolute(zip || '')) throw new Error('Expected an absolute BETA package path');
  const checksum = createHash('sha256').update(fs.readFileSync(zip)).digest('hex');
  if (checksum !== env.CWS_PACKAGE_SHA256) throw new Error('BETA ZIP checksum mismatch');
  const manifest = JSON.parse(execFileSync('unzip', ['-p', zip, 'manifest.json'], { encoding: 'utf8' }));
  if (manifest.name !== 'Canban BETA' ||
      !manifest.description?.startsWith('THIS EXTENSION IS FOR BETA TESTING.') ||
      manifest.version !== repoVersion) throw new Error('ZIP is not the expected Canban BETA artifact');

  const result = await publishChromeWebStore({
    env: { ...env, CWS_EXTENSION_ID: beta, CWS_MODE: 'upload', CWS_PACKAGE_VERSION: repoVersion },
    fetchImpl,
    log,
  });
  return { state: result.state, version: repoVersion, sha256: checksum, extensionId: beta, sourceSha: env.GITHUB_SHA };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const repoVersion = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
    const receipt = await uploadBeta({ repoVersion });
    if (process.env.CWS_REPORT_PATH) fs.writeFileSync(process.env.CWS_REPORT_PATH, JSON.stringify(receipt, null, 2) + '\n');
    if (process.env.GITHUB_STEP_SUMMARY) {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,
        `Canban BETA ${receipt.version}: **${receipt.state}**\n\nDashboard submission and Private visibility are not changed by CI.\n`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
