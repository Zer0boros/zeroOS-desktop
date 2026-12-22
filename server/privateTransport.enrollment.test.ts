/** Opt-in real transport: synthetic Identity only, loopback, no system trust. */
import test from 'node:test';
import type {ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http2 from 'node:http2';
import https from 'node:https';
import {createPrivateServer} from './privateListener.js';
import {createPrivateTransport} from './privateTransport.js';
import {privateListenerFixture} from './privateListener.fixture.js';

test('HTTP2 enrollment without Content-Length reaches Identity; invalid origin and oversize stay refused',{skip:process.env.ZEROOS_PRIVATE_LOOPBACK!=='1'},async t=>{
 const f=await privateListenerFixture(t),top=await fs.mkdtemp('/private/tmp/p4-framing-');
 await fs.mkdir(top+'/control',{mode:0o700});await fs.mkdir(top+'/ca',{mode:0o700});
 const resource=createPrivateTransport(createPrivateServer(f.identity,f.binding,{'/':'synthetic','/personal.js':'','/personal.css':''}),{address:'127.0.0.1',socket:top+'/control/api.sock',caDirectory:top+'/ca',binary:'/private/tmp/zero-p5-caddy/extracted/caddy'});
 t.after(async()=>{await resource.stop();await fs.rm(top,{recursive:true,force:true})});await resource.start();const ca=await fs.readFile(top+'/ca/pki/authorities/local/root.crt');
 // Each successful begin leaves an unfinished enrollment. Use a separate
 // synthetic person per framing case so a prior ceremony cannot block it.
 let serial=0;
 const invitePerson=async()=>{
  const person=await f.identity.provisionRegisteredAccount(f.admin,f.binding,{
   displayName:'Framing '+(++serial), expectedRevision:f.identity.snapshot()!.revision,
  });
  return f.identity.prepareRemoteInvitation(f.admin,undefined,person.id as ContentPrincipal);
 };
 const request=(raw:string,length:boolean,origin='https://zeroos.home.arpa:8443')=>new Promise<{status:number;body:string}>((resolve,reject)=>{
  const client=http2.connect('https://127.0.0.1:8443',{ca,servername:'zeroos.home.arpa'});client.on('error',reject);
  const q=client.request({':method':'POST',':path':'/enroll/begin',':authority':'zeroos.home.arpa:8443',origin,'content-type':'application/json','x-zeroos-personal':'1',...(length?{'content-length':String(Buffer.byteLength(raw))}:{})});let status=0,body='';
  q.on('response',h=>{status=Number(h[':status'])});q.on('data',b=>{body+=b});q.on('error',e=>{client.close();reject(e)});q.on('end',()=>{client.close();resolve({status,body})});q.end(raw);
 });
 for(const length of [false,true]){
  const invite=await invitePerson(),raw=JSON.stringify({invitation:invite.secret,browserKey:f.browserKey});
  assert.equal((await request(raw,length,'https://wrong.invalid')).status,403,'wrong origin cannot consume invitation');
  const result=await request(raw,length);assert.equal(result.status,200,'valid HTTP2 enrollment reaches Identity regardless of explicit length');assert.ok(JSON.parse(result.body).data.challenge);
 }
 const chunkedInvite=await invitePerson();
 const chunked=await new Promise<number>((resolve,reject)=>{
  const q=https.request({hostname:'127.0.0.1',port:8443,servername:'zeroos.home.arpa',ca,path:'/enroll/begin',method:'POST',headers:{Host:'zeroos.home.arpa:8443',Origin:'https://zeroos.home.arpa:8443','Content-Type':'application/json','X-Zeroos-Personal':'1','Transfer-Encoding':'chunked'}},res=>{res.resume();res.on('end',()=>resolve(res.statusCode!))});q.on('error',reject);q.end(JSON.stringify({invitation:chunkedInvite.secret,browserKey:f.browserKey}));
 });
 assert.equal(chunked,403,'HTTP1 explicitly chunked input remains refused');
 const exactInvite=await invitePerson();
 const exact=JSON.stringify({invitation:exactInvite.secret,browserKey:f.browserKey}).padEnd(1048576,' ');
 assert.equal((await request(exact,false)).status,200,'exact 1 MiB valid JSON reaches enrollment');
 const overInvite=await invitePerson(),revision=f.identity.snapshot()!.revision;
 const tooLarge=JSON.stringify({invitation:overInvite.secret,browserKey:f.browserKey}).padEnd(1048578,' ');
 for(const length of [false,true])assert.ok([403,413].includes((await request(tooLarge,length)).status),'layered framing checks reject valid JSON exceeding 1 MiB');
 assert.equal(f.identity.snapshot()!.revision,revision,'oversized body cannot mutate Identity');
});
