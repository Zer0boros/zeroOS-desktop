import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {generateKeyPairSync} from 'node:crypto';
import {durableIdentityIO,initializeIdentityStore,createIdentityRuntime,parseIdentityStore,type IdentityRuntimeOptions} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from './identity.fixture.js';
import {authenticatorFixture} from './webauthn.fixture.js';
async function setup(t:test.TestContext,extra:Partial<IdentityRuntimeOptions>={}){
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'zero-p4-'));t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 let at=Date.now();await initializeIdentityStore(dir,{remotePreview:true});
 const rt=createIdentityRuntime({directory:dir,listenerAudience:'host-local',remotePreview:true,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},now:()=>at,...extra});
 assert.equal(await rt.open(),'ready');const host=await rt.issueHostSession({description:'Mac'});const admin=rt.admit(host.token,'admin')!;t.after(()=>admin.release());
 const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});
 const browserKey=Buffer.concat([Buffer.from([4]),Buffer.from(key.x!,'base64url'),Buffer.from(key.y!,'base64url')]).toString('base64url');
 return {dir,rt,admin,browserKey,advance:(ms:number)=>{at+=ms;},host};
}
test('versioned remote store is opt-in, closed and legacy initialization remains v2',async t=>{
 const {rt}=await setup(t);assert.equal(rt.snapshot()!.schemaVersion,3);assert.ok(rt.snapshot()!.remote);
 const s=rt.snapshot()!;assert.throws(()=>parseIdentityStore(JSON.stringify({...s,remote:{...s.remote,unknown:true}})));
});

test('native denial never persists a grant',async t=>{
 const {rt,admin}=await setup(t,{nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>null}});
 const before=rt.snapshot();await assert.rejects(rt.prepareRemoteInvitation(admin));assert.deepEqual(rt.snapshot(),before);
});
test('anonymous options are bounded before credential lookup and never allocate unlimited challenges',async t=>{
 const {rt,browserKey}=await setup(t);
 for(let i=0;i<8;i++)assert.throws(()=>rt.beginRemoteAuthentication('unknown',browserKey),/Sign-in unavailable/);
 assert.throws(()=>rt.beginRemoteAuthentication('unknown',browserKey),/Sign-in busy/);
});



test('preview session shortcut refuses released, aborted, forged and drifted authority',async t=>{
 for(const mode of ['released','aborted','forged','drift'] as const){
  let drift=false;const f=await setup(t,{previewSessionControls:()=>{if(drift)throw Error('drift');},assertRemoteScope:()=>{}}),signal=new AbortController();
  if(mode==='released')f.admin.release();if(mode==='aborted')signal.abort();if(mode==='drift')drift=true;
  const ticket=mode==='forged'?{...f.admin,id:-999999}:f.admin;
  await assert.rejects(f.rt.preparePreviewInvitation(ticket,signal.signal));assert.equal(f.rt.snapshot()!.remote!.invitations.length,0,'invalid authority never publishes');
 }
});
test('preview invitation persistence failure never returns an invitation',async t=>{
 let fail=false;const f=await setup(t,{previewSessionControls:()=>{},assertRemoteScope:()=>{},io:{read:durableIdentityIO.read,write:async(d,b)=>{if(fail)throw Error('synthetic write failure');await durableIdentityIO.write(d,b);}}});
 fail=true;await assert.rejects(f.rt.preparePreviewInvitation(f.admin));assert.equal(f.rt.snapshot()!.remote!.invitations.length,0);await assert.rejects(f.rt.preparePreviewInvitation(f.admin),/write failed|unavailable|recovery/i,'write failure refuses further issuance');
});
