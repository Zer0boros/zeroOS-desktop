import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {browserRegistrationMessage} from '../shared/contracts/identityProof.js';
async function setup(){const mod=await import('./hostEntry.js').catch(()=>null);assert.ok(mod,'Run17 native entry transport is absent');let now=1800000000000,epoch:number|null=1,loss=0;const host=new mod.HostEntry({storeId:()=> '11111111-1111-4111-8111-111111111111',now:()=>now,epoch:()=>epoch,onLoss:()=>{loss++;}});const pipe=new PassThrough();host.attach(pipe);const key=randomBytes(32).toString('base64url');pipe.write(JSON.stringify({v:1,key})+'\n');const headers={'x-zeroos-host-key':key};const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=pair.publicKey.export({format:'jwk'});const browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url');const complete=(entry:string)=>({description:'native test',entry,browserKey,signature:sign('sha256',Buffer.from(browserRegistrationMessage(entry,browserKey)),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')});const approve=(entry:string)=>{const input=complete(entry);assert.ok(host.beginPair(input,'admin'));const p=host.poll(headers)!;assert.ok(host.respond(headers,{id:p.id,digest:p.digest,decision:'approve-fresh'}));};return {host,pipe,headers,complete,approve,tick:(n:number)=>{now+=n;},epoch:(n:number|null)=>{epoch=n;},loss:()=>loss};}
test('Run17 native mint refuses browser/cookie/claimed surface, wrong K; one claim/one issuance',async()=>{const f=await setup();try{for(const headers of [{},{'x-zeroos-host-key':'bad'},{...f.headers,origin:'http://127.0.0.1:8080'},{...f.headers,cookie:'launcher'},{...f.headers,'sec-fetch-site':'none'}])assert.equal(f.host.mint(headers),null);const entry=f.host.mint(f.headers)!;assert.ok(entry);const reservation=f.host.prepare(entry)!;assert.ok(reservation);f.approve(reservation);const claims=await Promise.all([f.host.authorize(f.complete(reservation)),f.host.authorize(f.complete(reservation))]);assert.equal(claims.filter(Boolean).length,1);assert.equal(claims.find(Boolean)?.admin,true);}finally{f.host.close();}});
test('Run17 entry expiry, epoch, wrong key and lane EOF refuse stale publication',async()=>{const f=await setup();try{const expired=f.host.mint(f.headers)!;f.tick(60001);assert.equal(f.host.prepare(expired),null);const r=f.host.prepare(f.host.mint(f.headers)!)!;f.epoch(2);assert.equal(await f.host.authorize(f.complete(r)),null);const p=f.host.prepare(f.host.mint(f.headers)!)!;f.approve(p);const proof=await f.host.authorize(f.complete(p));assert.ok(proof?.valid());f.pipe.end();await new Promise(r=>setImmediate(r));assert.equal(proof!.valid(),false);assert.equal(f.host.mint(f.headers),null);assert.equal(f.loss(),1);}finally{f.host.close();}});
test('Run17 duplicate/malformed native frame never reopens authority',async()=>{const f=await setup();f.pipe.write('{}\n');assert.equal(f.host.mint(f.headers),null);assert.equal(f.loss(),1);f.host.close();});
test('Run17 exact hold confirmation rejects mismatch/cancel/late callback; approval proof dies with lane',async()=>{const f=await setup();const binding={operationId:'op_test',sessionId:'s_test',operation:{kind:'review-hold' as const,targetId:'studio',expectedRevision:1},accountRevision:1,epoch:1};try{let promise=f.host.confirm(binding);let pending=f.host.poll(f.headers)!;assert.ok(pending);assert.equal(f.host.respond(f.headers,{id:pending.id,digest:'wrong',decision:'approve-fresh'}),false);assert.equal(f.host.respond(f.headers,{id:pending.id,digest:pending.digest,decision:'cancel'}),true);assert.equal(await promise,null);promise=f.host.confirm(binding);pending=f.host.poll(f.headers)!;f.tick(120001);assert.equal(f.host.respond(f.headers,{id:pending.id,digest:pending.digest,decision:'approve-fresh'}),false);assert.equal(await promise,null);promise=f.host.confirm(binding);pending=f.host.poll(f.headers)!;assert.equal(f.host.respond(f.headers,{id:pending.id,digest:pending.digest,decision:'approve-fresh'}),true);const approved=await promise;assert.ok(approved?.valid());f.host.close();assert.equal(approved!.valid(),false);assert.equal(await f.host.confirm({...binding,operation:{kind:'sign-out'}}),null);}finally{f.host.close();}});

