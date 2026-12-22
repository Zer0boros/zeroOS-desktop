/** Mac-only account deletion. The retired identity shell is a durable erase intent;
 * its fixed ID/partition preserves the closed content registry. No private content
 * or credentials remain in the completed shell. See the bounded Tier 3 gate. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import type {IdentityAccount,IdentityStore,RegisteredAccount} from './identity.js';
import {isRegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import * as io from './lifecycleStoreIO.js';
import {invitationKeySettled,invitationTerminal,type MobileInvitationRecord} from './identityMobileInvitations.js';
import {checkPersonalJsonStage} from './personalJsonFile.js';
import {forgetDeviceMints} from './identityDeviceKeyMints.js';
import {isPersonalDocumentId} from '../shared/contracts/personalLibrary.js';

export const DELETE_PENDING='mac-admin-delete-v1:pending';
export const DELETE_COMPLETE='mac-admin-delete-v1:complete';
export const isDeletedAccount=(a:IdentityAccount)=>a.lifecycle==='retired'&&(a.reason===DELETE_PENDING||a.reason===DELETE_COMPLETE);
/** ios1112 4(a) PREPARE-ONLY: a never-approved person whose last open invite was cancelled. Retired (cannot sign in),
 *  no longer listed or held, and then removed completely by the hidden-account purge (69169). Not a deletion: no content erase runs. */
export const INVITE_CANCELLED='invite-cancelled-v1';
export const isCancelledInviteAccount=(a:IdentityAccount)=>a.lifecycle==='retired'&&a.reason===INVITE_CANCELLED;
/** Rows no list shows and no restore/recovery hold covers: deleted people and cancelled pending people. */
export const isRemovedAccount=(a:IdentityAccount)=>isDeletedAccount(a)||isCancelledInviteAccount(a);
export class AccountDeletionPending extends Error {
  constructor(){super('Account access has ended. Permanent data deletion is pending. Restart zeroOS to retry cleanup; do not restore an older build.');}
}
export function assertDeletionObligations(store:IdentityStore,id:string,revokedInMemory:(record:MobileInvitationRecord)=>boolean){
  for(const record of store.mobileInvitations??[]){
    if(record.targetId!==id&&!(record.actor.kind==='phone'&&record.actor.accountId===id))continue;
    if(!invitationTerminal(record)||!invitationKeySettled(record,revokedInMemory))
      throw Error('An invitation still has network-key cleanup pending. Wait for cleanup before deleting this user.');
  }
}
/** The same atomic Identity transform covers either explicit retirement or shell compaction. */
export function forgetAccountFeedback(store:IdentityStore,accounts:ReadonlySet<string>){
  if(store.promptFilters){
    store.promptFilters=store.promptFilters.filter(r=>!accounts.has(r.account));
    if(!store.promptFilters.length)delete store.promptFilters;
  }
  if(store.badResponses){
    store.badResponses=store.badResponses.filter(r=>!accounts.has(r.account));
    if(!store.badResponses.length)delete store.badResponses;
  }
}
export function deletionIntent(store:IdentityStore,id:string):IdentityStore{
  const next=structuredClone(store),row=next.accounts.find(a=>a.id===id);
  if(!row||!isRegisteredPrincipal(row.id)||!('remote' in row)||isDeletedAccount(row))throw Error('Deletion target changed.');
  row.lifecycle='retired';row.reason=DELETE_PENDING;row.hold=null;row.displayName='Deleted user';row.revision++;
  row.remote={version:1,revision:row.remote.revision+1,blocked:true,userHandle:randomBytes(32).toString('base64url'),credentials:[],invitations:[]};
  next.roles=next.roles?.filter(r=>r.id!==id);if(!next.roles?.length)delete next.roles;
  if(next.mobileInvitations)next.mobileInvitations=next.mobileInvitations.filter(r=>r.targetId!==id&&!(r.actor.kind==='phone'&&r.actor.accountId===id));
  if(next.mobileApprovals)next.mobileApprovals=next.mobileApprovals.filter(r=>r.intent.actor.accountId!==id&&r.intent.target.targetId!==id);
  forgetAccountFeedback(next,new Set([id]));
  forgetDeviceMints(next,new Set([id])); // 205 S8-c: the person's Add iPhone mint rows (gate add-iphone-mint §4)
  next.activity=next.activity.filter(r=>r.actor!==id&&!r.target.includes(id));
  next.revision++;
  return next;
}

