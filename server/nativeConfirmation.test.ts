import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture} from './testSupport/identityConsequenceFixture.js';
const effect={kind:'storage.eject' as const,target:'/dev/disk9',details:'Eject synthetic volume; no data is erased.',fingerprint:'a'.repeat(64),ttlMs:120000};
async function wait(f:Awaited<ReturnType<typeof fixture>>){for(let i=0;i<100;i++){const p=f.host.poll(f.headers);if(p&&p.kind!=='identity.pair')return p;await new Promise(r=>setTimeout(r,2));}throw Error('No native request');}
for(const scenario of ['approve','deny','cancel','Stop','EOF','expired','wrong-effect','revoked','replay'])test('Option1 exact native effect '+scenario,{timeout:10000},async t=>{
 const f=await fixture();t.after(f.close);const token=f.cookie.match(/(?:^|; )zeroos_identity=([^;]+)/)![1];const ticket=f.runtime.admit(token,'admin')!;t.after(ticket.release);
 assert.equal(typeof (f.runtime as any).confirmEffect,'function','Identity must own native system-effect authority');
 const pending=(f.runtime as any).confirmEffect(ticket,effect);const request=await wait(f);assert.equal(request.kind,'storage.eject');assert.equal(request.target,effect.target);
 if(scenario==='Stop')await f.host.duringSafetyStop(async()=>{});else if(scenario==='EOF')f.host.close();else if(scenario==='expired'){f.tick();f.host.poll(f.headers);}else f.host.respond(f.headers,{id:request.id,digest:request.digest,decision:['deny','cancel'].includes(scenario)?scenario:'approve-fresh'});
 if(['deny','cancel','Stop','EOF','expired'].includes(scenario)){await assert.rejects(pending);return;}
 const permit=await pending;let effects=0;
 if(scenario==='revoked')f.runtime.endHostAdmin();
 if(['wrong-effect','revoked'].includes(scenario)){assert.throws(()=>permit.consume(scenario==='wrong-effect'?{...effect,target:'/dev/disk8'}:effect));assert.equal(effects,0);return;}
 permit.consume(effect);effects++;
 if(scenario==='replay')assert.throws(()=>permit.consume(effect));
 assert.equal(effects,1);assert.equal(f.host.respond(f.headers,{id:request.id,digest:request.digest,decision:'approve-fresh'}),false);
});
test('Option1 unknown effect is refused without a native prompt',{timeout:10000},async t=>{const f=await fixture();t.after(f.close);const ticket=f.runtime.admit(f.cookie.match(/(?:^|; )zeroos_identity=([^;]+)/)![1],'admin')!;t.after(ticket.release);assert.equal(typeof (f.runtime as any).confirmEffect,'function');await assert.rejects((f.runtime as any).confirmEffect(ticket,{...effect,kind:'arbitrary.command'}));assert.equal(f.host.poll(f.headers),null);});

test('Option1 descriptor refuses coercion, control characters and extra fields',async()=>{
 const {parseConsequentialEffect}=await import('../shared/contracts/nativeConfirmation.js');
 for(const value of [ {...effect,fingerprint:{toString:()=>effect.fingerprint}}, {...effect,target:'a\nforged label'}, {...effect,details:'a\u202eb'}, {...effect,command:'rm'}, {...effect,target:'"'.repeat(1024),details:'"'.repeat(2048)}, {...effect,ttlMs:120001} ])assert.throws(()=>parseConsequentialEffect(value));
});

test('Option1 request disconnect cancels pending native request and invalidates approved proof',{timeout:10000},async t=>{
 const f=await fixture();t.after(f.close);const ticket=f.runtime.admit(f.cookie.match(/(?:^|; )zeroos_identity=([^;]+)/)![1],'admin')!;t.after(ticket.release);
 for(const afterApproval of [false,true]){
  const controller=new AbortController();const pending=(f.runtime as any).confirmEffect(ticket,effect,controller.signal);const request=await wait(f);
  if(afterApproval)f.host.respond(f.headers,{id:request.id,digest:request.digest,decision:'approve-fresh'});
  const permit=afterApproval?await pending:null;controller.abort();
  if(permit)assert.throws(()=>permit.consume(effect));
  else {assert.equal(f.host.poll(f.headers),null);await assert.rejects(pending);}
 }
});

