/** 205 S8-b (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §5.1-§5.7, §6, §11): Connect iPhone access, Start
 * again and Finish through the real host route, Identity owner, stopped-host owner and custody publishers. Tailscale is a fake
 * ProviderExchange that records every request; the setup and enrollment children are synthetic (mock.module), as in
 * p3EnrollmentReceipt.test.ts. Disposable synthetic roots only; no network, no native command, no real key. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {InvitationProvider} from './p3InvitationProvider.js';
import {createHash,randomBytes,generateKeyPairSync,sign} from 'node:crypto';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {P3EnrollmentRequest} from './p3Enrollment.js';
import type {ProviderRequest} from './p3InvitationProvider.js';

const setupUrl=new URL('./p3Setup.ts',import.meta.url).href,enrollmentUrl=new URL('./p3Enrollment.ts',import.meta.url).href;
const originalSetup=await import(setupUrl),originalEnrollment=await import(enrollmentUrl);
type Hooks={material?:Record<string,string>;prepare?:()=>void;enroll?:(request:P3EnrollmentRequest)=>void;node?:(request:P3EnrollmentRequest)=>Record<string,string>};
const hooks:Hooks={};
mock.module(setupUrl,{namedExports:{...originalSetup,runP3Setup:async(_pin:unknown,request:{operation:string;directory?:string})=>{
 if(request.operation==='prepare'){hooks.prepare?.();for(const [name,bytes] of Object.entries(hooks.material!))fs.writeFileSync(path.join(request.directory!,name),bytes,{mode:0o600,flag:'wx'});return 'prepared';}
 return 'state-checked';
}}});
mock.module(enrollmentUrl,{namedExports:{...originalEnrollment,runP3Enrollment:async(_pin:unknown,request:P3EnrollmentRequest,_signal:unknown,check:()=>void)=>{
 check();hooks.enroll?.(request);
 const bytes=Buffer.from(request.reservationBase64url,'base64url'),marker=path.join(path.dirname(request.directory),'node-enrollment.json');fs.writeFileSync(marker,bytes,{mode:0o600,flag:'wx'});const s=fs.lstatSync(marker,{bigint:true});
 return {node:hooks.node?.(request)??{tailnetId:request.expectedTailnetId,selfStableId:'nodeStableSynthetic',selfKey:'nodekey:'+'b'.repeat(64),hostname:request.hostname,controlUrl:'https://controlplane.tailscale.com'},reservation:{device:String(s.dev),inode:String(s.ino),sha256:createHash('sha256').update(bytes).digest('hex')}};
}}});
const {connectFixture}=await import('./p3Connect.fixture.js');
const {p3TlsFixture}=await import('./p3Tls.fixture.js');
const {createIdentityRuntime}=await import('./identity.js');
const {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson}=await import('./identity.fixture.js');
const {createIdentityRouteHandler}=await import('./routes/identity.js');
const {withStoppedHostConfiguration}=await import('./supervisor.js');
const {ordinaryOperations}=await import('./ordinaryOperations.js');
const {P3_SETUP_ENDPOINT,P3_CONNECT_COPY}=await import('../shared/contracts/p3Setup.js');
const {fixedPrivateProfile}=await import('../shared/contracts/privateConnection.js');
const {zeroosPolicy,serverTag,phoneTag}=await import('./p3EasySetup.js');
const {loadP3Artifacts}=await import('./p3Artifacts.js');
const {readP3Custody}=await import('./p3Custody.js');
const {readP3InvitationCustody,p3InvitationCustodyPaths}=await import('./p3InvitationCustody.js');

const TOKEN='tskey-api-SYNTHETIC_ONLY_NOT_A_CREDENTIAL_7d1f';
const NETWORK='Tsynthetic1CNTRL';
const DEFAULT_POLICY={acls:[{action:'accept',src:['*'],dst:['*:*']}]};
type Seen={method:string;path:string;headers:Record<string,string>;body:string};
/** A fake Tailscale control API. Every request is recorded; replies follow the documented shapes used by zeroOS. */
class FakeTailnet{
 seen:Seen[]=[];untouched=true;policy:unknown=DEFAULT_POLICY;version=1;users=[{role:'owner',status:'active'}];settings:Record<string,unknown>={aclsExternallyManagedOn:false};
 keyRecords=new Map<string,Record<string,unknown>>();
 devices:Record<string,unknown>[]=[];keys:Record<string,unknown>[]=[{id:'kApiSetup',keyType:'api',description:'setup'}];otherNetworkEtag=false;
 fail:Record<string,number>={};counter=0;
 get etag(){return `"e${this.version}"`;}
 send=async(r:ProviderRequest)=>{
  const body=Buffer.from(r.body).toString();this.seen.push({method:r.method,path:r.path,headers:{...r.headers},body});
  const reply=(status:number,value?:unknown,etag?:string)=>({status,body:Buffer.from(value===undefined?'':JSON.stringify(value)),...(etag?{etag}:{})});
  const key=`${r.method} ${r.path.replace(/\?.*$/,'')}`;for(const [k,status] of Object.entries(this.fail))if(key.startsWith(k)){delete this.fail[k];return reply(status,{message:'synthetic failure'});}
  if(r.method==='GET'&&r.path==='/api/v2/tailnet/-/acl')return reply(200,this.policy,this.etag);
  if(r.method==='GET'&&r.path===`/api/v2/tailnet/${NETWORK}/acl`)return reply(200,this.policy,this.otherNetworkEtag?'"other"':this.etag);
  if(r.method==='GET'&&r.path.startsWith('/api/v2/tailnet/')&&r.path.endsWith('/acl'))return reply(404,{message:'not found'});
  if(r.method==='GET'&&r.path==='/api/v2/tailnet/-/settings')return reply(200,this.settings);
  if(r.method==='GET'&&r.path==='/api/v2/tailnet/-/users?type=all')return reply(200,{users:this.users});
  if(r.method==='GET'&&r.path==='/api/v2/tailnet/-/devices')return reply(200,{devices:this.devices});
  if(r.method==='GET'&&r.path==='/api/v2/tailnet/-/keys?all=true')return reply(200,{keys:this.keys});
  if(r.method==='GET'&&r.path.startsWith('/api/v2/tailnet/-/keys/')){
   const record=this.keyRecords.get(r.path.split('/').at(-1)!);
   return record?reply(200,record):reply(404,{message:'unknown key'});
  }
  if(r.method==='POST'&&r.path==='/api/v2/tailnet/-/acl/validate')return reply(200,{});
  if(r.method==='POST'&&r.path==='/api/v2/tailnet/-/acl'){
   const match=r.headers['if-match'];if(!(match==='"ts-default"'&&this.untouched)&&match!==this.etag)return reply(412,{message:'precondition failed'});
   this.policy=JSON.parse(body);this.untouched=false;this.version++;return reply(200,this.policy,this.etag);
  }
  if(r.method==='POST'&&r.path==='/api/v2/tailnet/-/keys'){
   const v=JSON.parse(body),id=(v.keyType==='client'?'kClient':'kServer')+(++this.counter);
   this.keys.push({id,keyType:v.keyType,description:v.description});
   if(v.keyType==='client')return reply(200,{id,key:'tskey-client-'+id+'-SYNTHETICSECRET',keyType:'client',scopes:v.scopes,tags:v.tags,description:v.description});
   return reply(200,{id,key:'tskey-auth-'+id+'-SYNTHETIC',expires:new Date(Date.now()+v.expirySeconds*1000).toISOString(),capabilities:v.capabilities,description:v.description});
  }
  if(r.method==='DELETE'&&r.path.startsWith('/api/v2/tailnet/-/keys/')){const id=decodeURIComponent(r.path.split('/').at(-1)!),before=this.keys.length;this.keys=this.keys.filter(k=>k.id!==id);return reply(before===this.keys.length?404:200,{message:'ok'});}
  if(r.method==='DELETE'&&r.path.startsWith('/api/v2/device/')){const id=decodeURIComponent(r.path.split('/').at(-1)!);this.devices=this.devices.filter(d=>d.nodeId!==id);return reply(200,{});}
  if(r.method==='POST'&&r.path==='/api/v2/oauth/token')return reply(200,{access_token:'synthetic-access',token_type:'Bearer',expires_in:3600});
  return reply(500,{message:'unexpected '+key});
 };
 writes(){return this.seen.filter(s=>s.method!=='GET'&&!s.path.endsWith('/acl/validate'));}
}
type Fixture=Awaited<ReturnType<typeof fixture>>;
// Reopened fixtures share the first root. Drain every session before that
// root's cleanup hook, or the final writer tries to close a deleted store.
const teardown=new WeakMap<test.TestContext,Array<()=>Promise<void>>>();
async function fixture(t:test.TestContext,options:{phone?:Awaited<ReturnType<typeof syntheticPhone>>;deny?:boolean;proofValid?:()=>boolean;tailnet?:FakeTailnet;base?:Awaited<ReturnType<typeof connectFixture>>}={}){
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=fn=>{cleanup.push(fn as ()=>unknown);};
 const f=options.base??await connectFixture(context),tailnet=options.tailnet??new FakeTailnet(),effects:unknown[]=[];
 if(!hooks.material){const pem=await p3TlsFixture(context);hooks.material={'ca.pem':pem.ca,'ca-key.pem':pem.caKey,'leaf.pem':pem.certificate,'leaf-key.pem':pem.privateKey};}
 const identity=createIdentityRuntime({observePrivateRoute:async()=>syntheticNode,reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},directory:path.join(f.root,'identity'),listenerAudience:'host-local',remotePreview:true,...options.phone?.runtime,hostEntryAuthority:syntheticHostEntryAuthority,p3TailnetExchange:r=>tailnet.send(r),
  nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async input=>{effects.push(input.effect);return options.deny?null:{valid:options.proofValid??(()=>true)};}}});
 assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'synthetic S8-b connect'}),admin=identity.admit(host.token,'admin')!;
 const binding=await f.rebind();
 let closed=false;const close=async()=>{if(closed)return;closed=true;admin.release();await identity.close({timeoutMs:1000});};
 const stack=teardown.get(t)??[];
 if(!teardown.has(t)){
  teardown.set(t,stack);
  t.after(async()=>{for(const finish of stack.reverse())await finish();});
 }
 stack.push(async()=>{await close();ordinaryOperations.open('off');for(const done of cleanup)await done();});
 ordinaryOperations.open('off');
 return {...f,binding,identity,host,admin,tailnet,effects,close};
}
async function call(f:Fixture,method='GET',body?:unknown){
 const req=Object.assign(Readable.from(body===undefined?[]:[Buffer.from(JSON.stringify(body))]),{method,headers:{origin:'http://127.0.0.1:8080',cookie:'zeroos_identity='+f.host.token}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,any>={};
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(P3_SETUP_ENDPOINT,'http://127.0.0.1:8080'),readJson,sendJson:(_res,s,b)=>{status=s;value=b as Record<string,any>;}});return {status,value};
}
const view=async(f:Fixture)=>{const r=await call(f);assert.equal(r.status,200,JSON.stringify(r.value));return r.value.data;};
async function connect(f:Fixture,over:Record<string,unknown>={}){
 const v=await view(f);return call(f,'POST',{operation:'connect',expectedRevision:v.revision,configurationSha256:v.configurationSha256,setupKey:TOKEN,networkId:NETWORK,...over});
}
async function startOver(f:Fixture,over:Record<string,unknown>={}){
 const v=await view(f);return call(f,'POST',{operation:'start-over',expectedRevision:v.revision,configurationSha256:v.configurationSha256,...over});
}
/** A new process selection (the restart): fresh binding and Identity runtime over the same disk. */
async function restarted(t:test.TestContext,f:Fixture){await f.close();return fixture(t,{base:f,tailnet:f.tailnet});}
const files=(dir:string):string[]=>fs.readdirSync(dir,{withFileTypes:true}).flatMap(e=>e.isDirectory()?files(path.join(dir,e.name)):e.isFile()?[path.join(dir,e.name)]:[]);
const slot=(f:Fixture)=>path.join(f.workspace,'.zeroos-p3');
const refused=(r:{status:number;value:Record<string,any>},code:keyof typeof P3_CONNECT_COPY)=>{assert.equal(r.status,403,JSON.stringify(r.value));assert.equal(r.value.code,'ZEROOS-P3-'+code);assert.equal(r.value.error.message,P3_CONNECT_COPY[code]);};
test.beforeEach(()=>{delete hooks.prepare;delete hooks.enroll;delete hooks.node;});

