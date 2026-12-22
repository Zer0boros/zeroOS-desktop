/** Real child/protocol/channel with fake-only model dependencies; no inference. */
import assert from 'node:assert/strict';
import {spawn, execFile} from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import test from 'node:test';
import {Writable} from 'node:stream';
import {WorkerChannel} from './mlxWorkerChannel.js';
import {createAIRuntime} from './mlxRuntime.js';
import {createModelProvider} from './modelProvider.js';
import {decodeCallerResponse} from './codingCallerProtocol.js';
const fixture=fileURLToPath(new URL('./mlxTransportFixture.py',import.meta.url));
const canonical='synthetic/builtin-model',snapshot='a'.repeat(40);
async function childFixture(args:string[]=[], _pinned=false){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'mlx-transport-'));
 const target=await fs.realpath(dir).then(root=>path.join(root,'snapshots',snapshot));
 await fs.mkdir(target,{recursive:true});
 await fs.writeFile(path.join(target,'config.json'),'{"model_type":"synthetic"}');
 await fs.writeFile(path.join(target,'model.safetensors'),'fixture');
 const script='import sys; from omlx.modelPin import snapshot_fingerprint; print(snapshot_fingerprint(sys.argv[1]))';
 const pin=await promisify(execFile)('/usr/bin/python3',['-B','-c',script,target],{cwd:path.dirname(fixture)});
 const descriptor={model:canonical, modelPath:target,modelSnapshot:snapshot,modelFingerprint:pin.stdout.trim(),locatorKind:'hf-snapshot' as const};
 const stat=await fs.stat(target,{bigint:true});
 const expectedView=path.join('/.vol',String(stat.dev),String(stat.ino));
 const child=spawn('/usr/bin/python3',['-B',fixture,...args,'--fixture-expected-view',expectedView,'--private-model-channel'],{
   env:{PATH:'/usr/bin:/bin',PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','pipe','pipe']});
 let stdout='',stderr='';child.stdout.on('data',b=>{stdout+=b;});child.stderr.on('data',b=>{stderr+=b;});
 const closed=new Promise<void>((resolve,reject)=>{child.once('error',reject);child.once('close',()=>resolve());});
 const pipe=child.stdio[3];
 assert.ok(pipe instanceof Writable);
 function bind(failed:(error:Error)=>void){
   assert.ok(pipe instanceof Writable);
   const channel=new WorkerChannel(child,failed,undefined,(id,payload)=>{
     if(['load','count_tokens','chat'].includes(payload.op))pipe.write(JSON.stringify({id,op:payload.op,batch:payload.batch??false,mode:payload.mode??''})+'\n');
   });
   pipe.write(JSON.stringify({schema:1,epoch:channel.identity,runtime:'mlx-lm',model:descriptor})+'\n');
   return channel;
 }
 return {child,target,descriptor,bind,get stdout(){return stdout;},get stderr(){return stderr;},async cleanup(){pipe.end();child.stdin.end();const timer=setTimeout(()=>child.kill('SIGKILL'),2000);try{await closed;}finally{clearTimeout(timer);await fs.rm(dir,{recursive:true,force:true});}}};
}
test('library Python and native stdout stay diagnostic; one correlated reply per load/chat/coding/reasoning',async()=>{
 const f=await childFixture(),failures:Error[]=[];const channel=f.bind(e=>failures.push(e));
 try{
  const loaded=await channel.request({op:'load'},5000);assert.equal(loaded.model,canonical);
  for(const mode of ['chat','coding','reasoning']){const reply=await channel.request({op:'chat',mode,maxTokens:32,thinkingBudget:32,messages:[{role:'user',content:'synthetic'}]},5000);assert.equal(reply.text,'fixture answer');assert.equal(reply.mode,mode);}
  assert.equal(channel.invalid,false);assert.deepEqual(failures,[]);
  const rows=f.stdout.trim().split('\n').map(line=>JSON.parse(line) as {id:string;protocol:number});assert.equal(rows.length,4);assert.equal(new Set(rows.map(r=>r.id)).size,4);assert.ok(rows.every(r=>r.protocol===1));
  assert.match(f.stderr,/synthetic library stdout: load/);assert.match(f.stderr,/synthetic native fd1: load/);assert.match(f.stderr,/synthetic library stdout: generate/);assert.match(f.stderr,/synthetic native fd1: generate/);
 }finally{await f.cleanup();}
});
test('library diagnostic plus load failure returns one error envelope; channel remains usable',async()=>{
 const f=await childFixture(['--load-error']);const channel=f.bind(()=>{});
 try{await assert.rejects(channel.request({op:'load'},5000),/synthetic load failure/);const health=await channel.request({op:'health'},5000);assert.equal(health.loaded,false);assert.equal(channel.invalid,false);assert.match(f.stderr,/synthetic library stdout: load/);assert.equal(f.stdout.trim().split('\n').length,2);}finally{await f.cleanup();}
});
test('actual protocol corruption remains fatal after diagnostic separation',async()=>{
 const f=await childFixture(['--corrupt-protocol']);const channel=f.bind(()=>{});
 try{await assert.rejects(channel.request({op:'load'},5000),/Invalid MLX response envelope/);assert.equal(channel.invalid,true);}finally{await f.cleanup();}
});
test('provider keeps canonical model and snapshot metadata; transport never repairs missing caller token',async()=>{
 const f=await childFixture([],true);const runtime=createAIRuntime({approvedModel:f.descriptor,exists:()=>true,spawn:((..._args:Parameters<typeof spawn>)=>f.child) as typeof spawn});const provider=createModelProvider(runtime);
 try{
  const status=await provider.load();assert.equal(status.model,canonical);assert.equal(status.modelSnapshot,snapshot);assert.equal(status.modelPath,f.target);
  const selection={provider:'local-mlx',model:canonical,runtime:'mlx-lm',mode:'coding' as const,temperature:0,maxTokens:32};
  const reply=await provider.generateCaller!([{role:'user',content:'synthetic'}],selection,undefined,{inspectWire:()=>{},beforeDispatch:async()=>{},contextAdmission:{beforeDispatch:async()=>{},settled:()=>{}}});
  assert.equal(reply.model,canonical);assert.equal(reply.provider,'local-mlx');assert.throws(()=>decodeCallerResponse(reply.text,'required-token',[],false),/CALLER_INVALID_KEYS/);
  assert.equal(JSON.parse(reply.text).token,undefined);assert.equal(provider.status().loaded,true);assert.equal(provider.status().state,'ready');
 }finally{await provider.stop(0);await f.cleanup();}
});

test('malformed snapshot identity metadata remains a fatal protocol result',async()=>{
 const f=await childFixture(['--bad-snapshot']);const channel=f.bind(()=>{});
 try{await assert.rejects(channel.request({op:'load'},5000),/Invalid MLX response envelope/);assert.equal(channel.invalid,true);}finally{await f.cleanup();}
});
test('placement ignores inherited main selection and accepts an explicit approved target',async()=>{
 const target='/private/tmp/synthetic-hf/snapshots/'+snapshot;
 const moduleURL=new URL('./mlxRuntime.ts',import.meta.url).href;
 const loader=process.execArgv[process.execArgv.indexOf('--import')+1];
 const {stdout}=await promisify(execFile)(process.execPath,['--import',loader,'--input-type=module','--eval',`const {mainRuntimeDependencies}=await import(${JSON.stringify(moduleURL)});process.stdout.write(JSON.stringify(mainRuntimeDependencies()));`],{env:{...process.env,ZEROOS_MAIN_MODEL:canonical,ZEROOS_MAIN_MODEL_PATH:target,ZEROOS_MAIN_MODEL_SNAPSHOT:snapshot}});
 const dependencies=JSON.parse(stdout) as string[];assert.ok(!dependencies.includes(target));assert.ok(!dependencies.includes(path.resolve(canonical)));
 const {mainRuntimeDependencies}=await import('./mlxRuntime.js');
 assert.ok(mainRuntimeDependencies({model:canonical,modelPath:target,modelSnapshot:snapshot,modelFingerprint:'a'.repeat(64),locatorKind:'hf-snapshot'}).includes(target));
});


test('worker-side admission covers cold direct, queued, and protected loader entry points',async()=>{
 const script=fileURLToPath(new URL('./n106WorkerAdmission_test.py',import.meta.url));
 const result=await promisify(execFile)('/usr/bin/python3',['-B',script],{env:{PATH:'/usr/bin:/bin',PYTHONNOUSERSITE:'1'}});
 assert.match(result.stderr,/\nRan 14 tests in [\d.]+s\n\nOK\s*$/);
});

test('health-only parent checks the channel without inheriting ambient model selection or dispatching a load',async t=>{
 const keys=['ZEROOS_MAIN_MODEL','ZEROOS_MAIN_MODEL_PATH','ZEROOS_MAIN_MODEL_SNAPSHOT','ZEROOS_APPROVED_MODEL_FINGERPRINT',
   'ZEROOS_APPROVED_MODEL_DIRECTORY','PYTHONPATH','ZEROOS_FIXTURE_UNRELATED'];
 for(const key of keys){
   const previous=process.env[key];process.env[key]='synthetic-ambient';
   t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
 }
 let launches=0;
 const runtime=createAIRuntime({exists:()=>true,spawn:((binary:string,args:string[],options:Parameters<typeof spawn>[2])=>{
   assert.equal(binary,'/usr/bin/sandbox-exec');
   assert.ok(!args.includes('--private-model-channel'));
   for(const key of keys)assert.equal(options?.env?.[key],undefined,key);
   assert.equal(options?.env?.HF_HUB_OFFLINE,'1');launches++;
   return spawn('/usr/bin/python3',['-B',fixture],options);
 }) as typeof spawn});
 try{
   assert.equal((await runtime.startAIRuntime()).loaded,false);
   await assert.rejects(runtime.loadAIRuntime(),/bound model operation/);
   await assert.rejects(runtime.countPromptTokens([{role:'user',content:'synthetic'}]),/bound model operation/);
   await assert.rejects(runtime.loadCapability('vision'),/not accepting|approved optional model/);
   assert.equal(launches,1);
 }finally{await runtime.stopAIRuntime(0);}
});

test('the parent rejects a correlated result for a different model and retires its worker', async t => {
  for (const op of ['count_tokens', 'chat'] as const) {
    await t.test(op, async () => {
      const fixture = await childFixture(['--wrong-receipt-for-' + op]);
      const runtime = createAIRuntime({approvedModel:fixture.descriptor, exists:()=>true,
        spawn:(()=>fixture.child) as unknown as typeof spawn});
      try {
        assert.equal((await runtime.loadAIRuntime()).loaded, true);
        const messages = [{role:'user', content:'synthetic'}] as const;
        const request = op === 'chat' ? runtime.chatAIRuntime([...messages]) : runtime.countPromptTokens([...messages]);
        await assert.rejects(request, /Invalid MLX response envelope/);
        assert.equal(fixture.child.killed, true);
        assert.equal(runtime.getCodingModelIdentity(), undefined);
        assert.equal(runtime.getAIRuntimeStatus().loaded, false);
      } finally { await runtime.stopAIRuntime(0); await fixture.cleanup(); }
    });
  }
});

test('a writable approved folder loads in place and serves the same selection', async () => {
  const f = await childFixture();
  const before = await fs.readFile(path.join(f.target,'model.safetensors'));
  const runtime = createAIRuntime({approvedModel:f.descriptor, exists:()=>true, spawn:(()=>f.child) as unknown as typeof spawn});
  try {
    assert.equal((await runtime.loadAIRuntime()).loaded, true);
    assert.equal(runtime.getCodingModelIdentity()?.modelFingerprint, f.descriptor.modelFingerprint);
    const reply = await runtime.chatAIRuntime([{role:'user', content:'synthetic'}]);
    assert.equal(reply.text, 'fixture answer');
    assert.deepEqual(await fs.readFile(path.join(f.target,'model.safetensors')), before);
  } finally { await runtime.stopAIRuntime(0); await f.cleanup(); }
});

test('a synthetic weight file changed by the loader is refused before the selection becomes ready', async () => {
  const f = await childFixture(['--change-file-during-load']);
  const runtime = createAIRuntime({approvedModel:f.descriptor, exists:()=>true, spawn:(()=>f.child) as unknown as typeof spawn});
  try {
    await assert.rejects(runtime.loadAIRuntime(), /The approved model files changed or are unavailable\./);
    assert.equal(runtime.getCodingModelIdentity(), undefined);
    assert.equal(runtime.getAIRuntimeStatus().loaded, false);
    assert.equal(await fs.readFile(path.join(f.target,'model.safetensors'),'utf8'), 'fixture updated');
  } finally { await runtime.stopAIRuntime(0); await f.cleanup(); }
});
