import {USERS_ACCESS_ICONS} from './usersAccessIcons';
import {comparisonCode,invitationShareLink} from '../../../shared/contracts/personalEnrollment';
import {MANAGEMENT_POLICY,type ManagementContext,type ManagedDirectory,type ManagedPerson,type PersonalUsersAccessApi} from '../../../shared/contracts/personalManagement';
import {PHONE_NO_DEVICES,phoneRevokeDeviceBody,type PhonePeopleDevices,type PhoneUsersAccessApi} from './personalUsersAccessApi';
/** Shared UsersAccess presentation for React desktop and the existing Personal DOM. No stored secrets or role selector. */
/** `origin` is the verified Personal page origin used only to present invitation links; it confers no authority. */
/** Owner t519u / mockup r03-v2: Requests list with a badge, a code-match detail (Approve as User / Decline),
 *  and Invite with code + link (+ QR where the host supplies one). Every result shown is the server's confirmed outcome. */
export type UsersAccessExtras={
 /** Host only: unblock a blocked person (the server checks the admin session). */
 unblock?:(row:ManagedPerson)=>Promise<unknown>;
 /** Host only: render a QR for the invitation link (the Personal page CSP forbids data images). */
 qr?:(link:string)=>HTMLElement|null;
 /** Host only: refresh the list periodically so new requests appear without a button. */
 refreshMs?:number;
};
/* RB3 M3: a phone Super sees registered people only. The old own-device rows (their own pending requests, the
 * Super approval detail and its messages) are gone; a Super's own new device is approved on the Mac. */
/** X review H1: shown on the phone for a request from someone who already has a device. */
export const PHONE_NEW_DEVICE=(name:string)=>'This is a new device for '+name+'. Only the Mac can approve it. You can decline it here.';
// rb1b (A): the server's 'rejected' is the same closed state as 'declined'.
const CLOSED=['blocked','held','declined','rejected','retired'];
/** rb1: person lifecycles as words (server/identity.ts Lifecycle), never the raw code. */
const STATUS_LABEL:Record<string,string>={'pending-confirmation':'Waiting for approval',active:'Active · not signed in',blocked:'Blocked',rejected:'Declined',retired:'Removed'};
const MANAGED_FEATURES={imagine:'Imagine'} as const;
const MESSAGES:Record<string,string>={approve:'Approved. They can sign in with their passkey now.',decline:'Declined. That passkey cannot sign in.',block:'Blocked. Their sessions are closed and they cannot sign in.',
 'revoke-sessions':'Signed out everywhere. They can sign in again with their passkey.',cancel:'Invitation cancelled.',unblock:'Unblocked. They can sign in again.',
 'set-feature':'Feature permission updated.',
 'revoke-device':'Device removed. That passkey cannot sign in any more; their other devices stay signed in.'};
