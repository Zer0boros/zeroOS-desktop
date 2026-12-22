// W64 S2 pinning (A's extra requirements b/c, Infra h04 call shape): real unix socket, real HTTP parser, the product
// composition createPrivateServer(identity,binding,selection.assets,replyProvider) exactly as privateAccess.ts:18 calls it.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import {createHash,generateKeyPairSync} from 'node:crypto';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const {createPrivateServer}=await import('./privateListener.js');
const {PRIVATE_HOST,PRIVATE_ORIGIN}=await import('./privateRequestGuard.js');
const sha=(v:string)=>createHash('sha256').update(v).digest('hex');
const freshKey=()=>{const jwk=generateKeyPairSync('ec',{namedCurve:'prime256v1'}).publicKey.export({format:'jwk'});return Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');};
type Internals={invitationGuesses:Map<string,{count:number}>;invitationGuessTotal:{count:number}};
async function socketServer(t:test.TestContext){
 const f=await registeredAdmissionFixture(t);
 // rb3-r5 ruling 16: the registered-admission fixture already configures management.
 const identity=f.identity,binding=f.binding,selection={assets:{'/':'synthetic','/personal.js':'','/personal.css':''}},replyProvider=undefined;
 assert.equal(createPrivateServer.length,4,'Infra h04 mirrors a 4-parameter createPrivateServer');
 const server=createPrivateServer(identity,binding,selection.assets,replyProvider); // exact privateAccess.ts:18 / Infra h04 call shape
 const dir=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'w64s2-')),sock=path.join(dir,'p.sock');
 await new Promise<void>(r=>server.listen(sock,r));
 t.after(async()=>{await new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());});await fs.rm(dir,{recursive:true,force:true});});
 const internals=()=>identity as unknown as Internals;
 const count=(source:string)=>internals().invitationGuesses.get('source:'+sha(source))?.count??0;
 // Raw HTTP/1.1 bytes so header lines (including duplicates and their case) reach Node's parser exactly as written.
 const post=(clientAddrLines:string[])=>new Promise<number>((resolve,reject)=>{
  const body=JSON.stringify({invitation:'9999-9999',browserKey:freshKey()});
  const head=['POST /enroll/begin HTTP/1.1','Host: '+PRIVATE_HOST,'Origin: '+PRIVATE_ORIGIN,'Content-Type: application/json','X-ZeroOS-Personal: 1','Content-Length: '+Buffer.byteLength(body),'Connection: close',...clientAddrLines];
  const c=net.connect(sock);let out='';c.setEncoding('latin1');c.on('data',d=>{out+=d;});c.on('error',reject);
  c.on('close',()=>{const m=/^HTTP\/1\.1 (\d{3})/.exec(out);m?resolve(Number(m[1])):reject(Error('no status line'));});
  c.end(head.join('\r\n')+'\r\n\r\n'+body);});
 return {post,count,total:()=>internals().invitationGuessTotal.count};
}
test('(b) invalid or comma-list X-ZeroOS-Client-Addr on the private socket goes to proxy-missing (Infra call shape, real parser)',async t=>{
 const {post,count,total}=await socketServer(t);
 const bad=['10.0.0.2,10.0.0.3','10.0.0.2, 10.0.0.3','10.0.0.2 ,10.0.0.3','garbage','unknown','proxy-missing','10.0.0.2:443','[::1]','fe80::1%eth0','010.0.0.2'];
 for(const v of bad)assert.equal(await post(['X-ZeroOS-Client-Addr: '+v]),403,v);
 assert.equal(count('proxy-missing'),8,'all ten land in the one shared bucket: 8 charged, the rest refused at the limit');assert.equal(total(),8,'nothing was charged anywhere else');
 for(const key of ['addr:10.0.0.2','addr:10.0.0.3','unknown','addr:unknown'])assert.equal(count(key),0,key);
 assert.equal(await post(['X-ZeroOS-Client-Addr: 10.0.0.9']),403);assert.equal(count('addr:10.0.0.9'),1,'a valid value is still keyed per address');
});
test('(c) duplicate client-address header lines are refused by the existing guard with 403 and nothing is charged',async t=>{
 const {post,count,total}=await socketServer(t);
 const cases=[['X-ZeroOS-Client-Addr: 10.0.0.2','X-ZeroOS-Client-Addr: 10.0.0.3'],['X-ZeroOS-Client-Addr: 10.0.0.2','x-zeroos-client-addr: 10.0.0.2'],['x-zeroos-client-addr: 10.0.0.2','X-ZEROOS-CLIENT-ADDR: '],['X-ZeroOS-Client-Addr: ','X-ZeroOS-Client-Addr: 10.0.0.3']];
 for(const lines of cases)assert.equal(await post(lines),403,lines.join(' | '));
 assert.equal(total(),0,'guard refused before any guess was charged');
 for(const key of ['addr:10.0.0.2','addr:10.0.0.3','proxy-missing','unknown'])assert.equal(count(key),0,key);
 assert.equal(await post(['X-ZeroOS-Client-Addr: 10.0.0.2']),403);assert.equal(total(),1,'a single line is admitted and charged');assert.equal(count('addr:10.0.0.2'),1);
});
