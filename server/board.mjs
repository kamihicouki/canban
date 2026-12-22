import path from 'node:path';
import { normalizeClaudeExecution } from './accounts.mjs';
import { sessionActions } from './session-actions.mjs';
import { capabilitiesFor, compactCapabilities } from './source-capabilities.mjs';
import { sessionSourceView, compactSourceView } from './source-model.mjs';
import { leaderFor } from './leader.mjs';
// Combines read-only session listings (local + enabled remote hosts) with the
// Canban store into a board snapshot.
import { listCodexSessions, findCodexSession, codexMessagesFromRecords, readCodexSideChat } from './sources/codex.mjs';
import { listClaudeSessions, claudeMessagesFromRecords } from './sources/claude.mjs';
import {
  listAntigravitySessions,
  listGeminiSessions,
  listCursorSessions,
  listChatGptSessions,
  listGrokSessions,
  multiAgentSessionMessages,
} from './sources/multi-agents.mjs';
import { exists, rolloutFile } from './sources/readonly.mjs';
import { readLines, itemsFor, foldResults, FEED_ITEMS } from './feed.mjs';
import { permissionFor } from './permissions.mjs';
import { RequestStore, requestSummary } from './requests.mjs';
import { listRemoteHosts } from './sources/remotes.mjs';
import { codexAppState, annotateCodexApp, codexProjectList } from './sources/codex-app.mjs';
import { mergeDotSessions, matchesDotScope, isCloudSession, CLOUD_OPERATION_REASON } from './sources/codex-dots.mjs';
import { LOCAL_HOST } from './sources/util.mjs';
import { RemotePool } from './remote/pool.mjs';
import { launchInfo } from './agents.mjs';
import { claudeResumeAccounts, groupClaudeResumeAccounts } from './claude-handoff.mjs';
import { installedTerminals } from './launcher.mjs';
import { workObservation } from './skydive.mjs';
import { manualTaskSessionState } from './card-relations.mjs';
import { annotateStatus, STATUSES } from './status.mjs';
import { currentLimits, cardSignals, limitsByAccount } from './signals.mjs';
import { configureAccounts, accountsView, accountName } from './accounts.mjs';
import { matchesAccount, withAccountNote } from './accounts-mcp.mjs';
import { effectiveTaskContext } from './task-context.mjs';
import { normalizeSourceSelections, categoryBindingConflicts, resolveCategory } from './category-bindings.mjs';
import { sourceRelationsForTask, matchesSourceFilters, sourceFacetsForCards, plannedSourceRelations, legacyMatches, normalizeWorkingFolder, matchesWorkingFolder } from './source-filters.mjs';

import { peekGit, refreshGit } from './gitlive.mjs';
import { RuleEngine, replayRule } from './rules.mjs';
import { PrService, resolveRepoContext, resolveRepoContextSync } from './git.mjs';
import { SearchIndex } from './search.mjs';
import { resolveDirectory } from './store.mjs';
import { perf } from './perf.mjs';
import { exchangeIndex } from './exchanges.mjs';
import { createSourceReadCache } from './source-read-cache.mjs';
import { taskHandoffSummary } from './task-handoff.mjs';
import { originExcerptState } from './session-origin.mjs';
import { publishTaskContexts, taskContextScope } from './task-context-cache.mjs';
import { createSessionDetailLookup, sessionSnapshotKey, matchingSessionSnapshot } from './session-detail-lookup.mjs';

const LOCAL_TTL_MS = 4000;
const localSourceReads = createSourceReadCache(readLocalSessions, { ttlMs: LOCAL_TTL_MS });
let lastSessionSnapshot = null;
export const pool = new RemotePool();
// On a cold start the board shows local sessions after this long; remote ones follow (pool.onLate).
const REMOTE_FIRST_WAIT_MS = 1500;
export const prs = new PrService();
const PR_WINDOW_MS = 30 * 86400e3; // look up PRs for sessions active in the last 30 days

// The live watcher saw a change the listing must pick up (a new session, a desktop rename).
export function dropLocalCache() {
  localSourceReads.drop();
}

export const KNOWN_AGENTS = ['codex', 'claude', 'gemini', 'antigravity', 'cursor', 'chatgpt', 'grok'];
export const KNOWN_SURFACES = ['cli', 'desktop', 'ide', 'cloud'];

export function inferSurface(s) {
  if (s?.surface && KNOWN_SURFACES.includes(s.surface)) return s.surface;
  if (isCloudSession(s) || s?.host?.cloud) return 'cloud';
  if (s?.desktopSessionId || /desktop/i.test(s?.entrypoint || '') || s?.agent === 'chatgpt') return 'desktop';
  if (/ide|antigravity|cursor-ide|vscode/i.test(s?.entrypoint || '') || s?.agent === 'antigravity') return 'ide';
  return 'cli';
}

export function dirNameOf(cwd) {
  if (typeof cwd !== 'string') return null;
  const clean = cwd.trim().replace(/\/+$/, '');
  if (!clean || clean === '/') return null;
  return path.basename(clean) || null;
}

export function envKeyOf(s) {
  if (isCloudSession(s) || inferSurface(s) === 'cloud' || s?.host?.cloud === true) return 'cloud';
  if (s?.host?.id && s.host.id !== 'local') return s.host.id;
  return 'local';
}

const cleanRepoName = (v) => (v && v !== 'outside-of-project' ? String(v).trim() || null : null);
const sessionRepoName = (s) => cleanRepoName(s?.repoName) || cleanRepoName(s?.project);
export const worktreeKeyOf = (repoName, worktreeName) => (worktreeName ? `${cleanRepoName(repoName) || '-'}/${worktreeName}` : null);

function localSessions(options = {}) { return localSourceReads.get(options); }
async function readLocalSessions() {
  const [codex, claude, antigravity, gemini, cursor, chatgpt, grok] = await Promise.all([
    perf.timed('codex.list', () => listCodexSessions()),
    perf.timed('claude.list', () => listClaudeSessions()),
    perf.timed('antigravity.list', () => listAntigravitySessions()),
    perf.timed('gemini.list', () => listGeminiSessions()),
    perf.timed('cursor.list', () => listCursorSessions()),
    perf.timed('chatgpt.list', () => listChatGptSessions()),
    perf.timed('grok.list', () => listGrokSessions()),
  ]);
  const allLocal = [
    ...codex.sessions,
    ...claude.sessions,
    ...antigravity.sessions,
    ...gemini.sessions,
    ...cursor.sessions,
    ...chatgpt.sessions,
    ...grok.sessions,
  ].map((s) => ({ ...s, surface: inferSurface(s) }));
  // 全エージェントで元リポジトリとディレクトリ名を補完し、記録済みのブランチやGitアンカーを活かす。
  await Promise.all(allLocal.map(async (s) => {
    if (s.cwd && !s.repoName) {
      const ctx = await resolveRepoContext(s.cwd);
      if (ctx.isWorktree) {
        s.repoRoot = ctx.repoRoot;
        s.repoName = ctx.repoName;
        s.worktreeName = ctx.worktreeName;
        if (!s.branch && ctx.branch) s.branch = ctx.branch;
      } else if (s.anchorRepoName && s.anchorWorktreeName) {
        s.repoRoot = s.anchorRepoRoot;
        s.repoName = s.anchorRepoName;
        s.worktreeName = s.anchorWorktreeName;
      } else if (ctx.isGit) {
        s.repoRoot = ctx.repoRoot;
        s.repoName = ctx.repoName;
        s.worktreeName = ctx.worktreeName;
        if (!s.branch && ctx.branch) s.branch = ctx.branch;
      } else if (s.anchorRepoName) {
        s.repoRoot = s.anchorRepoRoot;
        s.repoName = s.anchorRepoName;
        s.worktreeName = null;
      } else {
        s.repoRoot = ctx.repoRoot;
        s.repoName = ctx.repoName;
        s.worktreeName = ctx.worktreeName;
      }
    }
    s.dirName ||= dirNameOf(s.cwd);
  }));
  const value = {
    sessions: allLocal,
    errors: [codex.error, claude.error, antigravity.error, gemini.error, cursor.error, chatgpt.error, grok.error].filter(Boolean),
    codexAvailable: !codex.error,
    codexAttachedIds: codex.attachedIds,
  };
  return value;
}

