import type {ConversationState} from './conversationController';
import type {WorkspacePayload} from '../../lib/zeroos/conversationDurability';
import {workspaceDraftScope} from '../api/draftScope';
import {studioContentIdentity,type StudioAccess} from '../../lib/zeroos/studioAccess';

// One object per mounted pane, outside the keyed (and disposable) content subtree.
// The value is never serialized. A tag is a comparison, not an access grant.
type Pending={origin:symbol;identity:string;selection:string;id:string;text:string};

function selection(w:WorkspacePayload,id:string,view:string,revision:number){
 const row=w.conversations.find(c=>c.id===id),scope=workspaceDraftScope(w);
 if(!scope||!row||row.experience!=='zer0'||(row.state??'active')!=='active'||!Number.isSafeInteger(row.createdAt))return null;
 return JSON.stringify([scope.tag,w.access,view,revision,id,row.createdAt,row.codingProjectRef?.codingProjectId??null]);
}
function editing(state:ConversationState){
 // A settled turn remains in the controller for history. It is never copied.
 return state.experienceForNew==='zer0'&&state.phase==='idle'&&!state.hadUnconfirmedRequest
  &&!state.stopping&&!state.unsavedReply&&!state.organizationUncertain&&!state.firstWorkingLocation
  &&!state.startingCoding&&(!state.active||state.active.origin.conversationId!==state.selectedId);
}

export class CodingDraft {
 private value:Pending|null=null;
 private listeners=new Set<()=>void>();
 subscribe=(notify:()=>void)=>{this.listeners.add(notify);return()=>{this.listeners.delete(notify);};};
 pending=()=>this.value!==null;
 private update(value:Pending|null){
  if(value===this.value)return;
  this.value=value;
  for(const notify of this.listeners)notify();
 }
 clear=()=>this.update(null);
 pause(origin:symbol,previous:StudioAccess,state:ConversationState,view:string,revision:number,text:string){
  if(this.value||previous.phase!=='allowed'||previous.account!=='studio'||!text.trim()||!editing(state))return;
  const identity=studioContentIdentity(previous),id=state.selectedId;
  const key=id&&state.workspace&&selection(state.workspace,id,view,revision);
  if(identity&&id&&key)this.update({origin,identity,selection:key,id,text});
 }
 observe(next:StudioAccess){
  if(!this.value)return;
  const identity=studioContentIdentity(next);
  if(next.phase==='held'||next.phase==='disabled'||(identity&&identity!==this.value.identity))this.clear();
 }
 preferred(access:StudioAccess,w:WorkspacePayload,view:string,revision:number){
  const saved=this.value;
  if(!saved||access.phase!=='allowed'||studioContentIdentity(access)!==saved.identity||!workspaceDraftScope(w)?.read)return;
  if(saved.selection===selection(w,saved.id,view,revision))return saved.id;
 }
 take(origin:symbol,access:StudioAccess,state:ConversationState,view:string,revision:number,online:boolean,text:string){
  const saved=this.value;
  if(!saved||access.phase!=='allowed')return;
  // A healthy recheck left the editor mounted. It still owns all changes.
  if(saved.origin===origin||saved.identity!==studioContentIdentity(access)||text||state.attachments.length||state.sendSequence){
   this.clear();return;
  }
  if(!online||state.stale||state.loading||!state.workspace)return;
  const id=this.preferred(access,state.workspace,view,revision);
  this.clear();
  if(id&&id===state.selectedId&&editing(state))return saved.text;
 }
}
