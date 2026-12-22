import assert from 'node:assert/strict';import {mock} from 'node:test';
import {coding,fixture,fs,path,home,permissions,calls} from './codingBuild.fixture.js';
const adapter=await import('./conversationCodingAdapter.js');
const fault=String(process.argv[2]);
// This worker writes one JSON record to stdout for the parent process.
// Keep inference diagnostics on stderr, including during fixture setup.
mock.method(console, 'info', (...args:unknown[])=>console.error(...args));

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
await fs.writeFile(path.join(home,'seed-request.json'),JSON.stringify(request));console.log(JSON.stringify({home,phase:fault,retained:true,taskId:source.task.id}));
