/**
 * RB3 phone, installed production build: the one-time phone sign-in ("remote") section of an existing Identity store, per
 * handoff REMOTE-SECTION-INIT-CONTRACT.md (ServerEngineer; sha256 60892acb…). A store made by the U28 fresh setup
 * (scripts/qualification-setup.mjs) has no remote envelope (schemaVersion 2), and Personal sign-in needs one
 * (identity.ts: "Personal sign-in unavailable."). Called only by the offline step scripts/private-connection-setup.mjs, with zeroOS
 * in a clean OFF and the maintenance locks held (scripts/private_connection_offline.py).
 * - schemaVersion 2, no remote, exactly one account (the Mac admin): init. schemaVersion 3, revision + 1, the remote envelope a
 *   fresh store made with remotePreview gets (identity.ts), one activity entry (system, remote-access-changed, the Mac admin,
 *   confirmed), last 200 kept. One durable compare-and-swap write (durableIdentityIO), product encoding, read back.
 * - a supported schema with a validated remote envelope: no-op (bytes unchanged).
 * - Anything else, or an unsafe file or store state: refused, nothing written.
 */
import fs from 'node:fs';
import path from 'node:path';
import {randomBytes,randomUUID} from 'node:crypto';
import {durableIdentityIO,parseIdentityStore,serializeIdentityStore,IDENTITY_RESTORE_FILE,type IdentityIO,type IdentityStore} from './identity.js';
import {IDENTITY_STORE_CHANGED} from './lifecycleStoreIO.js';
import {REGISTERED_LIMITS} from '../shared/contracts/registeredPrincipals.js';

export const ACTIVITY_CAP=200; // identity.ts ACTIVITY_LIMIT (parser refuses more; the product keeps the last 200)
export type RemoteSectionPlan={state:'present'|'absent';storeId:string;revision:number;bytes:string};
/** Always means: nothing was written. */
export class RemoteSectionRefusal extends Error {}
const no=(reason:string):never=>{throw new RemoteSectionRefusal(reason);};

/** §3.4: regular single-link file owned by `uid`, mode 0600, directory 0700, within the Identity budget. */
function checkFiles(directory:string,uid:number){
 const dir=fs.lstatSync(directory,{throwIfNoEntry:false});
 if(!dir||!dir.isDirectory()||dir.isSymbolicLink()||(dir.mode&0o777)!==0o700||dir.uid!==uid)no('The Identity folder is not a private folder (0700, yours).');
 const file=path.join(directory,'store.json'),s=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!s)no('The Identity store does not exist.');
 if(!s!.isFile()||s!.isSymbolicLink()||s!.nlink!==1||s!.uid!==uid||(s!.mode&0o777)!==0o600)no('The Identity store is not a private regular file (0600, one link, yours).');
 if(s!.size>REGISTERED_LIMITS.identityBytes)no('The Identity store is larger than the Identity budget.');
}

