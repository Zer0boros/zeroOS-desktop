/** Synthetic boundary doubles: no listener, child process, credentials or native effects. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {writeFileSync} from 'node:fs';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import type {Server} from 'node:http';
import type {ChildProcess} from 'node:child_process';
import * as crypto from 'node:crypto';
import {rootCertificates} from 'node:tls';
const pin='0d746e47f39d9706883b3633bf419feb25973e6caaa8eabbf5b44421d59e3973';
mock.module('node:crypto',{namedExports:{X509Certificate:crypto.X509Certificate,createPrivateKey:crypto.createPrivateKey,randomUUID:crypto.randomUUID,createHash:(algorithm:string)=>{
 const real=crypto.createHash(algorithm);return {update:(value:Buffer|string)=>value.toString()==='synthetic-pinned-binary'?{digest:()=>pin}:real.update(value)};
}}});
let active:ReturnType<typeof fixture>|undefined;
mock.module('node:child_process',{namedExports:{spawn:()=>{assert.ok(active);active.spawns++;return active.child;}}});
mock.module('node:https',{defaultExport:{get:(_options:unknown,callback:(r:unknown)=>void)=>{
 active?.onProbe?.();active?.probes.push(_options as Record<string,unknown>);
 if(active?.failProbe)throw Error('Synthetic readiness failure');
 const request=new EventEmitter();queueMicrotask(()=>{if(active?.tlsError){request.emit('error',Object.assign(Error(active.tlsError),{code:active.tlsError}));active.crash();return;}callback({statusCode:200,socket:{getPeerCertificate:()=>({fingerprint256:active?.leafFingerprint})},headers:{'x-zeroos-transport':active?.wrongRun?'old-run':active?.headers['X-ZeroOS-Transport']},resume(){}});if(active?.crashOnResponse)active.crash();});return request;
}}});
const {createPrivateTransport}=await import('./privateTransport.js');
function fixture(){
 const headers:Record<string,string>={};let exitCode:number|null=null,signalCode:string|null=null;
 const child=Object.assign(new EventEmitter(),{pid:12345,get exitCode(){return exitCode;},get signalCode(){return signalCode;},kill(signal:string){signals.push(signal);if(signal==='SIGKILL'&&!failKill)queueMicrotask(()=>{signalCode=signal;child.emit('exit',null,signal);});return true;}});
 // Object.assign copies accessors; retain live values explicitly.
 Object.defineProperties(child,{exitCode:{get:()=>exitCode},signalCode:{get:()=>signalCode}});
 const signals:string[]=[];let failKill=false;
 const server=Object.assign(new EventEmitter(),{listening:false,closeIdleConnections(){},closeAllConnections(){},close(callback?:()=>void){server.listening=false;callback?.();},listen(_socket:string,callback:()=>void){writeFileSync(_socket,'synthetic-socket');server.listening=true;callback();}});
 server.on('newListener',(event:string)=>{if(event==='request')queueMicrotask(()=>server.emit('request',{}, {setHeader:(k:string,v:string)=>{headers[k]=v;}}));});
 return {child:child as unknown as ChildProcess,server:server as unknown as Server,headers,signals,spawns:0,leafFingerprint:'synthetic-leaf-A',probes:[] as Record<string,unknown>[],tlsError:'',wrongRun:false,crashOnResponse:false,failProbe:false,onProbe:undefined as (()=>void)|undefined,setFailKill:(v:boolean)=>{failKill=v;},crash:()=>{exitCode=1;child.emit('exit',1,null);}};
}
async function setup(t:test.TestContext,dotted=false){
 const top=await fs.mkdtemp(dotted?'/private/tmp/p4.custody-':'/private/tmp/p4-custody-'),control=path.join(top,'control'),caDirectory=path.join(top,'tls');await fs.mkdir(control,{mode:0o700});await fs.mkdir(caDirectory,{mode:0o700});
 const binary=path.join(top,'binary');await fs.writeFile(binary,'synthetic-pinned-binary');await fs.mkdir(path.join(caDirectory,'pki/authorities/local'),{recursive:true});await fs.writeFile(path.join(caDirectory,'pki/authorities/local/root.crt'),'synthetic-ca');
 active=fixture();const state=active,settings={address:'127.0.0.1',socket:path.join(control,'api.sock'),caDirectory,binary};const resource=createPrivateTransport(state.server,settings);
 t.after(async()=>{state.setFailKill(false);state.crash();await resource.stop().catch(()=>{});await fs.rm(top,{recursive:true,force:true});});return {resource,state,control,settings};
}
test('TERM-resistant owned child is killed and exit verified before cleanup',async t=>{
 const {resource,state,control}=await setup(t);await resource.start();const stopped=resource.stop();assert.equal(resource.running(),true,'live child must remain reported running during retirement');await assert.doesNotReject(stopped,'TERM-resistant child must retire');
 assert.ok(state.signals.includes('SIGKILL'),'TERM resistance requires KILL');assert.equal(resource.running(),false);assert.deepEqual(await fs.readdir(control),[],'owned config and reservation removed after exit');
});
test('unresolved custody refuses a fresh composition even without old socket and config',async t=>{
 const {resource,state,control}=await setup(t);await fs.writeFile(path.join(control,'transport-owner.json'),'old unresolved run');await assert.rejects(resource.start(),/custody|reservation|EEXIST/i);assert.equal(state.spawns,0);assert.equal(await fs.readFile(path.join(control,'transport-owner.json'),'utf8'),'old unresolved run');
});
test('readiness from a different run never starts this child',async t=>{
 const {resource,state}=await setup(t);state.wrongRun=true;const pending=resource.start();setTimeout(()=>state.crash(),100);await assert.rejects(pending,/failed|readiness/i);assert.equal(resource.running(),false);
});
test('unexpected child exit reports failure to its existing owner',async t=>{
 const {resource,state}=await setup(t);let failed=false;assert.equal(typeof resource.onFailure,'function');resource.onFailure!(()=>{failed=true;});await resource.start();state.crash();assert.equal(failed,true);assert.equal(resource.running(),false);
});
test('unverified retirement retains running state and custody and can be retried',async t=>{
 const {resource,state,control}=await setup(t);await resource.start();state.setFailKill(true);
 await assert.rejects(resource.stop(),/retirement unverified/);assert.equal(resource.running(),true);assert.ok((await fs.readdir(control)).includes('transport-owner.json'));
 state.crash();await resource.stop();assert.equal(resource.running(),false);assert.deepEqual(await fs.readdir(control),[]);
});
test('cleanup refuses replaced custody evidence and leaves it untouched',async t=>{
 const {resource,state,control}=await setup(t);await resource.start();const marker=path.join(control,'transport-owner.json');await fs.rename(marker,marker+'.original');await fs.writeFile(marker,'foreign');state.crash();
 await assert.rejects(resource.stop(),/custody changed/);assert.equal(await fs.readFile(marker,'utf8'),'foreign');
});
test('retirement stops socket admission before destroying accepted connections',async t=>{
 const {resource,state}=await setup(t);await resource.start();let closed=false;
 const close=state.server.close.bind(state.server);state.server.close=((callback?:()=>void)=>{closed=true;return close(callback);}) as typeof state.server.close;
 state.server.closeAllConnections=()=>assert.equal(closed,true,'close listener before closing existing connections');
 await resource.stop();
});

test('readiness completion rechecks owned child liveness',async t=>{
 const {resource,state}=await setup(t);state.crashOnResponse=true;await assert.rejects(resource.start(),/failed/);assert.equal(resource.running(),false);
});

test('failed startup retires the owned child and artifacts before returning',async t=>{
 const {resource,state,control}=await setup(t);state.failProbe=true;
 await assert.rejects(resource.start(),/Synthetic readiness failure/);
 assert.equal(resource.running(),false,'failed start must retire child before rejection');
 assert.equal(state.child.signalCode,'SIGKILL','failed start waits for owned child exit');
 assert.deepEqual(await fs.readdir(control),[],'failed start removes its artifacts before rejection');
});
test('Stop preserves the CA directory and its exact bytes',async t=>{
 const {resource,state,settings}=await setup(t);const root=path.join(settings.caDirectory,'pki/authorities/local/root.crt');
 const before=await fs.readFile(root),identity=await fs.stat(settings.caDirectory);await resource.start();state.crash();await resource.stop();
 assert.deepEqual(await fs.readFile(root),before,'CA root bytes survive Stop');
 assert.equal((await fs.stat(settings.caDirectory)).ino,identity.ino,'CA directory survives Stop');
});

test('live child is reported running before readiness completes',async t=>{
 const {resource,state}=await setup(t);let observed=false;state.onProbe=()=>{observed=true;assert.equal(resource.running(),true,'live pre-ready child remains running');};await resource.start();assert.equal(observed,true);
});

test('C13 dotted parent reaches existing resource custody without weakening symlink or mode refusals',async t=>{
 const {resource,state,control,settings}=await setup(t,true);await resource.start();assert.equal(state.spawns,1);const names=await fs.readdir(control),config=names.find(n=>n.startsWith('Caddyfile-'));assert.ok(config);const text=await fs.readFile(path.join(control,config),'utf8');assert.ok(text.includes('root '+settings.caDirectory));assert.ok(text.includes('unix/'+control+'/p-'));state.crash();await resource.stop();assert.deepEqual(await fs.readdir(control),[]);
 const {createPrivateTransport}=await import('./privateTransport.js');await fs.chmod(control,0o755);const unsafe=createPrivateTransport(state.server,settings);await assert.rejects(unsafe.start(),/directory unavailable/);assert.equal(state.spawns,1);await fs.chmod(control,0o700);
 await fs.rename(control,control+'-owned');await fs.symlink(control+'-owned',control);const linked=createPrivateTransport(state.server,settings);await assert.rejects(linked.start(),/directory unavailable/);assert.equal(state.spawns,1);
});

test('RB3 #3 Start creates a missing private-control directory with mode 0700 and still refuses unsafe ones',async t=>{
 const {resource,state,control}=await setup(t,true);await fs.rm(control,{recursive:true,force:true});
 await resource.start();assert.equal(state.spawns,1,'Start proceeds after creating the private directory');
 const st=await fs.lstat(control);assert.equal(st.isDirectory(),true);assert.equal(st.mode&0o777,0o700,'created private directory is owner-only');
 state.crash();await resource.stop();
});
test('X L-2 P2: a missing parent is refused and nothing is created; a missing private-ca/ is created 0700',async t=>{
 const {state,control,settings}=await setup(t,true);const top=path.dirname(control);
 const deep=createPrivateTransport(state.server,{...settings,socket:path.join(top,'missing','control','api.sock')});
 await assert.rejects(deep.start());assert.equal(state.spawns,0,'no child without the private directory');
 assert.equal(await fs.lstat(path.join(top,'missing')).then(()=>true,()=>false),false,'mkdir is never recursive');
 await deep.stop().catch(()=>{});
 await fs.rm(settings.caDirectory,{recursive:true,force:true});
 const ca=createPrivateTransport(state.server,settings);await ca.start().catch(()=>{});
 const st=await fs.lstat(settings.caDirectory);assert.equal(st.isDirectory(),true);assert.equal(st.mode&0o777,0o700,'created private-ca/ is owner-only');
 state.crash();await ca.stop().catch(()=>{});
});

for(const missing of ['directory','root','key','corrupt-root'] as const)test('enrolled internal TLS refuses '+missing+' before any child can regenerate trust',async t=>{
 const {state,settings}=await setup(t),dir=path.join(settings.caDirectory,'pki/authorities/local');
 await fs.writeFile(path.join(dir,'root.key'),'synthetic-private-placeholder',{mode:0o600});
 if(missing==='directory')await fs.rm(settings.caDirectory,{recursive:true});
 if(missing==='root')await fs.unlink(path.join(dir,'root.crt'));
 if(missing==='key')await fs.unlink(path.join(dir,'root.key'));
 const resource=createPrivateTransport(state.server,{...settings,requireExistingCa:true} as Parameters<typeof createPrivateTransport>[1]);
 await assert.rejects(resource.start(),/existing private CA/i);assert.equal(state.spawns,0);assert.equal(state.server.listening,false);
 if(missing==='directory')await assert.rejects(fs.stat(settings.caDirectory),{code:'ENOENT'});
});

test('enrolled internal TLS update/reopen and synthetic leaf replacement retain the exact public root',async t=>{
 const {state,settings}=await setup(t),dir=path.join(settings.caDirectory,'pki/authorities/local');
 // Public bundled CA only, with a dummy key file for metadata custody. No private key operations.
 const pem=rootCertificates.find(p=>{const c=new crypto.X509Certificate(p);return c.ca&&c.checkIssued(c)&&c.verify(c.publicKey)&&Date.now()>Date.parse(c.validFrom)&&Date.now()<Date.parse(c.validTo);});assert.ok(pem);
 await fs.writeFile(path.join(dir,'root.crt'),pem);await fs.writeFile(path.join(dir,'root.key'),'synthetic-private-placeholder',{mode:0o600});
 const before=await fs.readFile(path.join(dir,'root.crt')),ino=(await fs.stat(settings.caDirectory)).ino;
 for(let release=0;release<2;release++){
  if(release)active=fixture();const current=active!;current.leafFingerprint=release?'synthetic-renewed-leaf-B':'synthetic-leaf-A';
  const resource=createPrivateTransport(current.server,{...settings,requireExistingCa:true});
  await resource.start();assert.equal(current.spawns,1);assert.deepEqual(current.probes[0].ca,before);assert.equal(current.probes[0].rejectUnauthorized,undefined,'Node strict TLS default stays enabled');assert.equal(current.probes[0].servername,'zeroos.home.arpa');assert.equal(current.probes[0].checkServerIdentity,undefined,'internal TLS delegates normal host/chain verification, with no leaf pin to break renewal');current.crash();await resource.stop();
  assert.deepEqual(await fs.readFile(path.join(dir,'root.crt')),before);assert.equal((await fs.stat(settings.caDirectory)).ino,ino);
 }
 state.crash();
});

for(const code of ['CERT_HAS_EXPIRED','ERR_TLS_CERT_ALTNAME_INVALID','UNABLE_TO_GET_ISSUER_CERT_LOCALLY'])test('strict TLS failure refuses readiness: '+code,async t=>{
 const {resource,state}=await setup(t);state.tlsError=code;await assert.rejects(resource.start(),/failed/);assert.equal(resource.running(),false);assert.equal(state.probes[0].rejectUnauthorized,undefined);assert.equal(state.probes[0].servername,'zeroos.home.arpa');
});
