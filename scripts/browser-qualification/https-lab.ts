/** Connection05 disposable HTTPS lab (opt-in harness only; never product composition or a launcher).
 * Loopback only, task-owned temporary roots, synthetic accounts/credentials/host proof, scripted provider.
 * TLS: the product-rendered Caddyfile served by an explicitly hash-checked Caddy 2.11.7 binary supplied by the operator.
 * Browser trust: a per-process narrow SPKI pin (no system/Keychain/NSS trust, no general certificate bypass). */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import https from 'node:https';
import tls from 'node:tls';
import net from 'node:net';
import {spawn,spawnSync,type ChildProcess} from 'node:child_process';
import {createHash,randomUUID,X509Certificate} from 'node:crypto';
import type {Server} from 'node:http';
import {initializeIdentityStore,createIdentityRuntime,type IdentityRuntime} from '../../server/identity.js';
import {syntheticHostEntryAuthority,syntheticNativeConfirmation} from '../../server/identity.fixture.js';
import {RequiredRootBinding,type RequiredSelection} from '../../server/identitySelection.js';
import {privateConnectionCertificatePaths} from '../../server/config.js';
import {loadPersonalPreview} from '../../server/personalPreview.js';
import {composePrivateAccess} from '../../server/privateAccess.js';
import {createPrivateServer,type PersonalReplyProvider} from '../../server/privateListener.js';
import {privateCaddyfile,type PrivateTransportSettings} from '../../server/privateTransport.js';
import {qualifyExternalPem,profileProbeTrust} from '../../server/privateCertificate.js';
import {checkPersonalChatContext} from '../../server/chatRequests.js';
import {ordinaryOperations} from '../../server/ordinaryOperations.js';
import type {PrivateAuthority} from '../../shared/contracts/privateConnection.js';
export const LINUX_CADDY_2_11_7_SHA256='678ade3bfc088749c81a681adc603333ee0bb023b6a6cfe3c0f58bef8ff854e9';
export const MAC_ARM64_CADDY_2_11_7_SHA256='0d746e47f39d9706883b3633bf419feb25973e6caaa8eabbf5b44421d59e3973';
const sha=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');
export const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
export function latch(){let release!:()=>void;const hold=new Promise<void>(r=>release=r);return {hold,release};}
/** Explicit opt-in. Every input is operator-supplied; nothing is downloaded or installed. */
export async function labGate(){
 if(process.env.ZEROOS_H05_HTTPS_LAB!=='1')return null;
 const tmp=await fs.realpath(os.tmpdir()),evidence=process.env.ZEROOS_H05_EVIDENCE??'',caddy=process.env.ZEROOS_H05_CADDY??'',chrome=process.env.ZEROOS_H05_CHROME??'',port=Number(process.env.ZEROOS_H05_PORT??'18543');
 if(!path.isAbsolute(evidence)||!(evidence.startsWith(tmp+'/')||evidence.startsWith('/private/tmp/')))throw Error('Explicit disposable evidence directory required.');
 if(!path.isAbsolute(caddy)||!path.isAbsolute(chrome))throw Error('Explicit Caddy and Chrome binaries required.');
 const caddySha=sha(await fs.readFile(caddy));if(![LINUX_CADDY_2_11_7_SHA256,MAC_ARM64_CADDY_2_11_7_SHA256].includes(caddySha))throw Error('Caddy binary is not a pinned 2.11.7 build.');
 if(!Number.isInteger(port)||port<1024||port>65000)throw Error('Explicit lab port required.');
 await fs.mkdir(evidence,{recursive:true});return {tmp,evidence,caddy,caddySha,chrome,port};
}
function openssl(cwd:string,args:string[]){const r=spawnSync('openssl',args,{cwd,encoding:'utf8',env:{PATH:'/usr/bin:/bin',HOME:cwd,OPENSSL_CONF:path.join(cwd,'request.cnf')}});if(r.status!==0)throw Error('openssl '+args[0]+' failed: '+r.stderr.slice(0,300));return r.stdout;}
/** Disposable test PKI. Private keys stay in task-owned 0700 directories and are never printed. */
export async function makePki(dir:string,names:{a:string;b:string}){
 await fs.mkdir(dir,{recursive:true,mode:0o700});
 const ext=(name:string,body:string)=>fs.writeFile(path.join(dir,name),body);
 // LibreSSL requires a distinguished-name section even when -subj supplies the test name.
 await ext('request.cnf', '[req]\ndistinguished_name=subject\nprompt=no\n[subject]\nCN=zeroOS disposable test\n');
 const key=(n:string)=>openssl(dir,['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out',n]);
 const ca=(n:string,cn:string)=>{key(n+'.key');openssl(dir,['req','-new','-x509','-key',n+'.key','-out',n+'.pem','-days','3','-subj','/CN='+cn,'-addext','basicConstraints=critical,CA:TRUE,pathlen:0','-addext','keyUsage=critical,keyCertSign,cRLSign']);};
 const leaf=(n:string,host:string,issuer:string)=>{key(n+'.key');openssl(dir,['req','-new','-key',n+'.key','-out',n+'.csr','-subj','/CN='+host]);
  return ext(n+'.ext',`basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature\nextendedKeyUsage=serverAuth\nsubjectAltName=DNS:${host}\n`).then(()=>openssl(dir,['x509','-req','-in',n+'.csr','-CA',issuer+'.pem','-CAkey',issuer+'.key','-CAcreateserial','-out',n+'.pem','-days','2','-extfile',n+'.ext']));};
 ca('ca','zeroOS H05 disposable lab CA');ca('wrong-ca','zeroOS H05 unrelated CA');
 await leaf('leaf-a',names.a,'ca');await leaf('leaf-b',names.b,'ca');await leaf('wrong-a',names.a,'wrong-ca');
 const read=(n:string)=>fs.readFile(path.join(dir,n),'utf8');
 const spki=async(n:string)=>createHash('sha256').update(new X509Certificate(await read(n)).publicKey.export({type:'spki',format:'der'})).digest('base64');
 return {dir,read,ca:await read('ca.pem'),spkiA:await spki('leaf-a.pem'),spkiB:await spki('leaf-b.pem'),spkiWrong:await spki('wrong-a.pem'),fingerprintA:new X509Certificate(await read('leaf-a.pem')).fingerprint256};
}
/** Renewal of leaf-a under the same lab CA: new serial/validity with the same key (sameKey) or with a new key. Returns cert/key file names inside pki.dir. */
export async function renewLeaf(pki:Awaited<ReturnType<typeof makePki>>,host:string,sameKey:boolean){
 const n=sameKey?'renew-same':'renew-newkey';
 if(sameKey)openssl(pki.dir,['req','-new','-key','leaf-a.key','-out',n+'.csr','-subj','/CN='+host]);
 else{openssl(pki.dir,['genpkey','-algorithm','EC','-pkeyopt','ec_paramgen_curve:P-256','-out',n+'.key']);openssl(pki.dir,['req','-new','-key',n+'.key','-out',n+'.csr','-subj','/CN='+host]);}
 openssl(pki.dir,['x509','-req','-in',n+'.csr','-CA','ca.pem','-CAkey','ca.key','-CAcreateserial','-out',n+'.pem','-days','2','-extfile','leaf-a.ext']);
 const pem=await pki.read(n+'.pem');
 return {cert:pem,key:await pki.read(sameKey?'leaf-a.key':n+'.key'),fingerprint256:new X509Certificate(pem).fingerprint256,spki:createHash('sha256').update(new X509Certificate(pem).publicKey.export({type:'spki',format:'der'})).digest('base64')};
}
/** Product custody layout for one profile: 0700 directory, leaf+chain certificate, PKCS#8 key 0600, nlink 1. */
export async function installPem(pki:Awaited<ReturnType<typeof makePki>>,leaf:string,target:{directory:string;certificate:string;privateKey:string}){
 await fs.mkdir(path.dirname(target.directory),{recursive:true,mode:0o700});await fs.mkdir(target.directory,{mode:0o700});await fs.chmod(target.directory,0o700);
 await fs.writeFile(target.certificate,(await pki.read(leaf+'.pem')).trim()+'\n'+pki.ca.trim()+'\n',{mode:0o644,flag:'wx'});
 await fs.writeFile(target.privateKey,await pki.read(leaf+'.key'),{mode:0o600,flag:'wx'});
}
/** Scripted provider; every call is counted so "no automatic resend" is observable. */
export function scriptedProvider(){
 const calls:Array<{n:number;mode:string;outcome:string}>=[];let next:Array<'immediate'|'held'>=[];const gates:Array<()=>void>=[];
 const provider:PersonalReplyProvider=async(signal,context)=>{
  checkPersonalChatContext(context);const n=calls.length+1,mode=next.shift()??'immediate',record={n,mode,outcome:'running'};calls.push(record);
  if(mode==='held')await new Promise<void>((resolve,reject)=>{gates.push(resolve);const abort=()=>reject(Error('Synthetic provider cancelled.'));if(signal.aborted)abort();signal.addEventListener('abort',abort,{once:true});}).catch(e=>{record.outcome='aborted';throw e;});
  if(signal.aborted){record.outcome='aborted';throw Error('Synthetic provider cancelled.');}
  record.outcome='completed';return {ok:true,text:`Synthetic scripted reply ${n}.`,completionReason:'eos'} as never;
 };
 return {provider,calls,script:(...modes:Array<'immediate'|'held'>)=>{next=modes;},releaseAll:()=>{for(const g of gates.splice(0))g();}};
}
type Caddy={child:ChildProcess;config:string;stop():Promise<{code:number|null;signal:string|null}>};
/** Runs the exact product-rendered Caddyfile with the product's child environment shape (no admin, no persisted config). */
/** ready: which HTTP status proves the TLS front is up (B is a foreign endpoint the guard must refuse, so any verified HTTP answer counts there). */
export async function startCaddy(binary:string,settings:PrivateTransportSettings,authority:PrivateAuthority,work:string,ready:(status:number)=>boolean=s=>s===200):Promise<Caddy>{
 const pem=await qualifyExternalPem(settings.certificate!,authority);
 const config=path.join(work,`Caddyfile-${randomUUID()}`);await fs.writeFile(config,privateCaddyfile(settings),{mode:0o600,flag:'wx'});
 const logFd=await fs.open(path.join(work,`caddy-${authority.port}.log`),'a',0o600);
 const child=spawn(binary,['run','--config',config,'--adapter','caddyfile'],{cwd:work,env:{HOME:work,XDG_DATA_HOME:settings.caDirectory,XDG_CONFIG_HOME:work,PATH:'/usr/bin:/bin'},stdio:['ignore',logFd.fd,logFd.fd]});await logFd.close();
 const exited=new Promise<{code:number|null;signal:string|null}>(r=>child.once('exit',(code,signal)=>r({code,signal})));
 const stop=async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const t=await Promise.race([exited,delay(5000).then(()=>null)]);if(!t)child.kill('SIGKILL');}return exited;};
 const until=Date.now()+15000;
 while(Date.now()<until){
  if(child.exitCode!==null)throw Error('Lab Caddy exited.');
  const ok=await new Promise<boolean>(resolve=>{const r=https.get({hostname:settings.address,port:authority.port,servername:authority.rpId,path:'/',headers:{Host:authority.host},agent:false,timeout:500,...profileProbeTrust(pem)},res=>{res.resume();resolve(ready(res.statusCode??0));});r.on('error',()=>resolve(false));r.on('timeout',()=>r.destroy());});
  if(ok)return {child,config,stop};await delay(100);
 }
 await stop();throw Error('Lab Caddy readiness unavailable.');
}
/** Independent (non-browser) TLS verification: chain to the lab CA only, exact hostname, no partial trust. */
export function verifyTls(port:number,servername:string,ca:string,hostHeader:string){
 return new Promise<{authorized:boolean;error:string|null;subjectaltname:string|null;fingerprint256:string|null;protocol:string|null}>(resolve=>{
  const socket=tls.connect({host:'127.0.0.1',port,servername,ca:[ca],rejectUnauthorized:false},()=>{
   const peer=socket.getPeerCertificate(true),identity=socket.authorized?tls.checkServerIdentity(servername,peer):undefined;
   const chain:Array<{subject:string;issuer:string;fingerprint256:string}>=[];for(let c:tls.DetailedPeerCertificate|undefined=peer;c&&chain.length<5;c=c.issuerCertificate===c?undefined:c.issuerCertificate)chain.push({subject:String(c.subject?.CN),issuer:String(c.issuer?.CN),fingerprint256:c.fingerprint256});
   resolve({authorized:socket.authorized&&!identity,error:socket.authorizationError?String(socket.authorizationError):identity?identity.message:null,subjectaltname:peer.subjectaltname??null,fingerprint256:peer.fingerprint256??null,protocol:socket.getProtocol(),chain} as never);socket.end();void hostHeader;
  });socket.on('error',e=>resolve({authorized:false,error:e.message,subjectaltname:null,fingerprint256:null,protocol:null}));
 });
}
export type Clock={offset:number};
/** Mirrors composeApplicationIdentity's createIdentityRuntime options exactly, plus a controllable synthetic clock and the synthetic host proof. */
export function composeIdentity(directory:string,preview:ReturnType<typeof loadPersonalPreview>,clock:Clock|null){
 return createIdentityRuntime({directory,listenerAudience:'host-local',remotePreview:preview!==null,...(preview?{privateAuthority:preview.authority}:{}),assertRemoteScope:preview?.assertCurrent,previewSessionControls:preview?.assertCurrent,hostEntryAuthority:syntheticHostEntryAuthority,nativeConfirmation:{...syntheticNativeConfirmation,confirmEffect:async()=>({valid:()=>true})},reviewTtlMs:120000,lifetimes:{admin:{idleMs:Infinity,absoluteMs:Infinity},personal:{idleMs:Infinity,absoluteMs:Infinity}},...(clock?{now:()=>Date.now()+clock.offset}:{})} as never);
}
export async function buildRelease(repo:string,release:string,address:string){
 const dist=path.join(release,'personal-dist');const r=spawnSync(process.execPath,['scripts/build-personal.mjs',dist],{cwd:repo,encoding:'utf8'});if(r.status!==0)throw Error('Personal build failed: '+r.stderr.slice(0,400));
 const assets:Record<string,string>={};for(const n of ['index.html','personal.js','personal.css'])assets[n]=sha(await fs.readFile(path.join(dist,n)));
 const git=(a:string[])=>spawnSync('git',a,{cwd:repo,encoding:'utf8'}).stdout.trim();
 const marker={schema:1,address,productCommit:git(['rev-parse','HEAD']),productTree:git(['rev-parse','HEAD^{tree}']),productInventorySha256:sha(JSON.stringify(assets)),assets,personalReplies:true};
 const bytes=JSON.stringify(marker,null,1);await fs.writeFile(path.join(release,'personal-preview.json'),bytes);
 return {...marker,schema:1 as const,personalReplies:true as const,markerSha256:sha(bytes),release};
}
export type Lab=Awaited<ReturnType<typeof composeLab>>;
/** Two-process composition: (1) legacy-preview host setup saves the profile through the real writer; (2) a fresh process selects it like composeApplicationIdentity. */
export async function composeLab(gate:NonNullable<Awaited<ReturnType<typeof labGate>>>,repo:string,names:{a:string;b:string},provider:PersonalReplyProvider,log:(id:string,status:string,layer:string,detail?:unknown)=>void){
 // Every lab port must be free: Caddy binds with SO_REUSEPORT, so a stale listener could otherwise share the port silently.
 for(let p=gate.port;p<gate.port+4;p++)await new Promise<void>((resolve,reject)=>{const s=net.createServer();s.once('error',()=>reject(Error(`Lab port ${p} is in use.`)));s.listen({port:p,host:'127.0.0.1',exclusive:true},()=>s.close(()=>resolve()));});
 const top=await fs.mkdtemp(path.join(gate.tmp,'zero-h05-'));await fs.chmod(top,0o700);
 const base=path.join(top,'workspace'),root=path.join(base,'root'),config=path.join(base,'config'),personal=path.join(root,'personal'),release=path.join(top,'release');
 await fs.mkdir(personal,{recursive:true});await fs.chmod(base,0o700);await fs.mkdir(config);await fs.mkdir(release);
 await fs.writeFile(path.join(config,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2}));
 await fs.writeFile(path.join(root,'.zeroos-root.json'),JSON.stringify({product:'zeroOS',layoutVersion:2,createdAt:new Date().toISOString()}));await fs.writeFile(path.join(root,'.zeroos-root'),'');
 const directory=path.join(root,'identity'),store=await initializeIdentityStore(directory,{remotePreview:true}),partitionId=randomUUID();
 await fs.writeFile(path.join(root,'content-layout.json'),JSON.stringify({version:1,kind:'zeroos-content-layout',layoutVersion:2,storeId:store.storeId,revision:1,partitions:[]})); // Owner ruling 21: no foundation slot
 const personalPreview=await buildRelease(repo,release,'127.0.0.1');
 // Selection is re-derived from disk per process (root/config identity + config bytes), as the product's required binding is.
 const select=async():Promise<RequiredSelection>=>{const r=await fs.stat(root),cs=await fs.stat(path.join(config,'config.json')),raw=await fs.readFile(path.join(config,'config.json'),'utf8');return {mode:'production-required',scope:'preview',root,home:top,configurationDirectory:config,workspaceParent:base,rootIdentity:[r.dev,r.ino],configIdentity:[cs.dev,cs.ino],configSha256:createHash('sha256').update(raw).digest('hex'),personalPreview};};
 for(const d of ['private-control','private-ca'])await fs.mkdir(path.join(base,d),{mode:0o700});
 const pki=await makePki(path.join(top,'lab-pki'),names);
 // Process 1: host-local setup through the real authority/writer.
 const binding0=new RequiredRootBinding(await select()),legacy=loadPersonalPreview(binding0,release)!;
 const identity0=composeIdentity(directory,legacy,null);await identity0.open();
 const host0=await identity0.issueHostSession({description:'Connection05 synthetic host entry'}),admin0=identity0.admit(host0.token,'admin')!;
 const portA=gate.port,origin=`https://${names.a}:${portA}`;
 const profileInput={version:1,origin,rpId:names.a,bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}};
 const setupBefore=identity0.privateConnectionSetup(admin0,binding0);
 const forged=await identity0.configurePrivateConnection({...admin0} as never,binding0,{configurationSha256:setupBefore.configurationSha256,expectedRevision:setupBefore.revision,profile:profileInput}).then(()=>'accepted',e=>String(e.message));
 log('host-setup.forged-ticket',forged==='accepted'?'FAIL':'EXPECTED-REFUSAL','source+real writer (synthetic host proof)',{refusal:forged});
 const saved=await identity0.configurePrivateConnection(admin0,binding0,{configurationSha256:setupBefore.configurationSha256,expectedRevision:setupBefore.revision,profile:profileInput});
 log('host-setup.configure-profile',saved.status==='restart-required'&&saved.profile?.origin===origin?'PASS':'FAIL','source+real writer (synthetic host proof)',{status:saved.status,origin:saved.profile?.origin,rpId:saved.profile?.rpId,bind:saved.profile?.bindAddress,revision:saved.revision});
 const afterSave=await (async()=>{try{identity0.privateConnectionSetup(admin0,binding0);return 'still-live';}catch(e){return String((e as Error).message);}})();
 log('host-setup.restart-required',afterSave!=='still-live'?'PASS':'FAIL','source',{readAfterSave:afterSave});
 admin0.release();await identity0.close({timeoutMs:1000});
 // Certificate custody for the stored profile (operator-supplied PEM).
 const paths=privateConnectionCertificatePaths(binding0,saved.profile!);await installPem(pki,'leaf-a',paths);
 // Process 2: fresh selection from disk (same RequiredSelection), real compiled assets.
 const binding=new RequiredRootBinding(await select()),preview=loadPersonalPreview(binding,release)!;
 const clock:Clock={offset:0},identity=composeIdentity(directory,preview,clock);await identity.open();
 const undo:Array<()=>Promise<unknown>>=[()=>identity.close({timeoutMs:2000})];
 try{
 const host=await identity.issueHostSession({description:'Connection05 synthetic host entry'}),admin=identity.admit(host.token,'admin')!;
 // Product transport custody gate: a non-pinned (linux) Caddy copy is refused before any socket or child exists.
 await fs.mkdir(path.join(release,'.zeroos-runtime'),{recursive:true});await fs.copyFile(gate.caddy,path.join(release,'.zeroos-runtime/personal-caddy'));
 const resource=composePrivateAccess(identity,binding,{assets:preview.assets,transport:preview.transport},provider);
 const productStart=await resource.start().then(()=>'started',e=>String((e as Error).message));await resource.stop();
 log('transport.product-binary-gate',gate.caddySha===MAC_ARM64_CADDY_2_11_7_SHA256?(productStart==='started'?'PASS':'FAIL'):(productStart==='Private transport binary differs.'?'EXPECTED-REFUSAL':'FAIL'),'source (product createPrivateTransport)',{binarySha256:gate.caddySha,result:productStart,note:'Only the mac-arm64 pinned build may be started by the product; the lab runs the same rendered Caddyfile with an explicitly hash-checked linux build.'});
 await fs.rm(path.join(release,'.zeroos-runtime'),{recursive:true});
 // Lab transport: same server factory, same rendered Caddyfile, task-owned socket.
 const server:Server=createPrivateServer(identity,binding,preview.assets,provider);
 const holds={logout:null as null|{hold:Promise<void>;seen:()=>void}};
 server.prependListener('request',(req,res)=>{
  const held=holds.logout;if(!held||req.url!=='/logout')return;holds.logout=null;held.seen();
  const writeHead=res.writeHead.bind(res),end=res.end.bind(res);let head:unknown[]|null=null;
  (res as unknown as {writeHead:(...a:unknown[])=>unknown}).writeHead=(...a:unknown[])=>{head=a;return res;};
  (res as unknown as {end:(...a:unknown[])=>unknown}).end=(...a:unknown[])=>{void held.hold.then(()=>{if(head)(writeHead as (...x:unknown[])=>void)(...head);(end as (...x:unknown[])=>void)(...a);});return res;};
 });
 const socket=preview.transport.socket;await new Promise<void>((resolve,reject)=>{server.once('error',reject);server.listen(socket,()=>{server.off('error',reject);resolve();});});undo.push(()=>new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();}));await fs.chmod(socket,0o600);
 const work=path.join(base,'private-control');
 const caddyA=await startCaddy(gate.caddy,{...preview.transport,personalReplies:true},preview.authority,work);undo.push(()=>caddyA.stop());
 // Second endpoint (different hostname/port, its own profile-shaped PEM) proxied to the same listener: the guard must refuse it.
 const authorityB:PrivateAuthority={mode:'stored-profile',origin:`https://${names.b}:${portA+1}`,rpId:names.b,host:`${names.b}:${portA+1}`,port:portA+1};
 const bDir=path.join(base,'.zeroos-private-connection-b');const bPaths={directory:bDir,certificate:path.join(bDir,'leaf.pem'),privateKey:path.join(bDir,'key.pem')};await installPem(pki,'leaf-b',bPaths);
 const caB=path.join(base,'private-ca-b');await fs.mkdir(caB,{mode:0o700});
 const caddyB=await startCaddy(gate.caddy,{address:'127.0.0.1',socket,caDirectory:caB,authority:authorityB,certificate:{certificate:bPaths.certificate,privateKey:bPaths.privateKey},personalReplies:true},authorityB,work,s=>s>0);
 ordinaryOperations.open('running');
 const close=async()=>{
  const result={caddyA:await caddyA.stop(),caddyB:await caddyB.stop()} as Record<string,unknown>;
  await new Promise<void>(r=>{server.close(()=>r());server.closeAllConnections();});ordinaryOperations.open('off');
  admin.release();result.identity=await identity.close({timeoutMs:2000});return result;
 };
 return {top,base,select,root,personal,directory,release,binding,preview,identity,admin,host,clock,pki,origin,authority:preview.authority,authorityB,socket,server,holds,close,setupViews:{before:setupBefore,saved},storeId:store.storeId};
 }catch(e){for(const f of undo.reverse())await f().catch(()=>{});throw e;}
}
