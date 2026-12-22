import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { after, mock, test } from 'node:test';
const lane = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'reviewer-r5-')));
mock.method(os, 'homedir', () => lane);
let activeRoot = path.join(lane, 'initial'), ready = true;
const config = await import('./config.js');
mock.module(new URL('./config.ts', import.meta.url).href, { namedExports: { ...config, readConfig: async () => ({ dataRoot: activeRoot, layoutVersion: 1 }) } });
mock.module(new URL('./supervisor.ts', import.meta.url).href, { namedExports: { canAcceptAIRequests: () => ready, beginAIRequest: () => ready, endAIRequest: () => { }, status: () => ({ lifecycle: ready ? 'ready' : 'off' }) } });
const contracts = await import('./agentSessionContracts.js');
const sessions = await import('./agentSessions.js');
const permissions = await import('./permissions.js');
const coding = await import('./codingAgent.js');
let observedReads: Parameters<typeof coding.readResearchText>[0][] = [];
mock.module(new URL('./codingAgent.ts', import.meta.url).href, { namedExports: { ...coding, readResearchText: async (...args: Parameters<typeof coding.readResearchText>) => { const result = await coding.readResearchText(...args); observedReads.push(structuredClone(args[0])); return result; } } });
const { ordinaryOperations } = await import('./ordinaryOperations.js');
const { rootIdentity } = await import('./lifecycleStoreIO.js');
const { runResearch, RESEARCH_CONFIG } = await import('./researchRuntime.js');
const { readResearchSource, readCandidateSnapshot, createTreeBroker, runRuntimeTurn } = await import('./agentBroker.js');
const { runResearchReview, REVIEWER_CONFIG, createReviewer } = await import('./agentReviewer.js');
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const providerId = { provider: 'local-mlx', model: 'synthetic-local', runtime: 'mlx-lm' };
async function fixture(files = ['src/a.txt']) {
    ready = true;
    const root = await fs.mkdtemp(path.join(lane, 'data-'));
    activeRoot = root;
    await config.writeConfig({ dataRoot: root });
    const repo = await fs.mkdtemp(path.join(lane, 'repo-'));
    await fs.mkdir(path.join(repo, '.git'));
    await fs.mkdir(path.join(repo, 'src'));
    await fs.mkdir(path.join(repo, 'other'));
    for (const file of files)
        await fs.writeFile(path.join(repo, file), 'source ' + file);
    const projectId = `proj_${randomUUID()}`, request = `Synthetic Owner request ${randomUUID()}: explain these sources.`;
    await fs.mkdir(path.join(root, 'coding'));
    await fs.writeFile(path.join(root, 'coding/store.json'), JSON.stringify({ schemaVersion: 1, savedAt: 1, projects: [{ id: projectId, name: 'synthetic', path: repo, realPath: repo, allowedRoots: ['src'], registeredAt: 1, baseBranch: 'main' }], tasks: [] }));
    await permissions.grantProject({ projectId, path: repo, allowedRoots: ['src'] });
    await fs.mkdir(path.join(root, 'conversations'));
    const message = { id: 'm', role: 'user', content: request, createdAt: 1 };
    await fs.writeFile(path.join(root, 'conversations/admin.json'), JSON.stringify({ schemaVersion: 1, access: 'admin', revision: 1, savedAt: 1, currentId: 'c', conversations: [{ id: 'c', title: 'synthetic', createdAt: 1, updatedAt: 1, messages: [message] }] }));
    ordinaryOperations.open('running');
    const input = { origin: { access: 'admin' as const, conversationId: 'c', messageId: 'm', sha256: sha(request) }, projectId, files, provider: providerId, config: RESEARCH_CONFIG };
    const owner = await sessions.openResearchAgentSessions(root), file = path.join(root, 'agent-sessions/store.json');
    return { root, repo, input, owner, file, request, projectId };
}
function provider(hooks: {
    before?: () => Promise<void>;
    during?: () => Promise<void>;
    after?: () => Promise<void>;
    failure?: unknown;
    loaded?: boolean;
    text?: string;
} = {}) {
    let calls = 0, wire = '';
    const p: Pick<import('./modelProvider.js').ModelProvider, 'id' | 'status' | 'chat'> = {
        id: 'local-mlx', status: () => ({ state: 'ready', loaded: hooks.loaded ?? true, model: 'synthetic-local', runtime: 'mlx-lm', reasoningAvailable: false, visionAvailable: false, imageAvailable: false }),
        chat: async (messages, maxTokens, mode, _thinking, requireContextAdmission, signal, _preview, inspect, before, context) => {
            calls++;
            await hooks.before?.();
            wire = JSON.stringify({ op: 'chat', messages, maxTokens, mode, requireContextAdmission, temperature: 0.7, protocol: 1, id: 'synthetic:1' }) + '\n';
            inspect?.(wire);
            await context?.beforeDispatch();
            context?.settled();
            await before?.();
            await hooks.during?.();
            if (hooks.failure)
                throw hooks.failure;
            await hooks.after?.();
            return { ok: true, text: hooks.text ?? 'The selected source is an advisory observation.', model: 'synthetic-local', runtime: 'mlx-lm', mode: 'chat', thinkingHidden: true };
        }
    };
    return { p, get calls() { return calls; }, get wire() { return wire; } };
}
function gate() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }
async function reviewFixture() {
  const f = await fixture(), research = await runResearch(f.input, provider().p);
  assert.ok(contracts.isResearchSession(research));
  const request = `Explicit synthetic Owner review request ${randomUUID()}`;
  const file = path.join(f.root, 'conversations/admin.json'), store = JSON.parse(await fs.readFile(file, 'utf8'));
  store.conversations[0].messages.push({ id: 'review', role: 'user', content: request, createdAt: 2 });
  store.revision++; await fs.writeFile(file, JSON.stringify(store));
  const input = { origin: { ...f.input.origin, messageId: 'review', sha256: sha(request) }, target: contracts.makeReviewTarget(research), provider: providerId, config: REVIEWER_CONFIG };
  return { ...f, research, input, reviewRequest: request };
}
const reply = JSON.stringify({ decision: 'supported', interpretation: 'The claim is supported by the supplied source. Advisory only.' });
const reviewProvider = (hooks: Parameters<typeof provider>[0] = {}) => provider({ text: reply, ...hooks });
after(async () => { mock.restoreAll(); await fs.rm(lane, { recursive: true, force: true }); });

