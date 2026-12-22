/** Disposable real-owner composition for browser/native handoff tests. No listener or live paths. */
import assert from 'node:assert/strict';
import type {TestContext} from 'node:test';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {Readable} from 'node:stream';
import {EventEmitter} from 'node:events';
import type {IncomingMessage,ServerResponse} from 'node:http';
import {privateListenerFixture} from '../privateListener.fixture.js';
import {createIdentityRouteHandler} from '../routes/identity.js';
import {withStoppedHostConfiguration} from '../supervisor.js';
import {dispatchRoutes} from '../routes/dispatch.js';
import {handle as core} from '../routes/core.js';
import {handle as chatRequests} from '../routes/aiRuntime.js';
import {handleStatus} from '../routes/lifecycle.js';
import {guardIdentityHttp} from '../identityHttp.js';
import {admitIdentityRoute} from '../identityAdmission.js';
import {ordinaryOperations} from '../ordinaryOperations.js';
import {readJson,syntheticHostEntryAuthority} from '../identity.fixture.js';
import {SESSION_COOKIE_NAME,validateSessionCredential} from '../requestGuard.js';
import {browserProofMessage} from '../../shared/contracts/identityProof.js';

export async function associationPollingFixture(t:TestContext){
 let confirm!:(proof:{valid():boolean}|null)=>void,entered!:()=>void,postFinished!:()=>void;
 const postSettled=new Promise<void>(resolve=>{postFinished=resolve;});
 const nativeEntered=new Promise<void>(resolve=>{entered=resolve;});
 const nativeResult=new Promise<{valid():boolean}|null>(resolve=>{confirm=resolve;});
 const keys=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=keys.publicKey.export({format:'jwk'});
 const publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(jwk.x!,'base64url'),Buffer.from(jwk.y!,'base64url')]).toString('base64url');
 // Pair only this disposable browser. The separate setup confirmation stays pending until the test decides.
 const f=await privateListenerFixture(t,{
  hostEntryAuthority:{authorize:async input=>input.browserKey===publicKey
   ? {admin:true,approval:'approve-fresh',valid:()=>true}
   : syntheticHostEntryAuthority.authorize(input)},
  nativeConfirmation:{confirm:async()=>null,confirmEffect:async()=>{entered();return nativeResult;}},
 });
 t.after(()=>confirm(null));
 const host=await f.identity.issueHostSession({description:'synthetic browser',browserKey:publicKey});
 const secret='synthetic-launcher-session',cookie=`${SESSION_COOKIE_NAME}=${secret}; zeroos_identity=${host.token}`;
 const configFile=path.join(f.binding.selection.configurationDirectory,'config.json'),identityFile=path.join(f.root,'identity/store.json');
 const profile={version:1,storeId:f.identity.snapshot()!.storeId,origin:'https://alpha.test',rpId:'alpha.test',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},associatedApps:{webcredentials:['OLDTEAM001.local.zeroos.phone']}};
 await fs.writeFile(configFile,JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:profile}));
 const configBefore=await fs.readFile(configFile,'utf8'),identityBefore=await fs.readFile(identityFile,'utf8');
 const directory=path.join(f.binding.selection.workspaceParent,'.zeroos-private-connection',profile.storeId);
 await fs.mkdir(directory,{recursive:true,mode:0o700});
 await fs.writeFile(path.join(directory,'associated-apps-proposal.json'),JSON.stringify({version:1,storeId:profile.storeId,configurationSha256:createHash('sha256').update(configBefore).digest('hex'),expectedRevision:f.identity.snapshot()!.revision,associatedApps:{webcredentials:['NEWTEAM001.local.zeroos.phone']}}),{mode:0o600});
 ordinaryOperations.open('off');
 const identityRoute=createIdentityRouteHandler(f.identity,f.binding,withStoppedHostConfiguration);
 const observations:Array<{path:string;status:number}>=[];
 let posts=0;
 async function request(input:RequestInfo|URL,init?:RequestInit,credentials=true):Promise<Response>{
  const supplied=new Request(input,init),url=new URL(supplied.url),method=supplied.method,body=await supplied.clone().text(),contentType=supplied.headers.get('content-type')??'';
  if(url.pathname==='/session')return Response.json({});
  const proof={sessionId:host.sessionId,at:Date.now(),nonce:randomBytes(16).toString('base64url'),body:createHash('sha256').update(body).digest('hex')};
  const signature=sign('sha256',Buffer.from(browserProofMessage(proof,{method,url:url.href,contentType,filename:''})),{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
  const req=Object.assign(Readable.from(body?[Buffer.from(body)]:[]),{method,headers:{origin:'http://127.0.0.1:8080',...(credentials?{cookie,'x-zeroos-proof':Buffer.from(JSON.stringify({...proof,signature})).toString('base64url')}:{ }),'content-type':contentType,'content-length':String(Buffer.byteLength(body))}}) as IncomingMessage;
  const res=Object.assign(new EventEmitter(),{writableFinished:false,destroyed:false}) as ServerResponse;
  const abort=()=>{res.destroyed=true;res.emit('close');};supplied.signal.addEventListener('abort',abort,{once:true});
  let status=0,value:unknown;
  const sendJson=(_res:ServerResponse,s:number,b:unknown)=>{status=s;value=b;Object.assign(res,{writableFinished:true});};
  try{
   if(url.pathname!=='/health'&&!validateSessionCredential(req.headers,secret).ok)return Response.json({ok:false},{status:401});
   if(!guardIdentityHttp(f.identity,req,url))return Response.json({ok:false},{status:401});
   if(url.pathname.startsWith('/identity/')){
    if(method==='POST')posts++;
    await identityRoute({req,res,url,readJson,sendJson});
   }else{
    const admission=admitIdentityRoute(f.identity,method,url.pathname,credentials?host.token:undefined);
    if(admission.status!==200)return Response.json({ok:false},{status:admission.status});
    try{await dispatchRoutes({req,res,url,sessionSecret:secret,readJson,sendJson,streamUpload:async()=>{throw Error('no upload');}},[core,handleStatus,chatRequests]);}
    finally{admission.ticket?.release();}
   }
   supplied.signal.throwIfAborted();
   observations.push({path:url.pathname,status});
   return Response.json(value,{status});
  }finally{supplied.signal.removeEventListener('abort',abort);if(method==='POST'&&url.pathname==='/identity/private-connection')postFinished();}
 }
 return {fetch:request as typeof fetch,nativeEntered,postSettled,observations,get posts(){return posts;},approve:()=>confirm({valid:()=>true}),deny:()=>confirm(null),
  unauthenticated:(url:string)=>request(url,undefined,false),
  async verifySaved(){const saved=JSON.parse(await fs.readFile(configFile,'utf8'));assert.deepEqual(saved.privateConnection,{...profile,associatedApps:{webcredentials:['NEWTEAM001.local.zeroos.phone']}});assert.equal(await fs.readFile(identityFile,'utf8'),identityBefore);},
  async verifyUnchanged(){assert.equal(await fs.readFile(configFile,'utf8'),configBefore);assert.equal(await fs.readFile(identityFile,'utf8'),identityBefore);}};
}
