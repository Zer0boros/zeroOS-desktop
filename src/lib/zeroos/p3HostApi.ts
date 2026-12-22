/** Thin consumers of the existing host APIs; no key storage, retries or authority inference. */
import {P3_SETUP_ENDPOINT,P3_ENROLL_ENDPOINT,P3_CONNECT_COPY,P3_CONNECT_ERROR_PREFIX,validSetupKey,validNetworkId,validP3CleanupDeviceName,P3_CLEANUP_MAX_ITEMS,type P3Cleanup,type P3CleanupItem,type P3SetupView,type P3ConnectCode} from '../../../shared/contracts/p3Setup';
import {P3_PHONE_INVITATION_ENDPOINT,type P3PhoneInvitationRequest,type P3PhoneInvitationMintRequest,type P3PhoneInvitationResult} from '../../../shared/contracts/p3PhoneInvitation';
import {decodeP3InvitationEnvelope,decodeP3Passphrase} from '../../../shared/contracts/p3Invitation';
import {isRegisteredPrincipal} from '../../../shared/contracts/registeredPrincipals';
import {boundedJsonRead} from './boundedJsonRead';
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const integer=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&!Object.is(v,-0);
const digest=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const text=(v:unknown,max:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=max&&!/[\x00-\x1f\x7f-\x9f]/.test(v);
const stable=(v:unknown):string=>object(v)?'{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+stable(v[k])).join(',')+'}':JSON.stringify(v);
export const validPhoneJoinKey=(v:string)=>v.startsWith('tskey-auth-')&&/^[\x20-\x7e]{1,128}$/.test(v);
export const validServerJoinKey=(v:string)=>v.startsWith('tskey-auth-')&&text(v,512);
export const validProviderCredentials=(id:string,secret:string)=>/^[A-Za-z0-9_-]{1,256}$/.test(id)&&/^tskey-client-[!-~]{1,500}$/.test(secret);
export const P3_INVITE_UNKNOWN='Invitation preparation could not be confirmed. Check Open invites before creating another; an invitation may remain.';
export class P3HostError extends Error{constructor(readonly outcome:'unavailable'|'unknown',message:string){super(message);}}
/** 205 S8-b: a Connect / Start again / Finish refusal the Supervisor named by code; the line is this client's own copy. */
export class P3ConnectError extends Error{constructor(readonly code:P3ConnectCode,readonly cleanup?:P3Cleanup){super(P3_CONNECT_COPY[code]);}}
function parseCleanup(value:unknown):P3Cleanup{
 if(!object(value)||!exact(value,['dedicated','items'])||typeof value.dedicated!=='boolean'||!Array.isArray(value.items)||value.items.length>P3_CLEANUP_MAX_ITEMS)throw Error('Invalid cleanup list.');
 const items=value.items.map((row:unknown):P3CleanupItem=>{
  if(!object(row)||!exact(row,['kind','name'])||typeof row.name!=='string')throw Error('Invalid cleanup item.');
  if(row.kind==='device'&&validP3CleanupDeviceName(row.name))return {kind:row.kind,name:row.name};
  if(row.kind==='key'&&/^zeroOS server srv[a-z2-7]{16}$/.test(row.name))return {kind:row.kind,name:row.name};
  if(row.kind==='client'&&/^zeroOS phones srv[a-z2-7]{16}$/.test(row.name))return {kind:row.kind,name:row.name};
  throw Error('Invalid cleanup item.');
 });
 return {dedicated:value.dedicated,items};
}
export function parseP3SetupView(value:unknown):P3SetupView{
 const bad=()=>new P3HostError('unavailable','iPhone setup is unavailable.');
 if(!object(value)||!exact(value,['status','storeId','epoch','revision','configurationSha256','custody',...(value.provider===undefined?[]:['provider']),...(value.cleanup===undefined?[]:['cleanup'])])||!['ready','restart-required'].includes(String(value.status))||!text(value.storeId,80)||!integer(value.epoch)||!integer(value.revision)||!digest(value.configurationSha256)||!object(value.custody))throw bad();
 if(value.provider!==undefined){const p=value.provider;if(!object(p)||(p.state==='configured'?(!exact(p,['state','fingerprint'])||!digest(p.fingerprint)):(!['absent','unavailable'].includes(String(p.state))||!exact(p,['state']))))throw bad();}
 const c=value.custody;
 if(c.state==='absent'||c.state==='unavailable'||c.state==='not-set-up'||c.state==='old-data'||c.state==='no-package'){if(!exact(c,['state']))throw bad();}
 else if(c.state==='incomplete'){if(!exact(c,['state','finish'])||typeof c.finish!=='boolean')throw bad();}
 else{
  if(!['prepared','configured'].includes(String(c.state))||!exact(c,['state','recordSha256','serverId','generation','origin','caPin','expiresAt',...(c.node===undefined?[]:['node']),...(c.enrollment===undefined?[]:['enrollment'])])||!digest(c.recordSha256)||typeof c.serverId!=='string'||!/^srv[a-z2-7]{16}$/.test(c.serverId)||typeof c.generation!=='string'||! /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(c.generation)||c.origin!=='https://zeroos.home.arpa'||typeof c.caPin!=='string'||!/^sha256:[a-f0-9]{64}$/.test(c.caPin)||typeof c.expiresAt!=='string'||!Number.isFinite(Date.parse(c.expiresAt))||(c.enrollment!==undefined&&(c.state!=='prepared'||c.enrollment!=='attempted')))throw bad();
  if(c.state==='configured'&&c.node===undefined||c.state==='prepared'&&c.node!==undefined)throw bad();
  if(c.node!==undefined){const n=c.node;if(!object(n)||!exact(n,['tailnetId','selfStableId','selfKey','hostname','controlUrl'])||!text(n.tailnetId,128)||!text(n.selfStableId,128)||typeof n.selfKey!=='string'||!/^nodekey:[a-f0-9]{64}$/.test(n.selfKey)||!text(n.hostname,253)||n.controlUrl!=='https://controlplane.tailscale.com')throw bad();}
 }
 if(value.cleanup!==undefined){
  if(value.status!=='restart-required'||(c.state!=='not-set-up'&&c.state!=='absent')||!parseCleanup(value.cleanup).dedicated)throw bad();
 }
 return structuredClone(value) as P3SetupView;
}
export function createP3HostApi(base='http://127.0.0.1:8787',request:typeof fetch=(...args)=>fetch(...args)){
 async function read(endpoint:string,signal:AbortSignal,body?:unknown,timeoutMs=body===undefined?10000:endpoint===P3_ENROLL_ENDPOINT?240000:150000){
  return boundedJsonRead<{ok?:unknown;data?:unknown;code?:unknown;cleanup?:unknown}>(base+endpoint,{credentials:'include',cache:'no-store',...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})},{signal,timeoutMs},'iPhone request',request);
 }
 /** Connect and Finish require configured custody. Start again acknowledges only the local set-aside. */
 async function connectSetup(view:P3SetupView,body:Record<string,unknown>,signal:AbortSignal){
  const unknown=()=>new P3HostError('unknown','The setup result could not be confirmed. Quit and reopen zeroOS, then check Your iPhone in Network.');
  let reply;try{reply=await read(P3_SETUP_ENDPOINT,signal,body,300000);}catch{throw unknown();}
  const {response,body:envelope}=reply;if(signal.aborted)throw unknown();
  if(envelope.ok!==true){
   const code=typeof envelope.code==='string'&&envelope.code.startsWith(P3_CONNECT_ERROR_PREFIX)?envelope.code.slice(P3_CONNECT_ERROR_PREFIX.length):'';
   if(response.status!==403||!Object.hasOwn(P3_CONNECT_COPY,code))throw unknown();
   let cleanup:P3Cleanup|undefined;
   if(envelope.cleanup!==undefined){
    if(body.operation!=='connect'||(code!=='EL'&&code!=='E3'))throw unknown();
    try{cleanup=parseCleanup(envelope.cleanup);}catch{throw unknown();}
    if(cleanup.items.length===0||cleanup.dedicated!==(code==='EL'))throw unknown();
   }else if(code==='EL')throw unknown();
   throw new P3ConnectError(code as P3ConnectCode,cleanup);
  }
  let next:P3SetupView;try{next=parseP3SetupView(envelope.data);}catch{throw unknown();}
  if(!response.ok||next.status!=='restart-required'||next.storeId!==view.storeId||next.epoch!==view.epoch||next.revision!==view.revision)throw unknown();
  if(body.operation==='start-over'){
   if(!next.cleanup||next.configurationSha256!==view.configurationSha256||next.provider?.state!=='absent')throw unknown();
  }else if(next.cleanup||next.custody.state!=='configured'||!next.custody.node||next.provider?.state!=='configured')throw unknown();
  return next;
 }
 async function setup(signal:AbortSignal,body?:unknown,view?:P3SetupView,endpoint=P3_SETUP_ENDPOINT){
  try{const {response,body:envelope}=await read(endpoint,signal,body);if(signal.aborted||!response.ok||envelope.ok!==true)throw Error('Unconfirmed');const next=parseP3SetupView(envelope.data);
   if(next.status!==(body===undefined?'ready':'restart-required'))throw Error('Unexpected state');
   const provider=object(body)&&body.operation==='provider';
   const replacing=provider&&view?.provider?.state==='configured';
   // Only a replacement can also commit one exact cleanup write. The server
   // still has to confirm a changed fingerprint on the same selected service.
   if(view&&(next.storeId!==view.storeId||next.epoch!==view.epoch||next.configurationSha256!==view.configurationSha256||
     next.revision!==view.revision&&!(replacing&&next.revision===view.revision+1)))throw Error('Different selection');
   if(view&&endpoint===P3_ENROLL_ENDPOINT&&('serverId' in view.custody)&&(!('serverId' in next.custody)||next.custody.serverId!==view.custody.serverId||next.custody.generation!==view.custody.generation||next.custody.caPin!==view.custody.caPin))throw Error('Different service');
   if(provider){
    if(!view||view.custody.state!=='configured'||stable(next.custody)!==stable(view.custody)||next.provider?.state!=='configured'||
      view.provider?.state==='configured'&&next.provider.fingerprint===view.provider.fingerprint)throw Error('Unconfirmed provider');
   }
   else if(body!==undefined&&((endpoint===P3_ENROLL_ENDPOINT&&next.custody.state!=='configured')||(endpoint===P3_SETUP_ENDPOINT&&next.custody.state!=='prepared')))throw Error('Unconfirmed custody');return next;
  }catch{throw new P3HostError(body===undefined?'unavailable':'unknown',body===undefined?'iPhone setup is unavailable.':'The setup result is unconfirmed. A service or network node may remain. Quit and reopen zeroOS before checking status.');}
 }
 const basis=(view:P3SetupView)=>({expectedRevision:view.revision,configurationSha256:view.configurationSha256,recordSha256:'recordSha256' in view.custody?view.custody.recordSha256:null});
 const connectBasis=(view:P3SetupView)=>({expectedRevision:view.revision,configurationSha256:view.configurationSha256});
 return {
  load:(signal:AbortSignal)=>setup(signal),
  connect:async(view:P3SetupView,operation:'connect',setupKey:string,networkId:string,signal:AbortSignal)=>{
   const state=view.custody.state;if(view.status!=='ready'||(state!=='not-set-up'&&state!=='absent'))throw new P3HostError('unavailable','iPhone setup is unavailable.');
   if(!validSetupKey(setupKey))throw new P3ConnectError('E1');if(!validNetworkId(networkId))throw new P3ConnectError('E4');
   return connectSetup(view,{operation,...connectBasis(view),setupKey,networkId},signal);
  },
  startOver:async(view:P3SetupView,signal:AbortSignal)=>{
   if(view.status!=='ready'||view.custody.state!=='incomplete')throw new P3HostError('unavailable','iPhone setup is unavailable.');
   return connectSetup(view,{operation:'start-over',...connectBasis(view)},signal);
  },
  /** Finish: save only the phone settings an unfinished setup did not save. No key. */
  finish:async(view:P3SetupView,signal:AbortSignal)=>{if(view.status!=='ready'||view.custody.state!=='incomplete'||!view.custody.finish)throw new P3HostError('unavailable','iPhone setup is unavailable.');return connectSetup(view,{operation:'finish',...connectBasis(view)},signal);},
  configureProvider:(view:P3SetupView,clientId:string,clientSecret:string,confirmed:boolean,signal:AbortSignal)=>{if(view.status!=='ready'||view.custody.state!=='configured'||!view.provider||view.provider.state==='unavailable'||confirmed!==true||!validProviderCredentials(clientId,clientSecret))throw new P3HostError('unavailable','Invitation setup is unavailable. Check the dedicated network and credentials.');return setup(signal,{operation:'provider',...basis(view),providerFingerprint:view.provider.state==='configured'?view.provider.fingerprint:null,clientId,clientSecret,networkRequirementsConfirmed:true},view);},
  prepare:(view:P3SetupView,signal:AbortSignal)=>{if(view.status!=='ready'||view.custody.state!=='absent')throw new P3HostError('unavailable','Preparation is unavailable.');return setup(signal,{operation:'prepare',...basis(view)},view);},
  enroll:(view:P3SetupView,expectedTailnetId:string,authKey:string,signal:AbortSignal)=>{if(view.status!=='ready'||view.custody.state!=='prepared'||view.custody.enrollment||!text(expectedTailnetId,128)||!validServerJoinKey(authKey))throw new P3HostError('unavailable','Add the expected network ID and a server join key.');return setup(signal,{...basis(view),expectedTailnetId,authKey},view,P3_ENROLL_ENDPOINT);},
  async invite(input:P3PhoneInvitationRequest,signal:AbortSignal):Promise<P3PhoneInvitationResult>{
   const captured=Object.freeze({...input});if(!isRegisteredPrincipal(captured.targetId)||!validPhoneJoinKey(captured.authKey)||!integer(captured.keyUntil))return {status:'not-created'};
   try{const {response,body}=await read(P3_PHONE_INVITATION_ENDPOINT,signal,captured),v=body.data;if(signal.aborted||body.ok!==true||!object(v))throw Error('Unconfirmed');
    if(response.status===409&&exact(v,['status'])&&['not-created','unknown','prepared-but-undelivered'].includes(String(v.status)))return v as P3PhoneInvitationResult;
    if(!response.ok||v.status!=='prepared'||!exact(v,['status','targetId','invitation'])||v.targetId!==captured.targetId||!object(v.invitation))throw Error('Unconfirmed');const i=v.invitation;
    if(!exact(i,['id','text','passphrase','expiresAt','keyUntil'])||typeof i.id!=='string'||! /^[A-Za-z0-9_-]{22}$/.test(i.id)||!integer(i.expiresAt)||i.keyUntil!==captured.keyUntil)throw Error('Unconfirmed');decodeP3InvitationEnvelope(i.text);decodeP3Passphrase(i.passphrase);return structuredClone(v) as P3PhoneInvitationResult;
   }catch{return {status:'unknown'};}
  },
  /** 205 S8-c: Add iPhone with a saved invite client. No key is sent; the Mac makes it. The server's key expiry is not
   *  known here in advance, so a prepared reply must cover its own invitation window (keyUntil >= expiresAt). */
  async mint(input:P3PhoneInvitationMintRequest,signal:AbortSignal):Promise<P3PhoneInvitationResult>{
   const captured=Object.freeze({...input});if(!isRegisteredPrincipal(captured.targetId)||!integer(captured.accountRevision)||!integer(captured.remoteRevision)||!digest(captured.configurationSha256)||!digest(captured.recordSha256)||!digest(captured.providerFingerprint))return {status:'not-created'};
   try{const {response,body}=await read(P3_PHONE_INVITATION_ENDPOINT,signal,captured),v=body.data;if(signal.aborted||body.ok!==true||!object(v))throw Error('Unconfirmed');
    if(response.status===409&&exact(v,['status'])&&['not-created','unknown','prepared-but-undelivered'].includes(String(v.status)))return v as P3PhoneInvitationResult;
    if(!response.ok||v.status!=='prepared'||!exact(v,['status','targetId','invitation'])||v.targetId!==captured.targetId||!object(v.invitation))throw Error('Unconfirmed');const i=v.invitation;
    if(!exact(i,['id','text','passphrase','expiresAt','keyUntil'])||typeof i.id!=='string'||! /^[A-Za-z0-9_-]{22}$/.test(i.id)||!integer(i.expiresAt)||!integer(i.keyUntil)||i.keyUntil<i.expiresAt)throw Error('Unconfirmed');decodeP3InvitationEnvelope(i.text);decodeP3Passphrase(i.passphrase);return structuredClone(v) as P3PhoneInvitationResult;
   }catch{return {status:'unknown'};}
  }
 };
}
export type P3HostApi=ReturnType<typeof createP3HostApi>;
export const p3HostApi=createP3HostApi();