test('refuses a non tskey-api credential and an empty network ID before any request',async t=>{
 const f=await fixture(t);
 for(const [over,code] of [[{setupKey:'tskey-auth-abc'},'E1'],[{setupKey:'tskey-client-abc'},'E1'],[{setupKey:''},'E1'],[{networkId:''},'E4'],[{networkId:'../x'},'E4']] as const)refused(await connect(f,over),code);
 assert.equal(f.tailnet.seen.length,0);assert.equal(f.effects.length,0);assert.equal(fs.existsSync(slot(f)),false);
});
test('refuses when the network ID ETag differs from the token\'s own tailnet',async t=>{
 const f=await fixture(t);f.tailnet.otherNetworkEtag=true;refused(await connect(f),'E4');
 assert.deepEqual(f.tailnet.writes(),[]);assert.equal(f.effects.length,0);
 refused(await connect(f,{networkId:'Tnotmine'}),'E4');assert.deepEqual(f.tailnet.writes(),[]);
});
test('refuses foreign devices, a second user, externally managed rules, foreign OAuth clients or auth keys, a non-zeroOS policy; sends no write',async t=>{
 const cases:[string,(n:FakeTailnet)=>void,keyof typeof P3_CONNECT_COPY][]=[
  ['device',n=>n.devices.push({nodeId:'nLaptop',tags:[]}),'E3'],['tagged device',n=>n.devices.push({nodeId:'nOther',tags:['tag:other']}),'E3'],
  ['second user',n=>n.users.push({role:'member',status:'active'}),'E3'],['inactive owner',n=>{n.users[0]!.status='suspended';},'E3'],
  ['gitops',n=>{n.settings.aclsExternallyManagedOn=true;},'E5'],
  ['oauth client',n=>n.keys.push({id:'kc',keyType:'client',description:'my ci'}),'E3'],['auth key',n=>n.keys.push({id:'ka',keyType:'auth',description:'laptop'}),'E3'],
  ['key without details',n=>n.keys.push({id:'kx'}),'E3'],['bad token',n=>{n.fail['GET /api/v2/tailnet/-/acl']=401;},'E2'],['offline',n=>{n.fail['GET /api/v2/tailnet/-/settings']=503;},'E7'],
 ];
 for(const [name,arrange,code] of cases){const tailnet=new FakeTailnet();arrange(tailnet);const f=await fixture(t,{tailnet});refused(await connect(f),code);
  assert.deepEqual(f.tailnet.writes(),[],name);assert.equal(f.effects.length,0,name+': refused before the native confirmation');assert.equal(fs.existsSync(slot(f)),false,name);}
 // A non-zeroOS policy cannot be told apart from Tailscale's untouched default by reading it; the one conditional write
 // (If-Match "ts-default") is refused by Tailscale itself. The prepared slot remains and the configuration stays put.
 const tailnet=new FakeTailnet();tailnet.untouched=false;tailnet.policy={acls:[{action:'accept',src:['autogroup:member'],dst:['*:22']}]};
 const f=await fixture(t,{tailnet}),before=fs.readFileSync(f.configFile,'utf8');refused(await connect(f),'E6');
 assert.deepEqual(tailnet.policy,{acls:[{action:'accept',src:['autogroup:member'],dst:['*:22']}]});assert.equal(fs.existsSync(slot(f)),true);assert.equal(fs.readFileSync(f.configFile,'utf8'),before);
 assert.deepEqual(tailnet.writes().map(w=>[w.method,w.path,w.headers['if-match']]),[['POST','/api/v2/tailnet/-/acl','"ts-default"']]);
});
test('validates the whole policy before writing; writes the exact template with If-Match ts-default on a fresh tailnet; never writes without If-Match',async t=>{
 const f=await fixture(t);
 let prepared=false;
 hooks.prepare=()=>{assert.deepEqual(f.tailnet.writes(),[],'local prepare precedes any provider write');prepared=true;};
 const result=await connect(f);assert.ok(prepared);assert.equal(result.status,200,JSON.stringify(result.value));
 const sid=result.value.data.custody.serverId,validate=f.tailnet.seen.findIndex(s=>s.path==='/api/v2/tailnet/-/acl/validate'),write=f.tailnet.seen.findIndex(s=>s.method==='POST'&&s.path==='/api/v2/tailnet/-/acl');
 assert.ok(validate>=0&&write>validate,'validate first');assert.deepEqual(JSON.parse(f.tailnet.seen[validate]!.body),zeroosPolicy(sid));
 assert.deepEqual(JSON.parse(f.tailnet.seen[write]!.body),zeroosPolicy(sid));assert.equal(f.tailnet.seen[write]!.headers['if-match'],'"ts-default"');
 assert.deepEqual(zeroosPolicy(sid),{tagOwners:{[serverTag(sid)]:[],[phoneTag(sid)]:[]},acls:[{action:'accept',src:[phoneTag(sid)],dst:[serverTag(sid)+':443']}]},'explicit acls, no allow-all');
 for(const s of f.tailnet.seen.filter(s=>s.method==='POST'&&s.path==='/api/v2/tailnet/-/acl'))assert.ok(s.headers['if-match'],'never without If-Match');
 assert.equal(f.tailnet.seen.filter(s=>s.method==='POST'&&s.path==='/api/v2/tailnet/-/acl').length,1);
});
test('overwrites only a zeroOS-shaped policy, with its ETag; 412 leaves the prepared slot, then Start again retries with a fresh policy check',async t=>{
 const tailnet=new FakeTailnet(),old='srvaaaaaaaaaaaaaaaa';tailnet.untouched=false;tailnet.policy=zeroosPolicy(old);tailnet.version=7;
 const f=await fixture(t,{tailnet}),result=await connect(f);assert.equal(result.status,200,JSON.stringify(result.value));
 const write=tailnet.seen.find(s=>s.method==='POST'&&s.path==='/api/v2/tailnet/-/acl')!;assert.equal(write.headers['if-match'],'"e7"');
 // A 412 leaves incomplete setup after prepare. The remote policy, profile and credentials are untouched.
 const t2=new FakeTailnet();t2.untouched=false;t2.policy=zeroosPolicy(old);const g=await fixture(t,{tailnet:t2}),before=fs.readFileSync(g.configFile,'utf8');
 const original=t2.send;t2.send=async r=>{if(r.method==='POST'&&r.path==='/api/v2/tailnet/-/acl')t2.version++;return original(r);};
 refused(await connect(g),'E6');
 assert.ok(fs.existsSync(slot(g)),'local prepare completed before the policy write');
 assert.equal(fs.existsSync(path.join(g.workspace,'.zeroos-p3-provider')),false);
 assert.equal(fs.readFileSync(g.configFile,'utf8'),before);assert.deepEqual(t2.policy,zeroosPolicy(old));
 assert.deepEqual(t2.writes().map(w=>[w.method,w.path]),[['POST','/api/v2/tailnet/-/acl']]);
 const retryEtag=t2.etag;assert.notEqual(retryEtag,t2.writes()[0]?.headers['if-match']);
 t2.send=original;
 const after=await restarted(t,g);assert.deepEqual((await view(after)).custody,{state:'incomplete',finish:false});
 const again=await startOver(after);assert.equal(again.status,200,JSON.stringify(again.value));
 assert.equal((await connect(await restarted(t,after))).status,200);
 assert.equal(t2.writes().filter(w=>w.path==='/api/v2/tailnet/-/acl').at(-1)?.headers['if-match'],retryEtag);
});
test('server key: one-off, preauthorized, non-ephemeral, only the server tag, 3600 s, zeroOS description; invite client: keyType client, scopes auth_keys and devices:core, tags exactly the phone tag',async t=>{
 const f=await fixture(t),result=await connect(f);assert.equal(result.status,200,JSON.stringify(result.value));const sid=result.value.data.custody.serverId;
 const created=f.tailnet.seen.filter(s=>s.method==='POST'&&s.path==='/api/v2/tailnet/-/keys').map(s=>JSON.parse(s.body));
 assert.deepEqual(created,[
  {keyType:'auth',capabilities:{devices:{create:{reusable:false,ephemeral:false,preauthorized:true,tags:[serverTag(sid)]}}},expirySeconds:3600,description:'zeroOS server '+sid},
  {keyType:'client',scopes:['auth_keys','devices:core'],tags:[phoneTag(sid)],description:'zeroOS phones '+sid}]);
 assert.ok(f.tailnet.seen.every(s=>s.method!=='DELETE'),'Connect never deletes on Tailscale, including after joining');
 const exchange=f.tailnet.seen.find(s=>s.path==='/api/v2/oauth/token')!;assert.equal(new URLSearchParams(exchange.body).get('scope'),'auth_keys');assert.equal(exchange.headers.authorization,undefined,'the setup key is never sent with the client exchange');
 assert.equal(f.tailnet.seen.filter(s=>s.path.includes('/keys')&&s.method==='POST').length,2,'no phone key is minted');
 // A server key reply with another or a second tag is refused before any join.
 for(const tags of [[phoneTag('srvbbbbbbbbbbbbbbbb')],['tag:a','tag:b']]){
  const n=new FakeTailnet(),original=n.send;n.send=async r=>{const reply=await original(r);if(r.method==='POST'&&r.path==='/api/v2/tailnet/-/keys'&&reply.status===200){const v=JSON.parse(reply.body.toString());if(v.capabilities){v.capabilities.devices.create.tags=tags;return {...reply,body:Buffer.from(JSON.stringify(v))};}}return reply;};
  let joined=false;hooks.enroll=()=>{joined=true;};const g=await fixture(t,{tailnet:n});refused(await connect(g),'E9');assert.equal(joined,false,JSON.stringify(tags));
 }
});
test('wrong tailnet from the join is refused during Connect (adapter checks unchanged)',async t=>{
 hooks.node=r=>({tailnetId:'Tsomeoneelse',selfStableId:'nodeStableSynthetic',selfKey:'nodekey:'+'b'.repeat(64),hostname:r.hostname,controlUrl:'https://controlplane.tailscale.com'});
 const f=await fixture(t);refused(await connect(f),'E8');
 const after=await restarted(t,f);assert.deepEqual((await view(after)).custody,{state:'incomplete',finish:false});
});
test('the token never reaches disk, effect text, logs, errors or the returned view',async t=>{
 const logged:string[]=[];for(const level of ['log','info','warn','error','debug'] as const)t.mock.method(console,level,(...args:unknown[])=>{logged.push(args.map(a=>a instanceof Error?a.stack??a.message:typeof a==='string'?a:JSON.stringify(a)).join(' '));});
 const f=await fixture(t),responses=[await connect(f)];
 const g=await fixture(t,{tailnet:Object.assign(new FakeTailnet(),{settings:{aclsExternallyManagedOn:true}})});responses.push(await connect(g));
 const h=await fixture(t);hooks.enroll=()=>{throw Error('synthetic join failure');};responses.push(await connect(h));
 assert.equal(responses[0]!.status,200);
 for(const home of [f.home,g.home,h.home])for(const file of files(home))assert.equal(fs.readFileSync(file).includes(TOKEN),false,file);
 for(const r of responses)assert.equal(JSON.stringify(r.value).includes(TOKEN),false);
 assert.equal(JSON.stringify([...f.effects,...g.effects,...h.effects]).includes(TOKEN),false);assert.equal(logged.join('\n').includes(TOKEN),false);
});
test('one retirement; renames credentials, bundle, then config.json last; returns restart-required',async t=>{
 const f=await fixture(t),retire=t.mock.method(f.binding,'retireConfiguration'),renames:string[]=[],original=fs.renameSync;
 t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{renames.push(path.basename(String(b)));return original(a,b);});
 const result=await connect(f);assert.equal(result.status,200,JSON.stringify(result.value));t.mock.restoreAll();
 assert.equal(retire.mock.callCount(),1);assert.deepEqual(renames,['credentials.json','bundle.json','config.json']);
 const data=result.value.data;assert.equal(data.status,'restart-required');assert.equal(data.custody.state,'configured');assert.equal(data.provider.state,'configured');
 assert.deepEqual(JSON.parse(fs.readFileSync(f.configFile,'utf8')).privateConnection,{...fixedPrivateProfile(data.storeId),serviceMode:'personal-granted-tools-v1'});
 assert.equal(f.effects.length,1);assert.match(JSON.stringify(f.effects),/Library.*Memory.*Imagine/);assert.match(JSON.stringify(f.effects),/Connect iPhone access\. zeroOS will set the access rules/);
});
test('credentials written by Connect bind to the staged bundle and final config hashes and read back at next composition',async t=>{
 const f=await fixture(t),result=await connect(f);assert.equal(result.status,200,JSON.stringify(result.value));
 const after=await restarted(t,f),v=await view(after);assert.equal(v.custody.state,'configured');assert.equal(v.provider.state,'configured');assert.equal(v.provider.fingerprint,result.value.data.provider.fingerprint);
 const artifacts=(await loadP3Artifacts(after.binding,after.release))!,persisted=readP3Custody(after.binding,v.storeId,artifacts)!;
 const provider=readP3InvitationCustody(after.binding,v.storeId,persisted,artifacts);assert.equal(provider.view.state,'configured');
 const saved=JSON.parse(fs.readFileSync(p3InvitationCustodyPaths(after.binding,v.storeId).file,'utf8'));
 assert.equal(saved.binding.custodySha256,createHash('sha256').update(fs.readFileSync(path.join(slot(f),createHash('sha256').update(v.storeId).digest('hex'),'bundle.json'))).digest('hex'));
 assert.equal(saved.binding.configurationSha256,createHash('sha256').update(fs.readFileSync(f.configFile)).digest('hex'));assert.equal(saved.binding.tailnetId,NETWORK);
 assert.equal(saved.networkRequirements,'dedicated-service-no-tailnet-lock-v1');assert.equal(provider.provider?.binding.serverId,v.custody.serverId);
});
test('crash at each frontier of §6 yields incomplete, never ready',async t=>{
 const frontiers:[string,(f:Fixture)=>void,keyof typeof P3_CONNECT_COPY,boolean][]=[
  ['prepare',()=>{hooks.prepare=()=>{throw Error('synthetic');};},'E9',false],
  ['server key',f=>{f.tailnet.fail['POST /api/v2/tailnet/-/keys']=500;},'E9',false],
  ['join',()=>{hooks.enroll=()=>{throw Error('synthetic');};},'E8',false],
  ['invite client',f=>{const original=f.tailnet.send;f.tailnet.send=async r=>r.method==='POST'&&r.body.toString().includes('"client"')?{status:500,body:Buffer.from('{}')}:original(r);},'E9',false],
  ['client proof',f=>{f.tailnet.fail['POST /api/v2/oauth/token']=401;},'E9',false],
 ];
 for(const [name,arrange,code,finish] of frontiers){delete hooks.prepare;delete hooks.enroll;const f=await fixture(t);arrange(f);refused(await connect(f),code);
  const after=await restarted(t,f);assert.deepEqual((await view(after)).custody,{state:'incomplete',finish},name);assert.equal(JSON.parse(fs.readFileSync(f.configFile,'utf8')).privateConnection,undefined,name);}
 // Between the renames: credentials only, then credentials + bundle (only the profile missing: Finish).
 for(const [stop,finish] of [['bundle.json',false],['config.json',true]] as const){
  const f=await fixture(t),original=fs.renameSync;t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{if(path.basename(String(b))===stop)throw Error('synthetic power cut');return original(a,b);});
  refused(await connect(f),'E9');t.mock.restoreAll();
  const after=await restarted(t,f),v=await view(after);assert.deepEqual(v.custody,{state:'incomplete',finish},stop);assert.notEqual(v.provider?.state,'configured');
 }
});
test('Finish publishes only the missing profile without a token',async t=>{
 const f=await fixture(t),original=fs.renameSync;t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{if(path.basename(String(b))==='config.json')throw Error('synthetic');return original(a,b);});
 refused(await connect(f),'E9');t.mock.restoreAll();
 const after=await restarted(t,f),v=await view(after),seen=after.tailnet.seen.length,bundle=fs.readdirSync(path.join(slot(f)));
 const withKey=await call(after,'POST',{operation:'finish',expectedRevision:v.revision,configurationSha256:v.configurationSha256,setupKey:TOKEN,networkId:NETWORK});
 assert.equal(withKey.status,403,'Finish takes no setup key');assert.equal(withKey.value.code,undefined);
 const fresh=await restarted(t,after),w=await view(fresh);assert.deepEqual(w.custody,{state:'incomplete',finish:true});
 const done=await call(fresh,'POST',{operation:'finish',expectedRevision:w.revision,configurationSha256:w.configurationSha256});
 assert.equal(done.status,200,JSON.stringify(done.value));assert.equal(after.tailnet.seen.length,seen,'nothing is sent to Tailscale');
 assert.deepEqual(JSON.parse(fs.readFileSync(f.configFile,'utf8')).privateConnection,{...fixedPrivateProfile(v.storeId),serviceMode:'personal-granted-tools-v1'});assert.deepEqual(fs.readdirSync(path.join(slot(f))),bundle);
 const ready=await view(await restarted(t,fresh));assert.equal(ready.custody.state,'configured');assert.equal(ready.provider.state,'configured');
});
test('Start again takes no token, moves both folders and makes zero Tailscale calls even with a different network supplied',async t=>{
 const f=await fixture(t),original=fs.renameSync;
 t.mock.method(fs,'renameSync',(from:fs.PathLike,to:fs.PathLike)=>{
  if(path.basename(String(to))==='bundle.json')throw Error('synthetic interruption');
  return original(from,to);
 });
 refused(await connect(f),'E9');t.mock.restoreAll();
 const after=await restarted(t,f),own=path.join(slot(f),fs.readdirSync(slot(f))[0]!);
 const old=JSON.parse(fs.readFileSync(path.join(own,'intent.json'),'utf8')).serverId as string;
 const provider=p3InvitationCustodyPaths(after.binding,(await view(after)).storeId).slot;
 const listing=(folder:string)=>files(folder).map(file=>[path.relative(folder,file),fs.readFileSync(file).toString('hex')]).sort();
 const before=[listing(own),listing(provider)];
 const remoteRequests=after.tailnet.seen.length;
 assert.equal((await startOver(after,{setupKey:TOKEN,networkId:'TanotherNetwork'})).status,403);
 assert.equal(after.tailnet.seen.length,remoteRequests,'a token for another network is never used');
 const result=await startOver(after);
 assert.equal(result.status,200,JSON.stringify(result.value));
 assert.equal(result.value.data.status,'restart-required');
 assert.deepEqual(result.value.data.cleanup.items.map((row:{name:string})=>row.name),['zeroos-'+old,'zeroOS server '+old,'zeroOS phones '+old]);
 assert.equal(after.tailnet.seen.length,remoteRequests,'including read-only requests');
 assert.ok(!fs.existsSync(own)&&!fs.existsSync(provider));
 const asideRoot=path.join(f.workspace,'.zeroos-p3-set-aside'),stamps=fs.readdirSync(asideRoot);
 assert.equal(stamps.length,1);
 assert.deepEqual(['p3','p3-provider'].map(name=>listing(path.join(asideRoot,stamps[0]!,name))),before);
 assert.match(JSON.stringify(after.effects.at(-1)),/moves the unfinished setup files aside on this computer/);
 assert.equal((await view(await restarted(t,after))).custody.state,'not-set-up');
});
test('the native confirmation is after every check; denying it changes nothing (E11)',async t=>{
 const f=await fixture(t,{deny:true}),before=fs.readFileSync(f.configFile,'utf8');refused(await connect(f),'E11');
 assert.equal(f.effects.length,1);assert.deepEqual(f.tailnet.writes(),[]);assert.equal(fs.existsSync(slot(f)),false);assert.equal(fs.readFileSync(f.configFile,'utf8'),before);
 const order=f.tailnet.seen.map(s=>s.method+' '+s.path.replace(/\?.*$/,''));
 assert.deepEqual(order,['GET /api/v2/tailnet/-/acl',`GET /api/v2/tailnet/${NETWORK}/acl`,'GET /api/v2/tailnet/-/settings','GET /api/v2/tailnet/-/users','GET /api/v2/tailnet/-/devices','GET /api/v2/tailnet/-/keys','POST /api/v2/tailnet/-/acl/validate']);
});