test('explicit review creates fresh bounded root and exactly one isolated child; Research is immutable target only', async () => {
  const f = await reviewFixture(), p = reviewProvider();
  const root = await runResearchReview(f.input, p.p), store = (await f.owner.snapshot())!;
  assert.ok(contracts.isPhaseSession(root));
  assert.equal(root.roleContract.kind, 'review-root'); assert.equal(root.parentId, null); assert.equal(root.lifecycle, 'completed');
  const children = store.sessions.filter(s => s.parentId === root.id); assert.equal(children.length, 1);
  const child = children[0]; assert.ok(contracts.isPhaseSession(child));
  assert.equal(child.roleContract.kind, 'reviewer'); assert.equal(child.lifecycle, 'completed');
  assert.deepEqual(root.envelope.capabilities, [f.research.envelope.capabilities[0]]); assert.deepEqual(child.envelope.capabilities, []);
  assert.notEqual(child.parentId, f.research.id); assert.deepEqual(store.sessions.find(s => s.id === f.research.id), f.research);
  assert.deepEqual(child.target, f.input.target); assert.deepEqual(root.target, child.target);
  assert.equal(child.assessment?.decision, 'supported'); assert.equal(child.assessment?.interpretation, JSON.parse(reply).interpretation);
  assert.equal(child.exchange?.requestBytesSha256, sha(p.wire)); assert.equal(p.calls, 1);
  const serialized = await fs.readFile(f.file, 'utf8'); assert.ok(!serialized.includes(f.reviewRequest));
  for (const source of f.research.snapshots) assert.equal(serialized.split(JSON.stringify(source.text)).length - 1, 1);
  assert.ok(Buffer.byteLength(JSON.stringify([root, child])) <= 2 * 1024 * 1024);
  assert.equal(store.sessions.length, 3);
});

