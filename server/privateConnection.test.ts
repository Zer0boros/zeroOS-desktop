import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import {createIdentityRouteHandler} from './routes/identity.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {ordinaryOperations} from './ordinaryOperations.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {RequiredRootBinding} from './identitySelection.js';
import {parsePrivateConnection,parseSelectedConfiguration,type PrivateConnectionView} from '../shared/contracts/privateConnection.js';
import {loadPersonalPreview} from './personalPreview.js';
import {readJson} from './identity.fixture.js';
import {previewFixture} from './personalPreview.fixture.js';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection.js';
const endpoint='/identity/private-connection';
const profile={version:1,origin:'https://alpha.test:8443',rpId:'alpha.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
async function call(f:Awaited<ReturnType<typeof privateListenerFixture>>,method='GET',body:unknown={},options:{token?:string;origin?:string}={}){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers:{origin:options.origin??'http://127.0.0.1:3000',cookie:`zeroos_identity=${options.token??f.host.token}`}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,unknown>={};
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(endpoint,'http://127.0.0.1:3000'),readJson,sendJson:(_r,s,b)=>{status=s;value=b as Record<string,unknown>;}});return {status,value};
}
test('Network host endpoint observes explicit absence without inventing an active service',async t=>{
 const f=await privateListenerFixture(t);const result=await call(f);assert.equal(result.status,200);assert.equal((result.value.data as {profile:unknown}).profile,null);
});
test('existing required config reader preserves a closed prospective profile',async t=>{
 const f=await privateListenerFixture(t),file=path.join(f.binding.selection.configurationDirectory,'config.json');const raw=JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:{...profile,storeId:f.identity.snapshot()!.storeId}});await fs.writeFile(file,raw);
 assert.doesNotThrow(()=>f.binding.assertConfigurationFile(file,raw));
});
const view=async(f:Awaited<ReturnType<typeof privateListenerFixture>>)=>(await call(f)).value.data as unknown as PrivateConnectionView;
const proposal=(v:PrivateConnectionView,p=profile)=>({profile:p,expectedRevision:v.revision,configurationSha256:v.configurationSha256});
test('two roots save independently through actual OFF owner/native/writer and require fresh selection',async t=>{
 let confirmations=0;const f=await privateListenerFixture(t,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>{confirmations++;return {valid:()=>true};}}}),other=await privateListenerFixture(t);
 const before=f.identity.snapshot(),v=await view(f);ordinaryOperations.open('off');
 const result=await call(f,'POST',proposal(v));assert.equal(result.status,200,JSON.stringify(result));assert.equal((result.value.data as PrivateConnectionView).status,'restart-required');assert.equal(confirmations,1);assert.deepEqual(f.identity.snapshot(),before);
 assert.throws(()=>f.binding.assertRoot(f.root),/restart/);assert.equal((await call(f)).status,403);
 const file=path.join(f.binding.selection.configurationDirectory,'config.json'),raw=await fs.readFile(file,'utf8'),fresh=new RequiredRootBinding(f.binding.selection);assert.doesNotThrow(()=>fresh.assertConfigurationFile(file,raw));assert.equal(loadPersonalPreview(fresh),null,'no preview selected: nothing to load');
 // Connection04 (X M-2, formerly vacuous): a preview-selected binding over the same saved bytes threads the stored profile, never the fixed legacy tuple.
 const pkg=(await previewFixture(t)).binding.selection.personalPreview!,selected=new RequiredRootBinding({...f.binding.selection,home:path.join(f.binding.selection.workspaceParent,'not-home'),personalPreview:pkg});
 const loaded=loadPersonalPreview(selected,pkg.release)!;assert.equal(loaded.authority.mode,'stored-profile');assert.equal(loaded.authority.origin,'https://alpha.test:8443');assert.equal(loaded.target.rpId,'alpha.test');assert.notEqual(loaded.target.origin,LEGACY_PRIVATE_ORIGIN);assert.equal(loaded.transport.address,'127.0.0.1');assert.ok(loaded.transport.certificate);
 const second=await view(other);assert.equal(second.profile,null);const b={...profile,origin:'https://beta.test:9443',rpId:'beta.test',bindAddress:'100.64.12.3'};assert.equal((await call(other,'POST',proposal(second,b))).status,200);
 const otherFile=path.join(other.binding.selection.configurationDirectory,'config.json'),swapped={...JSON.parse(await fs.readFile(otherFile,'utf8')),privateConnection:JSON.parse(raw).privateConnection};await fs.writeFile(otherFile,JSON.stringify(swapped));assert.throws(()=>new RequiredRootBinding(other.binding.selection).assertConfigurationFile(otherFile,JSON.stringify(swapped)),/store binding/);
});
test('ordinary, ZER0, copied ticket, stale proposal and busy lifecycle cannot write',async t=>{
 const f=await privateListenerFixture(t),v=await view(f),file=path.join(f.binding.selection.configurationDirectory,'config.json'),before=await fs.readFile(file,'utf8');
 assert.throws(()=>f.identity.privateConnectionSetup({...f.admin},f.binding));
 assert.equal((await call(f,'POST',proposal(v),{token:'not-authority'})).status,401);
 assert.equal((await call(f,'POST',proposal(v),{origin:'http://127.0.0.1:8090'})).status,401);
 assert.equal((await call(f,'POST',proposal(v))).status,403,'ordinary operation admission remains running');ordinaryOperations.open('off');
 assert.equal((await call(f,'POST',{...proposal(v),expectedRevision:v.revision+1})).status,403);
 assert.equal((await call(f,'POST',{...proposal(v),configurationSha256:'0'.repeat(64)})).status,403);
 assert.equal(await fs.readFile(file,'utf8'),before);
});
test('existing enrolled root refuses RP/origin transfer without deleting credentials',async t=>{
 const f=await privateListenerFixture(t);await f.enroll();const v=await view(f),before=f.identity.snapshot();assert.equal((await f.request('POST','/identity/private-connection',proposal(v),{},true)).status,403,'valid Personal authority cannot reach host configuration');ordinaryOperations.open('off');assert.equal((await call(f,'POST',proposal(v))).status,403);assert.deepEqual(f.identity.snapshot(),before);
 const legacy={...profile,origin:'https://zeroos.home.arpa:8443',rpId:'zeroos.home.arpa'};assert.equal((await call(f,'POST',proposal(v,legacy))).status,200);assert.deepEqual(f.identity.snapshot(),before);
});
test('native refusal and drift while awaiting proof never publish',async t=>{
 const f=await privateListenerFixture(t,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>null}}),v=await view(f);ordinaryOperations.open('off');assert.equal((await call(f,'POST',proposal(v))).status,403);assert.equal((await view(f)).profile,null);
 let release!:(p:{valid():boolean})=>void;const gate=new Promise<{valid():boolean}>(r=>release=r);let enter!:()=>void;const entered=new Promise<void>(r=>enter=r);
 const g=await privateListenerFixture(t,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>{enter();return gate;}}}),initial=await view(g);ordinaryOperations.open('off');const pending=call(g,'POST',proposal(initial));t.after(()=>release({valid:()=>false}));await entered;
 const file=path.join(g.binding.selection.configurationDirectory,'config.json'),original=await fs.readFile(file,'utf8');await fs.writeFile(file,original+' ');release({valid:()=>true});assert.equal((await pending).status,403);assert.equal(JSON.parse(await fs.readFile(file,'utf8')).privateConnection,undefined);
});
test('closed canonical profile rejects ambiguous URLs, RP, public binds and escaping certificate references',()=>{
 assert.doesNotThrow(()=>parsePrivateConnection(profile));
 for(const patch of [{origin:'https://alpha.test:8443/'},{origin:'https://user@alpha.test:8443'},{origin:'https://alpha.test:8443#x'},{origin:'https://alpha.test:8443?a=1'},{origin:'https://alpha.test:8443/path'},{origin:'https://ALPHA.test:8443'},{origin:'https://alpha.test:443'},{origin:'https://alpha.test:0'},{origin:'https://alpha.test\n'},{rpId:'test'},{rpId:'*.test'},{rpId:'other.test'},{bindAddress:'0.0.0.0'},{bindAddress:'8.8.8.8'},{bindAddress:'127.1'},{bindAddress:'010.0.0.1'},{certificate:{provider:'external-pem',certificate:'../leaf.pem',privateKey:'key.pem'}},{certificate:{provider:'internal-ca',certificate:'leaf.pem',privateKey:'key.pem'}},{extra:true}])assert.throws(()=>parsePrivateConnection({...profile,...patch}),JSON.stringify(patch));
 assert.throws(()=>parseSelectedConfiguration({dataRoot:'/synthetic',layoutVersion:2,privateConnection:{...profile,storeId:'unbound'}}));
});
test('certificate references remain outside both content/config backups and reject symlink custody',async t=>{
 const f=await privateListenerFixture(t),{privateConnectionCertificatePaths}=await import('./config.js'),p={...profile,storeId:f.identity.snapshot()!.storeId} as import('../shared/contracts/privateConnection.js').PrivateConnectionProfile,paths=privateConnectionCertificatePaths(f.binding,p);
 assert.ok(!paths.directory.startsWith(f.root+'/'));assert.ok(!paths.directory.startsWith(f.binding.selection.configurationDirectory+'/'));assert.equal(paths.privateKey,path.join(paths.directory,'key.pem'));await assert.rejects(fs.stat(paths.directory));
 await fs.symlink(f.root,path.join(f.binding.selection.workspaceParent,'.zeroos-private-connection'));assert.throws(()=>privateConnectionCertificatePaths(f.binding,p),/custody/);
});
test('publication/readback uncertainty is not success and retires the live selection',async t=>{
 const f=await privateListenerFixture(t),v=await view(f),sync=(await import('node:fs')).default,original=sync.fsyncSync;ordinaryOperations.open('off');
 const restore=t.mock.method(sync,'fsyncSync',(fd:number)=>{if(sync.fstatSync(fd).isDirectory())throw Error('synthetic directory sync failure');return original(fd);});
 try{assert.equal((await call(f,'POST',proposal(v))).status,403);}finally{restore.mock.restore();}
 assert.throws(()=>f.binding.assertRoot(f.root),/restart/);const raw=JSON.parse(await fs.readFile(path.join(f.binding.selection.configurationDirectory,'config.json'),'utf8'));assert.equal(raw.privateConnection.origin,profile.origin);assert.equal((await call(f)).status,403);
});
test('approved config retires running private lifecycle resource and never starts it',async t=>{
 const {bindPrivateAccess}=await import('./supervisor.js');let running=true,starts=0;bindPrivateAccess({selected:true,running:()=>running,start:async()=>{starts++;},stop:async()=>{running=false;}});
 const f=await privateListenerFixture(t),v=await view(f);ordinaryOperations.open('off');assert.equal((await call(f,'POST',proposal(v))).status,200);assert.equal(running,false);assert.equal(starts,0);
});
test('prospective save leaves existing Identity close available for process retirement',async t=>{
 const f=await privateListenerFixture(t),v=await view(f);ordinaryOperations.open('off');assert.equal((await call(f,'POST',proposal(v))).status,200);f.admin.release();assert.equal(await f.identity.close({timeoutMs:1000}),'clean');
});
// Connection04 (X M-2: M19/M20/M25). Synthetic white-box seams on the fixture instance only; production code is unchanged.
const temps=async(f:Awaited<ReturnType<typeof privateListenerFixture>>)=>(await fs.readdir(f.binding.selection.configurationDirectory)).filter(n=>n.startsWith('config.json.tmp-'));
async function driftAt(t:import('node:test').TestContext,pick:(calls:{tmp:boolean}[])=>number|null){
 const f=await privateListenerFixture(t),v=await view(f);ordinaryOperations.open('off');
 const identity=f.identity as unknown as {privateConnectionSetup:(...a:unknown[])=>PrivateConnectionView},original=identity.privateConnectionSetup.bind(identity),calls:{tmp:boolean}[]=[];let drift=-1;
 identity.privateConnectionSetup=(...a:unknown[])=>{const view=original(...a);calls.push({tmp:fsSync.readdirSync(f.binding.selection.configurationDirectory).some(n=>n.startsWith('config.json.tmp-'))});return drift>=0&&calls.length-1>=drift?{...view,revision:view.revision+1}:view;};
 const index=pick([]);drift=index??-1;
 const result=await call(f,'POST',proposal(v));return {f,result,calls};
}
test('writer turn and publication frontier each re-read authority: drift at either refuses, writer-turn drift leaves no publication artifact',async t=>{
 const ok=await driftAt(t,()=>null);assert.equal(ok.result.status,200,JSON.stringify(ok.result));
 const n=ok.calls.length;assert.ok(n>=5,'authority reads include staged retirement checks plus writer turn and frontier');assert.equal(ok.calls[n-1].tmp,true,'last authority read is the frontier (temporary written)');assert.equal(ok.calls[n-2].tmp,false,'previous read is the writer turn (nothing written)');
 const writer=await driftAt(t,()=>n-2);assert.equal(writer.result.status,403);assert.equal(writer.calls.length,n-1,'refused at the writer turn, before the frontier read');assert.deepEqual(await temps(writer.f),[],'refused in the writer turn before any temporary');assert.equal(JSON.parse(await fs.readFile(path.join(writer.f.binding.selection.configurationDirectory,'config.json'),'utf8')).privateConnection,undefined);assert.doesNotThrow(()=>writer.f.binding.assertRoot(writer.f.root));
 const frontier=await driftAt(t,()=>n-1);assert.equal(frontier.result.status,403);assert.equal(frontier.calls.length,n);assert.equal(JSON.parse(await fs.readFile(path.join(frontier.f.binding.selection.configurationDirectory,'config.json'),'utf8')).privateConnection,undefined,'frontier drift never publishes');assert.doesNotThrow(()=>frontier.f.binding.assertRoot(frontier.f.root),'not retired: refusal precedes rename');
});
test('publication readback mismatch is not success (X M-2: M25)',async t=>{
 const f=await privateListenerFixture(t),v=await view(f),fsSync=(await import('node:fs')).default,rename=fsSync.renameSync;ordinaryOperations.open('off');
 const restore=t.mock.method(fsSync,'renameSync',(from:string,to:string)=>{rename(from,to);if(to.endsWith('/config.json')){const bytes=fsSync.readFileSync(to,'utf8');fsSync.writeFileSync(to,bytes.replace('alpha.test','alphb.test'));}});
 try{assert.equal((await call(f,'POST',proposal(v))).status,403);}finally{restore.mock.restore();}
 assert.throws(()=>f.binding.assertRoot(f.root),/restart/,'uncertain publication retires the live selection');
});

