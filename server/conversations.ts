import {PERSONAL_REPLY_LIMITS,PERSONAL_HISTORY_WRITE_FULL,PERSONAL_HISTORY_REPLY_FULL,isEndedEarly,endedEarlyOfReplyId,type EndedEarly} from '../shared/contracts/personalReply.js';
import {applyPersonalChatEdit} from './personalChatEdit.js';
import {type ConversationExperience,conversationInExperience,MAX_CONVERSATION_ID_LENGTH} from '../shared/contracts/conversationExperience.js';
import {currentConversationSection,explicitConversationSection,withConversationSection} from './conversationSection.js';
export {withConversationSection} from './conversationSection.js';
import {serializePersonalContent,personalCaptureRoot,type PersonalCapture} from './personalContentQueue.js';
import {createPersonalProjects} from './personalProjects.js';
import {conversationPartitionAccess,type ContentScope} from './contentPartition.js';
import {type BigIntStats,constants as fsConstants,lstatSync,realpathSync,readFileSync,openSync,fstatSync,closeSync,renameSync} from 'node:fs';
import {parseDocumentResearchView,type DocumentResearchView} from '../shared/contracts/documentResearch.js';
import {validateDocumentEvidence} from './chatDocumentEvidence.js';
import {parseArchiveCause,type ArchiveCause} from '../shared/contracts/conversationLifecycle.js';
import {EXPERIENCE_FIELDS,parseExperience,parseExperienceFields,parseInputRef,parseOrganization,type ConversationExperienceFields,type InputRef,type ConversationOrganization} from '../shared/contracts/conversationExperience.js';
import {composeFirstBuildContext} from '../shared/contracts/conversationBuildContext.js';
import {createHash} from 'node:crypto';
import {discardOwnedStage,rootIdentity} from './lifecycleStoreIO.js';
import {issueConversationReservation} from './conversationCodingReservation.js';
import {serverIssuedReferenceConflict} from '../shared/contracts/serverIssuedReferences.js';
import {parseCodingProjectRef,parseConversationWorkRef,codingReferenceId,type CodingProjectRef,type ConversationWorkRef} from '../shared/contracts/conversationCoding.js';
import {generatedDocumentReference, parseGeneratedDocument, parseGeneratedDocumentEntry} from './generatedChatDocument.js';
import {storeGeneratedDocument} from './generatedDocumentLibrary.js';
import type {GeneratedDocument, GeneratedDocumentEntry} from '../shared/contracts/generatedDocument.js';
import { validateChangedDocumentPayloads } from './chatAttachmentValidation.js';
import { purgeClock } from './purgeClock.js';
import { withAssetReferenceMutation } from "./assetReferenceMutation.js";
import { assertHistoricalAssetReferences } from "./assetLifecycle.js";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { ChatRequestOrigin } from "../shared/contracts/chatRequest.js";

import { createContinuationPacket } from "./context.js";
import { readConfig } from "./config.js";
import type { ContinuationPacket, DerivedConversationSummary, DerivedSummaryItem } from "../shared/contracts/context.js";
import type { ConversationRecallAccess, ConversationRecallResult } from "../shared/contracts/recall.js";
import * as conversationRecall from "./conversationRecall.js";
import { projects, conversationProjectRecords, ProjectStateConflict, PROJECT_RECOVERY_MS } from "./projects.js";
import { withProjectArchiveBoundary } from "./projectArchiveBoundary.js";
import { activeConversations, effectiveConversationState, servingConversationState } from "./conversationLifecycle.js";

export type ConversationAccess = "user" | "advanced" | "admin";
export type ConversationRole = "user" | "assistant" | "system";

export type StoredAttachment = {
  id: string;
  name: string;
  kind: "image" | "file";
  dataUrl?: string;
};

export type StoredKnowledgeCitation = {
  ref: string;
  sourceId: string;
  name: string;
  path?: string;
  section?: string;
  chunkId: string;
  ordinal: number;
  page?: number;
  score: number;
  excerpt: string;
  excerptKind?: "complete" | "trimmed";
  sha256: string;
};

export type StoredMessage = {
  /** Personal Imagine only; never a Studio Asset or a filesystem location. */
  personalImageId?: string;
  completionReason?: 'eos' | 'length';
  /** live-typing-1: a phone reply that ended early (Stop, time-out, stall) with the text it had typed. Publisher-only,
   *  like completionReason; never together with completionReason or error. */
  endedEarly?: EndedEarly;
  inputRef?: InputRef;
  workRef?: ConversationWorkRef;
  id: string;
  role: ConversationRole;
  content: string;
  capability?: string;
  createdAt: number;
  attachments?: StoredAttachment[];
  generatedDocument?: GeneratedDocumentEntry;
  imageUrl?: string;
  assetId?: string;
  error?: string;
  model?: string;
  runtime?: string;
  thinkingHidden?: boolean;
  sources?: StoredKnowledgeCitation[];
  research?:DocumentResearchView;
  recallSources?: ConversationRecallResult[];
  // Issuance/attachment only; never a claim of truth or current availability.
  provenanceOrigin?: "server-recorded";
};

export type StoredConversation = ConversationExperienceFields & {
  personalKind?: 'imagine';
  codingProjectRef?: CodingProjectRef;
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  projectId?: string;
  state?: "active" | "archived" | "deleted";
  archivedAt?: number;
  archiveCause?: ArchiveCause;
  deletedAt?: number;
  purgeAfter?: number;
  beforeDeleteState?: "active" | "archived";
  beforeDeleteArchivedAt?: number;
  beforeDeleteArchiveCause?: ArchiveCause;
  pinned?: boolean;
  continuation?: ContinuationPacket;
  messages: StoredMessage[];
};

export type ConversationWorkspace = {
  schemaVersion: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;
  codingSplitVersion?: 1;
  codingLegacySha256?: string;
  organization?: ConversationOrganization;
  revision: number;
  access: ConversationAccess;
  currentId: string;
  conversations: StoredConversation[];
  savedAt: number;
};

export type ConversationViewWorkspace=Omit<ConversationWorkspace,'schemaVersion'|'codingSplitVersion'|'codingLegacySha256'>&{schemaVersion:1|2|3|4|5|6|7};

const seedExperienceAuthority=Symbol('seed-conversation');
const experienceAuthority=Symbol('conversation-experience');
const ACCESS = new Set<ConversationAccess>(["user", "advanced", "admin"]);
const MAX_CONVERSATIONS = 500;
const MAX_MESSAGES_PER_CONVERSATION = 20_000;
const MAX_MESSAGE_CHARS = 250_000;
const MAX_TITLE_CHARS = 240;
const MAX_WORKSPACE_BYTES = 64 * 1024 * 1024;
const MAX_CONTINUATION_SUMMARY_ITEMS = 32;
const SUMMARY_EVIDENCE_CLASSES = new Set<DerivedSummaryItem["evidenceClass"]>([
  "goal", "established-fact", "decision", "constraint", "open-task", "important-entity", "current-state",
]);
const SUMMARY_INTERPRETATIONS = new Set<DerivedSummaryItem["interpretation"]>([
  "derived-classification", "extracted-entity",
]);

const writeChains = new Map<ConversationAccess, Promise<unknown>>();
type GenerationTurn = { origin: ChatRequestOrigin; user: StoredMessage; position: number; token: symbol; projectId?: string; reply?: StoredMessage; fence?:()=>void };
const workbenchPublicationAuthority = Symbol('Conversations Workbench publication');
type ReplyPublication = { token: symbol; message: StoredMessage; workbenchConversationId?: string };
const codingReferenceAuthority=Symbol('Conversations reference issuance');
const codingSessionRemovalAuthority=Symbol('Conversations Coding session removal');
type CodingReferencePublication={authority:symbol;conversationId:string;userMessageId?:string;workRef?:ConversationWorkRef;codingProjectRef?:CodingProjectRef};
const freshRoutingTurns=new Set<string>();
const routingKey=(access:string,c:string,m:string)=>access+'\0'+c+'\0'+m;
export function claimFreshRoutingTurn(access:string,c:string,m:string){const key=routingKey(access,c,m);if(!freshRoutingTurns.delete(key))throw new Error('This turn has no live admission. Not answered — send again.');}
const generationTurns = new Map<string, GenerationTurn>();
export function hasActiveProjectGeneration(projectId: string): boolean {
  return [...generationTurns.values()].some(owner => owner.projectId === projectId);
}
/** 69202 Coding session Delete: in-process fence so no new reply starts while one session is being removed. */
export const CODING_SESSION_REMOVAL_FENCE='This session is being deleted.';
export const CODING_SESSION_ACTIVE_REPLY='An active reply must finish before deleting this session.';
export const CODING_SESSION_RECENTLY_DELETED_REFUSAL='Coding sessions are deleted with Delete in ZER0. They don’t go to Recently Deleted.';
const codingSessionRemovals=new Set<string>();
const removalKey=(access:string,id:string)=>access+'\0'+id;
const activeReply=(access:string,id:string)=>[...generationTurns.values()].some(owner=>owner.origin.access===access&&owner.origin.conversationId===id);
export function fenceCodingSessionRemoval(access:ConversationAccess,id:string){
  const key=removalKey(access,id);
  if(codingSessionRemovals.has(key))throw new ProjectStateConflict(CODING_SESSION_REMOVAL_FENCE);
  if(activeReply(access,id))throw new ProjectStateConflict(CODING_SESSION_ACTIVE_REPLY);
  codingSessionRemovals.add(key);
  let released=false;
  return ()=>{if(!released){released=true;codingSessionRemovals.delete(key);}};
}
export function resetCodingSessionRemovalFencesForTests(){codingSessionRemovals.clear();}

export function protectGenerationTurn(origin: ChatRequestOrigin, user: StoredMessage, position: number, projectId?: string, fence?:()=>void) {
  if(codingSessionRemovals.has(removalKey(origin.access,origin.conversationId)))throw new ProjectStateConflict(CODING_SESSION_REMOVAL_FENCE);
  const owner: GenerationTurn = { origin, user: structuredClone(user), position, token: Symbol(origin.id), projectId, fence };
  generationTurns.set(origin.id, owner);
  return {
    check:()=>{if(generationTurns.get(origin.id)!==owner)throw new Error('Research turn reservation unavailable.');},
    release: () => { if (generationTurns.get(origin.id) === owner) generationTurns.delete(origin.id); },
    // Only this in-process reservation can authorize the single append. A
    // browser save cannot gain publication authority by copying a reply ID.
    publish: (assistant: StoredMessage, publicationCheck?:()=>Promise<void>) => {
      // Freeze the issued bundle before entering the queue. The caller's
      // recovery copy stays unmarked if atomic publication fails.
      const { generatedDocument, ...reply } = assistant;
      const file = generatedDocument === undefined ? undefined : parseGeneratedDocument(generatedDocument);
      const issued = cleanMessage({ ...structuredClone(reply), provenanceOrigin: 'server-recorded',
        ...(file ? { generatedDocument: generatedDocumentReference(file) } : {}) });
      return mutateWorkspace(origin.access, async current => {
        await publicationCheck?.();
        if (generationTurns.get(origin.id) !== owner || issued.role !== 'assistant') throw new Error('Reply ownership is no longer available.');
        const target = current.conversations.find(c => c.id === origin.conversationId);
        if (!target) throw new Error('Reply destination is missing; it will not be recreated.');
        if (owner.reply) {
          if (!isDeepStrictEqual(owner.reply, issued)) throw new Error('Reply identity conflict.');
          return undefined;
        }
        if (target.messages.some(message => message.id === issued.id)) throw new Error('Reply identity conflict.');
        if (file) await storeGeneratedDocument(file, owner.fence ?? (() => {}));
        return { currentId: current.currentId, conversations: current.conversations.map(c => c === target
          ? { ...c, updatedAt: Date.now(), messages: [...c.messages, issued] } : c) };
      }, undefined, { token: owner.token, message: issued }, undefined, origin.conversationId,
      undefined, undefined, undefined, undefined, undefined, undefined, issued.generatedDocument ? owner.fence : undefined);
    },
  };
}

export async function publishWorkbenchVersion(input: {
  access: ConversationAccess;
  conversationId: string;
  expectedRevision: number;
  user: StoredMessage;
  assistant: Omit<StoredMessage, 'generatedDocument'>;
  file: GeneratedDocument;
  check: () => void;
  verifySource: (current: ConversationWorkspace) => Promise<void>;
}) {
  const { access, conversationId, expectedRevision, check } = input;
  const file = parseGeneratedDocument(input.file);
  const user = cleanMessage(input.user);
  const reply = cleanMessage({ ...input.assistant, provenanceOrigin: 'server-recorded',
    generatedDocument: generatedDocumentReference(file) });
  const publication = { token: workbenchPublicationAuthority, message: reply, workbenchConversationId: conversationId };
  return mutateWorkspace(access, async current => {
    await input.verifySource(current);
    const selected = current.conversations.find(chat => chat.id === conversationId && (chat.experience ?? 'zeroos') === 'zeroos');
    if (!selected || user.id === reply.id || selected.messages.some(message => message.id === user.id || message.id === reply.id) ||
        user.role !== 'user' || reply.role !== 'assistant') throw new Error('The Workbench source is unavailable.');
    await storeGeneratedDocument(file, check);
    return { currentId: current.currentId, conversations: current.conversations.map(chat => chat === selected
      ? { ...chat, messages: [...chat.messages, user, reply], updatedAt: reply.createdAt } : chat) };
  }, expectedRevision, publication, undefined, conversationId, undefined, undefined, undefined,
  undefined, undefined, undefined, check);
}

export class WorkspaceConflict extends Error {
  readonly code = "CONVERSATION_CONFLICT";
  constructor(readonly expectedRevision: number, readonly currentRevision: number,
    message = "This workspace changed on the server. Export your unsaved copy before loading the server version.") {
    super(message);
  }
}
export function requireRevision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error("expectedRevision must be a non-negative safe integer.");
  }
  return value;
}