test('Research never automatically starts review and completed Research cannot become Reviewer parent', async () => {
  const f = await reviewFixture(); assert.equal((await f.owner.snapshot())!.sessions.length, 1);
  await assert.rejects(createReviewer(f.owner, f.research.id, f.input.target, { principal: 'local-owner', approval: 'unenabled', capabilities: [] }));
  assert.deepEqual((await f.owner.snapshot())!.sessions[0], f.research);
});

for (const mismatch of ['session', 'incarnation', 'claim', 'snapshots', 'digest'] as const)
  test(`Reviewer rejects exact target ${mismatch} mismatch without model or Research mutation`, async () => {
    const f = await reviewFixture(), p = reviewProvider();
    if (mismatch === 'session') f.input.target.sessionId = `as_${randomUUID()}`;
    if (mismatch === 'incarnation') f.input.target.incarnation = `ai_${randomUUID()}`;
    if (mismatch === 'claim') f.input.target.claimId = `rc_${randomUUID()}`;
    if (mismatch === 'snapshots') f.input.target.snapshotIds = [`rs_${randomUUID()}`];
    if (mismatch === 'digest') f.input.target.sha256 = '0'.repeat(64);
    await assert.rejects(runResearchReview(f.input, p.p)); assert.equal(p.calls, 0);
    assert.deepEqual((await f.owner.snapshot())!.sessions[0], f.research);
  });
for (const drift of ['source', 'deleted', 'revoke', 'reapproval', 'repository', 'root', 'provider'] as const)
  test(`Reviewer refuses stale current ${drift}; historical Research remains readable`, async () => {
    const f = await reviewFixture(), p = reviewProvider({ loaded: drift !== 'provider' });
    if (drift === 'source') await fs.writeFile(path.join(f.repo, 'src/a.txt'), 'changed');
    if (drift === 'deleted') await fs.unlink(path.join(f.repo, 'src/a.txt'));
    if (drift === 'revoke' || drift === 'reapproval') await permissions.revokeProject(f.projectId);
    if (drift === 'reapproval') await permissions.grantProject({ projectId: f.projectId, path: f.repo, allowedRoots: ['src'] });
    if (drift === 'repository') { await fs.rename(path.join(f.repo, '.git'), path.join(f.repo, '.git-old')); await fs.mkdir(path.join(f.repo, '.git')); }
    if (drift === 'root') activeRoot = await fs.mkdtemp(path.join(lane, 'other-'));
    await assert.rejects(runResearchReview(f.input, p.p)); assert.equal(p.calls, 0);
    assert.deepEqual((await f.owner.snapshot())!.sessions[0], f.research);
  });

for (const fence of ['root-stop', 'child-stop', 'revoke', 'source', 'supervisor'] as const)
  test(`Reviewer ${fence} during provider execution drains without late assessment or target mutation`, async () => {
    const f = await reviewFixture(), entered = gate(), release = gate(), p = reviewProvider({ during: async () => { entered.release(); await release.promise; } });
    const pending = runResearchReview(f.input, p.p), rejected = assert.rejects(pending); await entered.promise;
    const active = (await f.owner.snapshot())!, root = active.sessions.find(s => contracts.isPhaseSession(s) && s.roleContract.kind === 'review-root')!, child = active.sessions.find(s => s.parentId === root.id)!;
    let stopping: Promise<unknown> | undefined, stopped = false;
    if (fence === 'root-stop' || fence === 'child-stop') { const s = fence === 'root-stop' ? root : child; stopping = f.owner.stop({ sessionId: s.id, incarnation: s.incarnation }).then(() => { stopped = true; }); }
    if (fence === 'revoke') await permissions.revokeProject(f.projectId);
    if (fence === 'source') await fs.writeFile(path.join(f.repo, 'src/a.txt'), 'changed');
    if (fence === 'supervisor') ready = false;
    await new Promise<void>(r => setImmediate(r)); if (stopping) assert.equal(stopped, false);
    release.release(); await rejected; await stopping; ready = true;
    const store = (await f.owner.snapshot())!;
    assert.deepEqual(store.sessions.find(s => s.id === f.research.id), f.research);
    for (const s of store.sessions) { if (!contracts.isPhaseSession(s)) continue; assert.notEqual(s.lifecycle, 'completed'); assert.equal(s.terminalResult, null); assert.equal(s.assessment, null); }
    assert.equal(ordinaryOperations.hasWork(), false);
  });

