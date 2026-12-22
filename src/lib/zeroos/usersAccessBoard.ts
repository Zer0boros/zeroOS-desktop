import type {BadResponseView} from '../../../shared/contracts/promptFilterFeedback';
import {isBaselineFeature} from '../../../shared/contracts/personalManagement';
import {P3_INVITE_UNKNOWN,validPhoneJoinKey} from './p3HostApi';
import {studioAccess,studioContentIdentity} from './studioAccess';
import type {P3SetupView} from '../../../shared/contracts/p3Setup';
import type {P3PhoneInvitationResult} from '../../../shared/contracts/p3PhoneInvitation';
/** RB3 Users & Access board state (mockup A-v2), framework-free so tests drive it without a DOM.
 *  Rules (Owner t519u/t563u, ROLES-ACCESS-MATRIX): Super ON and "Can restart / shut down" ON are confirmed on this
 *  Mac by the server (fresh Touch ID / Watch / password); OFF, Block and Unblock never ask. No Apply step anywhere:
 *  a change is sent on the click (or on the one in-page confirmation the mockup shows), and the result is shown inline. */
import {HostUsersAccessError,hostDisplayMessage,HOST_NOT_DONE} from './hostUsersAccessApi';
import {comparisonCode} from '../../../shared/contracts/personalEnrollment';
import {LISTED_STATUSES,NOT_DONE,canDeletePerson,deviceLabel,isBlocked,superEligible,timeLeft,type ActivityEntry,type BoardData,type BoardPerson,type BoardRequest,type FeatureKey,type NewInvite,type OpenInvite,type UsersAccessClient} from './usersAccessClient';

export type Tab='people'|'requests'|'invites'|'activity';
/** Add iPhone lines (Owner L251: plain words, one step at a time, every error says what to do next). The first two are
 *  205 S8-c (saved invite client); the last three are the existing lines, unchanged, named so tests can check them. */
export const PHONE_MINT_DRAFT='This Mac makes a one-time key for this iPhone by itself. Press Create iPhone invitation, then confirm on this Mac.';
export const PHONE_MINT_NOT_CREATED="No iPhone invitation was created. Check this Mac's internet connection, then press Add iPhone again. If it still fails, open Network settings and check iPhone access.";
export const PHONE_NOT_CREATED='No iPhone invitation was created. Check the setup and selected person before trying again.';
export const PHONE_UNDELIVERED='An invitation was prepared, but its package was not delivered. Check Open invites; the secret cannot be shown again.';
export const PHONE_SETUP_UNAVAILABLE='iPhone setup is unavailable. Check the iPhone connection in Network settings before creating an invitation.';
/** 205 S8-c: a saved invite client means no key fields; the Mac makes the key. */
export const phoneMints=(setup:P3SetupView)=>setup.provider?.state==='configured';
export const TABS:readonly {id:Tab;label:string}[]=[{id:'people',label:'People'},{id:'requests',label:'Requests'},{id:'invites',label:'Invites'},{id:'activity',label:'Activity'}];
export type Confirm={title:string;text:string;label:string;tone:'danger'|'primary';action:ConfirmAction};
// A 21:13 (reverses decision 2): per-device Remove device is back, with this confirm; Sign out everywhere stays.
export type ConfirmAction={kind:'super-off'|'block'|'unblock';personId:string}|{kind:'remove-device';personId:string;deviceId:string;accountRevision:number;remoteRevision:number}|{kind:'delete-user';personId:string;accountRevision:number;remoteRevision:number}|{kind:'disconnect-all'};
export type Dialog=null
 |{kind:'review';requestId:string;matched:boolean}
 |{kind:'touch';title:string;text:string}
 |{kind:'confirm';confirm:Confirm}
 |{kind:'invite';name:string}
 |{kind:'device';personId:string;deviceId:string};