test('Connect names earlier devices, server keys and invite clients and succeeds once the person removes them',async t=>{
 const f=await fixture(t),old='srvaaaaaaaaaaaaaaaa',other='srvbbbbbbbbbbbbbbbb';
 f.tailnet.devices.push({nodeId:'nMac',name:'zeroos-'+old+'.example.ts.net',tags:[serverTag(old)]},{nodeId:'nPhone',name:'old-iphone.example.ts.net',tags:[phoneTag(other)]});
 f.tailnet.keys.push({id:'kOld',keyType:'auth',description:'zeroOS server '+old},{id:'kClient',keyType:'client',description:'zeroOS phones '+other});
 const result=await connect(f);
 assert.equal(result.status,403);
 assert.equal(result.value.code,'ZEROOS-P3-EL');
 assert.deepEqual(result.value.cleanup,{dedicated:true,items:[
  {kind:'device',name:'zeroos-'+old+'.example.ts.net'},{kind:'device',name:'old-iphone.example.ts.net'},
  {kind:'key',name:'zeroOS server '+old},{kind:'client',name:'zeroOS phones '+other},
 ]});
 assert.equal(f.effects.length,0);
 assert.equal(fs.existsSync(slot(f)),false);
 assert.deepEqual(f.tailnet.writes(),[]);
 f.tailnet.devices.push({nodeId:'other',name:'unrelated-laptop',tags:[]});
 const mixed=await connect(f);
 assert.equal(mixed.value.code,'ZEROOS-P3-E3');
 assert.equal(mixed.value.cleanup.dedicated,false);
 assert.equal(mixed.value.cleanup.items.length,4);
 assert.doesNotMatch(JSON.stringify(mixed.value),/unrelated-laptop/);
 f.tailnet.devices.length=0;f.tailnet.keys=f.tailnet.keys.filter(k=>k.keyType==='api');
 assert.equal((await connect(f)).status,200);
 assert.ok(f.tailnet.seen.every(request=>request.method!=='DELETE'));
});