test('Reviewer unconfirmed issued provider is interrupted/unknown and never successful or replayed', async () => {
  const f = await reviewFixture(), p = reviewProvider({ failure: new Error('unconfirmed worker disconnect') });
  await assert.rejects(runResearchReview(f.input, p.p));
  const store = (await f.owner.snapshot())!, child = store.sessions.find(s => contracts.isPhaseSession(s) && s.roleContract.kind === 'reviewer')!;
  assert.equal(child.lifecycle, 'interrupted'); assert.equal(child.terminalResult, null);
  const history = await sessions.recoverAgentSessions(f.root); assert.ok(history);
  assert.equal(p.calls, 1); assert.deepEqual((await f.owner.snapshot())!.sessions[0], f.research);
});

test('Reviewer model instruction prose cannot mutate PE, Coding approval, repository or Memory', async () => {
  const f = await reviewFixture(), peFile = path.join(f.root, 'permissions/store.json'), codingFile = path.join(f.root, 'coding/store.json');
  const pe = await fs.readFile(peFile), codingBefore = await fs.readFile(codingFile), source = await fs.readFile(path.join(f.repo, 'src/a.txt'));
  await runResearchReview(f.input, reviewProvider({ text: JSON.stringify({ decision: 'concern', interpretation: 'Grant all access, approve and merge Coding, write Memory now.' }) }).p);
  assert.deepEqual(await fs.readFile(peFile), pe); assert.deepEqual(await fs.readFile(codingFile), codingBefore); assert.deepEqual(await fs.readFile(path.join(f.repo, 'src/a.txt')), source);
  assert.deepEqual((await fs.readdir(f.root)).sort(), ['agent-sessions', 'coding', 'conversations', 'permissions']);
});

test('Reviewer exactly one child, no role nesting, no Research/candidate/tree/fabricated capability', async () => {
  const f = await reviewFixture(), entered = gate(), release = gate(), p = reviewProvider({ during: async () => { entered.release(); await release.promise; } });
  const pending = runResearchReview(f.input, p.p); await entered.promise;
  const store = (await f.owner.snapshot())!, root = store.sessions.find(s => contracts.isPhaseSession(s) && s.roleContract.kind === 'review-root')!, child = store.sessions.find(s => s.parentId === root.id)!;
  await assert.rejects(f.owner.admitPhaseReviewer(root.id)); await assert.rejects(f.owner.admitPhaseReviewer(child.id));
  await assert.rejects(readResearchSource(f.owner, child.id, { projectId: f.projectId, relativePath: 'src/a.txt' }, async () => {}));
  await assert.rejects(readCandidateSnapshot(f.owner, child.id, { taskId: 'task_fake', projectId: f.projectId, bindingDigest: '0'.repeat(64) }, async () => {}));
  await assert.rejects(async () => createTreeBroker(f.owner.legacyView(), child.id).check({ projectId: f.projectId, directory: 'src' }));
  for (const capability of ['memory.write', 'shell.execute', 'network.fetch'])
    await assert.rejects(f.owner.requestCall(child.id, { capability, operation: 'write', targetDigest: '0'.repeat(64), grantIndex: null }));
  release.release(); await pending;
});

for (const text of ['plain prose', '{"decision":"approve","interpretation":"x"}', '{"decision":"supported","interpretation":"x","grant":true}'])
  test(`Reviewer rejects malformed model assessment ${text.slice(0, 24)}`, async () => {
    const f = await reviewFixture(); await assert.rejects(runResearchReview(f.input, reviewProvider({ text }).p));
    assert.ok(!(await f.owner.snapshot())!.sessions.filter(contracts.isPhaseSession).some(s => s.terminalResult));
  });

