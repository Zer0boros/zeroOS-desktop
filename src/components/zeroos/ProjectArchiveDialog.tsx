import { useEffect, useRef, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { reviewProjectArchive, type ProjectArchiveReview, type ProjectChatKey } from '@/lib/zeroos/projectsApi';
import { conversationDurability } from '@/lib/zeroos/conversationApi';

export const projectChatKey = (chat: ProjectChatKey) => JSON.stringify([chat.access,chat.id]);
export function archiveSelection(review: ProjectArchiveReview, action: 'all' | 'none'): ProjectChatKey[] {
  return action === 'all' ? review.members.map(({access,id})=>({access,id})) : [];
}
export function ProjectArchiveChoices({review, selected, busy, onSelection}: {
  review: ProjectArchiveReview; selected: ProjectChatKey[]; busy: boolean; onSelection: (value: ProjectChatKey[])=>void;
}) {
  const chosen = new Set(selected.map(projectChatKey));
  return <div className="mt-4 space-y-3">
    <div className="flex gap-2">
      <Button variant="outline" size="sm" disabled={busy} onClick={()=>onSelection(archiveSelection(review,'all'))}>Select all</Button>
      <Button variant="outline" size="sm" disabled={busy} onClick={()=>onSelection(archiveSelection(review,'none'))}>Deselect all</Button>
    </div>
    {!review.members.length ? <p className="text-sm text-muted">This Project has no chats. You can still archive it.</p> : null}
    <div className="max-h-72 overflow-y-auto space-y-2">
      {review.members.map((chat,index)=><label key={projectChatKey(chat)} className="zero-workspace-choice flex items-center gap-3 rounded-lg border border-border p-3">
        <input type="checkbox" checked={chosen.has(projectChatKey(chat))} disabled={busy} onChange={event=>onSelection(event.target.checked
          ? [...selected,{access:chat.access,id:chat.id}] : selected.filter(item=>projectChatKey(item)!==projectChatKey(chat)))}/>
        <span className="min-w-0 flex-1 truncate">{chat.title || 'Untitled chat'}</span>
        <span className="text-xs text-muted">{chat.access} · {index+1}</span>
      </label>)}
    </div>
    <p className="text-sm text-muted">Selected chats stay in this archived Project. Unselected chats stay active outside the Project. Selecting none archives an empty Project.</p>
  </div>;
}
export function ProjectArchiveDialog({projectId, onClose, onArchive}: {
  projectId:string; onClose:()=>void;
  onArchive:(review:ProjectArchiveReview,selected:ProjectChatKey[])=>Promise<boolean>;
}) {
  const [review,setReview]=useState<ProjectArchiveReview>();
  const [selected,setSelected]=useState<ProjectChatKey[]>([]);
  const [choose,setChoose]=useState(false);
  const [busy,setBusy]=useState(true);
  const [error,setError]=useState('');
  const submitting=useRef(false);
  const pendingReview=useRef<{projectId:string;promise:Promise<ProjectArchiveReview>} | null>(null);
  useEffect(()=>{
    let valid=true;
    setReview(undefined);setSelected([]);setChoose(false);setBusy(true);setError('');
    if ((['user','advanced','admin'] as const).some(access=>conversationDurability.protected(access))) {
      setError('Finish or preserve local chat changes before reviewing Archive.');setBusy(false);return;
    }
    let pending=pendingReview.current;
    if (!pending || pending.projectId!==projectId) {
      pending={projectId,promise:reviewProjectArchive(projectId)};
      pendingReview.current=pending;
      const current=pending;
      void pending.promise.then(
        ()=>{if(pendingReview.current===current)pendingReview.current=null;},
        ()=>{if(pendingReview.current===current)pendingReview.current=null;},
      );
    }
    void pending.promise.then(result=>{
      if(valid){setReview(result);setSelected(archiveSelection(result,'all'));}
    }).catch(reason=>{if(valid)setError(reason instanceof Error?reason.message:'Project review is unavailable.');})
      .finally(()=>{if(valid)setBusy(false);});
    return ()=>{valid=false;};
  },[projectId]);
  const currentReview=review?.project.id===projectId?review:undefined;
  async function commit() {
    if(!currentReview || submitting.current)return;
    submitting.current=true;setBusy(true);setError('');
    try {
      if(await onArchive(currentReview,selected)){onClose();return;}
      setReview(undefined);
      setError('Archive could not be confirmed. Reopen to review current state. If a transition was interrupted, restart zeroOS to recover.');
    } catch(reason){setReview(undefined);setError(reason instanceof Error?reason.message:'Archive could not be confirmed. Reopen the review.');}
    finally{submitting.current=false;setBusy(false);}
  }
  return <Dialog open onOpenChange={open=>{if(!open&&!busy)onClose();}}><DialogContent className="zero-workspace zero-workspace-dialog w-[min(92vw,600px)] rounded-2xl border-border bg-elevated p-6 [&>button]:hidden">
    <DialogTitle>Archive {currentReview?.project.name ?? 'Project'}</DialogTitle>
    <DialogDescription>Review the current chats in every workspace before archiving this Project.</DialogDescription>
    {busy?<p role="status" className="text-sm text-muted">{submitting.current?'Archiving Project…':'Loading current Project chats…'}</p>:null}
    {error?<p role="alert" className="text-sm text-fail">{error}</p>:null}
    {currentReview?<>
      <label className="zero-workspace-choice zero-project-archive-choice flex gap-2"><input type="radio" name="archive-choice" checked={!choose} disabled={busy} onChange={()=>{setChoose(false);setSelected(archiveSelection(currentReview,'all'));}}/>Archive project and all chats</label>
      <label className="zero-workspace-choice zero-project-archive-choice flex gap-2"><input type="radio" name="archive-choice" checked={choose} disabled={busy} onChange={()=>setChoose(true)}/>Choose chats...</label>
      {choose?<ProjectArchiveChoices review={currentReview} selected={selected} busy={busy} onSelection={setSelected}/>:<p className="text-sm text-muted">All {currentReview.members.length} chats will stay with this Project.</p>}
    </>:null}
    <div className="mt-4 flex justify-end gap-2"><Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>
      <Button disabled={busy||!currentReview} onClick={()=>void commit()}>Archive</Button></div>
  </DialogContent></Dialog>;
}