test('Connect ignores provider-confirmed inactive keys, keeping active or unknown keys and invite clients visible',async t=>{
 const f=await fixture(t),old='srvaaaaaaaaaaaaaaaa',description='zeroOS server '+old;
 const past=new Date(Date.now()-60_000).toISOString(),future=new Date(Date.now()+60_000).toISOString();
 const zero='0001-01-01T00:00:00Z';
 for(const record of [
  {id:'kInvalid',keyType:'auth',description,invalid:true,expires:future},
  {id:'kRevoked',keyType:'auth',description,revoked:past,expires:future},
  {id:'kExpired',keyType:'auth',description,expires:past},
  {id:'kExpiredPhoneInvite',keyType:'auth',expires:past},
 ]){
  f.tailnet.keys.push({id:record.id});
  f.tailnet.keyRecords.set(record.id,record);
 }
 const inactiveCount=f.tailnet.keys.length;
 f.tailnet.keys.push({id:'kActive',keyType:'auth',description,invalid:false,revoked:zero,expires:future},
  {id:'kUnknown',keyType:'auth',description,expires:'unrecognized'},
  {id:'kClient',keyType:'client',description:'zeroOS phones '+old,revoked:zero,expires:zero});
 const blocked=await connect(f);
 refused(blocked,'EL');
 assert.deepEqual(blocked.value.cleanup,{dedicated:true,items:[
  {kind:'key',name:description},{kind:'key',name:description},{kind:'client',name:'zeroOS phones '+old},
 ]});
 assert.equal(f.effects.length,0);
 assert.deepEqual(f.tailnet.writes(),[]);
 f.tailnet.keys.splice(inactiveCount);
 assert.equal((await connect(f)).status,200,'only confirmed inactive keys remain');
 assert.ok(f.tailnet.seen.every(request=>request.method!=='DELETE'));
});

test('Connect refuses an earlier tagged device with no safe name without echoing its ID',async t=>{
 const f=await fixture(t),id='synthetic-provider-device-id';
 f.tailnet.devices.push({nodeId:id,name:'invalid device name',hostname:'?unknown',tags:[serverTag('srvaaaaaaaaaaaaaaaa')]});
 const outcome=await connect(f);
 refused(outcome,'E3');
 assert.equal(outcome.value.cleanup,undefined);
 assert.ok(!JSON.stringify(outcome.value).includes(id));
 assert.equal(f.effects.length,0);
 assert.deepEqual(f.tailnet.writes(),[]);
});

test('Start again reads back the moved directory inside the move and before retirement',async t=>{
 const f=await fixture(t);hooks.prepare=()=>{throw Error('synthetic interruption');};
 refused(await connect(f),'E9');delete hooks.prepare;
 const after=await restarted(t,f),lstat=fs.lstatSync,rename=fs.renameSync;
 let moved:fs.PathLike|undefined,verifiedBeforeRetirement=false;
 const retire=t.mock.method(after.binding,'retireConfiguration');
 t.mock.method(fs,'renameSync',(from:fs.PathLike,to:fs.PathLike)=>{
  rename(from,to);
  if(String(to).includes('.zeroos-p3-set-aside')&&path.basename(String(to))==='p3')moved=to;
 });
 t.mock.method(fs,'lstatSync',((...args:Parameters<typeof lstat>)=>{
  const result=lstat(...args);
  if(moved&&args[0]===moved&&retire.mock.callCount()===0&&result?.isDirectory())verifiedBeforeRetirement=true;
  return result;
 }) as typeof lstat);
 const result=await startOver(after);
 t.mock.restoreAll();
 assert.equal(result.status,200,JSON.stringify(result.value));
 assert.equal(verifiedBeforeRetirement,true,'the move verifies its destination before retiring the binding');
});

test('Start again can move a torn intent and restart directly into a fresh Connect',async t=>{
 const f=await fixture(t);hooks.prepare=()=>{throw Error('synthetic interruption before any setup write');};
 refused(await connect(f),'E9');delete hooks.prepare;
 const after=await restarted(t,f),own=path.join(slot(f),fs.readdirSync(slot(f))[0]!),intent=path.join(own,'intent.json');
 const unreadable=Buffer.from('synthetic invalid intent');fs.writeFileSync(intent,unreadable);
 const requests=after.tailnet.seen.length,result=await startOver(after);
 assert.equal(result.status,200,JSON.stringify(result.value));
 assert.deepEqual(result.value.data.cleanup,{dedicated:true,items:[]});
 assert.equal(after.tailnet.seen.length,requests);
 const asideRoot=path.join(f.workspace,'.zeroos-p3-set-aside'),stamp=fs.readdirSync(asideRoot)[0]!;
 assert.deepEqual(fs.readFileSync(path.join(asideRoot,stamp,'p3','intent.json')),unreadable);
 const next=await restarted(t,after);
 assert.equal((await view(next)).custody.state,'not-set-up');
 assert.equal((await connect(next)).status,200);
});

test('denied or interrupted Start again never confirms a local move or calls Tailscale',async t=>{
 const f=await fixture(t);hooks.enroll=()=>{throw Error('unfinished');};refused(await connect(f),'E8');delete hooks.enroll;
 await f.close();
 const denied=await fixture(t,{base:f,tailnet:f.tailnet,deny:true}),requests=f.tailnet.seen.length;
 refused(await startOver(denied),'E11');
 assert.equal(f.tailnet.seen.length,requests);
 const after=await restarted(t,denied),rename=fs.renameSync;
 const retire=t.mock.method(after.binding,'retireConfiguration');
 t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
  if(String(b).includes('.zeroos-p3-set-aside'))throw Error('synthetic move refusal');
  return rename(a,b);
 });
 refused(await startOver(after),'E9');
 assert.equal(retire.mock.callCount(),1,'a failed local move still retires this selection');
 t.mock.restoreAll();
 assert.equal(f.tailnet.seen.length,requests);
 const retry=await restarted(t,after);assert.equal((await view(retry)).custody.state,'incomplete');
 assert.equal((await startOver(retry)).status,200);
 assert.equal(f.tailnet.seen.length,requests);
});

test('a cut between the two local moves retries only the remaining folder',async t=>{
 const f=await fixture(t),rename=fs.renameSync;
 t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
  if(path.basename(String(b))==='bundle.json')throw Error('interrupted setup publication');
  return rename(a,b);
 });
 refused(await connect(f),'E9');t.mock.restoreAll();
 const after=await restarted(t,f),requests=f.tailnet.seen.length;
 const provider=p3InvitationCustodyPaths(after.binding,(await view(after)).storeId).slot;
 assert.equal(fs.existsSync(provider),true);
 t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
  if(String(b).includes('.zeroos-p3-set-aside')&&path.basename(String(b))==='p3-provider')throw Error('cut after first move');
  return rename(a,b);
 });
 refused(await startOver(after),'E9');t.mock.restoreAll();
 const asideRoot=path.join(f.workspace,'.zeroos-p3-set-aside');
 const saved=path.join(asideRoot,fs.readdirSync(asideRoot)[0]!,'p3','intent.json');
 const bytes=fs.readFileSync(saved);
 const retry=await restarted(t,after);
 assert.deepEqual((await view(retry)).custody,{state:'incomplete',finish:false});
 assert.equal((await startOver(retry)).status,200);
 assert.equal(fs.existsSync(provider),false);
 assert.deepEqual(fs.readFileSync(saved),bytes);
 assert.equal(fs.readdirSync(asideRoot).length,2);
 assert.equal(f.tailnet.seen.length,requests);
});

for(const serviceMode of ['personal-text-projects','personal-granted-tools-v1'] as const){
 test('Connect preserves existing mode '+serviceMode,async t=>{
  const base=await connectFixture(t);
  const previous={...fixedPrivateProfile(base.store.storeId),serviceMode};
  fs.writeFileSync(base.configFile,JSON.stringify({...JSON.parse(fs.readFileSync(base.configFile,'utf8')),privateConnection:previous},null,2)+'\n');
  const f=await fixture(t,{base}),before=fs.readFileSync(base.configFile,'utf8');
  const result=await connect(f);
  assert.equal(result.status,200,JSON.stringify(result.value));
  assert.equal(fs.readFileSync(base.configFile,'utf8'),before);
  assert.equal(JSON.stringify(f.effects).includes('Personal tools stay off'),serviceMode==='personal-text-projects');
 });
}

test('Finish restores only the exact legacy limited profile after interruption',async t=>{
 const base=await connectFixture(t);
 const raw=fs.readFileSync(base.configFile,'utf8');
 const limited=fixedPrivateProfile(base.store.storeId);
 const {nextPrivateConnectionConfig}=await import('./config.js');
 fs.writeFileSync(base.configFile,nextPrivateConnectionConfig(raw,limited));
 const first=await fixture(t,{base});
 assert.equal((await connect(first)).status,200);
 await first.close();
 // Recreate the legacy crash frontier after publishing the provider and before profile publication.
 fs.writeFileSync(base.configFile,raw);
 const after=await restarted(t,first),v=await view(after);
 assert.deepEqual(v.custody,{state:'incomplete',finish:true});
 const seen=after.tailnet.seen.length;
 const done=await call(after,'POST',{operation:'finish',expectedRevision:v.revision,configurationSha256:v.configurationSha256});
 assert.equal(done.status,200);
 assert.equal(after.tailnet.seen.length,seen);
 assert.deepEqual(JSON.parse(fs.readFileSync(base.configFile,'utf8')).privateConnection,limited);
 assert.match(JSON.stringify(after.effects.at(-1)),/Personal tools stay off/);
 assert.equal((await view(await restarted(t,after))).provider.state,'configured');
});
test('Connect never broadens an unprofiled host with an existing registered person',async t=>{
 const f=await fixture(t);
 await f.identity.provisionRegisteredAccount(f.admin,f.binding,{displayName:'Existing test',expectedRevision:f.identity.snapshot()!.revision});
 assert.equal((await connect(f)).status,200);
 assert.deepEqual(JSON.parse(fs.readFileSync(f.configFile,'utf8')).privateConnection,fixedPrivateProfile(f.store.storeId));
 assert.match(JSON.stringify(f.effects.at(-1)),/Personal tools stay off/);
});
test('only changing Personal tools retains phone connectivity and new invitations',async t=>{
 const f=await fixture(t);
 const prior={...fixedPrivateProfile(f.store.storeId),serviceMode:'personal-text-projects'};
 await f.close();
 const original=JSON.parse(fs.readFileSync(f.configFile,'utf8'));
 fs.writeFileSync(f.configFile,JSON.stringify({...original,privateConnection:prior},null,2)+'\n');
 const first=await restarted(t,f);assert.equal((await connect(first)).status,200);
 const ready=await restarted(t,first);assert.equal((await view(ready)).provider.state,'configured');
 const current=ready.identity.privateConnectionSetup(ready.admin,ready.binding);
 await ready.identity.configurePrivateConnection(ready.admin,ready.binding,{
  configurationSha256:current.configurationSha256,expectedRevision:current.revision,serviceMode:'personal-granted-tools-v1'
 },undefined,withStoppedHostConfiguration);
 assert.equal(JSON.parse(fs.readFileSync(ready.configFile,'utf8')).privateConnection.serviceMode,'personal-granted-tools-v1');
 const changed=await restarted(t,ready),v=await view(changed);
 assert.equal(v.custody.state,'configured');
 assert.equal(v.provider.state,'configured');
});

