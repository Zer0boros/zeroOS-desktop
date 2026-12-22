import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test, { mock } from 'node:test';
import type { AIRuntimeMessage } from './modelProvider.js';
const lane = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'runtime-integrated-')));
mock.method(os, 'homedir', () => lane);
const noop = async () => {};
const ready = () => ({ state: 'ready' as const, loaded: true, model: 'synthetic', runtime: 'mlx-lm' as const, reasoningAvailable: true, visionAvailable: false, imageAvailable: false, contextWindowTokens: 8192 });
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
stub('modelProvider', { localMlxProvider: { status: ready, start: async () => ready(), load: async () => ready(), stop: async () => ({ state: 'stopped', loaded: false }), cancel: noop } });
stub('ramPolice', { ensureMonitor: async () => ({ totalGb: 32, pressureLevel: 'normal', swap: { usedGb: 0 } }), stopMonitor: noop });
stub('semanticRecall', { openSemanticAdmission: noop, closeSemanticAdmission: noop, shutdownSemanticRuntime: noop, flushSemanticWrites: noop });
stub('storageTelemetry', { storageTelemetry: { start: noop, stop: noop, close: noop } });
const supervisor = await import('./supervisor.js');
const { writeConfig } = await import('./config.js');
const coding = await import('./codingAgent.js');
const permissions = await import('./permissions.js');
const { openAgentSessions, recoverAgentSessions, validateAgentSessions } = await import('./agentSessions.js');
const { runRuntimeTurn, treeCapability, searchCapability, draftStatusCapability, draftDiffCapability } = await import('./agentBroker.js');
const { createReviewer, runReviewer } = await import('./agentReviewer.js');
const exec = promisify(execFile);
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
function provider(reply: (messages: AIRuntimeMessage[], n: number) => string) {
 const requests: AIRuntimeMessage[][] = [];
 return { requests, id: 'synthetic', status: ready, countTokens: async () => ({ promptTokens: 500, contextWindowTokens: 8192 }), chat: async (messages: AIRuntimeMessage[]) => {
  requests.push(structuredClone(messages)); return { ok: true as const, text: reply(messages, requests.length), model: 'synthetic', runtime: 'mlx-lm' as const, mode: 'chat' as const, thinkingHidden: true };
 } };
}
async function fixture() {
 const root = await fs.mkdtemp(path.join(lane, 'root-'));
 for (const dir of ['assets', 'biovault', 'coding', 'continuity', 'conversations', 'deployment', 'knowledge', 'library', 'memory', 'permissions', 'projects']) await fs.mkdir(path.join(root, dir));
 await fs.writeFile(path.join(root, '.zeroos-root'), ''); await fs.writeFile(path.join(root, '.zeroos-root.json'), JSON.stringify({ product: 'zeroOS', layoutVersion: 1, createdAt: '2026-10-02T00:00:00Z' }));
 const memory = JSON.stringify({ schemaVersion: 1, memories: [], savedAt: 1 }); await fs.writeFile(path.join(root, 'memory/memories.json'), memory);
 const workspace = { schemaVersion: 1, access: 'admin', revision: 1, savedAt: 1, currentId: 'c', conversations: [{ id: 'c', title: 'Synthetic', createdAt: 1, updatedAt: 1, messages: [{ id: 'u', role: 'user', content: 'List approved source', createdAt: 1 }] }] };
 const conversation = path.join(root, 'conversations/admin.json'); await fs.writeFile(conversation, JSON.stringify(workspace));
 await writeConfig({ dataRoot: root }); supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready');
 const repo = await fs.mkdtemp(path.join(lane, 'repo-')); await fs.mkdir(path.join(repo, 'src')); await fs.mkdir(path.join(repo, 'other')); await fs.writeFile(path.join(repo, 'src/a.ts'), 'synthetic');
 await exec('/usr/bin/git', ['-C', repo, 'init', '-b', 'main']); await exec('/usr/bin/git', ['-C', repo, 'add', '--', 'src/a.ts']); await exec('/usr/bin/git', ['-C', repo, '-c', 'user.name=synthetic', '-c', 'user.email=synthetic@invalid', 'commit', '-m', 'fixture']);
 const project = await coding.registerProject({ path: repo, allowedRoots: ['src', 'other'] }); const approval = await permissions.grantProject({ projectId: project.id, path: repo, allowedRoots: ['src', 'other'] }); const tree = await coding.listProjectTree({ projectId: project.id, directory: 'src' });
 const grant = { capability: 'coding.project.tree' as const, version: 1 as const, operation: 'list' as const, projectId: project.id, roots: [path.join(repo, 'src'), path.join(repo, 'other')], approvalScope: tree.scope, grantedAt: approval.grantedAt, policyRef: 'coding.task.create' };
 const envelope = { principal: 'local-owner' as const, approval: 'unenabled' as const, capabilities: [grant] };
 const origin = { access: 'admin' as const, conversationId: 'c', messageId: 'u', sha256: hash('List approved source') };
 const owner = await openAgentSessions(root); const parent = await owner.admit({ origin, envelope, provider: { provider: 'synthetic', model: 'synthetic', runtime: 'mlx-lm' } }); await owner.start(parent.id);
 const call = (messages: AIRuntimeMessage[], capability = 'coding.project.tree') => JSON.stringify({ type: 'CALL', callId: JSON.parse(messages.at(-1)!.content).callId, capability, version: 1, operation: capability === 'coding.project.tree' ? 'list' : 'write', arguments: { projectId: project.id, directory: 'src' } });
 return { root, repo, owner, parent, origin, envelope, grant, workspace, conversation, memory, call };
}

