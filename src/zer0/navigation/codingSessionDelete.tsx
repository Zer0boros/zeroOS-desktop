/**
 * 69202 one-confirmation Delete for an individual ZER0 Coding session (blueprint v1.21).
 * The server decides eligibility and reports what happened to the files; this view only shows it.
 * zeroOS chats and ZER0's zeroOS mode keep chatDeleteGuidance.tsx unchanged.
 */
import type {Conversation} from '../../lib/zeroos/types';
import type {ConversationExperience} from '../../../shared/contracts/conversationExperience';
import type {WorkspacePayload} from '../../lib/zeroos/conversationDurability';
import {bindCodingWorkspace} from '../api/draftScope';
import {boundedJsonRead} from '../../lib/zeroos/boundedJsonRead';
import {localBackendTransport} from '../api/localTransport';

export type CodingDeleteFiles='keep'|'trash';
export type CodingDeletePreview={version:1;conversationId:string;title:string|null;working:boolean;saving:boolean;projectInactive?:boolean;blockedReason?:string;
 pending:null|{files:CodingDeleteFiles;phase:string};folder:null|{name:string;path:string};
 trash:{available:true}|{available:false;reason:string;message:string};confirmation:string};
export type CodingDeleteOutcome={files:'none'|'kept'|'trashed'|'moved-elsewhere'|'replaced'|'unconfirmed';location?:string;folderName?:string;message:string};
export type CodingDeleteResult={version:1;conversationId:string;workspace:WorkspacePayload;outcome:CodingDeleteOutcome};

export const CODING_SESSION_DELETE_COPY={
 title:(name:string)=>`Delete “${name}”?`,
 body:'This removes the session and its unsaved drafts from ZER0. You can’t restore it in ZER0.',
 keep:'Keep its files',
 keepDetail:(folder:string)=>`The folder “${folder}” stays where it is.`,
 trash:'Move its files to the Trash',
 trashDetail:'Only the folder ZER0 made for this session.',
 confirm:'Delete',
 finish:'Finish deleting',
 cancel:'Cancel',
 pending:'Deleting this session didn’t finish. Delete again to finish it with the choice you made.',
 working:'ZER0 is still working in this session. Stop it, then delete.',
 saving:'A save or undo in this session hasn’t finished. Open the session to finish it, then delete.',
 projectInactive:'This session’s Project is archived or deleted. Restore the Project first, then delete.',
 unsavedReply:'Save a copy if needed, then dismiss the unsaved reply before deleting this chat.',
 loading:'Checking this session…',
 deleting:'Deleting…',
 uncertain:'ZER0 couldn’t confirm whether this session was deleted. Choose Delete again to finish; it won’t be deleted twice.',
 /** Exact server refusal (codingSessionDelete.ts CODING_DELETE_MESSAGES.missing). */
 missing:'This session no longer exists.',
} as const;

/** Only a ZER0 Coding session in ZER0 Coding uses this dialog. */
export const usesCodingSessionDelete=(conversation:Pick<Conversation,'experience'>,experienceForNew:ConversationExperience)=>conversation.experience==='zer0'&&experienceForNew==='zer0';

export function codingDeleteBlockedReason(preview:CodingDeletePreview,unsavedReply:boolean){
 if(unsavedReply)return CODING_SESSION_DELETE_COPY.unsavedReply;
 if(preview.pending)return null;
 if(preview.blockedReason)return preview.blockedReason;
 if(preview.working)return CODING_SESSION_DELETE_COPY.working;
 if(preview.saving)return CODING_SESSION_DELETE_COPY.saving;
 if(preview.projectInactive)return CODING_SESSION_DELETE_COPY.projectInactive;
 return null;
}

/** The choice that will actually be sent: a Trash choice that is no longer offered falls back to Keep. */
export function effectiveCodingDeleteChoice(preview:CodingDeletePreview,choice:CodingDeleteFiles):CodingDeleteFiles{
 if(preview.pending)return preview.pending.files;
 return choice==='trash'&&preview.folder&&preview.trash.available?'trash':'keep';
}

