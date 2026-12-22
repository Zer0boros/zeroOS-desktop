/** Compaction of explicitly cancelled never-approved accounts and completed Mac Admin Delete-user shells.
 *  Compaction removes the account row, roles, phone-invite receipts, phone approvals and
 *  activity (identity/store.json), the content-layout.json partition entry, and the closed partition folder. Settled
 *  receipts with no person go too. Never the Owner, an active/blocked/declined person, a held row or a deletion that is
 *  still pending. Never a tailnet node (69169 N2 stays revoke-device only) and never a Tailscale key: a receipt is
 *  removed only once its key is absent or confirmed revoked.
 *  Crash safety reuses the provisioning fence: `.zeroos-layout-incomplete.json` is written before the identity store,
 *  the layout and folders change only after it, and open() replays (rolls back or completes) a purge marker before any
 *  reader runs. Any other marker or a mismatch keeps today's fail-closed refusal. */
import fs from 'node:fs/promises';
import {lstatSync} from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {IdentityStore,RegisteredAccount} from './identity.js';
import {isRegisteredPrincipal,isPartitionId} from '../shared/contracts/registeredPrincipals.js';
import {DELETE_COMPLETE,INVITE_CANCELLED,forgetAccountFeedback,deletionFiles,inspectDeviceHistory,eraseDeviceHistory} from './accountDeletion.js';
import {invitationKeySettled,invitationTerminal,type MobileInvitationRecord} from './identityMobileInvitations.js';
import {deviceMintSettled,forgetDeviceMints,type DeviceKeyMintRecord} from './identityDeviceKeyMints.js';
import {durableWriteChecked,isCheckedTempOf} from './lifecycleStoreIO.js';
import {checkPersonalJsonStage} from './personalJsonFile.js';

export const PURGE_MARKER='.zeroos-layout-incomplete.json';
export const PURGE_MARKER_KIND='zeroos-registered-purge';
/** 69169 CR MED-2: the marker is written in full to this exact temp name, fsynced, then hard-linked into place
 *  (link(2) is atomic and refuses an existing name), then the temp is unlinked and the root fsynced. So the marker name
 *  only ever holds a complete, fsynced marker; the only torn leftover a crash can leave is this temp file, and a temp
 *  with no marker means the purge never started (the identity store is written only after the link). */
export const PURGE_MARKER_TEMP='.zeroos-purge-marker.tmp';
/** 69169 CR MED-1: closed reason tokens for the failed purge line (never ids, names or paths). */
export const PURGE_FAILURE_REASONS=['folder-not-empty','device-history','target-changed','store-write','marker-write','audit-write','io'] as const;
export type PurgeFailureReason=typeof PURGE_FAILURE_REASONS[number];
export class PurgeFailure extends Error{constructor(readonly reason:PurgeFailureReason){super('Purge failed: '+reason);}}
const tagged=async<T>(reason:PurgeFailureReason,work:()=>Promise<T>):Promise<T>=>{try{return await work();}catch(error){throw error instanceof PurgeFailure?error:new PurgeFailure(reason);}};
/** Every check the publication repeats later, run BEFORE any side effect (no capture, no session drop, no rewrite). */
export async function purgePrecheck(root:string,rows:readonly RegisteredAccount[]):Promise<{failed:string[];deviceHistory:boolean}>{
  const failed:string[]=[];
  for(const row of rows){try{await checkPartitionBeforePurge(root,row);}catch{failed.push(row.id);}}
  let deviceHistory=true;try{await inspectDeviceHistory(root);}catch{deviceHistory=false;}
  return {failed,deviceHistory};
}
/** A receipt younger than this could still be replayed by its requestId (p3MobileProtocol mobileRequestTimeValid: −120 s/+30 s). */
export const PURGE_RECEIPT_MIN_AGE_MS=180_000;
/** 69169 CR MED-1: a failed attempt is not retried before this, unless the identity store revision changes first. */
export const PURGE_BACKOFF_MS=10*60_000;
const sha=(bytes:string)=>createHash('sha256').update(bytes).digest('hex');
const encode=(value:unknown)=>JSON.stringify(value,null,2)+'\n';

