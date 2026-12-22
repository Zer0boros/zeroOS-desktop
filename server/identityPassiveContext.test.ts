import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
import {startIdentityServer,syntheticHostEntryAuthority} from './identity.fixture.js';
const lifetimes={admin:{idleMs:60000,absoluteMs:3600000},personal:{idleMs:60000,absoluteMs:3600000}};
for(const scope of ['', '?scope=content'])test(`H2 passive context ${scope||'management'} does not extend idle lifetime`,async()=>{
 let now=1800000000000;const dir=await mkdtemp(join(tmpdir(),'identity-passive-'));await initializeIdentityStore(dir,{now:()=>now});
 const runtime=createIdentityRuntime({directory:dir,listenerAudience:'host-local',hostEntryAuthority:syntheticHostEntryAuthority,lifetimes,now:()=>now});await runtime.open();const host=await runtime.issueHostSession({description:'Synthetic'});
 const server=await startIdentityServer({runtime,launcherSecret:'synthetic'});
 try{const get=()=>fetch(server.base+'/identity/context'+scope,{headers:{'X-ZeroOS-Session':'synthetic',Cookie:`zeroos_identity=${host.token}`}});
 const first=await get();assert.equal(first.status,200);for(let i=0;i<300;i++){now+=2000;await get();}
 assert.equal(runtime.admit(host.token,'admin'),null,'passive polling must not keep Admin alive');assert.equal(runtime.admit(host.token,'personal'),null);
 }finally{await server.close();await runtime.close({timeoutMs:100});await rm(dir,{recursive:true,force:true});}
});
test('H2 content reduction never reads Admin and cannot escalate through extra query claims',async()=>{
 const dir=await mkdtemp(join(tmpdir(),'identity-content-context-'));await initializeIdentityStore(dir);
 const runtime=createIdentityRuntime({directory:dir,listenerAudience:'host-local',hostEntryAuthority:syntheticHostEntryAuthority,lifetimes});await runtime.open();const host=await runtime.issueHostSession({description:'Synthetic'});
 const ticket=runtime.admit(host.token)!;const root=ticket.session;ticket.release();Object.defineProperty(root,'admin',{get(){throw new Error('Content projection read Admin');},configurable:true});
 const server=await startIdentityServer({runtime,launcherSecret:'synthetic'});
 try{const response=await fetch(server.base+'/identity/context?scope=content',{headers:{'X-ZeroOS-Session':'synthetic',Cookie:`zeroos_identity=${host.token}`}});assert.equal(response.status,200);const body=await response.json();assert.equal(body.data.context.context,'personal');assert.equal(body.data.context.subcontexts.admin,false);
 for(const query of ['scope=admin','scope=content&scope=admin','scope=content&surface=zer0']){const refused=await fetch(server.base+'/identity/context?'+query,{headers:{'X-ZeroOS-Session':'synthetic',Cookie:`zeroos_identity=${host.token}`}});assert.equal(refused.status,400);}
 }finally{Object.defineProperty(root,'admin',{value:undefined,configurable:true});await server.close();await runtime.close({timeoutMs:100});await rm(dir,{recursive:true,force:true});}
});