export async function hostsWithState(state) {
  const remotes = await listRemoteHosts();
  return remotes.map((h) => ({ ...h, enabled: !!state.remoteHosts?.[h.id]?.enabled, status: pool.hostStatus(h.id) }));
}

// Called with the local sessions after every listing (the live watcher indexes them).
const sessionHooks = new Set();
export function onSessions(fn) {
  sessionHooks.add(fn);
  return () => sessionHooks.delete(fn);
}

export function allSessions(state, opts) {
  return perf.timed('sessions.all', () => allSessionsImpl(state, opts));
}

async function allSessionsImpl(state, { force = false } = {}) {
  if (configureAccounts(state.settings.accounts)) force = true; // homes changed: list again
  const hosts = await hostsWithState(state);
  const enabled = hosts.filter((h) => h.enabled);
  const localRead = localSessions({ force });
  const generation = localSourceReads.generation();
  const [local, remote] = await Promise.all([localRead, perf.timed('remote.list', () => pool.sessions(enabled, { force, waitMs: force ? Infinity : REMOTE_FIRST_WAIT_MS }))]);
  const app = await codexAppState();
  const all = mergeDotSessions([...local.sessions, ...remote], app, { includeCloud: local.codexAvailable, excludedIds: local.codexAttachedIds });
  annotateCodexApp(all, app); // Codex projects, pins and follow-ups kept by the Codex app
  await perf.timed('status', () => annotateStatus(all));
  for (const fn of sessionHooks) fn(local.sessions);
  const now = Date.now();
  await prs.annotate(all.filter((s) => !isCloudSession(s) && ((s.updatedAt || 0) >= now - PR_WINDOW_MS || state.cards[s.id]?.listId)));
  const errors = [...local.errors];
  for (const h of enabled) {
    const st = pool.hostStatus(h.id);
    if (st.state === 'error' && st.error) errors.push(`${h.label}: ${st.error}`);
  }
  const cloudHosts = [...new Map(all.filter(isCloudSession).map(s => [s.host.id, { ...s.host, enabled: true }])).values()];
  const result = { sessions: all, errors, hosts: [...hosts, ...cloudHosts], app };
  if (generation === localSourceReads.generation()) lastSessionSnapshot = { sessions: all, at: Date.now(), generation, key: sessionSnapshotKey(state) };
  return result;
}

// Cards without an explicit order sort by recency: newest at the top.
export function effectiveOrder(session, card) {
  return typeof card?.order === 'number' ? card.order : -(session.updatedAt || 0);
}

const dirView = (d) => (d ? { id: d.id, name: d.name, color: d.color } : null);
function matchesDirectory(f, dir) {
  if (!f.directory) return true;
  return f.directory === '__none' ? !dir : dir?.id === f.directory;
}


function sessionKindOf(session) {
  if (session.subagent) return 'subagent';
  if (session.createdParentId || session.threadSource === 'agent_created_thread') return 'created';
  return 'session';
}

function sessionCardStates(sessions, state) {
  const receiptsBySession = new Map();
  for (const card of Object.values(state.cards)) for (const receipt of card.launchReceipts || []) {
    if (receipt.status !== 'confirmed') continue;
    const sessionId = receipt.sessionId;
    if (!sessionId) continue;
    if (!receiptsBySession.has(sessionId)) receiptsBySession.set(sessionId, []);
    receiptsBySession.get(sessionId).push(receipt);
  }
  return sessions.map(session => {
    const launchReceipts = receiptsBySession.get(session.id) || [];
    return { ...session, sessionKind: sessionKindOf(session), launchReceipts, sourceView: sessionSourceView(session, {}, launchReceipts) };
  }); // archive and deletion belong exclusively to the agent
}

function matches(session, card, f, labelsById, hits, dir) {
  if (f.cardKind === 'task') return false;
  if (!matchesDotScope(session, f.dotScope)) return false;
  if (f.agent && f.agent !== 'all' && session.agent !== f.agent) return false;
  if (f.host && envKeyOf(session) !== f.host) return false;
  if (f.account && !matchesAccount(f.account, session)) return false;
  if (!matchesSourceFilters((session.sourceView || sessionSourceView(session)).relations, f.sourceFilters)) return false;
  if (f.project && !legacyMatches(session, 'project', f.project)) return false;
  if (f.folder && !legacyMatches(session, 'folder', f.folder)) return false;
  if (!matchesWorkingFolder(session, null, f.workingFolder)) return false;
  if (f.section && (f.section === '__none' ? session.codexSection : session.codexSection?.id !== f.section)) return false;
  if (!matchesDirectory(f, dir)) return false;
  if (f.repo) {
    const r = sessionRepoName(session);
    if (f.repo === '__none' ? r : !r || r.toLowerCase() !== f.repo.toLowerCase()) return false;
  }
  if (f.worktree) {
    const wt = worktreeKeyOf(sessionRepoName(session), session.worktreeName);
    if (f.worktree === '__only' ? !wt : f.worktree === '__none' ? wt : wt !== f.worktree) return false;
  }
  if (f.dirName) {
    const dn = session.dirName || dirNameOf(session.cwd);
    if (f.dirName === '__none' ? dn : dn !== f.dirName) return false;
  }
  if (f.label && (f.label === '__none' ? card?.labels?.length : !card?.labels?.includes(f.label))) return false;
  if (f.status && (session.statusKnown === false || (session.status || 'idle') !== f.status)) return false;
  if (!f.includeArchived && session.archived) return false;
  if (!f.includeSubagents && session.subagent) return false;
  if (f.pinnedOnly && !session.pinnedInAgent) return false;
  // Sessions the user placed on the board stay visible regardless of age.
  if (f.days && !card?.listId && (session.updatedAt || 0) < Date.now() - f.days * 86400000) return false;
  if (f.q) {
    const q = f.q.toLowerCase();
    const labelNames = (card?.labels || []).map((id) => labelsById.get(id)?.name || '');
    const hay = [session.title, session.preview, session.project, session.repoName, session.worktreeName, session.dirName, dir?.name, session.branch, session.cwd, session.host?.label, card?.note, ...labelNames]
      .filter(Boolean)
      .join('\n')
      .toLowerCase();
    if (!hay.includes(q) && !hits?.has(session.id)) return false;
  }
  return true;
}