test('Run17 pending safety Stop fences native entry/confirmation without awaiting or poisoning Stop',async()=>{const f=await setup();try{const entry=f.host.mint(f.headers)!;let release!:()=>void;const barrier=new Promise<void>(resolve=>{release=resolve;});assert.equal(typeof f.host.duringSafetyStop,'function','native material must be fenced throughout pending Stop, not only after its response');let ran=false;const stop=f.host.duringSafetyStop(async()=>{ran=true;await barrier;return 'refused';});assert.equal(ran,true);assert.equal(f.host.mint(f.headers),null);assert.equal(f.host.prepare(entry),null);release();assert.equal(await stop,'refused');assert.ok(f.host.mint(f.headers),'a refused/cancelled Stop allows a fresh trusted entry');assert.equal(f.host.prepare(entry),null,'old material cannot revive');assert.equal(f.loss(),0,'pending/refused Stop does not fabricate controller loss');}finally{f.host.close();}});

test('accepted Stop retirement rechecks current completion and never revives EOF or throws a second-response error',async()=>{
 for(const outcome of ['clean','recovery','stale-start','wait-failed','eof'] as const){
  const f=await setup();let finish!:()=>void;const barrier=new Promise<void>(r=>{finish=r;});let complete=true;
  try{
   const a=f.host.duringLifecycleRequest('POST','/lifecycle/stop',()=>f.host.completeAcceptedStop(barrier,()=>complete));
   const b=f.host.duringLifecycleRequest('POST','/lifecycle/stop',()=>f.host.completeAcceptedStop(barrier,()=>complete));
   assert.equal(f.host.mint(f.headers),null);assert.equal(f.loss(),0);
   if(outcome==='eof'){f.pipe.end();await new Promise(r=>setImmediate(r));}
   if(outcome==='recovery'||outcome==='stale-start')complete=false;
   finish();await Promise.all([a,b]);
   if(outcome==='wait-failed'){
    // A fresh lane separately tests a rejected observer without swallowing test errors.
    const g=await setup();try{await g.host.duringLifecycleRequest('POST','/lifecycle/stop',()=>g.host.completeAcceptedStop(Promise.reject(Error('synthetic observation failure')),()=>true));assert.equal(g.loss(),0);assert.ok(g.host.mint(g.headers));}finally{g.host.close();}
   }
   const ended=outcome==='clean'||outcome==='eof'||outcome==='wait-failed';
   assert.equal(f.loss(),Number(ended));assert.equal(Boolean(f.host.mint(f.headers)),!ended);
  }finally{finish();f.host.close();}
 }
});

test('restart keeps native authority across its internal clean Stop',async()=>{
 const f=await setup();try{await f.host.duringLifecycleRequest('POST','/lifecycle/restart',async()=>{});assert.equal(f.loss(),0);assert.ok(f.host.mint(f.headers));}finally{f.host.close();}
});

test('content reservation captures intent without extending it or sampling later intent',async()=>{
 const f=await setup();try{
  const absent=f.host.prepareContentReservation()!;assert.equal(absent.pairable,false);assert.equal(absent.intent,null);
  const intent=f.host.openContentPairing(f.headers)!;f.tick(59000);
  const prepared=f.host.prepareContentReservation()!;assert.equal(prepared.pairable,true);assert.equal(prepared.intent,intent.nonce);assert.equal(prepared.intentExpiresAt,intent.expiresAt);
  f.tick(1001);assert.ok(f.host.beginPair(f.complete(prepared.reservation),'content'));
  const pair=f.host.poll(f.headers)!;assert.ok('intent' in pair);assert.equal(pair.intent,intent.nonce,'reservation keeps original nonce; controller still enforces expiry');
  const expired=f.host.prepareContentReservation()!;assert.equal(expired.pairable,false);assert.equal(expired.intent,null);
 }finally{f.host.close();}
});

/** The oldest saved ZER0 key the native prompt names (any key text other than the new one). */
const OLDEST='A'.repeat(87);
test('206 fix 6: a replace decision is refused unless it names one other saved key',async()=>{
 const f=await setup();
 try{
  assert.ok(f.host.openContentPairing(f.headers));
  const input=f.complete(f.host.prepareContent()!);
  assert.ok(f.host.beginPair(input,'content'));
  const pair=f.host.poll(f.headers)!;
  for(const named of [undefined,'',input.browserKey,'A'.repeat(86),'A'.repeat(86)+'=',42])
   assert.equal(f.host.approvePairReplacement(f.headers,pair.id,pair.digest,named),null,String(named));
  assert.equal(f.host.poll(f.headers)?.id,pair.id,'a refused decision leaves the request waiting');
  const receipt=f.host.approvePairReplacement(f.headers,pair.id,pair.digest,OLDEST);
  assert.ok(receipt);
  f.host.settlePairReplacement(pair.id,false);
  assert.equal(await receipt,false);
 }finally{f.host.close();}
});

test('an approved replacement is the only pending replacement',async()=>{
 const f=await setup();
 try{
  assert.ok(f.host.openContentPairing(f.headers));
  for(let i=0;i<2;i++)assert.ok(f.host.beginPair(f.complete(f.host.prepareContent()!),'content'));
  const first=f.host.poll(f.headers)!;
  const receipt=f.host.approvePairReplacement(f.headers,first.id,first.digest,OLDEST);
  assert.ok(receipt);
  const second=f.host.poll(f.headers)!;
  assert.notEqual(second.id,first.id);
  assert.equal(f.host.approvePairReplacement(f.headers,second.id,second.digest,OLDEST),null);
  f.host.settlePairReplacement(first.id,false);
  assert.equal(await receipt,false);
 }finally{f.host.close();}
});

