/**
 * c05t L-1: the stored-profile readiness probe call site (privateTransport.ts, pinned-trust https.get) against real loopback TLS.
 * Synthetic only: certificates are generated per run with openssl into a private temp directory; the only network is 127.0.0.1.
 * Boundary doubles: the pinned transport binary hash and the child spawn (no real child). The https.get spy is a pass-through
 * that only records options and client errors; trust decisions are made by the real TLS stack with the options built at the call site.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import {EventEmitter} from 'node:events';
import {execFileSync} from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import crypto from 'node:crypto';
import childProcess from 'node:child_process';
import {CADDY_MAC_ARM64_SHA256,createPrivateTransport} from './privateTransport.js';
import {profileAuthority} from '../shared/contracts/privateConnection.js';

const RP='alpha.example.test',SENTINEL='c05t-synthetic-transport-binary';
type Pki={dir:string;file:(n:string)=>string};
let pki:Pki|undefined;

/** One synthetic PKI per file run: root -> int -> leaf; sibling leaf (same int, other key); impostors (other CA, self-signed same name). */
async function makePki():Promise<Pki>{
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c05t-pki-'));await fs.chmod(dir,0o700);
 const file=(n:string)=>path.join(dir,n);
 const run=(a:string[])=>execFileSync('openssl',a,{cwd:dir,stdio:'ignore'});
 const key=async(n:string)=>{run(['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-pkeyopt','ec_param_enc:named_curve','-out',n]);await fs.chmod(file(n),0o600);return n;};
 const LEAF=`subjectAltName=DNS:${RP}\nbasicConstraints=critical,CA:FALSE\n`,CA='basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign,cRLSign\n';
 const selfSigned=(n:string,k:string,ext:string,cn:string)=>{run(['req','-x509','-sha256','-new','-key',k,'-out',n,'-days','5','-subj','/CN='+cn,...ext.trim().split('\n').flatMap(e=>['-addext',e])]);};
 const issue=async(n:string,k:string,ext:string,caC:string,caK:string)=>{await fs.writeFile(file(n+'.ext'),ext);run(['req','-new','-sha256','-key',k,'-subj','/CN='+n,'-out',n+'.csr']);run(['x509','-req','-sha256','-in',n+'.csr','-CA',caC,'-CAkey',caK,'-CAcreateserial','-days','3','-out',n,'-extfile',n+'.ext']);};
 await key('root-key.pem');selfSigned('root.pem','root-key.pem',CA,'c05t synthetic root');
 await key('int-key.pem');await issue('int.pem','int-key.pem',CA,'root.pem','root-key.pem');
 await key('leaf-key.pem');await issue('leaf.pem','leaf-key.pem',LEAF,'int.pem','int-key.pem');
 await key('sibling-key.pem');await issue('sibling.pem','sibling-key.pem',LEAF,'int.pem','int-key.pem');
 await key('other-key.pem');selfSigned('other.pem','other-key.pem',CA,'c05t other root');
 await issue('impostor.pem','leaf-key.pem',LEAF,'other.pem','other-key.pem');
 await key('selfsigned-key.pem');selfSigned('selfsigned.pem','selfsigned-key.pem',LEAF,RP);
 const cat=async(n:string,...parts:string[])=>{await fs.writeFile(file(n),(await Promise.all(parts.map(p=>fs.readFile(file(p),'utf8')))).join(''));};
 await cat('leaf-int.pem','leaf.pem','int.pem');await cat('sibling-int.pem','sibling.pem','int.pem');
 return {dir,file};
}
test.before(async()=>{pki=await makePki();});
test.after(async()=>{if(pki)await fs.rm(pki.dir,{recursive:true,force:true});});

/** Owner custody copy of the pinned PEM (cert file + key file in a private directory, as qualifyExternalPem requires). */
async function custody(top:string,certParts:string[]){
 const dir=path.join(top,'pem');await fs.mkdir(dir,{mode:0o700});
 const certificate=path.join(dir,'cert.pem'),privateKey=path.join(dir,'key.pem');
 await fs.writeFile(certificate,(await Promise.all(certParts.map(p=>fs.readFile(pki!.file(p),'utf8')))).join(''),{mode:0o644});
 await fs.writeFile(privateKey,await fs.readFile(pki!.file('leaf-key.pem')),{mode:0o600});
 return {certificate,privateKey};
}