async function changeTools(f:Fixture,serviceMode='personal-text-projects'){
 const current=f.identity.privateConnectionSetup(f.admin,f.binding);
 return f.identity.configurePrivateConnection(f.admin,f.binding,{
  configurationSha256:current.configurationSha256,expectedRevision:current.revision,serviceMode
 },undefined,withStoppedHostConfiguration);
}
for(const cut of ['credentials.json','config.json','after-config'] as const){
 test('mode save safely handles interruption at '+cut,async t=>{
  const first=await fixture(t);assert.equal((await connect(first)).status,200);
  const f=await restarted(t,first),file=p3InvitationCustodyPaths(f.binding,f.store.storeId).file;
  const old=JSON.parse(fs.readFileSync(file,'utf8')),original=fs.renameSync;
  const count=f.tailnet.seen.length;
  let hit=false;
  t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
   if(cut==='after-config'&&String(b)===f.configFile){original(a,b);hit=true;throw Error('cut');}
   if(path.basename(String(b))===cut){hit=true;throw Error('cut');}
   return original(a,b);
  });
  try{await assert.rejects(changeTools(f));}finally{t.mock.restoreAll();}
  assert.ok(hit);
  const again=await restarted(t,f),state=await view(again);
  assert.equal(state.provider.state,cut==='config.json'?'unavailable':'configured');
  assert.equal(JSON.parse(fs.readFileSync(f.configFile,'utf8')).privateConnection.serviceMode,cut==='after-config'?'personal-text-projects':'personal-granted-tools-v1');
  if(cut!=='after-config')await changeTools(again);
  const done=await restarted(t,again);
  assert.equal((await view(done)).provider.state,'configured');
  const now=JSON.parse(fs.readFileSync(file,'utf8'));
  assert.ok(old.clientId===now.clientId&&old.clientSecret===now.clientSecret);
  assert.equal(now.binding.configurationSha256,createHash('sha256').update(fs.readFileSync(f.configFile)).digest('hex'));
  assert.equal(done.tailnet.seen.length,count);
  await changeTools(done,'personal-granted-tools-v1');
  const back=await restarted(t,done);
  assert.equal((await view(back)).provider.state,'configured');
 });
}
test('mode save refuses cancelled confirmation and unrelated configuration drift',async t=>{
 const first=await fixture(t);assert.equal((await connect(first)).status,200);
 await first.close();
 const denied=await fixture(t,{base:first,deny:true,tailnet:first.tailnet});
 const file=p3InvitationCustodyPaths(denied.binding,first.store.storeId).file;
 const old=fs.readFileSync(file),raw=fs.readFileSync(first.configFile,'utf8');
 await assert.rejects(changeTools(denied));
 assert.ok(fs.readFileSync(file).equals(old));assert.equal(fs.readFileSync(first.configFile,'utf8'),raw);
 await denied.close();
 fs.writeFileSync(first.configFile,raw+' ');
 const drift=await restarted(t,denied);
 await assert.rejects(changeTools(drift));
 assert.ok(fs.readFileSync(file).equals(old));assert.equal(fs.readFileSync(first.configFile,'utf8'),raw+' ');
});
for(const cut of ['sync','swap'] as const){
 test('mode save protects the publication boundary '+cut,async t=>{
  const first=await fixture(t);assert.equal((await connect(first)).status,200);
  let f=await restarted(t,first);
  const original=fs.fsyncSync,slot=p3InvitationCustodyPaths(f.binding,f.store.storeId).slot;
  const raw=fs.readFileSync(f.configFile,'utf8');
  const dir=fs.statSync(slot);
  for(let k=0;k<(cut==='sync'?2:1);k++){
   let hit=false;
   t.mock.method(fs,'fsyncSync',(fd:number)=>{
    const s=fs.fstatSync(fd);
    if(s.dev===dir.dev&&s.ino===dir.ino){
     hit=true;
     if(cut==='sync')throw Error('synthetic directory sync refusal');
     const parent=path.dirname(f.configFile);
     const stage=path.join(parent,fs.readdirSync(parent).find(n=>n.startsWith('config.json.tmp-'))!);
     fs.renameSync(stage,stage+'.old');fs.copyFileSync(stage+'.old',stage);
    }
    original(fd);
   });
   try{await assert.rejects(changeTools(f));}finally{t.mock.restoreAll();}
   assert.ok(hit);assert.equal(fs.readFileSync(f.configFile,'utf8'),raw);
   f=await restarted(t,f);
  }
  await changeTools(f);
  assert.equal((await view(await restarted(t,f))).provider.state,'configured');
 });
}
// Same device approval path as identityMobileInvitation.test.ts, with the actual
// installed provider binding. Only network issue/revoke and the peer are synthetic.
async function syntheticPhone(f:Fixture){
 const binding=await f.rebind(),id=f.store.storeId,artifacts=(await loadP3Artifacts(binding,f.release,id))!;
 const custody=readP3Custody(binding,id,artifacts)!;
 const selected=readP3InvitationCustody(binding,id,custody,artifacts).provider!;
 const {serverId,origin}=selected.binding,service={serverId,origin};
 const {p3TestAuthority}=await import('./p3Private.fixture.js');
 const a=p3TestAuthority(),handle=a.issue({stableId:'synthetic-phone',nodeKey:'nodekey:'+'d'.repeat(64),tag:'tag:zeroos-phone-'+serverId}).handle;
 const revocations:string[]=[];
 // Never inherit any network method from the selected service. This fixture
 // models an offline provider unless freshCheck supplies its own test verifier.
 const provider:InvitationProvider={binding:selected.binding,check:selected.check,revocationAuthorized:selected.revocationAuthorized,
  async issue(check){check();return {state:'issued',key:'tskey-auth-synthetic-never-live',keyId:randomBytes(16).toString('hex'),keyUntil:Date.now()+86400000};},
  async revoke(keyId,onConfirmed){selected.check();revocations.push(keyId);onConfirmed?.();return true;}
 };
 return {service,handle,revocations,runtime:{deviceKeyAuthority:{...a.authority,service},invitationProvider:()=>provider}};
}
async function invite(f:Fixture,displayName:string){
 const bytes=randomBytes(16);bytes.writeUIntBE(Date.now(),0,6);
 const result=await f.identity.hostCreateMobileInvitation(f.admin,f.binding,Buffer.from(JSON.stringify({
  version:1,requestId:bytes.toString('base64url'),displayName,expectedRevision:f.identity.snapshot()!.revision,grantRevision:1
 })));
 assert.equal(result.state,'prepared');assert.ok(result.delivery);
 return (await import('./p3InvitationCrypto.js')).openP3Invitation(result.delivery.text,result.delivery.passphrase);
}
async function joinPhone(f:Fixture,phone:Awaited<ReturnType<typeof syntheticPhone>>,existingClaim?:string){
 const {deviceHash,deviceBootstrapMessage,deviceLoginMessage}=await import('./deviceKeyCrypto.js');
 const {mobileEnrollmentTranscript,mobilePossessionTranscript}=await import('./p3MobileProtocol.js');
 const {p3Client}=await import('./p3Private.fixture.js');
 const {deviceKey,proofKey}=p3Client(async()=>{throw Error('No transport');},phone.service);
 const claim=existingClaim??(await invite(f,'First user')).claim;
 const pair=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),approvalKey=pair.publicKey.export({type:'spki',format:'der'}).toString('base64url');
 const raw=JSON.stringify({approvalKey:{profile:'p256-biometry-current-set-v1',publicKey:approvalKey},browserKey:proofKey.spki,invitation:claim,kind:'device-key-v2',publicKey:deviceKey.spki});
 const proof=(target:'/enroll/begin'|'/login/begin',body:string)=>{
  const p={v:1 as const,serverId:phone.service.serverId,browserKey:proofKey.spki,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:deviceHash(body)};
  return {...p,signature:proofKey.sign(deviceBootstrapMessage(phone.service,target,p))};
 };
 const {intent}=await f.identity.beginMobileDeviceEnrollment(phone.handle,Buffer.from(raw),proof('/enroll/begin',raw));
 const {credentialId,readBack}=await f.identity.finishMobileDeviceEnrollment(phone.handle,Buffer.from(JSON.stringify({
  kind:'device-key-v2',id:intent.ceremonyId,signature:deviceKey.sign(mobileEnrollmentTranscript(intent)),
  approvalSignature:sign('sha256',mobilePossessionTranscript(intent),{key:pair.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url')
 })));
 const {isRegisteredPrincipal}=await import('../shared/contracts/registeredPrincipals.js');
 assert.ok(isRegisteredPrincipal(intent.targetId));
 await f.identity.approveRemoteCredential(f.admin,credentialId,readBack,undefined,intent.targetId);
 return async(next:Fixture,peer:typeof phone)=>{
  const c=await next.identity.beginDeviceAuthentication(peer.handle,credentialId,proof('/login/begin',JSON.stringify({credentialId,kind:'device-key'})));
  await next.identity.finishDeviceAuthentication(peer.handle,c.id,deviceKey.sign(deviceLoginMessage({...c,credentialId})));
 };
}
for(const scenario of ['outstanding','unchanged control','settled'] as const){
 test('mode save with real joined phone and '+scenario+' invitation key',async t=>{
  const first=await fixture(t);assert.equal((await connect(first)).status,200);await first.close();
  const phone=await syntheticPhone(first),f=await fixture(t,{base:first,tailnet:first.tailnet,phone});
  let active=f;
  try{
   const login=await joinPhone(f,phone);await login(f,phone);
   const candidates=f.identity.invitationKeyCleanupCandidates();assert.equal(candidates.length,1);
   if(scenario==='outstanding'){
    const count=f.effects.length,config=fs.readFileSync(f.configFile),file=p3InvitationCustodyPaths(f.binding,f.store.storeId).file,credentials=fs.readFileSync(file);
    await assert.rejects(changeTools(f));assert.equal(f.effects.length,count);
    assert.ok(config.equals(fs.readFileSync(f.configFile)));assert.ok(credentials.equals(fs.readFileSync(file)));return;
   }
   assert.equal(await candidates[0].revoke(),true);assert.equal(phone.revocations.length,1);
   assert.equal(f.identity.invitationKeyCleanupCandidates().length,0);
   if(scenario==='settled')await changeTools(f);
   await f.close();
   const peer=await syntheticPhone(f);active=await fixture(t,{base:f,tailnet:f.tailnet,phone:peer});
   assert.equal(JSON.parse(fs.readFileSync(active.configFile,'utf8')).privateConnection.serviceMode,scenario==='settled'?'personal-text-projects':'personal-granted-tools-v1');
   await login(active,peer);await invite(active,'Second user');
  }finally{await active.close();}
 });
}

// Exercise both kinds of one-use key on the same store. The phones have different
// peer identities, device keys and login proofs, but share a saved invite client.
async function twoPeers(f:Fixture){
 const p=await syntheticPhone(f),{p3TestAuthority}=await import('./p3Private.fixture.js');
 const a=p3TestAuthority(),runtime={...p.runtime,deviceKeyAuthority:{...a.authority,service:p.service}};
 const peer=(id:string)=>({...p,runtime,handle:a.issue({
  stableId:'synthetic-'+id,nodeKey:'nodekey:'+id.repeat(64),tag:'tag:zeroos-phone-'+p.service.serverId
 }).handle});
 return [peer('d'),peer('e')] as const;
}
async function enrolledPair(t:test.TestContext){
 const first=await fixture(t);assert.equal((await connect(first)).status,200);await first.close();
 const [a,b]=await twoPeers(first),f=await fixture(t,{base:first,tailnet:first.tailnet,phone:a});
  const loginA=await joinPhone(f,a);await loginA(f,a);
  const inviteRow=f.identity.snapshot()!.mobileInvitations![0];
  const person=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===inviteRow.targetId)!;
  const setup=await f.identity.p3SetupView(f.admin,f.binding);
  assert.equal(setup.custody.state,'configured');assert.equal(setup.provider?.state,'configured');
  const result=(await f.identity.prepareSealedDeviceInvitation(f.admin,f.binding,{
   targetId:person.id,accountRevision:person.accountRevision,remoteRevision:person.remoteRevision,
   configurationSha256:setup.configurationSha256,recordSha256:setup.custody.recordSha256,
   providerFingerprint:setup.provider.fingerprint
  }))();
  assert.equal(result.status,'prepared');
  const mint=f.identity.snapshot()!.deviceKeyMints![0];
  assert.equal(mint.invitationId,result.invitation.id);assert.equal(mint.targetId,person.id);
  assert.equal(f.identity.deviceKeyMintCleanupCandidates().length,0,'live Add iPhone key');
  const {openP3Invitation}=await import('./p3InvitationCrypto.js');
  const loginB=await joinPhone(f,b,openP3Invitation(result.invitation.text,result.invitation.passphrase).claim);
  await loginB(f,b);
  const exact=[inviteRow,mint].map(({operationId,keyId,binding})=>{assert.ok(keyId);return {operationId,keyId,binding};});
  assert.notEqual(exact[0].keyId,exact[1].keyId);
  const candidates=(current:Fixture)=>[...current.identity.invitationKeyCleanupCandidates(),...current.identity.deviceKeyMintCleanupCandidates()];
  const ids=exact.map(r=>r.operationId+':'+r.keyId),keys=exact.map(r=>r.keyId);
  return {f,a,person,exact,candidates,ids,keys,loginA,loginB};
}
test('mode save preserves both enrolled phones and only their exact historical cleanup receipts',async t=>{
 const {f,a,exact,candidates,ids,keys,loginA,loginB}=await enrolledPair(t);
 let active=f;
 try{
  const cleanup=candidates(f);
  assert.deepEqual(cleanup.map(c=>c.id),ids);
  assert.equal(await cleanup[0].revoke(),true);
  const effects=f.effects.length;
  await assert.rejects(changeTools(f));assert.equal(f.effects.length,effects,'unsettled Add iPhone blocks confirmation');
  assert.equal(await cleanup[1].revoke(),true);
  assert.deepEqual(a.revocations,keys);assert.equal(candidates(f).length,0);
  await changeTools(f);assert.equal(f.effects.length,effects+1);
  await f.close();
  const [x,y]=await twoPeers(f);active=await fixture(t,{base:f,tailnet:f.tailnet,phone:x});
  assert.equal(JSON.parse(fs.readFileSync(active.configFile,'utf8')).privateConnection.serviceMode,'personal-text-projects');
  await loginA(active,x);await loginB(active,y);
  const selected=x.runtime.invitationProvider();
  for(const [index,r] of exact.entries()){
   assert.notEqual(selected.binding.configurationSha256,r.binding.configurationSha256);
   assert.equal(selected.revocationAuthorized?.(r),true);
   assert.equal(selected.revocationAuthorized?.({...r,keyId:keys[1-index]}),false);
   assert.equal(selected.revocationAuthorized?.({...r,binding:selected.binding}),false);
  }
  const replay=candidates(active);assert.deepEqual(replay.map(c=>c.id),ids);
  for(const c of replay)assert.equal(await c.revoke(),true);
  assert.deepEqual(x.revocations,keys);assert.equal(candidates(active).length,0);
  await invite(active,'Next user');
 }finally{await active.close();}
});

