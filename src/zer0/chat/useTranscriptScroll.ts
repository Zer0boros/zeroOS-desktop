import {useLayoutEffect,useRef,useState} from 'react';
import type {BuildState} from '../state/buildController';
import type {ChatMessage} from '../../lib/zeroos/types';
/** Only transcript identity/content and an explicit Send may move the viewport. */
export class TranscriptScrollPolicy {
 identity='';content='';sequence=0;following=true;
 observe(scrollTop:number,scrollHeight:number,clientHeight:number){this.following=scrollHeight-scrollTop-clientHeight<=96;}
 update(identity:string,content:string,sequence:number,selection:boolean){
  const changed=identity!==this.identity,send=sequence!==this.sequence,newContent=content!==this.content;
  this.identity=identity;this.content=content;this.sequence=sequence;
  if(changed||send){this.following=true;return 'jump';}
  if(!newContent)return 'stay';
  return this.following&&!selection?'jump':'unread';
 }
}
/** Only visible content changes count; elapsed clocks and polling flags do not. */
export function buildTranscriptContent(state:BuildState){
 const content=(view:BuildState)=>{const t=view.task;return [t?.id,t?.status,t?.active,t?.summary,t?.save,t?.savedVersion,t?.error,t?.evidence,t?.finalSummary,view.steps,view.runs,view.result?.files,view.stale,view.error];};
 return JSON.stringify([content(state),Object.entries(state.history??{}).map(([id,view])=>[id,content(view)])]);
}
export function useTranscriptScroll(identity:string,messages:ChatMessage[],sequence:number,activity='',visible=true){
 const ref=useRef<HTMLDivElement>(null);
 const activeIdentity=useRef<string|null>(null);
 const visits=useRef(new Map<string,{policy:TranscriptScrollPolicy;top:number;unread:boolean}>());
 const [showJump,setShowJump]=useState(false);
 const content=JSON.stringify(messages.map(m=>[m.id,m.content]))+activity;
 const entry=()=>{let value=visits.current.get(identity);if(!value){value={policy:new TranscriptScrollPolicy(),top:0,unread:false};visits.current.set(identity,value);if(visits.current.size>80)visits.current.delete(visits.current.keys().next().value!);}return value;};
 const jump=()=>{const el=ref.current;if(!el||!visible)return;const visit=entry();visit.policy.following=true;visit.unread=false;el.scrollTo({top:el.scrollHeight,behavior:'instant'});visit.top=el.scrollTop;setShowJump(false);};
 useLayoutEffect(()=>{const el=ref.current;if(!visible){activeIdentity.current=null;return;}if(!el)return;const visit=entry(),selection=window.getSelection();
  // A Send in another conversation must not reset this retained reading position.
  if(activeIdentity.current!==identity)visit.policy.sequence=sequence;activeIdentity.current=identity;
  const action=visit.policy.update(identity,content,sequence,!!selection&&!selection.isCollapsed);
  if(action==='jump'){el.scrollTop=el.scrollHeight;visit.top=el.scrollTop;visit.unread=false;}
  else {el.scrollTop=visit.top;if(action==='unread')visit.unread=true;}
  setShowJump(visit.unread);
 },[identity,content,sequence,visible]);
 return {ref,showJump,jump,onScroll:()=>{const el=ref.current;if(!el||!visible)return;const visit=entry();visit.top=el.scrollTop;visit.policy.observe(el.scrollTop,el.scrollHeight,el.clientHeight);if(visit.policy.following){visit.unread=false;setShowJump(false);}}};
}