export function taskCrossContext(t, links = []) {
  const ctxObj = t.context || {};
  const hasExplicitRepo = Object.hasOwn(ctxObj, 'repo');
  const explicitRepo = hasExplicitRepo ? cleanRepoName(ctxObj.repo) : undefined;
  const hasExplicitDir = Object.hasOwn(ctxObj, 'dirName');
  const explicitDir = hasExplicitDir ? (ctxObj.dirName || null) : undefined;
  const targetCtx = t.target?.cwd ? resolveRepoContextSync(t.target.cwd) : null;
  const targetGitRepo = (targetCtx?.isGit || targetCtx?.isWorktree) ? cleanRepoName(targetCtx.repoName) : null;
  const legacyProjRepo = !hasExplicitRepo ? cleanRepoName(ctxObj.project) : null;
  const fallbackRepo = targetGitRepo || legacyProjRepo || dirNameOf(t.target?.cwd);
  const repoNames = [...new Set(links.map((x) => sessionRepoName(x)).filter(Boolean))];
  const repoRoots = [...new Set(links.map((x) => x.repoRoot).filter(Boolean))];
  const chosenRepo = hasExplicitRepo
    ? explicitRepo
    : (repoNames.length === 1 ? repoNames[0] : (links.length === 0 ? fallbackRepo : null));
  const wtPairs = [...new Set(links.map((x) => x.worktreeName ? `${sessionRepoName(x) || '__norepo__'}/${x.worktreeName}` : '__none__'))];
  const rawSingleWt = links.length > 0
    ? (wtPairs.length === 1 && wtPairs[0] !== '__none__' ? { repo: sessionRepoName(links[0]), wt: links[0].worktreeName } : null)
    : (targetCtx?.worktreeName ? { repo: targetGitRepo, wt: targetCtx.worktreeName } : null);
  const singleWt = rawSingleWt && (!hasExplicitRepo || (chosenRepo && rawSingleWt.repo && chosenRepo.toLowerCase() === rawSingleWt.repo.toLowerCase()))
    ? rawSingleWt.wt
    : null;
  const folderFallback = !hasExplicitDir
    ? (ctxObj.folder && !ctxObj.folder.startsWith('/') ? ctxObj.folder : dirNameOf(ctxObj.folder))
    : null;
  const linkDirs = [...new Set(links.map((x) => x.dirName || dirNameOf(x.cwd)).filter(Boolean))];
  const chosenDir = hasExplicitDir
    ? explicitDir
    : (dirNameOf(t.target?.cwd) || (linkDirs.length === 1 ? linkDirs[0] : null) || folderFallback || null);
  const linkEnvs = [...new Set(links.map((x) => envKeyOf(x)))];
  const explicitHost = Object.hasOwn(ctxObj, 'host') ? ctxObj.host : undefined;
  const targetEnv = (t.target?.hostId === 'cloud' || t.target?.runOn === 'cloud') ? 'cloud' : (t.target?.hostId || 'local');
  const environmentKey = explicitHost !== undefined
    ? (explicitHost || 'local')
    : links.length > 0
      ? (linkEnvs.length === 1 ? linkEnvs[0] : (t.target?.hostId || 'local'))
      : targetEnv;
  return {
    repoName: chosenRepo,
    repoRoot: repoRoots.length === 1 ? repoRoots[0] : (links.length === 0 ? (targetCtx?.repoRoot || t.target?.cwd || null) : null),
    worktreeName: singleWt,
    dirName: chosenDir,
    environmentKey,
  };
}

function taskReposOf(t, links, cross = taskCrossContext(t, links)) {
  const ctxObj = t.context || {};
  if (Object.hasOwn(ctxObj, 'repo')) {
    const r = cleanRepoName(ctxObj.repo);
    return r ? [r] : [];
  }
  const targetCtx = t.target?.cwd ? resolveRepoContextSync(t.target.cwd) : null;
  const targetGitRepo = (targetCtx?.isGit || targetCtx?.isWorktree) ? cleanRepoName(targetCtx.repoName) : null;
  const targetRepo = targetGitRepo || cleanRepoName(ctxObj.project) || dirNameOf(t.target?.cwd);
  const raw = links.length
    ? [targetGitRepo || cleanRepoName(ctxObj.project), cross.repoName, ...links.map((s) => sessionRepoName(s))]
    : [targetRepo, cross.repoName];
  const seen = new Set(), out = [];
  for (const r of raw) {
    if (!r) continue;
    const k = r.toLowerCase();
    if (!seen.has(k)) { seen.add(k); out.push(r); }
  }
  return out;
}

function taskDirNamesOf(t, links, cross = taskCrossContext(t, links)) {
  const ctxObj = t.context || {};
  if (Object.hasOwn(ctxObj, 'dirName')) {
    const d = ctxObj.dirName ? String(ctxObj.dirName).trim() : '';
    return d ? [d] : [];
  }
  const folderFallback = ctxObj.folder && !ctxObj.folder.startsWith('/') ? ctxObj.folder : dirNameOf(ctxObj.folder);
  return [...new Set([
    cross.dirName,
    dirNameOf(t.target?.cwd),
    folderFallback,
    ...links.map((s) => s.dirName || dirNameOf(s.cwd)),
  ].filter(Boolean))];
}

function taskWorktreesOf(t, links) {
  const map = new Map();
  const add = (rName, wtName) => {
    const wtKey = worktreeKeyOf(rName, wtName);
    if (wtKey && !map.has(wtKey)) map.set(wtKey, { key: wtKey, name: `${rName || '-'} / ${wtName}`, repoName: rName || null, worktreeName: wtName });
  };
  for (const s of links) add(sessionRepoName(s), s.worktreeName);
  if (t.target?.cwd) {
    const tCtx = resolveRepoContextSync(t.target.cwd);
    if (tCtx?.worktreeName) add(cleanRepoName(tCtx.repoName), tCtx.worktreeName);
  }
  return [...map.values()];
}

export function matchesTask(t, links, status, f, labelsById, dir) {
  if (f.cardKind === 'session') return false;
  if (!matchesSourceFilters([...sourceRelationsForTask(links), ...plannedSourceRelations(t.sourceContext)], f.sourceFilters)) return false;
  if (!matchesWorkingFolder(t, links, f.workingFolder)) return false;
  if (f.dotScope === 'only' && !links.some(s => s.dot)) return false;
  if (!matchesDirectory(f, dir)) return false;
  if (f.label && (f.label === '__none' ? t.labels?.length : !t.labels?.includes(f.label))) return false;
  if (f.status && status !== f.status) return false;
  const anyLink = (pred) => links.some(pred);
  if (f.pinnedOnly && !anyLink((s) => s.pinnedInAgent)) return false;
  const context = t.context || {};
  const cross = taskCrossContext(t, links);
  const match = (key, legacy) => !f[key] || (key === 'agent' && f[key] === 'all') ||
    (Object.hasOwn(context, key) ? (f[key] === '__none' ? !context[key] : context[key] === f[key]) : legacy());
  if (!match('folder', () => anyLink(s => legacyMatches(s, 'folder', f.folder)))) return false;
  if (!match('section', () => anyLink(s => f.section === '__none' ? !s.codexSection : s.codexSection?.id === f.section))) return false;
  if (!match('agent', () => anyLink(s => s.agent === f.agent) || t.target?.agent === f.agent || t.context?.account?.split(':')[0] === f.agent)) return false;
  if (f.host) {
    if (Object.hasOwn(context, 'host')) {
      if (f.host === '__none' ? context.host : context.host !== f.host) return false;
    } else {
      const ok = links.length
        ? (anyLink((s) => envKeyOf(s) === f.host) || (!!t.target?.hostId && t.target.hostId === f.host))
        : (cross.environmentKey === f.host);
      if (!ok) return false;
    }
  }
  if (!match('account', () => anyLink(s => matchesAccount(f.account, s)))) return false;
  if (!match('project', () => anyLink(s => s.project === f.project))) return false;
  if (f.repo) {
    const repos = taskReposOf(t, links, cross);
    const ok = f.repo === '__none' ? repos.length === 0 : repos.some((r) => r.toLowerCase() === f.repo.toLowerCase());
    if (!ok) return false;
  }
  if (f.worktree) {
    const wts = taskWorktreesOf(t, links);
    const ok = f.worktree === '__only' ? wts.length > 0 : f.worktree === '__none' ? wts.length === 0 : wts.some((w) => w.key === f.worktree);
    if (!ok) return false;
  }
  if (f.dirName) {
    const dirs = taskDirNamesOf(t, links, cross);
    const ok = f.dirName === '__none' ? dirs.length === 0 : dirs.includes(f.dirName);
    if (!ok) return false;
  }
  if (f.q) {
    const q = f.q.toLowerCase();
    const hay = [t.title, t.description, t.note, cross.repoName, cross.worktreeName, cross.dirName, dir?.name, ...Object.values(effectiveTaskContext(t, links)), ...(t.labels || []).map((id) => labelsById.get(id)?.name || ''), ...links.map((s) => s.title)]
      .filter(Boolean).join('\n').toLowerCase();
    if (!hay.includes(q)) return false;
  }
  return true;
}

