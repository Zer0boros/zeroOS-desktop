/** Existing Identity handler remains usable before dirty lifecycle recovery. No listeners/native UI/models. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {IdentityStore} from './identity.js';
const selection=await import('./identitySelection.js');
let selected:InstanceType<typeof selection.RequiredRootBinding>|null=null;
mock.module(new URL('./identitySelection.ts',import.meta.url).href,{namedExports:{...selection,requiredIdentityBinding:()=>selected}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {createIdentityRuntime}=await import('./identity.js');
const {syntheticHostEntryAuthority,readJson}=await import('./identity.fixture.js');
const {createIdentityRouteHandler}=await import('./routes/identity.js');
const {ordinaryOperations}=await import('./ordinaryOperations.js');
const marker=await import('./stateIntegrity.js');
test('held Mac admin directory/review/native-confirmed commit do not adopt a dirty lifecycle session',async t=>{
 const f=await privateListenerFixture(t);selected=f.binding;process.env.HOME=f.binding.selection.home;
 t.after(()=>{selected=null;});f.admin.release();
 let approved=false,nativeCalls=0;
 const identity=createIdentityRuntime({directory:path.join(f.root,'identity'),remotePreview:true,reviewTtlMs:120000,listenerAudience:'host-local',lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{confirm:async()=>{nativeCalls++;return approved?{valid:()=>true}:null;}}});
 // The original fixture left a genuine open authRun. Fresh startup owns the normal hold publication.
 assert.equal(await identity.open(),'ready');t.after(()=>identity.close({timeoutMs:1000}));
 const actor=await identity.issueHostSession({description:'synthetic held Mac admin'});
 const before=identity.snapshot() as IdentityStore;assert.ok(before.accounts.find(a=>a.id==='studio')!.hold);
 const dirty=JSON.stringify({schemaVersion:1,state:'running',sessionId:'synthetic-previous-process',updatedAt:'2026-11-03T00:00:00Z',pid:999999});
 const markerFile=path.join(f.binding.selection.configurationDirectory,'last-session.json');await fs.writeFile(markerFile,dirty);
 ordinaryOperations.open('off');const lease=ordinaryOperations.acquire()!;await assert.rejects(lease.prepare(),/Lifecycle recovery required/);lease.release();ordinaryOperations.close();
 assert.equal(marker.hasUnsealedCurrentSession(),false);
 let ordinaryCalls=0;t.mock.method(ordinaryOperations,'acquire',()=>{ordinaryCalls++;throw Error('Identity hold review must not acquire ordinary lifecycle custody');});
 const handler=createIdentityRouteHandler(identity,f.binding);
 async function request(target:string,body?:unknown){
  const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{method:body?'POST':'GET',headers:{origin:'http://127.0.0.1:3000',cookie:'zeroos_identity='+actor.token}}) as IncomingMessage;
  const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;
  let status=0,value:unknown;
  await handler({req,res,url:new URL(target,'http://127.0.0.1:3000'),readJson,sendJson:(_r,s,b)=>{status=s;value=b;}});
  assert.equal(status,200);return value as {data:{status:string;people?:{id:string;revision:number;hold:unknown}[];effect?:{operationId:string}}};
 }
 const directory=await request('/identity/directory'),studio=directory.data.people!.find(p=>p.id==='studio')!;assert.ok(studio.hold);
 const operation={kind:'review-hold',targetId:'studio',expectedRevision:studio.revision};
 const deniedReview=await request('/identity/review',{operation});assert.equal(nativeCalls,0,'review is not commit');assert.equal(deniedReview.data.status,'ready');
 const denied=await request('/identity/commit',{operation,operationId:deniedReview.data.effect!.operationId});assert.equal(denied.data.status,'refused');assert.ok(identity.snapshot()!.accounts.find(a=>a.id==='studio')!.hold);
 approved=true;const review=await request('/identity/review',{operation});
 const confirmed=await request('/identity/commit',{operation,operationId:review.data.effect!.operationId});assert.equal(confirmed.data.status,'confirmed');assert.equal(nativeCalls,2);
 const after=identity.snapshot()!;assert.equal(after.accounts.find(a=>a.id==='studio')!.hold,null);
 assert.deepEqual(after.accounts.filter(a=>a.id!=='studio'),before.accounts.filter(a=>a.id!=='studio'),'other holds/accounts unchanged');
 assert.equal(await fs.readFile(markerFile,'utf8'),dirty,'Identity release does not seal/adopt lifecycle');assert.equal(marker.hasUnsealedCurrentSession(),false);assert.equal(ordinaryCalls,0);
 const index=await fs.readFile(new URL('./index.ts',import.meta.url),'utf8');
 const entry=index.indexOf('if (isIdentityPath(url.pathname)) {'),fence=index.indexOf('await hostEntry.duringLifecycleRequest(req.method, url.pathname, async () => {'),dispatch=index.indexOf('await dispatchRoutes(context, routeHandlers);');
 assert.ok(entry>=0&&fence>entry&&dispatch>fence,'Identity dispatch precedes ordinary dispatch inside the lifecycle fence');assert.match(index.slice(entry,index.indexOf('\n    }',entry)),/await handleIdentity[\s\S]*return;/,'production Identity dispatch exits before ordinary owner');
});