/** Every canonical writer must read and commit within this boundary. */
export async function mutateWorkspace(
  access: ConversationAccess,
  transform: (current: ConversationWorkspace) => { conversations: unknown; currentId: unknown } | undefined | Promise<{ conversations: unknown; currentId: unknown } | undefined>,
  expectedRevision?: number,
  publication?: ReplyPublication,
  requireActiveProjectId?: string,
  requireActiveConversationId?: string,
  lifecycleTransitionId?: string,
  codingPublication?: CodingReferencePublication,
  codingLifecycleCheck?: () => Promise<void>,
  experienceIssuance?: symbol,
  inputIssuance?:{conversationId:string;userMessageId:string;ref:InputRef},
  organizationIssuance?:{value?:ConversationOrganization;removal?:boolean;sectionRemoval?:boolean;conversationIds?:Set<string>},
  contentGuard?:()=>void,
  sessionRemoval?:{authority:symbol;conversationId:string},
): Promise<ConversationWorkspace> {
  return serializeWorkspace(writeChains,access,() => withProjectArchiveBoundary(() => withAssetReferenceMutation(async () => {
    contentGuard?.();
    const { workspace: current } = await loadWorkspace(access);
    if (expectedRevision !== undefined && current.revision !== expectedRevision) {
      throw new WorkspaceConflict(expectedRevision, current.revision);
    }
    if (current.revision === Number.MAX_SAFE_INTEGER) throw new Error("Workspace revision exhausted.");
    await projects.list(); // Retain existing owner directory initialization before a conversation commit.
    const projectRecords = await conversationProjectRecords();
    if (requireActiveProjectId && !projectRecords.some(project => project.id === requireActiveProjectId && (!project.experience||project.experience===(current.conversations.find(c=>c.id===requireActiveConversationId)?.experience??currentConversationSection())) && project.state === "active"))
      throw new ProjectStateConflict("Project is unavailable for a new reply. Restore the Project first.");
    if (requireActiveConversationId) {
      const destination = current.conversations.find(item => item.id === requireActiveConversationId);
      if (!destination || effectiveConversationState(destination, projectRecords) !== "active")
        throw new ProjectStateConflict("Archived conversations cannot receive a reply. Restore this chat first.");
    }
    const relevantIds = new Set<string>([
      ...current.conversations.flatMap(c => c.projectId ? [c.projectId] : []),
      ...(requireActiveProjectId ? [requireActiveProjectId] : []),
    ]);
    // A transform may mutate its argument. Keep the canonical before-image
    // isolated so in-place callers cannot rewrite the comparison authority.
    const changed = await transform(structuredClone(current));
    if (!changed) return current;
    const workspace = cleanWorkspace(access, changed.conversations, changed.currentId);
    const sectionOnly=(before:StoredConversation,after:StoredConversation|undefined)=>{
      if(!organizationIssuance?.sectionRemoval||!after||!organizationIssuance.conversationIds?.has(before.id))return false;
      const restored={...after};
      if(Object.hasOwn(before,'sectionId'))restored.sectionId=before.sectionId;
      else delete restored.sectionId;
      return isDeepStrictEqual(restored,before);
    };
    const issuance=codingPublication?.authority===codingReferenceAuthority?codingPublication:undefined;
    if(issuance?.codingProjectRef){
      const {assertCodingFolderCanLink}=await import('./codingSessionDelete.js');
      await assertCodingFolderCanLink((await readConfig()).dataRoot,issuance.codingProjectRef.codingProjectId);
    }
    // Only the dedicated Coding session Delete may drop exactly one recorded ZER0 row.
    const removal=sessionRemoval?.authority===codingSessionRemovalAuthority?sessionRemoval:undefined;
    const removing=(before:StoredConversation)=>!!removal&&before.id===removal.conversationId&&before.experience==='zer0'&&before.state!=='deleted';
    for(const before of current.conversations)if(EXPERIENCE_FIELDS.some(k=>Object.hasOwn(before,k))&&!workspace.conversations.some(c=>c.id===before.id)&&!removing(before))throw new WorkspaceConflict(current.revision,current.revision,'Use Recently Deleted to remove a conversation; server-issued fields must be retained.');
    for(const after of workspace.conversations){
      const before=current.conversations.find(c=>c.id===after.id);
      for(const key of EXPERIENCE_FIELDS){
        if(isDeepStrictEqual(after[key],before?.[key]))continue;
        const newExperience=!before&&(key==='experience'&&experienceIssuance===experienceAuthority||experienceIssuance===seedExperienceAuthority&&(key==='experience'||key==='forkRef'&&after.forkRef?.kind==='code-copy'));
        const organized=!!organizationIssuance?.conversationIds?.has(after.id)&&(['sectionId','sortOrder','readState'] as string[]).includes(key);
        if(!newExperience&&!organized)throw new WorkspaceConflict(current.revision,current.revision,'Conversation experience and future fields are server-issued.');
      }
    }
    if(organizationIssuance?.value){workspace.organization=parseOrganization(organizationIssuance.value);workspace.schemaVersion=5;}
    else if(current.organization)workspace.organization=structuredClone(current.organization);
    const conflict=serverIssuedReferenceConflict(current.conversations.filter(c=>!removing(c)) as unknown as Parameters<typeof serverIssuedReferenceConflict>[0],workspace.conversations as unknown as Parameters<typeof serverIssuedReferenceConflict>[1],['workRef','inputRef'],(id,index,before,after)=>
      !!issuance?.workRef&&id===issuance.conversationId&&after.id===issuance.userMessageId&&isDeepStrictEqual(after,{...before,workRef:issuance.workRef})||!!inputIssuance&&id===inputIssuance.conversationId&&after.id===inputIssuance.userMessageId&&isDeepStrictEqual(after,{...before,inputRef:inputIssuance.ref}));
    if(conflict)throw new WorkspaceConflict(current.revision,current.revision,conflict);
    for(const after of workspace.conversations){
      const before=current.conversations.find(c=>c.id===after.id);
      if(!isDeepStrictEqual(after.codingProjectRef,before?.codingProjectRef)&&!(issuance?.codingProjectRef&&after.id===issuance.conversationId&&isDeepStrictEqual(after.codingProjectRef,issuance.codingProjectRef)))
        throw new WorkspaceConflict(current.revision,current.revision,'Coding association is server-issued; general saves cannot change it.');
    }
    if(lifecycleTransitionId&&current.conversations.find(c=>c.id===lifecycleTransitionId)?.messages.some(m=>m.workRef)&&!(organizationIssuance&&!organizationIssuance.removal&&(!current.conversations.find(c=>c.id===lifecycleTransitionId)?.state||current.conversations.find(c=>c.id===lifecycleTransitionId)?.state==='active'))){
      if(!codingLifecycleCheck)throw new WorkspaceConflict(current.revision,current.revision,'Linked work requires verified lifecycle eligibility.');
      await codingLifecycleCheck();
    }
    if(current.schemaVersion>=4)workspace.schemaVersion=Math.max(current.schemaVersion,workspace.schemaVersion) as ConversationWorkspace['schemaVersion'];
    validateChangedDocumentPayloads(current, { conversations: changed.conversations as StoredConversation[] }, access, workspace.currentId, current.revision);
    for (const before of current.conversations) {
      const after = workspace.conversations.find(item => item.id === before.id);
      if (!after && removing(before) && !before.projectId) continue;
      if (!after && removing(before) && before.projectId) {
        const parent=projectRecords.find(p=>p.id===before.projectId&&(!p.experience||p.experience==='zer0'));
        if(parent?.state!=='active')throw new ProjectStateConflict('Restore the parent Project explicitly before deleting this session.');
        continue;
      }
      if (!after) throw new ProjectStateConflict("Canonical chats must enter Recently Deleted before any future permanent removal.");
      // Untouched records retain their raw lifecycle marker. Invalid records
      // remain ineligible, but cannot veto an unrelated authorized mutation.
      if (isDeepStrictEqual(after, before)) continue;
      const beforeState = effectiveConversationState(before, projectRecords);
      if (after && before.id !== lifecycleTransitionId && !isDeepStrictEqual(
        { state: before.state, archivedAt: before.archivedAt, archiveCause: before.archiveCause, deletedAt: before.deletedAt, purgeAfter: before.purgeAfter, beforeDeleteState: before.beforeDeleteState, beforeDeleteArchivedAt: before.beforeDeleteArchivedAt, beforeDeleteArchiveCause: before.beforeDeleteArchiveCause },
        { state: after.state, archivedAt: after.archivedAt, archiveCause: after.archiveCause, deletedAt: after.deletedAt, purgeAfter: after.purgeAfter, beforeDeleteState: after.beforeDeleteState, beforeDeleteArchivedAt: after.beforeDeleteArchivedAt, beforeDeleteArchiveCause: after.beforeDeleteArchiveCause }))
        throw new ProjectStateConflict("Conversation lifecycle changes require an explicit Archive or Restore action.");
      if (beforeState !== "active" && before.id !== lifecycleTransitionId && !sectionOnly(before,after))
        throw new ProjectStateConflict("Archived or deleted conversations are read-only. Restore before changing this chat.");
    }
    for (const after of workspace.conversations) {
      const before = current.conversations.find(item => item.id === after.id);
      if (!before && after.state !== undefined)
        throw new ProjectStateConflict("New conversation lifecycle state requires an explicit transition.");
      if (!before || !isDeepStrictEqual(after, before)) effectiveConversationState(after, projectRecords);
    }
    for (const conversation of workspace.conversations) if (conversation.projectId) relevantIds.add(conversation.projectId);
    if (relevantIds.size) {
      const archivedProjects=(await conversationProjectRecords()).filter(p=>p.state!=='active');
      const archived=(c:StoredConversation)=>archivedProjects.some(p=>p.id===c.projectId&&(!p.experience||p.experience===(c.experience??'zeroos')));
      for (const before of current.conversations) {
        if (!before.projectId || !archived(before)) continue;
        const after = workspace.conversations.find(item => item.id === before.id);
        if (!isDeepStrictEqual(after, before) && before.id !== lifecycleTransitionId && !sectionOnly(before,after)) {
          throw new ProjectStateConflict("Archived or deleted Project conversations are read-only. Restore the Project first.");
        }
      }
      for (const after of workspace.conversations) {
        if (!after.projectId || !archived(after)) continue;
        const before = current.conversations.find(item => item.id === after.id);
        if (!isDeepStrictEqual(after, before) && after.id !== lifecycleTransitionId && !(before&&sectionOnly(before,after))) {
          throw new ProjectStateConflict("Archived or deleted Projects cannot gain new conversations. Restore the Project first.");
        }
      }
    }
    let published: { owner: GenerationTurn; reply: StoredMessage } | undefined;
    for (const owner of generationTurns.values()) {
      const { origin, user, position } = owner;
      if (origin.access !== access) continue;
      const messages = workspace.conversations.find(c => c.id === origin.conversationId)?.messages;
      const publishing = publication?.token === owner.token && !owner.reply;
      const reply = publishing ? cleanMessage(publication.message) : owner.reply;
      const issuedCoding=codingPublication?.authority===codingReferenceAuthority&&codingPublication.conversationId===origin.conversationId&&codingPublication.userMessageId===user.id&&codingPublication.workRef;
      const protectedUser=issuedCoding?{...user,workRef:issuedCoding}:user;
      if (!isDeepStrictEqual(messages?.[position], protectedUser) || messages?.length !== position + 1 + (reply ? 1 : 0)
        || (reply && !isDeepStrictEqual(messages?.[position + 1], reply))) {
        throw new WorkspaceConflict(current.revision, current.revision,
          'This conversation has an outstanding reply. Your changes were not saved; keep or export your local copy before loading the server version.');
      }
      if (publishing) published = { owner, reply: reply! };
    }
    preserveCompletion(current, workspace, published ? { conversationId: published.owner.origin.conversationId, reply: published.reply } : undefined);
    const workbenchReply = publication?.token === workbenchPublicationAuthority && publication.workbenchConversationId
      ? { origin: { access, conversationId: publication.workbenchConversationId }, reply: publication.message } : undefined;
    preserveProvenance(current, workspace, published ? { origin: published.owner.origin, reply: published.reply } : workbenchReply);
    await assertHistoricalAssetReferences(current, workspace);
    workspace.revision = current.revision + 1;
    published?.owner.fence?.();
    const fencedDocument = Boolean((published?.reply.generatedDocument || workbenchReply?.reply.generatedDocument) && contentGuard);
    await writeWorkspaceFile(access, workspace, contentGuard, fencedDocument);
    if (!fencedDocument) contentGuard?.();
    // Update the guard before the next queued mutation observes committed bytes.
    if (published) published.owner.reply = published.reply;
    if(codingPublication?.workRef)for(const owner of generationTurns.values())if(owner.origin.access===access&&owner.origin.conversationId===codingPublication.conversationId&&owner.user.id===codingPublication.userMessageId)owner.user={...owner.user,workRef:codingPublication.workRef};
    for(const c of workspace.conversations)if(c.experience==='zer0')for(const m of c.messages)if(m.role==='user'&&!current.conversations.find(old=>old.id===c.id)?.messages.some(old=>old.id===m.id)&&freshRoutingTurns.size<4096)freshRoutingTurns.add(routingKey(access,c.id,m.id));
    // Enqueue derived indexing in canonical commit order; its failure is not a save failure.
    void conversationRecall.indexWorkspace(access, activeConversations(workspace.conversations, projectRecords)).catch(() => undefined);
    return workspace;
  })));
}

/** live-typing-1: a message carries completion metadata (completionReason, or endedEarly on a kept partial reply). */
const completionClaimed = (m: StoredMessage) => m.completionReason !== undefined || m.endedEarly !== undefined;
/** Completion claims belong to the canonical publisher, never to a submitted save.
 * Old editors may omit the field; retain it only on the same exact message binding.
 * Existing history deletion policy is unchanged. */
function preserveCompletion(before: ConversationWorkspace, after: ConversationWorkspace,
  publication?: { conversationId: string; reply: StoredMessage }) {
  const previous = new Map(before.conversations.map(c => [c.id, c]));
  const binding = (m: StoredMessage) => ({ id:m.id, role:m.role, content:m.content, createdAt:m.createdAt, error:m.error, completionReason:m.completionReason, endedEarly:m.endedEarly });
  const reject = () => { throw new WorkspaceConflict(before.revision, before.revision, 'Reply completion metadata cannot be issued or changed through a conversation save.'); };
  for (const conversation of after.conversations) {
    const oldGroups = messagesById(previous.get(conversation.id)?.messages ?? []);
    for (const [id, group] of messagesById(conversation.messages)) {
      const old = oldGroups.get(id) ?? [];
      if (!old.some(completionClaimed) && !group.some(completionClaimed)) continue;
      if (old.length === 0 && group.length === 1 && publication?.conversationId === conversation.id
        && isDeepStrictEqual(publication.reply, group[0])) continue;
      if (old.length !== group.length) reject();
      group.forEach((message, index) => {
        const canonical = old[index];
        if (!canonical) reject();
        // fix-b69188 item 7: copy only a field the canonical message really has. An explicit `completionReason: undefined`
        // on an ended-early reply made writeWorkspaceFile see that Chat row as changed, so every ZER0 save or new chat
        // failed with 'Save one conversation section at a time.' once any Chat held a stopped or timed-out reply.
        if (message.completionReason === undefined && canonical.completionReason !== undefined) message.completionReason = canonical.completionReason;
        if (message.endedEarly === undefined && canonical.endedEarly !== undefined) message.endedEarly = canonical.endedEarly;
        if (!isDeepStrictEqual(binding(message), binding(canonical))) reject();
        // Keep a finished Coding reply's recorded model attached to its original turn.
        // Older editors can omit these fields. They cannot supply a missing value.
        if (conversation.experience === 'zer0' && canonical.role === 'assistant'
          && canonical.provenanceOrigin === 'server-recorded' && canonical.completionReason !== undefined) {
          for (const key of ['model', 'capability'] as const) {
            if (message[key] !== undefined && message[key] !== canonical[key]) reject();
            if (message[key] === undefined && canonical[key] !== undefined) message[key] = canonical[key];
          }
        }
      });
    }
  }
  if (after.schemaVersion < 7 && after.conversations.some(c => c.messages.some(completionClaimed))) after.schemaVersion = 7;
}

function hasProvenance(message: StoredMessage): boolean {
  return Boolean(message.generatedDocument || message.research || message.provenanceOrigin || message.sources?.length || message.recallSources?.length);
}

function provenanceBinding(message: StoredMessage) {
  return { role: message.role, content: message.content,
    research:message.research, generatedDocument:message.generatedDocument, sources: message.sources ?? [], recallSources: message.recallSources ?? [], provenanceOrigin: message.provenanceOrigin };
}

function messagesById(messages: StoredMessage[]): Map<string, StoredMessage[]> {
  const groups = new Map<string, StoredMessage[]>();
  for (const message of messages) {
    const group = groups.get(message.id);
    if (group) group.push(message); else groups.set(message.id, [message]);
  }
  return groups;
}

/** All general writers preserve existing attachments; only the S02 capability
 * may introduce a new issued reply. Absence/deletion is allowed by the existing
 * history policy, but a later save cannot resurrect that binding. */
function preserveProvenance(before: ConversationWorkspace, after: ConversationWorkspace,
  publication?: { origin: Pick<ChatRequestOrigin, 'access' | 'conversationId'>; reply: StoredMessage }) {
  const previous = new Map(before.conversations.map(c => [c.id, c]));
  const reject = () => { throw new WorkspaceConflict(before.revision, before.revision,
    'Source claims cannot be added, changed, removed or attached to different reply text through a conversation save. Your changes were not saved; keep or export your local copy before loading the server version.'); };
  for (const conversation of after.conversations) {
    if (isDeepStrictEqual(previous.get(conversation.id), conversation)) continue;
    const oldGroups = messagesById(previous.get(conversation.id)?.messages ?? []);
    for (const [id, group] of messagesById(conversation.messages)) {
      const old = oldGroups.get(id) ?? [];
      if (!group.some(hasProvenance) && !old.some(hasProvenance)) continue;
      if (old.length > 1 || group.length > 1) {
        // Historical duplicate IDs remain readable. No arbitrary find()/first
        // match may authorize a changed or expanded ambiguous attachment. Only
        // an exact ordered binding-group round-trip can retain omitted origins.
        const retained = group.map((message, index) => ({ ...message,
          provenanceOrigin: message.provenanceOrigin ?? old[index]?.provenanceOrigin,
          generatedDocument: message.generatedDocument ?? old[index]?.generatedDocument }));
        if (!isDeepStrictEqual(old.map(provenanceBinding), retained.map(provenanceBinding))) reject();
        group.forEach((message, index) => {
          message.provenanceOrigin = retained[index].provenanceOrigin;
          if (retained[index].generatedDocument !== undefined) message.generatedDocument = retained[index].generatedDocument;
        });
        continue;
      }
      const message = group[0];
      const canonical = old[0];
      if (!canonical) {
        if (publication?.origin.access === after.access
          && publication.origin.conversationId === conversation.id
          && isDeepStrictEqual(publication.reply, message)) continue;
        reject();
      }
      // Older clients may omit the additive field, but cannot issue or replace
      // it. The stable canonical record, not the submitted flag, is authority.
      if (message.provenanceOrigin === undefined) message.provenanceOrigin = canonical.provenanceOrigin;
      if (message.generatedDocument === undefined && canonical.generatedDocument !== undefined) message.generatedDocument = canonical.generatedDocument;
      if (!isDeepStrictEqual(provenanceBinding(canonical), provenanceBinding(message))) reject();
    }
  }
}

export function parseConversationAccess(value: unknown): ConversationAccess {
  if (typeof value === "string" && ACCESS.has(value as ConversationAccess)) {
    return value as ConversationAccess;
  }
  throw new Error("Conversation access must be user, advanced, or admin.");
}

async function workspaceDir(): Promise<string> {
  const config = await readConfig();
  return path.join(config.dataRoot, "conversations");
}

export async function workspacePath(access: ConversationAccess): Promise<string> {
  return path.join(await workspaceDir(), `${access}.json`);
}

function cleanString(value: unknown, field: string, max: number, allowEmpty = false): string {
  if (typeof value !== "string") throw new Error(`${field} must be text.`);
  if (!allowEmpty && value.length === 0) throw new Error(`${field} cannot be empty.`);
  if (value.length > max) throw new Error(`${field} is too large.`);
  return value;
}

function cleanNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${field} must be a finite number.`);
  }
  return value;
}

function cleanAttachment(value: unknown): StoredAttachment {
  if (!value || typeof value !== "object") throw new Error("Attachment is invalid.");
  const item = value as Record<string, unknown>;
  const kind = item.kind;
  if (kind !== "image" && kind !== "file") throw new Error("Attachment kind is invalid.");

  const result: StoredAttachment = {
    id: cleanString(item.id, "Attachment id", 200),
    name: cleanString(item.name, "Attachment name", 1_000),
    kind,
  };

  if (item.dataUrl !== undefined) {
    result.dataUrl = cleanString(item.dataUrl, "Attachment data", 16 * 1024 * 1024, true);
  }

  return result;
}

function cleanKnowledgeCitation(value: unknown): StoredKnowledgeCitation {
  if (!value || typeof value !== "object") throw new Error("Knowledge citation is invalid.");
  const item = value as Record<string, unknown>;
  const text = (field: string, max: number) => cleanString(item[field], `Knowledge citation ${field}`, max);
  const result: StoredKnowledgeCitation = {
    ref: text("ref", 20),
    sourceId: text("sourceId", 240),
    name: text("name", 1_000),
    chunkId: text("chunkId", 240),
    ordinal: cleanNumber(item.ordinal, "Knowledge citation ordinal"),
    score: cleanNumber(item.score, "Knowledge citation score"),
    excerpt: text("excerpt", 4_000),
    sha256: text("sha256", 128),
  };
  result.path = typeof item.path === "string" && item.path.length <= 2_000 ? item.path : result.name;
  if (typeof item.section === "string" && item.section.length <= 500) result.section = item.section;
  if (item.page !== undefined) result.page = cleanNumber(item.page, "Knowledge citation page");
  if (item.excerptKind === "complete" || item.excerptKind === "trimmed") result.excerptKind = item.excerptKind;
  return result;
}

function cleanMessage(value: unknown): StoredMessage {
  if (!value || typeof value !== "object") throw new Error("Conversation message is invalid.");
  const item = value as Record<string, unknown>;
  const role = item.role;
  if (role !== "user" && role !== "assistant" && role !== "system") {
    throw new Error("Conversation message role is invalid.");
  }

  const result: StoredMessage = {
    id: cleanString(item.id, "Message id", 200),
    role,
    content: cleanString(item.content, "Message content", MAX_MESSAGE_CHARS, true),
    createdAt: cleanNumber(item.createdAt, "Message createdAt"),
  };

  if(Object.hasOwn(item,'completionReason')){if(role!=='assistant'||(item.completionReason!=='eos'&&item.completionReason!=='length')||item.error!==undefined)throw new Error('Invalid assistant completion metadata.');result.completionReason=item.completionReason;}
  // live-typing-1 R-1: the marker is the reply id's suffix (endedEarlyOfReplyId); `endedEarly` is derived from it on every
  // read and never written (writeWorkspaceAt drops it). An explicit field must agree with the id.
  {const marked=role==='assistant'&&!Object.hasOwn(item,'completionReason')&&item.error===undefined?endedEarlyOfReplyId(item.id):undefined;
   if(Object.hasOwn(item,'endedEarly')){if(role!=='assistant'||!isEndedEarly(item.endedEarly)||Object.hasOwn(item,'completionReason')||item.error!==undefined||item.endedEarly!==marked)throw new Error('Invalid assistant completion metadata.');}
   if(marked)result.endedEarly=marked;}
  if(Object.hasOwn(item,'workRef')){if(role!=='user')throw new Error('Coding work reference requires a user turn.');result.workRef=parseConversationWorkRef(item.workRef);}
  if (typeof item.capability === "string" && item.capability.length <= 100) {
    result.capability = item.capability;
  }
  if (typeof item.imageUrl === "string" && item.imageUrl.length <= 16 * 1024 * 1024) {
    result.imageUrl = item.imageUrl;
  }
  if (typeof item.assetId === "string" && /^asset_img_[a-z0-9]+$/.test(item.assetId)) {
    result.assetId = item.assetId;
  }
  if (typeof item.error === "string" && item.error.length <= 10_000) {
    result.error = item.error;
  }
  if (typeof item.model === "string" && item.model.length <= 500) {
    result.model = item.model;
  }
  if (typeof item.runtime === "string" && item.runtime.length <= 100) {
    result.runtime = item.runtime;
  }
  if (typeof item.thinkingHidden === "boolean") {
    result.thinkingHidden = item.thinkingHidden;
  }
  if(item.research!==undefined){result.research=parseDocumentResearchView(item.research);validateDocumentEvidence(result.research.evidence);}
  if (Array.isArray(item.sources)) {
    result.sources = item.sources.slice(0, 12).map(cleanKnowledgeCitation);
  }
  if (Array.isArray(item.recallSources)) {
    result.recallSources = item.recallSources.slice(0, 12).map(cleanRecallSource);
  }
  if (item.provenanceOrigin !== undefined) {
    if (item.provenanceOrigin !== 'server-recorded') throw new Error('Provenance origin is invalid.');
    result.provenanceOrigin = 'server-recorded';
  }
  if (Object.hasOwn(item, 'generatedDocument') && item.generatedDocument !== undefined) {
    if (role !== 'assistant' || item.error !== undefined) throw new Error('A generated document requires a finished assistant reply.');
    result.generatedDocument = parseGeneratedDocumentEntry(item.generatedDocument);
  }
  if (Array.isArray(item.attachments)) {
    result.attachments = item.attachments.slice(0, 32).map(cleanAttachment);
  }

  if(Object.hasOwn(item,'inputRef'))result.inputRef=parseInputRef(item.inputRef);
  return result;
}

function cleanRecallSource(value: unknown): ConversationRecallResult {
  if (!value || typeof value !== "object") throw new Error("Conversation recall source is invalid.");
  const item = value as Record<string, unknown>;
  if (
    typeof item.resultId !== "string" || !item.resultId ||
    typeof item.conversationId !== "string" || !item.conversationId ||
    typeof item.conversationTitle !== "string" ||
    !Array.isArray(item.sourceMessageIds) || !item.sourceMessageIds.every((id) => typeof id === "string") ||
    typeof item.matchedMessageId !== "string" ||
    typeof item.timestamp !== "number" || !Number.isFinite(item.timestamp) ||
    (item.role !== "user" && item.role !== "assistant") ||
    typeof item.excerpt !== "string" ||
    typeof item.score !== "number" || !Number.isFinite(item.score) ||
    typeof item.rank !== "number" || !Number.isFinite(item.rank) ||
    (item.matchType !== "text" && item.matchType !== "semantic" && item.matchType !== "hybrid") ||
    (item.semanticSimilarity !== undefined && (typeof item.semanticSimilarity !== "number" || !Number.isFinite(item.semanticSimilarity) || item.semanticSimilarity < -1 || item.semanticSimilarity > 1)) ||
    (item.lexicalScore !== undefined && (typeof item.lexicalScore !== "number" || !Number.isFinite(item.lexicalScore)))
  ) throw new Error("Conversation recall source fields are invalid.");
  const continuation = item.continuation;
  return {
    resultId: item.resultId,
    conversationId: item.conversationId,
    conversationTitle: item.conversationTitle,
    sourceMessageIds: item.sourceMessageIds.slice(0, 12) as string[],
    matchedMessageId: item.matchedMessageId,
    timestamp: item.timestamp,
    role: item.role,
    excerpt: item.excerpt.slice(0, 2_000),
    score: item.score,
    rank: item.rank,
    matchType: item.matchType,
    ...(typeof item.semanticSimilarity === "number" ? { semanticSimilarity: item.semanticSimilarity } : {}),
    ...(typeof item.lexicalScore === "number" ? { lexicalScore: item.lexicalScore } : {}),
    ...(item.access === "user" || item.access === "advanced" || item.access === "admin"
      ? { access: item.access as ConversationRecallAccess }
      : {}),
    ...(typeof item.projectId === "string" ? { projectId: item.projectId } : {}),
    ...(continuation && typeof continuation === "object" && typeof (continuation as Record<string, unknown>).sourceConversationId === "string"
      ? { continuation: { sourceConversationId: (continuation as Record<string, unknown>).sourceConversationId as string } }
      : {}),
  };
}

function cleanContinuation(value: unknown): ContinuationPacket | undefined {
  if (!value || typeof value !== "object") return undefined;
  const item = value as Record<string, unknown>;
  const summary = item.summary;
  const provenance = item.provenance;
  if (
    item.schemaVersion !== 1 ||
    typeof item.sourceConversationId !== "string" ||
    item.sourceConversationId.length === 0 ||
    item.sourceConversationId.length > 200 ||
    typeof item.generatedAt !== "number" ||
    !Number.isFinite(item.generatedAt) ||
    !summary ||
    typeof summary !== "object" ||
    !provenance ||
    typeof provenance !== "object"
  ) return undefined;
  const summaryItem = summary as Record<string, unknown>;
  const summaryProvenance = summaryItem.provenance;
  if (
    (summaryItem.schemaVersion !== 1 && summaryItem.schemaVersion !== 2) ||
    typeof summaryItem.createdAt !== "number" ||
    !Number.isFinite(summaryItem.createdAt) ||
    !Array.isArray(summaryItem.sourceMessageIds) ||
    summaryItem.sourceMessageIds.length > MAX_MESSAGES_PER_CONVERSATION ||
    !summaryItem.sourceMessageIds.every((value) => typeof value === "string" && value.length > 0 && value.length <= 200) ||
    new Set(summaryItem.sourceMessageIds).size !== summaryItem.sourceMessageIds.length ||
    !Array.isArray(item.recentTurns) ||
    (summaryProvenance as Record<string, unknown> | undefined)?.authoritative !== false ||
    (summaryProvenance as Record<string, unknown> | undefined)?.derived !== true ||
    (provenance as Record<string, unknown>).authoritative !== false ||
    (provenance as Record<string, unknown>).derived !== true
  ) return undefined;

  const turns = item.recentTurns as unknown[];
  const cleanStrings = (entry: unknown) => (entry as unknown[])
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.slice(0, 1_000))
    .slice(0, 12);
  const cleanTurns = turns
    .filter((turn): turn is Record<string, unknown> => Boolean(turn) && typeof turn === "object")
    .filter((turn) => typeof turn.sourceMessageId === "string" && turn.sourceMessageId.length > 0 && turn.sourceMessageId.length <= 200 && (turn.role === "user" || turn.role === "assistant") && typeof turn.content === "string")
    .slice(0, 12)
    .map((turn) => ({
      sourceMessageId: turn.sourceMessageId as string,
      role: turn.role as "user" | "assistant",
      content: (turn.content as string).trim().replace(/\s+/g, " ").slice(0, 1_000),
    }));
  let cleanSummary: DerivedConversationSummary;
  const sourceConversationId = typeof summaryItem.sourceConversationId === "string" && summaryItem.sourceConversationId === item.sourceConversationId
    ? { sourceConversationId: summaryItem.sourceConversationId }
    : {};
  const cleanProvenance = {
    source: summaryProvenance && (summaryProvenance as Record<string, unknown>).source === "conversation-continuation"
      ? "conversation-continuation" as const
      : "conversation-compaction" as const,
    authoritative: false as const,
    derived: true as const,
  };
  if (summaryItem.schemaVersion === 1) {
    const fields = summaryItem.fields;
    if (!fields || typeof fields !== "object") return undefined;
    const fieldRecord = fields as Record<string, unknown>;
    const arrays = [
      fieldRecord.establishedFacts,
      fieldRecord.decisions,
      fieldRecord.constraints,
      fieldRecord.openTasks,
      fieldRecord.importantEntities,
      fieldRecord.relevantSourceReferences,
      fieldRecord.recentUnresolvedDetails,
    ];
    if (!arrays.every((entry) => Array.isArray(entry) && entry.every((field) => typeof field === "string" || (field && typeof field === "object")))) return undefined;
    // Schema v1 has no reliable item-to-message role mapping. Preserve it for
    // compatibility, but the context renderer omits its ambiguous field text.
    cleanSummary = {
      schemaVersion: 1,
      ...sourceConversationId,
      sourceMessageIds: [...summaryItem.sourceMessageIds] as string[],
      createdAt: summaryItem.createdAt,
      fields: {
        goal: typeof fieldRecord.goal === "string" ? fieldRecord.goal.slice(0, 1_000) : "",
        establishedFacts: cleanStrings(fieldRecord.establishedFacts),
        decisions: cleanStrings(fieldRecord.decisions),
        constraints: cleanStrings(fieldRecord.constraints),
        openTasks: cleanStrings(fieldRecord.openTasks),
        importantEntities: cleanStrings(fieldRecord.importantEntities),
        currentState: typeof fieldRecord.currentState === "string" ? fieldRecord.currentState.slice(0, 1_000) : "",
        relevantSourceReferences: cleanStrings(fieldRecord.relevantSourceReferences),
        recentUnresolvedDetails: cleanStrings(fieldRecord.recentUnresolvedDetails),
      },
      provenance: cleanProvenance,
    };
  } else {
    if (!Array.isArray(summaryItem.items) || summaryItem.items.length > MAX_CONTINUATION_SUMMARY_ITEMS) return undefined;
    const coverage = new Set(summaryItem.sourceMessageIds as string[]);
    const cleanedItems: DerivedSummaryItem[] = [];
    for (const candidate of summaryItem.items) {
      if (!candidate || typeof candidate !== "object") return undefined;
      const summaryField = candidate as Record<string, unknown>;
      if (
        typeof summaryField.sourceMessageId !== "string" ||
        !coverage.has(summaryField.sourceMessageId) ||
        (summaryField.sourceRole !== "user" && summaryField.sourceRole !== "assistant") ||
        !SUMMARY_EVIDENCE_CLASSES.has(summaryField.evidenceClass as DerivedSummaryItem["evidenceClass"]) ||
        !SUMMARY_INTERPRETATIONS.has(summaryField.interpretation as DerivedSummaryItem["interpretation"]) ||
        typeof summaryField.excerpt !== "string" ||
        summaryField.normalized !== true
      ) return undefined;
      const normalized = summaryField.excerpt.trim().replace(/\s+/g, " ").slice(0, 1_000);
      if (!normalized) return undefined;
      cleanedItems.push({
        sourceMessageId: summaryField.sourceMessageId,
        sourceRole: summaryField.sourceRole,
        evidenceClass: summaryField.evidenceClass as DerivedSummaryItem["evidenceClass"],
        interpretation: summaryField.interpretation as DerivedSummaryItem["interpretation"],
        excerpt: normalized,
        normalized: true,
      });
    }
    cleanSummary = {
      schemaVersion: 2,
      ...sourceConversationId,
      sourceMessageIds: [...summaryItem.sourceMessageIds] as string[],
      createdAt: summaryItem.createdAt,
      items: cleanedItems,
      provenance: cleanProvenance,
    };
  }
  return {
    schemaVersion: 1,
    sourceConversationId: item.sourceConversationId,
    generatedAt: item.generatedAt,
    summary: cleanSummary,
    recentTurns: cleanTurns,
    provenance: {
      source: (provenance as Record<string, unknown>).source === "conversation-compaction" ? "conversation-compaction" : "conversation-continuation",
      authoritative: false,
      derived: true,
    },
  };
}

function cleanConversation(value: unknown): StoredConversation {
  if (!value || typeof value !== "object") throw new Error("Conversation is invalid.");
  const item = value as Record<string, unknown>;
  if (!Array.isArray(item.messages)) throw new Error("Conversation messages must be an array.");
  const messages = item.messages;
  if (messages.length > MAX_MESSAGES_PER_CONVERSATION) {
    throw new Error("Conversation contains too many messages.");
  }

  const result: StoredConversation = {
    id: cleanString(item.id, "Conversation id", MAX_CONVERSATION_ID_LENGTH),
    title: cleanString(item.title, "Conversation title", MAX_TITLE_CHARS, true),
    createdAt: cleanNumber(item.createdAt, "Conversation createdAt"),
    updatedAt: cleanNumber(item.updatedAt, "Conversation updatedAt"),
    messages: messages.map(cleanMessage),
  };

  Object.assign(result,parseExperienceFields(item));
  if(Object.hasOwn(item,'codingProjectRef'))result.codingProjectRef=parseCodingProjectRef(item.codingProjectRef);
  if (Object.hasOwn(item, "projectId") && item.projectId !== undefined) {
    if (typeof item.projectId !== "string" || !item.projectId || item.projectId.length > 200)
      throw new Error("Conversation Project reference is invalid.");
    result.projectId = item.projectId;
  }
  const hasLifecycle = ["state", "archivedAt", "archiveCause", "deletedAt", "purgeAfter", "beforeDeleteState", "beforeDeleteArchivedAt", "beforeDeleteArchiveCause"].some(key => Object.hasOwn(item, key));
  if (hasLifecycle) {
    if (item.state !== "active" && item.state !== "archived" && item.state !== "deleted") throw new Error("Conversation lifecycle state is invalid.");
    result.state = item.state;
    const deletionKeys = ["deletedAt", "purgeAfter", "beforeDeleteState", "beforeDeleteArchivedAt", "beforeDeleteArchiveCause"];
    if (item.state !== "deleted" && deletionKeys.some(key => Object.hasOwn(item, key))) throw new Error("Conversation deletion metadata is invalid.");
    if (item.state === "active") {
      if (Object.hasOwn(item, "archivedAt") || Object.hasOwn(item, "archiveCause")) throw new Error("Active conversation archive metadata is invalid.");
    } else if (item.state === "archived") {
      if (typeof item.archivedAt !== "number" || !Number.isFinite(item.archivedAt) || item.archivedAt < 0) throw new Error("Conversation archivedAt is invalid.");
      result.archivedAt = item.archivedAt;
      result.archiveCause = parseArchiveCause(item.archiveCause,result.projectId);
    } else {
      if (Object.hasOwn(item, "archivedAt") || Object.hasOwn(item, "archiveCause")
        || !Number.isSafeInteger(item.deletedAt) || Number(item.deletedAt) < 0
        || !Number.isSafeInteger(item.purgeAfter) || Number(item.purgeAfter) !== Number(item.deletedAt) + PROJECT_RECOVERY_MS
        || (item.beforeDeleteState !== "active" && item.beforeDeleteState !== "archived"))
        throw new Error("Conversation deletion deadline or prior state is invalid.");
      result.deletedAt = item.deletedAt as number;
      result.purgeAfter = item.purgeAfter as number;
      result.beforeDeleteState = item.beforeDeleteState;
      if (item.beforeDeleteState === "active") {
        if (Object.hasOwn(item, "beforeDeleteArchivedAt") || Object.hasOwn(item, "beforeDeleteArchiveCause"))
          throw new Error("Conversation prior archive metadata is invalid.");
      } else {
        if(typeof item.beforeDeleteArchivedAt!=='number'||!Number.isFinite(item.beforeDeleteArchivedAt)||item.beforeDeleteArchivedAt<0)throw Error('Conversation prior archive metadata is invalid.');
        result.beforeDeleteArchivedAt=item.beforeDeleteArchivedAt;
        result.beforeDeleteArchiveCause=parseArchiveCause(item.beforeDeleteArchiveCause,result.projectId);
      }
    }
  }
  if (typeof item.pinned === "boolean") result.pinned = item.pinned;
  if (item.continuation !== undefined) {
    const continuation = cleanContinuation(item.continuation);
    if (continuation) result.continuation = continuation;
  }

  return result;
}

function cleanWorkspace(
  access: ConversationAccess,
  conversationsValue: unknown,
  currentIdValue: unknown,
): ConversationWorkspace {
  if (!Array.isArray(conversationsValue)) {
    throw new Error("Conversation workspace must contain a conversations array.");
  }
  if (conversationsValue.length > MAX_CONVERSATIONS) {
    throw new Error(`Conversation workspace exceeds ${MAX_CONVERSATIONS} conversations.`);
  }

  const conversations = conversationsValue.map(cleanConversation);
  const ids = new Set<string>();
  for (const conversation of conversations) {
    if (ids.has(conversation.id)) throw new Error("Conversation ids must be unique.");
    ids.add(conversation.id);
  }

  let currentId = typeof currentIdValue === "string" ? currentIdValue : "";
  if (!ids.has(currentId)) currentId = conversations[0]?.id ?? "";

  return {
    schemaVersion: conversations.some(c=>c.messages.some(completionClaimed))?7:conversations.some(c=>c.messages.some(m=>m.research))?6:conversations.some(c=>c.archiveCause?.kind==='member'||c.beforeDeleteArchiveCause?.kind==='member'||EXPERIENCE_FIELDS.some(k=>Object.hasOwn(c,k))||c.messages.some(m=>m.inputRef))?5:conversations.some(c=>c.codingProjectRef||c.messages.some(m=>m.workRef))?4:conversations.some(conversation => conversation.state === "deleted") ? 3 : conversations.some(conversation => conversation.state !== undefined) ? 2 : 1,
    revision: 0,
    access,
    currentId,
    conversations,
    savedAt: Date.now(),
  };
}

export function parseStoredWorkspace(access: ConversationAccess, value: unknown): ConversationWorkspace {
  const parsed = value as Record<string, unknown>;
  if ((parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2 && parsed.schemaVersion !== 3 && parsed.schemaVersion !== 4 && parsed.schemaVersion !== 5 && parsed.schemaVersion !== 6 && parsed.schemaVersion !== 7 && parsed.schemaVersion !== 8) || parsed.access !== access) throw new Error("Stored workspace schema/access is invalid.");
  if(parsed.schemaVersion===8&&(parsed.codingSplitVersion!==1||typeof parsed.codingLegacySha256!=='string'||!/^[a-f0-9]{64}$/.test(parsed.codingLegacySha256)))throw new Error("Invalid Coding store selection.");
  const workspace = cleanWorkspace(access, parsed.conversations, parsed.currentId);
  if (parsed.schemaVersion < workspace.schemaVersion) throw new Error("Legacy workspace cannot contain newer lifecycle state.");
  workspace.schemaVersion = parsed.schemaVersion;
  if(parsed.schemaVersion===8){workspace.codingSplitVersion=1;workspace.codingLegacySha256=parsed.codingLegacySha256 as string;}
  if(Object.hasOwn(parsed,'organization')){if(parsed.schemaVersion!==5&&parsed.schemaVersion!==6&&parsed.schemaVersion!==7&&parsed.schemaVersion!==8)throw new Error('Forward organization in legacy workspace.');workspace.organization=parseOrganization(parsed.organization);}
  // Revisionless v1 files stay untouched until a successful commit.
  workspace.revision = parsed.revision === undefined ? 0 : requireRevision(parsed.revision);
  workspace.savedAt =
    typeof parsed.savedAt === "number" && Number.isFinite(parsed.savedAt)
    ? parsed.savedAt
    : workspace.savedAt;

  return workspace;
}

/** Explicit-root noninitializing reader for integrity, recovery and canonical reference consumers. */
export async function readConversationWorkspaceAt(root:string,access:ConversationAccess){
 const {read}=await import('./lifecycleStoreIO.js');const bytes=await read(root,`conversations/${access}.json`);
 if(bytes===null)return undefined;const primary=parseStoredWorkspace(access,JSON.parse(bytes));
 if(primary.schemaVersion!==8)return primary;
 const {parseProjectsStore}=await import('./projects.js'),anchor=await read(root,'projects/index.json');
 if(!anchor||parseProjectsStore(JSON.parse(anchor)).schemaVersion!==5)throw Error('Coding adoption incomplete; originals preserved.');
 const code=await read(root,`conversations/coding-${access}.json`);if(code===null)throw Error('Selected Coding workspace missing.');
 return combineSectionWorkspaces(primary,parseStoredWorkspace(access,JSON.parse(code)));
}
export async function validateCodingOriginalsAt(root:string){
 const {read}=await import('./lifecycleStoreIO.js'),{parseProjectsStore}=await import('./projects.js');
 const projects=await read(root,'projects/index.json');if(projects===null)return;
 const selected=parseProjectsStore(JSON.parse(projects));if(selected.schemaVersion!==5)return;
 const original=await read(root,'projects/legacy-index.json');if(original===null||createHash('sha256').update(original).digest('hex')!==selected.codingLegacySha256||parseProjectsStore(JSON.parse(original)).schemaVersion===5)throw Error('Original Projects preservation proof invalid.');
 for(const access of ['user','advanced','admin'] as const){
  const bytes=await read(root,`conversations/${access}.json`);if(bytes===null)throw Error('Selected workspace missing.');const current=parseStoredWorkspace(access,JSON.parse(bytes));if(current.schemaVersion!==8)throw Error('Incomplete section selection.');
  const original=await read(root,`conversations/legacy-${access}.json`);if(original===null||createHash('sha256').update(original).digest('hex')!==current.codingLegacySha256||parseStoredWorkspace(access,JSON.parse(original)).schemaVersion===8)throw Error('Original conversation preservation proof invalid.');
  await readConversationWorkspaceAt(root,access);
 }
 await conversationProjectRecords(root);
}

function splitInventoryError() {
  return Object.assign(new Error("Saved chat inventory is incomplete. Review recovery on this computer before changing images."), {status: 409});
}

export async function loadWorkspace(access: ConversationAccess, requireSelectedSplit = false): Promise<{
  exists: boolean;
  workspace: ConversationWorkspace;
  path: string;
}> {
  const file = await workspacePath(access);

  let primaryRead=false;
  try {
    const raw = await fs.readFile(file, "utf8");primaryRead=true;
    const workspace = parseStoredWorkspace(access, JSON.parse(raw));
    if (requireSelectedSplit && workspace.schemaVersion !== 8) throw splitInventoryError();
    if(workspace.schemaVersion===8){
      const anchor=JSON.parse(await fs.readFile(path.join(path.dirname(path.dirname(file)),'projects/index.json'),'utf8').catch(error=>{if(error.code==='ENOENT')throw Error('Coding adoption incomplete; original stores preserved.');throw error;}));if(anchor.schemaVersion!==5||anchor.codingSplitVersion!==1)throw Error('Coding adoption incomplete; original stores preserved.');
      const coding=parseStoredWorkspace(access,JSON.parse(await fs.readFile(path.join(path.dirname(file),`coding-${access}.json`),'utf8')));
      return {exists:true,workspace:combineSectionWorkspaces(workspace,coding,explicitConversationSection()),path:file};
    }
    return { exists: true, workspace, path: file };
  } catch (error) {
    if (!primaryRead && (error as NodeJS.ErrnoException).code === "ENOENT") {
      if (requireSelectedSplit) throw splitInventoryError();
      return {
        exists: false,
        workspace: {
          schemaVersion: 1,
          revision: 0,
          access,
          currentId: "",
          conversations: [],
          savedAt: 0,
        },
        path: file,
      };
    }
    throw error;
  }
}


/** Internal projection only: historical primary Coding rows never become current again. */
export function combineSectionWorkspaces(primary:ConversationWorkspace,coding:ConversationWorkspace,section?:ConversationExperience):ConversationWorkspace{
 if(primary.schemaVersion!==8||primary.conversations.some(c=>c.experience==='zer0')||coding.schemaVersion===8||coding.access!==primary.access||coding.conversations.some(c=>c.experience!=='zer0')||new Set([...primary.conversations,...coding.conversations].map(c=>c.id)).size!==primary.conversations.length+coding.conversations.length)throw Error('Invalid selected Coding workspace.');
 const revision=section?(section==='zer0'?coding.revision:primary.revision):primary.revision+coding.revision;if(!Number.isSafeInteger(revision))throw Error('Workspace revision exhausted.');
 const chosen=section==='zer0'?coding:primary;
 const {codingSplitVersion:_selection,codingLegacySha256:_legacy,...wire}=chosen;
 return {...wire,schemaVersion:Math.max(5,Math.min(primary.schemaVersion,7),coding.schemaVersion) as ConversationWorkspace['schemaVersion'],revision,
  conversations:[...primary.conversations.filter(c=>c.experience!=='zer0'),...coding.conversations]};
}
/** Explicit candidate adoption at the existing owner frontier, never generic initialization. */
export async function adoptCodingWorkspace(access:ConversationAccess,check?:()=>void,options:{resumeOnly?:boolean;expectedRoot?:string}={}){
 const {withMemoryStoreExclusive,parseMemoryStore}=await import('./memory.js');
 return serializeWorkspace(writeChains,access,()=>withProjectArchiveBoundary(()=>projects.exclusive(()=>withMemoryStoreExclusive(async()=>{
  check?.();const dir=await workspaceDir(),root=path.dirname(dir),projectDir=path.join(root,'projects');
  if(options.resumeOnly&&!options.expectedRoot||options.expectedRoot!==undefined&&options.expectedRoot!==root)throw Error('Coding adoption root changed.');
  const ensureRoot=async()=>{check?.();if((await readConfig()).dataRoot!==root)throw Error('Coding adoption root changed.');check?.();};
  await ensureRoot();
  await (await import('./projectArchiveTransition.js')).assertProjectArchiveSettled(root);check?.();
  const {parseProjectsStore}=await import('./projects.js');
  const {read:readStore,durableWriteChecked}=await import('./lifecycleStoreIO.js');
  const read=(file:string)=>readStore(root,path.relative(root,file));
  const projectFile=path.join(projectDir,'index.json'),currentProjects=await read(projectFile);
  if(currentProjects&&parseProjectsStore(JSON.parse(currentProjects)).schemaVersion===5){
   await validateCodingOriginalsAt(root);return;
  }
  const originalProjects=currentProjects??JSON.stringify({schemaVersion:3,projects:[],savedAt:0})+'\n';
  const originalProjectStore=parseProjectsStore(JSON.parse(originalProjects));
  let partialSelection=false;
  const originals: {access:ConversationAccess;file:string;raw:string;workspace:ConversationWorkspace;current:string|null}[]=[];
  for(const a of ['user','advanced','admin'] as const){
   const file=path.join(dir,`${a}.json`),current=await read(file);let raw=current??JSON.stringify({schemaVersion:1,revision:0,access:a,currentId:'',conversations:[],savedAt:0})+'\n';
   if(parseStoredWorkspace(a,JSON.parse(raw)).schemaVersion===8){partialSelection=true;const selected=JSON.parse(raw);raw=(await read(path.join(dir,`legacy-${a}.json`)))??'';if(createHash('sha256').update(raw).digest('hex')!==selected.codingLegacySha256)throw Error('Original conversation preservation proof differs.');}
   const workspace=parseStoredWorkspace(a,JSON.parse(raw));if(workspace.schemaVersion===8)throw Error('Invalid adoption original.');originals.push({access:a,file,raw,workspace,current});
  }
  if(options.resumeOnly&&!partialSelection)return;
  const memoryBytes=await readStore(root,'memory/memories.json');
  const ordinaryReferences=new Set((memoryBytes===null?[]:parseMemoryStore(JSON.parse(memoryBytes)).memories).flatMap(m=>m.projectId?[m.projectId]:[]));
  const all=originals.flatMap(o=>o.workspace.conversations.map(c=>({...c,access:o.access})));
  const modeProjects=(mode:ConversationExperience)=>originalProjectStore.projects.filter(p=>{
   const members=all.filter(c=>c.projectId===p.id),own=members.some(c=>conversationInExperience(c,mode));
   return own||(mode==='zer0'?!!p.sourceLinks?.length:ordinaryReferences.has(p.id)||!members.length&&!p.sourceLinks?.length);
  }).map(p=>({...p,sourceLinks:mode==='zer0'?p.sourceLinks??[]:[],primarySourceId:mode==='zer0'?p.primarySourceId??null:null,
   ...(p.deletionReceipt?{deletionReceipt:{members:p.deletionReceipt.members.filter(m=>{const c=all.find(c=>c.access===m.access&&c.id===m.id);return c?conversationInExperience(c,mode):mode==='zeroos';})}}:{})}));
  const ordinaryProjects={...originalProjectStore,schemaVersion:5 as const,revision:originalProjectStore.revision??0,codingSplitVersion:1 as const,codingLegacySha256:createHash('sha256').update(originalProjects).digest('hex'),projects:modeProjects('zeroos')};
  const codingProjects={...originalProjectStore,schemaVersion:4 as const,revision:originalProjectStore.revision??0,projects:modeProjects('zer0')};
  parseProjectsStore(ordinaryProjects);parseProjectsStore(codingProjects);
  const selectedBytes=(o:typeof originals[number])=>{
   const ordinary=sectionWorkspace(o.workspace,'zeroos');
   const selected={...ordinary,schemaVersion:8,codingSplitVersion:1,codingLegacySha256:createHash('sha256').update(o.raw).digest('hex')};parseStoredWorkspace(o.access,selected);return JSON.stringify(selected,null,2)+'\n';
  };
  if(partialSelection){
   // A published marker permits completion only of the entire exact already-staged set.
   const expected:[[string,string],...[string,string][]]=[[path.join(projectDir,'legacy-index.json'),originalProjects],[path.join(projectDir,'coding-index.json'),JSON.stringify(codingProjects,null,2)+'\n']];
   for(const o of originals){expected.push([path.join(dir,`legacy-${o.access}.json`),o.raw],[path.join(dir,`coding-${o.access}.json`),JSON.stringify(sectionWorkspace(o.workspace,'zer0'),null,2)+'\n']);
    if(o.current!==null&&o.current!==o.raw&&o.current!==selectedBytes(o))throw Error('Partial Coding selection changed; originals preserved.');
   }
   for(const [file,bytes] of expected)if(await read(file)!==bytes)throw Error('Coding adoption staging missing or changed; originals preserved.');
  }
  const addOnly=async(file:string,bytes:string)=>{await ensureRoot();await read(file);await fs.mkdir(path.dirname(file),{recursive:true,mode:0o700});await read(file);let handle;
   try{handle=await fs.open(file,'wx',0o600);}catch(error){if((error as NodeJS.ErrnoException).code!=='EEXIST')throw error;if(await read(file)!==bytes)throw Error('Coding adoption staging changed; originals retained.');return;}
   try{await handle.writeFile(bytes);await handle.sync();}finally{await handle.close();}
   const parent=await fs.open(path.dirname(file),'r');try{await parent.sync();}finally{await parent.close();}
  };
  if(!partialSelection){
  await addOnly(path.join(projectDir,'legacy-index.json'),originalProjects);await addOnly(path.join(projectDir,'coding-index.json'),JSON.stringify(codingProjects,null,2)+'\n');
  for(const o of originals){
   const coding=sectionWorkspace(o.workspace,'zer0');
   await addOnly(path.join(dir,`legacy-${o.access}.json`),o.raw);await addOnly(path.join(dir,`coding-${o.access}.json`),JSON.stringify(coding,null,2)+'\n');
  }
  }
  // Staged files do not select authority. Publish per-access forward markers, then the final Project selection.
  for(const o of originals){
   await ensureRoot();if(await read(o.file)!==o.current)throw Error('Conversation source changed during Coding adoption.');
   await durableWriteChecked(root,`conversations/${o.access}.json`,selectedBytes(o),o.current);check?.();
  }
  await ensureRoot();if(await read(projectFile)!==currentProjects)throw Error('Project source changed during Coding adoption.');
  await durableWriteChecked(root,'projects/index.json',JSON.stringify(ordinaryProjects,null,2)+'\n',currentProjects);check?.();
 }))));
}
export async function loadSectionWorkspace(access:ConversationAccess,section:ConversationExperience){
 const loaded=await withConversationSection(section,()=>loadWorkspace(access));
 return {...loaded,workspace:sectionWorkspace(loaded.workspace,section)};
}
export function sectionWorkspace(workspace:ConversationWorkspace,section:ConversationExperience):ConversationViewWorkspace{
 const rows=workspace.conversations.filter(c=>conversationInExperience(c,section));
 const {codingSplitVersion:_selection,codingLegacySha256:_legacy,...wire}=workspace;
 return {...wire,schemaVersion:Math.min(workspace.schemaVersion,7) as ConversationViewWorkspace['schemaVersion'],conversations:rows,currentId:rows.some(c=>c.id===workspace.currentId)?workspace.currentId:''};
}
export async function saveSectionWorkspace(access:ConversationAccess,section:ConversationExperience,value:unknown,currentId:unknown,revision:unknown,check?:()=>void){
 if(!Array.isArray(value)||value.some(c=>!c||typeof c!=='object'||!conversationInExperience(c,section)))throw Error('Conversation section substitution refused.');
 return withConversationSection(section,async()=>{
  const saved=await mutateWorkspace(access,current=>{
   const ids=new Set(value.map(c=>c.id));
   if(current.conversations.some(c=>ids.has(c.id)&&!conversationInExperience(c,section)))throw Error('Conversation section substitution refused.');
   if(currentId!==''&&!value.some(c=>c.id===currentId))throw Error('Selection is outside the conversation section.');
   // Generic saves can create ordinary Chat only; Coding creation remains server-issued.
   const rows=value.map(row=>{if(current.conversations.some(c=>c.id===row.id))return row;if(section==='zer0'||String(row.id).startsWith('created_'))throw Error('Coding creation requires its existing controlled workflow.');return {...row,experience:'zeroos'};});
   return {conversations:[...current.conversations.filter(c=>!conversationInExperience(c,section)),...rows],currentId};
  },requireRevision(revision),undefined,undefined,undefined,undefined,undefined,undefined,experienceAuthority,undefined,undefined,check);
  return sectionWorkspace(saved,section);
 });
}

/** A fresh canonical Project join for every serving decision; raw workspace is unchanged. */
export async function servingConversations(access: ConversationAccess, state: "active" | "archived" | "deleted") {
  const [{ workspace }, records] = await Promise.all([loadWorkspace(access), conversationProjectRecords()]);
  return { workspace, conversations: workspace.conversations.filter(item => servingConversationState(item, records) === state), projects: records };
}

export async function servingGeneratedDocuments(access: ConversationAccess) {
  const [{ workspace }, records] = await Promise.all([loadWorkspace(access), conversationProjectRecords()]);
  return workspace.conversations.flatMap(chat => {
    const state = servingConversationState(chat, records);
    return state === 'active' || state === 'archived' ? [{ chat, state }] : [];
  });
}

/** Only detached ordinary chats may transition independently in 2A. */
export async function transitionConversation(access: ConversationAccess, id: string, state: "active" | "archived" | "deleted", expectedRevision: number, codingLifecycleCheck?:()=>Promise<void>) {
  if (!id || typeof id !== "string") throw new Error("Conversation identity is required.");
  return mutateWorkspace(access, async current => {
    const item = current.conversations.find(conversation => conversation.id === id);
    if (!item) throw new Error("Conversation was not found.");
    // 69202: an individual Coding session leaves through Coding session Delete, never Recently Deleted.
    if(state==='deleted'&&item.experience==='zer0'&&item.state!=='deleted')throw new ProjectStateConflict(CODING_SESSION_RECENTLY_DELETED_REFUSAL);
    if(item.projectId){
      const parent=(await conversationProjectRecords()).find(p=>p.id===item.projectId&&(!p.experience||p.experience===(item.experience??'zeroos')));
      const memberRestore=item.archiveCause?.kind==='member'||item.beforeDeleteArchiveCause?.kind==='member';
      if(state==='archived'||memberRestore){
        if(parent?.state!=='active')throw new ProjectStateConflict('Restore the parent Project explicitly before changing this chat.');
        if(state==='deleted')throw new ProjectStateConflict('Member deletion is unavailable; restore or explicitly detach first.');
      }else if(!(item.state==='deleted'&&state==='active'))throw new ProjectStateConflict('Project chats require a reviewed Project transition.');
    }
    if ([...generationTurns.values()].some(owner => owner.origin.access === access && owner.origin.conversationId === id))
      throw new ProjectStateConflict("An active reply must finish before changing this chat's lifecycle.");
    const { archivedAt: _oldArchiveTime, archiveCause: _oldArchiveCause, deletedAt: _oldDeleteTime,
      purgeAfter: _oldDeadline, beforeDeleteState: _oldBefore, beforeDeleteArchivedAt: _oldBeforeArchive,
      beforeDeleteArchiveCause: _oldBeforeCause, ...stable } = item;
    if (item.state === "deleted" && state !== "active") throw new ProjectStateConflict("Deleted chats must be restored before another lifecycle action.");
    if (item.state === "deleted" && (await purgeClock.requireTime((await readConfig()).dataRoot)) >= item.purgeAfter!) throw new ProjectStateConflict("Recovery deadline passed; pending permanent deletion.");
    const at = Date.now();
    const next = state === "archived"
      ? { ...stable, state: "archived" as const, archivedAt: at, archiveCause: item.projectId?{kind:'member' as const,version:1 as const,projectId:item.projectId}:{ kind: "individual" as const } }
      : state === "deleted" ? { ...stable, state: "deleted" as const, deletedAt: at, purgeAfter: at + PROJECT_RECOVERY_MS,
        beforeDeleteState: item.state === "archived" ? "archived" as const : "active" as const,
        ...(item.state === "archived" ? { beforeDeleteArchivedAt: item.archivedAt!, beforeDeleteArchiveCause: item.archiveCause! } : {}) }
      : item.state === "deleted" && item.beforeDeleteState === "archived"
        ? { ...stable, state: "archived" as const, archivedAt: item.beforeDeleteArchivedAt!, archiveCause: item.beforeDeleteArchiveCause! }
        : { ...stable, state: "active" as const };
    if (item.state === state) return undefined;
    return { currentId: current.currentId, conversations: current.conversations.map(conversation => conversation.id === id ? next : conversation) };
  }, expectedRevision, undefined, undefined, undefined, id, undefined, codingLifecycleCheck);
}

/**
 * 69202 Coding session Delete: remove exactly one active or archived ZER0 row. The caller holds the
 * Coding lifecycle barrier and the removal fence; `accept` re-checks its recorded binding inside the
 * serialized write. An already absent row returns the current workspace without a write.
 */
export async function removeCodingSession(access:ConversationAccess,id:string,accept:(row:StoredConversation)=>void,lifecycleCheck:()=>Promise<void>,caller?:()=>void){
  if(!id||typeof id!=='string')throw new Error('Conversation identity is required.');
  return withConversationSection('zer0',()=>mutateWorkspace(access,async current=>{
    const row=current.conversations.find(c=>c.id===id);
    if(!row)return undefined;
    if(row.experience!=='zer0'||row.personalKind)throw new ProjectStateConflict('Only a ZER0 Coding session can be deleted this way.');
    if(row.state==='deleted')throw new ProjectStateConflict('This session is in Recently Deleted and follows its existing recovery rules.');
    if(activeReply(access,id))throw new ProjectStateConflict(CODING_SESSION_ACTIVE_REPLY);
    accept(row);
    await lifecycleCheck();
    return {currentId:current.currentId===id?'':current.currentId,conversations:current.conversations.filter(c=>c.id!==id)};
  },undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,undefined,caller,{authority:codingSessionRemovalAuthority,conversationId:id}));
}

export async function continueConversation(access: ConversationAccess, sourceId: string, expectedRevision: number): Promise<{
  path: string;
  workspace: ConversationWorkspace;
  conversation: StoredConversation;
}> {
  requireRevision(expectedRevision);
  let conversation!: StoredConversation;
  const workspace = await mutateWorkspace(access, (current) => {
    const source = current.conversations.find((item) => item.id === sourceId);
    if (!source) throw new Error("The source conversation was not found.");
    const now = Date.now();
    conversation = {
      id: `c_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      title: source.title ? `${source.title} · continuation` : "Conversation continuation",
      createdAt: now, updatedAt: now,
      ...(source.projectId ? { projectId: source.projectId } : {}),
      ...(source.experience?{experience:source.experience}:{}),
      continuation: createContinuationPacket(source), messages: [],
    };
    return { conversations: [conversation, ...current.conversations], currentId: conversation.id };
  }, expectedRevision, undefined, undefined, sourceId, undefined, undefined, undefined, experienceAuthority);
  return { path: await workspacePath(access), workspace, conversation };
}

