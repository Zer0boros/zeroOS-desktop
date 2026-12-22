/** Ephemeral handoff capability. No persisted reference can recreate it. */
import type { ConversationCodingOrigin,ConversationWorkRef } from '../shared/contracts/conversationCoding.js';
import type { rootIdentity } from './lifecycleStoreIO.js';
type RootIdentity = Awaited<ReturnType<typeof rootIdentity>>;
export type ConversationAdmission = Readonly<{root:RootIdentity;projectId:string;prompt:string;origin:ConversationCodingOrigin;workRef:ConversationWorkRef;repairTaskId?:string;check:()=>Promise<void>;admitted?:(task:{id:string;submission:string})=>boolean}>;
export type ConversationReservation = object;
const live=new WeakMap<ConversationReservation,{request:ConversationAdmission;expires:number}>();
export function issueConversationReservation(request:ConversationAdmission):ConversationReservation{const token=Object.freeze({});live.set(token,{request,expires:Date.now()+30000});return token;}
export function consumeConversationReservation(token:ConversationReservation):ConversationAdmission{
 const claim=live.get(token);live.delete(token);
 if(!claim||claim.expires<Date.now())throw new Error('Conversation admission reservation is unavailable or expired; use a new user turn.');return claim.request;
}

// Explicit new-target operations use the same one-use, process-local admission
// rule. Saved operation IDs are reconciliation identities, never capabilities.
import {randomUUID} from 'node:crypto';
const seedAdmissions=new Map<string,{root:RootIdentity;source:string;expires:number}>();
export function issueSeedAdmission(root:RootIdentity,source:unknown){
 for(const [id,value]of seedAdmissions)if(value.expires<Date.now())seedAdmissions.delete(id);
 if(seedAdmissions.size>=256)throw new Error('Seed admission capacity reached.');const id='seedop_'+randomUUID();seedAdmissions.set(id,{root,source:JSON.stringify(source),expires:Date.now()+120000});return id;
}
export function consumeSeedAdmission(id:string,root:RootIdentity,source:unknown){
 const value=seedAdmissions.get(id);seedAdmissions.delete(id);if(!value||value.expires<Date.now()||JSON.stringify(value.root)!==JSON.stringify(root)||value.source!==JSON.stringify(source))throw new Error('Seed operation admission expired, refused or unavailable. Read a new proposal; never replay this operation.');
}