type Probe={options:Record<string,unknown>;error?:string};
/** Starts the real stored-profile transport with a loopback TLS stand-in serving `served` (cert chain, key). */
async function scenario(t:test.TestContext,{pinnedFile,served}:{pinnedFile:string[];served:[cert:string,key:string]}){
 const top=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c05t-probe-'));await fs.chmod(top,0o700);
 const control=path.join(top,'control'),caDirectory=path.join(top,'tls');await fs.mkdir(control,{mode:0o700});await fs.mkdir(caDirectory,{mode:0o700});
 const binary=path.join(top,'transport-binary');await fs.writeFile(binary,SENTINEL);
 const certificate=await custody(top,pinnedFile);
 // Private API server (real http.Server on the owned unix socket); the transport stamps its run id on each request it sees.
 const privateServer=http.createServer((_req,res)=>{res.writeHead(200,{'content-type':'text/plain'});res.end('synthetic');});
 // Loopback TLS stand-in for the transport child: forwards each request it accepts to the private server's handlers.
 const accepted:string[]=[];let connections=0;
 const tlsServer=https.createServer({cert:await fs.readFile(pki!.file(served[0])),key:await fs.readFile(pki!.file(served[1]))},(req,res)=>{accepted.push(req.url??'');privateServer.emit('request',req,res);});
 tlsServer.on('connection',()=>{connections++;});tlsServer.on('tlsClientError',()=>{});
 await new Promise<void>(r=>tlsServer.listen(0,'127.0.0.1',r));
 const port=(tlsServer.address() as {port:number}).port;
 const authority=profileAuthority({version:1,origin:`https://${RP}:${port}`,rpId:RP,bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'cert.pem',privateKey:'key.pem'},storeId:'00000000-0000-4000-8000-000000000000'});
 // Boundary doubles (restored and re-synced after the test).
 const realCreateHash=crypto.createHash;
 const hashMock=t.mock.method(crypto,'createHash',(algorithm:string,...rest:unknown[])=>{
  const real=realCreateHash(algorithm,...(rest as []));
  return new Proxy(real,{get(target,prop){if(prop==='update')return (value:Buffer|string,...more:unknown[])=>Buffer.from(value as Buffer).toString()===SENTINEL?{digest:()=>CADDY_MAC_ARM64_SHA256}:target.update(value as Buffer,...(more as []));const v=Reflect.get(target,prop,target);return typeof v==='function'?v.bind(target):v;}});
 });
 let exitCode:number|null=null,signalCode:string|null=null,spawns=0;
 const child=Object.assign(new EventEmitter(),{pid:4242,kill(signal:string){queueMicrotask(()=>{signalCode=signal;child.emit('exit',null,signal);});return true;}});
 Object.defineProperties(child,{exitCode:{get:()=>exitCode},signalCode:{get:()=>signalCode}});
 const realSpawn=childProcess.spawn;
 const spawnMock=t.mock.method(childProcess,'spawn',(command:string,...rest:unknown[])=>{if(command===binary){spawns++;return child;}return (realSpawn as (...a:unknown[])=>unknown)(command,...rest);});
 const probes:Probe[]=[];const realGet=https.get;
 const getMock=t.mock.method(https,'get',(options:Record<string,unknown>,callback:(r:http.IncomingMessage)=>void)=>{
  const probe:Probe={options};probes.push(probe);const request=realGet(options as https.RequestOptions,callback);
  request.on('error',e=>{probe.error=(e as NodeJS.ErrnoException).code??e.message;});return request;
 });
 syncBuiltinESMExports();
 const resource=createPrivateTransport(privateServer,{address:'127.0.0.1',socket:path.join(control,'api.sock'),caDirectory,authority,certificate,binary});
 t.after(async()=>{
  await resource.stop().catch(()=>{});
  hashMock.mock.restore();spawnMock.mock.restore();getMock.mock.restore();syncBuiltinESMExports();
  tlsServer.closeAllConnections();await new Promise(r=>tlsServer.close(r));
  if(privateServer.listening)await new Promise(r=>privateServer.close(r));
  await fs.rm(top,{recursive:true,force:true});exitCode=null;
 });
 return {resource,probes,accepted,connections:()=>connections,spawns:()=>spawns,port};
}
/** Option shape at the call site: pinned trust spread, never accept-any. */
function assertPinnedOptions(probe:Probe,port:number){
 const o=probe.options;
 assert.equal(o.hostname,'127.0.0.1');assert.equal(o.port,port);assert.equal(o.servername,RP);
 assert.equal(typeof o.checkServerIdentity,'function','pin (checkServerIdentity) must be spread into the probe options');
 assert.equal(o.allowPartialTrustChain,true);
 assert.ok(Array.isArray(o.ca)&&(o.ca as unknown[]).length>=1,'ca is the pinned file chain');
 assert.notEqual(o.rejectUnauthorized,false,'probe must never disable verification');
}
async function until(check:()=>boolean,ms=10000){const end=Date.now()+ms;while(!check()){if(Date.now()>end)throw Error('c05t: condition not reached');await new Promise(r=>setTimeout(r,20));}}
/** Refusal: the probe keeps failing on TLS (client-side verification error), nothing is accepted, start stays pending until stopped. */
async function expectRefused(t:test.TestContext,pinnedFile:string[],served:[string,string],why:RegExp){
 const s=await scenario(t,{pinnedFile,served});
 let settled:'pending'|'resolved'|'rejected'='pending';
 const started=s.resource.start().then(()=>{settled='resolved';},(e:Error)=>{settled='rejected';throw e;});
 await until(()=>s.probes.filter(p=>p.error).length>=2||settled!=='pending');
 assert.equal(settled,'pending','an untrusted certificate must not complete readiness');
 assert.deepEqual(s.accepted,[],'no probe request may be sent over an untrusted connection');
 assert.equal(s.spawns(),1);
 for(const p of s.probes.filter(x=>x.error)){assertPinnedOptions(p,s.port);assert.match(p.error!,why);}
 await s.resource.stop();
 await assert.rejects(started,/cancelled/i);
 assert.equal(settled,'rejected');
}