export class CodingDeleteRefusal extends Error{constructor(message:string,readonly status:number){super(message);}}
export class CodingSessionDeleteClient{
 constructor(private readonly requestFetch:typeof fetch=(...args)=>fetch(...args)){}
 private async post<T>(pathname:string,body:object,timeoutMs:number){
  const r=await boundedJsonRead<{ok:boolean;data:T;error?:{message?:string}}>(localBackendTransport.origin+pathname+'?experience=zer0',
   {method:'POST',credentials:'include',cache:'no-store',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)},{timeoutMs},'Delete',this.requestFetch);
  if(!r.response.ok||!r.body.ok)throw new CodingDeleteRefusal(r.body.error?.message??'Delete unavailable.',r.response.status);
  bindCodingWorkspace(r.body.data,false);
  return r.body.data;
 }
 preview(access:string,conversationId:string){return this.post<CodingDeletePreview>('/conversations/coding-delete/preview',{version:1,access,conversationId},20_000);}
 remove(body:{access:string;conversationId:string;files:CodingDeleteFiles;confirmation:string;operationId:string}){return this.post<CodingDeleteResult>('/conversations/coding-delete',{version:1,...body},90_000);}
}

export type CodingDeleteRun={kind:'deleted';result:CodingDeleteResult}|{kind:'refused';message:string}|{kind:'uncertain';message:string};
/** Exactly one request per click. A definite server refusal changed nothing; anything else is uncertain and the same operation is reused. */
export async function runCodingSessionDelete(client:Pick<CodingSessionDeleteClient,'remove'>,access:string,preview:CodingDeletePreview,files:CodingDeleteFiles,operationId:string):Promise<CodingDeleteRun>{
 try{return {kind:'deleted',result:await client.remove({access,conversationId:preview.conversationId,files:effectiveCodingDeleteChoice(preview,files),confirmation:preview.confirmation,operationId})};}
 catch(error){
  if(error instanceof CodingDeleteRefusal&&error.status>=400&&error.status<500)return {kind:'refused',message:error.message};
  return {kind:'uncertain',message:CODING_SESSION_DELETE_COPY.uncertain};
 }
}

export function CodingSessionDeleteBody({preview,choice,onChoice,busy,error,unsavedReply,onConfirm,onCancel}:{preview:CodingDeletePreview|null;choice:CodingDeleteFiles;onChoice:(files:CodingDeleteFiles)=>void;busy:boolean;error:string|null;unsavedReply:boolean;onConfirm:()=>void;onCancel:()=>void}){
 const copy=CODING_SESSION_DELETE_COPY;
 if(!preview)return <>{error?<p role="alert">{error}</p>:<p role="status">{copy.loading}</p>}<button disabled={busy} onClick={onCancel}>{copy.cancel}</button></>;
 const blocked=codingDeleteBlockedReason(preview,unsavedReply),selected=effectiveCodingDeleteChoice(preview,choice);
 if(preview.blockedReason&&!preview.pending)return <><p role="status">{blocked}</p><button disabled={busy} onClick={onCancel}>Close</button></>;
 return <>
  {preview.pending?<p role="status">{copy.pending}</p>:preview.folder&&<fieldset className="zer0-delete-files" disabled={busy}>
   <label><input type="radio" name="zer0-delete-files" value="keep" checked={selected==='keep'} onChange={()=>onChoice('keep')}/> {copy.keep} <small>{copy.keepDetail(preview.folder.name)}</small></label>
   <label><input type="radio" name="zer0-delete-files" value="trash" checked={selected==='trash'} disabled={!preview.trash.available} onChange={()=>onChoice('trash')}/> {copy.trash} <small>{preview.trash.available?copy.trashDetail:preview.trash.message}</small></label>
  </fieldset>}
  {blocked&&<p role="status">{blocked}</p>}
  <button disabled={busy||!!blocked} onClick={onConfirm}>{busy?copy.deleting:preview.pending?copy.finish:copy.confirm}</button>
  <button disabled={busy} onClick={onCancel}>{copy.cancel}</button>
  {error&&<p role="alert">{error}</p>}
 </>;
}