export type PurgeLiveness={
  now:number;
  /** Runtime ownership: a sign-in/enrollment challenge, an in-flight request or a changing remote envelope. */
  busy:(account:string)=>boolean;
  /** This process already revoked the receipt's key (memory only, identity.ts revokedInvitationKeys). */
  revokedInMemory:(record:MobileInvitationRecord)=>boolean;
  /** A receipt this process still owns (mobileInvitationOwners). */
  owned:(record:MobileInvitationRecord)=>boolean;
  /** 205 S8-c: an Add iPhone mint row is settled (identity.ts deviceMintSettled with this process's owners and memory).
   *  Absent: settled only with no key or a durable revoke. */
  deviceMintSettled?:(record:DeviceKeyMintRecord)=>boolean;
};
/** Terminal, beyond its replay window and with provider cleanup settled. */
export function receiptSettled(r:MobileInvitationRecord,live:PurgeLiveness){
  if(!invitationTerminal(r)||live.owned(r)||r.admittedAt+PURGE_RECEIPT_MIN_AGE_MS>live.now)return false;
  return invitationKeySettled(r,live.revokedInMemory);
}
/** Why a registered row may go. `null` keeps it. */
export function purgeReason(store:IdentityStore,account:IdentityStore['accounts'][number],live:PurgeLiveness):'cancelled'|'deleted'|null{
  if(!isRegisteredPrincipal(account.id)||!('remote' in account)||account.lifecycle!=='retired'||account.hold)return null;
  const reason=account.reason===INVITE_CANCELLED?'cancelled':account.reason===DELETE_COMPLETE?'deleted':null;
  if(reason===null||live.busy(account.id))return null;
  const linked=(store.mobileInvitations??[]).filter(m=>m.targetId===account.id||m.actor.kind==='phone'&&m.actor.accountId===account.id);
  if(linked.some(m=>!receiptSettled(m,live)))return null;
  if((store.deviceKeyMints??[]).some(m=>m.targetId===account.id&&!(live.deviceMintSettled??(r=>deviceMintSettled(r,false,()=>false)))(m)))return null; // 205 S8-c: mint keys go first
  // Phone approvals by or for this person go with it once none can still complete (a reserved one stays until it expires).
  if((store.mobileApprovals??[]).some(a=>(a.intent.actor.accountId===account.id||a.intent.target.targetId===account.id)&&a.state==='reserved'&&a.intent.expiresAt>live.now))return null;
  return reason;
}
export type PurgeSelection={accounts:RegisteredAccount[];receipts:string[]};
export function purgeSelection(store:IdentityStore,live:PurgeLiveness):PurgeSelection{
  const accounts=store.accounts.filter(a=>purgeReason(store,a,live)!==null) as RegisteredAccount[],ids=new Set(accounts.map(a=>a.id as string));
  const known=new Set(store.accounts.map(a=>a.id as string));
  // Receipts with no person (or whose person goes now) once settled; receipts of a kept person stay with that person.
  const receipts=(store.mobileInvitations??[]).filter(r=>{
    const gone=(id:string|null)=>id===null||!known.has(id)||ids.has(id);
    return gone(r.targetId)&&(r.actor.kind!=='phone'||ids.has(r.actor.accountId))&&receiptSettled(r,live);
  }).map(r=>r.operationId);
  return {accounts,receipts};
}
/** The store without the selected rows; same filters as deletionIntent (accountDeletion.ts), but the row itself goes. */
export function purgeIntent(store:IdentityStore,selection:PurgeSelection):IdentityStore{
  const next=structuredClone(store),ids=new Set(selection.accounts.map(a=>a.id as string)),receipts=new Set(selection.receipts);
  if(next.accounts[0]&&ids.has(next.accounts[0].id))throw Error('Purge target changed.');
  next.accounts=next.accounts.filter(a=>!ids.has(a.id));
  if(next.roles){next.roles=next.roles.filter(r=>!ids.has(r.id));if(!next.roles.length)delete next.roles;}
  if(next.mobileInvitations)next.mobileInvitations=next.mobileInvitations.filter(r=>!receipts.has(r.operationId)&&!(r.targetId!==null&&ids.has(r.targetId))&&!(r.actor.kind==='phone'&&ids.has(r.actor.accountId)));
  if(next.mobileApprovals)next.mobileApprovals=next.mobileApprovals.filter(r=>!ids.has(r.intent.actor.accountId)&&!ids.has(r.intent.target.targetId));
  forgetAccountFeedback(next,ids);
  forgetDeviceMints(next,ids); // 205 S8-c
  next.activity=next.activity.filter(r=>!ids.has(r.actor)&&![...ids].some(id=>r.target.includes(id)));
  next.revision++;
  return next;
}