test('c05t L-1: genuine pinned certificate (leaf+int+root file, server sends leaf+int) completes readiness',async t=>{
 const s=await scenario(t,{pinnedFile:['leaf.pem','int.pem','root.pem'],served:['leaf-int.pem','leaf-key.pem']});
 await s.resource.start();
 assert.equal(s.resource.running(),true);assert.ok(s.accepted.length>=1,'probe reached the stand-in');
 assert.ok(s.probes.length>=1);assertPinnedOptions(s.probes.at(-1)!,s.port);assert.equal(s.probes.at(-1)!.error,undefined);
});
test('c05t L-1: genuine pinned leaf-only file (private CA, partial chain) completes readiness',async t=>{
 const s=await scenario(t,{pinnedFile:['leaf.pem'],served:['leaf-int.pem','leaf-key.pem']});
 await s.resource.start();
 assert.equal(s.resource.running(),true);assertPinnedOptions(s.probes.at(-1)!,s.port);
});
test('c05t L-1: impostor with the same name and key from a different CA is refused',async t=>{
 await expectRefused(t,['leaf.pem','int.pem','root.pem'],['impostor.pem','leaf-key.pem'],/UNABLE|VERIFY|ISSUER|SELF_SIGNED|certificate/i);
});
test('c05t L-1: self-signed impostor with the same name is refused',async t=>{
 await expectRefused(t,['leaf.pem','int.pem','root.pem'],['selfsigned.pem','selfsigned-key.pem'],/SELF_SIGNED|UNABLE|VERIFY|ISSUER|certificate/i);
});
test('c05t L-1: sibling leaf (same CA and name, different key) is refused by the pin',async t=>{
 await expectRefused(t,['leaf.pem','int.pem','root.pem'],['sibling-int.pem','sibling-key.pem'],/Private certificate differs/);
});
test('c05t L-1: sibling leaf is refused with a leaf-only pinned file (its issuer is not in the pinned chain)',async t=>{
 await expectRefused(t,['leaf.pem'],['sibling-int.pem','sibling-key.pem'],/UNABLE|VERIFY|ISSUER|Private certificate differs/);
});
