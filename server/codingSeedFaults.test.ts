import assert from 'node:assert/strict';import {test,mock} from 'node:test';
import {coding,fixture,fs,path,home,permissions,calls} from './codingBuild.fixture.js';
const c=await import('./conversations.js'),adapter=await import('./conversationCodingAdapter.js');
test('held copy reports unresolved until publication, then GET returns the single identity',async()=>{
 await fixture();const {sourceBuild}=await import('./seedScenario.fixture.js'),source=await sourceBuild('approved','held');const proposal=await adapter.proposeSaveCodingElsewhere('user',source.chatId,source.task.id),destination=await fs.mkdtemp(path.join(home,'save-held-'));
 let entered!:()=>void,release!:()=>void;const at=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r),mkdir=fs.mkdir.bind(fs);
 const stub=mock.method(fs,'mkdir',async(...args:Parameters<typeof fs.mkdir>)=>{if(String(args[0])===path.join(destination,'copy')){entered();await gate;}return mkdir(...args);});
 const request={version:1,...proposal,access:'user',conversationId:source.chatId,destination,name:'copy'},post=adapter.saveCodingElsewhere(request);
 try{await at;const state=await adapter.getCodingSeedOperation('user',proposal.operationId);assert.equal(state.state,'unresolved');assert.equal(state.taskId,undefined);await assert.rejects(adapter.saveCodingElsewhere(request),/refused|interrupted/);release();const result=await post;assert.equal((await adapter.getCodingSeedOperation('user',proposal.operationId)).taskId,result.taskId);assert.equal((await adapter.saveCodingElsewhere(request)).taskId,result.taskId);const chat=(await c.loadWorkspace('user')).workspace.conversations.find(c=>c.id===result.newConversationId)!;assert.equal(chat.forkRef?.kind,'code-copy');assert.equal(chat.forkRef?.seedOperationId,proposal.operationId);assert.equal((await coding.listStatus()).tasks.length,2);
 }finally{release();await post;stub.mock.restore();}
});
for(const fault of ['eexist','revoked'] as readonly string[])test(`seed ${fault} retains source and partial state without replay`,async()=>{
 const f=await fixture(),{sourceBuild}=await import('./seedScenario.fixture.js'),source=await sourceBuild('review_ready',fault),proposal=await adapter.proposeSaveCodingElsewhere('user',source.chatId,source.task.id),destination=await fs.mkdtemp(path.join(home,'seed-fault-')),target=path.join(destination,'copy');
 const before=JSON.stringify(source.task),count=calls.length,request={version:1,...proposal,access:'user',conversationId:source.chatId,destination,name:'copy'};
 let stub:ReturnType<typeof mock.method>|undefined;
 if(fault==='eexist'){await fs.mkdir(target);await fs.writeFile(path.join(target,'owner'),'do not touch');}
 if(fault==='revoked')await permissions.revokeProject(source.project.id);
 if(fault==='registration'||fault==='binding'){const rename=fs.rename.bind(fs);stub=mock.method(fs,'rename',async(...args:Parameters<typeof fs.rename>)=>{const to=String(args[1]);if(fault==='registration'&&to===path.join(f.root,'coding/store.json')||fault==='binding'&&to.includes('conversations')&&(await fs.stat(path.join(target,'.git')).catch(()=>null)))throw new Error('Injected '+fault+' frontier');return rename(...args);});}
 try{await assert.rejects(adapter.saveCodingElsewhere(request));}finally{stub?.mock.restore();}
 const outcome=await adapter.getCodingSeedOperation('user',proposal.operationId);assert.equal(outcome.taskId,undefined);await assert.rejects(adapter.saveCodingElsewhere(request),/refused|interrupted|reservation|already/i);assert.equal(calls.length,count);assert.equal(JSON.stringify((await coding.listStatus()).tasks.find(t=>t.id===source.task.id)),before);
 if(fault==='revoked')await assert.rejects(fs.stat(target),{code:'ENOENT'});else assert.ok((await fs.stat(target)).isDirectory());
 if(fault==='eexist')assert.equal(await fs.readFile(path.join(target,'owner'),'utf8'),'do not touch');
});

test('partial publication frontiers remain refused after a real process restart',async t=>{
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');const exec=promisify(execFile);
 for(const phase of ['registration','binding']){const out=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/codingSeedFault.worker.ts',phase],{timeout:45000});const row=JSON.parse(out.stdout.trim());t.diagnostic(out.stdout.trim());const resumed=await exec(process.execPath,['--experimental-test-module-mocks','--import','tsx','server/codingSeedRestart.worker.ts'],{env:{...process.env,HOME:row.home,ZEROOS_BUILD_FIXTURE_HOME:row.home},timeout:30000});t.diagnostic(resumed.stdout.trim());}
});