async function writeWorkspaceFile(access: ConversationAccess, workspace: ConversationWorkspace,check?:()=>void,fencedDocument=false): Promise<void> {
  const dir=await workspaceDir(),file=path.join(dir,`${access}.json`);
  let raw:Record<string,unknown>|undefined;
  try{raw=JSON.parse(await fs.readFile(file,'utf8'));}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
  if(raw?.schemaVersion!==8)return writeWorkspaceAt(dir,access,workspace,check,undefined,undefined,undefined,undefined,fencedDocument);
  const primary=parseStoredWorkspace(access,raw),coding=parseStoredWorkspace(access,JSON.parse(await fs.readFile(path.join(dir,`coding-${access}.json`),'utf8')));
  const before=combineSectionWorkspaces(primary,coding,explicitConversationSection());
  const rows=(w:ConversationWorkspace,section:ConversationExperience)=>w.conversations.filter(c=>conversationInExperience(c,section));
  const changed=(['zeroos','zer0'] as const).filter(section=>!isDeepStrictEqual(rows(before,section),rows(workspace,section)));
  if(changed.length>1)throw new WorkspaceConflict(before.revision,before.revision,'Save one conversation section at a time.');
  const selected=workspace.conversations.find(c=>c.id===workspace.currentId);
  const section=changed[0]??explicitConversationSection()??(selected?.experience==='zer0'?'zer0':'zeroos');
  const previous=section==='zer0'?coding:primary;
  const next:ConversationWorkspace={...previous,revision:previous.revision+1,savedAt:workspace.savedAt,
    conversations:rows(workspace,section),
    currentId:selected&&conversationInExperience(selected,section)?selected.id:workspace.currentId===''?'':previous.currentId};
  if(!isDeepStrictEqual(workspace.organization,before.organization))next.organization=workspace.organization;
  if(section==='zeroos')Object.assign(next,{schemaVersion:8,codingSplitVersion:1});
  else next.schemaVersion=Math.min(workspace.schemaVersion,7) as ConversationWorkspace['schemaVersion'];
  return writeWorkspaceAt(dir,access,next,check,undefined,section==='zer0'?`coding-${access}.json`:undefined,undefined,undefined,fencedDocument);
}
async function writeWorkspaceAt(dir:string,access:ConversationAccess,workspace:ConversationWorkspace,check?:()=>void,expectedDirectoryStamp?:string,fileName?:string,cleanupCheck?:()=>void,personalReservedBytes?:number,fencedDocument=false):Promise<void> {
  check?.();
  const file = path.join(dir, fileName??`${access}.json`);
  const temp = `${file}.tmp-${process.pid}-${randomUUID()}`;
  // live-typing-1 R-1 (the Owner 19:37 CET): never store `endedEarly`; it is re-derived from the reply id on read, and builds
  // 69182/69181 refuse it (d994e46 conversations.ts:1487/:1496).
  const payload = JSON.stringify(workspace, (key, value) => key === 'endedEarly' ? undefined : value, 2) + "\n";

  const writtenBytes=Buffer.byteLength(payload, "utf8");
  if (personalReservedBytes!==undefined&&writtenBytes+personalReservedBytes>MAX_WORKSPACE_BYTES) {
    throw new PersonalChatOperationRefused('PERSONAL_HISTORY_FULL', PERSONAL_HISTORY_WRITE_FULL);
  }
  if (writtenBytes > MAX_WORKSPACE_BYTES) {
    throw new Error("Conversation workspace exceeds the current 64 MB v1 limit.");
  }

  // Personal must retain the directory observed during load; only Studio initializes.
  if(expectedDirectoryStamp===undefined)await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const directoryStamp=expectedDirectoryStamp??(check?checkedDirectory(dir):undefined);
  const frontier = (guard = check) => {
    guard?.();
    if (directoryStamp !== undefined && checkedDirectory(dir) !== directoryStamp) {
      throw Error("Conversation directory changed.");
    }
  };
  frontier();

  const handle = await fs.open(temp, "wx", 0o600);
  let owned: BigIntStats | undefined;
  let renamed = false;
  try {
    try {
      owned = fstatSync(handle.fd, { bigint: true });
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally { await handle.close(); }
    const parsed = JSON.parse(await fs.readFile(temp, "utf8")) as Record<string, unknown>;
    if (personalReservedBytes !== undefined) validatePersonalWorkspace(parsed);
    else parseStoredWorkspace(access,parsed);
    requireRevision(parsed.revision);
    frontier();
    // An imported skill can be disabled independently of this conversation.
    if (fencedDocument) renameSync(temp, file);
    else await fs.rename(temp, file);
    renamed = true;
  } finally {
    if (owned && !renamed) {
      try {
        frontier(cleanupCheck);
        discardOwnedStage(temp, owned);
      } catch { /* Leave the stage for reconciliation if its binding or custody changed. */ }
    }
  }
}

export async function saveWorkspace(
  access: ConversationAccess,
  conversationsValue: unknown,
  currentIdValue: unknown,
  expectedRevision: unknown,
  contentGuard?:()=>void,
): Promise<ConversationWorkspace> {
  const revision = requireRevision(expectedRevision);
  // Freeze request input before waiting for earlier writes.
  const conversations = structuredClone(conversationsValue);
  return mutateWorkspace(access, current => {
    if(!Array.isArray(conversations))throw new Error('Conversation workspace must contain an array.');
    const rows=conversations.map(value=>{const row=value as Record<string,unknown>;if(current.conversations.some(c=>c.id===row?.id))return row;
      if(String(row?.id).startsWith('created_')||Object.hasOwn(row,'experience')&&row.experience!=='zeroos')throw new WorkspaceConflict(revision,current.revision,'Generic saves cannot create ZER0 or reserved-identity chats.');
      return {...row,experience:'zeroos'};});
    return {conversations:rows,currentId:currentIdValue};
  }, revision,undefined,undefined,undefined,undefined,undefined,undefined,experienceAuthority,undefined,undefined,contentGuard);
}

/** Idempotency is encoded in the server-reserved ID, not mutable title/membership. */
export async function createConversation(input:Record<string,unknown>,contentGuard?:()=>void):Promise<{conversationId:string;revision:number}>{
  const keys=['version','operationId','access','expectedRevision','experience','projectId'];
  if(Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k))||input.version!==1)throw new Error('Invalid conversation create fields.');
  const access=parseConversationAccess(input.access),expected=requireRevision(input.expectedRevision),experience=parseExperience(input.experience);
  const operationId=cleanString(input.operationId,'operationId',200),projectId=input.projectId===null?null:cleanString(input.projectId,'projectId',200);
  const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
  const prefix='created_'+hash(['conversation-create-v1',access,operationId])+'_';
  const id=prefix+hash([experience,projectId,expected]);
  const workspace=await mutateWorkspace(access,async current=>{
    const previous=current.conversations.find(c=>c.id.startsWith(prefix));
    if(previous){if(previous.id!==id)throw new WorkspaceConflict(expected,current.revision,'Creation identity reused with changed inputs.');return undefined;}
    if(current.revision!==expected)throw new WorkspaceConflict(expected,current.revision);
    if(projectId&&!(await conversationProjectRecords()).some(p=>p.id===projectId&&(!p.experience||p.experience===experience)&&p.state==='active'))throw new ProjectStateConflict('Project is unavailable for new chat.');
    const at=Date.now();return {conversations:[...current.conversations,{id,title:'New Chat',createdAt:at,updatedAt:at,experience,...(projectId?{projectId}:{}),messages:[]}],currentId:id};
  },undefined,undefined,undefined,undefined,undefined,undefined,undefined,experienceAuthority,undefined,undefined,contentGuard);
  return {conversationId:id,revision:workspace.revision};
}