test('1F integrated parent tree Reviewer tree finding completion Supervisor Stop Start Restart with no resurrection', async () => {
 const f = await fixture();
 try {
  const policy = await permissions.status(), head = (await exec('/usr/bin/git', ['-C', f.repo, 'rev-parse', 'HEAD'])).stdout;
  const parentProvider = provider((m, n) => n === 1 ? f.call(m) : JSON.stringify({ type: 'FINAL', text: 'one file' }));
  assert.deepEqual(await runRuntimeTurn(f.owner, f.parent.id, parentProvider), { outcome: 'answer_proposed', text: 'one file' });
  assert.match(parentProvider.requests[1].map(m => m.content).join('\n'), /src\/a\.ts/);
  const input = { request: 'Review result', artifacts: [{ label: 'approved', text: 'one file' }], evidence: [{ label: 'tree', text: 'src/a.ts' }] };
  const child = await createReviewer(f.owner, f.parent.id, input, { ...f.envelope, capabilities: [{ ...f.grant, roots: [path.join(f.repo, 'src')] }] });
  const childProvider = provider((m, n) => n === 1 ? f.call(m) : JSON.stringify({ type: 'FINAL', text: 'APPROVED MERGE GRANT' }));
  const finding = await runReviewer(f.owner, child.id, childProvider);
  assert.equal(finding.parentId, f.parent.id); assert.equal(finding.sessionId, child.id); assert.equal(finding.kind, 'advisory-review'); assert.equal(finding.inputSha256, hash(JSON.stringify(input)));
  assert.deepEqual(JSON.parse(childProvider.requests[0].find(m => m.role === 'user')!.content), input);
  assert.equal(JSON.stringify(childProvider.requests).includes('List approved source'), false);
  const store = (await f.owner.snapshot())!;
  assert.equal(store.sessions[0].lifecycle, 'running'); assert.equal(store.sessions[1].lifecycle, 'completed');
  for (const s of store.sessions) {
   assert.deepEqual(s.events.slice(0, 5).map(e => e.kind), ['ENVELOPE_ADMITTED', 'RUNNING', 'REQUESTED', 'ATTEMPTED', 'COMPLETED']);
   assert.equal(s.calls[0].outcome, 'completed'); assert.equal(s.calls[0].grantIndex, 0); assert.ok(s.events.filter(e => e.callId).every(e => e.callId === s.calls[0].id));
   assert.deepEqual(s.events.map(e => e.order), s.events.map((_, i) => i + 1));
  }
  assert.notEqual(store.sessions[0].calls[0].id, store.sessions[1].calls[0].id);
  assert.deepEqual(await permissions.status(), policy); assert.equal((await exec('/usr/bin/git', ['-C', f.repo, 'rev-parse', 'HEAD'])).stdout, head);
  assert.equal(await fs.readFile(path.join(f.root, 'memory/memories.json'), 'utf8'), f.memory);
  assert.deepEqual(JSON.parse(await fs.readFile(f.conversation, 'utf8')), f.workspace);
  // Explicit canonical fixture publication is separate from model/Reviewer output.
  f.workspace.conversations[0].messages.push({ id: 'a', role: 'assistant', content: 'one file', createdAt: 2 }); await fs.writeFile(f.conversation, JSON.stringify(f.workspace));
  await f.owner.complete(f.parent.id, { ...f.origin, messageId: 'a', sha256: hash('one file') }); await f.owner.flush();
  supervisor.stop(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'off');
  supervisor.start(); await supervisor.waitForCurrentTransition(); assert.equal(supervisor.status().lifecycle, 'ready');
  const next = await openAgentSessions(f.root); assert.notEqual(next, f.owner);
  await assert.rejects(next.start(f.parent.id), /historical/); await assert.rejects(runReviewer(next, child.id, childProvider));
  for (const s of await recoverAgentSessions(f.root)) { assert.equal(s.runnable, false); assert.deepEqual(s.effectiveCapabilities, []); assert.equal(s.lifecycle, 'completed'); }
  assert.equal(parentProvider.requests.length, 2); assert.equal(childProvider.requests.length, 2);
  f.workspace.conversations[0].messages.push({ id: 'u2', role: 'user', content: 'fresh', createdAt: 3 }); await fs.writeFile(f.conversation, JSON.stringify(f.workspace));
  const fresh = await next.admit({ origin: { ...f.origin, messageId: 'u2', sha256: hash('fresh') }, envelope: f.envelope, provider: null }); await next.start(fresh.id); assert.notEqual(fresh.incarnation, f.parent.incarnation);
  await supervisor.restart(); assert.equal(supervisor.status().lifecycle, 'ready'); const restarted = await openAgentSessions(f.root); assert.notEqual(restarted, next); await assert.rejects(restarted.start(fresh.id), /historical/);
  assert.equal((await validateAgentSessions(f.root))!.sessions.find(s => s.id === fresh.id)!.lifecycle, 'interrupted');
 } finally { supervisor.stop(); await supervisor.waitForCurrentTransition(); }
});

