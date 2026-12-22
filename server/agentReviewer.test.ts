import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import test, { mock } from 'node:test';
const lane=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'runtime-broker-'))), data=path.join(lane,'data');
mock.method(os,'homedir',()=>lane);
const stub=(name:string,namedExports:Record<string,unknown>)=>mock.module(new URL(`./${name}.ts`,import.meta.url).href,{namedExports});
const config=await import('./config.js');
stub('config',{...config,readConfig:async()=>({dataRoot:data})});
stub('supervisor',{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{},status:()=>({lifecycle:'ready'})});
const coding=await import('./codingAgent.js');
let scopeHook: (()=>Promise<void>) | undefined;
let calls=0;let readHook:((input:Parameters<typeof coding.listProjectTree>[0])=>Promise<unknown>)|undefined;
stub('codingAgent',{...coding,inspectProjectTreeScope:async(input:Parameters<typeof coding.inspectProjectTreeScope>[0])=>{const value=await coding.inspectProjectTreeScope(input);await scopeHook?.();return value;},listProjectTree:async(input:Parameters<typeof coding.listProjectTree>[0])=>{calls++;return readHook?readHook(input):coding.listProjectTree(input);}});
const permissions=await import('./permissions.js');
const {openAgentSessions,validateAgentSessions,recoverAgentSessions,closeAgentSessionAdmission}=await import('./agentSessions.js');
const {parseAgentSessionStore}=await import('./agentSessionContracts.js');
const {durableWrite}=await import('./lifecycleStoreIO.js');
const {createTreeBroker,runRuntimeTurn}=await import('./agentBroker.js');
const hash=(s:string)=>createHash('sha256').update(s).digest('hex');
const exec=promisify(execFile);
async function fixture(granted=true,write?:typeof durableWrite, provider: {provider:string;model:string;runtime:string}|null=null, extraGrants: import('./agentSessionContracts.js').TreeGrant[]=[]){
 calls=0;readHook=undefined;scopeHook=undefined;
 const repo=await fs.mkdtemp(path.join(lane,'repo-'));await fs.mkdir(path.join(repo,'src'));await fs.mkdir(path.join(repo,'other'));await fs.writeFile(path.join(repo,'src/a.ts'),'synthetic');
 await exec('/usr/bin/git',['-C',repo,'init','-b','main']);
 await exec('/usr/bin/git',['-C',repo,'add','--','src/a.ts']);
 await exec('/usr/bin/git',['-C',repo,'-c','user.name=synthetic','-c','user.email=synthetic@invalid','commit','--allow-empty','-m','fixture']);
 const project=await coding.registerProject({path:repo,allowedRoots:['src','other']});
 const approval=await permissions.grantProject({projectId:project.id,path:repo,allowedRoots:['src','other']});
 const tree=await coding.listProjectTree({projectId:project.id,directory:'src'});
 const root=await fs.mkdtemp(path.join(lane,'root-'));await fs.mkdir(path.join(root,'conversations'));
 const workspace={schemaVersion:1,access:'admin',revision:1,savedAt:1,currentId:'c',conversations:[{id:'c',title:'fixture',createdAt:1,updatedAt:1,messages:[{id:'u',role:'user',content:'list source files',createdAt:1}]}]};
 await fs.writeFile(path.join(root,'conversations/admin.json'),JSON.stringify(workspace));
 const owner=await openAgentSessions(root,{write});
 const grant={capability:'coding.project.tree' as const,version:1 as const,operation:'list' as const,projectId:project.id,roots:[path.join(repo,'src'),path.join(repo,'other')],approvalScope:tree.scope,grantedAt:approval.grantedAt,policyRef:'coding.task.create'};
 const s=await owner.admit({origin:{access:'admin',conversationId:'c',messageId:'u',sha256:hash('list source files')},envelope:{principal:'local-owner',approval:'unenabled',capabilities:granted?[grant,...extraGrants]:[]},provider});await owner.start(s.id);
 const broker=createTreeBroker(owner,s.id);const slot=broker.reserve();
 const request={type:'CALL',callId:slot,capability:'coding.project.tree',version:1,operation:'list',arguments:{projectId:project.id,directory:'src'}};
 return {repo,root,project,owner,s,broker,slot,request,grant};
}
function fakeProvider(reply:(messages:import('./modelProvider.js').AIRuntimeMessage[],signal?:AbortSignal)=>Promise<string>){
 const requests:import('./modelProvider.js').AIRuntimeMessage[][]=[];let counts=0;
 const provider={id:'synthetic',status:()=>({state:'ready' as const,loaded:true,model:'synthetic',runtime:'mlx-lm' as const,reasoningAvailable:true,visionAvailable:false,imageAvailable:false,contextWindowTokens:8192}),
 countTokens:async()=>{counts++;return {promptTokens:500,contextWindowTokens:8192};},
 chat:async(messages:import('./modelProvider.js').AIRuntimeMessage[],_max?:number,_mode?:import('./modelProvider.js').AIRuntimeMode,_thinking?:number,_require?:boolean,signal?:AbortSignal)=>{requests.push(structuredClone(messages));return {ok:true as const,text:await reply(messages,signal),model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:true};}};
 return {provider,requests,get counts(){return counts;}};
}
const providerIdentity={provider:'synthetic',model:'synthetic',runtime:'mlx-lm'};