const ownNode={BackendState:'Running',Self:{ID:'node_alpha',TailscaleIPs:['100.64.10.1','fd7a::1']},CurrentTailnet:{MagicDNSSuffix:'alpha.ts.net'}};
test('explicit route binding amendment preserves enrolled-profile fields through the same native writer',async t=>{
 let confirmed=0;
 const f=await privateListenerFixture(t,{observePrivateRoute:async()=>ownNode,privateAuthority:{mode:'stored-profile',origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',host:'zeroos.home.arpa',port:443},nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>{confirmed++;return {valid:()=>true};}}});
 await f.enroll();confirmed=0;
 const file=path.join(f.binding.selection.configurationDirectory,'config.json');
 const stored={version:1,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:f.identity.snapshot()!.storeId,associatedApps:{webcredentials:['DUMMYTEAM0.local.zeroos.phone']}};
 await fs.writeFile(file,JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:stored}));
 const before=f.identity.snapshot(),v=await view(f),routeBinding={version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'};
 ordinaryOperations.open('off');
 const result=await call(f,'POST',{configurationSha256:v.configurationSha256,expectedRevision:v.revision,routeAction:'select-current'});
 assert.equal(result.status,200,JSON.stringify(result));assert.equal(confirmed,1);
 const saved=JSON.parse(await fs.readFile(file,'utf8')).privateConnection;
 assert.deepEqual(saved,{...stored,version:2,routeBinding});assert.deepEqual(f.identity.snapshot(),before);
 assert.throws(()=>f.binding.assertRoot(f.root),/restart/);
});
test('route-binding profile v2 is closed, loopback-only and old v1 remains valid',()=>{
 const stored={...profile,origin:'https://alpha.test',listenPort:8443,certificate:{provider:'caddy-internal'},storeId:'00000000-0000-4000-8000-000000000000'};
 assert.doesNotThrow(()=>parsePrivateConnection(stored,true));
 const v2={...stored,version:2,routeBinding:{version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'}};
 assert.deepEqual(parsePrivateConnection(v2,true),v2);
 for(const delta of [{routeBinding:undefined},{routeBinding:{...v2.routeBinding,unknown:true}},{routeBinding:{...v2.routeBinding,ipv4:'192.168.1.1'}},{routeBinding:{...v2.routeBinding,tailnetDnsName:'other.invalid'}},{routeBinding:{...v2.routeBinding,nodeId:''}},{bindAddress:'100.64.10.1'},{listenPort:undefined},{version:1}])assert.throws(()=>parsePrivateConnection({...v2,...delta},true));
 assert.throws(()=>parsePrivateConnection(v2),'ordinary host form cannot silently select node binding');
});

test('explicit route removal restores v1 through the same writer without restoring Identity or content',async t=>{
 const f=await privateListenerFixture(t),file=path.join(f.binding.selection.configurationDirectory,'config.json');
 const routeBinding={version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'};
 const stored={...profile,version:2,origin:'https://alpha.test',listenPort:8443,storeId:f.identity.snapshot()!.storeId,routeBinding};
 await fs.writeFile(file,JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:stored}));
 const before=f.identity.snapshot(),v=await view(f);ordinaryOperations.open('off');
 const result=await call(f,'POST',{configurationSha256:v.configurationSha256,expectedRevision:v.revision,routeAction:'remove'});
 assert.equal(result.status,200,JSON.stringify(result));const saved=JSON.parse(await fs.readFile(file,'utf8')).privateConnection;
 const {routeBinding:_removed,...unchanged}=stored;assert.deepEqual(saved,{...unchanged,version:1});assert.deepEqual(f.identity.snapshot(),before);assert.throws(()=>f.binding.assertRoot(f.root),/restart/);
});

test('route amendment and removal retain native denial, stale-proposal and ordinary-session refusal',async t=>{
 for(const routeAction of ['remove','select-current']){
  const f=await privateListenerFixture(t,{observePrivateRoute:async()=>ownNode,nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>null}}),file=path.join(f.binding.selection.configurationDirectory,'config.json');
  const stored={...profile,origin:'https://alpha.test',listenPort:8443,storeId:f.identity.snapshot()!.storeId};
  const bytes=JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:stored});await fs.writeFile(file,bytes);const v=await view(f),proposal={configurationSha256:v.configurationSha256,expectedRevision:v.revision,routeAction};ordinaryOperations.open('off');
  assert.equal((await call(f,'POST',proposal,{token:'foreign'})).status,401);
  assert.equal((await call(f,'POST',{...proposal,configurationSha256:'0'.repeat(64)})).status,403);
  assert.equal((await call(f,'POST',proposal)).status,403);assert.equal(await fs.readFile(file,'utf8'),bytes);assert.doesNotThrow(()=>f.binding.assertRoot(f.root));
 }
});

