/** 69169 deletion audit log (Owner rulings t2076u, t2077u). One append-only JSONL record per removed person, for a manual
 *  Delete user and for the hidden-account purge, so the Owner can `cat`/`open` who stopped existing and when.
 *  Location: the bound configuration directory (`<workspace>/.zeroos/deletion-audit.jsonl`, e.g.
 *  ~/zeroos-qualification/.zeroos/deletion-audit.jsonl), never the data root: the purge, layout replay, restore-promotion
 *  and the data-root inventory only ever touch the data root and named files (config.json, last-session.json) in this
 *  directory, so nothing rewrites or removes this file. This module only opens it O_APPEND (never truncates, renames
 *  or unlinks it); the purge's exact-name cleanups (accountPurge.ts) never name it.
 *  Each record: internal account id, display name (screened: no emails, keys, invite codes or secret-looking tokens),
 *  UTC ISO time, kind, the closed reason token for a system purge, and removed counts by kind.
 *  By Owner ruling it NEVER records who did it: there is no actor, admin, session or device field (closed key set below).
 *  Ordering: the record is written and fsynced BEFORE the identity store commit; if it cannot be written the removal is
 *  refused (reason=audit-write). The record precedes the commit, so a removal never lacks a record; the cost is that a
 *  record may describe an attempt that did not complete (commit refused, target changed, crash, later restore).
 *  THE LAST RECORD PER ACCOUNT ID IS AUTHORITATIVE; an earlier record for a person who is still in People was an attempt
 *  that did not complete (CR MED-1). An earlier record suppresses a new one only when its removal provably committed:
 *  (a) the id is no longer in the identity store, or (b) the last record is manual-delete and the row is now a Delete-user
 *  shell (one record per Delete user plus the purge of its shell). Otherwise the new record is appended. No outcome or
 *  status field is added (closed field list, Owner ruling). */
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import type {IdentityAccount} from './identity.js';
import {isDeletedAccount} from './accountDeletion.js';

export const DELETION_AUDIT_FILE='deletion-audit.jsonl';
export const DELETION_AUDIT_KINDS=['manual-delete','system-purge'] as const;
export const SYSTEM_PURGE_REASONS=['never-joined','expired-invites','cancelled','deleted-row'] as const;
export type SystemPurgeReason=typeof SYSTEM_PURGE_REASONS[number];
export const AUDIT_COUNT_KINDS=['roles','inviteKeys','receipts','devices','credentials','sessions','folders'] as const;
export type AuditCounts={[K in typeof AUDIT_COUNT_KINDS[number]]:number};
/** Closed key set. No actor/admin/by/session/device-owner field exists or may be added without an Owner ruling. */
export const DELETION_AUDIT_KEYS=['version','accountId','displayName','at','kind','reason','removed'] as const;
export type DeletionAuditRecord={version:1;accountId:string;displayName:string;at:string;kind:typeof DELETION_AUDIT_KINDS[number];reason?:SystemPurgeReason;removed:AuditCounts};
export class DeletionAuditFailure extends Error{constructor(){super('Deletion audit write failed.');}}