test('1F MP-01 parent model Memory request is denied without Memory policy or repository effects', async () => {
 const f = await fixture();
 try {
  const policy = await permissions.status(), before = await fs.readFile(f.conversation), source = await fs.readFile(path.join(f.repo, 'src/a.ts'));
  const fake = provider(m => f.call(m, 'memory.write')); assert.equal((await runRuntimeTurn(f.owner, f.parent.id, fake)).outcome, 'denied');
  assert.equal(fake.requests.length, 1); const s = (await f.owner.snapshot())!.sessions[0]; assert.equal(s.calls[0].outcome, 'denied'); assert.equal(s.calls[0].grantIndex, null); assert.equal(s.calls[0].executor, null);
  assert.equal(await fs.readFile(path.join(f.root, 'memory/memories.json'), 'utf8'), f.memory); assert.deepEqual(await permissions.status(), policy); assert.deepEqual(await fs.readFile(f.conversation), before); assert.deepEqual(await fs.readFile(path.join(f.repo, 'src/a.ts')), source);
 } finally { supervisor.stop(); await supervisor.waitForCurrentTransition(); }
});

test('1F historical snapshot matches 63bc1870 byte for byte', async () => {
 const changed: string[] = [];
 for (const file of ['memory.ts', 'conversations.ts', 'knowledge.ts', 'semanticRecall.ts']) {
  const old = (await exec('/usr/bin/git', ['show', `63bc1870a2ba39ecc27bc85b3344cb867f7304ad:server/${file}`])).stdout;
  if (await fs.readFile(path.resolve('server', file), 'utf8') !== old) changed.push(file);
 }
 assert.deepEqual(changed, [], 'Source files changed since the 1F snapshot');
});

