/** Run33 native synthetic qualification. Every filesystem/authority fixture is
 * disposable; all process observation, custody and sandbox exec are real. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFile,spawn } from 'node:child_process';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { observeWorkspaceIdentities } from './codingWorkspaceRecoveryObservation.ts';
import { promisify } from 'node:util';
import { callerFixture } from './codingCallerFixture.ts';
import { workspaceHash } from './codingWorkspaceForms.ts';
import { callerHash, callerId } from './callerContracts.ts';
import { rootIdentity, durableWrite } from './lifecycleStoreIO.ts';
import { fileHash } from './codingCheckRunner.ts';
import { inspectDependencySource } from './codingDependencySnapshot.ts';
import { initializeWorkspaceRecoveryObserver, workspaceRecoverySlot } from './codingWorkspaceRecoveryObservation.ts';
import { resolveWorkspaceCheckProfile, snapshotFreshness, type WorkspaceCheckTools } from './codingWorkspaceCheckSnapshot.ts';
const root = process.argv[2], mode = String('pass');
assert.match(path.basename(root), /^run36-native-/);
const exec = promisify(execFile);
const parent = path.dirname(root), workspace = root + '-workspace', work = root + '-work', install = root + '-installation';
for (const p of [workspace, work, install])
    await fs.mkdir(p, {
        mode: 0o700
    });
const helper = process.env.ZEROOS_DJOB_HELPER!, gate = process.env.ZEROOS_DJOB_GATE!, node = process.env.ZEROOS_CHECK_TEST_NODE!, compiler = process.env.ZEROOS_CHECK_TEST_TYPESCRIPT!;
assert.ok(helper && gate && node && compiler);
const recoveryCase=process.env.ZEROOS_DJOB_RECOVERY_CASE;
const testKind = process.argv[3]?.startsWith('bootstrap-') || recoveryCase==='cancel' || mode === 'tsx-pass' || mode === 'stop-after' || mode === 'J' || mode === 'K' || mode==='binary-output';
const manifest = JSON.stringify({
    name: 'synthetic', version: '1.0.0', type: 'module', dependencies: testKind ? {
        tsx: '4.23.13'
    } : {
        tiny: '1.0.0'
    }
});
const packages: Array<{
    name: string;
    root: string;
}> = [], sources: WorkspaceCheckTools['installation']['sources'] = [];
let lock: Record<string, unknown>;
if (testKind) {
    const depRoot = path.dirname(compiler);
    const tsxPkgs = ['tsx', 'esbuild', '@esbuild/darwin-arm64'];
    const lockPkgs: Record<string, unknown> = {
        '': {
            dependencies: {
                tsx: '4.23.13'
            }
        }
    };
    for (const name of tsxPkgs) {
        const source = await fs.realpath(path.join(depRoot, name)), m = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
        const loc = path.join(install, 'node_modules', name);
        await fs.mkdir(path.dirname(loc), {
            recursive: true
        });
        await fs.symlink(source, loc);
        packages.push({
            name, root: source
        });
        sources.push({
            root: source, identity: await inspectDependencySource(source, [source], {
                excludeNestedNodeModules: true
            }), excludeNestedNodeModules: true
        });
        lockPkgs['node_modules/' + name] = {
            version: m.version, ...(m.dependencies ? {
                dependencies: m.dependencies
            } : {}), ...(m.optionalDependencies ? {
                optionalDependencies: m.optionalDependencies
            } : {}), ...(m.peerDependencies ? {
                peerDependencies: m.peerDependencies
            } : {}), ...(m.peerDependenciesMeta ? {
                peerDependenciesMeta: m.peerDependenciesMeta
            } : {})
        };
    }
    lock = {
        lockfileVersion: 3, packages: lockPkgs
    };
}
else {
    const tiny = path.join(install, 'node_modules/tiny');
    await fs.mkdir(tiny, {
        recursive: true
    });
    await fs.writeFile(path.join(tiny, 'package.json'), JSON.stringify({
        name: 'tiny', version: '1.0.0', type: 'module', main: 'index.js', types: 'index.d.ts'
    }));
    await fs.writeFile(path.join(tiny, 'index.js'), 'export const answer=42;\n');
    await fs.writeFile(path.join(tiny, 'index.d.ts'), 'export declare const answer: number;\n');
    packages.push({
        name: 'tiny', root: tiny
    });
    sources.push({
        root: tiny, identity: await inspectDependencySource(tiny)
    });
    lock = {
        lockfileVersion: 3, packages: {
            '': {
                dependencies: {
                    tiny: '1.0.0'
                }
            }, 'node_modules/tiny': {
                version: '1.0.0'
            }
        }
    };
}
await fs.writeFile(path.join(workspace, 'package.json'), manifest);
await fs.writeFile(path.join(workspace, 'package-lock.json'), JSON.stringify(lock));
await fs.mkdir(path.join(workspace, 'src'));
await fs.writeFile(path.join(workspace, 'src/main.ts'), testKind ? 'const answer: number = 42; void answer;\n' : "import {answer} from 'tiny';const value:number=answer;void value;\n");
await fs.writeFile(path.join(workspace, 'tsconfig.json'), JSON.stringify({
    compilerOptions: {
        target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, types: [], lib: ['ES2022']
    }, files: ['src/main.ts']
}));
if (testKind)
    await fs.writeFile(path.join(workspace, 'src/pass.test.ts'), "import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';test('actual TSX',async()=>{" + ((['stop-after', 'J', 'K'].includes(mode)||recoveryCase==='cancel') ? "fs.writeFileSync(process.env.TMPDIR+'/project-ready',String(process.pid));await new Promise(r=>setTimeout(r,30000));" : "") + "assert.equal(6*7,42);});\n");
if (mode === 'dirty') {
    await exec('/usr/bin/git', ['init', '-q', workspace]);
    await exec('/usr/bin/git', ['-C', workspace, 'add', '--', 'package.json', 'package-lock.json', 'tsconfig.json', 'src/main.ts']);
    await exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null', '-C', workspace, '-c', 'user.name=Synthetic', '-c', 'user.email=synthetic@example.invalid', 'commit', '-qm', 'fixture']);
    await fs.writeFile(path.join(workspace, 'src/main.ts'), "import {answer} from 'tiny';const current: number=answer+1;void current;\n");
}
if(mode==='outscope-config'){await fs.writeFile(root+'-unapproved.json',JSON.stringify({compilerOptions:{strict:true}}));await fs.writeFile(path.join(workspace,'tsconfig.json'),JSON.stringify({extends:'../'+path.basename(root)+'-unapproved.json',files:['src/main.ts']}));}
if(mode==='binary-output')await fs.writeFile(path.join(workspace,'src/pass.test.ts'),"import test from 'node:test';test('encoded output bound',()=>{process.stdout.write(Buffer.alloc(20000));});\n");
if (mode === 'failed'||recoveryCase==='failed-import')
    await fs.writeFile(path.join(workspace, 'src/main.ts'), "import {answer} from 'tiny';const value:string=answer;void value;\n");
const jobHelper = mode === 'L' ? process.env.ZEROOS_DJOB_LOSS_HELPER! : helper;
const tools: WorkspaceCheckTools = {
    node: {
        path: node, sha256: await fileHash(node)
    }, compiler: {
        root: compiler, identity: await inspectDependencySource(compiler)
    }, gate: {
        path: gate, sha256: await fileHash(gate)
    }, helper: {
        path: jobHelper, sha256: await fileHash(jobHelper)
    }, observer: {
        path: helper, sha256: await fileHash(helper)
    }, installation: {
        root: install, approvalRefs: [{
                owner: 'pe', id: callerId('da'), sha256: callerHash(sources)
            }], sources, packages
    }, workParent: work
};
const descriptor = await resolveWorkspaceCheckProfile(tools, testKind ? 'tests' : 'typecheck');
const f = callerFixture(root);
Object.assign(f.grant.root, await rootIdentity(workspace));
f.grant.scopes = [{
        id: 'source', kind: 'subtree', path: 'src'
    }, ...['package.json', 'package-lock.json', 'tsconfig.json'].map((p, i) => ({
        id: 'input' + i, kind: 'file' as const, path: p
    }))];
f.grant.checkProfiles = [{
        id: descriptor.id, revision: 1, sha256: callerHash(descriptor), inputScopeIds: f.grant.scopes.map(s => s.id), dependencyApprovalRefs: tools.installation.approvalRefs
    }];
f.coding.threads[0].turns=[];f.coding.threads[0].revision=0;f.coding.caller.executions=[];f.coding.reservations=[];f.coding.recoverySlots=[];
await initializeWorkspaceRecoveryObserver(tools.observer);
const config=await import('./config.ts');
mock.module(new URL('./config.ts',import.meta.url).href,{namedExports:{...config,configFilePath:()=>path.join(root,'fixture-config.json'),readConfig:async()=>({dataRoot:root,layoutVersion:1})}});
const {ordinaryOperations}=await import('./ordinaryOperations.js');ordinaryOperations.open('running');
const supervisor=await import('./supervisor.ts');mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{...supervisor,canAcceptAIRequests:()=>true,status:()=>({lifecycle:'ready'}),prepareWorkspaceRecoveryPublication:async()=>{}}});
for(const d of ['coding/tasks/workspace-artifacts','permissions','agent-sessions'])await fs.mkdir(path.join(root,d),{recursive:true});
await fs.writeFile(path.join(root,'fixture-config.json'),JSON.stringify({dataRoot:root}));
await durableWrite(root,'coding/store.json',JSON.stringify(f.coding));await durableWrite(root,'permissions/store.json',JSON.stringify(f.pe));await durableWrite(root,'agent-sessions/store.json',JSON.stringify({schemaVersion:2,revision:0,sessions:[]}));
const {createCodingCallerBackend}=await import('./codingCaller.ts');
const coding=await import('./codingAgent.ts');
const {callerProposalSha}=await import('./codingCallerForms.ts');
const {observeCallerTarget}=await import('./codingCallerEvidence.ts');
let writerPath=process.env.ZEROOS_WORKSPACE_TEST_WRITER??'/private/tmp/zer0-run35-work/writer';
if(process.argv[3]==='47-edit'){const source=(await fs.readFile(new URL('./native/coding-file-handoff.c',import.meta.url),'utf8')).replace('if (pause_test(id, "after_publish"))','if (1)');const fixture=path.join(root,'writer-frontier.c');await fs.writeFile(fixture,source);writerPath=root+'-unknown-writer';await exec('/usr/bin/clang',['-Wall','-Wextra','-Werror','-Wno-deprecated-declarations','-O2','-DCODING_HANDOFF_TEST',fixture,'-o',writerPath]);}
let script:Array<(ctx:{token:string;messages:import('./mlxRuntime.ts').AIRuntimeMessage[];results:import('./codingCaller.ts').TrustedCallerResult[]})=>unknown>=[],index=0;
const tuples:unknown[]=[],wires:string[]=[];let hold=false,entered:()=>void=()=>{};let releaseProvider:()=>void=()=>{};const testCase=process.argv[3];let promptTokens=100;let dispatchedGenerations=0;

const provider:import('./codingCaller.ts').CallerProvider={id:f.execution.selection.provider,status:()=>({loaded:true,state:'ready',model:f.execution.selection.model,runtime:'mlx-lm'} as import('./mlxRuntime.ts').AIRuntimeStatus),countCallerTokens:async(_messages,selection)=>{assert.deepEqual(selection,f.execution.selection);return {promptTokens,contextWindowTokens:131072};},generateCaller:async(messages,selection,signal,hooks)=>{
 assert.deepEqual(selection,f.execution.selection);tuples.push(structuredClone(selection));const wire=JSON.stringify({op:'chat',messages,maxTokens:selection.maxTokens,temperature:selection.temperature,mode:selection.mode,requireContextAdmission:true,protocol:1,id:'scripted:'+tuples.length});wires.push(wire);hooks.inspectWire(wire);await hooks.contextAdmission.beforeDispatch();await hooks.beforeDispatch();dispatchedGenerations++;entered();
 if(hold)await new Promise<void>((resolve,reject)=>{releaseProvider=resolve;signal!.addEventListener('abort',()=>reject(Object.assign(new Error('scripted Stop'),{cancelled:true})),{once:true});});
 const token=/Current generation token: ([^\n]+)/.exec(messages[0].content)![1];
 const results=messages.flatMap(m=>{try{const v=JSON.parse(m.content);return typeof v.callId==='string'&&v.outcome?[v]:[];}catch{return [];}});
 const value=script[index++]({token,messages,results});
 return {ok:true,text:typeof value==='string'?value:JSON.stringify(value),provider:selection.provider,model:selection.model,runtime:'mlx-lm',mode:selection.mode,thinkingHidden:true,privateReasoning:'RUN36_PRIVATE_REASONING_MUST_NEVER_PUBLISH'};
}};
const backend=createCodingCallerBackend(root,provider,{writer:{path:writerPath,sha256:await fileHash(writerPath)},check:tools});
const base={kind:'zer0.caller-response',version:1};
const call=(request:unknown)=>(ctx:{token:string})=>({...base,type:'CALL',token:ctx.token,request});
const read=call({family:'READ',op:'file',scopeId:'source',relativePath:'src/main.ts',cursor:null,maxBytes:16384});
const edit=(text:string)=>(ctx:{token:string;results:import('./codingCaller.ts').TrustedCallerResult[]})=>{const ev=ctx.results.filter(r=>r.evidenceIds.length).at(-1)!.data.evidence as import('./codingCallerForms.ts').CallerEvidence;return {...base,type:'CALL',token:ctx.token,request:{family:'EDIT',op:'edit',relativePath:'src/main.ts',beforeEvidenceId:ev.id,expectedSha256:ev.source.sha256,text}};};
const check=call({family:'CHECK',op:'run',profileId:descriptor.id,checkKind:'typecheck',snapshotId:null});
const final=(text:string)=>(ctx:{results:import('./codingCaller.ts').TrustedCallerResult[]})=>{if(text==='A complete')assert.equal(ctx.results.at(-1)!.data.status,'CONFIRMED_PASSED');if(text==='B repaired')assert.deepEqual(ctx.results.filter(r=>'status' in r.data).map(r=>r.data.status),['CONFIRMED_FAILED','CONFIRMED_PASSED']);return {...base,type:'FINAL',text,evidenceIds:ctx.results.flatMap(r=>r.evidenceIds)};};

const {createCallerRoute}=await import('./routes/codingCaller.js');
const {openCodingAgentSessions,recoverAgentSessions}=await import('./agentSessions.js');
const {retainedWorkspaceLeases,assertWorkspaceQuiescent}=await import('./codingWorkspace.js');
const {beginDataRootTransition}=await import('./dataRoot.js');
const pe=await import('./permissions.js');
const {captureDataRoot}=await import('./backupCapture.js');
const evidence:Record<string,unknown>={root,testCase,provider:'scripted',seams:['synthetic config','Supervisor ready status only'],cases:[]};
const input=(label:string,previousExecutionId:string|null=null,expectedRevision=0)=>({threadId:f.ids.thread,expectedRevision,idempotencyId:label,requestText:'Synthetic '+label,selection:f.execution.selection,grantIds:[f.grant.id],priorEvidenceIds:[],previousExecutionId});
async function accept(label:string,steps:typeof script){script=steps;index=0;const a=await backend.submit(input(label));assert.equal(a.duplicate,false);if(a.duplicate)throw new Error('fixture');return a;}
async function settled(label:string,steps:typeof script){const a=await accept(label,steps);const state=await backend.wait(a.executionId);evidence.state=state;evidence.accepted=a;return {a,state};}
function barrier(){let enter!:()=>void,release!:()=>void;return {entered:new Promise<void>(r=>enter=r),release:()=>release(),enter:()=>enter(),wait:()=>new Promise<void>(r=>release=r)};}
const rename=fs.rename;let fired=false;let writeBarrier:ReturnType<typeof barrier>|undefined;
const matches=(relative:string,value:any)=>{
 const ex=value.caller?.executions?.at(-1),rt=value.sessions?.at(-1);
 if(testCase==='stop-response')return relative==='agent-sessions/store.json'&&rt?.generations?.at(-1)?.responseKind==='CALL'&&rt.calls.length===0;
 if(testCase==='stop-edit')return relative==='coding/store.json'&&value.writes?.at(-1)?.state==='prepared';
 if(testCase==='stop-check')return relative==='coding/store.json'&&value.caller?.checkJobs?.at(-1)?.state==='release_armed';
 if(testCase==='fault-generation')return relative==='agent-sessions/store.json'&&rt?.generations?.length>0&&rt.generations.at(-1).dispatch==='not_attempted';
 if(testCase==='fault-attempt')return relative==='agent-sessions/store.json'&&rt?.generations?.at(-1)?.dispatch==='attempted';
 if(testCase==='fault-tool-result')return relative==='agent-sessions/store.json'&&rt?.calls?.at(-1)?.resultRef!==null&&rt?.calls?.at(-1)?.settlement==='confirmed';
 if(testCase==='fault-final')return relative==='coding/store.json'&&ex?.phase==='settling';
 if(testCase==='fault-terminal')return relative==='agent-sessions/store.json'&&rt?.terminalResult!==null&&rt?.terminalResult!==undefined;
 if(testCase==='fault-ack'||testCase==='stop-final')return relative==='coding/store.json'&&ex?.publication?.acknowledged===true;
 if(testCase==='fault-access-proposal')return relative==='coding/store.json'&&value.caller?.access?.length>0;
 if(testCase==='fault-access-decision')return relative==='permissions/store.json'&&value.callerDecisions?.length>0;
 if(testCase==='fault-access-ack')return relative==='coding/store.json'&&value.caller?.access?.at(-1)?.ackDigest!==null&&value.caller?.access?.at(-1)?.ackDigest!==undefined;
 return false;
};
fs.rename=async(from,to)=>{const destination=String(to),relative=path.relative(root,destination);let value:any=null;
 if(['coding/store.json','agent-sessions/store.json','permissions/store.json'].includes(relative))value=JSON.parse(await fs.readFile(from,'utf8'));
 if(!fired&&value&&matches(relative,value)){fired=true;evidence.frontier={relative,sha256:workspaceHash(await fs.readFile(from)),post:value};
  if(testCase.startsWith('stop-')){writeBarrier!.enter();await writeBarrier!.wait();}
  else throw Object.assign(new Error('RUN36_INJECTED_RENAME_EIO '+testCase),{code:'EIO'});
 }
 return rename(from,to);
};syncBuiltinESMExports();
if(testCase==='47-edit'){const {a,state}=await settled(testCase,[read,edit('Native publication with UNKNOWN observation\n')]);const c=await coding.readCodingWorkspaceStore(root);assert.equal(c.writes.length,1);assert.equal(c.writes[0].state,'unknown');assert.equal(await fs.readFile(workspace+'/src/main.ts','utf8'),'Native publication with UNKNOWN observation\n');await assert.rejects(assertWorkspaceQuiescent(root));await fs.writeFile(root+'-47-seed.json',JSON.stringify({a,testCase,providerInvocations:tuples.length,state}));evidence.state=state;
}else if(testCase==='47-count-cancel'||testCase==='47-count-return'||testCase==='47-count-no-capacity'||testCase==='47-reply'||testCase==='47-timeout'||testCase==='47-crash'||testCase==='47-exit'){
 let enter!:()=>void;const ready=new Promise<void>(r=>enter=r);let release!:()=>void;const gate=new Promise<void>(r=>release=r);
 const original=provider.generateCaller!;
 if(testCase.startsWith('47-count'))provider.countCallerTokens=async(_m,_s,signal)=>{enter();if(testCase==='47-count-cancel')await new Promise<void>((_r,reject)=>signal!.addEventListener('abort',()=>reject(Object.assign(new Error('counter cancelled'),{cancelled:true})),{once:true}));else await gate;return testCase==='47-count-no-capacity'?{promptTokens:100}:{promptTokens:100,contextWindowTokens:131072};};
 else provider.generateCaller=async(...args)=>{const reply=await original(...args);enter();await gate;if(testCase==='47-timeout'||testCase==='47-exit'){const {WorkerChannel}=await import('./mlxWorkerChannel.js');const child=spawn(process.execPath,['-e',testCase==='47-exit'?"process.stdin.once('data',()=>process.exit(9))":"process.stdin.resume();setInterval(()=>{},1000)"],{stdio:['pipe','pipe','pipe']});const channel=new WorkerChannel(child,()=>{});try{await channel.request({op:'chat',mode:'coding'},testCase==='47-exit'?5000:20);}finally{await channel.retire(new Error('fixture drained'));}}return reply;};
 const a=await accept(testCase,[read]);await ready;
 if(testCase==='47-crash'){const bytes=await fs.readFile(root+'/coding/store.json');await assert.rejects((await import('./codingCallerSettlement.js')).checkCallerSettlement(root,a.executionId,'synthetic-owner'),/WORKER_UNVERIFIED/);assert.deepEqual(await fs.readFile(root+'/coding/store.json'),bytes);await fs.writeFile(root+'-47-seed.json',JSON.stringify({a,testCase,providerInvocations:tuples.length}));console.log('RUN47_CRASH_FRONTIER');process.exit(0);}
 let state:Awaited<ReturnType<typeof backend.status>>;
 if(testCase==='47-timeout'||testCase==='47-exit'){release();state=await backend.wait(a.executionId);assert.equal(state.outcome,'failed');if(testCase==='47-timeout')await assert.rejects(assertWorkspaceQuiescent(root));else{const rt=await(await openCodingAgentSessions(root)).callerSnapshot();assert.equal((rt!.sessions[0] as import('./codingCallerRuntimeForms.js').CallerRuntimeSession).generations[0].settlement,'cancelled_confirmed');await assertWorkspaceQuiescent(root);}}
 else{const stopped=backend.stop(a);release();state=await stopped;const runtime=await(await openCodingAgentSessions(root)).callerSnapshot(),session=runtime!.sessions[0];assert.ok('generations' in session);const g=session.generations[0];await fs.writeFile(root+'-47-red.json',JSON.stringify({state,g,code:await coding.readCodingWorkspaceStore(root)},null,2));assert.notEqual(g.tokenAdmission.counterSettlement,'unknown','Known/cancelled counter must not become UNKNOWN');if(testCase==='47-count-no-capacity'){assert.equal(g.tokenAdmission.counterSettlement,'confirmed');assert.equal(g.tokenAdmission.capacity,null);}assert.notEqual(g.settlement,'unknown','Received provider reply must not become UNKNOWN');if(testCase==='47-reply')assert.equal(g.settlement,'returned');assert.equal(session.calls.length,0);await assertWorkspaceQuiescent(root);}
 const c=await coding.readCodingWorkspaceStore(root);assert.equal(c.writes.length,0);assert.equal(c.caller!.checkJobs.length,0);
 await fs.writeFile(root+'-47-seed.json',JSON.stringify({a,testCase,providerInvocations:tuples.length,state}));evidence.state=state;
}else if(testCase==='http'){
 const http=await import('node:http');const route=createCallerRoute(async()=>backend);const secret='synthetic-run36-owner';
 const server=http.createServer((req,res)=>{void route({req,res,url:new URL(req.url!,'http://127.0.0.1'),sessionSecret:secret,sendJson:(response,status,body)=>{response.writeHead(status,{'content-type':'application/json'});response.end(JSON.stringify(body));},readJson:async()=>({}),streamUpload:async()=>{throw new Error('unused');}}).catch(e=>{console.error(e);res.destroy();});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));const port=(server.address() as import('node:net').AddressInfo).port;
 async function request(method:string,url:string,body:unknown=null,authorized=true){return new Promise<{status:number;body:any}>((resolve,reject)=>{const req=http.request({host:'127.0.0.1',port,method,path:url,headers:authorized?{'x-zeroos-session':secret}:{}},res=>{let text='';res.on('data',b=>text+=b);res.on('end',()=>resolve({status:res.statusCode!,body:JSON.parse(text)}));});req.on('error',reject);req.end(body===null?undefined:JSON.stringify(body));});}
 let generationEnter!:()=>void;const generationEntered=new Promise<void>(r=>generationEnter=r);entered=()=>generationEnter();hold=true;script=[read,final('HTTP retained final')];index=0;
 const req=http.request({host:'127.0.0.1',port,method:'POST',path:'/coding/caller/submit',headers:{'x-zeroos-session':secret}});req.on('error',()=>{});req.end(JSON.stringify(input('HTTP')));await generationEntered;req.destroy();
 const code=await coding.readCodingWorkspaceStore(root),a=code.caller!.executions[0];const before=await fs.readFile(root+'/coding/store.json');
 assert.equal((await request('GET','/coding/caller/status?executionId='+a.id,null,false)).status,401);
 const active=await request('GET','/coding/caller/poll?executionId='+a.id);assert.equal(active.status,200);assert.equal(active.body.data.state.live,true);assert.equal(active.body.data.state.executionId,a.id);
 assert.equal(await fs.readFile(root+'/coding/store.json').then(workspaceHash),workspaceHash(before));assert.equal(tuples.length,1);
 assert.equal(retainedWorkspaceLeases().size,1);assert.equal(ordinaryOperations.hasWork(),true);assert.equal(ordinaryOperations.hasWorkExcluding(retainedWorkspaceLeases()),false);assert.equal(beginDataRootTransition(),null);await assert.rejects(captureDataRoot(root,{temporaryRoot:parent}));
 hold=false;releaseProvider();const state=await backend.wait(a.id);assert.equal(state.outcome,'completed');assert.equal(state.answer,'HTTP retained final');assert.equal(tuples.length,2);
 const end=await request('GET','/coding/caller/poll?executionId='+a.id+'&cursor='+encodeURIComponent(active.body.data.cursor));assert.equal(end.status,200);assert.ok(end.body.data.activities.some((v:any)=>v.kind==='final'));
 const repeated=await request('GET','/coding/caller/poll?executionId='+a.id+'&cursor='+encodeURIComponent(end.body.data.cursor));assert.deepEqual(repeated.body.data.activities,[]);
 const duplicate=await request('POST','/coding/caller/submit',input('HTTP'));assert.equal(duplicate.status,202);assert.equal(duplicate.body.data.duplicate,true);assert.equal(duplicate.body.data.stored.executionId,a.id);assert.equal(duplicate.body.data.stored.text,state.answer);
 assert.equal((await request('POST','/coding/caller/submit',{...input('HTTP'),requestText:'Different'})).status,409);assert.equal(tuples.length,2);
 assert.equal((await request('GET','/coding/caller/poll?executionId='+a.id+'&cursor=bad')).status,409);
 assert.equal(retainedWorkspaceLeases().size,0);assert.equal(ordinaryOperations.hasWork(),false);const release=beginDataRootTransition();assert.ok(release);release();
 await new Promise<void>(resolve=>server.close(()=>resolve()));evidence.http={state,active:active.body,end:end.body,duplicate:duplicate.body,providerInvocations:tuples.length,noReplay:true};
 // Existing full capture/restore owners consume actual completed caller history.
 for(const d of ['assets','biovault','continuity','conversations','deployment','knowledge','library','memory','projects'])await fs.mkdir(root+'/'+d,{recursive:true});
 await fs.writeFile(root+'/.zeroos-root','');await fs.writeFile(root+'/.zeroos-root.json',JSON.stringify({product:'zeroOS',layoutVersion:1,createdAt:'2026-10-06T00:00:00Z'}));
 await fs.writeFile(root+'/conversations/admin.json',JSON.stringify({schemaVersion:1,revision:0,access:'admin',currentId:'',conversations:[],savedAt:1}));await fs.writeFile(root+'/memory/memories.json',JSON.stringify({schemaVersion:1,memories:[],savedAt:1}));
 const hashes={code:workspaceHash(await fs.readFile(root+'/coding/store.json')),runtime:workspaceHash(await fs.readFile(root+'/agent-sessions/store.json')),pe:workspaceHash(await fs.readFile(root+'/permissions/store.json'))};
 const captured=await captureDataRoot(root,{temporaryRoot:parent});const qualification=await(await import('./restoreQualification.js')).qualifyRestoredRoot({root:captured.dataRoot,temporaryPath:path.dirname(captured.dataRoot),backupName:'synthetic-run36',recoveryPoint:{backupSchemaVersion:'2',createdAt:'2026-10-06T00:00:00Z',includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});
 for(const name of ['Coding','Permissions','Agent Runtime'])assert.equal(qualification.services.find(s=>s.service===name)!.status,'PASS',JSON.stringify(qualification));
 assert.equal(workspaceHash(await fs.readFile(captured.dataRoot+'/coding/store.json')),hashes.code);assert.equal(workspaceHash(await fs.readFile(captured.dataRoot+'/permissions/store.json')),hashes.pe);assert.equal(workspaceHash(await fs.readFile(captured.dataRoot+'/agent-sessions/store.json')),hashes.runtime);
 const historical=await recoverAgentSessions(captured.dataRoot);assert.ok(historical.every(s=>!s.runnable));evidence.capture={hashes,captured,qualification,historical};
}else if(testCase==='stop-generation'||testCase==='duplicate-stop'||testCase==='restart-running'||testCase==='shutdown'){
 let resolve!:()=>void;const ready=new Promise<void>(r=>resolve=r);entered=resolve;hold=true;const a=await accept(testCase,[read,final('must not publish')]);await ready;const owner=await openCodingAgentSessions(root);assert.equal(retainedWorkspaceLeases().size,1);
 if(testCase==='restart-running'){await fs.writeFile(root+'-restart.json',JSON.stringify({a,providerInvocations:tuples.length,codeSha:workspaceHash(await fs.readFile(root+'/coding/store.json')),runtimeSha:workspaceHash(await fs.readFile(root+'/agent-sessions/store.json'))}));console.log('RUN36_RESTART_PRODUCER_EXIT');process.exit(0);}
 if(testCase==='duplicate-stop'){const {Readable}=await import('node:stream');const route=createCallerRoute(async()=>backend);async function authenticatedStop(){const req=Readable.from([Buffer.from(JSON.stringify({executionId:a.executionId,sessionId:a.sessionId,incarnation:a.incarnation}))]) as unknown as import('node:http').IncomingMessage;Object.assign(req,{method:'POST',headers:{'x-zeroos-session':'synthetic-stop-owner'}});let result:{status:number;body:unknown}|undefined;await route({req,res:{} as never,url:new URL('http://fixture/coding/caller/stop'),sessionSecret:'synthetic-stop-owner',sendJson:(_r,status,body)=>result={status,body},readJson:async()=>({}),streamUpload:async()=>{throw new Error('unused');}});assert.equal(result!.status,200,JSON.stringify(result));return result;}const results=await Promise.allSettled([authenticatedStop(),authenticatedStop()]);await fs.writeFile(root+'-duplicate-stop.json',JSON.stringify({a,results:results.map(r=>r.status==='fulfilled'?r:{status:r.status,error:r.reason instanceof Error?r.reason.message:String(r.reason)}),code:JSON.parse(await fs.readFile(root+'/coding/store.json','utf8')),runtime:JSON.parse(await fs.readFile(root+'/agent-sessions/store.json','utf8'))},null,2));assert.ok(results.every(r=>r.status==='fulfilled'),'Exact concurrent Stop duplicates must observe the same durable result');const repeated=await backend.stop(a);assert.equal(repeated.outcome,'stopped');assert.equal(repeated.executionId,a.executionId);assert.equal(tuples.length,1);evidence.duplicates=results;evidence.repeated=repeated;}
 else if(testCase==='shutdown')await owner.close();else {await assert.rejects(backend.stop({...a,incarnation:callerId('ai')}),/STOP_TARGET/);await backend.stop(a);}
 const state=await backend.wait(a.executionId);assert.equal(state.outcome,'stopped');assert.equal(state.answer,null);assert.equal(tuples.length,1);assert.equal(retainedWorkspaceLeases().size,0);assert.equal(ordinaryOperations.hasWork(),false);await ordinaryOperations.drain(200);evidence.state=state;
}else if(testCase==='conflict'){
 const steps=[read,(ctx:Parameters<typeof script[0]>[0])=>{return edit('replacement')(ctx);},final('EDIT falsely claimed complete')];
 let mutated=false;const original=provider.generateCaller!;provider.generateCaller=async(...args)=>{if(tuples.length===1&&!mutated){await fs.writeFile(workspace+'/src/main.ts','HUMAN CURRENT\n');mutated=true;}return original(...args);};
 const {state}=await settled(testCase,steps);const c=await coding.readCodingWorkspaceStore(root);const rt=await(await openCodingAgentSessions(root)).callerSnapshot();const recordedResults=await Promise.all(c.artifacts.filter(a=>a.kind==='caller-evidence'&&a.allocation?.state==='present').map(async a=>{try{return JSON.parse(await fs.readFile(root+'/'+a.relative,'utf8'));}catch{return null;}}));await fs.writeFile(root+'-conflict-reproduction.json',JSON.stringify({root,state,writes:c.writes,runtime:rt,recordedResults,humanBytes:await fs.readFile(workspace+'/src/main.ts','utf8'),providerInvocations:tuples.length},null,2));assert.notEqual(state.outcome,'completed','Stale native EDIT refusal must not reach completed FINAL');assert.equal(state.answer,null);assert.equal(await fs.readFile(workspace+'/src/main.ts','utf8'),'HUMAN CURRENT\n');assert.equal(c.writes.at(-1)!.state,'not_applied');assert.equal(c.writes.at(-1)!.observed!.reason,'before-image changed');assert.ok(recordedResults.some(v=>v?.outcome==='conflict'&&v.data?.state==='not_applied'));evidence.writes=c.writes;const old=callerHash(c.caller!.executions[0]);script=[read,edit('Fresh authorized replacement\n'),final('Fresh explicit retry')];index=0;const continued=await backend.continue({...input('conflict-retry',state.executionId,c.threads[0].revision)});assert.equal(continued.duplicate,false);if(continued.duplicate)throw new Error('fixture');const retry=await backend.wait(continued.executionId);assert.equal(retry.outcome,'completed');assert.equal(await fs.readFile(workspace+'/src/main.ts','utf8'),'Fresh authorized replacement\n');assert.equal(callerHash((await coding.readCodingWorkspaceStore(root)).caller!.executions[0]),old);evidence.retry=retry;
}else if(testCase.startsWith('revoke-')){
 const op=testCase.slice(7),original=provider.generateCaller!;provider.generateCaller=async(...args)=>{if(tuples.length===1)await pe.revokeCallerGrant(root,f.ids.ws,f.grant.id);return original(...args);};
 const before=await fs.readFile(workspace+'/src/main.ts','utf8');const {state}=await settled(testCase,[read,op==='edit'?edit('forbidden'):op==='check'?check:read]);assert.notEqual(state.outcome,'completed');assert.equal(await fs.readFile(workspace+'/src/main.ts','utf8'),before);const c=await coding.readCodingWorkspaceStore(root);assert.equal(c.writes.length,0);assert.equal(c.caller!.checkJobs.length,0);assert.equal(dispatchedGenerations,1);evidence.providerCalls=tuples.length;evidence.dispatches=dispatchedGenerations;evidence.noConsequentialDispatch=true;
}else if(testCase.startsWith('bootstrap-')){
 const file=root+'-caller-tools.json',manifest=JSON.stringify({kind:'zer0.caller-tools',version:1,writer:{path:writerPath,sha256:await fileHash(writerPath)},check:tools});await fs.writeFile(file,manifest);delete process.env.ZEROOS_CALLER_TOOLS_PATH;delete process.env.ZEROOS_CALLER_TOOLS_SHA256;
 if(testCase!=='bootstrap-missing'){process.env.ZEROOS_CALLER_TOOLS_PATH=file;process.env.ZEROOS_CALLER_TOOLS_SHA256=testCase==='bootstrap-mismatch'?'f'.repeat(64):workspaceHash(manifest);}
 const binding=await import('./codingCallerBootstrap.js');if(testCase==='bootstrap-valid'){const b=await binding.codingCallerBackend(root);assert.equal(await binding.codingCallerBackend(root),b);assert.equal(binding.existingCodingCallerBackend(root),b);}else {await assert.rejects(binding.codingCallerBackend(root),testCase==='bootstrap-missing'?/CALLER_TOOLS_UNAVAILABLE/:/CALLER_TOOLS_BINDING/);assert.equal(binding.existingCodingCallerBackend(root),undefined);}assert.equal(tuples.length,0);evidence.fixedTools=true;
}else if(testCase==='tokens'){
 promptTokens=24577;const {state}=await settled(testCase,[final('must not publish')]);assert.equal(state.outcome,'context_limit');assert.equal(state.answer,null);assert.equal(tuples.length,0);
}else if(testCase==='wire-budget'){
 provider.generateCaller=async(_messages,_tuple,_signal,hooks)=>{hooks.inspectWire('w'.repeat(131073));throw new Error('must not dispatch');};const {state}=await settled(testCase,[final('must not publish')]);assert.equal(state.outcome,'failed');assert.equal(state.answer,null);const rt=await(await openCodingAgentSessions(root)).callerSnapshot();const session=rt!.sessions[0];assert.ok('generations' in session);assert.equal(session.generations[0].dispatch,'not_attempted');
}else if(testCase==='context-wire'){
 await fs.writeFile(workspace+'/src/main.ts','a'.repeat(16000));const {state}=await settled(testCase,Array.from({length:16},()=>read));assert.equal(state.outcome,'context_limit');assert.equal(state.answer,null);assert.ok(tuples.length<16);evidence.bound=true;
}else if(testCase==='check-budget'){
 const {state}=await settled(testCase,[check,check,check,check,final('must not publish')]);assert.equal(state.outcome,'budget_exhausted');assert.equal(state.answer,null);const c=await coding.readCodingWorkspaceStore(root);assert.equal(c.caller!.checkJobs.length,3);assert.equal(state.budget.checks,3);evidence.jobs=c.caller!.checkJobs;
}else if(testCase==='source-total'){
 for(let i=0;i<3;i++)await fs.writeFile(workspace+'/src/'+i+'.txt','a'.repeat(750000));const reads=Array.from({length:3},(_,i)=>call({family:'READ',op:'file',scopeId:'source',relativePath:'src/'+i+'.txt',cursor:null,maxBytes:16}));const {state}=await settled(testCase,[...reads,ctx=>{assert.equal(ctx.results.at(-1)!.outcome,'denied');assert.equal(ctx.results.at(-1)!.data.code,'CALLER_INVALID_SOURCE_BUDGET');return final('Bounded distinct source refusal')(ctx);}]);assert.equal(state.outcome,'completed');const c=await coding.readCodingWorkspaceStore(root);assert.equal(c.caller!.evidence.length,2);evidence.sources=c.caller!.evidence;
}else if(testCase==='generation-budget'){
 const {state}=await settled(testCase,Array.from({length:16},()=>read));assert.equal(state.outcome,'budget_exhausted');assert.equal(state.answer,null);assert.equal(tuples.length,16);const c=await coding.readCodingWorkspaceStore(root),rt=await(await openCodingAgentSessions(root)).callerSnapshot();assert.equal(rt!.sessions[0].calls.length,15);assert.equal(state.budget.tools,15);evidence.budget=state.budget;
}else if(testCase==='source-budget'){
 await fs.writeFile(workspace+'/src/large.txt','a'.repeat(1048577));const {state}=await settled(testCase,[call({family:'READ',op:'file',scopeId:'source',relativePath:'src/large.txt',cursor:null,maxBytes:16384}),ctx=>{assert.equal(ctx.results.at(-1)!.outcome,'denied');return final('Bounded refusal')(ctx);}]);assert.equal(state.outcome,'completed');const c=await coding.readCodingWorkspaceStore(root);assert.equal(c.caller!.evidence.length,0);evidence.refusal=true;
}else if(['stop-response','stop-edit','stop-check'].includes(testCase)){
 writeBarrier=barrier();const original=await fs.readFile(workspace+'/src/main.ts','utf8');const a=await accept(testCase,testCase==='stop-edit'?[read,edit('STOP replacement')]:testCase==='stop-check'?[check]:[read]);await writeBarrier.entered;const pending=backend.stop(a);writeBarrier.release();const state=await pending;assert.equal(state.answer,null);assert.notEqual(state.outcome,'completed');assert.equal(await fs.readFile(workspace+'/src/main.ts','utf8'),original);const c=await coding.readCodingWorkspaceStore(root);if(testCase==='stop-response')assert.equal(c.writes.length+c.caller!.checkJobs.length,0);evidence.state=state;evidence.writes=c.writes;evidence.jobs=c.caller!.checkJobs;
}else if(testCase==='stop-final'){
 writeBarrier=barrier();const a=await accept(testCase,[final('durable FINAL')]);await writeBarrier.entered;const pending=backend.stop(a);writeBarrier.release();const state=await pending;assert.equal(state.publicationAcknowledged,true);assert.ok(['completed','stopped'].includes(state.outcome!));if(state.outcome==='completed')assert.equal(state.answer,'durable FINAL');evidence.state=state;evidence.publicationWon=state.outcome==='completed';
}else if(testCase.startsWith('fault-')){
 const accessMode=testCase.includes('access'),target=accessMode?await observeCallerTarget(f.grant.root,'src/main.ts'):null;
 const access=call({family:'ACCESS',op:'propose',target,extent:'file',operation:'read',profileId:null,reason:'Synthetic handoff'});
 const a=await accept(testCase,testCase==='fault-tool-result'?[read,final('must not publish')]:accessMode?[access]:[final('must not publish')]);
 let state:any;try{state=await backend.wait(a.executionId);}catch(error){evidence.observationRefused=error instanceof Error?error.message:String(error);}
 if(testCase==='fault-access-decision'||testCase==='fault-access-ack'){
  assert.equal(state.outcome,'awaiting_access');const proposed=state.pendingAccess;
  await assert.rejects(backend.decide({requestId:proposed.id,decision:'decline',expectedRevision:proposed.sourcePeRevision,grant:null}),/RUN36_INJECTED/);
 }
 assert.equal(fired,true,'Intended writer frontier must actually be reached');
 const code=JSON.parse(await fs.readFile(root+'/coding/store.json','utf8')),rt=JSON.parse(await fs.readFile(root+'/agent-sessions/store.json','utf8'));
 assert.ok(!code.caller.executions.some((e:any)=>e.outcome==='completed'&&e.publication.acknowledged));
 await assert.rejects(captureDataRoot(root,{temporaryRoot:parent}));
 if(!accessMode){assert.equal(retainedWorkspaceLeases().size,1);assert.equal(ordinaryOperations.acquire(),null);await assert.rejects(ordinaryOperations.drain(30));}
 evidence.pending={code,runtime:rt,state,leases:retainedWorkspaceLeases().size,noCompletedSuccess:true};
}else throw new Error('UNKNOWN_TEST_CASE '+testCase);
fs.rename=rename;syncBuiltinESMExports();
assert.ok(!JSON.stringify(evidence).includes('RUN36_PRIVATE_REASONING_MUST_NEVER_PUBLISH'));evidence.providerInvocations=tuples.length;evidence.retainedLeases=retainedWorkspaceLeases().size;
await fs.writeFile(root+'-integration.json',JSON.stringify(evidence,null,2));console.log('RUN36_CASE_PASS '+testCase);
