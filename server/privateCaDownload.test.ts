/** 205 S8-e (docs/architecture-gates/2026-12-07-205-easy-phone-setup.md §9.3, D6): "Save certificate" serves the public
 * root.crt of zeroOS's private CA to the host-local Mac admin only, read through existingPrivateCa (privateTransport.ts),
 * never root.key and never on the private (tailnet) listener. Synthetic roots only: a public bundled root stands in for
 * Caddy's root.crt and a placeholder stands in for root.key (no private key operation, no process, no network). */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,X509Certificate} from 'node:crypto';
import {rootCertificates} from 'node:tls';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {accessFixture,rebindAccess} from './personalAccess.fixture.js';
import {createIdentityRuntime,initializeIdentityStore} from './identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation,readJson} from './identity.fixture.js';
import {createIdentityRouteHandler,isMacAdminIdentityRoute} from './routes/identity.js';
import {withStoppedHostConfiguration} from './supervisor.js';
import {ordinaryOperations} from './ordinaryOperations.js';
import {privateRequestGuard,PRIVATE_HOST,PRIVATE_ORIGIN} from './privateRequestGuard.js';
import {PRIVATE_CA_CERTIFICATE_ENDPOINT} from '../shared/contracts/privateCa.js';

const KEY_PLACEHOLDER='synthetic-root-key-placeholder-never-served';
const PEM=rootCertificates.find(p=>{const c=new X509Certificate(p);return c.ca&&c.checkIssued(c)&&c.verify(c.publicKey)&&Date.now()>Date.parse(c.validFrom)&&Date.now()<Date.parse(c.validTo);})!;

async function fixture(t:test.TestContext){
 const cleanup:(()=>unknown)[]=[],context=Object.create(t) as test.TestContext;context.after=(fn)=>{cleanup.push(fn as ()=>unknown);};
 const f=await accessFixture(context),root=f.root,store=await initializeIdentityStore(path.join(root,'identity'),{remotePreview:true});
 await fs.mkdir(path.join(root,'personal'),{mode:0o700});
 await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]}));
 const meta=path.join(root,'.zeroos-root.json');await fs.writeFile(meta,JSON.stringify({...JSON.parse(await fs.readFile(meta,'utf8')),layoutVersion:2}));
 await fs.writeFile(path.join(f.configurationDirectory,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2}),{mode:0o600});
 const binding=await rebindAccess({...f,access:f.binding.selection.personalAccess});
 const ca=path.join(binding.selection.workspaceParent,'private-ca'),local=path.join(ca,'pki/authorities/local');
 for(const dir of [ca,path.join(ca,'pki'),path.join(ca,'pki/authorities'),local])await fs.mkdir(dir,{mode:0o700});
 await fs.writeFile(path.join(local,'root.crt'),PEM,{mode:0o600});await fs.writeFile(path.join(local,'root.key'),KEY_PLACEHOLDER,{mode:0o600});
 const identity=createIdentityRuntime({reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},directory:path.join(root,'identity'),listenerAudience:'host-local',remotePreview:true,hostEntryAuthority:syntheticHostEntryAuthority,
  nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})}});
 assert.equal(await identity.open(),'ready');const host=await identity.issueHostSession({description:'synthetic S8-e certificate'}),admin=identity.admit(host.token,'admin')!;
 t.after(async()=>{admin.release();await identity.close({timeoutMs:1000});ordinaryOperations.open('off');for(const done of cleanup)await done();});
 return {binding,identity,host,local};
}
async function get(f:Awaited<ReturnType<typeof fixture>>,over:{origin?:string|null;cookie?:string|null;search?:string}={}){
 const headers:Record<string,string>={};const origin=over.origin===undefined?'http://127.0.0.1:8080':over.origin,cookie=over.cookie===undefined?'zeroos_identity='+f.host.token:over.cookie;
 if(origin!==null)headers.origin=origin;if(cookie!==null)headers.cookie=cookie;
 const req=Object.assign(Readable.from([]),{method:'GET',headers}) as unknown as IncomingMessage;
 const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;let status=0,value:Record<string,any>={},raw='';
 await createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration)({req,res,url:new URL(PRIVATE_CA_CERTIFICATE_ENDPOINT+(over.search??''),'http://127.0.0.1:8080'),readJson,sendJson:(_res,s,b)=>{status=s;value=b as Record<string,any>;raw=JSON.stringify(b);}});
 return {status,value,raw};
}

test('serves_root_crt_only_never_root_key',async t=>{
 const f=await fixture(t),r=await get(f);
 assert.equal(r.status,200,r.raw);assert.deepEqual(Object.keys(r.value.data).sort(),['certificate','sha256']);
 assert.equal(r.value.data.certificate,await fs.readFile(path.join(f.local,'root.crt'),'utf8'),'the exact root.crt bytes');
 assert.ok(!r.raw.includes(KEY_PLACEHOLDER),'root.key never leaves the Mac');assert.doesNotMatch(r.raw,/PRIVATE KEY/);
 assert.equal(await fs.readFile(path.join(f.local,'root.key'),'utf8'),KEY_PLACEHOLDER,'read-only: root.key unchanged');
});
test('host_local_admin_ticket_required',async t=>{
 const f=await fixture(t);
 assert.equal(isMacAdminIdentityRoute(PRIVATE_CA_CERTIFICATE_ENDPOINT),true,'a personal session is never admitted to this route');
 for(const [over,status] of [[{cookie:null},401],[{origin:null},403],[{origin:'http://127.0.0.1:5174'},403],[{search:'?file=root.key'},403]] as const){
  const r=await get(f,over);assert.equal(r.status,status,JSON.stringify(over)+' '+r.raw);assert.equal(r.value.data,undefined);assert.ok(!r.raw.includes('BEGIN CERTIFICATE'));
 }
});
test('refuses_when_ca_custody_check_fails',async t=>{
 for(const fault of ['no-key','no-root','loose-dir','linked-root','not-a-certificate'] as const){
  const f=await fixture(t),root=path.join(f.local,'root.crt');
  if(fault==='no-key')await fs.unlink(path.join(f.local,'root.key'));
  if(fault==='no-root')await fs.unlink(root);
  if(fault==='loose-dir')await fs.chmod(f.local,0o777);
  if(fault==='linked-root'){await fs.rename(root,root+'.real');await fs.symlink(root+'.real',root);}
  if(fault==='not-a-certificate')await fs.writeFile(root,'not a certificate');
  const r=await get(f);
  assert.equal(r.status,403,fault+' '+r.raw);assert.equal(r.value.data,undefined);assert.ok(!r.raw.includes('BEGIN CERTIFICATE'),fault);
  assert.match(r.value.error.message,/Turn zeroOS on/,fault+': the refusal says what to do next');
 }
});
test('fingerprint_matches_served_bytes',async t=>{
 const f=await fixture(t),r=await get(f),cert=new X509Certificate(r.value.data.certificate);
 const expected=createHash('sha256').update(cert.raw).digest('hex').toUpperCase().match(/../g)!.join(':');
 assert.equal(r.value.data.sha256,expected);assert.equal(r.value.data.sha256,cert.fingerprint256);
});
test('not_reachable_on_private_listener',()=>{
 const request=(url:string)=>({method:'GET',url,rawHeaders:['Host',PRIVATE_HOST,'Origin',PRIVATE_ORIGIN]});
 for(const url of [PRIVATE_CA_CERTIFICATE_ENDPOINT,'/private-ca-certificate','/private-ca/pki/authorities/local/root.crt'])for(const p3 of [false,true])
  assert.throws(()=>privateRequestGuard(request(url),true,undefined,false,p3),url);
});