for(const decision of ['approve','deny','Stop','root-drift'])test('real Identity → HostEntry → purge clock owner '+decision,{timeout:10000},async t=>{
 const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
 const {PurgeClock}=await import('./purgeClock.js');const root=await fs.mkdtemp(path.join(os.tmpdir(),'native-clock-owner-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));await fs.mkdir(path.join(root,'projects'));
 const f=await fixture();t.after(f.close);const ticket=f.runtime.admit(f.cookie.match(/(?:^|; )zeroos_identity=([^;]+)/)![1],'admin')!;t.after(ticket.release);
 const clock=new PurgeClock(()=>({wall:1700000000000,mono:100,continuous:true})),review=await clock.review(root);
 const pending=clock.confirm(root,review.token,async effect=>{
  const proof=await f.runtime.confirmEffect(ticket,effect);
  if(decision==='root-drift'){await fs.rename(root,root+'-old');t.after(()=>fs.rm(root+'-old',{recursive:true,force:true}));await fs.mkdir(root);await fs.mkdir(path.join(root,'projects'));}
  return proof;
 });
 const request=await wait(f);assert.equal(request.kind,'purge-clock.confirm');assert.equal(request.target,root);
 if(decision==='Stop')await f.host.duringSafetyStop(async()=>{});
 else f.host.respond(f.headers,{id:request.id,digest:request.digest,decision:decision==='deny'?'deny':'approve-fresh'});
 if(decision==='approve'){await pending;assert.ok(await clock.authority(root));}
 else {await assert.rejects(pending);assert.equal(await fs.readFile(path.join(root,'projects/purge-clock.json')).then(()=>true,()=>false),false);}
});


for(const route of ['/lifecycle/stop','/lifecycle/restart'])test('lifecycle fence drains pending confirmation lease: '+route,{timeout:10000},async t=>{
 const f=await fixture();t.after(f.close);
 const {OrdinaryOperations}=await import('./ordinaryOperations.js');const operations=new OrdinaryOperations();operations.open('running');
 const lease=operations.acquire()!;const ticket=f.runtime.admit(f.cookie.match(/(?:^|; )zeroos_identity=([^;]+)/)![1],'admin')!;t.after(ticket.release);
 const pending=f.runtime.confirmEffect(ticket,effect).finally(()=>lease.release());
 const refused=assert.rejects(pending);const request=await wait(f);
 assert.equal(typeof (f.host as any).duringLifecycleRequest,'function');
 await (f.host as any).duringLifecycleRequest('POST',route,async()=>{operations.close();await operations.drain(100);assert.equal(operations.hasWork(),false);operations.open('off');});
 await refused;assert.equal(f.host.poll(f.headers),null);
 assert.equal(f.host.respond(f.headers,{id:request.id,digest:request.digest,decision:'approve-fresh'}),false);
 operations.open('running');assert.ok(operations.acquire());
});

// Execute the production index dispatch statement itself with its real route dispatcher.
// Do not boot index: that would compose live services. Keep enclosing conditions in the slice.
async function indexDispatch() {
 const {readFile}=await import('node:fs/promises'),ts=(await import('typescript')).default;
 const source=await readFile(new URL('./index.ts',import.meta.url),'utf8');
 const ast=ts.createSourceFile('index.ts',source,ts.ScriptTarget.Latest,true);
 let selected:import('typescript').Statement|undefined;
 function visit(node:import('typescript').Node){
  if(ts.isBlock(node))for(const statement of node.statements){
   if(statement.getText(ast).includes('hostEntry.duringLifecycleRequest')&&!ts.isTryStatement(statement)&&!ts.isVariableStatement(statement))selected=statement;
  }
  ts.forEachChild(node,visit);
 }
 visit(ast);assert.ok(selected,'production index must retain a testable lifecycle dispatch boundary');
 const js=ts.transpileModule(selected.getText(ast),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
 const AsyncFunction=Object.getPrototypeOf(async()=>{}).constructor;
 return new AsyncFunction('hostEntry','req','url','dispatchRoutes','context','routeHandlers',js);
}
test('actual index Restart dispatch cancels prompts and fences entry through stop AND boot',{timeout:10000},async t=>{
 const f=await fixture();t.after(f.close);const run=await indexDispatch();
 const {dispatchRoutes}=await import('./routes/dispatch.js');
 const token=f.cookie.match(/(?:^|; )zeroos_identity=([^;]+)/)![1],ticket=f.runtime.admit(token,'admin')!;t.after(ticket.release);
 const waiting=f.runtime.confirmEffect(ticket,effect),refused=assert.rejects(waiting);await wait(f);
 const req={method:'POST'},url=new URL('http://synthetic.invalid/lifecycle/restart');
 let reached=false;
 await run(f.host,req,url,dispatchRoutes,{req,url,res:{},sendJson:()=>assert.fail('unexpected refusal')},[async()=>{
  reached=true;assert.equal(f.host.poll(f.headers),null,'index must cancel before dispatch');await refused;
  for(const phase of ['stop','boot']){
   assert.equal(f.host.mint(f.headers),null,phase);assert.equal(f.host.prepareContent(),null,phase);
   assert.equal(ticket.valid(),true,'existing session survives Restart fence');await new Promise(r=>setImmediate(r));
  }
  return true;
 }]);
 assert.equal(reached,true);assert.ok(f.host.mint(f.headers));assert.ok(f.host.prepareContent());assert.equal(ticket.valid(),true);
});