export async function flushConversationWrites(): Promise<void> {
  while (writeChains.size > 0) {
    await Promise.allSettled([...writeChains.values()]);
  }
  await conversationRecall.flushRecallWrites();
}

export async function conversationStoreStatus(): Promise<{
  ok: true;
  directory: string;
  workspaces: ConversationAccess[];
}> {
  const dir = await workspaceDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  const marker = path.join(dir, `.write-test-${process.pid}-${Date.now()}`);
  await fs.writeFile(marker, "ok\n", { encoding: "utf8", mode: 0o600 });
  await fs.unlink(marker);

  const workspaces: ConversationAccess[] = [];
  for (const access of ["user", "advanced", "admin"] as const) {
    try {
      await fs.access(path.join(dir, `${access}.json`));
      workspaces.push(access);
    } catch {
      // Missing workspace is valid before first migration/save.
    }
  }

  return { ok: true, directory: dir, workspaces };
}

export async function validateConversationStore(): Promise<{
  ok: boolean;
  directory: string;
  checked: ConversationAccess[];
  issues: Array<{ access: ConversationAccess; message: string }>;
}> {
  const dir = await workspaceDir();
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  const checked: ConversationAccess[] = [];
  const issues: Array<{ access: ConversationAccess; message: string }> = [];

  for (const access of ["user", "advanced", "admin"] as const) {
    const file = path.join(dir, `${access}.json`);
    try {
      await fs.access(file);
    } catch {
      continue;
    }

    checked.push(access);
    try {
      await loadWorkspace(access);
    } catch (error) {
      issues.push({
        access,
        message: error instanceof Error ? error.message : "Conversation workspace validation failed.",
      });
    }
  }

  return { ok: issues.length === 0, directory: dir, checked, issues };
}