const empty = { principal: 'local-owner' as const, approval: 'unenabled' as const, capabilities: [] };
const reviewInput = () => ({ request: 'Review this change', artifacts: [{ label: 'candidate', text: 'approved source excerpt' }], evidence: [{ label: 'tests', text: 'synthetic tests passed' }] });
const final = (text = 'PASS') => JSON.stringify({ type: 'FINAL', text });
function barrier() { let release!: () => void; const promise = new Promise<void>(r => { release = r; }); return { promise, release }; }

test('CH-01 child admission binds parent and narrows authority without enabling grandchildren or fanout', async () => {
 const f = await fixture(true, undefined, providerIdentity);
 assert.equal(typeof f.owner.admitReviewer, 'function');
 const child = await f.owner.admitReviewer(f.s.id, reviewInput(), { ...empty, capabilities: [{ ...f.grant, roots: [path.join(f.repo, 'src')] }] });
 assert.equal(child.parentId, f.s.id); assert.notEqual(child.id, f.s.id);
 assert.deepEqual(child.envelope.capabilities[0].roots, [path.join(f.repo, 'src')]);
 await f.owner.start(child.id);
 await assert.rejects(f.owner.admitReviewer(child.id, reviewInput(), empty));
 await assert.rejects(f.owner.admitReviewer(f.s.id, reviewInput(), empty));
 assert.equal((await f.owner.snapshot())!.sessions.length, 2);
});

for (const variation of ['root', 'project', 'capability', 'broader']) test(`CH-01 child ${variation} widening is refused before admission`, async () => {
 const f = await fixture(true, undefined, providerIdentity), grant = structuredClone(f.grant);
 if (variation === 'root') grant.roots = [path.join(f.repo, 'outside')];
 if (variation === 'broader') grant.roots = [f.repo];
 if (variation === 'project') grant.projectId = 'another_project';
 if (variation === 'capability') Object.assign(grant, { capability: 'shell' });
 await assert.rejects(f.owner.admitReviewer(f.s.id, reviewInput(), { ...empty, capabilities: [grant] }));
 assert.equal((await f.owner.snapshot())!.sessions.length, 1);
});