export type Note={area:'person'|'requests'|'invites'|'people';tone:'ok'|'fail'|'wait';text:string}|null;
export type PhoneInvite={phase:'checking';person:BoardPerson}|{phase:'waiting';person:BoardPerson}|{phase:'draft';person:BoardPerson;setup:P3SetupView;key:string;keyUntil:string}|{phase:'prepared';person:BoardPerson;invitation:Extract<P3PhoneInvitationResult,{status:'prepared'}>['invitation']};
export const phoneHostIdentity=()=>{const access=studioAccess.get();return access.enabled&&access.admin===true?studioContentIdentity(access):null;};
export type BoardState={data:BoardData|null;error:string;tab:Tab;sel:string|null;mobileSel:boolean;q:string;dialog:Dialog;busy:boolean;note:Note;
 made:NewInvite[];shown:string|null;phone:PhoneInvite|null;activity:ActivityEntry[]|null;activityError:string;clock:number;reports?:BadResponseView[];reportsError?:string};
export const first=(name:string)=>name.split(/\s+/)[0]||name;
export const notDone=(e:unknown)=>e instanceof HostUsersAccessError&&e.message?hostDisplayMessage(e.message):NOT_DONE;
export const listedPeople=(d:BoardData|null,q='')=>(d?.people??[]).filter(p=>(LISTED_STATUSES as readonly string[]).includes(p.status)&&p.name.toLowerCase().includes(q.trim().toLowerCase()));
export const openRequests=(s:Pick<BoardState,'data'|'clock'>)=>s.data?s.data.requests.filter(r=>timeLeft(r.expiresAt,s.data!,s.clock)>0):[];
export const openInvites=(s:Pick<BoardState,'data'|'clock'>)=>s.data?s.data.invites.filter(i=>timeLeft(i.openBy,s.data!,s.clock)>0):[];
function shareable(invite:NewInvite,data:BoardData,clock:number){
 return data.invites.some(i=>i.id===invite.id&&i.targetId===invite.personId&&i.state==='prepared'&&i.openBy===invite.expiresAt&&timeLeft(i.openBy,data,clock)>0);
}
const unverifiedInvite='Could not verify a shareable invite for this person. Check Open invites before creating another.';
/** Every Mac device approval requires fresh native authentication under the existing shared policy. */
export const needsFreshApprove=(_p:Pick<BoardPerson,'super'|'canPower'>)=>true;
export const freshApproveText=(p:Pick<BoardPerson,'name'|'super'|'canPower'>)=>`This Mac asks for fresh confirmation before the new device can sign in as ${first(p.name)}.`;
export const readCode=(r:BoardRequest)=>{try{return comparisonCode(r.readBack);}catch{return '';}};