export type CodingTurnInput={access:ConversationAccess;conversationId:string;userMessageId:string;requestId:string;expectedRevision:number};
/** Fresh canonical snapshot. No model/source/attachment text enters classification. */
export async function readConversationCodingTurn(input:CodingTurnInput){
  for(const id of [input.conversationId,input.userMessageId,input.requestId])codingReferenceId(id);
  const root=await rootIdentity((await readConfig()).dataRoot),{workspace}=await loadWorkspace(input.access);
  const conversation=workspace.conversations.find(c=>c.id===input.conversationId),user=conversation?.messages.find(m=>m.id===input.userMessageId&&m.role==='user');
  if(!conversation||!user||effectiveConversationState(conversation,await conversationProjectRecords())!=='active')throw new WorkspaceConflict(workspace.revision,workspace.revision,'Canonical active Coding turn is unavailable.');
  if(!user.workRef&&workspace.revision!==requireRevision(input.expectedRevision))throw new WorkspaceConflict(input.expectedRevision,workspace.revision);
  if(!user.workRef&&conversation.messages.at(-1)?.id!==user.id)throw new WorkspaceConflict(workspace.revision,workspace.revision,'Coding requires the current typed user turn.');
  if(!isDeepStrictEqual(await rootIdentity((await readConfig()).dataRoot),root))throw new Error('Conversation root changed.');
  return {root,workspace,conversation,user};
}
/**
 * Hold the current canonical turn while another owner records a short, explicitly
 * requested effect. User interaction happens before this lease. The callback must
 * not enqueue another conversation mutation or wait for a reply to be published.
 */
export function withCurrentCodingTurn<T>(input:CodingTurnInput,use:(turn:Awaited<ReturnType<typeof readConversationCodingTurn>>)=>Promise<T>):Promise<T>{
 return serializeWorkspace(writeChains,input.access,()=>withProjectArchiveBoundary(async()=>{
  const turn=await readConversationCodingTurn(input);
  if(turn.workspace.revision!==input.expectedRevision||turn.conversation.experience!=='zer0'||turn.conversation.messages.at(-1)?.id!==turn.user.id)
   throw new WorkspaceConflict(input.expectedRevision,turn.workspace.revision,'The current Coding turn changed.');
  return use(turn);
 }));
}
export async function associateConversationCodingProject(input:CodingTurnInput,codingProjectId:string,effectGuard?:()=>void){
  const snapshot=await readConversationCodingTurn(input),ref:CodingProjectRef={version:1,codingProjectId:codingReferenceId(codingProjectId)};
  if(snapshot.conversation.codingProjectRef){if(!isDeepStrictEqual(snapshot.conversation.codingProjectRef,ref))throw new WorkspaceConflict(snapshot.workspace.revision,snapshot.workspace.revision,'Use a new conversation for another Coding project.');return snapshot.workspace;}
  return mutateWorkspace(input.access,current=>{effectGuard?.();return {currentId:current.currentId,conversations:current.conversations.map(c=>c.id===input.conversationId?{...c,codingProjectRef:ref}:c)};},input.expectedRevision,undefined,undefined,input.conversationId,undefined,{authority:codingReferenceAuthority,conversationId:input.conversationId,codingProjectRef:ref});
}
export function createdWorkingFolderChatId(input:{access:ConversationAccess;operationId:string;expectedRevision:number;codingProjectId:string}){
 const ref:CodingProjectRef={version:1,codingProjectId:codingReferenceId(input.codingProjectId)};
 return 'created_'+createHash('sha256').update(JSON.stringify(['working-folder',input.access,input.operationId,input.expectedRevision,ref])).digest('hex');
}
/** A checked Mac folder gesture may bind an active Coding chat or create a new one.
 * Existing folder and work references are immutable, including after an explicit Change. */
export async function setConversationWorkingFolder(input:{access:ConversationAccess;conversationId:string|null;
 expectedRevision:number;operationId:string;codingProjectId:string},effectGuard:()=>void){
 const {access,conversationId,expectedRevision}=input;
 const ref:CodingProjectRef={version:1,codingProjectId:codingReferenceId(input.codingProjectId)};
 const observed=(await loadWorkspace(access)).workspace;
 if(observed.revision!==expectedRevision)throw new WorkspaceConflict(expectedRevision,observed.revision);
 const original=observed.conversations.find(chat=>chat.id===conversationId);
 if(conversationId&&(!original||original.experience!=='zer0'||effectiveConversationState(original,await conversationProjectRecords())!=='active'))
  throw new WorkspaceConflict(expectedRevision,observed.revision,'Choose a folder from an active ZER0 chat.');
 if(original?.codingProjectRef?.codingProjectId===ref.codingProjectId){effectGuard();return {conversationId:original.id,workspace:observed};}
 const existing=original&&!original.codingProjectRef;
 const id=existing?original.id:createdWorkingFolderChatId(input);
 const workspace=await mutateWorkspace(access,current=>{
  effectGuard();
  if(existing)return {currentId:id,conversations:current.conversations.map(chat=>chat.id===id?{...chat,codingProjectRef:ref}:chat)};
  if(current.conversations.some(chat=>chat.id===id))throw new WorkspaceConflict(expectedRevision,current.revision);
  const at=Date.now();
  return {currentId:id,conversations:[...current.conversations,{id,title:'New Chat',createdAt:at,updatedAt:at,experience:'zer0',codingProjectRef:ref,messages:[]}]};
 },expectedRevision,undefined,undefined,original?.id,undefined,{authority:codingReferenceAuthority,conversationId:id,codingProjectRef:ref},undefined,experienceAuthority,undefined,undefined,effectGuard);
 return {conversationId:id,workspace};
}
export async function publishConversationCodingWork(input:CodingTurnInput,head?:{draftId:string;revision:number;taskId:string;submission:string},hooks?:{check:()=>Promise<void>;admitted:(task:CodingTaskIdentity)=>boolean;prompt?:string;repairTaskId?:string}){
  const snapshot=await readConversationCodingTurn(input);if(snapshot.workspace.conversations.some(c=>c.messages.some(m=>m.workRef?.requestId===input.requestId)))throw new WorkspaceConflict(snapshot.workspace.revision,snapshot.workspace.revision,'Conversation work request ID is already issued.');if(!snapshot.conversation.codingProjectRef||snapshot.user.workRef)throw new Error('Conversation work reference is already issued or project consent is missing.');
  const earlier=refCandidates(snapshot.conversation.messages,snapshot.user.id);
  const context=hooks?.prompt?{prompt:hooks.prompt,included:[]}:head?{prompt:snapshot.user.content,included:[]}:composeFirstBuildContext(snapshot.user.content,earlier);
  const referenceRows=context.included.map(row=>({index:snapshot.conversation.messages.findIndex(m=>m.id===row.id),row:structuredClone(snapshot.conversation.messages.find(m=>m.id===row.id)!)}));
  const ref:ConversationWorkRef=parseConversationWorkRef({...(head?{version:2,previousTask:{taskId:head.taskId,submission:head.submission}}:{version:1}),requestId:input.requestId,taskId:`task_${randomUUID()}`,draftId:head?.draftId??`draft_${randomUUID()}`,expectedDraftRevision:head?.revision??0,userTextSha256:createHash('sha256').update(snapshot.user.content).digest('hex')});
  const workspace=await mutateWorkspace(input.access,current=>({currentId:current.currentId,conversations:current.conversations.map(c=>c.id===input.conversationId?{...c,messages:c.messages.map(m=>m.id===input.userMessageId?{...m,workRef:ref}:m)}:c)}),input.expectedRevision,undefined,undefined,input.conversationId,undefined,{authority:codingReferenceAuthority,conversationId:input.conversationId,userMessageId:input.userMessageId,workRef:ref});
  const issued=structuredClone(workspace.conversations.find(c=>c.id===input.conversationId)!);const user=issued.messages.find(m=>m.id===input.userMessageId)!;
  const origin={access:input.access,conversationId:input.conversationId,userMessageId:input.userMessageId,requestId:input.requestId,userTextSha256:ref.userTextSha256};
  const check=async()=>{await hooks?.check();const current=await readConversationCodingTurn({...input,expectedRevision:workspace.revision});
    if(!isDeepStrictEqual(current.root,snapshot.root)||!isDeepStrictEqual(current.user,user)||!isDeepStrictEqual(current.conversation.codingProjectRef,issued.codingProjectRef)||current.conversation.messages.at(-1)?.id!==user.id)throw new Error('Canonical Coding turn/root changed before admission.');
    for(const source of referenceRows)if(!isDeepStrictEqual(current.conversation.messages[source.index],source.row))throw new Error('Prior conversation reference changed before admission.');};
  const reservation=issueConversationReservation(Object.freeze({root:snapshot.root,projectId:issued.codingProjectRef!.codingProjectId,prompt:context.prompt,origin:Object.freeze(origin),workRef:Object.freeze(ref),check,...(hooks?{admitted:hooks.admitted,...(hooks.repairTaskId?{repairTaskId:hooks.repairTaskId}:{})}:{})}));
  return {workspace,reservation};
}

function refCandidates(messages:StoredMessage[],currentId:string){
 // First-build planning starts after the last issued task. Its request
 // and any completion lines belong to that task even after an Undo.
 const end=messages.findIndex(m=>m.id===currentId);
 let start=end;
 while(start>0&&!messages[start-1].workRef)start--;
 if(start>0)while(start<end&&messages[start].role!=='user')start++;
 return messages.slice(start,end).filter((m):m is StoredMessage&{role:'user'|'assistant'}=>
  (m.role==='user'||m.role==='assistant')&&!m.error&&!!m.content).reverse().slice(0,4);
}

type CodingTaskIdentity={id:string;submission:string};

/** Existing immutable create-ID pattern consumes an explicit seed operation.
 * Even a failed/unadmitted operation remains a chat; restart cannot issue it again. */
export async function createSeedOperationConversation(access:ConversationAccess,operationId:string,request:unknown,title:string){
 codingReferenceId(operationId);const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
 const prefix='seed_'+hash([access,operationId])+'_',id=prefix+hash(request),userMessageId='seed_request';let fresh=false;
 const workspace=await mutateWorkspace(access,current=>{
  const prior=current.conversations.find(c=>c.id.startsWith(prefix));if(prior){if(prior.id!==id)throw new WorkspaceConflict(current.revision,current.revision,'Seed operation identity conflicts.');return undefined;}
  const at=Date.now();fresh=true;const sourceId=(request as {conversationId?:string}).conversationId,source=sourceId?current.conversations.find(c=>c.id===sourceId):undefined;const forkRef={version:1 as const,kind:'code-copy' as const,operationId,source:source?.messages.length?{access,conversationId:source.id,revision:current.revision,throughMessageId:source.messages.at(-1)!.id}:null,messageMap:[],omitted:{attachments:source?.messages.reduce((n,m)=>n+(m.attachments?.length??0),0)??0,systemRows:source?.messages.filter(m=>m.role==='system').length??0},seedOperationId:operationId,createdAt:at};return {conversations:[...current.conversations,{id,title,experience:'zer0',forkRef,createdAt:at,updatedAt:at,messages:[{id:userMessageId,role:'user',content:title,createdAt:at}]}],currentId:id};
 },undefined,undefined,undefined,undefined,undefined,undefined,undefined,seedExperienceAuthority);
 freshRoutingTurns.delete(routingKey(access,id,userMessageId));
 return {fresh,conversationId:id,userMessageId,workspace};
}
export async function readSeedOperationConversation(access:ConversationAccess,operationId:string){
 codingReferenceId(operationId);const prefix='seed_'+createHash('sha256').update(JSON.stringify([access,operationId])).digest('hex')+'_';
 return (await loadWorkspace(access)).workspace.conversations.find(c=>c.id.startsWith(prefix));
}

/** P4 source selection only. P7 reference capture is not admitted by this writer. */
export async function publishProjectSourceTurn(input:Record<string,unknown>){
 const keys=['version','access','conversationId','userMessageId','expectedRevision','selectedSourceId'];
 if(input.version!==1||Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k)))throw new Error('Invalid source turn fields.');
 const access=parseConversationAccess(input.access),revision=requireRevision(input.expectedRevision),conversationId=cleanString(input.conversationId,'conversationId',200),userMessageId=cleanString(input.userMessageId,'userMessageId',200);
 const selected=input.selectedSourceId===null?null:cleanString(input.selectedSourceId,'sourceId',200);
 const issuance={conversationId,userMessageId,ref:{version:1,projectContext:null,references:[]} as InputRef};
 let status:'ready'|'needs-source'='ready',options:{id:string;label:string}[]=[];
 const workspace=await mutateWorkspace(access,async current=>{
  const c=current.conversations.find(c=>c.id===conversationId),m=c?.messages.at(-1);
  if(!c||!m||m.id!==userMessageId||m.role!=='user'||m.workRef)throw new Error('Current unadmitted user turn required.');
  if(m.inputRef){if(selected!==null&&!m.inputRef.projectContext?.selectedSourceIds.includes(selected))throw new WorkspaceConflict(revision,current.revision,'Turn source selection is immutable.');return undefined;}
  if(!c.projectId){if(selected!==null)throw new Error('Source selection requires Project membership.');return undefined;}
  const listed=await withConversationSection(c.experience??'zeroos',()=>projects.list()),p=listed.projects.find(p=>p.id===c.projectId&&p.state==='active');if(!p)throw new ProjectStateConflict('Project unavailable.');
  const links=p.sourceLinks??[];let source=selected?links.find(l=>l.id===selected):links.find(l=>l.id===p.primarySourceId)??(links.length===1?links[0]:undefined);
  if(selected&&!source)throw new Error('Selected source unavailable.');
  const {conversationSourceSelection}=await import('./conversationProjectSource.js');
  if(!selected&&!conversationSourceSelection(m.content))source=undefined;
  if(!source&&links.length>1&&conversationSourceSelection(m.content)){status='needs-source';options=links.map(({id,label})=>({id,label}));return undefined;}
  issuance.ref={version:1,projectContext:{projectId:p.id,projectRevision:listed.revision,selectedSourceIds:source?[source.id]:[]},references:[]};m.inputRef=issuance.ref;
  return {conversations:current.conversations,currentId:current.currentId};
 },revision,undefined,undefined,conversationId,undefined,undefined,undefined,undefined,issuance);
 return {status,options,workspace};
}