test('route selection discloses exact new/old tuple and removal; native refusal leaves bytes unchanged',async t=>{
 const old={version:1 as const,nodeId:'node_old',tailnetDnsName:'old.ts.net',ipv4:'100.70.20.2'};
 const details:string[]=[];
 for(const [routeAction,previous] of [['select-current',undefined],['select-current',old],['remove',old]] as const){
  let observations=0;
  const f=await privateListenerFixture(t,{observePrivateRoute:async()=>{observations++;return ownNode;},nativeConfirmation:{confirm:async()=>null,confirmEffect:async request=>{details.push(request.effect.details);return null;}}});
  const file=path.join(f.binding.selection.configurationDirectory,'config.json'),stored={...profile,origin:'https://alpha.test',listenPort:8443,storeId:f.identity.snapshot()!.storeId,...(previous?{version:2,routeBinding:previous}:{})};
  const bytes=JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:stored});await fs.writeFile(file,bytes);const v=await view(f);ordinaryOperations.open('off');
  assert.equal((await call(f,'POST',{configurationSha256:v.configurationSha256,expectedRevision:v.revision,routeAction})).status,403);
  assert.equal(observations,routeAction==='remove'?0:1);assert.equal(await fs.readFile(file,'utf8'),bytes);
 }
 assert.equal(new Set(details).size,3);assert.match(details[0],/Use this computer’s Tailscale connection.*Network: alpha.ts.net. Node: node_alpha. Address: 100.64.10.1/);
 assert.match(details[1],/Replace the saved private route.*Previous network: old.ts.net; node: node_old; address: 100.70.20.2. New network: alpha.ts.net; node: node_alpha; address: 100.64.10.1/);
 assert.match(details[2],/Remove the saved private route.*Network: old.ts.net. Node: node_old. Address: 100.70.20.2/);
});