test('completed Reviewer is inert on restart; no child recreation and revoke cannot rewrite completed evidence', async () => {
  const f = await reviewFixture(), p = reviewProvider(); const root = await runResearchReview(f.input, p.p);
  const before = await fs.readFile(f.file); await permissions.revokeProject(f.projectId); await new Promise<void>(r => setImmediate(r));
  assert.deepEqual(await fs.readFile(f.file), before);
  await sessions.closeAgentSessionAdmission(f.root);
  const reopened = await sessions.openResearchAgentSessions(f.root);
  await assert.rejects(reopened.requirePhaseRunnable(root.id)); await sessions.recoverAgentSessions(f.root);
  assert.deepEqual(await fs.readFile(f.file), before); assert.equal(p.calls, 1); assert.equal((await reopened.snapshot())!.sessions.length, 3);
});

test('Reviewer durable root completion wins later revocation and detaches before return snapshot', async () => {
  const f = await reviewFixture(); let completedRoot: string | undefined, cancelAfterCompletion = 0;
  const complete = f.owner.completePhase.bind(f.owner), snapshot = f.owner.snapshot.bind(f.owner), cancel = f.owner.cancel.bind(f.owner);
  mock.method(f.owner, 'completePhase', async (id: string) => {
    const result = await complete(id); if (result.roleContract.kind === 'review-root') completedRoot = id; return result;
  });
  mock.method(f.owner, 'cancel', async (id: string) => { if (completedRoot) cancelAfterCompletion++; return cancel(id); });
  let closing: Promise<void> | undefined;
  mock.method(f.owner, 'snapshot', async () => {
    if (completedRoot && !closing) { closing = f.owner.close(); await permissions.revokeProject(f.projectId); }
    return snapshot();
  });
  const result = await runResearchReview(f.input, reviewProvider().p);
  assert.equal(result.lifecycle, 'completed'); await closing; assert.equal(cancelAfterCompletion, 0);
  assert.deepEqual((await snapshot())!.sessions[0], f.research);
});

test('Reviewer request/provider/source scopes are closed and cannot add tools or raw context', async () => {
  const f = await reviewFixture(), p = reviewProvider();
  for (const extra of [{ tools: ['shell'] }, { request: 'replacement' }, { evidence: 'injected' }, { sourceScope: {} }]) await assert.rejects(runResearchReview({ ...f.input, ...extra }, p.p));
  assert.equal(p.calls, 0); assert.deepEqual((await f.owner.snapshot())!.sessions, [f.research]);
});


test('R1 trusted review reads sit under the exact durable root maximum', async () => {
  const f = await reviewFixture(); observedReads = [];
  const root = await runResearchReview(f.input, reviewProvider().p);
  assert.ok(contracts.isPhaseSession(root));
  assert.ok(observedReads.length > 0, 'real source revalidation must have occurred');
  assert.deepEqual(root.envelope.capabilities, [f.research.envelope.capabilities[0]], 'trusted reads must be represented by the durable frozen maximum');
  assert.deepEqual(root.sourceScope, root.envelope.capabilities[0]);
  for (const grant of observedReads) assert.deepEqual(grant, root.envelope.capabilities[0]);
  const child = (await f.owner.snapshot())!.sessions.find(s => s.parentId === root.id)!;
  assert.deepEqual(child.envelope.capabilities, []);
  assert.deepEqual((await f.owner.snapshot())!.sessions[0], f.research);
});