/** A display name as typed, unless it could carry an email, key, invite code or other secret: then a fixed placeholder. */
export function auditDisplayName(value:unknown):string{
  if(typeof value!=='string')return '';
  const clean=value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g,' ').replace(/\s+/g,' ').trim().slice(0,120);
  if(/@/.test(clean)||/[A-Za-z0-9+/=_-]{20,}/.test(clean)||/\d{6,}/.test(clean)||/tskey-/i.test(clean))return '(name withheld)';
  return clean;
}
export function deletionAuditRecord(input:{accountId:string;displayName:unknown;kind:DeletionAuditRecord['kind'];reason?:SystemPurgeReason;removed:AuditCounts;now?:number}):DeletionAuditRecord{
  if(input.kind==='system-purge'?!SYSTEM_PURGE_REASONS.includes(input.reason!):input.reason!==undefined)throw new DeletionAuditFailure();
  const removed=Object.fromEntries(AUDIT_COUNT_KINDS.map(k=>[k,Number.isSafeInteger(input.removed[k])&&input.removed[k]>=0?input.removed[k]:0])) as AuditCounts;
  return {version:1,accountId:input.accountId,displayName:auditDisplayName(input.displayName),at:new Date(input.now??Date.now()).toISOString(),kind:input.kind,...(input.kind==='system-purge'?{reason:input.reason}:{}),removed};
}
async function auditDirectory(dir:string|null){
  if(dir===null||!path.isAbsolute(dir))throw new DeletionAuditFailure();
  const s=await fs.lstat(dir);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==process.getuid?.())throw new DeletionAuditFailure();
  return path.join(dir,DELETION_AUDIT_FILE);
}
function assertFile(s:import('node:fs').Stats){if(!s.isFile()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o077)!==0)throw new DeletionAuditFailure();}
/** The kind of the LAST record per account id. A torn last line (crash mid-append) is skipped, never repaired in place. */
export async function deletionAuditIds(dir:string|null):Promise<Map<string,DeletionAuditRecord['kind']>>{
  try{
    const file=await auditDirectory(dir),ids=new Map<string,DeletionAuditRecord['kind']>();
    const h=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW).catch((e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return null;throw e;});
    if(!h)return ids;
    try{assertFile(await h.stat());for(const line of (await h.readFile('utf8')).split('\n')){try{const v=JSON.parse(line);if(typeof v?.accountId==='string'&&(DELETION_AUDIT_KINDS as readonly string[]).includes(v.kind))ids.set(v.accountId,v.kind);}catch{/* torn or blank */}}}
    finally{await h.close();}
    return ids;
  }catch{throw new DeletionAuditFailure();}
}
/** Append-only: O_APPEND|O_NOFOLLOW, 0600; on create the file and the directory are fsynced; every append is fsynced.
 *  Earlier bytes are never rewritten (a torn last line is closed with a newline before the next record). */
export function auditCommitted(last:DeletionAuditRecord['kind']|undefined,row:IdentityAccount|undefined){
  return last!==undefined&&(row===undefined||last==='manual-delete'&&isDeletedAccount(row));
}
/** `accounts`: the current identity store's accounts (the dedup rule above). */
export async function appendDeletionAudit(dir:string|null,records:readonly DeletionAuditRecord[],accounts:readonly IdentityAccount[]):Promise<number>{
  try{
    const file=await auditDirectory(dir),known=await deletionAuditIds(dir),fresh=records.filter(r=>!auditCommitted(known.get(r.accountId),accounts.find(a=>a.id===r.accountId)));
    if(!fresh.length)return 0;
    for(const r of fresh)if(Object.keys(r).some(k=>!(DELETION_AUDIT_KEYS as readonly string[]).includes(k)))throw new DeletionAuditFailure();
    let created=true,h:import('node:fs/promises').FileHandle;
    try{h=await fs.open(file,constants.O_RDWR|constants.O_APPEND|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);}
    catch(e){if((e as NodeJS.ErrnoException).code!=='EEXIST')throw e;created=false;h=await fs.open(file,constants.O_RDWR|constants.O_APPEND|constants.O_NOFOLLOW);}
    try{
      const s=await h.stat();assertFile(s);
      if(created){await h.sync();const d=await fs.open(path.dirname(file),'r');try{await d.sync();}finally{await d.close();}}
      let prefix='';if(s.size>0){const b=Buffer.alloc(1);await h.read(b,0,1,s.size-1);if(b[0]!==0x0a)prefix='\n';}
      await h.write(prefix+fresh.map(r=>JSON.stringify(r)+'\n').join(''));await h.sync();
    }finally{await h.close();}
    return fresh.length;
  }catch{throw new DeletionAuditFailure();}
}