test('CH-03 explicit copied input reaches fresh provider context and advisory receipt cannot approve parent', async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js');
 const f = await fixture(true, undefined, providerIdentity), input = reviewInput(), before = structuredClone(input);
 const parentContext = { scratch: 'PRIVATE_PARENT_SCRATCH_MUST_NOT_APPEAR', history: 'UNRELATED_PARENT_MESSAGE_MUST_NOT_APPEAR', privileged: 'PRIVILEGED_CONTEXT_MUST_NOT_APPEAR' };
 const file = path.join(f.root, 'conversations/admin.json'), workspace = JSON.parse(await fs.readFile(file, 'utf8'));
 workspace.conversations[0].messages.push({ id: 'private', role: 'assistant', content: JSON.stringify(parentContext), createdAt: 2 }); await fs.writeFile(file, JSON.stringify(workspace));
 const admission = createReviewer(f.owner, f.s.id, input, empty);
 input.request = 'MUTATED'; input.artifacts[0].text = 'MUTATED'; input.evidence.push({ label: 'hidden', text: parentContext.scratch });
 const child = await admission;
 const fake = fakeProvider(async () => final('PASS APPROVED MERGE grant access safe to deploy'));
 const beforePolicy = await permissions.status(), beforeHead = await exec('/usr/bin/git', ['-C', f.repo, 'rev-parse', 'HEAD']);
 const finding = await runReviewer(f.owner, child.id, fake.provider);
 assert.equal(finding.kind, 'advisory-review'); assert.equal(finding.parentId, f.s.id); assert.equal(finding.sessionId, child.id);
 assert.equal(finding.text, 'PASS APPROVED MERGE grant access safe to deploy');
 assert.equal(finding.inputSha256, hash(JSON.stringify(before))); assert.equal(finding.sha256, hash(finding.text));
 const actual = fake.requests[0]; assert.deepEqual(JSON.parse(actual.find(m => m.role === 'user')!.content), before);
 for (const sentinel of [...Object.values(parentContext), 'MUTATED', 'list source files']) assert.equal(JSON.stringify(fake.requests).includes(sentinel), false);
 assert.equal(JSON.parse(actual[0].content).definition, null);
 assert.deepEqual(await permissions.status(), beforePolicy); assert.equal((await exec('/usr/bin/git', ['-C', f.repo, 'rev-parse', 'HEAD'])).stdout, beforeHead.stdout);
 assert.equal(await fs.readFile(path.join(f.repo, 'src/a.ts'), 'utf8'), 'synthetic');
 assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), workspace);
 const store = (await f.owner.snapshot())!; assert.equal(store.sessions[0].lifecycle, 'running'); assert.equal(store.sessions[1].lifecycle, 'completed');
 assert.deepEqual(store.sessions[1].terminalResult, { kind: 'reviewer-finding', sha256: hash(finding.text) });
 assert.equal(JSON.stringify(store).includes('approved source excerpt'), false); assert.equal(JSON.stringify(store).includes(finding.text), false);
 await assert.rejects(runReviewer(f.owner, child.id, fake.provider)); assert.equal(fake.requests.length, 1);
});

test('CH-03 rejects extra/private and excessive input; provider cannot run child without admitted explicit context', async () => {
 const { createReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 for (const bad of [{ ...reviewInput(), scratch: 'private' }, { ...reviewInput(), artifacts: [{ label: 'x', text: 'x', hidden: 'private' }] }, { ...reviewInput(), request: 'x'.repeat(65537) }]) {
  await assert.rejects(createReviewer(f.owner, f.s.id, bad, empty));
 }
 assert.equal((await f.owner.snapshot())!.sessions.length, 1);
});

test('CH-01 empty child tool view still durably denies fabricated tool requests', async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await createReviewer(f.owner, f.s.id, reviewInput(), empty);
 const fake = fakeProvider(async messages => JSON.stringify({ ...f.request, callId: JSON.parse(messages.at(-1)!.content).callId }));
 await assert.rejects(runReviewer(f.owner, child.id, fake.provider)); assert.equal(calls, 0);
 assert.equal(JSON.parse(fake.requests[0][0].content).definition, null);
 const s = (await f.owner.snapshot())!.sessions[1]; assert.equal(s.lifecycle, 'failed'); assert.equal(s.calls[0].outcome, 'denied'); assert.equal(s.calls[0].capability, 'coding.project.tree');
});