type Marker={version:1;kind:typeof PURGE_MARKER_KIND;operationId:string;storeId:string;principals:string[];partitions:string[];previousIdentitySha256:string;previousDescriptorSha256:string;nextDescriptorSha256:string};
const TOP_FILES=['partition.json','memory.json','biovault.json','imagine.json'],DIRS=['conversations','projects','library'];
// The deletion writer removes the forward records and their payloads. The
// compactor owns only the empty containers left by that writer.
const MEDIA_SHELLS=['library-items-v1','imagine-items-v1'];
async function emptyMediaShell(folder:string):Promise<string>{
  const read=async()=>{
    const s=await fs.lstat(folder,{bigint:true});
    if(!s.isDirectory()||s.uid!==BigInt(process.getuid?.()??-1)||(s.mode&0o022n)!==0n||await fs.realpath(folder)!==folder)throw Error('Unsafe media directory prevents purge.');
    return `${s.dev}:${s.ino}`;
  };
  const stamp=await read();
  if((await fs.readdir(folder)).length)throw Error('Nonempty media directory prevents purge.');
  if(await read()!==stamp)throw Error('Changed media directory prevents purge.');
  return stamp;
}
async function checkPartitionBeforePurge(root:string,row:RegisteredAccount){
  const files=await deletionFiles(root,row);
  await files.check();
  for(const name of MEDIA_SHELLS){
    const folder=path.join(files.base,name);
    if(files.dirs.has(folder))await emptyMediaShell(folder);
  }
}
async function realDirectory(p:string){const s=await fs.lstat(p);if(!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(p)!==p||s.uid!==process.getuid?.())throw Error('Unsafe purge directory.');}
async function plainFile(p:string){const s=await fs.lstat(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid?.())throw Error('Unsafe purge file.');}
async function syncDirectory(p:string){const h=await fs.open(p,'r');try{await h.sync();}finally{await h.close();}}
async function readText(p:string){return fs.readFile(p,'utf8');}
const absent=async(p:string)=>fs.lstat(p).then(()=>false,(e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return true;throw e;});
/** Closed, one-level removal of one partition folder: only the known store names, their checked temps and stage files;
 *  no recursion, no symlink following, no caller paths. Idempotent, so a replay can finish a partial removal. */
export async function removePartitionFolder(root:string,partitionId:string,authority:()=>void=()=>{},fault?:(point:string)=>void){
  if(!isPartitionId(partitionId))throw Error('Unsafe purge partition.');
  const parent=path.join(root,'personal'),base=path.join(parent,partitionId);
  await realDirectory(parent);if(await absent(base))return;
  await realDirectory(base);const names=await fs.readdir(base);
  const shells=new Map<string,string>();
  for(const name of names){
    if(MEDIA_SHELLS.includes(name)){
      const folder=path.join(base,name);
      shells.set(folder,await emptyMediaShell(folder));
      continue;
    }
    const known=TOP_FILES.includes(name)||DIRS.includes(name)||TOP_FILES.some(f=>isCheckedTempOf(f,name))||checkPersonalJsonStage(base,name);
    if(!known)throw Error('Unknown account content prevents purge.');
  }
  for(const name of names.filter(n=>DIRS.includes(n))){
    const dir=path.join(base,name);await realDirectory(dir);
    for(const child of await fs.readdir(dir)){const p=path.join(dir,child);await plainFile(p);authority();await fs.unlink(p);fault?.('mid-folder');}
    await syncDirectory(dir);authority();await fs.rmdir(dir);
  }
  for(const [folder,stamp] of shells){
    if(await emptyMediaShell(folder)!==stamp)throw Error('Changed media directory prevents purge.');
    authority();await fs.rmdir(folder);await syncDirectory(base);fault?.('mid-folder');
  }
  for(const name of names.filter(n=>!DIRS.includes(n)&&!MEDIA_SHELLS.includes(n))){const p=path.join(base,name);await plainFile(p);authority();await fs.unlink(p);}
  await syncDirectory(base);authority();await fs.rmdir(base);await syncDirectory(parent);
}
function nextDescriptor(previousBytes:string,partitions:readonly string[]){
  const previous=JSON.parse(previousBytes),drop=new Set(partitions);
  if(!previous||previous.version!==2||!Array.isArray(previous.partitions))throw Error('Purge descriptor differs.');
  if(partitions.some(id=>!previous.partitions.some((p:{partitionId:string})=>p.partitionId===id)))throw Error('Purge descriptor differs.');
  return encode({...previous,revision:previous.revision+1,partitions:previous.partitions.filter((p:{partitionId:string})=>!drop.has(p.partitionId))});
}
/** Validates every partition with the deletion owner's closed-set reader, then returns the writer hooks: `before` writes
 *  the marker (the identity store is written next by the caller's writer), `after` publishes the layout, removes the
 *  folders and removes the marker. `fault` is a disposable-test seam only. */