/** Conversations is the sole organization writer. Existing Project forms remain valid. */
export async function organizeConversationWorkspace(raw:Record<string,unknown>,codingLifecycleCheck?:()=>Promise<void>){
 const common=['version','operationId','access','expectedOrganizationRevision','op'];
 const forms:Record<string,string[][]>={
  'create-section':[['name']],
  'rename-section':[['sectionId','expectedName','name']],
  'remove-section':[['sectionId','expectedName']],
  'rename-chat':[['conversationId','expectedTitle','title']],
  'pin':[['projectId','pinned'],['conversationId','expectedPinned','pinned']],
  'mark-read':[['conversationId','expectedReadState','throughMessageId']],
  'mark-unread':[['conversationId','expectedReadState']],
  'move':[['projectId','sectionId'],['projectId','sectionId','beforeId'],['conversationId','expectedSectionId','sectionId','beforeId']],
  'set-project':[['conversationId','expectedRevision','expectedProjectId','projectId']],
  'remove-member':[['conversationId','expectedRevision','expectedProjectId','projectId']],
  'set-sort':[['sort']],
 };
 const variants=forms[String(raw.op)]??[];
 if(raw.version!==1||!variants.some(args=>{
  const keys=[...common,...args];return Object.keys(raw).length===keys.length&&keys.every(k=>Object.hasOwn(raw,k));
 }))throw Error('Invalid closed organization command.');
 const access=parseConversationAccess(raw.access),operationId=cleanString(raw.operationId,'operationId',200),expected=requireRevision(raw.expectedOrganizationRevision);
 const removing=raw.op==='remove-member';
 const id=Object.hasOwn(raw,'conversationId')?cleanString(raw.conversationId,'conversationId',200):undefined;
 const issuance:{value?:ConversationOrganization;removal?:boolean;sectionRemoval?:boolean;conversationIds?:Set<string>}={removal:removing,sectionRemoval:raw.op==='remove-section',conversationIds:new Set()};
 if(removing&&(raw.projectId!==null||typeof raw.expectedProjectId!=='string'))throw Error('Removal requires exact current Project and standalone destination.');
 return mutateWorkspace(access,async current=>{
  const selectedSection=explicitConversationSection();
  const hidden=selectedSection?current.conversations.filter(c=>!conversationInExperience(c,selectedSection)):[];
  if(selectedSection)current.conversations=current.conversations.filter(c=>conversationInExperience(c,selectedSection));
  const org=current.organization??{version:1 as const,revision:0,sort:'recent' as const,sections:[],projectPlacements:[]};
  if(org.revision!==expected)throw new WorkspaceConflict(expected,org.revision,'Organization revision changed. Read current state before another command.');
  if(org.revision===Number.MAX_SAFE_INTEGER)throw Error('Organization revision exhausted.');
  const listed=(await projects.list()).projects;
  const activeProject=(projectId:string)=>listed.some(p=>p.id===projectId&&p.state==='active');
  const section=(value:unknown)=>value===null?null:cleanString(value,'sectionId',200);
  const knownSection=(value:unknown)=>{const id=section(value);if(id!==null&&!org.sections.some(s=>s.id===id))throw Error('Section unavailable.');return id;};
  const row=id?current.conversations.find(c=>c.id===id):undefined;
  if(id&&!row)throw Error('Conversation unavailable.');
  const chatCommand=!!id&&raw.op!=='remove-member';
  if(chatCommand&&(row!.state&&row!.state!=='active'||row!.projectId&&!activeProject(row!.projectId)))throw Error('Restore the chat and its Project before organizing it.');
  if(raw.op==='set-project'||removing){
   if(removing&&[...generationTurns.values()].some(owner=>owner.origin.access===access&&owner.origin.conversationId===id))throw new ProjectStateConflict('An active reply must finish before removing this chat from its Project.');
   if((row!.projectId??null)!==raw.expectedProjectId)throw new WorkspaceConflict(expected,org.revision,'Project membership changed.');
   const destination=raw.projectId===null?null:cleanString(raw.projectId,'projectId',200);
   if(destination&&!activeProject(destination))throw Error('Destination Project unavailable.');
   if(row!.projectId&&!activeProject(row!.projectId))throw Error('Restore the parent Project first.');
   if(row!.state==='deleted'||row!.archiveCause?.kind==='project')throw Error('This lifecycle record cannot move; restore it first.');
   const moved={...row!};if(destination===null)delete moved.projectId;else moved.projectId=destination;
   if(row!.state==='archived')moved.archiveCause=destination?{kind:'member' as const,version:1 as const,projectId:destination}:{kind:'individual' as const};
   current.conversations=current.conversations.map(c=>c.id===id?moved:c);
  }else if(raw.op==='rename-chat'){
   if(row!.title!==raw.expectedTitle)throw new WorkspaceConflict(expected,org.revision,'Chat title changed.');
   row!.title=cleanString(raw.title,'title',240);
  }else if(raw.op==='pin'&&id){
   if(typeof raw.expectedPinned!=='boolean'||typeof raw.pinned!=='boolean')throw Error('Pin value invalid.');
   if(!!row!.pinned!==raw.expectedPinned)throw new WorkspaceConflict(expected,org.revision,'Chat pin changed.');
   row!.pinned=raw.pinned;
  }else if(raw.op==='mark-read'||raw.op==='mark-unread'){
   const before=row!.readState??null;
   if(!isDeepStrictEqual(before,raw.expectedReadState))throw new WorkspaceConflict(expected,org.revision,'Chat read state changed.');
   const latest=row!.messages.filter(m=>m.role==='user'||m.role==='assistant').at(-1)?.id??null;
   if(raw.op==='mark-read'&&raw.throughMessageId!==latest)throw new WorkspaceConflict(expected,org.revision,'Chat received a newer message; read state was not changed.');
   const through=raw.op==='mark-read'?latest:before?.throughMessageId??null;
   row!.readState={throughMessageId:through,forcedUnread:raw.op==='mark-unread'};
   issuance.conversationIds!.add(id!);
  }else if(raw.op==='create-section'){
   const name=cleanString(raw.name,'section name',240);if(org.sections.length>=64)throw Error('Section capacity reached.');
   const sectionId='section_'+createHash('sha256').update(operationId).digest('hex');
   if(org.sections.some(s=>s.id===sectionId))throw Error('Section operation already recorded. Refresh.');
   org.sections.push({id:sectionId,name,order:org.sections.length});
  }else if(raw.op==='rename-section'||raw.op==='remove-section'){
   const sectionId=cleanString(raw.sectionId,'sectionId',200),entry=org.sections.find(s=>s.id===sectionId);
   if(!entry||entry.name!==raw.expectedName)throw new WorkspaceConflict(expected,org.revision,'Section changed.');
   if(raw.op==='rename-section')entry.name=cleanString(raw.name,'section name',240);
   else{
    org.sections=org.sections.filter(s=>s.id!==sectionId).map((s,i)=>({...s,order:i}));
    for(const placement of org.projectPlacements)if(placement.sectionId===sectionId)placement.sectionId=null;
    for(const item of current.conversations)if(item.sectionId===sectionId){item.sectionId=null;issuance.conversationIds!.add(item.id);}
   }
  }else if(raw.op==='set-sort'){
   if(raw.sort!=='recent'&&raw.sort!=='manual')throw Error('Sort mode invalid.');org.sort=raw.sort;
  }else if(raw.op==='move'&&id){
   const destination=knownSection(raw.sectionId),prior=section(row!.sectionId??null);
   if(prior!==raw.expectedSectionId)throw new WorkspaceConflict(expected,org.revision,'Chat section changed.');
   const partition=(item:typeof row)=>item?.projectId===row!.projectId&&!!item?.pinned===!!row!.pinned;
   const ordered=(sectionId:string|null)=>current.conversations.filter(c=>(!c.state||c.state==='active')&&partition(c)&&((c.sectionId??null)===sectionId)&&c.id!==id)
    .sort((a,b)=>org.sort==='manual'?(a.sortOrder??Number.MAX_SAFE_INTEGER)-(b.sortOrder??Number.MAX_SAFE_INTEGER)||b.updatedAt-a.updatedAt:b.updatedAt-a.updatedAt);
   const source=prior===destination?[]:ordered(prior);
   row!.sectionId=destination;issuance.conversationIds!.add(id!);
   const destinationRows=ordered(destination),beforeId=raw.beforeId===null?null:cleanString(raw.beforeId,'beforeId',200);
   const before=beforeId===null?destinationRows.length:destinationRows.findIndex(c=>c.id===beforeId);
   if(before<0)throw Error('Drop target is outside this chat partition.');
   destinationRows.splice(before,0,row!);
   for(const group of [source,destinationRows])for(const [index,item] of group.entries()){
    if(item.sortOrder!==index){item.sortOrder=index;issuance.conversationIds!.add(item.id);}
   }
   org.sort='manual';
  }else{
   const projectId=cleanString(raw.projectId,'projectId',200);if(!activeProject(projectId))throw Error('Project unavailable.');
   let placement=org.projectPlacements.find(p=>p.projectId===projectId);
   if(!placement){if(org.projectPlacements.length>=500)throw Error('Project placement capacity reached.');placement={projectId,pinned:false,sectionId:null,order:org.projectPlacements.length};org.projectPlacements.push(placement);}
   if(raw.op==='pin'){if(typeof raw.pinned!=='boolean')throw Error('Pin value invalid.');placement.pinned=raw.pinned;}
   else{
    const destination=knownSection(raw.sectionId);placement.sectionId=destination;
    if(Object.hasOwn(raw,'beforeId')){
     const group=org.projectPlacements.filter(p=>p.pinned===placement!.pinned&&p.sectionId===destination&&p.projectId!==projectId).sort((a,b)=>a.order-b.order);
     const beforeId=raw.beforeId===null?null:cleanString(raw.beforeId,'beforeId',200);
     const before=beforeId===null?group.length:group.findIndex(p=>p.projectId===beforeId);
     if(before<0)throw Error('Drop target is outside this Project partition.');group.splice(before,0,placement);
     group.forEach((p,index)=>p.order=index);org.sort='manual';
    }
   }
  }
  org.revision++;issuance.value=org;current.conversations=[...hidden,...current.conversations];
  return {conversations:current.conversations,currentId:current.currentId};
 },removing?requireRevision(raw.expectedRevision):undefined,undefined,undefined,undefined,raw.op==='set-project'||removing?id:undefined,undefined,codingLifecycleCheck,undefined,undefined,issuance);
}

/** Same serialization primitive for the Studio owner and bounded Personal owner. */
async function serializeWorkspace<T>(chains:Map<ConversationAccess,Promise<unknown>>,access:ConversationAccess,work:()=>Promise<T>):Promise<T> {
 const previous=chains.get(access)??Promise.resolve();const next=previous.catch(()=>undefined).then(work);
 chains.set(access,next);try{return await next;}finally{if(chains.get(access)===next)chains.delete(access);}
}
function checkedDirectory(dir:string):string {
 const stat=lstatSync(dir);if(!stat.isDirectory()||stat.isSymbolicLink()||realpathSync(dir)!==dir)throw Error('Conversation directory unavailable.');
 return `${stat.dev}:${stat.ino}`;
}
const personalLifecycleFields=['state','archivedAt','archiveCause','deletedAt','purgeAfter','beforeDeleteState','beforeDeleteArchivedAt','beforeDeleteArchiveCause'] as const;
export class PersonalChatOperationRefused extends Error {
 constructor(readonly code:'PERSONAL_HISTORY_FULL'|'PERSONAL_BUSY'|'PERSONAL_INACTIVE'|'PERSONAL_CLOCK_REQUIRED'|'PERSONAL_RECOVERY_EXPIRED',message:string){super(message);}
}
// Escaped JSON needs at most six UTF-8 bytes per UTF-16 code unit. The margin covers
// the fixed reply ID, role, completion metadata, timestamps, revision and indentation.
const PERSONAL_REPLY_RESERVED_BYTES=6*PERSONAL_REPLY_LIMITS.maxOutputChars+1024;
const personalTurns=new Map<string,Map<string,object>>();
const personalLifecycle=(c:StoredConversation)=>Object.fromEntries(personalLifecycleFields.filter(k=>Object.hasOwn(c,k)).map(k=>[k,c[k]]));
function plainPersonalRows(value:unknown, allowImagine = false) {
 if(!Array.isArray(value))throw Error('Personal conversations must be an array.');
 const allowed=new Set(['id','title','createdAt','updatedAt','messages','experience','projectId','pinned',...personalLifecycleFields,...(allowImagine?['personalKind']:[])]);
 const messageKeys=new Set(['id','role','content','createdAt','completionReason','endedEarly']);
 for(const item of value) {
  if(!item||typeof item!=='object'||Array.isArray(item)||Object.keys(item).some(k=>!allowed.has(k))||!Array.isArray(item.messages)
    ||Object.hasOwn(item,'experience')&&item.experience!=='zeroos')throw Error('Personal feature unavailable: plain text conversations only.');
  if(Object.hasOwn(item,'pinned')&&typeof item.pinned!=='boolean'||item.projectId&&personalLifecycleFields.some(k=>Object.hasOwn(item,k)))throw Error('Personal lifecycle fields are invalid.');
  if (Object.hasOwn(item,'personalKind') && (item.personalKind !== 'imagine' || item.projectId !== undefined)) throw Error('Invalid Personal Imagine conversation.');
  if(item.personalKind==='imagine'&&(!isPersonalImageId(item.id)||new Set(item.messages.map((m:StoredMessage)=>m?.id)).size!==item.messages.length))throw Error('Invalid Personal Imagine identities.');
  if(item.projectId&&Object.hasOwn(item,'pinned'))throw Error('Project chat pins are unavailable.');
  for(const m of item.messages) {
   if(!m||typeof m!=='object'||Array.isArray(m)||Object.keys(m).some(k=>!messageKeys.has(k)&&!(item.personalKind==='imagine'&&k==='personalImageId')))throw Error('Personal feature unavailable: plain text messages only.');
   if(Object.hasOwn(m,'personalImageId')&&(m.role!=='assistant'||!isPersonalImageId(m.personalImageId)))throw Error('Invalid Personal image reference.');
   if(item.personalKind==='imagine'&&(m.role!=='user'&&m.role!=='assistant'||m.role==='assistant'&&!m.personalImageId||m.completionReason!==undefined||m.endedEarly!==undefined))throw Error('Invalid Personal Imagine turn.');
   if(item.personalKind==='imagine'&&(m.role==='user'&&!isPersonalImageId(m.id)||m.role==='assistant'&&m.id!=='imagine_'+m.personalImageId))throw Error('Invalid Personal Imagine message identity.');
   if(item.personalKind==='imagine'&&(!Number.isSafeInteger(m.createdAt)||m.createdAt<0||typeof m.content!=='string'||/\p{Cs}/u.test(m.content)))throw Error('Invalid Personal Imagine message.');
  }
 }
}
const isPersonalImageId=(value:unknown):value is string=>typeof value==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
/** New Personal fields never enter the Studio parser. Legacy rows retain their exact shape. */
function cleanPersonalWorkspace(rows: unknown, currentId: unknown): ConversationWorkspace {
  plainPersonalRows(rows, true);
  const source = rows as StoredConversation[];
  const plain = source.map(({ personalKind: _kind, messages, ...row }) => ({ ...row, messages: messages.map(({ personalImageId: _image, ...m }) => m) }));
  const workspace = cleanWorkspace('user', plain, currentId);
  workspace.conversations = workspace.conversations.map((c, index) => ({ ...c,
    ...(source[index].personalKind ? { personalKind: 'imagine' as const } : {}),
    messages: c.messages.map((m, i) => ({ ...m, ...(source[index].messages[i].personalImageId ? { personalImageId: source[index].messages[i].personalImageId } : {}) })) }));
  if (source.some(c => c.personalKind === 'imagine'))
    workspace.schemaVersion = 9;
  return workspace;
}
export function validatePersonalWorkspace(value: unknown): ConversationWorkspace {
  const v = value as Record<string, unknown>;
  if (!v || typeof v !== 'object' || Object.keys(v).some(k => !['schemaVersion', 'revision', 'access', 'currentId', 'conversations', 'savedAt'].includes(k)))
    throw Error('Personal workspace contains unsupported state.');
  if (v.schemaVersion === 8)
    throw Error('Personal Coding selection unavailable.');
  if (v.schemaVersion !== 9) {
    plainPersonalRows(v.conversations);
    return parseStoredWorkspace('user', value);
  }
  if (Object.keys(v).length !== 6 || v.access !== 'user' || !Number.isSafeInteger(v.revision) || Number(v.revision) < 0 || !Number.isSafeInteger(v.savedAt) || Number(v.savedAt) < 0 || typeof v.currentId !== 'string')
    throw Error('Invalid Personal Imagine workspace.');
  const workspace = cleanPersonalWorkspace(v.conversations, v.currentId);
  const plain = workspace.conversations.map(({ personalKind: _kind, messages, ...row }) => ({ ...row, messages: messages.map(({ personalImageId: _image, ...m }) => m) }));
  const checked = parseStoredWorkspace('user', { ...v, schemaVersion: 7, conversations: plain });
  return { ...checked, schemaVersion: 9, conversations: workspace.conversations };
}
/** Physical writer registry excludes session/epoch: old and new admissions never get competing queues. */

