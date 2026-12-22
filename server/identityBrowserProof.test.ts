import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {generateKeyPairSync,randomBytes,sign,createHash} from 'node:crypto';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
const empty=createHash('sha256').update('').digest('hex');
const origin='http://127.0.0.1:8787';
async function fixture(t:test.TestContext,idleMs=Infinity){const dir=await mkdtemp(join(tmpdir(),'identity-proof-'));await initializeIdentityStore(dir);let now=1800000000000,admin=true;const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'});const jwk=key.publicKey.export({format:'jwk'});const raw=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');const runtime=createIdentityRuntime({directory:dir,listenerAudience:'host-local',lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs,absoluteMs:Infinity}},now:()=>now,hostEntryAuthority:{authorize:async()=>({admin,approval:'approve-fresh',valid:()=>true})}});await runtime.open();t.after(async()=>{await runtime.close({timeoutMs:100});await rm(dir,{recursive:true,force:true});});const host=await runtime.issueHostSession({description:'proof fixture',browserKey:raw} as Parameters<typeof runtime.issueHostSession>[0]);
 const proof=(path='/config',method='GET',body=empty,at=now,nonce=randomBytes(16).toString('base64url'),sessionId=host.sessionId)=>{const fields={sessionId,at,nonce,body};const bytes=JSON.stringify(['zeroos-request-v1',sessionId,method,origin+path,at,nonce,'','',body]);return Buffer.from(JSON.stringify({...fields,signature:sign('sha256',Buffer.from(bytes),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')})).toString('base64url');};
 return {runtime,host,proof,raw,key,issue:async(ceiling=true,browserKey=raw)=>{admin=ceiling;return runtime.issueHostSession({description:'same browser',browserKey} as Parameters<typeof runtime.issueHostSession>[0]);},tick:(n:number)=>{now+=n;}};
}
test('Run17 cookie alone cannot authenticate HTTP even for live Admin/content',async t=>{const {runtime,host}=await fixture(t);assert.equal(typeof runtime.verifyBrowserRequest,'function','HTTP possession-proof verifier must exist');assert.equal(runtime.verifyBrowserRequest(host.token,undefined,{method:'GET',url:origin+'/config',contentType:'',filename:''}),false);});
test('Run17 request proof is session/path/method bound, single-use and time bounded',async t=>{const {runtime,host,proof,tick}=await fixture(t);const request={method:'GET',url:origin+'/config',contentType:'',filename:''};assert.equal(typeof runtime.verifyBrowserRequest,'function');const p=proof();assert.equal(runtime.verifyBrowserRequest(host.token,p,request),true);assert.equal(runtime.verifyBrowserRequest(host.token,p,request),false);assert.equal(runtime.verifyBrowserRequest(host.token,proof('/conversations'),request),false);assert.equal(runtime.verifyBrowserRequest(host.token,proof('/config','POST'),request),false);const old=proof();tick(31000);assert.equal(runtime.verifyBrowserRequest(host.token,old,request),false);assert.equal(runtime.verifyBrowserRequest('wrong',proof(),request),false);});
test('Run17 host incarnation lifetime and Admin-only loss preserve eligible content',async t=>{const {runtime,host,tick}=await fixture(t);tick(365*86400000);const admin=runtime.admit(host.token,'admin');const content=runtime.admit(host.token,'personal');assert.ok(admin&&content);assert.equal(typeof runtime.endHostAdmin,'function');runtime.endHostAdmin();assert.equal(admin.valid(),false);assert.equal(content.valid(),true);assert.equal(runtime.admit(host.token,'admin'),null);admin.release();content.release();});
test('Run17 proof is refused after explicit whole-session suspension',async t=>{const {runtime,host,proof}=await fixture(t);assert.equal(typeof runtime.verifyBrowserRequest,'function');const p=proof();runtime.suspendHost();assert.equal(runtime.verifyBrowserRequest(host.token,p,{method:'GET',url:origin+'/config',contentType:'',filename:''}),false);});

test('Run17 fixed content ceiling denies every Admin route while retaining Studio/Legacy/Coding admission',async t=>{
 const {runtime,host}=await fixture(t);runtime.revokeAdmin(host.sessionId);
 const {admitIdentityRoute,IDENTITY_ROUTE_TABLE}=await import('./identityAdmission.js');
 for(const route of IDENTITY_ROUTE_TABLE.filter(row=>row.scope==='admin'))assert.equal(admitIdentityRoute(runtime,route.method,route.path,host.token).status,403,route.path);
 for(const path of ['/conversations','/memory','/knowledge','/coding/product/threads','/permissions/coding/grants']){const result=admitIdentityRoute(runtime,'GET',path,host.token);assert.equal(result.status,200,path);result.ticket?.release();}
 assert.equal(runtime.admit(host.token,'admin'),null,'URL or surface claims cannot regain revoked Admin');
});

test('Run17 clock rollback cannot resurrect a nonce after its replay record was pruned',async t=>{const {runtime,host,proof,tick}=await fixture(t);const request={method:'GET',url:origin+'/config',contentType:'',filename:''};const old=proof();assert.equal(runtime.verifyBrowserRequest(host.token,old,request),true);tick(31000);assert.equal(runtime.verifyBrowserRequest(host.token,proof(),request),true);tick(-31000);assert.equal(runtime.verifyBrowserRequest(host.token,old,request),false);});


test('Run29 same key and ceiling supersede within writer; other keys/ceilings and late fences survive correctly',async t=>{
 const {runtime,host,issue,raw}=await fixture(t);
 const held=runtime.admit(host.token,'admin')!;assert.ok(held);
 const content=await issue(false);const otherKey=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});
 const otherRaw=Buffer.concat([Buffer.from([4]),Buffer.from(otherKey.x!,'base64url'),Buffer.from(otherKey.y!,'base64url')]).toString('base64url');
 const other=await issue(true,otherRaw);
 let latest=host;for(let i=0;i<132;i++)latest=await issue(true,raw);
 assert.equal(held.valid(),false,'old delayed delivery fenced');held.release();assert.equal(runtime.admit(host.token,'admin'),null);
 for(const [token,context] of [[content.token,'personal'],[other.token,'admin'],[latest.token,'admin']] as const){const ticket=runtime.admit(token,context);assert.ok(ticket);ticket.release();}
 const tabs=await Promise.all([issue(),issue(),issue(),issue()]);
 const live=tabs.map(s=>runtime.admit(s.token,'admin'));assert.equal(live.filter(Boolean).length,1);live.forEach(t=>t?.release());
});
test('Run29 replay budget is session-local, expires and is removed on revocation',async t=>{
 const {runtime,host,proof,tick,issue,key}=await fixture(t);const content=await issue(false);
 const request={method:'GET',url:origin+'/config',contentType:'',filename:''};
 const contentProof=()=>{const row=JSON.parse(Buffer.from(proof(),'base64url').toString());row.sessionId=content.sessionId;row.signature=sign('sha256',Buffer.from(JSON.stringify(['zeroos-request-v1',row.sessionId,'GET',origin+'/config',row.at,row.nonce,'','',row.body])),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');return Buffer.from(JSON.stringify(row)).toString('base64url');};
 const first=contentProof();assert.equal(runtime.verifyBrowserRequest(content.token,first,request),true);assert.equal(runtime.verifyBrowserRequest(content.token,first,request),false);
 let accepted=1;for(let i=1;i<4100;i++)if(runtime.verifyBrowserRequest(content.token,contentProof(),request))accepted++;
 assert.equal(accepted,512,'bounded per-session burst');assert.equal(runtime.verifyBrowserRequest(host.token,proof(),request),true,'Admin unaffected');
 tick(31001);assert.equal(runtime.verifyBrowserRequest(content.token,contentProof(),request),true,'expired budget reclaimed');
 await runtime.forgetHostSessions();assert.equal(runtime.verifyBrowserRequest(content.token,contentProof(),request),false);
 assert.equal((runtime as unknown as {browserProofNonces:Map<string,unknown>}).browserProofNonces.size,0,'ended sessions release accounting');
});


test('Run61 authorized re-entry recovers after rollback without reviving old or forged proofs', async t => {
 const f=await fixture(t), request={method:'GET',url:origin+'/config',contentType:'',filename:''};
 const verify=(token:string,p:string)=>f.runtime.verifyBrowserRequest(token,p,request);
 const old=f.proof(); assert.equal(verify(f.host.token,old),true);
 f.tick(60000); assert.equal(verify(f.host.token,f.proof()),true);
 f.tick(-3600000); assert.equal(verify(f.host.token,f.proof()),false,'old session keeps its freshness floor');
 const fresh=await f.issue();
 const proof=()=>f.proof('/config','GET',empty,undefined,undefined,fresh.sessionId);
 const current=proof(); assert.equal(verify(fresh.token,current),true,'fresh authorized session must work without API restart');
 assert.equal(verify(fresh.token,current),false,'fresh replay refused');
 const content=await f.issue(false);const cp=f.proof('/config','GET',empty,undefined,undefined,content.sessionId);
 assert.equal(verify(content.token,cp),true,'authorized content re-entry also recovers');
 assert.equal(f.runtime.admit(content.token,'admin'),null,'content ceiling unchanged');
 assert.equal(verify(fresh.token,proof()),true,'other ceiling remains live');
 assert.equal(verify(f.host.token,old),false,'superseded token refused');
 assert.equal(verify(fresh.token,old),false,'old proof cannot cross session binding');
 const forged=JSON.parse(Buffer.from(proof(),'base64url').toString());forged.signature='A'.repeat(86);
 assert.equal(verify(fresh.token,Buffer.from(JSON.stringify(forged)).toString('base64url')),false);
 const expired=proof();f.tick(31001);assert.equal(verify(fresh.token,expired),false);
 assert.equal(verify(fresh.token,proof()),true);f.tick(-31001);assert.equal(verify(fresh.token,expired),false);
 f.tick(3600000);assert.equal(verify(fresh.token,proof()),true,'corrected clock works');
 await f.runtime.forgetHostSessions();assert.equal(verify(fresh.token,proof()),false);
});

for (const loss of ['revoked','expired']) test(`Run61 ${loss} upload admission cannot publish a new Health generation`, async t=>{
 const {writeFile,readFile}=await import('node:fs/promises');
 const {createAppleHealthService}=await import('./appleHealth.js');
 const f=await fixture(t,1000);const ticket=f.runtime.admit(f.host.token,'personal')!;t.after(()=>ticket.release());
 const root=await mkdtemp(join(tmpdir(),'run61-health-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const file=join(root,'synthetic.xml');await writeFile(file,'<HealthData><Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic" unit="kg" value="80" startDate="2026-09-11 10:00:00 +0200"/></HealthData>');
 const service=createAppleHealthService(async()=>root);await service.importFile(file,'synthetic.xml');
 const before=await readFile(join(root,'biovault','health-current.json'));
 const losing=createAppleHealthService(async()=>root,{stage:async stage=>{if(stage==='pointer-synced'){if(loss==='revoked')await f.runtime.forgetHostSessions();else f.tick(1001);}}});
 await assert.rejects(losing.importFile(file,'synthetic.xml',()=>{if(!ticket.valid())throw Error('Upload admission ended');}),/admission ended/);
 assert.deepEqual(await readFile(join(root,'biovault','health-current.json')),before);
 f.tick(-1001);assert.equal(ticket.valid(),false,'clock rollback cannot resurrect ended admission');
});