/** Read-only: §3.4, §3.5 and the §4 input table. */
export async function planRemoteSection(directory:string,options:{uid?:number;io?:IdentityIO}={}):Promise<RemoteSectionPlan>{
 const io=options.io??durableIdentityIO;
 checkFiles(directory,options.uid??process.getuid!());
 const bytes=await io.read(directory);
 if(bytes===null)return no('The Identity store does not exist.');
 let raw:Record<string,unknown>,store:IdentityStore;
 try{raw=JSON.parse(bytes);store=parseIdentityStore(bytes);}catch{return no('The Identity store does not pass the product parser.');}
 const version=raw.schemaVersion,hasRemote=Object.hasOwn(raw,'remote');
 let state:'present'|'absent';
 if(version===2&&!hasRemote&&Array.isArray(raw.accounts)&&raw.accounts.length===1)state='absent';
 else if(hasRemote&&store.remote)state='present';
 else return no(`The Identity store has an unsupported shape for this step (schemaVersion ${typeof version==='number'?version:'?'}${hasRemote?' with':' without'} a remote section, ${Array.isArray(raw.accounts)?raw.accounts.length:'?'} accounts).`);
 if(store.authRun.state!=='clean')no('The Identity store has an open sign-in run (authRun is not clean); quit zeroOS cleanly first.');
 if(store.recovery!==null)no('The Identity store is in recovery.');
 if(store.accounts[0]?.lifecycle!=='active')no('The Admin account is not active.');
 let evidence:unknown=null;
 try{const e=path.join(directory,IDENTITY_RESTORE_FILE),s=fs.lstatSync(e);if(!s.isFile()||s.isSymbolicLink()||s.size>262144)throw Error();evidence=JSON.parse(fs.readFileSync(e,'utf8'));}
 catch{no('The Identity restore evidence (restore-promotion.json) is missing or unreadable.');}
 if((evidence as {storeId?:unknown})?.storeId!==store.storeId)no('The Identity restore evidence belongs to another store.');
 return {state,storeId:store.storeId,revision:store.revision,bytes};
}

/** §4: exactly the contract's changes, encoded by the product writer with the parser's key order. */
export function withRemoteSection(store:IdentityStore,now:()=>Date=()=>new Date()):string{
 if(store.remote||store.schemaVersion!==2)no('The Identity store already has a phone sign-in section.');
 const admin=store.accounts[0].id;
 const next={...store,schemaVersion:3,remote:{version:1 as const,revision:1,blocked:false,userHandle:randomBytes(32).toString('base64url'),credentials:[],invitations:[]},
  revision:store.revision+1,activity:[...store.activity,{id:randomUUID(),at:now().toISOString(),actor:'system' as const,kind:'remote-access-changed' as const,target:admin,result:'confirmed' as const}].slice(-ACTIVITY_CAP)} as IdentityStore;
 return serializeIdentityStore(parseIdentityStore(serializeIdentityStore(next)));
}

/** One-time init. `expected` is the exact bytes the caller planned with; any other bytes refuse. */
export async function initializeRemoteSection(directory:string,expected:string,options:{io?:IdentityIO;uid?:number;frontier?:()=>void;now?:()=>Date}={}):Promise<{changed:boolean;storeId:string;from:number;to:number}>{
 const io=options.io??durableIdentityIO;
 const plan=await planRemoteSection(directory,{io,uid:options.uid});
 if(plan.bytes!==expected)no('The Identity store changed since it was checked.');
 if(plan.state==='present')return {changed:false,storeId:plan.storeId,from:plan.revision,to:plan.revision};
 const old=parseIdentityStore(plan.bytes),bytes=withRemoteSection(old,options.now);
 const parsed=parseIdentityStore(bytes); // never write bytes this build's reader refuses
 if(parsed.schemaVersion!==3||!parsed.remote||parsed.storeId!==old.storeId||parsed.epoch!==old.epoch)no('The new Identity store does not form a valid store.');
 try{options.frontier?.();}catch(error){no(error instanceof Error?error.message:'Refused.');}
 // durableWriteChecked compares the bytes before its temp file and again before the rename; a mismatch leaves the target untouched.
 try{await io.write(directory,bytes,expected);}
 catch(error){if(error instanceof Error&&error.message.startsWith(IDENTITY_STORE_CHANGED))no('The Identity store changed since it was checked.');throw error;}
 // §5: re-read: parses, schemaVersion 3, empty envelope, same storeId and epoch.
 const back=await io.read(directory);if(back!==bytes)throw Error('The Identity store read-back differs.');
 const b=parseIdentityStore(back);
 if(b.schemaVersion!==3||!b.remote||b.remote.credentials.length||b.remote.invitations.length||b.storeId!==old.storeId||b.epoch!==old.epoch)throw Error('The Identity store read-back is not the expected store.');
 return {changed:true,storeId:old.storeId,from:old.revision,to:b.revision};
}
