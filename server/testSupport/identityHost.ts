/** Disposable Identity composition only. Never imports Supervisor or a real data root. */
import http from 'node:http';
import {once} from 'node:events';
import {PassThrough} from 'node:stream';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes,createHash} from 'node:crypto';
import {createIdentityRuntime,initializeIdentityStore,durableIdentityIO,parseIdentityStore,serializeIdentityStore,type IdentityIO} from '../identity.js';
import {HostEntry} from '../hostEntry.js';
import {createIdentityEntryHandler,isNativeEntryPath,isBrowserEntryPath} from '../routes/identityEntry.js';
import {createIdentityRouteHandler,isIdentityPath} from '../routes/identity.js';
import {guardIdentityHttp,checkIdentityBody,closedIdentityContext} from '../identityHttp.js';
import {admitIdentityRoute,fenceIdentityDelivery} from '../identityAdmission.js';
import {binaryReplyCorsHeaders} from '../binaryReplyHeaders.js';
import {createBrowserLauncherSession} from '../browserLauncherSession.js';
import {validateLocalRequest,validateSessionCredential,browserLauncherCookie,requiresSession,cookieValue,TRUSTED_UI_ORIGIN,trustedFrontendOrigin,identityCookieName,surfaceRouteAllowed} from '../requestGuard.js';
export async function hostFixture(port=0,disabled=false,observeShutdown:()=>{requestId:string;sessionId:string}|null=()=>null,state:'ready'|'uninitialized'|'unreadable'='ready',options:{held?:boolean;now?:()=>number;hostKey?:string;io?:IdentityIO;backupFolder?:Parameters<typeof createIdentityEntryHandler>[4]}={}){
 const dir=await mkdtemp(join(tmpdir(),'run17-host-'));if(!disabled&&state==='ready')await initializeIdentityStore(dir);if(state==='unreadable')await durableIdentityIO.write(dir,'unreadable synthetic store',null); // C08-Q18: through the product writer
 if(options.held){const before=await readFile(join(dir,'store.json'),'utf8'),store=parseIdentityStore(before);store.authRun={generation:1,state:'open',openedAt:new Date().toISOString(),closedAt:null};await durableIdentityIO.write(dir,serializeIdentityStore(store),before);}
 let key=options.hostKey??randomBytes(32).toString('base64url'),launcher=randomBytes(32).toString('base64url');
 let host=new HostEntry({storeId:()=>runtime.snapshot()?.storeId??null,epoch:()=>runtime.hostEntryEpoch(),onLoss:()=>runtime.endHostAdmin(),now:options.now});
 let runtime=createIdentityRuntime({directory:disabled?null:dir,io:options.io,listenerAudience:'host-local',hostEntryAuthority:host,nativeConfirmation:host,reviewTtlMs:120_000,now:options.now,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});await runtime.open();
 const lane=new PassThrough();host.attach(lane);lane.write(JSON.stringify({v:1,key})+'\n');
 const createSession=()=>createBrowserLauncherSession({identityDisabled:()=>runtime.state==='disabled',launcherSecret:launcher,issueCookie:()=>browserLauncherCookie(launcher),now:options.now});
 let session=createSession();
 const createEntry=()=>createIdentityEntryHandler(runtime,host,observeShutdown,undefined,options.backupFolder,()=>browserLauncherCookie(launcher),session.mint);
 let entry=createEntry(),identity=createIdentityRouteHandler(runtime);let origin='';const effects:string[]=[];
 const sendJson=(res:http.ServerResponse,status:number,value:unknown)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','Access-Control-Allow-Origin':res.getHeader('Access-Control-Allow-Origin')??TRUSTED_UI_ORIGIN,'Access-Control-Allow-Credentials':'true','Access-Control-Allow-Headers':'Content-Type,X-Filename,X-Zeroos-Proof','Access-Control-Allow-Methods':'GET,POST,PUT,PATCH,DELETE,OPTIONS'});res.end(JSON.stringify(value));};
 const readJson=async(req:http.IncomingMessage)=>{const chunks:Buffer[]=[];let count=0;for await(const chunk of req){count+=chunk.length;if(count>4096)throw Error('fixture bound');chunks.push(Buffer.from(chunk));}const bytes=Buffer.concat(chunks);checkIdentityBody(req,createHash('sha256').update(bytes).digest('hex'));return bytes.length?JSON.parse(bytes.toString()):{};};
 const server=http.createServer(async(req,res)=>{try{
  const url=new URL(req.url!,origin);if(trustedFrontendOrigin(req.headers.origin))res.setHeader('Access-Control-Allow-Origin',req.headers.origin);if(!validateLocalRequest(req.headers,new URL(origin).host).ok)return sendJson(res,403,{ok:false});
  if(!surfaceRouteAllowed(req.headers.origin,req.method??'',url.pathname))return sendJson(res,403,{ok:false});
  if(req.method==='OPTIONS')return sendJson(res,200,{});
  const ctx={req,res,url,sendJson,readJson};
  if(session.handle(ctx))return;
  if(isNativeEntryPath(url.pathname)||isBrowserEntryPath(url.pathname))return await entry(ctx);
  const closedContext=closedIdentityContext(runtime,req,url);if(closedContext)return sendJson(res,200,closedContext);
  if(requiresSession(url.pathname,req.method!)&&!validateSessionCredential(req.headers,launcher).ok)return sendJson(res,401,{ok:false});
  if(!guardIdentityHttp(runtime,req,url))return sendJson(res,401,{ok:false});
  if(isIdentityPath(url.pathname))return await identity(ctx);
  const admitted=admitIdentityRoute(runtime,req.method!,url.pathname,cookieValue(req.headers.cookie,identityCookieName(req.headers.origin)));if(admitted.status!==200)return sendJson(res,admitted.status,{ok:false});if(admitted.ticket)fenceIdentityDelivery(res,admitted.ticket);
  if(req.method!=='GET'){
   const effect=async()=>{await readJson(req);effects.push(url.pathname);};
   await host.duringLifecycleRequest(req.method,url.pathname,effect);
  }
  if(url.pathname==='/assets/synthetic'){res.writeHead(200,{'Content-Type':'image/png',...binaryReplyCorsHeaders(req,res)});/* same header source as server/routes/assets.ts; adds nothing the real route lacks */res.end(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a5qkAAAAASUVORK5CYII=','base64'));return;}
  sendJson(res,200,{synthetic:true,path:url.pathname});
 }catch{sendJson(res,403,{ok:false});}});
 server.listen(port,'127.0.0.1');await once(server,'listening');origin=`http://127.0.0.1:${(server.address() as import('node:net').AddressInfo).port}`;
 return {origin,readStore:()=>readFile(join(dir,'store.json'),'utf8'),get key(){return key},get launcher(){return launcher},get host(){return host},get runtime(){return runtime},lane,effects,restart:async()=>{await runtime.close({timeoutMs:200});host.close();key=randomBytes(32).toString('base64url');launcher=randomBytes(32).toString('base64url');host=new HostEntry({storeId:()=>runtime.snapshot()?.storeId??null,epoch:()=>runtime.hostEntryEpoch(),onLoss:()=>runtime.endHostAdmin()});runtime=createIdentityRuntime({directory:disabled?null:dir,io:options.io,listenerAudience:'host-local',hostEntryAuthority:host,nativeConfirmation:host,reviewTtlMs:120_000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}}});await runtime.open();const nextLane=new PassThrough();host.attach(nextLane);nextLane.write(JSON.stringify({v:1,key})+'\n');session=createSession();entry=createEntry();identity=createIdentityRouteHandler(runtime);},close:async()=>{host.close();server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));await runtime.close({timeoutMs:500});await rm(dir,{recursive:true,force:true});}};
}