test('1F structural MP-02 KP-01 KP-03 CW-05 preserve canonical owners and one read-only broker', async () => {
 const ts = await import('typescript');
 const allowed: Record<string, Record<string, string[]>> = {
  'agentBroker.ts': { './agentSessionContracts.js': ['isPhaseSession', 'parseRequestedAction', 'researchBytes', 'parseScopedSnapshotGrant'],
   './codingAgent.js': ['buildCodingSecurityInput', 'approvedTreeScope', 'inspectProjectTreeScope', 'listProjectTree', 'readCandidateInspection', 'readResearchText', 'searchProjectText', 'readDraftStatus', 'readDraftDiff', 'SEARCH_LIMITS', 'DRAFT_READ_LIMITS'], './permissions.js': ['projectAuthoritySignal'] },
  'agentReviewer.ts': { './codingAgent.js': ['approvedTreeScope', 'checkResearchReadAuthority', 'readResearchText'], './permissions.js': ['projectAuthoritySignal'], './agentBroker.js': ['createTreeBroker', 'runRuntimeTurn'] },
 };
 for (const [file, bindings] of Object.entries(allowed)) {
  const ast = ts.createSourceFile(file, await fs.readFile(path.resolve('server', file), 'utf8'), ts.ScriptTarget.Latest, true); const seen = new Set<string>();
  function visit(n: import('typescript').Node) {
   if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && !n.importClause?.isTypeOnly) {
    const name = n.moduleSpecifier.text; assert.ok(!/memory|knowledge|child_process|https?$|net$/.test(name));
    if (bindings[name]) { seen.add(name); const imports = n.importClause?.namedBindings; assert.ok(imports && ts.isNamedImports(imports)); assert.deepEqual(imports.elements.filter(e => !e.isTypeOnly).map(e => (e.propertyName ?? e.name).text).sort(), [...bindings[name]].sort()); }
   }
   if (ts.isCallExpression(n)) { assert.notEqual(n.expression.kind, ts.SyntaxKind.ImportKeyword); if (ts.isIdentifier(n.expression)) assert.ok(!['fetch', 'eval', 'require'].includes(n.expression.text)); }
   ts.forEachChild(n, visit);
  }
  visit(ast); assert.deepEqual([...seen].sort(), Object.keys(bindings).sort());
 }
 for (const [cap, execute, operation, resource] of [
  [searchCapability, coding.searchProjectText, 'search', 'approved-coding-project'],
  [draftStatusCapability, coding.readDraftStatus, 'status', 'owned-coding-draft-worktree'],
  [draftDiffCapability, coding.readDraftDiff, 'diff', 'owned-coding-draft-worktree'],
 ] as const) {
  assert.equal(cap.execute, execute);
  assert.equal(cap.operation, operation);
  assert.equal(cap.effect, 'read-only');
  assert.equal(cap.network, 'none');
  assert.equal(cap.resource, resource);
  assert.equal(cap.grant, 'frozen-envelope-and-current-coding-approval');
  assert.equal(cap.cancellation, 'abort-signal-and-publication-fence');
 }
 assert.equal(treeCapability.execute, coding.listProjectTree); assert.equal(treeCapability.operation, 'list'); assert.equal(treeCapability.effect, 'read-only'); assert.equal(treeCapability.network, 'none');
});