async function directory(p:string){
  const s=await fs.lstat(p);
  if(!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(p)!==p||s.uid!==process.getuid?.())throw Error('Unsafe deletion directory.');
  return `${s.dev}:${s.ino}`;
}
async function regular(p:string){
  const s=await fs.lstat(p);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid?.())throw Error('Unsafe deletion file.');
  return `${s.dev}:${s.ino}`;
}
async function exists(p:string){return fs.lstat(p).then(()=>true,e=>{if(e.code==='ENOENT')return false;throw e;});}
async function syncDirectory(p:string){const h=await fs.open(p,'r');try{await h.sync();}finally{await h.close();}}
async function unlinkChecked(p:string,stamp:string,assertAuthority:()=>void){if(await regular(p)!==stamp)throw Error('Deletion file changed.');assertAuthority();await fs.unlink(p);await syncDirectory(path.dirname(p));}
const topFiles=['memory.json','biovault.json','imagine.json'];
const required=[['conversations','user.json'],['projects','index.json']] as const;
function libraryName(partition:string,name:string,isPersonalLibraryStagePath:(value:string)=>boolean){
  if(name.endsWith('.json')&&isPersonalDocumentId(name.slice(0,-5)))return true;
  const base=name.split('.tmp-')[0];
  return base.endsWith('.json')&&isPersonalDocumentId(base.slice(0,-5))&&io.isCheckedTempOf(base,name)||isPersonalLibraryStagePath(`personal/${partition}/library/${name}`);
}
/** Validate every path before committing a destructive intent. Replay accepts only
 * the same closed tree plus this writer's checked-write temp files. */
export async function deletionFiles(root:string,row:RegisteredAccount){
  const {readContentLayout,checkedLayoutPartitions}=await import('./contentLayout.js');
  const {isPersonalLibraryStagePath}=await import('./personalLibrary.js');
  const layout=readContentLayout(root,2),part=checkedLayoutPartitions(layout).find(p=>p.principal===row.id);
  if(!part||part.partitionId!==row.partitionId)throw Error('Deletion partition differs.');
  const base=path.join(root,part.relativePath),dirs=new Map<string,string>(),files=new Map<string,string>();
  dirs.set(root,await directory(root));dirs.set(path.join(root,'personal'),await directory(path.join(root,'personal')));dirs.set(base,await directory(base));
  const mediaNames=new Set(['library-items-v1','imagine-items-v1']);
  const allowed=new Set(['partition.json',...topFiles,...required.map(([d])=>d),'library',...mediaNames]);
  for(const name of await fs.readdir(base)){
    if(!allowed.has(name)&&!topFiles.some(f=>io.isCheckedTempOf(f,name))&&!checkPersonalJsonStage(base,name))throw Error('Unknown account content prevents deletion.');
    if(name==='partition.json')continue;
    const p=path.join(base,name);
    if(mediaNames.has(name)){
      dirs.set(p,await directory(p));
      for(const id of await fs.readdir(p)){
        if(!isPersonalDocumentId(id))throw Error('Unknown media deletion custody.');
        const item=path.join(p,id);dirs.set(item,await directory(item));
        for(const leaf of await fs.readdir(item)){
          if(leaf!=='record.json'&&leaf!=='payload')throw Error('Unknown media deletion file.');
          const file=path.join(item,leaf);files.set(file,await regular(file));
        }
      }
    }else if(name==='library'||required.some(([d])=>name===d)){
      dirs.set(p,await directory(p));
      for(const child of await fs.readdir(p)){
        const expected=required.find(([d])=>d===name)?.[1];
        if(expected?child!==expected&&!io.isCheckedTempOf(expected,child):!libraryName(row.partitionId,child,isPersonalLibraryStagePath))throw Error('Unknown account file prevents deletion.');
        files.set(path.join(p,child),await regular(path.join(p,child)));
      }
    }else files.set(p,await regular(p));
  }
  for(const [dir,file]of required){if(!dirs.has(path.join(base,dir))||!files.has(path.join(base,dir,file)))throw Error('Required account store missing.');}
  layout.check();
  return {base,dirs,files,check:async()=>{layout.check();for(const [p,s]of dirs)if(await directory(p)!==s)throw Error('Deletion directory changed.');}};
}
/** Repeatable cleanup after the identity intent is durable. No recursive deletion,
 * caller paths, symlink following, model runtime, or provider request. */
