import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,rm} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto';import type {IncomingMessage} from 'node:http';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
test('Run17 HTTP proof covers content/Admin/context/assets; body changes refuse, safety/OFF retain contract',async t=>{const mod=await import('./identityHttp.js').catch(()=>null);assert.ok(mod,'HTTP proof boundary absent');const dir=await mkdtemp(join(tmpdir(),'http-proof-'));await initializeIdentityStore(dir);const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),j=key.publicKey.export({format:'jwk'});const raw=Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url');const runtime=createIdentityRuntime({directory:dir,listenerAudience:'host-local',lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:{authorize:async()=>({admin:true,approval:'approve-fresh',valid:()=>true})}});await runtime.open();t.after(async()=>{await runtime.close({timeoutMs:100});await rm(dir,{recursive:true,force:true});});const host=await runtime.issueHostSession({description:'HTTP proof test',browserKey:raw});
 for(const path of ['/conversations','/config','/identity/context','/assets/synthetic']){const req={method:'GET',headers:{cookie:`zeroos_identity=${host.token}`}} as unknown as IncomingMessage;assert.equal(mod.guardIdentityHttp(runtime,req,new URL('http://127.0.0.1:8787'+path)),false,path);}
 const body='{"operation":{"kind":"sign-out"}}',bodyHash=createHash('sha256').update(body).digest('hex'),at=Date.now(),nonce=randomBytes(16).toString('base64url'),url=new URL('http://127.0.0.1:8787/identity/review');const signature=sign('sha256',Buffer.from(JSON.stringify(['zeroos-request-v1',host.sessionId,'POST',url.href,at,nonce,'application/json','',bodyHash])),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');const encoded=Buffer.from(JSON.stringify({sessionId:host.sessionId,at,nonce,body:bodyHash,signature})).toString('base64url');const req={method:'POST',headers:{cookie:`zeroos_identity=${host.token}`,'content-type':'application/json','content-length':String(body.length),'x-zeroos-proof':encoded}} as unknown as IncomingMessage;assert.equal(mod.guardIdentityHttp(runtime,req,url),true);assert.doesNotThrow(()=>mod.checkIdentityBody(req,bodyHash));assert.throws(()=>mod.checkIdentityBody(req,createHash('sha256').update('changed').digest('hex')));assert.equal(mod.guardIdentityHttp(runtime,req,url),false,'replayed proof');assert.equal(mod.guardIdentityHttp(runtime,{method:'POST',headers:{}} as unknown as IncomingMessage,new URL('http://127.0.0.1:8787/lifecycle/stop')),true);const off=createIdentityRuntime({directory:null,listenerAudience:'host-local'});assert.equal(mod.guardIdentityHttp(off,{method:'GET',headers:{}} as unknown as IncomingMessage,new URL('http://127.0.0.1:8787/conversations')),true);});

// A ZER0 read made while Identity drains cannot prove a user was signed out.
test('late ZER0 content reads distinguish service closure from losing access', async t => {
 const {identityProofFailure}=await import('./identityHttp.js');
 const {CONTENT_UI_ORIGIN,TRUSTED_UI_ORIGIN}=await import('./requestGuard.js');
 const {isIdentityPath}=await import('./routes/identity.js');
 const directory=await mkdtemp(join(tmpdir(),'identity-closed-read-'));
 t.after(()=>rm(directory,{recursive:true,force:true}));
 await initializeIdentityStore(directory);
 const runtime=createIdentityRuntime({directory,listenerAudience:'host-local',lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});
 await runtime.open();
 const failure=(path:string,method='GET',origin=CONTENT_UI_ORIGIN)=>{
  const req={method,headers:{origin}} as IncomingMessage;
  const url=new URL('http://127.0.0.1:8787'+path);
  return identityProofFailure(runtime,req,url,isIdentityPath(url.pathname));
 };
 assert.equal(failure('/conversations')?.body.code,'ZEROOS-IDENTITY-CONTENT');
 assert.equal(failure('/conversations')?.status,401);
 const closing=runtime.close({timeoutMs:1000});
 // No yield between starting a real close and the first late request.
 for (const path of ['/conversations?access=user&refresh=scheduled&experience=zer0','/runtime/availability','/ai-runtime/requests','/coding/build/task']) {
  const result=failure(path);
  assert.equal(result?.status,503,path);
  assert.equal(result?.body.code,'ZEROOS-SERVICE-CLOSED');
  assert.equal(result?.body.ok,false);
  assert.deepEqual(Object.keys(result!.body).sort(),['code','error','ok']);
 }
 assert.equal(failure('/conversations','POST')?.status,401);
 assert.equal(failure('/conversations','GET',TRUSTED_UI_ORIGIN)?.status,401);
 assert.equal(failure('/conversations','GET','')?.status,401);
 assert.equal(failure('/config')?.status,401);
 assert.equal(failure('/identity/unknown')?.body.code,'ZEROOS-IDENTITY-001');
 assert.equal(failure('/identity/context'),undefined);
 assert.equal(failure('/lifecycle/stop','POST'),undefined);
 await closing;
 assert.equal(failure('/conversations')?.status,503);
});
