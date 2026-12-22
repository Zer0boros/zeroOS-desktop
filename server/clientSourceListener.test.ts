// W64 S2: listener-level claim-source keying behind the private unix socket. Synthetic transport, real handler and Identity.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {createHash,generateKeyPairSync} from 'node:crypto';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {createPrivateHandler,createPrivateServer}=await import('./privateListener.js');
const {PRIVATE_HOST,PRIVATE_ORIGIN}=await import('./privateRequestGuard.js');
const {MANAGEMENT_POLICY}=await import('../shared/contracts/personalManagement.js');
const HEADER='x-zeroos-client-addr';
const assets={'/':'synthetic','/personal.js':'','/personal.css':''};
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
// Identity validates browser keys (uncompressed P-256 point); each wrong guess uses a fresh synthetic key so the per-browser limit never masks the source limit.
const freshKey=()=>{const jwk=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});return Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');};
type Internals={invitationGuesses:Map<string,{count:number}>;invitationGuessTotal:{count:number}};
async function setup(t:test.TestContext){
 const f=await registeredAdmissionFixture(t);
 // rb3-r5 ruling 16: the registered-admission fixture already configures management.
 const internals=()=>f.identity as unknown as Internals;
 const count=(source:string)=>internals().invitationGuesses.get('source:'+sha(source))?.count??0;
 const total=()=>internals().invitationGuessTotal.count;
 const invite=async()=>{const row=f.identity.hostUsersView(f.admin,f.binding).people.find(p=>p.id===f.accounts[0].id)!;
  // rb3-r4 (Owner ruling 6, Auditor FA-o): the Owner phone no longer re-invites; the Mac admin issues the invitation.
  const i=(await f.identity.hostManage(f.admin,{action:'invite',targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},f.binding)).invitation!;
  return {code:i.code!,secret:i.secret,claimant:()=>f.client(row.id).browserKey};};
 const socketHandler=createPrivateHandler(f.identity,f.binding,assets,undefined,{peer:'private-socket',unixBinding:()=>true});
 const directHandler=createPrivateHandler(f.identity,f.binding,assets);
 return {f,count,total,invite,socketHandler,directHandler};
}
type Handler=(req:IncomingMessage,res:ServerResponse)=>Promise<void>;
async function begin(handler:Handler,invitation:string,opts:{socket?:{remoteAddress?:string};extra?:Record<string,string>;rawExtra?:string[];browserKey?:string}={}){
 const raw=JSON.stringify({invitation,browserKey:opts.browserKey??freshKey()});
 const headers:Record<string,string>={host:PRIVATE_HOST,origin:PRIVATE_ORIGIN,'content-type':'application/json','content-length':String(Buffer.byteLength(raw)),'x-zeroos-personal':'1',...opts.extra};
 const rawHeaders=[...Object.entries(headers).flat(),...(opts.rawExtra??[])];
 const req=Object.assign(Readable.from([Buffer.from(raw)]),{method:'POST',url:'/enroll/begin',headers,rawHeaders},opts.socket?{socket:opts.socket}:{}) as unknown as IncomingMessage;
 let status=0,text='';const res=Object.assign(new EventEmitter(),{writableEnded:false,destroy:()=>{res.emit('close');return res;},setHeader:()=>{},writeHead:(s:number)=>{status=s;},end:(s:string)=>{text=s;}}) as unknown as ServerResponse;
 await handler(req,res);return {status,text};
}
const UNIX={remoteAddress:undefined};const WRONG='9999-9999';
test('two sources behind the private socket keep separate counters; an exhausted source does not block another',async t=>{
 const {count,total,invite,socketHandler}=await setup(t),inv=await invite();
 for(let n=0;n<8;n++)assert.equal((await begin(socketHandler,WRONG,{socket:UNIX,extra:{[HEADER]:'10.0.0.2'}})).status,403);
 assert.equal(count('addr:10.0.0.2'),8);assert.equal(total(),8);
 assert.equal((await begin(socketHandler,inv.code,{socket:UNIX,extra:{[HEADER]:'10.0.0.2'},browserKey:inv.claimant()})).status,403,'exhausted source refused');
 assert.equal(total(),8,'refused before charging');
 const ok=await begin(socketHandler,inv.code,{socket:UNIX,extra:{[HEADER]:'10.0.0.3'},browserKey:inv.claimant()});assert.equal(ok.status,200,ok.text);
 assert.equal(count('addr:10.0.0.3'),1);assert.equal(total(),9);assert.equal(count('unknown'),0);assert.equal(count('proxy-missing'),0);
});
test('missing or invalid header on the private socket fails closed to the shared proxy-missing bucket (never "unknown")',async t=>{
 const {count,total,socketHandler}=await setup(t);
 const variants:(Record<string,string>|undefined)[]=[undefined,{[HEADER]:''},{[HEADER]:'garbage'},{[HEADER]:'10.0.0.2, 10.0.0.3'},{[HEADER]:'10.0.0.2:443'},{[HEADER]:'x'.repeat(300)},{[HEADER]:'fe80::1%eth0'},{[HEADER]:'proxy-missing'}];
 for(const extra of variants)assert.equal((await begin(socketHandler,WRONG,{socket:UNIX,extra})).status,403);
 assert.equal(count('proxy-missing'),8);assert.equal(total(),8);assert.equal(count('unknown'),0);
 assert.equal((await begin(socketHandler,WRONG,{socket:UNIX,extra:{[HEADER]:'10.0.0.4'}})).status,403);assert.equal(count('addr:10.0.0.4'),1,'a valid header is unaffected by the full proxy-missing bucket');
});
test('header is ignored on TCP peers, for both the direct and the socket-flagged handler',async t=>{
 const {count,socketHandler,directHandler}=await setup(t);
 for(const handler of [socketHandler,directHandler])for(const forged of ['10.0.0.7','10.0.0.8'])assert.equal((await begin(handler,WRONG,{socket:{remoteAddress:'10.9.9.9'},extra:{[HEADER]:forged}})).status,403);
 assert.equal(count('addr:10.9.9.9'),4);assert.equal(count('addr:10.0.0.7'),0);assert.equal(count('addr:10.0.0.8'),0);
 await begin(directHandler,WRONG,{socket:{remoteAddress:'::ffff:10.9.9.9'},extra:{[HEADER]:'10.0.0.7'}});assert.equal(count('addr:10.9.9.9'),5,'IPv4-mapped peer address normalised');
});
test('default handler is not socket-trusting: with no socket address the header is ignored and the bucket is proxy-missing',async t=>{
 const {count,directHandler}=await setup(t);
 await begin(directHandler,WRONG,{extra:{[HEADER]:'10.0.0.7'}});await begin(directHandler,WRONG,{socket:UNIX,extra:{[HEADER]:'10.0.0.8'}});
 assert.equal(count('proxy-missing'),2);assert.equal(count('addr:10.0.0.7'),0);assert.equal(count('addr:10.0.0.8'),0);assert.equal(count('unknown'),0);
});
test('duplicate client-address headers are still refused by the guard (403) before any charge',async t=>{
 const {total,socketHandler}=await setup(t);
 const r=await begin(socketHandler,WRONG,{socket:UNIX,extra:{[HEADER]:'10.0.0.2, 10.0.0.3'},rawExtra:['X-ZeroOS-Client-Addr','10.0.0.3']});
 assert.equal(r.status,403);assert.equal(total(),0,'guard refused before the counter');
});
test('per-source limit stays 8 and the aggregate stays 64 per 5 minutes across 64 distinct sources',async t=>{
 assert.equal(MANAGEMENT_POLICY.sourceGuesses,8);assert.equal(MANAGEMENT_POLICY.browserGuesses,8);assert.equal(MANAGEMENT_POLICY.totalGuesses,64);assert.equal(MANAGEMENT_POLICY.guessWindowMs,5*60_000);
 const {count,total,invite,socketHandler}=await setup(t);
 for(let n=0;n<9;n++)await begin(socketHandler,WRONG,{socket:UNIX,extra:{[HEADER]:'10.1.0.1'}});
 assert.equal(count('addr:10.1.0.1'),8,'9th guess from one source refused');assert.equal(total(),8);
 for(let n=2;n<=57;n++)await begin(socketHandler,WRONG,{socket:UNIX,extra:{[HEADER]:'10.1.0.'+n}});
 assert.equal(total(),64);
 const inv=await invite();
 assert.equal((await begin(socketHandler,inv.code,{socket:UNIX,extra:{[HEADER]:'10.2.0.1'},browserKey:inv.claimant()})).status,403,'aggregate cap holds for a fresh source');
 assert.equal(total(),64);assert.equal(count('addr:10.2.0.1'),0);
 const link=await begin(socketHandler,inv.secret,{socket:UNIX,extra:{[HEADER]:'10.2.0.1'},browserKey:inv.claimant()});assert.equal(link.status,200,'the 43-character link is never charged');
});
test('identity default source is the fail-closed bucket, not "unknown"',async t=>{
 const {f,count}=await setup(t);
 await assert.rejects(f.identity.beginRemoteEnrollment(WRONG,freshKey()));
 assert.equal(count('proxy-missing'),1);assert.equal(count('unknown'),0);
});
test('claim source is never authority: it is only passed to the guess counter and never echoed',async t=>{
 const {invite,socketHandler}=await setup(t),inv=await invite();
 const r=await begin(socketHandler,inv.secret,{socket:UNIX,extra:{[HEADER]:'10.3.0.1'},browserKey:inv.claimant()});assert.equal(r.status,200,r.text);
 assert.equal(r.text.includes('10.3.0.1'),false);assert.equal(r.text.includes('addr:'),false);
 const listener=await fs.readFile(new URL('./privateListener.ts',import.meta.url),'utf8');
 assert.equal(listener.match(/claimSource\(/g)?.length,1,'one call site');
 assert.match(listener,/beginRemoteEnrollment\(string\(body\.invitation\),string\(body\.browserKey\),claimSource\(/);
 assert.equal(listener.includes(HEADER)||listener.includes('CLIENT_ADDR_HEADER'),true);
 assert.equal(/remoteAddress\?\?'unknown'/.test(listener),false);
 const identity=await fs.readFile(new URL('./identity.ts',import.meta.url),'utf8');
 assert.equal(/source='unknown'/.test(identity),false);assert.equal(identity.includes(HEADER),false,'Identity never reads transport headers');
});
test('real unix socket: createPrivateServer trusts the header there; a TCP listener of the same server ignores it',async t=>{
 const {count,f}=await setup(t);
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'w64s2-')),sock=path.join(dir,'p.sock');t.after(()=>fs.rm(dir,{recursive:true,force:true}));
 const post=(target:{socketPath:string}|{host:string;port:number},extra:Record<string,string>={})=>new Promise<number>((resolve,reject)=>{
  const raw=JSON.stringify({invitation:WRONG,browserKey:freshKey()});
  const req=http.request({...target,agent:false,method:'POST',path:'/enroll/begin',headers:{host:PRIVATE_HOST,origin:PRIVATE_ORIGIN,'content-type':'application/json','content-length':String(Buffer.byteLength(raw)),'x-zeroos-personal':'1',...extra}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!));});
  req.on('error',reject);req.end(raw);});
 const unixServer=createPrivateServer(f.identity,f.binding,assets);await new Promise<void>(r=>unixServer.listen(sock,r));
 t.after(()=>new Promise<void>(r=>{unixServer.closeAllConnections();unixServer.close(()=>r());}));
 assert.equal(await post({socketPath:sock},{[HEADER]:'10.0.0.5'}),403);assert.equal(count('addr:10.0.0.5'),1);
 assert.equal(await post({socketPath:sock}),403);assert.equal(count('proxy-missing'),1);
 const tcpServer=createPrivateServer(f.identity,f.binding,assets);await new Promise<void>(r=>tcpServer.listen(0,'127.0.0.1',r));
 t.after(()=>new Promise<void>(r=>{tcpServer.closeAllConnections();tcpServer.close(()=>r());}));
 const port=(tcpServer.address() as {port:number}).port;
 assert.equal(await post({host:'127.0.0.1',port},{[HEADER]:'10.0.0.6'}),403);assert.equal(count('addr:10.0.0.6'),0);assert.equal(count('addr:127.0.0.1'),1);
 assert.equal(count('unknown'),0);
});