// Refuse to issue from either mixed pair. A new process must be able to
// finish only the original change, with a new native confirmation.
const correspondence='portable-revocations.json';
async function settledPhone(t:test.TestContext){
 const first=await fixture(t);assert.equal((await connect(first)).status,200);await first.close();
 const phone=await syntheticPhone(first),f=await fixture(t,{base:first,tailnet:first.tailnet,phone});
 const login=await joinPhone(f,phone);await login(f,phone);
 const [cleanup]=f.identity.invitationKeyCleanupCandidates();
 assert.ok(await cleanup.revoke());
 const paths=p3InvitationCustodyPaths(f.binding,f.store.storeId);
 const map=path.join(paths.slot,correspondence);
 return {f,login,paths,map,cleanupId:cleanup.id};
}
async function verifyJoined(t:test.TestContext,s:Awaited<ReturnType<typeof settledPhone>>,prev:Fixture,reverse=false){
 await prev.close();
 const phone=await syntheticPhone(prev),again=await fixture(t,{base:prev,tailnet:prev.tailnet,phone});
 const current=JSON.parse(fs.readFileSync(prev.configFile,'utf8')).privateConnection;
 assert.equal(current.serviceMode,reverse?'personal-granted-tools-v1':'personal-text-projects');
 await s.login(again,phone);
 const replay=again.identity.invitationKeyCleanupCandidates();
 assert.deepEqual(replay.map(x=>x.id),[s.cleanupId]);
 assert.ok(await replay[0].revoke());
 assert.deepEqual(phone.revocations,[s.cleanupId.split(':')[1]]);
 return again;
}
for(const cut of ['write-config','sync-config','write-client','sync-client','write-map','sync-map',
 'before-map','after-map','map-dir','map-parent','before-client','after-client','client-dir','client-parent',
 'before-config','after-config','config-dir'] as const){
 test('joined phone interruption at '+cut,async t=>{
  const s=await settledPhone(t),{f,map,paths}=s;
  const original=fs.renameSync,write=fs.writeFileSync,sync=fs.fsyncSync;
  const config=fs.readFileSync(f.configFile,'utf8'),client=fs.readFileSync(paths.file);
  const count=f.tailnet.seen.length;
  const dirs=[paths.slot,paths.root,path.dirname(f.configFile)].map(dir=>fs.statSync(dir));
  let published='',hit=false;
  const stop=(point:string)=>{if(point===cut&&!hit){hit=true;throw Error('synthetic save interruption');}};
  const stages=new Map<number,string>();
  t.mock.method(fs,'writeFileSync',(file:Parameters<typeof write>[0],data:Parameters<typeof write>[1],options?:Parameters<typeof write>[2])=>{
   if(typeof file==='number'){
    const raw=String(data);
    const label=raw.includes('"privateConnection"')?'config':raw.includes('"networkRequirements"')?'client':raw.includes('"receipts"')?'map':'';
    if(label){stages.set(file,label);stop('write-'+label);}
   }
   return write(file,data,options);
  });
  t.mock.method(fs,'fsyncSync',(fd:number)=>{
   const stat=fs.fstatSync(fd);
   if(stat.isDirectory()){
    const i=dirs.findIndex(d=>d.dev===stat.dev&&d.ino===stat.ino);
    if(i>=0)stop(published+(i===1?'-parent':'-dir'));
   }else if(stages.has(fd))stop('sync-'+stages.get(fd));
   sync(fd);
  });
  t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
   const label=String(b)===map?'map':String(b)===paths.file?'client':String(b)===f.configFile?'config':'';
   if(label)stop('before-'+label);
   original(a,b);
   if(label){published=label;stop('after-'+label);}
  });
  try{await assert.rejects(changeTools(f));}finally{t.mock.restoreAll();}
  assert.ok(hit,cut);assert.equal(f.tailnet.seen.length,count);
  const mixed=published==='client'||published==='map';
  assert.equal(fs.existsSync(map),published!=='');
  assert.equal(fs.readFileSync(paths.file).equals(client),published===''||published==='map');
  assert.equal(fs.readFileSync(f.configFile,'utf8')===config,published!=='config');
  let last=f;
  if(mixed){
   await f.close();
   const denied=await fixture(t,{base:f,tailnet:f.tailnet,deny:true});
   assert.equal((await view(denied)).provider.state,'unavailable');
   const frozen=fs.readFileSync(map),stored=fs.readFileSync(paths.file);
   await assert.rejects(changeTools(denied));assert.equal(denied.effects.length,1);
   assert.ok(fs.readFileSync(map).equals(frozen)&&fs.readFileSync(paths.file).equals(stored));
   assert.equal(fs.readFileSync(f.configFile,'utf8'),config);
   last=await restarted(t,denied);
   await changeTools(last);assert.equal(last.effects.length,1);
  }else if(!published){
   await f.close();
   const peer=await syntheticPhone(f);
   last=await fixture(t,{base:f,tailnet:f.tailnet,phone:peer});
   await s.login(last,peer);
   await assert.rejects(changeTools(last));assert.equal(last.effects.length,0);
   assert.ok(await last.identity.invitationKeyCleanupCandidates()[0].revoke());
   await changeTools(last);
  }
  assert.equal(f.tailnet.seen.length,count);
  const again=await verifyJoined(t,s,last);
  await invite(again,'Next user');
 });
}
test('joined phone can switch back after restart without losing the first cleanup receipt',async t=>{
 const s=await settledPhone(t);
 const original=fs.readFileSync(s.paths.file);
 await changeTools(s.f);
 const ready=await verifyJoined(t,s,s.f);
 await changeTools(ready,'personal-granted-tools-v1');
 assert.ok(fs.readFileSync(s.paths.file).equals(original));
 const next=await verifyJoined(t,s,ready,true);
 await changeTools(next);
 const later=await verifyJoined(t,s,next);
 await invite(later,'Next user');
});
test('joined phone recovery refuses changed input or a mismatched correspondence before confirmation',async t=>{
 const {f,map,paths}=await settledPhone(t);
 const rename=fs.renameSync;
 t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
  if(String(b)===f.configFile)throw Error('synthetic interruption');
  rename(a,b);
 });
 try{await assert.rejects(changeTools(f));}finally{t.mock.restoreAll();}
 await f.close();
 const client=fs.readFileSync(paths.file,'utf8'),saved=fs.readFileSync(map,'utf8'),config=fs.readFileSync(f.configFile,'utf8');
 for(const mutate of ['key','provider','operation','duplicate','missing','secret','configuration']){
  const copy=JSON.parse(saved),credential=JSON.parse(client);
  if(mutate==='key')copy.receipts[0].keyId='wrong-key';
  if(mutate==='provider')copy.receipts[0].binding.providerSha256='1'.repeat(64);
  if(mutate==='operation')copy.operationId='00000000-0000-4000-8000-000000000001';
  if(mutate==='duplicate')copy.receipts.push(copy.receipts[0]);
  if(mutate==='secret')credential.clientSecret+='x';
  if(mutate==='missing')fs.unlinkSync(map);else fs.writeFileSync(map,JSON.stringify(copy),{mode:0o600});
  fs.writeFileSync(paths.file,JSON.stringify(credential));fs.writeFileSync(f.configFile,config+(mutate==='configuration'?' ':''));
  const again=await fixture(t,{base:f,tailnet:f.tailnet});
  await assert.rejects(changeTools(again));assert.equal(again.effects.length,0,mutate);
  await again.close();
 }
});