test('route selection refuses invalid own-node metadata, raw binding, cancellation and post-proof/writer node drift',async t=>{
 for(const scenario of ['invalid','raw','cancel','proof-drift','writer-drift']){
  let observations=0,confirmations=0;const abort=new AbortController();
  const f=await privateListenerFixture(t,{observePrivateRoute:async()=>{observations++;return scenario==='invalid'?{...ownNode,BackendState:'NeedsLogin'}:observations>=(scenario==='proof-drift'?2:scenario==='writer-drift'?3:99)?{...ownNode,Self:{...ownNode.Self,ID:'node_foreign'}}:ownNode;},nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>{confirmations++;if(scenario==='cancel')abort.abort();return {valid:()=>true};}}});
  const file=path.join(f.binding.selection.configurationDirectory,'config.json'),bytes=JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:{...profile,origin:'https://alpha.test',listenPort:8443,storeId:f.identity.snapshot()!.storeId}});await fs.writeFile(file,bytes);const v=await view(f);ordinaryOperations.open('off');
  const request={configurationSha256:v.configurationSha256,expectedRevision:v.revision,...(scenario==='raw'?{routeBinding:{version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'}}:{routeAction:'select-current'})};
  await assert.rejects(withStoppedHostConfiguration(()=>f.identity.configurePrivateConnection(f.admin,f.binding,request,abort.signal)));
  assert.equal(await fs.readFile(file,'utf8'),bytes,scenario);assert.equal(confirmations,scenario==='invalid'||scenario==='raw'?0:1);assert.deepEqual(await temps(f),[]);assert.doesNotThrow(()=>f.binding.assertRoot(f.root));
 }
});

test('own-node status parser ignores peers, rejects ambiguity and fixed observer is bounded and cancellable',async()=>{
 const {parsePrivateRouteStatus,observePrivateRoute}=await import('./privateRouteSelection.js');
 assert.deepEqual(parsePrivateRouteStatus({...ownNode,Peer:{foreign:{TailscaleIPs:['100.90.1.1']}}}),{version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'});
 for(const value of [null,[],{...ownNode,Self:undefined},{...ownNode,CurrentTailnet:undefined},{...ownNode,BackendState:'NeedsLogin'},...['','foreign.bad','Alpha.ts.net'].map(MagicDNSSuffix=>({...ownNode,CurrentTailnet:{MagicDNSSuffix}})),...[[42],['8.8.8.8'],['100.64.10.1','100.64.10.2'],['fd7a::1']].map(TailscaleIPs=>({...ownNode,Self:{...ownNode.Self,TailscaleIPs}}))])assert.throws(()=>parsePrivateRouteStatus(value));
 const c=new AbortController();let calls=0;
 const result=await observePrivateRoute(c.signal,async(file,args,options)=>{calls++;assert.equal(file,'/Applications/Tailscale.app/Contents/MacOS/Tailscale');assert.deepEqual(args,['status','--json']);assert.equal(options.timeout,15000);assert.equal(options.maxBuffer,1024*1024);assert.equal(options.signal,c.signal);assert.equal(options.env.TAILSCALE_BE_CLI,'1');return JSON.stringify(ownNode);});
 assert.deepEqual(result,ownNode);c.abort();await assert.rejects(observePrivateRoute(c.signal,async()=>{calls++;return '{}';}));assert.equal(calls,1);
 await assert.rejects(observePrivateRoute(undefined,async()=>{throw Error('synthetic timeout');}));await assert.rejects(observePrivateRoute(undefined,async()=>'{'));
});

test('Mac service-only change preserves the enrolled profile, route, TLS and app association until restart', async t => {
 for(const [from,to] of [['personal-text-projects','personal-granted-tools-v1'],['personal-granted-tools-v1','personal-text-projects']] as const){
  const prompts:string[]=[];
  const selected={mode:'stored-profile' as const,origin:'https://alpha.test',rpId:'alpha.test',host:'alpha.test',port:443,...(from==='personal-granted-tools-v1'?{personalTools:true as const}:{})};
  const f=await privateListenerFixture(t,{privateAuthority:selected,nativeConfirmation:{confirm:async()=>null,confirmEffect:async b=>{prompts.push(b.effect.details);return {valid:()=>true};}}});
  await f.enroll();prompts.length=0;
  const file=path.join(f.binding.selection.configurationDirectory,'config.json');
  const stored={...profile,version:2,origin:'https://alpha.test',serviceMode:from,listenPort:8443,storeId:f.identity.snapshot()!.storeId,
   routeBinding:{version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'},certificate:{provider:'caddy-internal'},associatedApps:{webcredentials:['TEAMTEST01.local.zeroos.phone']}};
  const bytes=JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:stored});
  await fs.writeFile(file,bytes);const current=await view(f),data=f.identity.snapshot();ordinaryOperations.open('off');
  const request={configurationSha256:current.configurationSha256,expectedRevision:current.revision,serviceMode:to};
  assert.equal((await call(f,'POST',request,{token:'foreign'})).status,401);
  assert.equal((await call(f,'POST',{...request,configurationSha256:'0'.repeat(64)})).status,403);
  assert.equal((await call(f,'POST',{...request,serviceMode:'unknown'})).status,403);
  assert.equal((await call(f,'POST',{...request,routeAction:'remove'})).status,403);
  assert.equal((await call(f,'POST',proposal(current,{...profile,serviceMode:to}))).status,403,'generic edit cannot silently change the mode');
  assert.equal(await fs.readFile(file,'utf8'),bytes);assert.deepEqual(prompts,[]);
  const response=await call(f,'POST',request);assert.equal(response.status,200,JSON.stringify(response.value));
  assert.equal(prompts.length,1);assert.match(prompts[0],/personal tools/i);
  assert.equal((response.value.data as PrivateConnectionView).status,'restart-required');
  const fresh=parseSelectedConfiguration(JSON.parse(await fs.readFile(file,'utf8')));
  assert.deepEqual(fresh.privateConnection,{...stored,serviceMode:to});
  assert.equal(f.identity.privateAuthority.personalTools,selected.personalTools);
  assert.deepEqual(f.identity.snapshot(),data);
  const {profileAuthority,sameAuthority}=await import('../shared/contracts/privateConnection.js');
  const previous=profileAuthority(parseSelectedConfiguration(JSON.parse(bytes)).privateConnection!),next=profileAuthority(fresh.privateConnection!);
  assert.equal(next.personalTools,to==='personal-granted-tools-v1'?true:undefined);
  assert.equal(sameAuthority(previous,next),false);
  const reopened=await privateListenerFixture(t,{privateAuthority:next});
  assert.equal(reopened.identity.privateAuthority.personalTools,next.personalTools);
 }
});

test('declining personal tools leaves the saved mode and account records intact',async t=>{
 let asked=0;const f=await privateListenerFixture(t,{nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>{asked++;return null;}}});
 const file=path.join(f.binding.selection.configurationDirectory,'config.json');
 const stored={...profile,storeId:f.identity.snapshot()!.storeId};
 const bytes=JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:stored});
 await fs.writeFile(file,bytes);const current=await view(f),before=f.identity.snapshot();ordinaryOperations.open('off');
 assert.equal((await call(f,'POST',{configurationSha256:current.configurationSha256,expectedRevision:current.revision,serviceMode:'personal-granted-tools-v1'})).status,403);
 assert.equal(asked,1);assert.equal(await fs.readFile(file,'utf8'),bytes);assert.deepEqual(f.identity.snapshot(),before);
});