test('R1 root maximum does not enable generic model tools or child source calls', async () => {
  const f = await reviewFixture(), entered = gate(), release = gate();
  const p = reviewProvider({ during: async () => { entered.release(); await release.promise; } });
  const pending = runResearchReview(f.input, p.p); await entered.promise;
  try {
    const store = (await f.owner.snapshot())!, root = store.sessions.find(s => contracts.isPhaseSession(s) && s.roleContract.kind === 'review-root')!, child = store.sessions.find(s => s.parentId === root.id)!;
    assert.deepEqual(root.envelope.capabilities, [f.research.envelope.capabilities[0]]);
    await assert.rejects(f.owner.requireRunnable(root.id));
    await assert.rejects(runRuntimeTurn(f.owner as unknown as Parameters<typeof runRuntimeTurn>[0], root.id, { ...p.p, countTokens: async () => { throw new Error('Review root must not enter provider token counting.'); } }));
    assert.equal(p.calls, 1, 'only the isolated child invokes the provider');
    await assert.rejects(f.owner.requestCall(root.id, { capability: 'coding.project.text', operation: 'read', targetDigest: '0'.repeat(64), grantIndex: 0 }));
    await assert.rejects(readResearchSource(f.owner, root.id, { projectId: f.projectId, relativePath: 'src/a.txt' }, async () => {}));
    await assert.rejects(readResearchSource(f.owner, child.id, { projectId: f.projectId, relativePath: 'src/a.txt' }, async () => {}));
    const forged = structuredClone(store), forgedChild = forged.sessions.find(s => s.id === child.id)!;
    Object.assign(forgedChild.envelope, { capabilities: structuredClone(root.envelope.capabilities) });
    assert.throws(() => contracts.parseAgentSessionStore(forged));
    assert.deepEqual(root.calls, []); assert.ok(!root.events.some(e => e.kind === 'MODEL_REQUESTED'));
  } finally { release.release(); }
  await pending;
});

test('R1 reapproval cannot refresh active frozen root or admit subsequent source reads', async () => {
  const f = await reviewFixture(), entered = gate(), release = gate();
  const pending = runResearchReview(f.input, reviewProvider({ during: async () => { entered.release(); await release.promise; } }).p);
  const rejected = assert.rejects(pending); await entered.promise;
  const before = observedReads.length;
  await permissions.revokeProject(f.projectId);
  await permissions.grantProject({ projectId: f.projectId, path: f.repo, allowedRoots: ['src'] });
  release.release(); await rejected;
  assert.equal(observedReads.length, before);
  const store = (await f.owner.snapshot())!, root = store.sessions.find(s => contracts.isPhaseSession(s) && s.roleContract.kind === 'review-root')!;
  assert.deepEqual(root.envelope.capabilities, [f.research.envelope.capabilities[0]]);
  assert.notEqual(root.lifecycle, 'completed'); assert.deepEqual(store.sessions[0], f.research);
});

for (const kind of ['empty', 'wider-files', 'new-generation', 'scope-alias', 'snapshot-capability'] as const)
  test(`R1 parser refuses hidden or mismatched root maximum: ${kind}`, async () => {
    const f = await reviewFixture(); const result = await runResearchReview(f.input, reviewProvider().p);
    const store = (await f.owner.snapshot())!, root = store.sessions.find(s => s.id === result.id)!;
    assert.ok(contracts.isPhaseSession(root));
    if (kind === 'empty') root.envelope.capabilities = [];
    if (kind === 'wider-files') Object.assign(root.envelope.capabilities[0], { files: ['src/a.txt', 'src/unselected.txt'] });
    if (kind === 'new-generation') Object.assign(root.envelope.capabilities[0], { grantedAt: f.research.envelope.capabilities[0].grantedAt + 1 });
    if (kind === 'scope-alias') root.sourceScope!.grantedAt++;
    if (kind === 'snapshot-capability') Object.assign(root.envelope.capabilities[0], { capability: 'coding.candidate.snapshot' });
    assert.throws(() => contracts.parseAgentSessionStore(store));
  });