export async function preparePurgePublication(root:string,current:IdentityStore,next:IdentityStore,rows:readonly RegisteredAccount[],authority:()=>void,fault?:(point:string)=>void){
  await tagged('folder-not-empty',async()=>{for(const row of rows)await checkPartitionBeforePurge(root,row);});
  await tagged('device-history',()=>inspectDeviceHistory(root));
  authority();
  const identityFile=path.join(root,'identity','store.json'),descriptorFile=path.join(root,'content-layout.json'),marker=path.join(root,PURGE_MARKER),temp=path.join(root,PURGE_MARKER_TEMP);
  const previousIdentity=await readText(identityFile),previousDescriptor=await readText(descriptorFile);
  const partitions=rows.map(r=>r.partitionId),descriptor=nextDescriptor(previousDescriptor,partitions);
  const markerBytes=encode({version:1,kind:PURGE_MARKER_KIND,operationId:randomUUID(),storeId:current.storeId,principals:rows.map(r=>r.id),partitions,
    previousIdentitySha256:sha(previousIdentity),previousDescriptorSha256:sha(previousDescriptor),nextDescriptorSha256:sha(descriptor)} satisfies Marker);
  const gone=(identity:string)=>{const v=JSON.parse(identity);return v?.storeId===current.storeId&&Array.isArray(v.accounts)&&!v.accounts.some((a:{id:string})=>rows.some(r=>r.id===a.id));};
  return {next,
    /** Runs inside the writer turn, immediately before it replaces the identity store. */
    async before(){
      await tagged('marker-write',async()=>{
        fault?.('before-marker');
        await tagged('folder-not-empty',async()=>{for(const row of rows)await checkPartitionBeforePurge(root,row);});
        authority();if(!await absent(marker))throw Error('A content transition is already pending.');
        if(await readText(identityFile)!==previousIdentity||await readText(descriptorFile)!==previousDescriptor)throw Error('Purge source changed.');
        await removeStrayTemp(root);
        const h=await fs.open(temp,'wx',0o600);try{await h.writeFile(markerBytes);await h.sync();}finally{await h.close();}
        fault?.('after-marker-temp');
        await fs.link(temp,marker);await fs.unlink(temp);await syncDirectory(root);
      });
      fault?.('after-marker');
    },
    async after(bytes:string){
      await tagged('io',async()=>{
        if(!gone(bytes)||await readText(identityFile)!==bytes||await readText(marker)!==markerBytes)throw Error('Purge publication correspondence differs.');
        fault?.('after-identity');
        await durableWriteChecked(root,'content-layout.json',descriptor,previousDescriptor);
        fault?.('after-layout');
        for(const id of partitions){await removePartitionFolder(root,id,()=>{},fault);fault?.('after-folder');}
      });
      // Last-seen rows go only now, after the identity commit (CR MED-1); replay repeats this (idempotent).
      await tagged('device-history',async()=>{for(const id of rows.map(r=>r.id))await eraseDeviceHistory(root,id,()=>{});});
      await tagged('io',async()=>{fault?.('before-marker-unlink');if(await readText(marker)!==markerBytes)throw Error('Purge marker changed.');await fs.unlink(marker);await syncDirectory(root);});
    }};
}
/** open(): settle a purge marker left by a crash before any reader runs. Returns what it did; throws (and so keeps
 *  Identity unreadable, as today) on anything it cannot prove. A non-purge marker is left for its own owner. */
/** The identity store was replaced by this purge: same store, none of its principals left. */
function written(identityBytes:string,m:Marker){try{const v=JSON.parse(identityBytes);return v?.storeId===m.storeId&&Array.isArray(v.accounts)&&v.accounts.length>=1&&!v.accounts.some((a:{id:string})=>m.principals.includes(a.id));}catch{return false;}}
/** A leftover purge temp (exact name only) is removed: a torn or complete temp file with no marker means the link never
 *  happened, so the identity store was never written. With a marker present, the temp is a second name of the complete
 *  marker (crash between link and unlink) and is removed too; the marker itself is then replayed. */