test('replacement proof and receipt both expire with the original pairing window',async()=>{
 const f=await setup();
 try{
  assert.ok(f.host.openContentPairing(f.headers));
  f.tick(59000);
  const input=f.complete(f.host.prepareContent()!);
  assert.ok(f.host.beginPair(input,'content'));
  const pair=f.host.poll(f.headers)!;
  const receipt=f.host.approvePairReplacement(f.headers,pair.id,pair.digest,OLDEST);
  assert.ok(receipt);
  const proof=await f.host.authorize(input);
  assert.ok(proof);
  assert.equal(proof.replaces,createHash('sha256').update(OLDEST).digest('hex'),'206 fix 6: the exact key the Mac named reaches the Supervisor');
  assert.equal(proof.valid(),true);
  f.tick(1001);
  assert.equal(proof.valid(),false,'the reservation cannot outlive the pairing window');
  f.host.settlePairReplacement(pair.id,true);
  assert.equal(await receipt,false,'late issuance cannot settle the replacement as accepted');
 }finally{f.host.close();}
});

test('registered hold broker accepts only canonical targets and binds operation/session/target/revision/epoch',async()=>{
 const f=await setup(),person='person_'+'a'.repeat(32),binding={operationId:'op_person',sessionId:'s_person',operation:{kind:'review-hold' as const,targetId:person,expectedRevision:1},accountRevision:1,epoch:1};
 try{
  for(const targetId of ['foreign','person_','person_'+'A'.repeat(32),person+'\n',person+'/child'])assert.equal(await f.host.confirm({...binding,operation:{...binding.operation,targetId}}),null);
  assert.equal(await f.host.confirm({...binding,operation:{...binding.operation,expectedRevision:2}}),null);
  assert.equal(await f.host.confirm({...binding,epoch:2}),null);
  const digests=new Set<string>();
  for(const row of [binding,{...binding,operationId:'op_other'},{...binding,sessionId:'s_other'},{...binding,operation:{...binding.operation,targetId:'person_'+'b'.repeat(32)}},{...binding,accountRevision:2,operation:{...binding.operation,expectedRevision:2}}]){
   const outcome=f.host.confirm(row),pending=f.host.poll(f.headers)!;assert.ok(pending);digests.add(pending.digest);
   assert.equal(f.host.respond({...f.headers,origin:'http://127.0.0.1:8080'},{id:pending.id,digest:pending.digest,decision:'approve-fresh'}),false);
   assert.ok(f.host.respond(f.headers,{id:pending.id,digest:pending.digest,decision:'cancel'}));assert.equal(await outcome,null);
  }
  assert.equal(digests.size,5,'each binding changes the native digest');
 }finally{f.host.close();}
});


test('explicit backup picker is pathless, single pending request and single native consumption',async()=>{
 const f=await setup();try{
  const abort=new AbortController(),pending=f.host.requestBackupFolderPicker(()=>{},abort.signal);
  assert.equal(await f.host.requestBackupFolderPicker(()=>{},abort.signal),false);
  assert.equal(f.host.backupFolderPicker({}),null);
  const item=f.host.backupFolderPicker(f.headers)!;assert.deepEqual(Object.keys(item).sort(),['expiresAt','id']);
  assert.equal(f.host.consumeBackupFolderPicker(f.headers,'wrong'),false);
  assert.equal(f.host.consumeBackupFolderPicker({...f.headers,origin:'http://127.0.0.1:8080'},item.id),false);
  assert.equal(f.host.consumeBackupFolderPicker(f.headers,item.id),true);assert.equal(await pending,true);
  assert.equal(f.host.backupFolderPicker(f.headers),null);assert.equal(f.host.consumeBackupFolderPicker(f.headers,item.id),false);
 }finally{f.host.close();}
});
test('backup picker handoff cancels on abort, expiry, root/session guard, epoch and native loss',async()=>{
 for(const loss of ['abort','expiry','guard','epoch','native','stop'] as const){
  const f=await setup(),abort=new AbortController();let valid=true;
  try{
   const pending=f.host.requestBackupFolderPicker(()=>{if(!valid)throw Error('stale binding');},abort.signal);
   const item=f.host.backupFolderPicker(f.headers)!;
   if(loss==='abort')abort.abort();if(loss==='expiry')f.tick(30001);if(loss==='guard')valid=false;
   if(loss==='epoch')f.epoch(2);if(loss==='native')f.host.close();if(loss==='stop')await f.host.duringSafetyStop(async()=>{});
   assert.equal(f.host.consumeBackupFolderPicker(f.headers,item.id),false,loss);assert.equal(await pending,false,loss);
   assert.equal(f.host.backupFolderPicker(f.headers),null,loss);
  }finally{f.host.close();}
 }
});
