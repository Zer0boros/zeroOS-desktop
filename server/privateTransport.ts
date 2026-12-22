import {personalNativePins} from './personalNativeInventory.js';
import {verifyP3Executable} from './p3NativePeer.js';
import {PERSONAL_REPLY_LIMITS} from '../shared/contracts/personalReply.js';
/** Transport resource owned by the existing Supervisor. No environment activation. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID,X509Certificate} from 'node:crypto';
import {spawn,type ChildProcess} from 'node:child_process';
import type {Server} from 'node:http';
import https from 'node:https';
import {isIP} from 'node:net';
import {LEGACY_PRIVATE_AUTHORITY,assertProfileBind,assertProfileListenPort,canonicalHttpsOrigin,type PrivateAuthority} from '../shared/contracts/privateConnection.js';
import {pemPathSafe,profileProbeTrust,qualifyExternalPem,type ExternalPemPaths,type QualifiedPem} from './privateCertificate.js';
export const CADDY_VERSION='2.11.7';
export const CADDY_MAC_ARM64_SHA256='0d746e47f39d9706883b3633bf419feb25973e6caaa8eabbf5b44421d59e3973';
/** authority absent = the explicit legacy preview tuple (internal TLS). A stored profile supplies its authority plus external PEM custody paths. */
/** association (Connection09 W61): the stored profile carries associatedApps. A port profile then gets a second site for the RP
 * host on 443 (same bind, same PEM, same Node socket); a portless profile already is that site. Never legacy, never http. */
/** listenPort: stored profile only, loopback 127.0.0.1 only, portless (443) authority only (assertProfileListenPort). Caddy then
 * listens on address:listenPort (global https_port); site address, Host, SNI and authority stay portless. Absent = 443, unchanged. */
