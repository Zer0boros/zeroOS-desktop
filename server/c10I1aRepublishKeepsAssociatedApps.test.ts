// C10-I1a (PLAN 13f017e5 line 151): a same-rpId republish of the Private connection profile keeps the stored associatedApps
// slot (C09 W61 L1), and under C08 the republish never touches the Identity store: same bytes, same schemaVersion, same
// revision. Runs for a store that is not enrolled and for a product-written v5 store enrolled under that same profile.
// TEST ONLY. Loopback, synthetic identities, dummy app ID only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import type {PrivateConnectionProfile,PrivateConnectionView} from '../shared/contracts/privateConnection.js';
import {profileAuthority} from '../shared/contracts/privateConnection.js';
import {createIdentityRouteHandler} from './routes/identity.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {readJson} from './identity.fixture.js';
import {IDENTITY_STORE_FILE} from './identity.js';
import {DUMMY,RP} from './w61Aasa.fixture.js';
import fsSync from 'node:fs';

const endpoint='/identity/private-connection';
const input={version:1,origin:`https://${RP}:8443`,rpId:RP,bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}} as const;
const APPS={webcredentials:[DUMMY,'ZZZZZZZZZ9.local.zeroos.phone']};
type F=Awaited<ReturnType<typeof privateListenerFixture>>;
async function call(f:F,method='GET',body:unknown={},options:{token?:string;origin?:string}={}){
 const req=Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]),{method,headers:{origin:options.origin??'http://127.0.0.1:3000',cookie:`zeroos_identity=${options.token??f.host.token}`}}) as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,unknown>={};
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(endpoint,'http://127.0.0.1:3000'),readJson,sendJson:(_r,s,b)=>{status=s;value=b as Record<string,unknown>;}});return {status,value};
}
const sha=(b:string)=>crypto.createHash('sha256').update(b).digest('hex');
const nativeConfirmation={confirm:async()=>null,confirmEffect:async()=>({valid:()=>true})};

for(const enrolled of [false,true])
 test(`C10-I1a same-rpId republish keeps associatedApps and leaves the Identity store unchanged (${enrolled?'enrolled v5 store':'store not enrolled'})`,async t=>{
  const f=await privateListenerFixture(t,{nativeConfirmation,...(enrolled?{privateAuthority:profileAuthority({...input,storeId:'00000000-0000-4000-8000-000000000000'})}:{})} as never);
  if(enrolled)await f.enroll();
  const configFile=path.join(f.binding.selection.configurationDirectory,'config.json'),storeFile=path.join(f.root,'identity',IDENTITY_STORE_FILE);
  await fs.writeFile(configFile,JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:{...input,storeId:f.identity.snapshot()!.storeId,associatedApps:APPS}}));
  const before=await fs.readFile(storeFile,'utf8'),disk=JSON.parse(before),snap=f.identity.snapshot()!;
  if(enrolled){assert.equal(disk.schemaVersion,5,'the product wrote a v5 store');assert.deepEqual(disk.enrolledAuthority,{origin:input.origin,rpId:RP});}
  const v=(await call(f)).value.data as unknown as PrivateConnectionView;ordinaryOperations.open('off');t.after(()=>ordinaryOperations.open('running'));
  assert.equal('associatedApps' in (v.profile as Record<string,unknown>),false,'the browser view never carries the slot');
  const {storeId:_s,...draft}=v.profile as PrivateConnectionProfile&Record<string,unknown>;
  const r=await call(f,'POST',{profile:draft,expectedRevision:v.revision,configurationSha256:v.configurationSha256});
  assert.equal(r.status,200,JSON.stringify(r.value));assert.equal((r.value.data as {status?:string}).status,'restart-required',JSON.stringify(r.value));
  const saved=JSON.parse(await fs.readFile(configFile,'utf8')).privateConnection;
  assert.equal(saved.rpId,RP);assert.deepEqual(saved.associatedApps,APPS,'same rpId: the stored slot is kept, in order');
  const after=await fs.readFile(storeFile,'utf8');
  assert.equal(sha(after),sha(before),'Identity store bytes unchanged by the republish');
  assert.equal(JSON.parse(after).schemaVersion,disk.schemaVersion,'store schemaVersion unchanged');
  assert.equal(JSON.parse(after).revision,disk.revision,'store revision unchanged');
  assert.equal(f.identity.snapshot()!.revision,snap.revision,'runtime revision unchanged');
  assert.equal(f.identity.latched,null,'the republish does not latch the writer');
 });