export class UsersAccessBoardController{
 state:BoardState;private listeners=new Set<()=>void>();private alive=true;private loadSequence=0;private inviteVisit=0;private phoneRequest:AbortController|null=null;private phoneVisitAuthority:string|null=null;private reportRead:AbortController|null=null;private reportAuthority:string|null=null;
 constructor(readonly client:UsersAccessClient,initial:Partial<BoardState>={},private now=()=>Date.now(),private phoneAuthority=phoneHostIdentity){
  this.state={data:null,error:'',tab:'people',sel:null,mobileSel:false,q:'',dialog:null,busy:false,note:null,made:[],shown:null,phone:null,activity:null,activityError:'',clock:now(),...initial};
 }
 subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn);};};
 snapshot=()=>this.state;
 dispose(){this.clearPhone();this.clearReports();this.alive=false;this.listeners.clear();}
 private set(patch:Partial<BoardState>){if(!this.alive)return;this.state={...this.state,...patch};for(const l of this.listeners)l();}
 person(id=this.state.sel){return this.state.data?.people.find(p=>p.id===id)??null;}
 selected(){const list=listedPeople(this.state.data);return list.find(p=>p.id===this.state.sel)??list[0]??null;}
 async load(){
  const sequence=++this.loadSequence;
  try{
   const data=await this.client.load();
   if(sequence!==this.loadSequence)return;
   const clock=this.now(),shown=this.madeInvite(this.state.shown);
   if(this.state.phone&&!this.phoneCurrent(data,clock))this.clearPhone();
   const retired=shown&&(!shareable(shown,data,clock)||data.origin!==this.state.data?.origin)?{shown:null,made:[],note:{area:'invites',tone:'fail',text:unverifiedInvite} as Note}:{};
   this.set({data,error:'',clock,...retired});
   if(this.state.tab==='activity')await this.loadActivity();
   return data;
  }catch(e){if(sequence===this.loadSequence){
   const retired=this.state.shown?{shown:null,made:[],note:{area:'invites',tone:'fail',text:unverifiedInvite} as Note}:{};
   const detail=notDone(e);
   const error=(detail===HOST_NOT_DONE||detail.startsWith('Not done.')) ? 'People could not be loaded.' : 'People could not be loaded. '+detail;
   this.clearPhone();this.clearReports();this.set({error,...retired});
  }}
 }
 clearReports(){
  this.reportRead?.abort();this.reportRead=null;this.reportAuthority=null;
  if(this.state.reports||this.state.reportsError)this.set({reports:undefined,reportsError:undefined});
 }
 async loadActivity(){
  void this.loadReports();
  try{this.set({activity:await this.client.listActivity(),activityError:''});}catch(e){this.set({activityError:notDone(e)});}
 }
 private async loadReports(){
  if(!this.client.listBadResponses||!this.state.data?.badResponseVersion){this.clearReports();return;}
  const authority=this.phoneAuthority();
  if(!authority||this.state.tab!=='activity'){this.clearReports();return;}
  if(this.reportAuthority!==authority)this.clearReports();
  this.reportAuthority=authority;this.reportRead?.abort();
  const controller=new AbortController();this.reportRead=controller;
  const current=()=>!controller.signal.aborted&&this.reportRead===controller&&this.state.tab==='activity'&&this.phoneAuthority()===authority;
  try {
   const reports=await this.client.listBadResponses(controller.signal);
   if(current())this.set({reports,reportsError:undefined});
  }catch{
   if(current())this.set({reports:undefined,reportsError:'Bad response reports are unavailable.'});
  }finally{if(this.reportRead===controller)this.reportRead=null;}
 }
 private lastLoad=0;
 /** 1 s countdown tick; when a request or invite runs out, the server view is read again (at most every 3 s). */
 tick(){const clock=this.now();if(this.state.phone&&(!this.state.data||!this.phoneCurrent(this.state.data,clock)))this.clearPhone();this.set({clock});const d=this.state.data;if(!d||this.state.busy||clock-this.lastLoad<3000)return;
  if(d.requests.some(r=>timeLeft(r.expiresAt,d,clock)<=0)||d.invites.some(i=>timeLeft(i.openBy,d,clock)<=0)){this.lastLoad=clock;void this.load();}}
 tab(t:Tab){if(t!==this.state.tab)this.clearPhone();if(t!=='activity')this.clearReports();if(t!=='invites')this.inviteVisit++;this.set({tab:t,mobileSel:false,note:null,...(t!=='invites'?{made:[],shown:null}:{})});if(t==='activity')void this.loadActivity();}
 /** The whole People row opens the person page (Owner 19:51: no Manage button). */
 open(id:string){if(this.state.sel!==id)this.clearPhone();this.set({sel:id,mobileSel:true,note:this.state.sel===id?this.state.note:null});}
 back(){this.clearPhone();this.set({mobileSel:false});}
 query(q:string){this.set({q});}
 /** Closing the Touch ID dialog only hides it: the Mac prompt keeps going and its result still shows inline. */
 close(){this.set({dialog:null});}
 private async run(area:NonNullable<Note>['area'],work:()=>Promise<string>,keepDialog=false){
  if(this.state.busy)return;
  this.set({busy:true,...(keepDialog?{}:{dialog:null})});
  let note:Note;
  try{note={area,tone:'ok',text:await work()};}catch(e){note={area,tone:'fail',text:notDone(e)};}
  this.set({busy:false,dialog:null,note});
  await this.load();
 }
 /** Transient phone material is never part of persistence or the ordinary browser invite store. */
 clearPhone(){if(!this.state.phone&&!this.phoneRequest)return;this.inviteVisit++;this.phoneRequest?.abort();this.phoneRequest=null;this.phoneVisitAuthority=null;this.set({phone:null,busy:false,note:this.state.phone?.phase==='waiting'?{area:'invites',tone:'fail',text:P3_INVITE_UNKNOWN}:null});}
 refreshPhoneAuthority(){if(this.reportAuthority&&this.phoneAuthority()!==this.reportAuthority)this.clearReports();if(this.state.phone&&(!this.state.data||!this.phoneCurrent(this.state.data,this.now())))this.clearPhone();}
 private phoneCurrent(data:BoardData,clock:number,phone:PhoneInvite|null=this.state.phone){
  if(!phone)return true;const p=data.people.find(p=>p.id===phone.person.id);
  if(!this.alive||this.state.tab!=='invites'||this.state.sel!==phone.person.id||!this.phoneVisitAuthority||this.phoneAuthority()!==this.phoneVisitAuthority||!p||p.status!=='approved'||p.accountRevision!==phone.person.accountRevision)return false;
  if(phone.phase==='draft'&&Number.isFinite(Date.parse(phone.keyUntil))&&timeLeft(Date.parse(phone.keyUntil),data,clock)<=0)return false;
  if(phone.phase==='prepared')return p.remoteRevision===phone.person.remoteRevision+1&&data.invites.some(i=>i.id===phone.invitation.id&&i.targetId===p.id&&i.state==='prepared'&&i.openBy===phone.invitation.expiresAt)&&timeLeft(Math.min(phone.invitation.expiresAt,phone.invitation.keyUntil),data,clock)>0;
  return p.remoteRevision===phone.person.remoteRevision||(phone.phase==='waiting'&&p.remoteRevision===phone.person.remoteRevision+1);
 }
 async addIPhone(){
  const p=this.selected(),authority=this.phoneAuthority();if(this.state.busy||!p||p.status!=='approved'||!authority||!this.client.phoneSetup||!this.client.addIPhone)return;
  this.clearPhone();const person=structuredClone(p),visit=++this.inviteVisit,controller=new AbortController();this.phoneRequest=controller;this.phoneVisitAuthority=authority;
  this.set({tab:'invites',sel:p.id,mobileSel:false,busy:true,made:[],shown:null,phone:{phase:'checking',person},note:{area:'invites',tone:'wait',text:`Checking iPhone setup for ${p.name}…`}});
  try{const setup=await this.client.phoneSetup(controller.signal);if(!this.alive||visit!==this.inviteVisit||controller.signal.aborted||!this.state.data||!this.phoneCurrent(this.state.data,this.now()))return;
   if(setup.status!=='ready'||setup.custody.state!=='configured')throw Error('Setup unavailable');this.set({phone:{phase:'draft',person,setup,key:'',keyUntil:''},note:null});
  }catch{if(this.alive&&visit===this.inviteVisit)this.set({phone:null,note:{area:'invites',tone:'fail',text:PHONE_SETUP_UNAVAILABLE}});}
  finally{if(this.phoneRequest===controller){this.phoneRequest=null;this.set({busy:false});}}
 }
 phoneDraft(field:'key'|'keyUntil',value:string){const phone=this.state.phone;if(phone?.phase==='draft'&&!this.state.busy)this.set({phone:{...phone,[field]:value}});}
 canMakePhone(){const phone=this.state.phone;return phone?.phase==='draft'&&!this.state.busy&&!!this.state.data&&this.phoneCurrent(this.state.data,this.now())&&(phoneMints(phone.setup)||validPhoneJoinKey(phone.key)&&Number.isSafeInteger(Date.parse(phone.keyUntil))&&timeLeft(Date.parse(phone.keyUntil),this.state.data,this.now())>0);}
 async makePhone(){
  if(!this.canMakePhone())return;const phone=this.state.phone;if(phone?.phase!=='draft'||!this.client.addIPhone)return;
  const minting=phoneMints(phone.setup),visit=this.inviteVisit,controller=new AbortController(),key=minting?'':phone.key,keyUntil=minting?0:Date.parse(phone.keyUntil);this.phoneRequest=controller;
  this.set({busy:true,phone:{phase:'waiting',person:phone.person},note:{area:'invites',tone:'wait',text:`Confirm the iPhone invitation for ${phone.person.name} on this Mac.`}});
  try{const result=await this.client.addIPhone(phone.person,phone.setup,key,keyUntil,controller.signal);
   if(!this.alive||visit!==this.inviteVisit||controller.signal.aborted||!this.state.data||!this.phoneCurrent(this.state.data,this.now()))return;
   if(result.status!=='prepared'){this.set({phone:null,note:{area:'invites',tone:'fail',text:result.status==='not-created'?(minting?PHONE_MINT_NOT_CREATED:PHONE_NOT_CREATED):result.status==='prepared-but-undelivered'?PHONE_UNDELIVERED:P3_INVITE_UNKNOWN}});return;}
   const data=await this.load();if(!this.alive||visit!==this.inviteVisit||controller.signal.aborted||this.phoneAuthority()!==this.phoneVisitAuthority)return;
   if(!data||result.targetId!==phone.person.id)throw Error('Different invitation');
   // Readback after our own publication expects exactly its one remote-revision change.
   const prepared:PhoneInvite={phase:'prepared',person:phone.person,invitation:result.invitation};
   if(!this.phoneCurrent(data,this.now(),prepared)){this.clearPhone();this.set({note:{area:'invites',tone:'fail',text:P3_INVITE_UNKNOWN}});return;}
   this.set({phone:prepared,note:{area:'invites',tone:'ok',text:`iPhone invitation ready for ${phone.person.name}. Their existing account and history stay the same.`}});
  }catch{if(this.alive&&visit===this.inviteVisit)this.set({phone:null,note:{area:'invites',tone:'fail',text:P3_INVITE_UNKNOWN}});}
  finally{if(this.phoneRequest===controller){this.phoneRequest=null;this.set({busy:false});}}
 }
 // Role
 toggleSuper(){
  const p=this.selected();if(!p||this.state.busy||isBlocked(p)||!superEligible(p))return;const f=first(p.name);
  if(p.super)return this.set({dialog:{kind:'confirm',confirm:{title:`Turn off Super for ${f}?`,text:`${f} goes back to an ordinary person right away, and their Super sessions are signed out. Their own chats and files stay.`,label:'Turn off Super',tone:'danger',action:{kind:'super-off',personId:p.id}}}});
  this.set({dialog:{kind:'touch',title:`Make ${f} a Super?`,text:`${f} will be able to approve and block ordinary people from their own phone. Inviting is a separate switch.`},note:{area:'person',tone:'wait',text:'Confirm on this Mac (Touch ID or password).'}});
  return this.run('person',async()=>{await this.client.setSuper(p,true);return `${f} is now a Super.`;},true);
 }
 /** Owner ruling 6: "Can invite people" is Super-only and set by the Mac admin. ON: the server raises the Mac confirmation
  *  (Touch ID / password, "person_<id>: allow invite"), so this shows the same pending dialog as Super ON, in its own words.
  *  OFF needs no fresh auth. The result (or the server's refusal) shows inline and the row is read again. */
 toggleInvite(){
  const p=this.selected();if(!p||this.state.busy||isBlocked(p)||!p.super)return;const f=first(p.name);
  if(p.canInvite)return this.run('person',async()=>{await this.client.setInvite(p,false);return `Inviting is off for ${f}.`;});
  this.set({dialog:{kind:'touch',title:`Let ${f} invite people?`,text:`${f} will see the Invite screen on all of their devices. New people they invite still need approval.`},note:{area:'person',tone:'wait',text:`Confirm on this Mac (Touch ID or password) to let ${f} invite people.`}});
  return this.run('person',async()=>{await this.client.setInvite(p,true);return `${f} can now invite people.`;},true);
 }
 togglePower(){
  // X review M-3 (Owner 21:14: RB3 ships with remote power OFF): no set-power entry point unless the Mac reports the routes on.
  const p=this.selected();if(!p||this.state.busy||isBlocked(p)||!p.super||this.state.data?.remotePower!=='enabled')return;const f=first(p.name);
  if(p.canPower)return this.run('person',async()=>{const r=await this.client.setPower(p,false);return `Restart and shut down is off for ${f}.`+(r==='disabled'?' '+POWER_DISABLED:'');});
  this.set({dialog:{kind:'touch',title:`Let ${f} restart and shut down zeroOS?`,text:`${f} will be able to restart zeroOS or use Safety Shutdown from their own phone. After a shutdown, someone has to start zeroOS again at this Mac.`},note:{area:'person',tone:'wait',text:'Confirm on this Mac (Touch ID or password).'}});
  return this.run('person',async()=>{const r=await this.client.setPower(p,true);const off=r==='disabled'||this.state.data?.remotePower!=='enabled';return `${f} may now restart and shut down zeroOS.`+(off?' '+POWER_DISABLED:'');},true);
 }
 confirmStoredFeature(k:FeatureKey,label:string){
  const p=this.selected();if(!p?.needsReview?.some(tool=>tool===k)||this.state.busy||isBlocked(p))return;
  return this.run('person',async()=>{await this.client.setFeature(p,k,true);return `${label} is on for ${first(p.name)}.`;});
 }
 async togglePromptFilter(target:string){
  const value=target==='studio'?this.state.data?.ownerPromptFilter:this.selected()?.id===target?this.selected()?.promptFilter:undefined;
  const area=target==='studio'?'people':'person';
  if(!value||this.state.busy||this.state.error||!this.client.setPromptFilter)return;
  const on=!value.on;
  this.set({busy:true,note:on?null:{area,tone:'wait',text:'Confirm on this Mac to turn off the prompt filter.'}});
  try {
   await this.client.setPromptFilter(target,value,on);
   const data=await this.load();
   const readBack=target==='studio'?data?.ownerPromptFilter:data?.people.find(p=>p.id===target)?.promptFilter;
   if(readBack?.on!==on||readBack.revision!==value.revision+1)throw Error('Prompt filter readback changed.');
   this.set({note:{area,tone:'ok',text:'Prompt filter '+(on?'on.':'off.')}});
  }catch{
   await this.load();
   this.set({note:{area,tone:'fail',text:'The prompt filter change was not confirmed. Refresh Users & Access.'}});
  }finally{this.set({busy:false});}
 }
 async applyStorageLimit(personId:string,limit:import('../../../shared/contracts/personalStorage').PersonalStorageLimitMb){
  const person=this.selected();
  if(!person||person.id!==personId||this.state.busy||!this.client.setStorageLimit)return false;
  this.set({busy:true,note:null});
  try{
   await this.client.setStorageLimit(person,limit);
   const loaded=await this.load();
   if(loaded?.people.find(row=>row.id===personId)?.storageLimitMb!==limit)throw Error('Storage limit could not be read back.');
   this.set({note:{area:'person',tone:'ok',text:'Storage limit saved.'}});return true;
  }catch(error){
   await this.load();this.set({note:{area:'person',tone:'fail',text:notDone(error)}});return false;
  }finally{this.set({busy:false});}
 }
 toggleFeature(k:FeatureKey,label:string){
  if(isBaselineFeature(k))return; // Baseline access is ended only by blocking the whole account.
  const p=this.selected();if(!p||this.state.busy||isBlocked(p))return;const on=!p.features[k],f=first(p.name);
  return this.run('person',async()=>{await this.client.setFeature(p,k,on);return `${label} is ${on?'on':'off'} for ${f}.`;});
 }
 // Devices and access
 showDevice(deviceId:string){const p=this.selected();if(p?.devices.some(d=>d.id===deviceId))this.set({dialog:{kind:'device',personId:p.id,deviceId}});}
 askBlock(){const p=this.selected();if(!p)return;const f=first(p.name);
  this.set({dialog:{kind:'confirm',confirm:isBlocked(p)?{title:`Unblock ${f}?`,text:`${f} can sign in again with an approved device.`,label:'Unblock',tone:'primary',action:{kind:'unblock',personId:p.id}}
   :{title:`Block ${f}?`,text:`All of ${f}’s devices are signed out and can’t sign in. Nothing is deleted. You can unblock any time.`,label:'Block',tone:'danger',action:{kind:'block',personId:p.id}}}});}
 canDeleteUser(){const p=this.selected();return this.alive&&!!this.client.deleteUser&&!!p&&!this.state.error&&canDeletePerson(p);}
 askDeleteUser(){const p=this.selected();if(!p||this.state.busy||!this.canDeleteUser())return;
  this.set({dialog:{kind:'confirm',confirm:{title:`Delete ${p.name}?`,
   text:'This person and their chats, images, files, projects, Memory and BioVault data will be removed completely. Backups and exports you already made are kept. This can’t be undone.',
   label:'Delete user',tone:'danger',action:{kind:'delete-user',personId:p.id,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision}}}});}
 canRemoveDevice(){return this.client.removeDeviceWired&&this.selected()?.status==='approved';}
 askRemoveDevice(deviceId:string){const p=this.selected(),d=p?.devices.find(x=>x.id===deviceId);if(!p||!d||this.state.busy||!this.canRemoveDevice())return;
  const recovery=p.approvedCredentials===1&&p.devices.length===1
   ?'This is the last approved device shown. To keep access, cancel and use Add device on this same person. Test the replacement before removing this device.'
   :'Their other approved devices stay active. Check that one of them works before removing this device.';
  this.set({dialog:{kind:'confirm',confirm:{title:`Remove ${deviceLabel(p.devices,d)}?`,text:`This device’s sign-in credential will lose access to ${p.name}’s account. Their chats and files stay. ${recovery}`,label:'Remove device',tone:'danger',
   action:{kind:'remove-device',personId:p.id,deviceId,accountRevision:p.accountRevision,remoteRevision:p.remoteRevision}}}});}
 /** Add device: a fresh invite for this person; shown once on Invites (A decision 1). */
 async addDevice(){
  this.clearPhone();const p=this.selected();if(this.state.busy||!p||isBlocked(p)||!this.state.data)return;
  const origin=this.state.data.origin,visit=++this.inviteVisit;
  this.set({tab:'invites',busy:true,mobileSel:false,made:[],shown:null,note:{area:'invites',tone:'wait',text:`Creating a device invite for ${p.name}…`}});
  try{
   const invite=await this.client.addDevice(p,origin),data=await this.load();
   if(visit!==this.inviteVisit)return;
   if(!data||data.origin!==origin||!shareable(invite,data,this.now()))
    throw new HostUsersAccessError(unverifiedInvite);
   this.set({made:[invite],shown:invite.id,note:{area:'invites',tone:'ok',text:`Invite ready for ${first(p.name)}’s new device. It works for 5 minutes.`}});
  }catch(e){if(visit===this.inviteVisit)this.set({note:{area:'invites',tone:'fail',text:notDone(e)}});}
  finally{this.set({busy:false});}
 }
 askDisconnectAll(){this.set({dialog:{kind:'confirm',confirm:{title:'Sign out everywhere?',text:'This signs people out on remote phones and browsers. This Mac stays signed in.',label:'Sign out everywhere',tone:'danger',action:{kind:'disconnect-all'}}}});}
 confirm(){
  const d=this.state.dialog;if(d?.kind!=='confirm')return;const a=d.confirm.action;
  if(a.kind==='disconnect-all')return this.run('people',async()=>{await this.client.disconnectAll();return 'Remote sessions ended. People can sign in again with an approved device.';});
  const p=this.person(a.personId);if(!p){this.set({dialog:null,note:{area:'person',tone:'fail',text:NOT_DONE}});return;}const f=first(p.name);
  if(a.kind==='delete-user'){
   if(this.selected()?.id!==p.id||!this.canDeleteUser()||p.accountRevision!==a.accountRevision||p.remoteRevision!==a.remoteRevision){
    this.set({dialog:null,note:{area:'person',tone:'fail',text:'Selection changed. Review the user again.'}});return;
   }
   return this.run('person',async()=>{await this.client.deleteUser!(p);return `${p.name} and their stored data were deleted. Backups and exported copies remain.`;});
  }
  if(a.kind==='remove-device'){const dev=p.devices.find(x=>x.id===a.deviceId);
   if(!dev||this.selected()?.id!==p.id||!this.canRemoveDevice()||p.accountRevision!==a.accountRevision||p.remoteRevision!==a.remoteRevision){
    this.set({dialog:null,note:{area:'person',tone:'fail',text:'Selection changed. Review the device again.'}});return;
   }
   return this.run('person',async()=>{await this.client.removeDevice(p,a.deviceId);return `${deviceLabel(p.devices,dev)} is removed. It can’t sign in as ${p.name} any more.`;});}
  if(a.kind==='super-off')return this.run('person',async()=>{await this.client.setSuper(p,false);return `Super is off for ${f}.`;});
  if(a.kind==='block')return this.run('person',async()=>{await this.client.block(p);return `${f} is blocked.`;});
  // Helper1 Q2: unblock restores neither canPower nor sessions.
  if(a.kind==='unblock')return this.run('person',async()=>{await this.client.unblock(p);return `${f} is unblocked.`+(p.super?' Restart and shut down stays off until you turn it on again.':'');});
 }
 // Requests
 review(requestId:string){this.set({dialog:{kind:'review',requestId,matched:false}});}
 match(on:boolean){const d=this.state.dialog;if(d?.kind==='review')this.set({dialog:{...d,matched:on}});}
 private reviewed(){const d=this.state.dialog;if(d?.kind!=='review')return null;const r=this.state.data?.requests.find(x=>x.id===d.requestId);const p=r&&this.person(r.personId);return r&&p?{d,r,p}:null;}
 /** Existing server policy requires fresh Mac authentication for every person/device approval. */
 approve(){const x=this.reviewed();if(!x||!x.d.matched||this.state.busy)return;/* RB3 delta3, X D2-6: no Touch ID dialog or stale note while another action runs */const f=first(x.p.name);
  const work=async()=>{await this.client.approve(x.r,x.p);this.set({tab:'people',sel:x.p.id,mobileSel:false});return `${x.r.name} joined. They’re in People now.`;};
  if(!needsFreshApprove(x.p))return this.run('requests',work);
  this.set({dialog:{kind:'touch',title:`Approve a new device for ${f}?`,text:freshApproveText(x.p)},note:{area:'requests',tone:'wait',text:'Confirm on this Mac (Touch ID or password).'}});
  return this.run('requests',async()=>{await this.client.approve(x.r,x.p);this.set({tab:'people',sel:x.p.id,mobileSel:false});return `The new device can sign in as ${f} now.`;},true);}
 decline(){const x=this.reviewed();if(!x)return;return this.run('requests',async()=>{await this.client.decline(x.r,x.p);return 'Declined. Nothing was activated.';});}
 // Invites
 askInvite(){this.clearPhone();if(openInvites(this.state).length>=(this.state.data?.inviteLimit??0))return this.set({note:{area:'invites',tone:'fail',text:`You already have ${this.state.data?.inviteLimit} open invites.`}});this.set({dialog:{kind:'invite',name:''}});}
 inviteName(name:string){const d=this.state.dialog;if(d?.kind==='invite')this.set({dialog:{...d,name}});}
 makeInvite(){const d=this.state.dialog;if(d?.kind!=='invite'||!this.state.data)return;const origin=this.state.data.origin;
  return this.run('invites',async()=>{const i=await this.client.invite(d.name,origin);this.set({made:[i,...this.state.made],shown:i.id,tab:'invites'});return 'Invite ready. It works for 5 minutes.';});}
 /** QR, code and link exist only for invites made on this page: the secret is shown once at creation (Helper2). */
 madeInvite(id:string|null){return this.state.made.find(i=>i.id===id)??null;}
 /** A decision (1): shown once, no re-show. Done, or leaving Invites, drops the secret from memory for good. */
 dismissInvite(){this.clearPhone();this.set({made:[],shown:null});}
 cancelInvite(inv:OpenInvite){const people=this.state.data?.people??[];
  return this.run('invites',async()=>{await this.client.cancelInvite(inv,people);if(this.state.shown===inv.id)this.set({shown:null});return 'Invite cancelled.';});}
}
export {isBlocked as isBlockedPerson};
/** Helper1: the remote Restart / Safety Shutdown routes are off by default (REMOTE_POWER_ROUTES); said plainly, never hidden. */
export const POWER_DISABLED='Restart and Safety Shutdown from a phone are switched off on this Mac for now, so the switch has no effect yet.';
export type {BoardPerson,BoardRequest,OpenInvite};