export function normalizeFilters(f = {}) {
  const days = f.days === 0 || f.days === '0' ? 0 : Number(f.days ?? 30);
  return {
    agent: KNOWN_AGENTS.includes(f.agent) ? f.agent : 'all',
    host: typeof f.host === 'string' && f.host ? f.host : null,
    account: typeof f.account === 'string' && f.account ? f.account : null,
    sourceFilters: normalizeSourceSelections(f.sourceFilters || []),
    cardKind: ['task', 'session'].includes(f.cardKind) ? f.cardKind : 'all',
    project: f.project || null,
    folder: typeof f.folder === 'string' && f.folder ? f.folder : null,
    workingFolder: normalizeWorkingFolder(f.workingFolder),
    section: typeof f.section === 'string' && f.section ? f.section : null,
    directory: typeof f.directory === 'string' && f.directory ? f.directory : null,
    repo: typeof f.repo === 'string' && f.repo.trim() ? f.repo.trim() : null,
    worktree: typeof f.worktree === 'string' && f.worktree.trim() ? f.worktree.trim() : null,
    dirName: typeof f.dirName === 'string' && f.dirName.trim() ? f.dirName.trim() : null,
    label: typeof f.label === 'string' && f.label ? f.label : null,
    status: STATUSES.includes(f.status) ? f.status : null,
    q: typeof f.q === 'string' ? f.q.trim() : '',
    includeArchived: !!f.includeArchived,
    includeSubagents: !!f.includeSubagents,
    dotScope: ['all', 'only'].includes(f.dotScope) ? f.dotScope : 'exclude',
    includeHidden: !!f.includeHidden,
    pinnedOnly: !!f.pinnedOnly,
    groupBranch: !!f.groupBranch,
    fulltext: !!f.fulltext,
    days: Number.isFinite(days) && days > 0 ? days : 0,
  };
}

function hostView(h) {
  if (h.cloud) return { ...h, status: { state: 'cached' } };
  return { id: h.id, alias: h.alias, label: h.label, local: false, enabled: h.enabled, status: pool.hostStatus(h.id) };
}

const searches = new Map();
export function searchFor(store) {
  if (!searches.has(store.dir)) searches.set(store.dir, new SearchIndex(store.dir));
  return searches.get(store.dir);
}

// Background indexing step for full-text search (local sessions).
export function tickSearch(...args) {
  return perf.timed('tick.search', () => tickSearchImpl(...args));
}

async function tickSearchImpl(store) {
  const state = (await store.load());
  const { sessions } = await allSessions(state);
  return searchFor(store).step(sessions);
}

// Full-text hits: id -> snippet (local index + enabled remote hosts).
async function fullTextHits(store, q, hosts, errors = []) {
  const hits = new Map();
  try { for (const row of searchFor(store).query(q, 300, { strict: true })) hits.set(row.id, row.snippet); }
  catch (error) { errors.push(`ローカルの本文検索に失敗しました（${error?.message || '取得不能'}）`); }
  const enabled = hosts.filter((h) => h.enabled && !h.cloud);
  const remote = await Promise.all(enabled.map((h) => pool.search(h, q).catch(error => { errors.push(`${h.label || h.alias || h.id}: 本文検索に失敗しました（${error?.message || '取得不能'}）`); return new Set(); })));
  for (const ids of remote) for (const id of ids) if (!hits.has(id)) hits.set(id, null);
  return hits;
}

const engines = new WeakMap();
function engineFor(store) {
  if (!engines.has(store)) engines.set(store, new RuleEngine(store));
  return engines.get(store);
}

function listResolver(state) {
  const ids = new Set(state.lists.map((l) => l.id));
  return (id) => {
    const l = state.cards[id]?.listId;
    return l && ids.has(l) ? l : state.defaultListId;
  };
}

// ---- task cards ----------------------------------------------------------
export function taskEntries(state) {
  return Object.entries(state.cards).filter(([, c]) => c.kind === 'task');
}

// session id -> task id for sessions linked to a task card
export function linkedToTask(state) {
  const m = new Map();
  for (const [id, t] of taskEntries(state)) for (const sid of t.links || []) m.set(sid, id);
  return m;
}

const PENDING_MS = 3600e3;
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const sameCwd = (a, b) => !!a && !!b && a.replace(/\/+$/, '') === b.replace(/\/+$/, '');

// Match sessions started from task cards ("pending" launches) to the sessions that appeared.
export function matchPending(state, sessions) {
  const used = new Set(linkedToTask(state).keys());
  const resolved = [];
  for (const [taskId, t] of taskEntries(state)) {
    for (const p of t.pending || []) {
      const head = norm(p.prompt).slice(0, 40);
      const cands = sessions
        .filter((s) =>
          !used.has(s.id) &&
          s.agent === p.agent &&
          (s.host?.local === false ? s.host.id : 'local') === (p.hostId || 'local') &&
          (s.createdAt || 0) >= p.startedAt - 10e3 &&
          (s.createdAt || 0) <= p.startedAt + PENDING_MS &&
          (sameCwd(s.cwd, p.cwd) || (head && norm(s.preview).startsWith(head))))
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      if (cands[0]) {
        used.add(cands[0].id);
        resolved.push({ taskId, sessionId: cands[0].id, startedAt: p.startedAt });
      }
    }
  }
  return resolved;
}

// Evaluate the automatic-move rules against current statuses and apply the moves.
// A session linked to a task card moves the task card instead.
export async function runRules(store, state, sessions, now = Date.now(), { ruleId } = {}) {
  // Explicit user actions work on every client, including a background follower.
  if (ruleId !== undefined) return runRulesOwned(store, state, sessions, now, ruleId);
  return await leaderFor(store.dir).run(() => runRulesOwned(store, state, sessions, now)) || [];
}

async function runRulesOwned(store, state, sessions, now, ruleId) {
  state = await store.load();
  sessions = sessionCardStates(sessions, state);
  const rule = ruleId === undefined ? null : state.settings.rules.find((r) => r.id === ruleId);
  if (ruleId !== undefined && !rule) throw new Error('自動化が見つかりません');
  if (rule && !state.lists.some((l) => l.id === rule.toListId)) throw new Error('移動先のリストが見つかりません');
  const toTask = linkedToTask(state);
  const baseListOf = listResolver(state);
  const listOf = (id) => baseListOf(toTask.get(id) || id);
  const tops = new Map();
  for (const s of sessions) {
    const l = listOf(s.id);
    const o = effectiveOrder(s, state.cards[toTask.get(s.id) || s.id]);
    if (!tops.has(l) || o < tops.get(l)) tops.set(l, o);
  }
  for (const [, task] of taskEntries(state)) {
    const l = task.listId || state.defaultListId;
    const o = effectiveOrder({ updatedAt: task.createdAt }, task);
    if (!tops.has(l) || o < tops.get(l)) tops.set(l, o);
  }
  const args = {
    rules: state.settings.rules,
    sessions,
    listOf,
    topOrder: (l) => {
      const o = (tops.get(l) ?? 1000) - 1000;
      tops.set(l, o);
      return o;
    },
    now,
  };
  const moves = rule ? replayRule({ ...args, rule }) : await engineFor(store).evaluate(args);
  const seen = new Set();
  const mapped = [];
  for (const m of moves) {
    const cardId = toTask.get(m.cardId) || m.cardId;
    if (seen.has(cardId)) continue;
    seen.add(cardId);
    mapped.push({ ...m, cardId });
  }
  return store.applyAutoMoves(mapped, { rule });
}