const replacement={webcredentials:['NEWTEAM001.local.zeroos.phone']};
async function pendingAssociation(t:import('node:test').TestContext,certificate:PrivateConnectionProfile['certificate']=input.certificate,native=nativeConfirmation){
 const f=await privateListenerFixture(t,{nativeConfirmation:native,privateAuthority:profileAuthority({...input,origin:`https://${RP}`,storeId:'00000000-0000-4000-8000-000000000000'})} as never);
 const configFile=path.join(f.binding.selection.configurationDirectory,'config.json'),storeFile=path.join(f.root,'identity',IDENTITY_STORE_FILE);
 const stored={...input,origin:`https://${RP}`,listenPort:8443,certificate,storeId:f.identity.snapshot()!.storeId,associatedApps:APPS};
 await fs.writeFile(configFile,JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:stored}));
 const v=(await call(f)).value.data as unknown as PrivateConnectionView;
 const directory=path.join(f.binding.selection.workspaceParent,'.zeroos-private-connection',stored.storeId);
 await fs.mkdir(directory,{recursive:true,mode:0o700});
 const file=path.join(directory,'associated-apps-proposal.json');
 const bytes=JSON.stringify({version:1,storeId:stored.storeId,configurationSha256:v.configurationSha256,expectedRevision:v.revision,associatedApps:replacement});
 await fs.writeFile(file,bytes,{mode:0o600,flag:'wx'});
 ordinaryOperations.open('off');t.after(()=>ordinaryOperations.open('running'));
 return {f,configFile,storeFile,stored,v,file,bytes,request:{configurationSha256:v.configurationSha256,expectedRevision:v.revision,associationProposalSha256:sha(bytes)}};
}
for(const provider of ['external-pem','caddy-internal'] as const)test(`host-file association update preserves all other profile/Identity bytes (${provider})`,async t=>{
 let prompts=0,details='';const p=await pendingAssociation(t,provider==='external-pem'?input.certificate:{provider},{confirm:async()=>null,confirmEffect:async(request:unknown)=>{prompts++;details=JSON.stringify(request);return {valid:()=>true};}} as never);
 const beforeIdentity=await fs.readFile(p.storeFile,'utf8');
 const observed=(await call(p.f)).value.data as PrivateConnectionView;
 assert.equal((observed as any).associationProposal?.sha256,sha(p.bytes));
 assert.ok(!JSON.stringify(observed).includes(replacement.webcredentials[0]));assert.ok(!JSON.stringify(observed).includes(DUMMY));
 const result=await call(p.f,'POST',p.request);assert.equal(result.status,200,JSON.stringify(result.value));assert.equal(prompts,1);
 assert.equal((result.value.data as PrivateConnectionView).status,'restart-required');
 const saved=JSON.parse(await fs.readFile(p.configFile,'utf8'));
 assert.deepEqual(saved,{dataRoot:p.f.root,layoutVersion:2,privateConnection:{...p.stored,associatedApps:replacement}});
 assert.equal(await fs.readFile(p.storeFile,'utf8'),beforeIdentity);assert.equal(await fs.readFile(p.file,'utf8'),p.bytes,'proposal is retained, not consumed as authority');
 assert.ok(!JSON.stringify(result.value).includes(replacement.webcredentials[0]));
 assert.throws(()=>p.f.binding.assertRoot(p.f.root),/restart/);
 assert.equal((await call(p.f,'POST',p.request)).status,403,'retired selection cannot replay');
 // Native confirmation sees an exact closed effect, never just an opaque count.
 assert.ok(details.includes(replacement.webcredentials[0]));assert.ok(details.includes(DUMMY));
});
test('association input is host file only; malformed/raw browser/non-host proposals never publish',async t=>{
 let prompts=0;const p=await pendingAssociation(t,input.certificate,{confirm:async()=>null,confirmEffect:async()=>{prompts++;return {valid:()=>true};}});
 const original=await fs.readFile(p.configFile,'utf8'),identity=await fs.readFile(p.storeFile,'utf8');
 for(const request of [{...p.request,associatedApps:replacement},{...p.request,associationProposalSha256:'bad'},{...p.request,configurationSha256:'0'.repeat(64)},{...p.request,expectedRevision:p.v.revision+1}])assert.equal((await call(p.f,'POST',request)).status,403);
 assert.throws(()=>p.f.identity.privateConnectionSetup({...p.f.admin},p.f.binding));
 assert.equal((await call(p.f,'POST',p.request,{token:'not-authority'})).status,401);
 assert.equal((await call(p.f,'POST',p.request,{origin:'http://127.0.0.1:8090'})).status,401);
 assert.equal((await p.f.request('POST',endpoint,p.request,{},true)).status,403);
 for(const bad of [{...replacement,other:true},{webcredentials:['*.local.zeroos.phone']},{webcredentials:[DUMMY,DUMMY]},{webcredentials:[DUMMY,replacement.webcredentials[0]]}]){
  const bytes=JSON.stringify({...JSON.parse(p.bytes),associatedApps:bad});await fs.writeFile(p.file,bytes);
  assert.equal((await call(p.f,'POST',{...p.request,associationProposalSha256:sha(bytes)})).status,403);
 }
 assert.equal(prompts,0);assert.equal(await fs.readFile(p.configFile,'utf8'),original);assert.equal(await fs.readFile(p.storeFile,'utf8'),identity);
});
for(const fault of ['mode','symlink','hardlink','oversize','wrong-store','owner','directory-link'] as const)test(`unsafe host association proposal refuses (${fault})`,async t=>{
 const p=await pendingAssociation(t),before=await fs.readFile(p.configFile,'utf8');
 if(fault==='mode')await fs.chmod(p.file,0o644);
 if(fault==='symlink'){await fs.rename(p.file,p.file+'.kept');await fs.symlink(p.file+'.kept',p.file);}
 if(fault==='hardlink')await fs.link(p.file,p.file+'.alias');
 if(fault==='oversize')await fs.writeFile(p.file,' '.repeat(8193));
 if(fault==='wrong-store')await fs.writeFile(p.file,JSON.stringify({...JSON.parse(p.bytes),storeId:'00000000-0000-4000-8000-000000000000'}));
 if(fault==='owner'){const lstat=fsSync.lstatSync;t.mock.method(fsSync,'lstatSync',((name:any,...args:any[])=>{const s=(lstat as any)(name,...args);if(String(name)===p.file)s.uid+=1;return s;}) as typeof fsSync.lstatSync);}
 if(fault==='directory-link'){const directory=path.dirname(p.file);await fs.rename(directory,directory+'.kept');await fs.symlink(directory+'.kept',directory);}
 const observed=(await call(p.f)).value.data as PrivateConnectionView;assert.equal((observed as any).associationProposal,undefined);
 assert.equal((await call(p.f,'POST',p.request)).status,403);assert.equal(await fs.readFile(p.configFile,'utf8'),before);
});
for(const fault of ['denied','stale-proof','proposal-replaced','config-changed'] as const)test(`association native approval refuses stale/denied publication (${fault})`,async t=>{
 let interfere=async()=>{};const p=await pendingAssociation(t,input.certificate,{confirm:async()=>null,confirmEffect:async()=>{await interfere();return fault==='denied'?null:{valid:()=>fault!=='stale-proof'};}} as never);
 const before=await fs.readFile(p.configFile,'utf8'),identity=await fs.readFile(p.storeFile,'utf8');
 interfere=async()=>{if(fault==='proposal-replaced'){await fs.rename(p.file,p.file+'.kept');await fs.writeFile(p.file,p.bytes,{mode:0o600});}if(fault==='config-changed')await fs.writeFile(p.configFile,before+' ');};
 assert.equal((await call(p.f,'POST',p.request)).status,403);
 assert.equal(await fs.readFile(p.configFile,'utf8'),before+(fault==='config-changed'?' ':''));assert.equal(await fs.readFile(p.storeFile,'utf8'),identity);
});
test('association atomic publication uncertainty never reports success',async t=>{
 const p=await pendingAssociation(t),identity=await fs.readFile(p.storeFile,'utf8'),original=fsSync.fsyncSync;
 const fault=t.mock.method(fsSync,'fsyncSync',(fd:number)=>{if(fsSync.fstatSync(fd).isDirectory())throw Error('synthetic publication sync failure');return original(fd);});
 try{assert.equal((await call(p.f,'POST',p.request)).status,403);}finally{fault.mock.restore();}
 assert.throws(()=>p.f.binding.assertRoot(p.f.root),/restart/);assert.equal(await fs.readFile(p.storeFile,'utf8'),identity);
 assert.deepEqual(JSON.parse(await fs.readFile(p.configFile,'utf8')).privateConnection.associatedApps,replacement);
});
test('association update preserves an enrolled phone, passkey and account records byte-for-byte',async t=>{
 const p=await pendingAssociation(t,{provider:'caddy-internal'});await p.f.enroll();
 const v=(await call(p.f)).value.data as PrivateConnectionView;
 const bytes=JSON.stringify({...JSON.parse(p.bytes),expectedRevision:v.revision});await fs.writeFile(p.file,bytes);
 const before=await fs.readFile(p.storeFile,'utf8');
 assert.equal((await call(p.f,'POST',{configurationSha256:v.configurationSha256,expectedRevision:v.revision,associationProposalSha256:sha(bytes)})).status,200);
 assert.equal(await fs.readFile(p.storeFile,'utf8'),before);
});
test('proposal replacement at the atomic publication frontier refuses without replacing config',async t=>{
 const p=await pendingAssociation(t),before=await fs.readFile(p.configFile,'utf8'),write=fsSync.writeFileSync;
 let changed=false;
 const fault=t.mock.method(fsSync,'writeFileSync',((file:any,data:any,...rest:any[])=>{
  (write as any)(file,data,...rest);
  if(typeof file==='number'&&!changed){changed=true;fsSync.renameSync(p.file,p.file+'.kept');write(p.file,p.bytes,{mode:0o600});}
 }) as typeof fsSync.writeFileSync);
 try{assert.equal((await call(p.f,'POST',p.request)).status,403);}finally{fault.mock.restore();}
 assert.equal(changed,true);assert.equal(await fs.readFile(p.configFile,'utf8'),before);assert.doesNotThrow(()=>p.f.binding.assertRoot(p.f.root));
 assert.deepEqual((await fs.readdir(path.dirname(p.configFile))).filter(n=>n.startsWith('config.json.tmp-')),[]);
});