test('ordinary edits preserve enabled personal tools and cannot turn it on when creating a profile',async t=>{
 const f=await privateListenerFixture(t),old=await view(f);ordinaryOperations.open('off');
 const tools={...profile,serviceMode:'personal-granted-tools-v1'};
 assert.equal((await call(f,'POST',proposal(old,tools))).status,403);
 const file=path.join(f.binding.selection.configurationDirectory,'config.json'),stored={...tools,storeId:f.identity.snapshot()!.storeId};
 await fs.writeFile(file,JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:stored}));
 const edited={...tools,bindAddress:'192.168.1.9'};
 const saved=await call(f,'POST',proposal(await view(f),edited));
 assert.equal(saved.status,200,JSON.stringify(saved.value));
 assert.deepEqual(parseSelectedConfiguration(JSON.parse(await fs.readFile(file,'utf8'))).privateConnection,{...stored,bindAddress:edited.bindAddress});
});
// 205 S8-a D2b (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §9.1): Home network Set up with no stored profile
// publishes the server-built fixed profile (no Team ID, no associatedApps) plus the observed route in ONE write. The browser
// still sends only {routeAction, expectedRevision, configurationSha256}.
test('select-current with no stored profile publishes the fixed profile plus routeBinding in one write without associatedApps',async t=>{
 const details:string[]=[];
 const f=await privateListenerFixture(t,{observePrivateRoute:async()=>ownNode,nativeConfirmation:{confirm:async()=>null,confirmEffect:async request=>{details.push(request.effect.details);return {valid:()=>true};}}});
 const file=path.join(f.binding.selection.configurationDirectory,'config.json'),before=JSON.parse(await fs.readFile(file,'utf8'));assert.equal(before.privateConnection,undefined);
 const v=await view(f);assert.equal(v.profile,null);ordinaryOperations.open('off');
 const result=await call(f,'POST',{configurationSha256:v.configurationSha256,expectedRevision:v.revision,routeAction:'select-current'});
 assert.equal(result.status,200,JSON.stringify(result));assert.equal(details.length,1,'one native confirmation');
 const storeId=f.identity.snapshot()!.storeId,routeBinding={version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'};
 const saved=JSON.parse(await fs.readFile(file,'utf8'));
 assert.deepEqual(saved,{...before,privateConnection:{version:2,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},routeBinding,storeId}});
 assert.equal(Object.hasOwn(saved.privateConnection,'associatedApps'),false);
 assert.deepEqual((result.value.data as PrivateConnectionView).profile,saved.privateConnection);assert.deepEqual(await temps(f),[]);
 assert.match(details[0],/Use this computer’s Tailscale connection.*Network: alpha.ts.net/);
 assert.throws(()=>f.binding.assertRoot(f.root),/restart/);
});
test('a body carrying any profile field is refused',async t=>{
 const f=await privateListenerFixture(t,{observePrivateRoute:async()=>ownNode,nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>({valid:()=>true})}});
 const file=path.join(f.binding.selection.configurationDirectory,'config.json'),bytes=await fs.readFile(file,'utf8'),v=await view(f);ordinaryOperations.open('off');
 const fixed={version:1,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'}};
 for(const extra of [{profile:fixed},{profile},...Object.entries(fixed).map(([k,value])=>({[k]:value})),{storeId:f.identity.snapshot()!.storeId},{associatedApps:{webcredentials:['DUMMYTEAM0.local.zeroos.phone']}},{routeBinding:{version:1,nodeId:'node_alpha',tailnetDnsName:'alpha.ts.net',ipv4:'100.64.10.1'}}]){
  const r=await call(f,'POST',{configurationSha256:v.configurationSha256,expectedRevision:v.revision,routeAction:'select-current',...extra});
  assert.equal(r.status,403,JSON.stringify(extra));assert.equal(await fs.readFile(file,'utf8'),bytes);
 }
 assert.deepEqual(await temps(f),[]);assert.doesNotThrow(()=>f.binding.assertRoot(f.root));
});