export type PrivateTransportSettings={address:string;personalRelease?:string;socket:string;caDirectory:string;personalReplies?:true;authority?:PrivateAuthority;certificate?:ExternalPemPaths;internalTls?:true;requireExistingCa?:true;association?:true;listenPort?:number};
function checked(settings:PrivateTransportSettings){
 const {address,socket,caDirectory}=settings,authority=settings.authority??LEGACY_PRIVATE_AUTHORITY,profile=authority.mode==='stored-profile';
 const url=canonicalHttpsOrigin(authority.origin);
 if(!url||url.hostname!==authority.rpId||url.host!==authority.host||(url.port===''?443:Number(url.port))!==authority.port||(authority.mode!=='legacy-preview'&&!profile)||(!profile&&(authority.origin!==LEGACY_PRIVATE_AUTHORITY.origin||authority.rpId!==LEGACY_PRIVATE_AUTHORITY.rpId)))throw Error('Private authority invalid.');
 if(isIP(address)===6||/[:[\]]/.test(address))throw Error('IPv6 private bind is not supported.');
 // 100.64/10 is an explicit host-selected bind location only (stored profile); never a wildcard and never authority.
 if(profile){try{assertProfileBind(address)}catch{throw Error('Explicit private bind address required.')}}
 else if(isIP(address)!==4||!/^(127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(address))throw Error('Explicit private bind address required.');
 // RB3-NP: a stored profile has exactly one TLS source; a missing PEM never falls back to internal TLS.
 if(settings.internalTls!==undefined&&(settings.internalTls!==true||!profile))throw Error('Private certificate source invalid.');
 if(profile&&settings.internalTls!==true?!settings.certificate||!pemPathSafe(settings.certificate.certificate)||!pemPathSafe(settings.certificate.privateKey)||settings.certificate.certificate===settings.certificate.privateKey:settings.certificate!==undefined)throw Error('Private certificate source invalid.');
 if(settings.requireExistingCa!==undefined&&(settings.requireExistingCa!==true||settings.certificate!==undefined))throw Error('Existing CA guard requires internal TLS.');
 if(settings.association!==undefined&&(settings.association!==true||!profile))throw Error('Private association requires a stored profile.');
 if(settings.listenPort!==undefined){if(!profile)throw Error('Private listen port requires a stored profile.');assertProfileListenPort(address,settings.listenPort,authority.port);}
 for(const value of [socket,caDirectory])if(!/^\/(?:[a-zA-Z0-9_.-]+\/)*[a-zA-Z0-9_-]+(?:\.sock)?$/.test(value)||path.resolve(value)!==value)throw Error('Private transport path invalid.');
 if(socket.startsWith(caDirectory+'/')||caDirectory.startsWith(path.dirname(socket)+'/')||path.dirname(socket)===caDirectory)throw Error('CA custody must be separate from socket custody.');
}
/** Readiness probe target: dials the socket Caddy actually listens on (bind:listenPort when set, else bind:authority.port);
 * SNI and Host stay the portless authority, exactly what the forwarded client presents. */
export function privateProbeTarget(settings:Pick<PrivateTransportSettings,'address'|'listenPort'>,authority:PrivateAuthority){
 return {hostname:settings.address,port:settings.listenPort??authority.port,servername:authority.rpId,headers:{Host:authority.host}};
}
/** One site body. marker is set only for a port profile with association; it overwrites any client copy (narrowing only). */
const site=(settings:PrivateTransportSettings,host:string,tls:string,marker?:'web'|'association')=>`https://${host} {
 bind ${settings.address}
 ${tls}
 request_body {
  max_size 1048576
 }
 reverse_proxy unix/${settings.socket} {
  request_buffers 1048577
  header_up -X-Forwarded-For
  header_up -X-Forwarded-Host
  header_up -X-Forwarded-Proto
  header_up X-ZeroOS-Client-Addr {remote_host}
${marker?`  header_up X-ZeroOS-Site ${marker}\n`:''} }
}
`;
export function privateCaddyfile(settings:PrivateTransportSettings){checked(settings);const authority=settings.authority??LEGACY_PRIVATE_AUTHORITY,pem=authority.mode==='stored-profile'&&settings.internalTls!==true?settings.certificate!:null;
 const tls=pem?`tls ${pem.certificate} ${pem.privateKey}`:'tls internal',second=settings.association===true&&authority.port!==443;
 if(second&&(authority.host===authority.rpId||authority.host!==`${authority.rpId}:${authority.port}`))throw Error('Private association site collides.');
 return `{
 admin off
 persist_config off
${settings.listenPort!==undefined?` https_port ${settings.listenPort}\n`:''}${pem?' auto_https off\n ocsp_stapling off':' auto_https disable_redirects'}
 skip_install_trust
 grace_period 5s
 storage file_system {
  root ${settings.caDirectory}
 }
 log default {
  output discard
 }
 servers {
  protocols h1 h2
  strict_sni_host on
  max_header_size 8KB
  timeouts {
   read_header 10s
   read_body 15s
   write ${(settings.personalReplies||settings.authority?.personalTools)?PERSONAL_REPLY_LIMITS.proxySeconds:20}s
   idle 5s
  }
 }
}
${site(settings,authority.host,tls,second?'web':undefined)}${second?site(settings,authority.rpId,tls,'association'):''}`;}
export type PrivateTransportFailure='p3-unavailable';
export type PrivateTransportResource={readonly selected?:boolean;start():Promise<void>;stop():Promise<void>;running():boolean;onFailure?(listener:(reason?:PrivateTransportFailure)=>void):void;
 /** M5: phone link state, owned by the child READY frame only. Absent = no phone link in this composition. */
 readiness?():'configured'|'starting'|'ready'|'failed'};
/** RB3 #3: Start creates a missing private-control/ or private-ca/ (one level, mode 0700, never recursive);
 * an existing directory is only checked, never repaired. */
async function privateDirectory(dir:string){const s=await fs.lstat(dir).catch(async(e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT')throw e;await fs.mkdir(dir,{mode:0o700});await fs.chmod(dir,0o700);return fs.lstat(dir);});if(!s.isDirectory()||s.isSymbolicLink()||(s.mode&0o077)!==0||s.uid!==process.getuid?.()||await fs.realpath(dir)!==dir)throw Error('Private transport directory unavailable.');}
/** Enrolled internal TLS may reuse its root, never provision a missing trust directory.
 * Private key bytes remain Caddy-owned; only its custody metadata is read here. */
export async function existingPrivateCa(directory:string):Promise<Buffer>{
 const fail=()=>{throw Error('Existing private CA is unavailable; trust must not be replaced.');};
 try{
  const local=path.join(directory,'pki/authorities/local');
  for(const dir of [directory,path.join(directory,'pki'),path.join(directory,'pki/authorities'),local]){
   const s=await fs.lstat(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.()||(s.mode&0o022)!==0||await fs.realpath(dir)!==dir)fail();
  }
  const root=path.join(local,'root.crt'),key=path.join(local,'root.key');
  for(const file of [root,key]){const s=await fs.lstat(file);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid?.()||s.size===0||s.size>65536||(s.mode&(file===key?0o077:0o022))!==0)fail();}
  const bytes=await fs.readFile(root),cert=new X509Certificate(bytes),now=Date.now();
  if(!cert.ca||!cert.checkIssued(cert)||!cert.verify(cert.publicKey)||now<Date.parse(cert.validFrom)||now>=Date.parse(cert.validTo))fail();
  return bytes;
 }catch{return fail();}
}
/** Caller supplies only the dedicated private Server, never the host API server. */
export function createPrivateTransport(server:Server,settings:PrivateTransportSettings&{binary:string}):PrivateTransportResource {
 checked(settings);const authority=settings.authority??LEGACY_PRIVATE_AUTHORITY;
 let child:ChildProcess|undefined,started=false,stopped=false,spawnFailed=false;
 let starting:Promise<void>|undefined,stopping:Promise<void>|undefined,failureListener:(()=>void)|undefined;
 const parent=path.dirname(settings.socket),runId=randomUUID();
 const socket=path.join(parent,`p-${runId.replaceAll('-','').slice(0,12)}.sock`);
 const config=path.join(parent,`Caddyfile-${runId}`),reservation=path.join(parent,'transport-owner.json');
 const owned=new Map<string,{dev:number;ino:number}>();
 const alive=()=>child!==undefined&&!spawnFailed&&child.exitCode===null&&child.signalCode===null;
 const current=()=>{if(stopped)throw Error('Private transport start cancelled.');};
 const exitKill=()=>{if(alive())child!.kill('SIGKILL');}; // Best effort only: SIGKILL cannot run an exit callback.
 const remember=async(file:string)=>{const stat=await fs.lstat(file);owned.set(file,{dev:stat.dev,ino:stat.ino});};
 const removeOwned=async(file:string)=>{
  const expected=owned.get(file);if(!expected)return;
  const actual=await fs.lstat(file).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return undefined;throw e;});
  if(actual){if(actual.dev!==expected.dev||actual.ino!==expected.ino||actual.isSymbolicLink())throw Error('Private transport custody changed.');await fs.unlink(file);}
  owned.delete(file);
 };
 const writeOwned=async(file:string,text:string)=>{
  const handle=await fs.open(file,'wx',0o600);
  try{const stat=await handle.stat();owned.set(file,{dev:stat.dev,ino:stat.ino});await handle.writeFile(text);await handle.sync();}finally{await handle.close();}
 };
 const waitExit=async(milliseconds:number)=>{
  if(!alive())return true;
  const target=child!;
  return new Promise<boolean>(resolve=>{
   const done=(exited:boolean)=>{clearTimeout(timer);target.off('exit',onExit);resolve(exited);};
   const onExit=()=>done(true),timer=setTimeout(()=>done(!alive()),milliseconds);target.once('exit',onExit);
   if(!alive())done(true);
  });
 };
 const close=async()=>{
  const closed=server.listening?new Promise<void>((resolve,reject)=>server.close(e=>e?reject(e):resolve())):Promise.resolve();
  server.closeIdleConnections();server.closeAllConnections();await closed;
  if(alive()){
   child!.kill('SIGTERM');
   if(!await waitExit(5000)){child!.kill('SIGKILL');if(!await waitExit(2000))throw Error('Private transport retirement unverified.');}
  }
  // Never release custody or report retirement until the owned child has exited.
  child=undefined;started=false;process.off('exit',exitKill);server.off('request',stamp);
  await removeOwned(socket);await removeOwned(config);await removeOwned(reservation);
 };
 const stop=()=>{
  stopped=true;
  if(!stopping)stopping=(async()=>{await starting?.catch(()=>{});await close();})().finally(()=>{stopping=undefined;});
  return stopping;
 };
 const stamp=(_req:unknown,res:{setHeader(name:string,value:string):void})=>res.setHeader('X-ZeroOS-Transport',runId);
 return {selected:true,running:alive,stop,onFailure(listener){failureListener=listener;},
  start(){
   if(started||child||starting||stopped)throw Error('Private transport cannot restart without a fresh supervised composition.');
   starting=(async()=>{
    const retainedCa=settings.requireExistingCa===true?await existingPrivateCa(settings.caDirectory):null;current();
    await privateDirectory(parent);await privateDirectory(settings.caDirectory);current();
    // Source qualification precedes any socket, file or child; there is no HTTP or any-certificate fallback.
    const pem:QualifiedPem|null=authority.mode==='stored-profile'&&settings.internalTls!==true?await qualifyExternalPem(settings.certificate!,authority):null;current();
    const verifyBinary=async()=>{
      if(settings.personalRelease){
        if(settings.binary!==path.join(settings.personalRelease,'.zeroos-runtime/personal-caddy'))throw Error('Private transport path differs.');
        const pins=personalNativePins(settings.personalRelease,process.env.ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256);
        await verifyP3Executable({path:settings.binary,sha256:pins['personal-caddy']});
      }else{
        const binary=await fs.readFile(settings.binary);
        if(createHash('sha256').update(binary).digest('hex')!==CADDY_MAC_ARM64_SHA256)throw Error('Private transport binary differs.');
      }
    };
    await verifyBinary();
    if(Buffer.byteLength(socket)>103)throw Error('Private transport socket path too long.');
    if(await fs.lstat(settings.socket).then(()=>true,(e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return false;throw e;}))throw Error('Private socket is already present.');
    // This is a refusal latch, never authority to signal a PID read from disk.
    current();await writeOwned(reservation,JSON.stringify({version:1,runId,parentPid:process.pid,socket,config}));
    const directory=await fs.open(parent,'r');try{await directory.sync();}finally{await directory.close();}
    try{
     current();await writeOwned(config,privateCaddyfile({...settings,socket}));
     server.prependListener('request',stamp);
     await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(socket,()=>{server.off('error',reject);resolve();});});
     await remember(socket);await fs.chmod(socket,0o600);current();
     if(retainedCa&&!retainedCa.equals(await existingPrivateCa(settings.caDirectory)))throw Error('Existing private CA changed before start.');current();
     if(settings.personalRelease){await verifyBinary();current();}
     child=spawn(settings.binary,['run','--config',config,'--adapter','caddyfile'],{cwd:parent,env:{HOME:parent,XDG_DATA_HOME:settings.caDirectory,XDG_CONFIG_HOME:parent,PATH:'/usr/bin:/bin'},stdio:'ignore'});
     process.once('exit',exitKill);
     let failure:Error|undefined;
     const lost=()=>{const unexpected=started&&!stopped;started=false;if(server.listening)server.close();server.closeAllConnections();if(unexpected)failureListener?.();};
     child.on('error',e=>{failure=e;spawnFailed=child?.pid===undefined;lost();});child.on('exit',lost);
     const until=Date.now()+15000;
     while(Date.now()<until){
      current();if(failure||!alive())throw failure??Error('Private TLS service failed.');
      const trust=pem?Promise.resolve(profileProbeTrust(pem).ca):retainedCa?Promise.resolve(retainedCa):fs.readFile(path.join(settings.caDirectory,'pki/authorities/local/root.crt'));
      const pinned=pem?profileProbeTrust(pem):{};
      const ready=await trust.then(ca=>new Promise<boolean>(resolve=>{
       const request=https.get({...privateProbeTarget(settings,authority),path:'/',ca,agent:false,timeout:500,...pinned},response=>{response.resume();resolve(response.statusCode===200&&response.headers['x-zeroos-transport']===runId);});request.on('error',()=>resolve(false));request.on('timeout',()=>request.destroy());
      }),()=>false);
      if(ready){current();if(failure||!alive())throw failure??Error('Private TLS service failed.');started=true;return;}await new Promise(r=>setTimeout(r,50));
     }throw Error('Private TLS readiness unavailable.');
    }catch(error){await close();throw error;}
   })();return starting;
  },
 };
}