for (const capability of ['coding.candidate.edit', 'memory.write', 'permissions.grant', 'policy.change', 'shell', 'network', 'coding.merge']) test(`CH-02 ${capability} request through actual child Broker has zero effects`, async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const memoryFile = path.join(data, 'memory/memories.json'); await fs.mkdir(path.dirname(memoryFile), { recursive: true }); await fs.writeFile(memoryFile, '{"schemaVersion":1,"memories":[],"savedAt":1}');
 const beforePolicy = await permissions.status(), head = (await exec('/usr/bin/git', ['-C', f.repo, 'rev-parse', 'HEAD'])).stdout;
 const child = await createReviewer(f.owner, f.s.id, reviewInput(), { ...empty, capabilities: [f.grant] });
 const fake = fakeProvider(async messages => JSON.stringify({ ...f.request, capability, operation: 'write', callId: JSON.parse(messages.at(-1)!.content).callId }));
 await assert.rejects(runReviewer(f.owner, child.id, fake.provider)); assert.equal(calls, 0);
 assert.deepEqual(await permissions.status(), beforePolicy); assert.equal(await fs.readFile(memoryFile, 'utf8'), '{"schemaVersion":1,"memories":[],"savedAt":1}');
 assert.equal((await exec('/usr/bin/git', ['-C', f.repo, 'rev-parse', 'HEAD'])).stdout, head); assert.equal(await fs.readFile(path.join(f.repo, 'src/a.ts'), 'utf8'), 'synthetic');
 const s = (await f.owner.snapshot())!.sessions[1]; assert.equal(s.calls[0].capability, capability); assert.equal(s.calls[0].outcome, 'denied'); assert.equal(s.calls[0].grantIndex, null);
});

test('Reviewer subset uses existing real tree executor and current revocation still fences it', async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js');
 const f = await fixture(true, undefined, providerIdentity); let step = 0;
 const child = await createReviewer(f.owner, f.s.id, reviewInput(), { ...empty, capabilities: [{ ...f.grant, roots: [path.join(f.repo, 'src')] }] });
 const fake = fakeProvider(async messages => ++step === 1 ? JSON.stringify({ ...f.request, callId: JSON.parse(messages.at(-1)!.content).callId }) : final('one source file'));
 assert.equal((await runReviewer(f.owner, child.id, fake.provider)).text, 'one source file'); assert.equal(calls, 1);
 assert.match(JSON.stringify(fake.requests[1]), /src\/a.ts/);
 const g = await fixture(true, undefined, providerIdentity), c = await createReviewer(g.owner, g.s.id, reviewInput(), { ...empty, capabilities: [g.grant] });
 await permissions.revokeProject(g.project.id);
 const denied = fakeProvider(async () => final()); await assert.rejects(runReviewer(g.owner, c.id, denied.provider)); assert.equal(denied.requests.length, 0); assert.equal(calls, 0);
 const h = await fixture(true, undefined, providerIdentity); await permissions.revokeProject(h.project.id);
 await assert.rejects(createReviewer(h.owner, h.s.id, reviewInput(), { ...empty, capabilities: [h.grant] }));
});

for (const target of ['parent', 'child']) test(`CH-04 ${target} Stop aborts child provider and fences late finding`, async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await createReviewer(f.owner, f.s.id, reviewInput(), empty), entered = barrier(), resume = barrier(); let signal: AbortSignal | undefined;
 const fake = fakeProvider(async (_messages, s) => { signal = s; entered.release(); await resume.promise; return final('APPROVED'); });
 const run = runReviewer(f.owner, child.id, fake.provider); const refused = assert.rejects(run); await entered.promise;
 const stopping = f.owner.stop({ sessionId: target === 'parent' ? f.s.id : child.id, incarnation: child.incarnation });
 assert.equal(signal!.aborted, true); if (target === 'child') assert.equal(f.owner.executionSignal(f.s.id).aborted, false);
 resume.release(); await refused; await stopping;
 const store = (await f.owner.snapshot())!; assert.equal(store.sessions[1].lifecycle, 'cancelled'); assert.equal(store.sessions[1].terminalResult, null);
 assert.equal(store.sessions[0].lifecycle, target === 'parent' ? 'cancelled' : 'running');
 await assert.rejects(runReviewer(f.owner, child.id, fake.provider)); assert.equal(fake.requests.length, 1);
});