const clock=(ms:number)=>{const d=new Date(ms);return String(d.getHours()).padStart(2,'0')+':'+String(d.getMinutes()).padStart(2,'0');};
const left=(ms:number)=>ms<=0?'expired':ms<60_000?'less than a minute left':Math.ceil(ms/60_000)+' min left';
export function mountPersonalUsersAccess(root:HTMLElement,api:PhoneUsersAccessApi,onFailure:(e:unknown)=>void=()=>{},doc:Document=root.ownerDocument,origin:string,extras:UsersAccessExtras={}){
 let generation=0,reading=0,context:ManagementContext|null=null,board:ManagedDirectory|null=null,busy=false,selected:{person:string;request:string}|null=null,matches=false,devices:PhonePeopleDevices|null=null,removing:{person:string;handle:string;grantRevision:number;accountRevision:number;remoteRevision:number}|null=null,canInvite=false,timer:ReturnType<typeof setInterval>|undefined;
 const make=<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string)=>{const n=doc.createElement(tag);if(text!==undefined)n.textContent=text;return n;};
 // Same presentation classes and responsive list/detail structure as UsersAccessBoard.
 // Keep the remote controller: its API and target-authority checks are not the Mac controller.
 root.className='personal-users-access ua-board';root.setAttribute('data-users-access','');
 let personId:string|null=null,personOpened=false,tab:'people'|'requests'|'invites'='people';
 const styled=<K extends keyof HTMLElementTagNameMap>(tag:K,cls:string,text?:string)=>{const n=make(tag,text);n.className=cls;return n;};
 // Only fixed, locally bundled SVG markup enters innerHTML; device/name text uses textContent.
 const icon=(name:keyof typeof USERS_ACCESS_ICONS,cls='ua-icon')=>{const n=styled('span',cls);n.setAttribute('aria-hidden','true');n.innerHTML=USERS_ACCESS_ICONS[name];return n;};
 const deviceIcon=(kind:string)=>{const known=kind==='phone'?'smartphone':kind==='desktop'?'monitor':kind==='laptop'?'laptop':kind==='tablet'?'tablet':null;const n=known?icon(known):styled('span','ua-icon');n.setAttribute('aria-hidden','true');n.dataset.deviceKind=kind;return n;};
 const tile=(glyph:HTMLElement)=>{const n=styled('div','ua-tile');n.append(glyph);return n;};
 const initials=(label:string)=>label.trim().split(/\s+/).slice(0,2).map(x=>x[0]??'').join('').toUpperCase();
 const personLabel=(row:ManagedPerson)=>row.signedIn?'Signed in':row.status==='approved'?'Approved · not signed in':STATUS_LABEL[row.status]??row.status;
 const roleBadge=(row:ManagedPerson)=>{const n=styled('span','ua-badge'+(row.super?' super':''));if(row.super)n.append(icon('star'));n.append(make('span',row.super?'Super':'User'));return n;};
 const stateBadge=(row:ManagedPerson)=>{const n=styled('span','ua-badge'+(row.status==='approved'?' ready':CLOSED.includes(row.status)?' fail':' warn'));n.append(styled('span','ua-dot'),make('span',row.status==='approved'?'Active':STATUS_LABEL[row.status]??row.status));return n;};
 const split=styled('div','ua-split'),listPanel=styled('section','ua-panel listpanel'),peopleList=styled('ul','ua-people'),listFoot=styled('div','ua-listfoot'),personPanel=styled('section','ua-panel detailpanel');
 listPanel.setAttribute('aria-label','People');personPanel.setAttribute('aria-label','Selected person');peopleList.setAttribute('role','list');
 const search=make('input');search.type='search';search.placeholder='Find a person…';search.setAttribute('aria-label','Find a person');search.oninput=()=>render();
 const searchLabel=styled('label','ua-search');searchLabel.append(icon('search'),search);const listHead=styled('div','ua-listhead');listHead.append(searchLabel);listPanel.append(listHead,peopleList,listFoot);
 const tabs=styled('div','ua-tabs');tabs.setAttribute('role','tablist');
 const tabButtons=new Map<string,HTMLButtonElement>(),tabCounts=new Map<string,HTMLElement>();
 for(const [id,label] of [['people','People'],['requests','Requests'],['invites','Invites']] as const){const n=styled('button','ua-tab',label);n.type='button';n.setAttribute('role','tab');n.onclick=()=>{tab=id;render();};const count=styled('span','n','0');n.append(count);tabs.append(n);tabButtons.set(id,n);tabCounts.set(id,count);}
 const requestPanel=styled('section','ua-panel ua-card'),invitePanel=styled('section','ua-panel ua-card ua-newinv');
 function showTab(){split.hidden=tab!=='people';requestPanel.hidden=tab!=='requests';invitePanel.hidden=tab!=='invites';for(const [id,n] of tabButtons){n.className='ua-tab'+(tab===id?' active':'');n.setAttribute('aria-selected',String(tab===id));}}

 const status=make('p');status.setAttribute('role','status');const rows=make('div'),form=make('div'),name=make('input');form.className='ua-invite-form';name.maxLength=80;name.setAttribute('aria-label','New person name');
 const requestsTitle=make('h3','Requests'),badge=make('span'),requests=make('div'),detail=make('div');badge.setAttribute('aria-label','Waiting requests');requestsTitle.append(badge);
 const button=(text:string,work:()=>Promise<void>)=>{const n=make('button',text);n.type='button';n.className='ua-btn';n.dataset.managementAction='true';n.onclick=()=>void run(work);return n;};
 // Owner ruling 6: Invite exists only while the verified /context says capabilities.invite === true. A 403 from the invite
 // route closes it (the server took the permission away); main.ts never signs out on 403 (ruling 13).
 const invite=button('Invite person',async()=>{if(!canInvite||!board||!name.value.trim())return;const own=generation;let result;try{result=await api.act({version:1,action:'invite',grantRevision:board.grantRevision,displayName:name.value.trim(),expectedRevision:board.revision});}catch(e){if(own===generation&&(e as {kind?:unknown}|null)?.kind==='forbidden'){canInvite=false;showInvite();}throw e;}if(own!==generation)return;name.value='';await completed(result,'invite');});
 const nameLabel=make('label','New person name');nameLabel.append(name);form.append(nameLabel,invite);const output=make('div');output.className='users-invitation';
 const intro=styled('p','ua-lead');
 const openInvite=styled('button','ua-btn primary','Invite someone');openInvite.type='button';openInvite.onclick=()=>{tab='invites';render();};
 function showInvite(){openInvite.hidden=!canInvite;form.hidden=!canInvite;output.hidden=!canInvite;if(!canInvite){output.replaceChildren();name.value='';}intro.textContent=canInvite?'Invite people to their own chats, Projects, Library and Memory. Their private content is not shown here.':'Approve and look after people here. Their private content is not shown here.';}
 showInvite();
 const head=styled('div','ua-pagehead'),heading=make('div');heading.append(styled('div','ua-kicker','People'),make('h1','Users & Access'),intro);head.append(heading,openInvite);
 const back=styled('button','ua-btn sm ua-back','All people');back.type='button';back.onclick=()=>{personOpened=false;render();};personPanel.append(back,rows);split.append(listPanel,personPanel);
 status.className='ua-inline';requestPanel.append(requestsTitle,requests,detail);const inviteUnavailable=styled('p','ua-muted','Invitation creation is not granted to this account.');const invitationList=make('div');invitePanel.append(form,output,inviteUnavailable,invitationList);
 root.append(head,status,tabs,split,requestPanel,invitePanel);showTab();
 function controls(){inviteUnavailable.hidden=canInvite;openInvite.hidden=!canInvite;status.hidden=!status.textContent;root.querySelectorAll<HTMLButtonElement>('button').forEach(n=>{n.disabled=busy||!context||n.dataset.managementDenied==='true'||(n.dataset.needsMatch==='true'&&!matches);});invite.disabled=invite.disabled||!board||!canInvite||!context?.actions.includes('users.invite');}
 function discardDirectory(){++reading;board=null;devices=null;personId=null;personOpened=false;selected=null;matches=false;removing=null;output.replaceChildren();render();}
 function loadFailed(e:unknown){
  discardDirectory();status.textContent=(e as {kind?:unknown}|null)?.kind==='forbidden'?'This action is unavailable. Ask your Admin to check the permission.':'The current people list could not be confirmed. Refresh to check access.';status.hidden=false;onFailure(e);
 }
 async function run(work:()=>Promise<void>){if(busy||!context)return;const own=generation;busy=true;++reading;status.textContent='Working…';controls();
  try{await work();}catch(e){if(own===generation){loadFailed(e);if(own===generation&&context)await load().catch(()=>{});}}
  finally{if(own===generation){busy=false;controls();}}}
 async function load(cursor?:string){
  const own=generation,request=++reading;
  try{
   const value=await api.load(cursor),devs=api.devices?await api.devices():null;
   if(own!==generation||request!==reading)return;
   if(!context||value.grantRevision!==context.grantRevision)throw Error('Management authority changed. Refresh connection.');
   board=value;devices=devs;if(status.textContent==='Working…')status.textContent='';render();
  }catch(e){if(own===generation&&request===reading)throw e;}
 }
 async function completed(result:Awaited<ReturnType<PersonalUsersAccessApi['act']>>,action:string){const own=generation;if(['approve','decline'].includes(action)){selected=null;matches=false;}await load();if(own!==generation)return;status.textContent=MESSAGES[action]??'Change confirmed.';output.replaceChildren();
  if(action==='invite'&&result.invitation){const value=result.invitation,link=invitationShareLink(value.secret,origin);output.append(make('p','Invitation ready. Send them the link or let them scan the QR code; it must be opened within five minutes.'),make('p','Invitation code'),make('output',value.code));
   const a=make('a','Invitation link');a.href=link;a.rel='noreferrer';output.append(a);const qr=extras.qr?.(link);if(qr)output.append(qr);output.append(make('p','When their passkey is created, their request appears under Requests. Compare the code and approve within fifteen minutes.'));}}
 const allowed=(action:string)=>!!context?.actions.includes(('users.'+action) as ManagementContext['actions'][number]);
 function current(row:ManagedPerson){if(!board||!context||board.grantRevision!==context.grantRevision||!board.people.includes(row)||row.super===true)throw Error('This person’s access changed. Refresh people.');return board;}
 async function target(row:ManagedPerson,action:string,extra:Record<string,unknown>={}){
  const {grantRevision}=current(row),own=generation;
  if(!allowed(action==='set-feature'?'features':action))throw Error('This action is unavailable.');
  const result=await api.act({version:1,action,grantRevision,targetId:row.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,...extra});
  if(own!==generation)return;
  if(action==='set-feature'&&result.targetId!==row.id)throw Error('The feature change could not be confirmed.');
  await completed(result,action);
 }
 function renderFeatures(row:ManagedPerson,item:HTMLElement){
  if(row.super!==false||row.status!=='approved'||!allowed('features')||!row.features||!Number.isSafeInteger(row.rolesRevision))return;
  const section=styled('section','ua-section');section.append(make('h3','What '+row.name+' can use'));
  item.append(section);
  for(const feature of Object.keys(MANAGED_FEATURES) as (keyof typeof MANAGED_FEATURES)[]){
   const on=row.features[feature],label=MANAGED_FEATURES[feature];
   const toggle=button(label,()=>target(row,'set-feature',{feature,on:!on,rolesRevision:row.rolesRevision}));
   toggle.setAttribute('role','switch');toggle.setAttribute('aria-checked',String(on));toggle.setAttribute('aria-label',label+' for '+row.name);
   toggle.className='ua-switch';toggle.textContent='';const setting=styled('div','ua-setting'),description=styled('div','grow');description.append(make('h4',label),make('p','Make and read images · on by default'));setting.append(tile(icon('image')),description,toggle);section.append(setting);
  }
  section.append(styled('p','ua-foot','Chat, Projects, Library and Memory are included while their access is active. Turning optional features off never deletes their content.'));
 }
 const when=(expiresAt:number)=>[make('p','Requested Today '+clock(expiresAt-MANAGEMENT_POLICY.reviewMs)),make('p','Review window '+left(expiresAt-Date.now())+' of 15 min')];
 function matchBox(){const box=make('input');box.type='checkbox';box.checked=matches;box.setAttribute('aria-label','The code on their screen matches');box.onchange=()=>{matches=!!box.checked;controls();};const boxLabel=make('label','The code on their screen matches');boxLabel.append(box);detail.append(boxLabel,make('p',"Ask them in person or by phone. Don't approve a code someone only sent you."));}
 function backButton(){const back=styled('button','ua-btn','Back to requests');back.type='button';back.onclick=()=>{selected=null;matches=false;render();};return back;}
 function renderDetail(){detail.replaceChildren();if(!board||!selected)return;
  const row=board.people.find(p=>p.id===selected!.person),pending=row?.pending.find(p=>p.id===selected!.request);
  if(!row||row.super===true||!pending||pending.status!=='pending'||CLOSED.includes(row.status)){selected=null;matches=false;return;}
  detail.append(make('h4',row.name),...when(pending.expiresAt),make('p','Code on their screen should read'),make('output',comparisonCode(pending.readBack)));matchBox();
  const decline=button('Decline',()=>target(row,'decline',{credentialId:pending.id}));decline.dataset.managementDenied=String(!allowed('decline'));
  // X review H1 (A 21:40): a new device for someone who already has one is approved on the Mac only (approve-fresh there). The phone never offers it.
  if(row.status==='approved'){detail.append(make('p',PHONE_NEW_DEVICE(row.name)),decline,backButton());return;}
  const approve=button('Approve as User',()=>target(row,'approve',{credentialId:pending.id,readBack:pending.readBack}));approve.dataset.needsMatch='true';approve.dataset.managementDenied=String(!allowed('approve'));
  detail.append(approve,decline,backButton());}
 /** X review item 6: Remove device on the opaque handle. The handle lives only in this render's closures (never in the DOM). */
 function renderDevices(row:ManagedPerson,item:HTMLElement){if(!devices)return;const list=devices[row.id]??[];
  // RB3: a list that was read but is empty is a plain empty state, not an error.
  if(!list.length){const none=make('p',PHONE_NO_DEVICES);none.dataset.devicesEmpty='';item.append(none);}if(removing?.person===row.id&&!list.some(d=>d.handle===removing!.handle))removing=null;
  // RB3 delta3 (a), A 00:01: the phone shows no signed-in or seen time for a device, only its name and app.
  for(const d of list){const device=styled('div','ua-device'),label=styled('div','grow');label.append(make('strong',d.name),make('small',d.client));device.append(tile(deviceIcon(d.kind)),label);item.append(device);
   if(api.removeDeviceWired!==true||!api.removeDevice||row.super!==false||row.status!=='approved'||!allowed('revoke-sessions'))continue;
   const confirmation=removing;
   if(confirmation?.person===row.id&&confirmation.handle===d.handle&&confirmation.grantRevision===board!.grantRevision&&confirmation.accountRevision===row.accountRevision&&confirmation.remoteRevision===row.remoteRevision){
    const first=row.name.split(/\s+/)[0]||row.name;
    const yes=button('Remove device',async()=>{
     const {grantRevision}=current(row),own=generation;
     if(removing!==confirmation||!devices?.[row.id]?.some(device=>device.handle===d.handle)||!allowed('revoke-sessions')||!api.removeDevice)throw Error('Device removal must be reviewed again.');
     removing=null;
     const result=await api.removeDevice(phoneRevokeDeviceBody(grantRevision,row,d.handle));
     if(own===generation)await completed(result,'revoke-device');
    });
    const keep=styled('button','ua-btn','Keep device');keep.type='button';keep.onclick=()=>{removing=null;render();};
    device.append(make('p','Remove '+d.name+'? This passkey can no longer sign in as '+first+'. Their other devices stay signed in, and their chats and files are kept.'),yes,keep);
   }else{
    const ask=make('button','Remove device');ask.type='button';ask.setAttribute('aria-label','Remove device '+d.name);
    ask.onclick=()=>{if(!board?.people.includes(row)||!allowed('revoke-sessions'))return;removing={person:row.id,handle:d.handle,grantRevision:board.grantRevision,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision};render();};ask.className='ua-btn danger sm';device.append(ask);
   }
  }
 }
 function render(){rows.replaceChildren();peopleList.replaceChildren();requests.replaceChildren();invitationList.replaceChildren();listFoot.replaceChildren();showTab();status.hidden=!status.textContent;
  if(!board){for(const count of tabCounts.values())count.textContent='0';badge.textContent='';detail.replaceChildren();listFoot.textContent='';return;}
  const filtered=board.people.filter(p=>p.name.toLocaleLowerCase().includes(search.value.trim().toLocaleLowerCase()));
  if(!filtered.some(p=>p.id===personId))personId=filtered[0]?.id??null;
  split.className='ua-split'+(personOpened?' has-sel':'');
  listFoot.textContent=(board.people.length===1?'1 person':board.people.length+' people')+'. Each person has their own private space.';
  const waiting:{row:ManagedPerson;pending:ManagedPerson['pending'][number]}[]=[];
  for(const row of filtered){
   const li=make('li'),open=styled('button','ua-person'+(personId===row.id?' sel':''));open.type='button';open.setAttribute('aria-label','Open '+row.name);open.setAttribute('aria-current',String(personId===row.id));
   const summary=styled('span','grow'),nameLine=styled('span','name',row.name),meta=styled('span','meta');for(const d of devices?.[row.id]??[]){const entry=styled('span','ua-device-summary');entry.append(deviceIcon(d.kind),make('span',d.name));meta.append(entry);}nameLine.append(roleBadge(row));summary.append(nameLine,meta);
   open.append(styled('span','ua-avatar',initials(row.name)),summary,stateBadge(row),icon('chevron-right','ua-icon ua-chev'));open.onclick=()=>{personId=row.id;personOpened=true;render();};li.append(open);peopleList.append(li);
  }
  if(!filtered.length)peopleList.append(styled('li','ua-empty','No people match your search.'));
  for(const row of board.people){
   const item=make('article');item.dataset.personId=row.id;item.hidden=row.id!==personId;
   const header=styled('div','ua-dhead'),identity=styled('div','grow'),badges=styled('div','ua-row wrap');badges.append(roleBadge(row),stateBadge(row),styled('span','ua-subtle',personLabel(row)));identity.append(make('h2',row.name),badges);header.append(styled('span','ua-avatar lg',initials(row.name)),identity);item.append(header);
   const body=styled('div','ua-dbody');item.append(body);
   const section=(title:string)=>{const n=styled('section','ua-section');n.append(make('h3',title));body.append(n);return n;};
   const add=(parent:HTMLElement,label:string,action:string,extra:Record<string,unknown>={})=>{const n=button(label,()=>target(row,action,extra));n.dataset.managementDenied=String(!allowed(action));n.className='ua-btn danger';parent.append(n);};
   if(row.super===true){section('Role').append(styled('p','ua-muted','Supervisor access is managed by the Admin on the Mac.'));rows.append(item);continue;}
   renderFeatures(row,body);
   if(!CLOSED.includes(row.status)&&devices)renderDevices(row,section('Devices'));
   const access=section('Access');
   if(!CLOSED.includes(row.status)){const actions=styled('div','ua-actions');access.append(actions);add(actions,'Sign out everywhere','revoke-sessions');add(actions,'Block access','block');}
   else if(row.status==='blocked'&&extras.unblock){const n=button('Unblock access',async()=>{await extras.unblock!(row);await completed({status:'confirmed'} as Awaited<ReturnType<PersonalUsersAccessApi['act']>>,'unblock');});access.append(n);}
   else if(row.status==='blocked'&&row.super===false&&allowed('unblock'))add(access,'Unblock access','unblock');
   else access.append(styled('p','ua-muted',personLabel(row)));
   for(const i of row.invitations){const entry=styled('div','ua-inv'),description=styled('div','grow');description.append(make('strong',row.name),make('p','Invitation: '+(({prepared:'invited',spent:'claimed',revoked:'cancelled'} as Record<string,string>)[i.status]??i.status)));entry.append(description);if(!CLOSED.includes(row.status)&&['prepared','spent'].includes(i.status))add(entry,'Cancel invitation','cancel',{invitationId:i.id});invitationList.append(entry);}
   for(const pending of row.pending){access.append(make('p','Request: '+pending.status));if(pending.status==='pending'&&!CLOSED.includes(row.status))waiting.push({row,pending});}
   rows.append(item);
  }
  const count=waiting.length;tabCounts.get('people')!.textContent=String(board.people.length);tabCounts.get('requests')!.textContent=String(count);tabCounts.get('requests')!.className='n'+(count?' hot':'');tabCounts.get('invites')!.textContent=String(board.people.flatMap(p=>p.invitations).filter(i=>['prepared','spent'].includes(i.status)).length);
  badge.textContent=count?' '+count:'';if(!count)requests.append(make('p','No requests waiting.'));
  else requests.append(make('p','Check the code on their screen, then approve. Each request has a 15-minute review window.'));
  const openRequest=(label:string,id:string,person:string)=>{const open=styled('button','ua-btn',label);open.type='button';open.dataset.requestId=id;open.onclick=()=>{if(selected?.request!==id)matches=false;selected={person,request:id};render();};requests.append(open);};
  for(const {row,pending} of waiting)openRequest(row.name+' · Passkey device · requested '+clock(pending.expiresAt-MANAGEMENT_POLICY.reviewMs)+' · Waiting · '+left(pending.expiresAt-Date.now()),pending.id,row.id);
  if(!invitationList.children.length)invitationList.append(styled('p','ua-empty','No invitations.'));renderDetail();if(board.nextCursor)listFoot.append(button('Next people',()=>load(board!.nextCursor!)));controls();}
 function stop(){if(timer!==undefined){clearInterval(timer);timer=undefined;}}
 return {/** `invite`: the verified /context `capabilities.invite`; only exactly true shows Invite. */
  setContext(next:ManagementContext|null,invite?:unknown){generation++;stop();context=next;canInvite=!!next&&invite===true;showInvite();board=null;busy=false;personId=null;personOpened=false;search.value='';peopleList.replaceChildren();invitationList.replaceChildren();listFoot.replaceChildren();listFoot.textContent='';selected=null;matches=false;devices=null;removing=null;root.hidden=!next;rows.replaceChildren();requests.replaceChildren();detail.replaceChildren();output.replaceChildren();status.textContent='';name.value='';controls();
   if(next){void run(load);if(extras.refreshMs)timer=setInterval(()=>{if(!busy)void load().catch(loadFailed);},extras.refreshMs);}},
  sync:controls,destroy(){generation++;stop();context=null;root.replaceChildren();root.hidden=true;}};
}