function personalFileStamp(file:string){
 const fd=openSync(file,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);try{const stat=fstatSync(fd);if(!stat.isFile()||stat.nlink!==1||stat.size>MAX_WORKSPACE_BYTES)throw Error('Personal workspace unavailable.');const bytes=readFileSync(fd),named=lstatSync(file);if(named.isSymbolicLink()||named.dev!==stat.dev||named.ino!==stat.ino)throw Error('Personal workspace changed.');return `${stat.dev}:${stat.ino}:${createHash('sha256').update(bytes).digest('hex')}`;}finally{closeSync(fd);}
}
async function readPersonalWorkspace(dir:string,check:()=>void){
  check();const access='user',file=path.join(dir,'user.json');
  let handle:Awaited<ReturnType<typeof fs.open>>|undefined;
  try {
   const stamp=checkedDirectory(dir);check();
   handle=await fs.open(file,fsConstants.O_RDONLY|fsConstants.O_NOFOLLOW);const stat=await handle.stat();
   if(!stat.isFile()||stat.nlink!==1||stat.size>MAX_WORKSPACE_BYTES)throw Error('Personal workspace unavailable.');
   const bytes=await handle.readFile('utf8'),raw=JSON.parse(bytes);check();
   if(checkedDirectory(dir)!==stamp)throw Error('Conversation directory changed.');
   const current=lstatSync(file);if(current.dev!==stat.dev||current.ino!==stat.ino||current.isSymbolicLink())throw Error('Conversation file changed.');
   if(!raw||Object.keys(raw).some(k=>!['schemaVersion','revision','access','currentId','conversations','savedAt'].includes(k)))throw Error('Personal workspace contains unsupported state.');
   const workspace=validatePersonalWorkspace(raw);check();return {exists:true,workspace,path:file,directoryStamp:stamp,fileStamp:`${stat.dev}:${stat.ino}:${createHash('sha256').update(bytes).digest('hex')}`};
  }finally{await handle?.close();check();}
}
export function createConversationOwner(scope:ContentScope, imaginePermit?:{check:()=>void}) {
 const binding=conversationPartitionAccess(scope),partitionCheck=()=>{conversationPartitionAccess(scope);};
 const check=()=>{partitionCheck();imaginePermit?.check();};
 const studioRoot=async()=>{check();if((await readConfig()).dataRoot!==binding.root)throw Error('The data root does not match the admitted content scope.');check();};
 if(scope.principal==='studio')return {
  readImagineTurn: async (_conversationId: string, _userMessageId: string) => { throw Error('Personal Imagine requires Personal scope.'); },
  reserveImagineReply: async (_conversationId: string, _userMessageId: string, _guard: () => void = () => { }) => { throw Error('Personal Imagine requires Personal scope.'); },
  editConversation:async(_body:Record<string,unknown>)=>{throw Error('Personal chat edits require Personal scope.');},
  transitionConversation:async(_id:string,_state:'active'|'archived'|'deleted',_revision:unknown)=>{throw Error('Personal lifecycle requires Personal scope.');},
  reserveTextReply: async (_conversationId: string, _userMessageId: string, _guard: () => void = () => { }) => { throw Error('Personal text reservation requires Personal scope.'); },
  loadWorkspace:async(access:ConversationAccess)=>{await studioRoot();const value=await loadWorkspace(access);check();return value;},
  saveWorkspace:async(access:ConversationAccess,rows:unknown,current:unknown,revision:unknown)=>{await studioRoot();const value=await saveWorkspace(access,rows,current,revision,check);check();return value;},
  createConversation:async(input:Record<string,unknown>)=>{await studioRoot();const value=await createConversation(input,check);check();return value;},
 };
 const dir=path.join(binding.root,'conversations');

 const seat=(access:ConversationAccess)=>{check();if(access!=='user')throw Error('Personal seat unavailable.');};
 const visible=(c:StoredConversation)=>Boolean(c.personalKind==='imagine')===Boolean(imaginePermit);
 const project = (workspace: ConversationWorkspace): ConversationWorkspace => {
   const conversations = workspace.conversations.filter(visible);
   return { ...workspace, schemaVersion: imaginePermit ? 9 : Math.min(workspace.schemaVersion, 7) as ConversationWorkspace['schemaVersion'],
     conversations, currentId: conversations.some(c => c.id === workspace.currentId) ? workspace.currentId : conversations.find(c => !c.state || c.state === 'active')?.id ?? '' };
 };
 const loadRaw=async(access:ConversationAccess)=>{seat(access);return readPersonalWorkspace(dir,check);};
 const load=async(access:ConversationAccess)=>{const loaded=await loadRaw(access);return {...loaded,workspace:project(loaded.workspace)};};
 const mutate = async (expected: number | undefined, transform: (current: ConversationWorkspace, storageBytes: number) => {
   conversations: unknown;
   currentId: unknown;
 } | undefined | Promise<{
   conversations: unknown;
   currentId: unknown;
 } | undefined>, effectGuard: () => void = () => { }, publication?: {
   conversationId: string;
   reply: StoredMessage;
 }, lifecycle = false) => {
   check();
   return serializePersonalContent(scope, async () => {
     check();
     const loaded = await loadRaw('user'), current = loaded.workspace;
     if (expected !== undefined && current.revision !== expected)
       throw new WorkspaceConflict(expected, current.revision);
     if (current.revision === Number.MAX_SAFE_INTEGER)
       throw Error('Workspace revision exhausted.');
     const changed = await transform(structuredClone(project(current)), Buffer.byteLength(JSON.stringify(current, null, 2)) + 1);
     if (!changed) {
       check();
       return project(current);
     }
     plainPersonalRows(changed.conversations, Boolean(imaginePermit));
     if (!(changed.conversations as StoredConversation[]).every(visible))
       throw Error('Personal conversation scope differs.');
     const hidden = current.conversations.filter(c => !visible(c));
     const workspace = cleanPersonalWorkspace([...hidden, ...changed.conversations as StoredConversation[]], changed.currentId);
     preserveCompletion(current, workspace, publication);
     for (const c of workspace.conversations) {
       const old = current.conversations.find(v => v.id === c.id);
       if (!old) {
         if (c.projectId && Object.hasOwn(c, 'pinned'))
           throw Error('Project chat pins are unavailable.');
         if (personalLifecycleFields.some(k => Object.hasOwn(c, k)))
           throw Error('Personal lifecycle is server-owned.');
         continue;
       }
       if (personalTurns.get(binding.root)?.has(c.id) && publication?.conversationId !== c.id && !isDeepStrictEqual(c, old))
         throw new PersonalChatOperationRefused('PERSONAL_BUSY', 'An active reply must finish before changing this chat.');
       if (!lifecycle && !isDeepStrictEqual(personalLifecycle(c), personalLifecycle(old)))
         throw Error('Personal lifecycle is server-owned.');
       if (!lifecycle && old.state && old.state !== 'active' && !isDeepStrictEqual(c, old))
         throw new PersonalChatOperationRefused('PERSONAL_INACTIVE', 'Restore this chat before editing it.');
       if (old.projectId && c.pinned !== old.pinned)
         throw Error('Project chat pins are unavailable.');
     }
     workspace.schemaVersion = Math.max(current.schemaVersion, workspace.schemaVersion) as ConversationWorkspace['schemaVersion'];
     if (current.conversations.some(c => !workspace.conversations.some(next => next.id === c.id)))
       throw Error('Personal deletion is unavailable.');
     const references = workspace.conversations.flatMap(c => c.projectId ? [c.projectId] : []);
     const validateReferences = references.length ? await createPersonalProjects(scope).validateReferences(references) : () => { };
     const turns = personalTurns.get(binding.root);
     const reservations = (turns?.size ?? 0) - (publication && turns?.has(publication.conversationId) ? 1 : 0);
     workspace.revision = current.revision + 1;
     check();
     await writeWorkspaceAt(dir, 'user', workspace, () => { check(); effectGuard(); validateReferences(); }, loaded.directoryStamp, undefined, partitionCheck, reservations * PERSONAL_REPLY_RESERVED_BYTES);
     check();
     return project(workspace);
   });
 };
 const reserveReply = async (conversationId: string, userMessageId: string, guard: () => void = () => { }) => {
   let captured: StoredConversation | undefined;
   const reservation = {};
   try {
     await mutate(undefined, (current, storageBytes) => {
       guard();
       const c = current.conversations.find(c => c.id === conversationId);
       if (!c || c.messages.at(-1)?.id !== userMessageId || c.messages.at(-1)?.role !== 'user' || c.messages.some(m => !['user', 'assistant'].includes(m.role)))
         throw Error('Personal canonical turn unavailable.');
       if (c.state && c.state !== 'active')
         throw new PersonalChatOperationRefused('PERSONAL_INACTIVE', 'Restore this chat before replying.');
       const turns = personalTurns.get(binding.root) ?? new Map<string, object>();
       if (turns.has(conversationId))
         throw new PersonalChatOperationRefused('PERSONAL_BUSY', 'An active reply must finish before changing this chat.');
       const encodedBytes = storageBytes;
       if (encodedBytes + (turns.size + 1) * PERSONAL_REPLY_RESERVED_BYTES > MAX_WORKSPACE_BYTES)
         throw new PersonalChatOperationRefused('PERSONAL_HISTORY_FULL', PERSONAL_HISTORY_REPLY_FULL);
       captured = structuredClone(c);
       turns.set(conversationId, reservation);
       personalTurns.set(binding.root, turns);
       return undefined;
     });
   }
   catch (error) {
     const turns = personalTurns.get(binding.root);
     if (turns?.get(conversationId) === reservation)
       turns.delete(conversationId);
     if (!turns?.size)
       personalTurns.delete(binding.root);
     throw error;
   }
   const original = captured!;
   let released = false, published = false;
   const fence = () => {
     check();
     guard();
     if (released || published)
       throw Error('Personal reply reservation ended.');
   };
   return { messages: Object.freeze(original.messages.map(m => Object.freeze({ ...m }))),
     check: fence, release: () => {
       released = true;
       const turns = personalTurns.get(binding.root);
       if (turns?.get(conversationId) === reservation)
         turns.delete(conversationId);
       if (!turns?.size)
         personalTurns.delete(binding.root);
     },
     publish: async (assistant: StoredMessage, publicationCheck?: () => Promise<void>) => {
       fence();
       const issued = cleanMessage(structuredClone(assistant));
       const allowed = imaginePermit ? ['id', 'role', 'content', 'createdAt', 'personalImageId'] : ['id', 'role', 'content', 'createdAt', 'completionReason', 'endedEarly'];
       if (issued.role !== 'assistant' || Object.keys(assistant).some(k => !allowed.includes(k)))
         throw Error('Personal reply fields unavailable.');
       if (imaginePermit) {
         if (!isPersonalImageId(assistant.personalImageId))
           throw Error('Personal image reference required.');
         issued.personalImageId = assistant.personalImageId;
       }
       return mutate(undefined, async (current) => {
         fence();
         const c = current.conversations.find(c => c.id === conversationId);
         if (!c || !isDeepStrictEqual(c, original) || c.messages.some(m => m.id === issued.id))
           throw Error('Personal reply destination changed.');
         await publicationCheck?.();
         fence();
         published = true;
         return { currentId: current.currentId, conversations: current.conversations.map(v => v === c ? { ...c, updatedAt: Date.now(), messages: [...c.messages, issued] } : v) };
       }, () => {
         check();
         guard();
         if (released)
           throw Error('Personal reply reservation ended.');
       }, { conversationId, reply: issued });
     } };
 };
 return {
  reserveTextReply: async (conversationId: string, userMessageId: string, guard: () => void = () => { }) => {
    if (imaginePermit)
      throw Error('Personal text cannot reply in Imagine.');
    const reservation = await reserveReply(conversationId, userMessageId, guard);
    return { ...reservation, messages: Object.freeze(reservation.messages.map(({ role, content }) => Object.freeze({ role: role as 'user' | 'assistant', content }))) };
  },
  reserveImagineReply: async (conversationId: string, userMessageId: string, guard: () => void = () => { }) => {
    if (!imaginePermit)
      throw Error('Personal Imagine authority required.');
    return reserveReply(conversationId, userMessageId, guard);
  },
  readImagineTurn: async (conversationId: string, userMessageId: string) => {
    if (!imaginePermit)
      throw Error('Personal Imagine authority required.');
    const { workspace } = await load('user');
    check();
    const conversation = workspace.conversations.find(c => c.id === conversationId);
    if (!conversation || conversation.state && conversation.state !== 'active')
      throw Error('Personal Imagine conversation unavailable.');
    const index = conversation.messages.findIndex(m => m.id === userMessageId && m.role === 'user');
    if (index < 0)
      throw Error('Personal Imagine turn unavailable.');
    const assistant = conversation.messages[index + 1];
    if (index !== conversation.messages.length - 1 && (!assistant?.personalImageId || assistant.role !== 'assistant'))
      throw Error('Personal Imagine turn changed.');
    return { workspace, messages: conversation.messages.slice(0, index + 1), ...(assistant ? { imageId: assistant.personalImageId } : {}) };
  },
  editConversation:async(body:Record<string,unknown>)=>{
   const input=structuredClone(body);
   return mutate(requireRevision(input.expectedRevision),current=>{
    if(!imaginePermit)return applyPersonalChatEdit(current,input);
    const edit=input.edit as Record<string,unknown>|undefined;
    if(!edit||!['append','rename','pin'].includes(String(edit.kind)))throw Error('Personal Imagine edit unavailable.');
    if(!isPersonalImageId(input.conversationId)||edit.kind==='append'&&!isPersonalImageId(edit.messageId))throw Error('Personal Imagine turn identity invalid.');
    if(edit.draft&&(edit.draft as Record<string,unknown>).projectId!==null)throw Error('Personal Imagine Project unavailable.');
    const result=applyPersonalChatEdit(current,input);
    const created=result.conversations.find(c=>c.id===input.conversationId);
    if(created&&!created.personalKind)created.personalKind='imagine';
    return result;
   });
  },
  transitionConversation:async(id:string,state:'active'|'archived'|'deleted',revision:unknown)=>{
   if(typeof id!=='string'||!id||!['active','archived','deleted'].includes(state))throw Error('Personal lifecycle action invalid.');
   let timeCheck=()=>{};
   return mutate(requireRevision(revision),async current=>{
    const item=current.conversations.find(c=>c.id===id);if(!item||item.projectId)throw Error('Detached own chat required.');
    if(personalTurns.get(binding.root)?.has(id))throw new PersonalChatOperationRefused('PERSONAL_BUSY','An active reply must finish before changing this chat.');
    if((item.state??'active')===state)return undefined;
    if(item.state==='deleted'&&state!=='active')throw new PersonalChatOperationRefused('PERSONAL_INACTIVE','Restore this chat before changing it.');
    if(item.state==='deleted'){
     let now:number;try{const authority=await purgeClock.authority(binding.canonicalRoot);if(!authority)throw Error('Clock unconfirmed.');now=authority.eligibleAt;const clockCheck=purgeClock.guardAuthority(authority);timeCheck=()=>{if(clockCheck()>=item.purgeAfter!)throw new PersonalChatOperationRefused('PERSONAL_RECOVERY_EXPIRED','Recovery deadline passed; pending permanent deletion.');};}catch{throw new PersonalChatOperationRefused('PERSONAL_CLOCK_REQUIRED',"Chat restore isn't working. Contact your Admin.");}
     if(now>=item.purgeAfter!)throw new PersonalChatOperationRefused('PERSONAL_RECOVERY_EXPIRED','Recovery deadline passed; pending permanent deletion.');
    }
    const {archivedAt:_a,archiveCause:_b,deletedAt:_c,purgeAfter:_d,beforeDeleteState:_e,beforeDeleteArchivedAt:_f,beforeDeleteArchiveCause:_g,...stable}=item;
    const at=Date.now(),next:StoredConversation=state==='archived'?{...stable,state,archivedAt:at,archiveCause:{kind:'individual'}}
     :state==='deleted'?{...stable,state,deletedAt:at,purgeAfter:at+PROJECT_RECOVERY_MS,beforeDeleteState:item.state==='archived'?'archived':'active',...(item.state==='archived'?{beforeDeleteArchivedAt:item.archivedAt!,beforeDeleteArchiveCause:item.archiveCause!}:{})}
     :item.state==='deleted'&&item.beforeDeleteState==='archived'?{...stable,state:'archived',archivedAt:item.beforeDeleteArchivedAt!,archiveCause:item.beforeDeleteArchiveCause!}:{...stable,state:'active'};
    const rows=current.conversations.map(c=>c===item?next:c),currentId=current.currentId===id&&next.state!=='active'?rows.find(c=>(c.state??'active')==='active')?.id??null:current.currentId;
    return {conversations:rows,currentId};
   },()=>{try{timeCheck();}catch(error){if(error instanceof PersonalChatOperationRefused)throw error;throw new PersonalChatOperationRefused('PERSONAL_CLOCK_REQUIRED',"Chat restore isn't working. Contact your Admin.");}},undefined,true);
  },
  loadWorkspace:load,
  saveWorkspace:async(access:ConversationAccess,rows:unknown,current:unknown,revision:unknown)=>{
   if(imaginePermit)throw Error('Personal Imagine requires a typed edit.');
   seat(access);const expected=requireRevision(revision),frozen=structuredClone(rows);plainPersonalRows(frozen);
   return mutate(expected,before=>{
    const next=(frozen as StoredConversation[]).map(c=>{
     if(!before.conversations.some(old=>old.id===c.id)&&c.id.startsWith('created_'))throw Error('Reserved conversation identity.');
     return {...c,experience:'zeroos'};
    });return {conversations:next,currentId:current};
   });
  },
  createConversation:async(raw:Record<string,unknown>)=>{
   if(imaginePermit)throw Error('Personal Imagine starts with its first saved turn.');
   check();const input=structuredClone(raw),keys=['version','operationId','access','expectedRevision','experience','projectId'];
   if(Object.keys(input).length!==keys.length||keys.some(k=>!Object.hasOwn(input,k))||input.version!==1||input.access!=='user'||input.experience!=='zeroos'||input.projectId!==null&&typeof input.projectId!=='string')throw Error('Personal creation is plain text only.');
   const expected=requireRevision(input.expectedRevision),operationId=cleanString(input.operationId,'operationId',200);
   const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
   const prefix='created_'+hash(['conversation-create-v1','user',operationId])+'_',id=prefix+hash(['zeroos',input.projectId,expected]);
   const workspace=await mutate(undefined,current=>{
    const old=current.conversations.find(c=>c.id.startsWith(prefix));if(old){if(old.id!==id)throw new WorkspaceConflict(expected,current.revision);return undefined;}
    if(current.revision!==expected)throw new WorkspaceConflict(expected,current.revision);
    const at=Date.now();return {currentId:id,conversations:[...current.conversations,{id,title:'New Chat',createdAt:at,updatedAt:at,experience:'zeroos',...(input.projectId===null?{}:{projectId:input.projectId}),messages:[]}]};
   });return {conversationId:id,revision:workspace.revision};
  },
 };
}

/** Maintenance-only single-workspace expiry. Capture closes every physical writer first. */
export async function expirePersonalChats(capture:PersonalCapture,layout:import('./contentLayout.js').RootLayoutCapability,start=0,guard:()=>void=()=>{}){
 const {checkedLayoutPartitions}=await import('./contentLayout.js'),root=personalCaptureRoot(capture);
 if(layout.root!==root)throw Error('Personal expiry root differs.');const parts=checkedLayoutPartitions(layout);
 const at=await purgeClock.authority(root);if(!at)return {chats:0,next:start};const clockCheck=purgeClock.guardAuthority(at);
 const bindingCheck=()=>{guard();if(personalCaptureRoot(capture)!==root)throw Error('Personal capture changed.');layout.check();};
 const check=()=>{bindingCheck();clockCheck();};
 let chats=0,visited=0;
 for(;visited<Math.min(parts.length,16)&&chats<100;visited++){
  check();const part=parts[(start+visited)%parts.length],dir=path.join(root,part.relativePath,'conversations'),loaded=await readPersonalWorkspace(dir,check),current=loaded.workspace;
  const due=new Set(current.conversations.filter(c=>!c.projectId&&c.state==='deleted'&&c.purgeAfter!<=at.eligibleAt&&!personalTurns.get(path.dirname(dir))?.has(c.id)).slice(0,100-chats).map(c=>c.id));
  if(!due.size)continue;if(current.revision===Number.MAX_SAFE_INTEGER)throw Error('Workspace revision exhausted.');
  const conversations=current.conversations.filter(c=>!due.has(c.id)),workspace={...current,revision:current.revision+1,conversations,currentId:current.currentId&&due.has(current.currentId)?conversations.find(c=>(c.state??'active')==='active')?.id??conversations[0]?.id??'':current.currentId};
  const unchanged=()=>{check();if(personalFileStamp(path.join(dir,'user.json'))!==loaded.fileStamp)throw Error('Personal expiry workspace changed.');};
  await writeWorkspaceAt(dir,'user',workspace,unchanged,loaded.directoryStamp,undefined,bindingCheck,0);chats+=due.size;
 }
 return {chats,next:parts.length?(start+visited)%parts.length:0};
}