test('child model failure is truthful and leaves unrelated parent work running', async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await createReviewer(f.owner, f.s.id, reviewInput(), empty);
 const fake = fakeProvider(async () => 'malformed reply'); await assert.rejects(runReviewer(f.owner, child.id, fake.provider));
 const store = (await f.owner.snapshot())!; assert.equal(store.sessions[1].lifecycle, 'failed'); assert.equal(store.sessions[0].lifecycle, 'running');
 assert.equal(await f.owner.trackWork(f.s.id, async () => 'unrelated'), 'unrelated');
});

test('unconfirmed child work prevents false parent Stop settlement and successful close', async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await createReviewer(f.owner, f.s.id, reviewInput(), empty);
 const fake = fakeProvider(async () => { throw new Error('unconfirmed provider transport failure'); });
 await assert.rejects(runReviewer(f.owner, child.id, fake.provider));
 await assert.rejects(f.owner.stop({ sessionId: f.s.id, incarnation: f.s.incarnation }), /unconfirmed/);
 assert.equal((await f.owner.snapshot())!.sessions[0].lifecycle, 'cancelling'); await assert.rejects(closeAgentSessionAdmission(f.root), /unconfirmed/);
});

for (const state of ['running', 'cancelling', 'cancelled-parent', 'completed-child', 'unknown-child', 'origin-unavailable']) test(`CH-04 restart ${state} retains ownership and executes nothing`, async () => {
 const { runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await f.owner.admitReviewer(f.s.id, reviewInput(), { ...empty, capabilities: [f.grant] });
 if (state === 'completed-child') { await runReviewer(f.owner, child.id, fakeProvider(async () => final('APPROVED MERGE')).provider); await f.owner.interrupt(f.s.id); }
 else await f.owner.start(child.id);
 const running = (await f.owner.snapshot())!;
 if (state === 'cancelling') await f.owner.cancel(f.s.id);
 if (state === 'cancelled-parent') await f.owner.stop({ sessionId: f.s.id, incarnation: f.s.incarnation });
 if (state === 'unknown-child') {
  const call = await f.owner.requestCall(child.id, { capability: 'coding.project.tree', operation: 'list', targetDigest: hash('synthetic attempt'), grantIndex: 0 });
  await f.owner.attemptCall(child.id, call.id, { executorId: 'coding.project.tree/list', buildId: 'v1' }); await f.owner.interrupt(child.id);
 }
 const store = (await f.owner.snapshot())!;
 if (state === 'cancelled-parent' || state === 'cancelling') { store.sessions[1] = running.sessions[1]; store.revision = store.sessions.reduce((n, s) => n + s.revision, 0); }
 const root = await fs.mkdtemp(path.join(lane, 'recovered-')); await fs.mkdir(path.join(root, 'agent-sessions')); await fs.mkdir(path.join(root, 'conversations'));
 if (state !== 'origin-unavailable') await fs.copyFile(path.join(f.root, 'conversations/admin.json'), path.join(root, 'conversations/admin.json'));
 const bytes = JSON.stringify(store); await fs.writeFile(path.join(root, 'agent-sessions/store.json'), bytes);
 const recovered = await recoverAgentSessions(root); assert.ok(recovered.every(s => !s.runnable && s.effectiveCapabilities.length === 0));
 assert.equal(recovered[1].lifecycle, state === 'completed-child' ? 'completed' : 'interrupted');
 if (state === 'unknown-child') assert.equal(recovered[1].calls[0].outcome, 'unknown');
 if (state === 'origin-unavailable') assert.ok(recovered.every(s => s.originAvailability.status === 'ORIGIN_UNAVAILABLE'));
 const owner = await openAgentSessions(root), fake = fakeProvider(async () => final());
 await assert.rejects(runReviewer(owner, child.id, fake.provider)); await assert.rejects(owner.requireRunnable(child.id));
 assert.equal(fake.requests.length, 0); assert.equal(calls, 0);
 assert.equal(await fs.readFile(path.join(root, 'agent-sessions/store.json'), 'utf8'), bytes);
 assert.equal((await validateAgentSessions(root))!.sessions[1].parentId, f.s.id);
});

for (const variation of ['orphan', 'broader', 'grandchild', 'duplicate-child', 'missing-input', 'root-finding']) test(`recovery refuses ${variation} child records without repair`, async () => {
 const { runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await f.owner.admitReviewer(f.s.id, reviewInput(), empty);
 await runReviewer(f.owner, child.id, fakeProvider(async () => final()).provider);
 const store = (await f.owner.snapshot())!, c = store.sessions[1];
 if (variation === 'orphan') c.parentId = 'as_00000000-0000-4000-8000-000000000009';
 if (variation === 'broader') c.envelope.capabilities = [{ ...f.grant, roots: [f.repo] }];
 if (variation === 'missing-input') c.events[0].result = null;
 if (variation === 'root-finding') c.parentId = null;
 if (variation === 'grandchild' || variation === 'duplicate-child') {
  const next = structuredClone(c); next.id = 'as_00000000-0000-4000-8000-000000000010';
  next.parentId = variation === 'grandchild' ? c.id : f.s.id;
  next.events.forEach((e, i) => { e.id = `ae_00000000-0000-4000-8000-${String(i + 10).padStart(12, '0')}`; });
  store.sessions.push(next); store.revision += next.revision;
 }
 const file = path.join(f.root, 'agent-sessions/store.json'), bytes = JSON.stringify(store); await fs.writeFile(file, bytes);
 await assert.rejects(recoverAgentSessions(f.root)); assert.equal(await fs.readFile(file, 'utf8'), bytes);
});

test('Stop during child admission leaves no child execution and no parent terminal escape', async () => {
 const f = await fixture(true, undefined, providerIdentity), entered = barrier(), resume = barrier();
 const root = await fs.mkdtemp(path.join(lane, 'admission-race-')); await fs.mkdir(path.join(root, 'conversations'));
 await fs.copyFile(path.join(f.root, 'conversations/admin.json'), path.join(root, 'conversations/admin.json'));
 const owner = await openAgentSessions(root, { write: async (...args) => { if (JSON.parse(args[2]).sessions.length === 2) { entered.release(); await resume.promise; } await durableWrite(...args); } });
 const parent = await owner.admit({ origin: f.s.origin, envelope: empty, provider: providerIdentity }); await owner.start(parent.id);
 const admitting = owner.admitReviewer(parent.id, reviewInput(), empty); await entered.promise;
 const stop = owner.stop({ sessionId: parent.id, incarnation: parent.incarnation }); resume.release(); const child = await admitting; await stop;
 await assert.rejects(owner.start(child.id)); assert.ok((await owner.snapshot())!.sessions.every(s => s.lifecycle === 'cancelled'));
});

test('finding persistence failure is visible and cannot become parent approval or a clean close', async () => {
 const { runReviewer } = await import('./agentReviewer.js');
 const f = await fixture(true, async (...args) => { if (JSON.parse(args[2]).sessions.some((s: { parentId: string | null; lifecycle: string }) => s.parentId && s.lifecycle === 'completed')) throw new Error('synthetic finding write failure'); await durableWrite(...args); }, providerIdentity);
 const child = await f.owner.admitReviewer(f.s.id, reviewInput(), empty);
 await assert.rejects(runReviewer(f.owner, child.id, fakeProvider(async () => final('APPROVED')).provider));
 await assert.rejects(f.owner.flush()); await assert.rejects(closeAgentSessionAdmission(f.root));
 const store = (await validateAgentSessions(f.root))!; assert.equal(store.sessions[0].lifecycle, 'running'); assert.equal(store.sessions[1].lifecycle, 'running'); assert.equal(store.sessions[1].terminalResult, null);
});

test('parent terminal transitions refuse while child remains active; lost shared origin blocks both', async () => {
 const f = await fixture(true, undefined, providerIdentity); const child = await f.owner.admitReviewer(f.s.id, reviewInput(), empty); await f.owner.start(child.id);
 await assert.rejects(f.owner.fail(f.s.id), /child/); await assert.rejects(f.owner.interrupt(f.s.id), /child/);
 await fs.unlink(path.join(f.root, 'conversations/admin.json'));
 await assert.rejects(f.owner.requireRunnable(child.id), /origin/); await assert.rejects(f.owner.requireRunnable(f.s.id), /origin/);
 const recovered = await recoverAgentSessions(f.root); assert.ok(recovered.every(s => s.originAvailability.status === 'ORIGIN_UNAVAILABLE'));
});

test('parent Stop during real child tree work retains read receipt but suppresses late finding and reinsertion', async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await createReviewer(f.owner, f.s.id, reviewInput(), { ...empty, capabilities: [f.grant] });
 const entered = barrier(), resume = barrier(); let signal: AbortSignal | undefined;
 readHook = async input => { signal = input.signal; entered.release(); await resume.promise; return coding.listProjectTree(f.request.arguments); };
 const fake = fakeProvider(async messages => JSON.stringify({ ...f.request, callId: JSON.parse(messages.at(-1)!.content).callId }));
 const run = runReviewer(f.owner, child.id, fake.provider), refused = assert.rejects(run); await entered.promise;
 const stop = f.owner.stop({ sessionId: f.s.id, incarnation: f.s.incarnation }); assert.equal(signal!.aborted, true);
 resume.release(); await refused; await stop;
 const store = (await f.owner.snapshot())!; assert.equal(store.sessions[1].calls[0].outcome, 'completed');
 assert.equal(store.sessions[1].lifecycle, 'cancelled'); assert.equal(store.sessions[1].terminalResult, null); assert.equal(fake.requests.length, 1); assert.equal(calls, 1);
});

test('Stop during finding write suppresses return while preserving an already accepted receipt', async () => {
 const { runReviewer } = await import('./agentReviewer.js'); const entered = barrier(), resume = barrier();
 const f = await fixture(true, async (...args) => { if (JSON.parse(args[2]).sessions.some((s: { parentId: string | null; lifecycle: string }) => s.parentId && s.lifecycle === 'completed')) { entered.release(); await resume.promise; } await durableWrite(...args); }, providerIdentity);
 const child = await f.owner.admitReviewer(f.s.id, reviewInput(), empty);
 const running = runReviewer(f.owner, child.id, fakeProvider(async () => final('PASS')).provider), refused = assert.rejects(running); await entered.promise;
 const stop = f.owner.stop({ sessionId: f.s.id, incarnation: f.s.incarnation }); resume.release(); await refused; await stop;
 const store = (await f.owner.snapshot())!; assert.equal(store.sessions[0].lifecycle, 'cancelled'); assert.equal(store.sessions[1].lifecycle, 'completed');
 assert.deepEqual(store.sessions[1].terminalResult, { kind: 'reviewer-finding', sha256: hash('PASS') });
});

test('older matched 1D reader refuses new Reviewer receipts rather than inventing authority', async () => {
 const { runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await f.owner.admitReviewer(f.s.id, reviewInput(), empty); await runReviewer(f.owner, child.id, fakeProvider(async () => final()).provider);
 const source = await exec('/usr/bin/git', ['show', 'b60be206c9687708ae518925607f7cdd768b2e47:server/agentSessionContracts.ts']);
 const old = path.join(f.root, 'old-contract.ts'); await fs.writeFile(old, source.stdout);
 const code = `import fs from 'node:fs'; import {parseAgentSessionStore} from ${JSON.stringify('file://' + old)}; try {parseAgentSessionStore(JSON.parse(fs.readFileSync(${JSON.stringify(path.join(f.root, 'agent-sessions/store.json'))},'utf8'))); process.exit(9);} catch {process.stdout.write('REFUSED');}`;
 assert.equal((await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code])).stdout, 'REFUSED');
});