// Background evaluation so rules work while the board is closed.
export function tickRules(...args) {
  return perf.timed('tick.rules', () => tickRulesImpl(...args));
}

async function tickRulesImpl(store) {
  let state = (await store.load());
  const pendingTasks = taskEntries(state).some(([, t]) => t.pending?.length);
  if (!pendingTasks && !state.settings.rules.some((r) => r.enabled)) return [];
  const { sessions: sourceSessions } = await allSessions(state);
  const sessions = sessionCardStates(sourceSessions, state);
  if ((await store.resolvePending(matchPending(state, sessions))).length) state = (await store.load());
  return runRules(store, state, sessions);
}

export function buildBoard(...args) {
  return perf.timed('buildBoard', () => buildBoardImpl(...args));
}

async function buildBoardImpl(store, rawFilters = {}, { force = false, readOnly = false, includeLinkedSessions = false } = {}) {
  const filters = normalizeFilters(rawFilters);
  const loopSummaries = await store.loopSummaries();
  let state = (await store.load());
  // Derive shared context from this normal listing only; get_task never starts
  // another provider scan. Fence settings changes while the listing is in flight.
  const taskContextObservedAt = Date.now();
  let taskContextKey = null;
  try { taskContextKey = taskContextScope(store.dir, state); } catch { /* Optional cache cannot fail board acquisition. */ }
  const { sessions: sourceSessions, errors, hosts, app } = await allSessions(state, { force });
  const sessions = sessionCardStates(sourceSessions, state);
  await exchangeIndex.sync(sessions);
  if (!readOnly) {
    if ((await store.resolvePending(matchPending(state, sessions))).length) state = (await store.load());
    if ((await runRules(store, state, sessions)).length) state = (await store.load());
  }
  const byId = new Map(sessions.map((x) => [x.id, x]));
  const toTask = linkedToTask(state);
  const hits = filters.fulltext && [...filters.q].length >= 3 ? await fullTextHits(store, filters.q, hosts, errors) : null;
  if (!readOnly && state.settings.seenAllAt == null) {
    await store.markAllSeen(); // first run: nothing is "new" yet
    state = (await store.load());
  }
  const seenAll = state.settings.seenAllAt || 0;
  if (taskContextKey) publishTaskContexts(store.dir, state, sessions, { now: taskContextObservedAt, scope: taskContextKey });
  const statusCounts = Object.fromEntries(STATUSES.map((k) => [k, 0]));
  const { requests: allRequests, paused } = (await requestsFor(store.dir).load());
  const reqs = requestSummary(allRequests, paused);
  for (const [cardId, pause] of Object.entries(paused || {})) {
    reqs.set(cardId, { ...(reqs.get(cardId) || { queued: 0, running: false }), paused: true, pauseReason: pause.reason || null, pausedAt: pause.at || null });
  }
  const labelsById = new Map(state.labels.map((l) => [l.id, l]));
  const listIds = new Set(state.lists.map((l) => l.id));
  const listOf = listResolver(state);
  const buckets = new Map(state.lists.map((l) => [l.id, []]));
  const projects = new Map();
  const folders = new Map(); // folder names hidden behind a Codex project
  const sections = new Map(); // Codex sidebar sections
  const dirCounts = new Map();
  const hostCounts = new Map();
  const repoCounts = new Map();
  const worktreeCounts = new Map();
  const dirNameCounts = new Map();
  let cloudCount = 0;
  const visible = [];

  for (const s of sessions) {
    const card = state.cards[s.id];
    const visibleKind = matchesDotScope(s, filters.dotScope) && (filters.includeSubagents || !s.subagent) && (filters.includeArchived || !s.archived);
    if (visibleKind) statusCounts[s.status || 'idle']++;
    if (s.project && visibleKind) projects.set(s.project, (projects.get(s.project) || 0) + 1);
    if (s.folder && s.folder !== s.project && visibleKind) folders.set(s.folder, (folders.get(s.folder) || 0) + 1);
    if (s.codexSection) sections.set(s.codexSection.id, { ...s.codexSection, count: (sections.get(s.codexSection.id)?.count || 0) + 1 });
    if (visibleKind) {
      visible.push(s);
      hostCounts.set(s.host?.id || 'local', (hostCounts.get(s.host?.id || 'local') || 0) + 1);
      if (!toTask.has(s.id)) {
        if (envKeyOf(s) === 'cloud') cloudCount++;
        const rName = sessionRepoName(s);
        if (rName) {
          const rKey = rName.toLowerCase();
          const cur = repoCounts.get(rKey) || { name: rName, count: 0, running: 0, waiting: 0 };
          cur.count++;
          if (s.status === 'running') cur.running++;
          if (s.status === 'waiting') cur.waiting++;
          repoCounts.set(rKey, cur);
        }
        const wtKey = worktreeKeyOf(rName, s.worktreeName);
        if (wtKey) {
          const cur = worktreeCounts.get(wtKey) || { key: wtKey, name: `${rName || '-'} / ${s.worktreeName}`, repoName: rName || null, worktreeName: s.worktreeName, count: 0, running: 0, waiting: 0 };
          cur.count++;
          if (s.status === 'running') cur.running++;
          if (s.status === 'waiting') cur.waiting++;
          worktreeCounts.set(wtKey, cur);
        }
        const dn = s.dirName || dirNameOf(s.cwd);
        if (dn) dirNameCounts.set(dn, (dirNameCounts.get(dn) || 0) + 1);
      }
    }
    const dir = resolveDirectory(state, card, s.cwd, s);
    if (visibleKind && !toTask.has(s.id)) dirCounts.set(dir?.id || '__none', (dirCounts.get(dir?.id || '__none') || 0) + 1);
    if (!includeLinkedSessions && toTask.has(s.id)) continue; // shown inside its task card except in cross-board search
    if (!matches(s, card, filters, labelsById, hits, dir)) continue;
    const listId = listOf(s.id);
    const kids = (s.children || []).map((id) => byId.get(id)).filter(Boolean);
    const createdKids = (s.createdChildren || []).map((id) => byId.get(id)).filter(Boolean);
    const createdParentSession = s.createdParentId ? byId.get(s.createdParentId) : null;
    const createdParent = s.createdParentId ? (createdParentSession ? {
      id: s.createdParentId,
      title: createdParentSession.title,
      status: createdParentSession.status || 'idle',
      statusKnown: createdParentSession.statusKnown !== false,
      listId: listOf(createdParentSession.id),
      archived: !!createdParentSession.archived,
      available: true,
    } : {
      id: s.createdParentId,
      title: null,
      status: 'idle',
      statusKnown: false,
      listId: null,
      archived: false,
      available: false,
    }) : null;
    const createdChats = createdKids.length ? {
      total: createdKids.length,
      running: createdKids.filter((k) => k.status === 'running').length,
      waiting: createdKids.filter((k) => k.status === 'waiting').length,
      completed: createdKids.filter((k) => k.status === 'completed').length,
      aborted: createdKids.filter((k) => k.status === 'aborted').length,
      children: createdKids.map((k) => ({
        id: k.id,
        title: k.title,
        status: k.status || 'idle',
        statusKnown: k.statusKnown !== false,
        listId: listOf(k.id),
        archived: !!k.archived,
        updatedAt: k.updatedAt,
      })),
    } : null;
    const launch = launchInfo(s);
    buckets.get(listId).push({
      id: s.id,
      agent: s.agent,
      surface: inferSurface(s),
      host: s.host?.local === false ? { id: s.host.id, alias: s.host.alias, label: s.host.label } : null,
      environmentKey: envKeyOf(s),
      account: s.account || null,
      home: s.home || null,
      title: s.title,
      project: s.project,
      repoRoot: s.repoRoot || null,
      repoName: sessionRepoName(s),
      worktreeName: s.worktreeName || null,
      dirName: s.dirName || dirNameOf(s.cwd),
      folder: s.folder,
      codexProject: s.codexProject || null,
      sourceView: compactSourceView(s.sourceView || sessionSourceView(s)),
      capabilities: compactCapabilities(capabilitiesFor({ session: s })),
      directory: dirView(dir),
      directoryId: card?.directoryId || null,
      cwd: s.cwd,
      branch: s.branch,
      model: s.model,
      createdAt: s.createdAt,
      updatedAt: s.updatedAt,
      archived: !!s.archived,
      canbanArchived: !!card?.archived,
      subagent: s.subagent,
      sessionKind: s.sessionKind,
      automation: s.automation,
      dot: s.dot || null,
      sourceKind: s.sourceKind || null,
      cloud: s.cloud || null,
      statusKnown: s.statusKnown !== false,
      preview: s.preview,
      prUrl: s.prUrl || null,
      canDesktop: !!launch.desktop,
      desktopExact: !!launch.desktop?.exact,
      order: effectiveOrder(s, card),
      labels: card?.labels || [],
      note: card?.note || '',
      slackRefs: card?.slackRefs || [],
      priority: card?.priority || null,
      due: card?.due || null,
      placed: !!card?.listId,
      status: s.status || 'idle',
      activity: s.activity || null,
      last: s.lastSaid || null,
      signals: cardSignals(s.signals),
      git: s.status === 'running' || s.status === 'waiting' ? peekGit(s.cwd) : null,
      unread: (s.updatedAt || 0) > Math.max(seenAll, card?.seenAt || 0),
      requests: reqs.get(s.id) || null,
      codexFollowUps: s.codexFollowUps || 0,
      pinnedInAgent: !!s.pinnedInAgent,
      codexSection: s.codexSection || null,
      autoMoved: card?.movedBy ? { ruleId: card.movedBy.ruleId, at: card.movedBy.at } : null,
      subagents: kids.length ? { total: kids.length, running: kids.filter((k) => k.status === 'running' || k.status === 'waiting').length } : null,
      createdParent,
      createdChats,
      exchanges: s.agent === 'codex' ? exchangeIndex.summary(s.id) : null,
      repo: s.repo || null,
      pr: prView(s.pr),
      snippet: hits?.get(s.id) || null,
    });
  }

  // Task cards: user-created cards that may have sessions linked to them.
  const now = Date.now();
  for (const [id, t] of taskEntries(state)) {
    const allLinks = [...new Set(t.links || [])].map((sid) => byId.get(sid)).filter(Boolean);
    const links = allLinks.filter(s => (filters.includeArchived || !s.archived));
    const { status, statusKnown, statusPartial } = manualTaskSessionState({ links, linkedSessionIds: t.links });
    const taskUpdatedAt = typeof t.updatedAt === 'number' ? t.updatedAt : Date.parse(t.updatedAt) || 0;
    const updatedAt = Math.max(t.createdAt || 0, taskUpdatedAt, ...links.map((x) => x.updatedAt || 0), ...(loopSummaries[id]?.cycles || []).map(c => c.updatedAt));
    const context = effectiveTaskContext(t, links);
    const sourceRelations = sourceRelationsForTask(links);
    const category = resolveCategory({ card: t, sourceView: { relations: sourceRelations },
      bindings: state.categoryMapping?.bindings || [], legacy: { directories: state.directories,
        cwd: t.target?.cwd || links.find((x) => x.cwd)?.cwd, tombstones: state.categoryMapping?.tombstones || [] } });
    const dir = state.directories.find(d => d.id === category.categoryId) || null;
    if (t.context?.project) projects.set(context.project, (projects.get(context.project) || 0) + 1);
    if (t.context?.folder) folders.set(context.folder, (folders.get(context.folder) || 0) + 1);
    if (t.context?.section) {
      const section = sections.get(context.section) || { id: context.section, name: context.section, count: 0 };
      sections.set(context.section, { ...section, count: section.count + 1 });
    }
    dirCounts.set(dir?.id || '__none', (dirCounts.get(dir?.id || '__none') || 0) + 1);
    const cross = taskCrossContext(t, links);
    const taskIsCloud = Object.hasOwn(t.context || {}, 'host')
      ? t.context.host === 'cloud'
      : (links.some((s) => envKeyOf(s) === 'cloud') || cross.environmentKey === 'cloud');
    if (taskIsCloud) cloudCount++;
    for (const rName of taskReposOf(t, links, cross)) {
      const rKey = rName.toLowerCase();
      const cur = repoCounts.get(rKey) || { name: rName, count: 0, running: 0, waiting: 0 };
      cur.count++;
      if (status === 'running') cur.running++;
      if (status === 'waiting') cur.waiting++;
      repoCounts.set(rKey, cur);
    }
    for (const wt of taskWorktreesOf(t, links)) {
      const cur = worktreeCounts.get(wt.key) || { ...wt, count: 0, running: 0, waiting: 0 };
      cur.count++;
      if (status === 'running') cur.running++;
      if (status === 'waiting') cur.waiting++;
      worktreeCounts.set(wt.key, cur);
    }
    for (const dn of taskDirNamesOf(t, links, cross)) {
      dirNameCounts.set(dn, (dirNameCounts.get(dn) || 0) + 1);
    }
    if (!matchesTask(t, links, status, filters, labelsById, dir)) continue;
    const listId = t.listId && listIds.has(t.listId) ? t.listId : state.defaultListId;
    buckets.get(listId).push({
      id,
      kind: 'task',
      title: t.title,
      ...(t.skydive ? { workObservation: workObservation(t.skydive) } : {}),
      description: t.description || '',
      loop: loopSummaries[id] || null,
      handoff: taskHandoffSummary(t),
      slackRefs: t.slackRefs || [],
      directory: dirView(dir),
      context: t.context || {},
      sourceContext: t.sourceContext || [],
      sourceRelations,
      directoryId: t.directoryId || null,
      project: context.project,
      repoRoot: cross.repoRoot,
      repoName: cross.repoName,
      worktreeName: cross.worktreeName,
      dirName: cross.dirName,
      environmentKey: cross.environmentKey,
      folder: context.folder,
      agent: context.agent,
      host: context.host && context.host !== 'local' ? { id: context.host, label: hosts.find(h => h.id === context.host)?.label || context.host } : null,
      account: context.account,
      codexSection: context.section ? { id: context.section, name: sections.get(context.section)?.name || context.section } : null,
      target: t.target || null,
      launchSelection: t.launchSelection || null,
      launchReceipts: t.launchReceipts || [],
      links: links.map((x) => ({ id: x.id, sourceView: compactSourceView(x.sourceView || sessionSourceView(x)), capabilities: compactCapabilities(capabilitiesFor({ session: x })), cwd: x.cwd || null, branch: x.branch || null, agent: x.agent, surface: inferSurface(x), account: x.account || null, title: x.title, last: x.lastSaid || null, unread: (x.updatedAt || 0) > Math.max(seenAll, state.cards[x.id]?.seenAt || 0, t.seenAt || 0), requests: reqs.get(x.id) || null, status: x.status || 'idle', statusKnown: x.statusKnown !== false, signals: cardSignals(x.signals), activity: x.activity || null, dot: x.dot || null, sourceKind: x.sourceKind || null, ...(x.cloud ? { cloud: { cachedAt: x.cloud.cachedAt } } : {}), subagent: !!x.subagent, sessionKind: x.sessionKind, host: x.host?.local === false ? { id: x.host.id, label: x.host.label } : null, createdAt: x.createdAt, updatedAt: x.updatedAt })),
      linkedSessionIds: [...(t.links || [])],
      missingLinks: (t.links || []).length - allLinks.length,
      pending: (t.pending || []).map((p) => ({ agent: p.agent, startedAt: p.startedAt, expired: now - p.startedAt > PENDING_MS })),
      createdAt: t.createdAt,
      updatedAt,
      order: typeof t.order === 'number' ? t.order : t.createdAt || 0,
      labels: t.labels || [],
      note: t.note || '',
      priority: t.priority || null,
      due: t.due || null,
      placed: true,
      status: status ?? 'idle',
      statusKnown,
      statusPartial,
      unread: links.some((x) => (x.updatedAt || 0) > Math.max(seenAll, t.seenAt || 0)),
      autoMoved: t.movedBy ? { ruleId: t.movedBy.ruleId, at: t.movedBy.at } : null,
      pr: prView(links.map((x) => x.pr).find(Boolean)),
    });
  }

  const lists = state.lists.map((l) => {
    let cards = buckets.get(l.id).sort((a, b) => a.order - b.order);
    if (filters.groupBranch) cards = groupByBranch(cards);
    return { ...l, isDefault: l.id === state.defaultListId, count: cards.length, cards };
  });

  return {
    generatedAt: Date.now(),
    filters,
    lists,
    labels: state.labels,
    sourceFacetBasis: 'filtered-board-cards',
    sourceFacets: sourceFacetsForCards(lists.flatMap(l => l.cards)),
    categoryBindings: state.categoryMapping?.bindings || [],
    categoryBindingConflicts: categoryBindingConflicts(state.categoryMapping?.bindings),
    directories: state.directories.map((d) => ({ ...d, count: dirCounts.get(d.id) || 0 })),
    uncategorizedCount: dirCounts.get('__none') || 0,
    defaultListId: state.defaultListId,
    projects: [...projects.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    repos: [...repoCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    worktrees: [...worktreeCounts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    dirNames: [...dirNameCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count })),
    cloudCount,
    codexSections: [...sections.values()].sort((a, b) => b.count - a.count),
    folders: [...folders.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count })),
    codexProjects: codexProjectList(app, sessions).map(({ id, name, roots, hostId, count }) => ({ id, name, roots, hostId, count })),
    hosts: [{ ...LOCAL_HOST, enabled: true, status: { state: 'ok' }, count: hostCounts.get('local') || 0 }, ...hosts.map((h) => ({ ...hostView(h), count: hostCounts.get(h.id) || 0 }))],
    settings: state.settings,
    terminals: installedTerminals(),
    statusCounts,
    limits: currentLimits(),
    accounts: accountsView({ ...state.settings.accounts, sessions: visible, codexLimits: limitsByAccount() }),
    search: searchFor(store).progress,
    git: { available: prs.status.available, reason: prs.status.reason, github: prs.status.github, gitlab: prs.status.gitlab },
    folders: recentFolders(sessions),
    tasks: taskEntries(state).map(([id, t]) => ({ id, title: t.title })),
    recentAutoMoves: Object.entries(state.cards)
      .filter(([, c]) => c.movedBy && Date.now() - c.movedBy.at < 5 * 60e3)
      .map(([cardId, c]) => ({ cardId, toListId: c.listId, ruleId: c.movedBy.ruleId, at: c.movedBy.at, title: byId.get(cardId)?.title || state.cards[cardId]?.title || cardId })),
    totals: {
      sessions: sessions.length,
      codex: sessions.filter((s) => s.agent === 'codex').length,
      claude: sessions.filter((s) => s.agent === 'claude').length,
      byAgent: Object.fromEntries(
        KNOWN_AGENTS.map((ag) => {
          const list = visible.filter((s) => s.agent === ag);
          return [
            ag,
            {
              total: list.length,
              running: list.filter((s) => s.status === 'running').length,
              waiting: list.filter((s) => s.status === 'waiting').length,
            },
          ];
        })
      ),
      bySurface: Object.fromEntries(
        KNOWN_SURFACES.map((sf) => [sf, visible.filter((s) => inferSurface(s) === sf).length])
      ),
      shown: lists.reduce((n, l) => n + l.count, 0),
    },
    errors,
    perf: { slow: perf.recentSlow() },
  };
}