async function removeStrayTemp(root:string){
  const temp=path.join(root,PURGE_MARKER_TEMP);
  if(!lstatSync(temp,{throwIfNoEntry:false}))return false;
  const st=await fs.lstat(temp);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid?.())throw Error('Unsafe purge temp.');
  await fs.unlink(temp);await syncDirectory(root);return true;
}
/** Identity store, layout and personal/ agree exactly (the at-rest invariant contentLayout.ts checks). */
async function consistentAtRest(root:string){
  try{
    const store=JSON.parse(await readText(path.join(root,'identity','store.json'))),layout=JSON.parse(await readText(path.join(root,'content-layout.json')));
    if(!store||!Array.isArray(store.accounts)||!layout||!Array.isArray(layout.partitions)||layout.storeId!==undefined&&layout.storeId!==store.storeId)return false;
    const registered=store.accounts.filter((a:{id:string})=>isRegisteredPrincipal(a.id)) as {id:string;partitionId?:string}[];
    const parts=layout.partitions as {principal:string;partitionId:string}[];
    if(parts.length!==registered.length||registered.some(a=>!parts.some(p=>p.principal===a.id&&p.partitionId===a.partitionId)))return false;
    const dir=path.join(root,'personal');const names=await absent(dir)?[]:await fs.readdir(dir);
    return names.length===parts.length&&parts.every(p=>names.includes(p.partitionId));
  }catch{return false;}
}
export async function replayPurgeMarker(root:string):Promise<'none'|'other'|'discarded'|'rolled-back'|'completed'>{
  const marker=path.join(root,PURGE_MARKER);
  const strayTemp=await removeStrayTemp(root);
  if(!lstatSync(marker,{throwIfNoEntry:false}))return strayTemp?'discarded':'none';
  const markerStat=await fs.lstat(marker);if(!markerStat.isFile()||markerStat.isSymbolicLink()||markerStat.uid!==process.getuid?.())throw Error('Unsafe purge marker.');
  // A torn or empty file at the marker name cannot come from this purge (the marker is only ever published by link, so
  // it is complete). It can only be another writer's marker torn before its fsync returned, i.e. before that writer's
  // first later step. It is discarded as never-started ONLY when the root proves nothing moved: every registered
  // account has exactly its declared partition and personal/ holds exactly those folders. Otherwise 'other' (open()
  // keeps today's fail-closed refusal).
  const raw=await readText(marker);let m:Marker;
  try{m=JSON.parse(raw);}catch{
    if(!await consistentAtRest(root))return 'other';
    if(await readText(marker)!==raw)throw Error('Purge marker changed.');
    await fs.unlink(marker);await syncDirectory(root);return 'discarded';
  }
  if(!m||m.kind!==PURGE_MARKER_KIND)return 'other';
  if(m.version!==1||!Array.isArray(m.partitions)||m.partitions.some(p=>!isPartitionId(p))||!Array.isArray(m.principals)||m.principals.some(p=>!isRegisteredPrincipal(p)))throw Error('Purge marker invalid.');
  const identityBytes=await readText(path.join(root,'identity','store.json')),identity=sha(identityBytes),descriptorFile=path.join(root,'content-layout.json'),descriptor=await readText(descriptorFile);
  if(identity===m.previousIdentitySha256){
    // The identity store was never replaced; layout and folders change only after it, so nothing else moved.
    if(sha(descriptor)!==m.previousDescriptorSha256)throw Error('Purge rollback differs.');
    for(const id of m.partitions)await realDirectory(path.join(root,'personal',id));
  }else if(written(identityBytes,m)){
    if(sha(descriptor)===m.previousDescriptorSha256){const next=nextDescriptor(descriptor,m.partitions);if(sha(next)!==m.nextDescriptorSha256)throw Error('Purge completion differs.');await durableWriteChecked(root,'content-layout.json',next,descriptor);}
    else if(sha(descriptor)!==m.nextDescriptorSha256)throw Error('Purge completion differs.');
    for(const id of m.partitions)await removePartitionFolder(root,id);
    for(const id of m.principals)await eraseDeviceHistory(root,id,()=>{});
  }else throw Error('Purge marker does not match the identity store.');
  if(await readText(marker)!==raw)throw Error('Purge marker changed.');
  await fs.unlink(marker);await syncDirectory(root);
  return identity===m.previousIdentitySha256?'rolled-back':'completed';
}
export function purgeLine(result:'done'|'none'|'skipped'|'failed'|'discarded',removed:number,receipts:number,stage:'startup'|'sweep'|'replay'|'delete',reason?:PurgeFailureReason){
  const why=result==='failed'?` reason=${reason&&(PURGE_FAILURE_REASONS as readonly string[]).includes(reason)?reason:'io'}`:'';
  return `[identity] hidden-account-purge at=${new Date().toISOString()} stage=${stage} result=${result} removed=${removed} receipts=${receipts}${why}`;
}
