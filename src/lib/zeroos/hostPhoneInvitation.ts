/** Host-only consumer of the frozen invitation response. No persisted secrets or automatic create retry. */
import type {P3SetupView} from '../../../shared/contracts/p3Setup';
import type {MobileInviteCreate,MobileInviteData} from '../../../shared/contracts/p3Mobile';
import {HOST_USERS_ACCESS_ENDPOINT,type HostUsersAccessView} from '../../../shared/contracts/hostUsersAccess';
import {decodeP3InvitationEnvelope,decodeP3Passphrase} from '../../../shared/contracts/p3Invitation';
import {isRegisteredPrincipal} from '../../../shared/contracts/registeredPrincipals';
import {hostUsersAccessApi} from './hostUsersAccessApi';
import {p3HostApi} from './p3HostApi';
const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const exact=(v:Record<string,unknown>,keys:string[])=>Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const count=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0&&!Object.is(v,-0);
const id=(v:unknown):v is string=>typeof v==='string'&&/^[A-Za-z0-9_-]{21}[AQgw]$/.test(v);
export const validInviteName=(v:string)=>v===v.trim()&&v.length>0&&v.length<=80&&!/[\x00-\x1f\x7f-\x9f\ud800-\udfff]/u.test(v);
export const INVITATION_UNCONFIRMED='The invitation result is unconfirmed. Check this request’s status before creating another invitation.';
export function parseHostPhoneInvitation(v:unknown,requestId:string,statusOnly=false):MobileInviteData{
 const bad=()=>Error(INVITATION_UNCONFIRMED);
 if(!object(v)||!exact(v,['version','requestId','state','reason','targetId','invitationId','checkedAt','expiresAt','delivery'])||v.version!==1||v.requestId!==requestId||!id(v.requestId)||!['pending','prepared','not-created','person-created','unknown'].includes(String(v.state))||!['none','provider-unavailable','provider-uncertain','publication-uncertain','delivery-unavailable','permission-changed','expired','capacity','lookup-unavailable'].includes(String(v.reason))||!count(v.checkedAt)||v.targetId!==null&&!isRegisteredPrincipal(v.targetId)||v.invitationId!==null&&!id(v.invitationId)||v.expiresAt!==null&&!count(v.expiresAt))throw bad();
 if(v.state==='prepared'){if(!isRegisteredPrincipal(v.targetId)||!id(v.invitationId)||!count(v.expiresAt)||v.delivery===null&&!['delivery-unavailable','expired'].includes(String(v.reason)))throw bad();}
 else if(v.delivery!==null||v.state!=='unknown'&&(v.invitationId!==null||v.expiresAt!==null))throw bad();
 if(v.state==='not-created'&&v.targetId!==null||v.state==='person-created'&&!isRegisteredPrincipal(v.targetId))throw bad();
 if(v.delivery!==null){const d=v.delivery;if(statusOnly||v.state!=='prepared'||v.reason!=='none'||!object(d)||!exact(d,['text','passphrase','keyUntil'])||!count(d.keyUntil)||!count(v.expiresAt)||v.expiresAt<=v.checkedAt||d.keyUntil<v.expiresAt)throw bad();decodeP3InvitationEnvelope(d.text);decodeP3Passphrase(d.passphrase);}
 return structuredClone(v) as MobileInviteData;
}
export function createHostPhoneInvitationApi(base='http://127.0.0.1:8787',request:typeof fetch=(...args)=>fetch(...args)){
 async function call(action:'phone-invite'|'phone-invite-status',input:MobileInviteCreate|{version:1;requestId:string},signal:AbortSignal){
  const controller=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined,reader:ReadableStreamDefaultReader<Uint8Array>|undefined,onAbort=()=>{};
  const stop=new Promise<never>((_,reject)=>{onAbort=()=>{controller.abort();void reader?.cancel().catch(()=>{});reject(Error(INVITATION_UNCONFIRMED));};timer=setTimeout(onAbort,action==='phone-invite'?150000:10000);signal.addEventListener('abort',onAbort,{once:true});if(signal.aborted)onAbort();});
  const work=async()=>{if(controller.signal.aborted)throw Error(INVITATION_UNCONFIRMED);const response=await request(base+HOST_USERS_ACCESS_ENDPOINT,{method:'POST',credentials:'include',cache:'no-store',signal:controller.signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({action,request:input})});if(controller.signal.aborted){void response.body?.cancel().catch(()=>{});throw Error(INVITATION_UNCONFIRMED);}
   if(!response.body)throw Error(INVITATION_UNCONFIRMED);reader=response.body.getReader();let length=0;const bytes=new Uint8Array(32768);
   try{for(;;){const part=await reader.read();if(controller.signal.aborted)throw Error(INVITATION_UNCONFIRMED);if(part.done)break;length+=part.value.length;if(length>bytes.length)throw Error(INVITATION_UNCONFIRMED);bytes.set(part.value,length-part.value.length);}const envelope:unknown=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,length)));
    if(!response.ok||!object(envelope)||!exact(envelope,['ok','data'])||envelope.ok!==true)throw Error(INVITATION_UNCONFIRMED);return parseHostPhoneInvitation(envelope.data,input.requestId,action==='phone-invite-status');
   }finally{bytes.fill(0);void reader.cancel().catch(()=>{});}
  };
  try{return await Promise.race([work(),stop]);}catch{throw Error(INVITATION_UNCONFIRMED);}finally{if(timer)clearTimeout(timer);signal.removeEventListener('abort',onAbort);controller.abort();void reader?.cancel().catch(()=>{});}
 }
 return {create:(input:MobileInviteCreate,signal:AbortSignal)=>call('phone-invite',Object.freeze({...input}),signal),status:(requestId:string,signal:AbortSignal)=>call('phone-invite-status',{version:1,requestId},signal)};
}
export const hostPhoneInvitationApi=createHostPhoneInvitationApi();
export type HostPhoneInviteState={open:boolean;phase:'checking'|'draft'|'waiting'|'result';name:string;message:string;result:MobileInviteData|null;busy:boolean};
export function invitationOutcome(r:MobileInviteData){return r.delivery?'Invitation ready. Scan the code once, or send the invitation and its passphrase separately.':r.state==='prepared'?'An invitation was prepared, but its secret cannot be shown again. Check Open invites.':r.state==='not-created'?'No new person was created.':r.state==='person-created'?'The person was created, but no shareable invitation was delivered. Check Users & Access.':r.state==='pending'?'This request is still being processed. Check its status again.':INVITATION_UNCONFIRMED;}
const CHECK_FAILED="The invitation check is unavailable. Close this dialog and try again.";
function invitationBlock(setup:P3SetupView,revision:number):string|null{
 if(setup.revision!==revision)return 'The two access checks didn’t match. Close this dialog and try again.';
 if(setup.status!=='ready')return CHECK_FAILED;
 if(setup.custody.state==='not-set-up'||setup.custody.state==='absent')return 'Set up phone access in Network → Your iPhone first.';
 if(setup.custody.state!=='configured')return 'Check phone setup in Network → Your iPhone before inviting someone.';
 if(setup.provider?.state==='unavailable')return 'zeroOS couldn’t verify the saved invite key. Existing pairings are unchanged. See Network → Your iPhone for next steps.';
 if(setup.provider?.state==='absent')return 'No invite key is set up. Open Network → Your iPhone to finish setup.';
 return setup.provider?.state==='configured'?null:CHECK_FAILED;
}
/** Transient UI state, scoped to this exact native session; the server remains authoritative. */
export class HostPhoneInviteController{
 state:HostPhoneInviteState={open:false,phase:'checking',name:'',message:'',result:null,busy:false};private listeners=new Set<()=>void>();private owner:AbortController|null=null;private authority:string|null=null;private basis:HostUsersAccessView|null=null;private requestId:string|null=null;private deadline=0;
 constructor(private currentAuthority:()=>string|null,private api=hostPhoneInvitationApi,private host:Pick<typeof hostUsersAccessApi,'view'>=hostUsersAccessApi,private network:Pick<typeof p3HostApi,'load'>=p3HostApi,private now=()=>Date.now()){}
 subscribe=(f:()=>void)=>{this.listeners.add(f);return()=>{this.listeners.delete(f);};};snapshot=()=>this.state;
 canCheck=()=>!!this.requestId;
 private set(p:Partial<HostPhoneInviteState>){this.state={...this.state,...p};for(const f of this.listeners)f();}
 private owns(c:AbortController){return this.owner===c&&!!this.authority&&this.currentAuthority()===this.authority;}
 private current(c:AbortController){return !c.signal.aborted&&this.owns(c);}
 clear(){this.owner?.abort();this.owner=null;this.authority=null;this.basis=null;this.requestId=null;this.deadline=0;this.set({open:false,phase:'checking',name:'',message:'',result:null,busy:false});}
 refresh(){if(this.authority&&this.currentAuthority()!==this.authority)this.clear();else if(this.state.result?.delivery&&this.now()>=this.deadline)this.set({result:{...this.state.result,delivery:null,reason:'expired'},message:'This invitation has expired. Its secret is no longer shown.'});}
 name(value:string){if(this.state.phase==='draft'&&!this.state.busy)this.set({name:value.slice(0,80)});}
 async open(){if(this.owner)return;const authority=this.currentAuthority();if(!authority)return;if(this.authority&&authority!==this.authority)this.clear();this.authority=authority;this.set({open:true});if(this.requestId){await this.check();return;}const c=new AbortController();
  this.owner=c;this.set({phase:'checking',busy:true,result:null,message:'Checking iPhone invitations…'});
  try{const [view,setup]=await Promise.all([this.readView(c),this.network.load(c.signal)]);if(!this.current(c))return;
   const message=invitationBlock(setup,view.revision);
   if(message){this.set({phase:'result',message});return;}
   this.basis=view;this.set({phase:'draft',name:'',message:''});}
  catch{if(this.owns(c))this.set({phase:'result',message:CHECK_FAILED});}finally{if(this.owner===c){this.owner=null;this.set({busy:false});}}
 }
 close(){const pending=this.state.phase==='waiting';if(['prepared','not-created'].includes(this.state.result?.state??''))this.requestId=null;this.owner?.abort();this.owner=null;this.basis=null;this.deadline=0;this.set({open:false,phase:'result',busy:false,name:'',result:null,message:pending?INVITATION_UNCONFIRMED:''});}
 async create(){if(this.owner||this.requestId||this.state.phase!=='draft'||!this.basis||!this.authority||this.currentAuthority()!==this.authority||!validInviteName(this.state.name))return;
  const c=new AbortController();
  this.owner=c;this.set({busy:true,message:'Checking access…'});let input:MobileInviteCreate|undefined;
  try{const view=await this.readView(c);if(!this.current(c))return;if(!count(view.serverNow)||view.serverNow>281474976710655||!count(view.revision))throw Error('readback');
   const bytes=crypto.getRandomValues(new Uint8Array(16));let time=BigInt(view.serverNow);for(let i=5;i>=0;i--){bytes[i]=Number(time&255n);time>>=8n;}this.requestId=btoa(String.fromCharCode(...bytes)).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
   input={version:1,requestId:this.requestId,displayName:this.state.name,expectedRevision:view.revision,grantRevision:1};
  }catch{if(this.owns(c))this.set({message:'Access could not be checked. No invitation request was sent.'});}finally{if(this.owner===c){this.owner=null;this.set({busy:false});}}
  if(input&&this.authority===this.currentAuthority())await this.run(signal=>this.api.create(input!,signal));
 }
 private async readView(c:AbortController){let timer:ReturnType<typeof setTimeout>|undefined,onAbort=()=>{};const stopped=new Promise<never>((_,reject)=>{onAbort=()=>reject(Error(INVITATION_UNCONFIRMED));c.signal.addEventListener('abort',onAbort,{once:true});timer=setTimeout(()=>{onAbort();c.abort();},10000);if(c.signal.aborted)onAbort();});try{return await Promise.race([this.host.view(c.signal),stopped]);}finally{if(timer)clearTimeout(timer);c.signal.removeEventListener('abort',onAbort);}}
 async check(){if(!this.requestId||this.owner)return;const id=this.requestId;await this.run(signal=>this.api.status(id,signal));}
 private async run(action:(signal:AbortSignal)=>Promise<MobileInviteData>){if(!this.authority||this.currentAuthority()!==this.authority){this.clear();return;}const c=new AbortController();
  this.owner=c;this.set({phase:'waiting',busy:true,result:null,message:'Checking the invitation request…'});
  try{const result=await action(c.signal);if(!this.current(c))return;if(result.delivery){const view=await this.readView(c);if(!this.current(c))return;const matches=view.people.filter(p=>p.id===result.targetId&&p.status==='invited'&&p.name===this.state.name&&p.super===false&&p.canPower===false&&p.canInvite===false&&p.approvedCredentials===0&&p.invitations.some(i=>i.id===result.invitationId&&i.status==='prepared'&&i.expiresAt===result.expiresAt));if(matches.length!==1||!count(view.serverNow)||result.expiresAt!<=view.serverNow)throw Error('readback');this.deadline=this.now()+result.expiresAt!-view.serverNow;}
   this.set({phase:'result',result,message:invitationOutcome(result)});
  }catch{if(this.owns(c))this.set({phase:'result',result:null,message:INVITATION_UNCONFIRMED});}finally{if(this.owner===c){this.owner=null;this.set({busy:false});}}
 }
}