// Queue, history and the inherited permissions for the detail's "send" section.
async function dispatchView(dir, state, cardId, permission) {
  const rs = requestsFor(dir);
  const { requests, paused } = (await rs.load());
  const mine = requests.filter((r) => r.cardId === cardId);
  const view = (r) => ({ ...r, logPath: r.hostId === 'local' ? r.logPath : null });
  return {
    settings: state.settings.dispatch,
    permission,
    paused: paused[cardId] || null,
    queue: mine.filter((r) => r.state === 'queued').sort((a, b) => a.order - b.order || a.createdAt - b.createdAt).map(view),
    active: mine.filter((r) => r.state === 'starting' || r.state === 'running').map(view),
    history: mine.filter((r) => !['queued', 'starting', 'running'].includes(r.state)).sort((a, b) => (b.endedAt || b.createdAt) - (a.endedAt || a.createdAt)).slice(0, 20).map(view),
  };
}

const requestStores = new Map();
export function requestsFor(dir) {
  if (!requestStores.has(dir)) requestStores.set(dir, new RequestStore(dir));
  return requestStores.get(dir);
}

export function prView(pr) {
  return pr ? { provider: pr.provider || 'github', number: pr.number, url: pr.url, title: pr.title, state: pr.state, isDraft: pr.isDraft, checks: pr.checks } : null;
}

