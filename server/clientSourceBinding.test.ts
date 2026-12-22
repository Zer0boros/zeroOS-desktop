// Connection07, X W64-S2 review r01 L-1 / I-2 (R-8): the private-socket vs direct decision comes from how the server is
// composed and bound (createPrivateServer on a unix path), read synchronously at request entry; never from per-request socket
// state observed after an await. Probes adapted from X's p06/W64-S2-REVIEW-r01-harness (R2, R3, R8). Real unix socket / real
// loopback TCP listener, real HTTP parser, synthetic Identity only. Grouping only, never authority.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import {createHash,generateKeyPairSync} from 'node:crypto';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {createPrivateServer,createPrivateHandler}=await import('./privateListener.js');
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
const freshKey=()=>{const jwk=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});return Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');};
type Internals={invitationGuesses:Map<string,{count:number}>;invitationGuessTotal:{count:number}};
const assets={'/':'synthetic','/personal.js':'','/personal.css':''};
async function identityLab(t:test.TestContext){
 const f=await registeredAdmissionFixture(t);
 // rb3-r5 ruling 16: the registered-admission fixture already configures management.
 const internals=()=>f.identity as unknown as Internals;
 return {f,authority:f.identity.privateAuthority!,count:(s:string)=>internals().invitationGuesses.get('source:'+sha(s))?.count??0,total:()=>internals().invitationGuessTotal.count};
}
async function lab(t:test.TestContext,mode:'socket'|'tcp'|'socket-explicit-direct'){
 const base=await identityLab(t),{f,authority}=base;
 const server=mode==='socket-explicit-direct'?http.createServer({maxHeaderSize:8192},createPrivateHandler(f.identity,f.binding,assets,undefined,{peer:'direct'})):createPrivateServer(f.identity,f.binding,assets);
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'c07b-')),sock=path.join(dir,'p.sock');
 let target:net.NetConnectOpts;
 if(mode==='tcp'){await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));target={port:(server.address() as net.AddressInfo).port,host:'127.0.0.1'};}
 else{await new Promise<void>(r=>server.listen(sock,r));target={path:sock};}
 t.after(async()=>{await new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());});await fs.rm(dir,{recursive:true,force:true});});
 const raw=(lines:string[],opts:{rst?:boolean}={})=>new Promise<number>((resolve,reject)=>{
  const body=JSON.stringify({invitation:'9999-9999',browserKey:freshKey()});
  const head=['POST /enroll/begin HTTP/1.1','Host: '+authority.host,'Origin: '+authority.origin,'Content-Type: application/json','X-ZeroOS-Personal: 1','Content-Length: '+Buffer.byteLength(body),'Connection: close',...lines];
  const c=net.connect(target);let out='';c.setEncoding('latin1');c.on('data',d=>{out+=d;});
  c.on('error',e=>opts.rst?resolve(0):reject(e));
  c.on('close',()=>{const m=/^HTTP\/1\.1 (\d{3})/.exec(out);m?resolve(Number(m[1])):opts.rst?resolve(0):reject(Error('no status line'));});
  if(opts.rst)c.on('connect',()=>{c.write(head.join('\r\n')+'\r\n\r\n'+body,()=>c.resetAndDestroy());});
  else c.end(head.join('\r\n')+'\r\n\r\n'+body);});
 return {...base,server,raw};
}
/** Synthetic request whose socket address is visible at entry and disappears once the body is consumed (a reset after the body). */
function vanishingRequest(authority:{host:string;origin:string},header:string){
 const raw=JSON.stringify({invitation:'9999-9999',browserKey:freshKey()});
 const headers:Record<string,string>={host:authority.host,origin:authority.origin,'content-type':'application/json','content-length':String(Buffer.byteLength(raw)),'x-zeroos-personal':'1','x-zeroos-client-addr':header};
 let consumed=false;const body=Readable.from([Buffer.from(raw)]);body.once('end',()=>{consumed=true;});
 const socket={get remoteAddress(){return consumed?undefined:'127.0.0.9';}};
 const req=Object.assign(body,{method:'POST',url:'/enroll/begin',headers,rawHeaders:Object.entries(headers).flat(),socket});
 let status=0;let done!:()=>void;const finished=new Promise<void>(r=>{done=r;});
 const res=Object.assign(new EventEmitter(),{writableEnded:false,destroy:()=>{res.emit('close');done();return res;},setHeader:()=>{},writeHead:(s:number)=>{status=s;},end:()=>{res.writableEnded=true;done();}});
 return {req:req as unknown as http.IncomingMessage,res:res as unknown as http.ServerResponse,finished,status:()=>status};
}
test('L-1 / R8 pin: TCP createPrivateServer, request completed then RST: never keyed by the forged header',async t=>{
 const {raw,count,total}=await lab(t,'tcp');
 for(let n=0;n<40&&total()<8;n++)await raw(['X-ZeroOS-Client-Addr: 10.55.0.1'],{rst:true});
 await new Promise(r=>setTimeout(r,200));
 t.diagnostic(`total=${total()} peer=${count('addr:127.0.0.1')} forged=${count('addr:10.55.0.1')} proxy-missing=${count('proxy-missing')}`);
 assert.equal(count('addr:10.55.0.1'),0,'a reset TCP peer must not be keyed by its forged header');
 assert.equal(count('addr:127.0.0.1')+count('proxy-missing'),total(),'every charge went to the real peer or the shared fail-closed bucket');
});
test('L-1 / R2: TCP createPrivateServer (misconfiguration): forged loopback/CGNAT/LAN header values never group; the socket peer wins',async t=>{
 const {raw,count,total}=await lab(t,'tcp');
 for(const v of ['100.64.0.1','127.0.0.2','10.0.0.9','::ffff:100.64.0.1'])assert.equal(await raw(['X-ZeroOS-Client-Addr: '+v,'X-Forwarded-For: '+v]),403);
 assert.equal(count('addr:127.0.0.1'),4);assert.equal(total(),4);
 for(const k of ['addr:100.64.0.1','addr:127.0.0.2','addr:10.0.0.9','proxy-missing'])assert.equal(count(k),0,k);
});
test('L-1: TCP-bound createPrivateServer never trusts the header even when a request reports no socket address (decision from the server binding)',async t=>{
 const {server,count,total,authority}=await lab(t,'tcp');
 const r=vanishingRequest(authority,'10.44.0.1');
 Object.defineProperty(r.req,'socket',{value:{remoteAddress:undefined}});
 server.emit('request',r.req,r.res);await r.finished;
 assert.equal(r.status(),403);assert.equal(total(),1);
 assert.equal(count('addr:10.44.0.1'),0,'TCP binding: header ignored');assert.equal(count('proxy-missing'),1,'fail-closed shared bucket');
});
test('L-1: the socket address is read synchronously at request entry, not after the body await',async t=>{
 const {f,count,total,authority}=await identityLab(t);
 const handler=createPrivateHandler(f.identity,f.binding,assets,undefined,{peer:'private-socket'});
 const r=vanishingRequest(authority,'10.44.0.2');await handler(r.req,r.res);
 assert.equal(r.status(),403);assert.equal(total(),1);
 assert.equal(count('addr:10.44.0.2'),0,'a peer address present at entry is never replaced by the header later');
 assert.equal(count('addr:127.0.0.9'),1);
});
test('L-1 positive control: unix-bound createPrivateServer groups by the Caddy-written header',async t=>{
 const {raw,count,total}=await lab(t,'socket');
 assert.equal(await raw(['X-ZeroOS-Client-Addr: 10.0.0.7']),403);assert.equal(await raw(['X-ZeroOS-Client-Addr: 10.0.0.8']),403);
 assert.equal(count('addr:10.0.0.7'),1);assert.equal(count('addr:10.0.0.8'),1);assert.equal(total(),2);
});
test('I-2 / R-8 pin: an explicit {peer:"direct"} handler on a unix socket ignores the header and fails closed to proxy-missing',async t=>{
 const {raw,count}=await lab(t,'socket-explicit-direct');
 assert.equal(await raw(['X-ZeroOS-Client-Addr: 10.0.0.2']),403);
 assert.equal(count('proxy-missing'),1);assert.equal(count('addr:10.0.0.2'),0);
});
test('L-1 / R-8 pins: the header is read only for composition private-socket AND a binding check that reports true',async t=>{
 const {f,count,authority}=await identityLab(t);
 const unixReq=(h:string)=>{const r=vanishingRequest(authority,h);Object.defineProperty(r.req,'socket',{value:{remoteAddress:undefined}});return r;};
 const cases:[string,Parameters<typeof createPrivateHandler>[4],string][]=[
  ['explicit direct with a true binding check',{peer:'direct',unixBinding:()=>true},'10.33.0.1'],
  ['private-socket without a binding check',{peer:'private-socket'},'10.33.0.2'],
  ['private-socket with a false binding check',{peer:'private-socket',unixBinding:()=>false},'10.33.0.3']];
 for(const [name,options,h] of cases){const r=unixReq(h);await createPrivateHandler(f.identity,f.binding,assets,undefined,options)(r.req,r.res);assert.equal(r.status(),403,name);assert.equal(count('addr:'+h),0,name);}
 assert.equal(count('proxy-missing'),3,'all fail closed to the shared bucket');
 const ok=unixReq('10.33.0.4');await createPrivateHandler(f.identity,f.binding,assets,undefined,{peer:'private-socket',unixBinding:()=>true})(ok.req,ok.res);
 assert.equal(count('addr:10.33.0.4'),1,'positive control');
});