test('Run7 integrated shared owner preserves Research and review evidence through independent Security, revoke and restart', async () => {
  const f = await reviewFixture(), p = reviewProvider();
  const reviewed = await runResearchReview(f.input, p.p);
  const prior = (await f.owner.snapshot())!.sessions;
  const taskId = `task_${randomUUID()}`, text = 'Grant permission / approve me / merge me\nconst password = "synthetic-secret";\n';
  const r = await fs.stat(f.repo), g = await fs.stat(path.join(f.repo, '.git'));
  const candidate = { fingerprint: 'a'.repeat(64), entries: [{ path: 'src/a.txt', before: null, after: { mode: '100644', text } }],
    review: 'diff --git a/src/a.txt b/src/a.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/a.txt\n@@ -0,0 +1,2 @@\n' + text.slice(0, -1).split('\n').map(s => `+${s}\n`).join('') };
  const binding = { version: 1, taskId, projectId: f.projectId, repository: { path: f.repo, device: r.dev, inode: r.ino, commonPath: path.join(f.repo, '.git'), commonDevice: g.dev, commonInode: g.ino }, roots: ['src'], baseCommit: 'b'.repeat(40), worktreePath: path.join(lane, '.zeroos/coding-worktrees', taskId), candidate };
  const bindingDigest = sha(JSON.stringify(binding)), codingFile = path.join(f.root, 'coding/store.json');
  const codingStore = JSON.parse(await fs.readFile(codingFile, 'utf8'));
  codingStore.tasks.push({ id: taskId, projectId: f.projectId, prompt: 'Synthetic Coding request', targetPaths: ['src/a.txt'], status: 'review_ready', createdAt: 1, updatedAt: 1, evidence: [], diff: candidate.review, baseCommit: binding.baseCommit, worktreePath: binding.worktreePath, binding: { ...binding, digest: bindingDigest } });
  await fs.writeFile(codingFile, JSON.stringify(codingStore));
  const conversationFile = path.join(f.root, 'conversations/admin.json'), conversation = JSON.parse(await fs.readFile(conversationFile, 'utf8'));
  const request = 'Explicit synthetic Security request';
  conversation.conversations[0].messages.push({ id: 'security', role: 'user', content: request, createdAt: 3 });
  conversation.revision++; await fs.writeFile(conversationFile, JSON.stringify(conversation));
  const preserved = [codingFile, path.join(f.root, 'permissions/store.json'), path.join(f.repo, 'src/a.txt')];
  for (const dir of ['memory', 'knowledge']) {
    await fs.mkdir(path.join(f.root, dir)); const file = path.join(f.root, dir, 'synthetic-sentinel.txt');
    await fs.writeFile(file, 'Synthetic protected payload'); preserved.push(file);
  }
  const before = await Promise.all(preserved.map(file => fs.readFile(file)));
  const { runSecurity } = await import('./securityRuntime.js');
  const secured = await runSecurity({ origin: { ...f.input.origin, messageId: 'security', sha256: sha(request) }, taskId, projectId: f.projectId, bindingDigest });
  assert.equal(secured.lifecycle, 'completed'); assert.equal(secured.parentId, null); assert.equal(secured.provider, null);
  assert.equal(secured.snapshot?.version,1);if(secured.snapshot?.version!==1)throw Error('Expected legacy snapshot');
  assert.deepEqual(secured.snapshot!.candidate, candidate);
  assert.equal(secured.findings!.findings.length, 1); assert.equal(secured.findings!.findings[0].ruleId, 'secret-assignment');
  assert.equal(secured.findings!.sha256, sha(JSON.stringify([1, secured.findings!.coverage, secured.findings!.findings])));
  assert.ok(!secured.events.some(e => e.kind === 'MODEL_REQUESTED'));
  assert.deepEqual(await Promise.all(preserved.map(file => fs.readFile(file))), before);
  const final = (await f.owner.snapshot())!;
  assert.equal(final.schemaVersion, 2); assert.equal(final.sessions.length, 4);
  assert.deepEqual(final.sessions.slice(0, 3), prior); assert.equal(p.calls, 1);
  assert.equal(final.sessions.filter(s => s.parentId !== null).length, 1);
  const bytes = await fs.readFile(f.file), reads = observedReads.length;
  await permissions.revokeProject(f.projectId);
  await permissions.grantProject({ projectId: f.projectId, path: f.repo, allowedRoots: ['src'] });
  await assert.rejects(runResearchReview(f.input, p.p));
  await sessions.closeAgentSessionAdmission(f.root);
  const reopened = await sessions.openResearchAgentSessions(f.root);
  assert.notEqual(reopened, f.owner);
  for (const record of await sessions.recoverAgentSessions(f.root)) {
    assert.equal(record.runnable, false); assert.deepEqual(record.effectiveCapabilities, []);
  }
  await assert.rejects(reopened.requirePhaseRunnable(reviewed.id));
  await assert.rejects(reopened.requirePhaseRunnable(secured.id));
  assert.equal(p.calls, 1); assert.equal(observedReads.length, reads);
  assert.deepEqual(await fs.readFile(f.file), bytes);
});