const DEFAULT_BRANCH = new Set(['main', 'master', 'develop', 'trunk', 'HEAD', 'dev']);
export const branchKey = (s) => (s.repo && s.branch && !DEFAULT_BRANCH.has(s.branch) ? `${s.repo}#${s.branch}` : null);

// Collapse session cards that share repo + branch into the first one (in list order).
function groupByBranch(cards) {
  const lead = new Map();
  const out = [];
  for (const c of cards) {
    const k = c.kind === 'task' ? null : branchKey(c);
    if (!k) {
      out.push(c);
      continue;
    }
    const first = lead.get(k);
    if (!first) {
      const copy = { ...c, grouped: [] };
      lead.set(k, copy);
      out.push(copy);
    } else first.grouped.push({ id: c.id, title: c.title, status: c.status, agent: c.agent });
  }
  return out;
}

// Folders sessions ran in, most recent first (targets for new sessions from task cards).
function recentFolders(sessions, limit = 60) {
  const seen = new Map();
  for (const s of [...sessions].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))) {
    if (!s.cwd || s.subagent) continue;
    const hostId = s.host?.local === false ? s.host.id : 'local';
    const key = `${hostId}\u0000${s.cwd}`;
    if (!seen.has(key)) seen.set(key, { hostId, hostLabel: s.host?.label || 'このマシン', cwd: s.cwd, project: s.project });
    if (seen.size >= limit) break;
  }
  return [...seen.values()];
}

export function detailSessionState(sessions, state, cardId) {
  const selected = sessions.find(session => session.id === cardId);
  return selected ? sessionCardStates([selected], state)[0] : null;
}

export async function findSession(store, cardId) {
  let state = (await store.load());
  const { sessions, hosts } = await allSessions(state);
  const s = detailSessionState(sessions, state, cardId);
  if (!s) throw new Error('セッションが見つかりません');
  return { session: s, state, host: !isCloudSession(s) && s.host?.local === false ? hosts.find((h) => h.id === s.host.id) : null,
    sessions, coverage: { state: 'current', at: Date.now(), reason: null } };
}