const syntheticNode={BackendState:'Running',Self:{ID:'node_alpha',TailscaleIPs:['100.64.10.1','fd7a::1']},CurrentTailnet:{MagicDNSSuffix:'alpha.ts.net'}};
async function route(f:Fixture,routeAction:'select-current'|'remove'){
 const v=f.identity.privateConnectionSetup(f.admin,f.binding);
 return f.identity.configurePrivateConnection(f.admin,f.binding,{configurationSha256:v.configurationSha256,expectedRevision:v.revision,routeAction},undefined,withStoppedHostConfiguration);
}
test('paired phones survive setting and removing the browser route and an interrupted save',async t=>{
 const s=await settledPhone(t);
 const original=fs.renameSync;
 let hit=false;
 t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
  if(String(b)===s.paths.file){hit=true;throw Error('interrupted browser route');}original(a,b);
 });
 try{await assert.rejects(route(s.f,'select-current'));}finally{t.mock.restoreAll();}
 assert.ok(hit);
 const retry=await restarted(t,s.f);
 assert.equal((await view(retry)).provider.state,'unavailable');
 await assert.rejects(changeTools(retry));assert.equal(retry.effects.length,0);
 await route(retry,'select-current');assert.equal(retry.effects.length,1);
 const routed=await verifyJoined(t,s,retry,true);
 assert.equal(routed.identity.privateConnectionSetup(routed.admin,routed.binding).profile?.routeBinding?.ipv4,'100.64.10.1');
 await route(routed,'remove');
 const removed=await verifyJoined(t,s,routed,true);
 assert.equal(removed.identity.privateConnectionSetup(removed.admin,removed.binding).profile?.routeBinding,undefined);
 await invite(removed,'Second user');
});
test('missing client cannot discard a known key obligation during a settings change',async t=>{
 const s=await settledPhone(t);
 fs.renameSync(s.paths.slot,s.paths.slot+'-moved');
 const before=fs.readFileSync(s.f.configFile);
 const count=s.f.effects.length;
 await assert.rejects(changeTools(s.f));
 assert.equal(s.f.effects.length,count);
 assert.ok(fs.readFileSync(s.f.configFile).equals(before));
});
test('fresh OFF cannot assert cleanup before the running lease reports success',async t=>{
 const s=await settledPhone(t); await s.f.close();
 const phone=await syntheticPhone(s.f),f=await fixture(t,{base:s.f,tailnet:s.f.tailnet,phone});
 const {InvitationKeyCleanup}=await import('./identityMobileInvitations.js');
 const pump=new InvitationKeyCleanup({candidates:()=>f.identity.invitationKeyCleanupCandidates(),acquire:async()=>{
   const lease=ordinaryOperations.acquireBackground();if(!lease)return null;
   return ()=>lease.release();
 }});
 ordinaryOperations.close();ordinaryOperations.open('off');
 await pump.runOnce();assert.equal(phone.revocations.length,0);
 await assert.rejects(changeTools(f));assert.equal(f.effects.length,0);
 ordinaryOperations.openBackground();ordinaryOperations.open('running');
 await pump.runOnce();assert.equal(phone.revocations.length,1);
 ordinaryOperations.close();ordinaryOperations.open('off');
 await changeTools(f);assert.equal(f.effects.length,1);
 await pump.stop();const after=await verifyJoined(t,s,f);await invite(after,'Second user');
});

async function changeClient(f:Fixture,operation:'provider'|'replace-provider',secret:string){
 const v=await view(f);
 assert.equal(v.provider.state,'configured');
 return call(f,'POST',{operation,expectedRevision:v.revision,configurationSha256:v.configurationSha256,
  recordSha256:v.custody.recordSha256,providerFingerprint:v.provider.fingerprint,
  clientId:'synthetic-client',clientSecret:'tskey-client-SYNTHETIC_ONLY_'+secret,networkRequirementsConfirmed:true});
}
async function freshCheck(t:test.TestContext,prev:Fixture,answer:boolean,deny=false){
 await prev.close();
 const phone=await syntheticPhone(prev),provider=phone.runtime.invitationProvider();
 const seen:string[][]=[];
 const confirmed:InvitationProvider={...provider,async verifyRevoked(ids:readonly string[],check:()=>void){
  check();seen.push([...ids]);return answer;
 }};
 const f=await fixture(t,{base:prev,tailnet:prev.tailnet,deny,phone:{...phone,runtime:{...phone.runtime,invitationProvider:()=>confirmed}}});
 return {f,phone,seen};
}

for(const cold of [false,true]){
 test('v13 confirms both invitation and Add iPhone cleanup on replacement after '+(cold?'fresh OFF verification':'background cleanup'),async t=>{
  const {f,a,person,keys,ids,candidates,loginA,loginB}=await enrolledPair(t);
  const {InvitationKeyCleanup}=await import('./identityMobileInvitations.js');
  const {parseIdentityStore}=await import('./identity.js');
  const file=path.join(f.root,'identity','store.json'),read=()=>fs.readFileSync(file,'utf8');
  const before=read();
  const pump=new InvitationKeyCleanup({candidates:()=>candidates(f),acquire:async()=>{
   const lease=ordinaryOperations.acquireBackground();return lease?()=>lease.release():null;
  }});
  ordinaryOperations.openBackground();ordinaryOperations.open('running');
  try{await pump.runOnce();await pump.runOnce();}
  finally{await pump.stop();ordinaryOperations.close();ordinaryOperations.open('off');}
  assert.deepEqual(a.revocations,keys);assert.equal(candidates(f).length,0);
  assert.ok(read()===before,'the background worker never rewrites Identity');
  const check=cold?await freshCheck(t,f,true):null;
  const source=check?.f??f,effects=source.effects.length;
  assert.equal((await changeClient(source,'replace-provider','BOTH')).status,200);
  assert.equal(source.effects.length,effects+1);
  if(check){assert.deepEqual(check.seen,[keys]);assert.deepEqual(check.phone.revocations,[]);}
  await source.close();
  const saved=parseIdentityStore(read());
  assert.equal(saved.schemaVersion,13);
  const fields=['mobileInvitations','deviceKeyMints'] as const;
  const rows=fields.map(k=>saved[k]![0]);
  assert.deepEqual(rows.map(r=>r.operationId+':'+r.keyId),ids);
  for(const r of rows){
   assert.equal(r.targetId,person.id);assert.equal(r.stage,'prepared');assert.equal(r.cleanup,'revoked');
  }
  // Each receipt alone must force the newer format. Both unchanged records
  // still parse under the old marker, so the negative tests isolate cleanup.
  const legacy=JSON.parse(read());legacy.schemaVersion=12;
  for(const k of fields)legacy[k][0].cleanup='none';
  assert.doesNotThrow(()=>parseIdentityStore(JSON.stringify(legacy)));
  for(const k of fields){
   legacy[k][0].cleanup='revoked';
   assert.throws(()=>parseIdentityStore(JSON.stringify(legacy)));
   legacy[k][0].cleanup='none';
  }
  const [x,y]=await twoPeers(source);
  const options={base:source,tailnet:source.tailnet,phone:x,deny:true};
  const fresh=await fixture(t,options);
  assert.equal((await view(fresh)).provider.state,'configured');
  assert.equal(candidates(fresh).length,0,'never revoke old IDs with replacement credentials');
  await loginA(fresh,x);await loginB(fresh,y);
  const user=fresh.identity.hostUsersView(fresh.admin,fresh.binding).people.find(u=>u.id===person.id)!;
  const prior=fresh.effects.length;
  await assert.rejects(fresh.identity.hostManage(fresh.admin,{action:'delete-user',targetId:user.id,
   accountRevision:user.accountRevision,remoteRevision:user.remoteRevision},fresh.binding));
  assert.equal(fresh.effects.length,prior+1,'both obligations cleared, native review reached and denied');
  assert.ok(fresh.identity.hostUsersView(fresh.admin,fresh.binding).people.some(u=>u.id===person.id));
  options.deny=false;
  await invite(fresh,'Next user');
  assert.equal(parseIdentityStore(read()).schemaVersion,13);
  assert.deepEqual(x.revocations,[]);await fresh.close();
 });
}
for(const action of ['provider','replace-provider'] as const){
 test('verified replacement survives a settings change and fresh OFF restart through '+action,async t=>{
  const s=await settledPhone(t),id=s.cleanupId.split(':')[1];
  const cold=await freshCheck(t,s.f,true);
  await changeTools(cold.f);
  assert.deepEqual(cold.seen,[[id]]);assert.deepEqual(cold.phone.revocations,[]);
  const failed=await freshCheck(t,cold.f,false);
  const before=fs.readFileSync(s.paths.file);
  assert.equal((await changeClient(failed.f,action,'FIRST')).status,403);
  assert.deepEqual(failed.seen,[[id]]);assert.deepEqual(failed.phone.revocations,[]);
  assert.ok(fs.readFileSync(s.paths.file).equals(before));
  const next=await freshCheck(t,failed.f,true);
  assert.equal((await changeClient(next.f,action,'SECOND')).status,200);
  assert.deepEqual(next.seen,[[id]]);assert.deepEqual(next.phone.revocations,[]);
  const changed=await freshCheck(t,next.f,false);
  await s.login(changed.f,changed.phone);
  assert.equal(changed.f.identity.invitationKeyCleanupCandidates().length,0);
  assert.equal((await changeClient(changed.f,action,'THIRD')).status,200);
  assert.deepEqual(changed.seen,[],'never verify a previous client’s keys with the new credentials');
  const after=await freshCheck(t,changed.f,false);
  await changeTools(after.f,'personal-granted-tools-v1');assert.deepEqual(after.seen,[]);
  const final=await freshCheck(t,after.f,false);
  await s.login(final.f,final.phone);await invite(final.f,'Second user');
  assert.deepEqual(final.phone.revocations,[]);
 });
}
test('fresh OFF read-only check requires native confirmation, and uncertainty preserves the old selection',async t=>{
 const s=await settledPhone(t);
 const config=fs.readFileSync(s.f.configFile),client=fs.readFileSync(s.paths.file);
 const denied=await freshCheck(t,s.f,true,true);
 await assert.rejects(changeTools(denied.f));assert.deepEqual(denied.seen,[]);
 const uncertain=await freshCheck(t,denied.f,false);
 await assert.rejects(changeTools(uncertain.f));
 assert.deepEqual(uncertain.seen,[[s.cleanupId.split(':')[1]]]);
 assert.deepEqual(uncertain.phone.revocations,[]);
 assert.ok(config.equals(fs.readFileSync(s.f.configFile)));assert.ok(client.equals(fs.readFileSync(s.paths.file)));
 assert.equal(fs.existsSync(s.map),false);
});
for(const side of ['before','after']){
 test('interruption '+side+' cleanup receipt publication preserves old credentials and permits verified retry',async t=>{
  const s=await settledPhone(t);
  const cold=await freshCheck(t,s.f,true);
  const file=path.join(cold.f.root,'identity','store.json'),old=fs.readFileSync(s.paths.file);
  const rename=fs.renameSync;let hit=false;
  t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
   if(String(b)!==file)return rename(a,b);
   hit=true;if(side==='after')rename(a,b);
   throw Error('simulated cleanup interruption');
  });
  try{assert.notEqual((await changeClient(cold.f,'replace-provider','INTERRUPTED')).status,200);}finally{t.mock.restoreAll();}
  assert.ok(hit);assert.ok(old.equals(fs.readFileSync(s.paths.file)));
  const {parseIdentityStore}=await import('./identity.js');
  const current=parseIdentityStore(fs.readFileSync(file,'utf8'));
  assert.equal(current.mobileInvitations![0].cleanup,side==='before'?'none':'revoked');
  assert.equal(current.schemaVersion===13,side==='after');
  const restarted=await freshCheck(t,cold.f,true);
  const {identity,admin}=restarted.f;
  assert.ok(identity.snapshot()!.recovery,'uncertain write requires normal review');
  assert.equal((await call(restarted.f)).status,403);
  for(const account of identity.snapshot()!.accounts){
   if(!account.hold)continue;
   const review={kind:'review-hold' as const,targetId:account.id,expectedRevision:account.revision};
   const result=identity.review(admin,review);assert.equal(result.status,'ready');
   assert.equal((await identity.commit(admin,review,result.effect.operationId)).status,'confirmed');
  }
  assert.equal(identity.snapshot()!.recovery,null);
  const retry=await freshCheck(t,restarted.f,true);
  assert.equal((await changeClient(retry.f,'replace-provider','RETRY')).status,200);
  assert.equal(retry.seen.length,side==='before'?1:0);
  assert.deepEqual(retry.phone.revocations,[]);
 });
}
test('the browser accepts only the exact settled replacement returned by the stopped-host route',async t=>{
 const s=await settledPhone(t);
 await changeTools(s.f);
 const cold=await freshCheck(t,s.f,true);
 const {createP3HostApi}=await import('../src/lib/zeroos/p3HostApi.js');
 let saves=0;
 const api=createP3HostApi('',async (_url,init)=>{
  const body=init?.body?JSON.parse(String(init.body)) as unknown:undefined;
  if(body)saves++;
  const result=await call(cold.f,body?'POST':'GET',body);
  return new Response(JSON.stringify(result.value),{status:result.status,headers:{'content-type':'application/json'}});
 });
 const signal=new AbortController().signal;
 const original=await api.load(signal);
 const updated=await api.configureProvider(original,'synthetic-client','tskey-client-SYNTHETIC_ONLY_BROWSER',true,signal);
 assert.equal(saves,1);assert.equal(updated.status,'restart-required');
 assert.equal(updated.revision,original.revision+1);assert.equal(cold.f.effects.length,1);
 assert.deepEqual(cold.seen,[[s.cleanupId.split(':')[1]]]);
 const again=await freshCheck(t,cold.f,false);await s.login(again.f,again.phone);
 assert.deepEqual((await view(again.f)).provider,updated.provider);
 await invite(again.f,'Another invitation');
});
test('a stale confirmation after recording cleanup blocks key publication until a fresh review',async t=>{
 const s=await settledPhone(t);await s.f.close();
 const old=fs.readFileSync(s.paths.file),file=path.join(s.f.root,'identity','store.json');
 const phone=await syntheticPhone(s.f);
 const verifier:InvitationProvider={...phone.runtime.invitationProvider(),async verifyRevoked(ids,check){
  check();assert.deepEqual(ids,[s.cleanupId.split(':')[1]]);return true;
 }};
 const f=await fixture(t,{base:s.f,tailnet:s.f.tailnet,
  proofValid:()=>JSON.parse(fs.readFileSync(file,'utf8')).schemaVersion!==13,
  phone:{...phone,runtime:{...phone.runtime,invitationProvider:()=>verifier}}});
 assert.equal((await changeClient(f,'provider','STALE')).status,403);
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).schemaVersion,13);
 assert.ok(old.equals(fs.readFileSync(s.paths.file)));assert.deepEqual(phone.revocations,[]);
 const renewed=await freshCheck(t,f,false);
 assert.equal((await changeClient(renewed.f,'provider','FRESH')).status,200);
 assert.equal(renewed.f.effects.length,1);assert.deepEqual(renewed.seen,[]);
});
test('a pruned spent invite with its exact active phone may verify but cannot skip confirmation',async t=>{
 const s=await settledPhone(t);await s.f.close();
 const file=path.join(s.f.root,'identity','store.json');
 const store=JSON.parse(fs.readFileSync(file,'utf8')),link=store.mobileInvitations[0];
 const remote=store.accounts.find((row:{id:string})=>row.id===link.targetId).remote;
 assert.ok(remote.credentials.some((k:{invitationId:string;state:string})=>k.invitationId===link.invitationId&&k.state==='active'));
 remote.invitations=remote.invitations.filter((r:{id:string})=>r.id!==link.invitationId);
 const {parseIdentityStore}=await import('./identity.js');
 parseIdentityStore(JSON.stringify(store));
 fs.writeFileSync(file,JSON.stringify(store,null,2)+'\n');
 const refused=await freshCheck(t,s.f,false);
 assert.equal((await changeClient(refused.f,'provider','PRUNED')).status,403);
 assert.deepEqual(refused.seen,[[link.keyId]]);
 const next=await freshCheck(t,refused.f,true);
 assert.equal((await changeClient(next.f,'provider','PRUNED')).status,200);
 assert.deepEqual(next.seen,[[link.keyId]]);
 const after=await freshCheck(t,next.f,false);await s.login(after.f,after.phone);
 await invite(after.f,'New phone after pruning');
});
test('denied confirmation and unchanged secrets cannot settle any keys at either entry',async t=>{
 const s=await settledPhone(t);
 const cold=await freshCheck(t,s.f,true,true);
 const file=path.join(cold.f.root,'identity','store.json'),original=fs.readFileSync(file),old=fs.readFileSync(s.paths.file);
 const key=JSON.parse(old.toString());
 for(const action of ['provider','replace-provider'] as const){
  const v=await view(cold.f),before=cold.f.effects.length;
  const result=await call(cold.f,'POST',{operation:action,expectedRevision:v.revision,configurationSha256:v.configurationSha256,
   recordSha256:v.custody.recordSha256,providerFingerprint:v.provider.fingerprint,
   clientId:key.clientId,clientSecret:key.clientSecret,networkRequirementsConfirmed:true});
  assert.equal(result.status,403);assert.equal(cold.f.effects.length,before);
  assert.equal((await changeClient(cold.f,action,'DENIED')).status,403);
  assert.equal(cold.f.effects.length,before+1);
  const text=(cold.f.effects.at(-1) as {details:string}).details;
  assert.match(text,/Replace the saved invite client key/);assert.match(text,/Earlier versions/);
  assert.match(text,/Check used invitation keys/);assert.ok(!text.includes(key.clientSecret));
  assert.deepEqual(cold.seen,[]);assert.ok(original.equals(fs.readFileSync(file)));assert.ok(old.equals(fs.readFileSync(s.paths.file)));
 }
});
test('a missing key reported as already gone cannot become durable confirmation on its own',async t=>{
 const first=await fixture(t);assert.equal((await connect(first)).status,200);await first.close();
 const phone=await syntheticPhone(first);
 const source=phone.runtime.invitationProvider();
 const absent:InvitationProvider={...source,async revoke(){return true;}};
 const f=await fixture(t,{base:first,tailnet:first.tailnet,phone:{...phone,runtime:{...phone.runtime,invitationProvider:()=>absent}}});
 await joinPhone(f,phone);
 const [candidate]=f.identity.invitationKeyCleanupCandidates();
 assert.ok(await candidate.revoke());
 const file=path.join(f.root,'identity','store.json'),raw=fs.readFileSync(file);
 assert.equal((await changeClient(f,'provider','ABSENT')).status,403);
 assert.ok(raw.equals(fs.readFileSync(file)));assert.equal(f.identity.snapshot()!.mobileInvitations![0].cleanup,'none');
});
test('replacement keeps private credentials at v1 and rejects a second cleanup authority',async t=>{
 const s=await settledPhone(t);
 assert.equal((await changeClient(s.f,'replace-provider','MODIFIED')).status,200);await s.f.close();
 const content=JSON.parse(fs.readFileSync(s.paths.file,'utf8'));
 assert.equal(content.version,1);assert.equal('settled' in content,false);
 content.settled=['0'.repeat(64)];fs.writeFileSync(s.paths.file,JSON.stringify(content));
 const again=await restarted(t,s.f);assert.equal((await view(again)).provider.state,'unavailable');
});

