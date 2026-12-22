/** Run33 native synthetic qualification. Every filesystem/authority fixture is
 * disposable; all process observation, custody and sandbox exec are real. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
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
assert.match(path.basename(root), /^run35-native-/);
const exec = promisify(execFile);
const parent = path.dirname(root), workspace = root + '-workspace', work = root + '-work', install = root + '-installation';
for (const p of [workspace, work, install])
    await fs.mkdir(p, {
        mode: 0o700
    });
const helper = process.env.ZEROOS_DJOB_HELPER!, gate = process.env.ZEROOS_DJOB_GATE!, node = process.env.ZEROOS_CHECK_TEST_NODE!, compiler = process.env.ZEROOS_CHECK_TEST_TYPESCRIPT!;
assert.ok(helper && gate && node && compiler);
const recoveryCase=process.env.ZEROOS_DJOB_RECOVERY_CASE;
const testKind = recoveryCase==='cancel' || mode === 'tsx-pass' || mode === 'stop-after' || mode === 'J' || mode === 'K' || mode==='binary-output';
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
let retainedLeases=0;
mock.module(new URL('./ordinaryOperations.ts',import.meta.url).href,{namedExports:{ordinaryOperations:{acquire:()=>{retainedLeases++;return {prepare:async()=>{},release:()=>{retainedLeases--;}};},failFinalization:(message:string)=>{console.error('FIXTURE_FINALIZATION_LATCH',message);}}}});
mock.module(new URL('./dataRoot.ts',import.meta.url).href,{namedExports:{acquireDataRootMutation:()=>()=>{}}});
const supervisor=await import('./supervisor.ts');mock.module(new URL('./supervisor.ts',import.meta.url).href,{namedExports:{...supervisor,canAcceptAIRequests:()=>true,status:()=>({lifecycle:'ready'}),prepareWorkspaceRecoveryPublication:async()=>{}}});
for(const d of ['coding/tasks/workspace-artifacts','permissions','agent-sessions'])await fs.mkdir(path.join(root,d),{recursive:true});
await fs.writeFile(path.join(root,'fixture-config.json'),JSON.stringify({dataRoot:root}));
await durableWrite(root,'coding/store.json',JSON.stringify(f.coding));await durableWrite(root,'permissions/store.json',JSON.stringify(f.pe));await durableWrite(root,'agent-sessions/store.json',JSON.stringify({schemaVersion:2,revision:0,sessions:[]}));
const {createCodingCallerBackend}=await import('./codingCaller.ts');
const coding=await import('./codingAgent.ts');
const {callerProposalSha}=await import('./codingCallerForms.ts');
const {observeCallerTarget}=await import('./codingCallerEvidence.ts');
const writerPath=process.env.ZEROOS_WORKSPACE_TEST_WRITER??'/private/tmp/zer0-run35-work/writer';
let script:Array<(ctx:{token:string;messages:import('./mlxRuntime.ts').AIRuntimeMessage[];results:import('./codingCaller.ts').TrustedCallerResult[]})=>unknown>=[],index=0;
const tuples:unknown[]=[],wires:string[]=[];let hold=false,entered:()=>void=()=>{};
const provider:import('./codingCaller.ts').CallerProvider={id:f.execution.selection.provider,status:()=>({loaded:true,state:'ready',model:f.execution.selection.model,runtime:'mlx-lm'} as import('./mlxRuntime.ts').AIRuntimeStatus),countCallerTokens:async(_messages,selection)=>{assert.deepEqual(selection,f.execution.selection);return {promptTokens:100,contextWindowTokens:131072};},generateCaller:async(messages,selection,signal,hooks)=>{
 assert.deepEqual(selection,f.execution.selection);tuples.push(structuredClone(selection));const wire=JSON.stringify({op:'chat',messages,maxTokens:selection.maxTokens,temperature:selection.temperature,mode:selection.mode,requireContextAdmission:true,protocol:1,id:'scripted:'+tuples.length});wires.push(wire);hooks.inspectWire(wire);await hooks.contextAdmission.beforeDispatch();await hooks.beforeDispatch();entered();
 if(hold)await new Promise<void>((resolve,reject)=>{signal!.addEventListener('abort',()=>reject(Object.assign(new Error('scripted Stop'),{cancelled:true})),{once:true});});
 const token=/Current generation token: ([^\n]+)/.exec(messages[0].content)![1];
 const results=messages.flatMap(m=>{try{const v=JSON.parse(m.content);return typeof v.callId==='string'&&v.outcome?[v]:[];}catch{return [];}});
 const value=script[index++]({token,messages,results});
 return {ok:true,text:typeof value==='string'?value:JSON.stringify(value),provider:selection.provider,model:selection.model,runtime:'mlx-lm',mode:selection.mode,thinkingHidden:true,privateReasoning:'RUN35_PRIVATE_REASONING_MUST_NEVER_PUBLISH'};
}};
const backend=createCodingCallerBackend(root,provider,{writer:{path:writerPath,sha256:await fileHash(writerPath)},check:tools});
const base={kind:'zer0.caller-response',version:1};
const call=(request:unknown)=>(ctx:{token:string})=>({...base,type:'CALL',token:ctx.token,request});
const read=call({family:'READ',op:'file',scopeId:'source',relativePath:'src/main.ts',cursor:null,maxBytes:16384});
const edit=(text:string)=>(ctx:{token:string;results:import('./codingCaller.ts').TrustedCallerResult[]})=>{const ev=ctx.results.filter(r=>r.evidenceIds.length).at(-1)!.data.evidence as import('./codingCallerForms.ts').CallerEvidence;return {...base,type:'CALL',token:ctx.token,request:{family:'EDIT',op:'edit',relativePath:'src/main.ts',beforeEvidenceId:ev.id,expectedSha256:ev.source.sha256,text}};};
const check=call({family:'CHECK',op:'run',profileId:descriptor.id,checkKind:'typecheck',snapshotId:null});
const final=(text:string)=>(ctx:{results:import('./codingCaller.ts').TrustedCallerResult[]})=>{if(text==='A complete')assert.equal(ctx.results.at(-1)!.data.status,'CONFIRMED_PASSED');if(text==='B repaired')assert.deepEqual(ctx.results.filter(r=>'status' in r.data).map(r=>r.data.status),['CONFIRMED_FAILED','CONFIRMED_PASSED']);return {...base,type:'FINAL',text,evidenceIds:ctx.results.flatMap(r=>r.evidenceIds)};};
let previous:string|null=null,revision=0;
async function run(label:string,steps:typeof script,continuation=false,grantIds=[f.grant.id],priorEvidenceIds:string[]=[]){script=steps;index=0;const input={threadId:f.ids.thread,expectedRevision:revision,idempotencyId:label,requestText:'Synthetic '+label,selection:f.execution.selection,grantIds,priorEvidenceIds,previousExecutionId:previous};const accepted=await (continuation?backend.continue(input):backend.submit(input));assert.equal(accepted.duplicate,false);if(accepted.duplicate)throw new Error('duplicate fixture');previous=accepted.executionId;revision++;const state=await backend.wait(previous);console.log(JSON.stringify({case:label,state}));assert.equal(state.error,null);return state;}
const evidence:Record<string,unknown>={root,tuples,wires,cases:[]};
const A=await run('A',[call({family:'READ',op:'list',scopeId:'source',relativeDirectory:'src',cursor:null,maxEntries:200}),read,edit("import {answer} from 'tiny';const value:number=answer+1;void value;\n"),check,final('A complete')]);assert.equal(A.outcome,'completed');assert.equal(A.answer,'A complete');
let stored=await coding.readCodingWorkspaceStore(root);assert.equal(stored.caller!.checkJobs.length,1);await backend.validate();assert.equal(retainedLeases,0);
const oldExecution=callerHash(stored.caller!.executions[0]),oldTurn=callerHash(stored.threads[0].turns[0]);
const B=await run('B',[read,edit("import {answer} from 'tiny';const value:string=answer;void value;\n"),check,read,edit("import {answer} from 'tiny';const value:number=answer;void value;\n"),check,final('B repaired')]);assert.equal(B.outcome,'completed');stored=await coding.readCodingWorkspaceStore(root);assert.equal(stored.caller!.checkJobs.length,3);assert.equal(callerHash(stored.caller!.executions[0]),oldExecution);assert.equal(callerHash(stored.threads[0].turns[0]),oldTurn);assert.equal(stored.caller!.executions[1].previousExecutionRef!.sha256,callerProposalSha(stored.caller!.executions[0]));await backend.validate();
const C=await run('C',[(ctx)=>{assert.ok(ctx.messages.some(m=>m.content==='A complete'));assert.ok(ctx.messages.some(m=>m.content==='B repaired'));return {...base,type:'FINAL',text:'C follow-up',evidenceIds:[]};}]);assert.equal(C.outcome,'completed');
await fs.mkdir(path.join(workspace,'extra'));await fs.writeFile(path.join(workspace,'extra/one.txt'),'access evidence');
const target=await observeCallerTarget(f.grant.root,'extra/one.txt');
const access=call({family:'ACCESS',op:'propose',target,extent:'file',operation:'read',profileId:null,reason:'Read selected synthetic file'});
const D=await run('D-accept',[access]);assert.equal(D.outcome,'awaiting_access');assert.ok(D.pendingAccess);const newGrant={...f.grant,id:callerId('cg'),operations:['read' as const],scopes:[{id:'extra',kind:'file' as const,path:'extra/one.txt'}],checkProfiles:[]};await backend.decide({requestId:D.pendingAccess!.id,decision:'accept',expectedRevision:D.pendingAccess!.sourcePeRevision,grant:newGrant});const DC=await run('D-continue',[call({family:'READ',op:'file',scopeId:'extra',relativePath:'extra/one.txt',cursor:null,maxBytes:16384}),final('D accepted')],true,[f.grant.id,newGrant.id]);assert.equal(DC.outcome,'completed');
const DD=await run('D-decline',[access]);await backend.decide({requestId:DD.pendingAccess!.id,decision:'decline',expectedRevision:DD.pendingAccess!.sourcePeRevision,grant:null});const DDC=await run('D-decline-continue',[final('D declined acknowledged')],true);assert.equal(DDC.outcome,'completed');
const F=await run('F',[()=>'{"kind":"zer0.caller-response","version":1,"type":"CALL","token":"foreign","request":{"family":"SHELL","argv":["touch"]}}']);assert.equal(F.outcome,'failed');
const G=await run('G',[call({family:'EDIT',op:'create',relativePath:'extra/forbidden.txt',text:'not allowed'})],true);assert.equal(G.outcome,'failed');assert.equal(await fs.stat(path.join(workspace,'extra/forbidden.txt')).then(()=>true,()=>false),false);
const GS=await run('G-read',[call({family:'READ',op:'file',scopeId:'source',relativePath:'extra/one.txt',cursor:null,maxBytes:16384}),(ctx)=>{assert.equal(ctx.results.at(-1)!.outcome,'denied');return {...base,type:'FINAL',text:'Scope refused',evidenceIds:[]};}],true);assert.equal(GS.outcome,'completed');
let resolveEntered:()=>void;const entering=new Promise<void>(resolve=>resolveEntered=resolve);entered=()=>resolveEntered();hold=true;script=[final('MUST NOT FINISH')];index=0;
const E=await backend.submit({threadId:f.ids.thread,expectedRevision:revision++,idempotencyId:'E',requestText:'Synthetic Stop',selection:f.execution.selection,grantIds:[f.grant.id],priorEvidenceIds:[],previousExecutionId:previous});assert.equal(E.duplicate,false);if(E.duplicate)throw new Error('fixture');previous=E.executionId;await entering;assert.equal((await import('./codingWorkspace.js')).retainedWorkspaceLeases().size,1);const stopped=await backend.stop({executionId:E.executionId,sessionId:E.sessionId,incarnation:E.incarnation});hold=false;entered=()=>{};assert.equal(stopped.outcome,'stopped');assert.equal(stopped.answer,null);assert.equal(retainedLeases,0);assert.equal((await import('./codingWorkspace.js')).retainedWorkspaceLeases().size,0);
await run('after-stop',[final('Explicit continuation')],true);
// Synthetic document fixtures. Direct source/TXT/MD/JSON/CSV and normalized HTML.
const texts:Record<string,string>={'a.txt':'first α\nsecond line\n','b.md':'# Synthetic\nbody','c.json':'{"answer":42}','d.csv':'name,value\nsynthetic,42','e.html':'<html><script>PRIVATE_SCRIPT</script><p>Hello &amp; evidence</p></html>'};
for(const [name,text]of Object.entries(texts))await fs.writeFile(path.join(workspace,'src',name),text);
const pdfObjects=['<< /Type /Catalog /Pages 2 0 R >>','<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>','<< /Length 47 >>\nstream\nBT /F1 12 Tf 30 250 Td (Synthetic page one) Tj ET\nendstream','<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 300] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>','<< /Length 47 >>\nstream\nBT /F1 12 Tf 30 250 Td (Synthetic page two) Tj ET\nendstream','<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];let pdf='%PDF-1.4\n';const offsets=[0];for(const [i,obj]of pdfObjects.entries()){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${obj}\nendobj\n`;}const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 8\n0000000000 65535 f \n`+offsets.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+`trailer\n<< /Size 8 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;await fs.writeFile(path.join(workspace,'src','f.pdf'),pdf);
const zipRoot=path.join(root,'docx-fixture');await fs.mkdir(path.join(zipRoot,'word'),{recursive:true});await fs.mkdir(path.join(zipRoot,'_rels'));await fs.writeFile(path.join(zipRoot,'[Content_Types].xml'),'<Types/>');await fs.writeFile(path.join(zipRoot,'_rels','.rels'),'<Relationships/>');await fs.writeFile(path.join(zipRoot,'word','document.xml'),'<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>First paragraph</w:t></w:r></w:p><w:p/><w:p><w:r><w:t>Third paragraph</w:t></w:r></w:p></w:body></w:document>');await exec('/usr/bin/zip',['-q',path.join(workspace,'src','g.docx'),'[Content_Types].xml','_rels/.rels','word/document.xml'],{cwd:zipRoot});
const docs=[...Object.keys(texts),'f.pdf','g.docx'];const steps:typeof script=docs.map(name=>call({family:'READ',op:'file',scopeId:'source',relativePath:'src/'+name,cursor:null,maxBytes:16384}));steps.push((ctx)=>{for(const r of ctx.results)assert.equal(r.outcome,'ok',JSON.stringify(r));assert.ok(ctx.messages.some(m=>m.content.includes('Synthetic page one')&&m.content.includes('Synthetic page two')));assert.ok(ctx.messages.some(m=>m.content.includes('First paragraph')&&m.content.includes('Third paragraph')));const docx=ctx.results.find(r=>(r.data.evidence as import('./codingCallerForms.js').CallerEvidence).extraction.kind==='docx')!;assert.deepEqual((docx.data.locators as Array<{number:number}>).map(x=>x.number),[1,2,3]);return {...base,type:'FINAL',text:'Documents qualified',evidenceIds:ctx.results.flatMap(r=>r.evidenceIds)};});const J=await run('J',steps);assert.equal(J.outcome,'completed');
stored=await coding.readCodingWorkspaceStore(root);const je=stored.caller!.evidence.filter(x=>x.turnId===J.turnId);assert.equal(je.length,7);assert.equal(je.find(x=>x.source.relative.endsWith('f.pdf'))!.extraction.kind,'pdf');assert.equal(je.find(x=>x.source.relative.endsWith('g.docx'))!.extraction.kind,'docx');assert.ok(stored.caller!.resources.filter(r=>r.purpose==='document').every(r=>r.state==='released'));
const I=await run('I',[call({family:'READ',op:'list',scopeId:'source',relativeDirectory:'src',cursor:null,maxEntries:2}),(ctx)=>{const ev=ctx.results.at(-1)!.data.evidence as import('./codingCallerForms.ts').CallerEvidence;assert.ok(ev.cursor);return {...base,type:'CALL',token:ctx.token,request:{family:'READ',op:'list',scopeId:'source',relativeDirectory:'src',cursor:ev.cursor,maxEntries:2}};},call({family:'READ',op:'file',scopeId:'source',relativePath:'src/a.txt',cursor:null,maxBytes:8}),(ctx)=>{const ev=ctx.results.at(-1)!.data.evidence as import('./codingCallerForms.ts').CallerEvidence;assert.ok(ev.cursor);return {...base,type:'CALL',token:ctx.token,request:{family:'READ',op:'file',scopeId:'source',relativePath:'src/a.txt',cursor:ev.cursor,maxBytes:8}};},final('Pages qualified')]);assert.equal(I.outcome,'completed');
const created=await run('CREATE',[call({family:'EDIT',op:'create',relativePath:'src/created.ts',text:'export const created = 42;\n'}),final('Created through native writer')]);assert.equal(created.outcome,'completed');assert.equal(await fs.readFile(path.join(workspace,'src/created.ts'),'utf8'),'export const created = 42;\n');
const writesBeforePartial=(await coding.readCodingWorkspaceStore(root)).writes.length;
const partial=await run('partial-before',[call({family:'READ',op:'file',scopeId:'source',relativePath:'src/main.ts',cursor:null,maxBytes:8}),edit('Must never write partial before-image')]);assert.equal(partial.outcome,'failed');assert.equal((await coding.readCodingWorkspaceStore(root)).writes.length,writesBeforePartial);
await run('partial-continue',[final('Partial edit refused')],true);

await backend.validate();stored=await coding.readCodingWorkspaceStore(root);assert.equal(stored.caller!.checkJobs.length,3,'No replay of any previous CHECK');assert.equal(retainedLeases,0);
for(const a of stored.artifacts){const text=await fs.readFile(path.join(root,a.relative),'utf8');assert.ok(!text.includes('RUN35_PRIVATE_REASONING_MUST_NEVER_PUBLISH'));assert.ok(!text.includes('PRIVATE_SCRIPT'));}
const rt=JSON.parse(await fs.readFile(path.join(root,'agent-sessions/store.json'),'utf8'));for(const s of rt.sessions){assert.deepEqual(s.provider.config,{mode:f.execution.selection.mode,maxTokens:f.execution.selection.maxTokens,temperature:f.execution.selection.temperature});for(const g of s.generations.filter((g:any)=>g.dispatch==='attempted'))assert.ok(wires.some(w=>workspaceHash(w)===g.wireSha));}
const activity=await backend.poll(I.executionId,null);assert.ok(activity.activities.some(a=>a.kind==='read'));assert.ok(activity.activities.some(a=>a.kind==='final'));assert.ok(!JSON.stringify(activity).includes('RUN35_PRIVATE_REASONING_MUST_NEVER_PUBLISH'));
// Authenticated handler exercised with the real backend and bounded streams;
// socket/disconnect/reconnect campaigns remain Run36.
const {Readable}=await import('node:stream');const {createCallerRoute}=await import('./routes/codingCaller.js');
const route=createCallerRoute(async()=>backend);let routeDispatches=0;
async function request(method:string,url:string,body:unknown,authenticated=true){
 const req=Readable.from(body===null?[]:[Buffer.from(JSON.stringify(body))]) as unknown as import('node:http').IncomingMessage;
 Object.assign(req,{method,headers:authenticated?{'x-zeroos-session':'run35-owner'}:{}});let response:{status:number;body:unknown}|null=null;
 const handled=await route({req,res:{} as import('node:http').ServerResponse,url:new URL('http://fixture'+url),sessionSecret:'run35-owner',sendJson:(_res,status,body)=>{response={status,body};},readJson:async()=>({}),streamUpload:async()=>{throw new Error('unavailable');}} as import('./routes/types.js').RouteContext);assert.equal(handled,true);routeDispatches++;return response!;
}
const beforeUnauthorized=await fs.readFile(path.join(root,'coding/store.json'),'utf8');assert.equal((await request('GET','/coding/caller/status?executionId='+I.executionId,null,false)).status,401);assert.equal(await fs.readFile(path.join(root,'coding/store.json'),'utf8'),beforeUnauthorized);
assert.equal((await request('GET','/coding/caller/status?executionId='+I.executionId,null)).status,200);assert.equal((await request('GET','/coding/caller/poll?executionId='+I.executionId,null)).status,200);assert.equal((await request('GET','/coding/caller/status?executionId='+I.executionId+'&extra=1',null)).status,409);
script=[final('API public final')];index=0;const apiInput={threadId:f.ids.thread,expectedRevision:revision++,idempotencyId:'API-submit',requestText:'Synthetic API submit',selection:f.execution.selection,grantIds:[f.grant.id],priorEvidenceIds:[],previousExecutionId:previous};const accepted=await request('POST','/coding/caller/submit',apiInput);assert.equal(accepted.status,202);const submitted=(accepted.body as {data:{executionId:string}}).data;const apiState=await backend.wait(submitted.executionId);assert.equal(apiState.outcome,'completed');assert.equal(apiState.answer,'API public final');assert.equal(retainedLeases,0);evidence.api={routeDispatches,unauthorizedNoEffect:true,acceptedStatus:202,result:apiState};
evidence.cases={A,B,C,D,DC,DD,DDC,E:stopped,F,G,GS,J,I};evidence.checkJobs=stored.caller!.checkJobs.map(j=>({id:j.id,state:j.state,resultRef:j.resultRef}));evidence.documentEvidence=je;evidence.retainedLeases=retainedLeases;evidence.activities=activity;evidence.providerInvocations=tuples.length;evidence.noReplay=true;
await fs.writeFile(root+'-evidence.json',JSON.stringify(evidence,null,2));console.log('RUN35_SCRIPTED_FLOW_PASS');