const lookupSessionDetail = createSessionDetailLookup({
  configure: state => { if (configureAccounts(state.settings.accounts)) dropLocalCache(); },
  findLocalCodex: findCodexSession,
  decorate: async (session, state) => {
    const app = await codexAppState();
    annotateCodexApp([session], app);
    await annotateStatus([session]);
    session.surface = inferSurface(session);
    await prs.annotate([session]);
    return detailSessionState([session], state, session.id);
  },
  getSnapshot: state => matchingSessionSnapshot(lastSessionSnapshot, state, localSourceReads.generation()),
  fullLookup: findSession,
});

export function sessionDetail(...args) {
  return perf.timed('sessionDetail', () => sessionDetailImpl(...args));
}

// Dedicated read path: opening a message popover must not mark cards seen or run board rules.
export async function sessionExchanges(store, cardId) {
  const state = await store.load();
  const { sessions } = await allSessions(state);
  if (!sessions.some(s => s.id === cardId && s.agent === 'codex')) throw new Error('Codexのセッションが見つかりません');
  await exchangeIndex.sync(sessions);
  return { ...exchangeIndex.view(cardId), summary: exchangeIndex.summary(cardId) };
}

export async function sessionSideChat(store, cardId, sideChatId) {
  const { session, host } = await lookupSessionDetail(store, cardId);
  const sideChat = session.sideChats?.find(chat => chat.id === sideChatId);
  if (!sideChat) throw new Error('この親セッションのサイド会話が見つかりません');
  if (session.host?.local === false) {
    if (!host) throw new Error('サイド会話の接続先が見つかりません');
    return pool.sideChatMessages(host, sideChat);
  }
  return readCodexSideChat(sideChat);
}

async function sessionDetailImpl(store, cardId, { messages = 12 } = {}) {
  const { session: s, state, host, sessions: relatedSource, coverage: relatedCoverage } = await lookupSessionDetail(store, cardId);
  const card = state.cards[cardId] || {};
  let recent = [];
  let permission = null; // remote: checked when sending (saves an ssh round trip)
  let messagesError = null;
  let feed = null; // local: the live conversation and where canban_watch continues it
  try {
    if (host) recent = await pool.messages(host, s, messages);
    else if (s.sourcePath && exists(rolloutFile(String(s.sourcePath).split('#')[0]))) {
      // One tail read serves the messages, the live feed and the permissions shown for sending.
      const { records, offset, size, fromStart } = await readLines(s.sourcePath, { tailBytes: 768 * 1024 });
      recent = s.agent === 'codex'
        ? codexMessagesFromRecords(records, messages)
        : s.agent === 'claude'
          ? claudeMessagesFromRecords(records, messages)
          : await multiAgentSessionMessages(s.sourcePath, messages);
      permission = permissionFor(s, records);
      const ctx = {};
      const folded = foldResults(itemsFor(s.agent, records, ctx), Infinity);
      const items = folded.slice(-FEED_ITEMS);
      // Match readFeed coverage. This does not guarantee unabridged message text.
      feed = { items, offset, size, codexItems: !!ctx.items, fromStart: fromStart === true && items.length === folded.length };
    }
  } catch (e) {
    messagesError = e.message;
  }
  // Local sessions: the folder's git state (one `git status`, cached by HEAD / index). A slow
  // repo does not hold the detail up; the live watch brings the state when it is ready.
  const git = !host && s.cwd ? await Promise.race([refreshGit(s.cwd).then((r) => r.value, () => null), new Promise((r) => setTimeout(() => r(peekGit(s.cwd)), 150))]) : null;
  const toTask = linkedToTask(state);
  const taskId = toTask.get(cardId) || null;
  const listCard = taskId ? state.cards[taskId] : card;
  const listId = listCard.listId && state.lists.some((l) => l.id === listCard.listId) ? listCard.listId : state.defaultListId;
  const all = sessionCardStates(relatedSource, state);
  const byId = new Map(all.map((x) => [x.id, x]));
  const detailListOf = listResolver(state);
  const createdEntry = (c) => ({
    id: c.id,
    title: c.title,
    status: c.status || 'idle',
    statusKnown: c.statusKnown !== false,
    listId: detailListOf(c.id),
    archived: !!c.archived,
    updatedAt: c.updatedAt,
  });
  const createdChats = (s.createdChildren || []).map((id) => byId.get(id)).filter(Boolean).map(createdEntry);
  const createdParentSession = s.createdParentId ? byId.get(s.createdParentId) : null;
  const createdParent = s.createdParentId ? {
    id: s.createdParentId,
    title: createdParentSession?.title || null,
    status: createdParentSession?.status || 'idle',
    statusKnown: !!createdParentSession && createdParentSession.statusKnown !== false,
    listId: createdParentSession ? detailListOf(createdParentSession.id) : null,
    available: !!createdParentSession,
  } : null;
  const createdSiblings = createdParentSession
    ? (createdParentSession.createdChildren || []).filter((id) => id !== s.id).map((id) => byId.get(id)).filter(Boolean).map(createdEntry)
    : [];
  const key = branchKey(s);
  const sameBranch = key
    ? all.filter((x) => x.id !== s.id && branchKey(x) === key).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).slice(0, 20)
        .map((x) => ({ id: x.id, agent: x.agent, title: x.title, sessionKind: x.sessionKind, status: x.status || 'idle', updatedAt: x.updatedAt }))
    : [];
  const children = (s.children || []).map((id) => byId.get(id)).filter(Boolean)
    .map((c) => ({ id: c.id, title: c.title, status: c.status || 'idle', updatedAt: c.updatedAt, agentName: c.agentName || null }));
  const { host: h, sideChats, ...rest } = s;
  const labels = state.settings.accounts.labels;
  const claudeProfiles = await claudeResumeAccounts(s, labels);
  const claudeExecutionAccounts = groupClaudeResumeAccounts(claudeProfiles, accountsView(state.settings.accounts).accounts, s, card.claudeExecution);
  return {
    session: { ...rest, sourceView: s.sourceView || sessionSourceView(s), capabilities: capabilitiesFor({ session: s }), actions: sessionActions(s), host: h?.local === false ? { id: h.id, alias: h.alias, label: h.label } : null, accountLabel: s.account ? accountName(s.account, labels) : null },
    card: {
      slackRefs: card.slackRefs || [],
      listId, labels: card.labels || [], note: card.note || '', priority: card.priority || null, due: card.due || null, archived: !!s.archived,
      directory: dirView(resolveDirectory(state, card, s.cwd, s)), directoryId: card.directoryId || null,
    },
    list: state.lists.find((l) => l.id === listId),
    task: taskId ? { id: taskId, title: state.cards[taskId].title } : null,
    children,
    sideChats: (sideChats || []).map(({ id, title, updatedAt }) => ({ id, title, updatedAt })),
    createdChats,
    createdParent,
    createdSiblings,
    sameBranch,
    relatedCoverage,
    pr: s.pr || null,
    repo: s.repo || null,
    parentId: s.parentId || null,
    tasks: taskEntries(state).map(([id, t]) => ({ id, title: t.title })),
    launch: { ...withAccountNote(launchInfo(s), s, labels), claudeAccounts: claudeProfiles, claudeExecutionAccounts, claudeExecution: normalizeClaudeExecution(card.claudeExecution) },
    settings: state.settings,
    terminals: installedTerminals(),
    recentMessages: recent,
    originExcerpt: await originExcerptState(s),
    messagesError: isCloudSession(s) ? '会話本文は保存済み情報に含まれていません。Codexで開いて確認してください。' : messagesError,
    feed,
    git,
    dispatch: {
      ...await dispatchView(store.dir, state, cardId, permission),
      unavailableReason: isCloudSession(s)
        ? CLOUD_OPERATION_REASON
        : !['codex', 'claude'].includes(s.agent)
          ? 'このエージェントへの追加依頼は Canban から直接送信できません。「再開」から元アプリまたは CLI で続けてください。'
          : null,
    },
  };
}