for(const side of ['before','after']){
 test('verified key replacement interruption '+side+' rename keeps one complete selection',async t=>{
  const s=await settledPhone(t);await changeTools(s.f);
  const cold=await freshCheck(t,s.f,true),rename=fs.renameSync;
  const bytes=fs.readFileSync(s.paths.file);let hit=false;
  t.mock.method(fs,'renameSync',(a:fs.PathLike,b:fs.PathLike)=>{
   if(String(b)!==s.paths.file)return rename(a,b);
   hit=true;if(side==='after')rename(a,b);
   throw Error('interruption at credential rename');
  });
  try{
   const interrupted=await changeClient(cold.f,side==='before'?'provider':'replace-provider','INTERRUPTED');
   assert.notEqual(interrupted.status,200);
   assert.doesNotMatch(interrupted.value.error.message,/saved key is still|nothing joined/i);
  }finally{t.mock.restoreAll();}
  assert.ok(hit);assert.equal(bytes.equals(fs.readFileSync(s.paths.file)),side==='before');
  const retry=await freshCheck(t,cold.f,true);
  await s.login(retry.f,retry.phone);
  assert.equal((await view(retry.f)).provider.state,'configured');
  assert.equal((await changeClient(retry.f,'provider','RETRY')).status,200);
  assert.equal(retry.seen.length,0);
  const again=await freshCheck(t,retry.f,false);await s.login(again.f,again.phone);
  await invite(again.f,'Another person');
 });
}

test('fresh OFF verifies a used key through the real client with a synthetic exchange only',async t=>{
 const s=await settledPhone(t);await s.f.close();
 const {createInvitationProvider}=await import('./p3InvitationProvider.js');
 const phone=await syntheticPhone(s.f),selected=phone.runtime.invitationProvider(),b=selected.binding;
 const old=JSON.parse(fs.readFileSync(s.paths.file,'utf8'));
 const tag='tag:zeroos-phone-'+b.serverId,id=s.cleanupId.split(':')[1],calls:string[]=[];
 const adapter=createInvitationProvider(b,{clientId:old.clientId,clientSecret:old.clientSecret,tag},selected.check,async request=>{
  calls.push(request.method+' '+request.path);
  const reply=(record:unknown)=>({status:200,body:Buffer.from(JSON.stringify(record))});
  if(request.method==='POST')return reply({access_token:'synthetic-access',token_type:'Bearer',expires_in:3600,client_id:old.clientId});
  return reply({id,keyType:'auth',invalid:true,created:new Date(Date.now()-10000).toISOString(),
    expires:new Date(Date.now()+86400000).toISOString(),revoked:new Date(Date.now()-100).toISOString(),
    capabilities:{devices:{create:{reusable:false,ephemeral:false,preauthorized:true,tags:[tag]}}}});
 });
 const fresh=await fixture(t,{base:s.f,tailnet:s.f.tailnet,phone:{...phone,runtime:{...phone.runtime,invitationProvider:()=>adapter}}});
 await changeTools(fresh);
 assert.equal(fresh.effects.length,1);
 assert.deepEqual(calls,['POST /api/v2/oauth/token','GET /api/v2/tailnet/'+b.tailnetId+'/keys/'+id]);
 const again=await verifyJoined(t,s,fresh);await invite(again,'Second user');
});

// bindPrivateAccess installs one process-lifetime owner. Run the deliberately failing owner last.
test('refusal to stop private transport leaves Tailscale policy unchanged',async t=>{
 const f=await fixture(t),before=fs.readFileSync(f.configFile,'utf8');
 const {bindPrivateAccess}=await import('./supervisor.js');
 let stops=0;
 bindPrivateAccess({selected:true,start:async()=>{},running:()=>true,stop:async()=>{stops++;throw Error('synthetic transport would not stop');}});
 const outcome=await connect(f);
 assert.equal(stops,1);
 assert.notEqual(outcome.status,200);
 assert.equal(fs.readFileSync(f.configFile,'utf8'),before);
 assert.equal(fs.existsSync(slot(f)),false);
 assert.deepEqual(f.tailnet.writes().map(({method,path})=>({method,path})),[],'private transport retirement failed before publication');
});