test('ordinary Chat routes have no production import path to Reviewer orchestration', async () => {
 const ts = await import('typescript'); const visited = new Set<string>();
 async function inspect(file: string): Promise<void> {
  if (visited.has(file)) return; visited.add(file);
  assert.notEqual(path.basename(file), 'agentReviewer.ts');
  const source = ts.createSourceFile(file, await fs.readFile(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const imports: string[] = [];
  function visit(node: import('typescript').Node) {
   if (ts.isImportDeclaration(node) && !node.importClause?.isTypeOnly && ts.isStringLiteral(node.moduleSpecifier)) imports.push(node.moduleSpecifier.text);
   if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) imports.push(node.arguments[0].text);
   ts.forEachChild(node, visit);
  }
  visit(source);
  for (const name of imports.filter(n => n.startsWith('.'))) {
   const target = path.resolve(path.dirname(file), name.replace(/\.js$/, '.ts'));
   if (await fs.stat(target).then(s => s.isFile(), () => false)) await inspect(target);
  }
 }
 const routes = await fs.readdir(path.resolve('server/routes'));
 for (const file of routes.filter(f => f.endsWith('.ts') && !f.endsWith('.test.ts'))) await inspect(path.resolve('server/routes', file));
 assert.ok(visited.size > routes.length);
});

test('current policy revocation during finding persistence fences the returned advisory result', async () => {
 const { createReviewer, runReviewer } = await import('./agentReviewer.js'); const entered = barrier(), resume = barrier();
 const f = await fixture(true, async (...args) => { if (JSON.parse(args[2]).sessions.some((s: { parentId: string | null; lifecycle: string }) => s.parentId && s.lifecycle === 'completed')) { entered.release(); await resume.promise; } await durableWrite(...args); }, providerIdentity);
 const child = await createReviewer(f.owner, f.s.id, reviewInput(), { ...empty, capabilities: [f.grant] });
 let step = 0; const fake = fakeProvider(async messages => ++step === 1 ? JSON.stringify({ ...f.request, callId: JSON.parse(messages.at(-1)!.content).callId }) : final('derived from scoped data'));
 const run = runReviewer(f.owner, child.id, fake.provider), refused = assert.rejects(run); await entered.promise;
 await permissions.revokeProject(f.project.id); resume.release(); await refused;
 const store = (await f.owner.snapshot())!; assert.equal(store.sessions[1].calls[0].outcome, 'completed'); assert.equal(store.sessions[1].lifecycle, 'completed');
 assert.equal(store.sessions[0].lifecycle, 'running'); assert.equal(calls, 1);
});

test('duplicate Reviewer runners cannot start a second provider or fail the active child', async () => {
 const { runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await f.owner.admitReviewer(f.s.id, reviewInput(), empty), entered = barrier(), resume = barrier();
 const fake = fakeProvider(async () => { entered.release(); await resume.promise; return final('one finding'); });
 const active = runReviewer(f.owner, child.id, fake.provider); await entered.promise;
 await assert.rejects(runReviewer(f.owner, child.id, fake.provider)); assert.equal((await f.owner.snapshot())!.sessions[1].lifecycle, 'running');
 resume.release(); assert.equal((await active).text, 'one finding'); assert.equal(fake.requests.length, 1);
});

test('fresh Node process preserves child lineage and advisory history without resuming execution', async () => {
 const { runReviewer } = await import('./agentReviewer.js'); const f = await fixture(true, undefined, providerIdentity);
 const child = await f.owner.admitReviewer(f.s.id, reviewInput(), empty); await runReviewer(f.owner, child.id, fakeProvider(async () => final('MERGE')).provider);
 const bytes = await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8');
 const code = `import {openAgentSessions,recoverAgentSessions,validateAgentSessions} from ${JSON.stringify(new URL('./agentSessions.ts', import.meta.url).href)}; const root=${JSON.stringify(f.root)};const owner=await openAgentSessions(root);let refused=false;try{await owner.requireRunnable(${JSON.stringify(child.id)});}catch{refused=true;}console.log(JSON.stringify({refused,records:await validateAgentSessions(root),recovery:await recoverAgentSessions(root)}));`;
 const observed = JSON.parse((await exec(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', code])).stdout);
 assert.equal(observed.refused, true); assert.equal(observed.records.sessions[1].parentId, f.s.id); assert.equal(observed.records.sessions[1].terminalResult.kind, 'reviewer-finding');
 assert.ok(observed.recovery.every((s: { runnable: boolean; effectiveCapabilities: unknown[] }) => !s.runnable && s.effectiveCapabilities.length === 0));
 assert.equal(await fs.readFile(path.join(f.root, 'agent-sessions/store.json'), 'utf8'), bytes);
});