export async function eraseAccountFiles(root:string,row:RegisteredAccount,assertAuthority:()=>void){
  assertAuthority();
  if(!isDeletedAccount(row)||row.reason!==DELETE_PENDING)throw Error('Durable deletion intent required.');
  const plan=await deletionFiles(root,row);
  await plan.check();
  for(const [dir,file]of required){
    const rel=path.relative(root,path.join(plan.base,dir,file));
    const previous=await io.read(root,rel);
    const empty=dir==='conversations'?{schemaVersion:1,revision:0,access:'user',currentId:'',conversations:[],savedAt:1}:{schemaVersion:4,revision:0,projects:[],savedAt:1};
    await io.durableWriteChecked(root,rel,JSON.stringify(empty),previous,assertAuthority);
  }
  for(const [p,stamp]of plan.files){
    if(required.some(([d,f])=>p===path.join(plan.base,d,f)))continue;
    await plan.check();await unlinkChecked(p,stamp,assertAuthority);
  }
  // Forward media item directories are removed only after exact file cleanup. Other format shells remain.
  await plan.check();
  for(const [folder,stamp] of plan.dirs){
    if(!['library-items-v1','imagine-items-v1'].includes(path.basename(path.dirname(folder))))continue;
    if(await directory(folder)!==stamp)throw Error('Deletion directory changed.');
    assertAuthority();await fs.rmdir(folder);await syncDirectory(path.dirname(folder));
  }
  const final=await deletionFiles(root,row);
  if(final.files.size!==required.length||[...final.files.keys()].some(p=>!required.some(([d,f])=>p===path.join(final.base,d,f))))throw Error('Account content changed during deletion.');
  assertAuthority();
}
/** Device history is not inside the personal partition. Preserve all other rows.
 * Called only after the DeviceRegistry loading/write queue is drained. */
export async function inspectDeviceHistory(root:string){
  const dir=path.join(root,'devices');if(!await exists(dir))return null;
  await directory(dir);const temps=new Map<string,string>();
  for(const name of await fs.readdir(dir)){
    if(name==='last-seen.json')continue;
    if(!/^last-seen\.json\.[0-9a-f]{12}\.tmp$/.test(name)&&!io.isCheckedTempOf('last-seen.json',name))throw Error('Unknown device history prevents deletion.');
    temps.set(path.join(dir,name),await regular(path.join(dir,name)));
  }
  const file=path.join(dir,'last-seen.json');if(!await exists(file))return {previous:null,devices:[],temps};
  await regular(file);const previous=await io.read(root,'devices/last-seen.json'),value=JSON.parse(previous!);
  const keys=['account','credentialId','name','kind','client','lastSeenAt'];
  const names=['iPhone','iPad','Android phone','Android tablet','Mac','Windows PC','Chromebook','Linux computer','Unknown device'];
  const clients=['zeroOS app','Edge','Firefox','Chrome','Safari','Browser','Unknown'];
  const id=/^[A-Za-z0-9_.:-]{1,200}$/;
  if(!value||Object.keys(value).sort().join()!=='devices,version'||value.version!==1||!Array.isArray(value.devices)||value.devices.length>4096||value.devices.some((v:any)=>!v||Object.keys(v).sort().join()!==keys.slice().sort().join()||typeof v.account!=='string'||!id.test(v.account)||typeof v.credentialId!=='string'||!id.test(v.credentialId)||!names.includes(v.name)||!clients.includes(v.client)||!['phone','tablet','laptop','desktop','unknown'].includes(v.kind)||!Number.isSafeInteger(v.lastSeenAt)||v.lastSeenAt<=0))throw Error('Device history requires repair before deletion.');
  return {previous,devices:value.devices as {account:string}[],temps};
}
export async function eraseDeviceHistory(root:string,id:string,assertAuthority:()=>void){
  assertAuthority();
  const plan=await inspectDeviceHistory(root);if(!plan)return;
  for(const [p,stamp]of plan.temps)await unlinkChecked(p,stamp,assertAuthority);
  if(plan.previous!==null)await io.durableWriteChecked(root,'devices/last-seen.json',JSON.stringify({version:1,devices:plan.devices.filter(v=>v.account!==id)}),plan.previous,assertAuthority);
  assertAuthority();
}
