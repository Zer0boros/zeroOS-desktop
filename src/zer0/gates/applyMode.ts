/**
 * A7 apply mode.
 * The Owner's ruling (t830u, 16 Nov): one visible GLOBAL switch "Approve for me", OFF by
 * default, never preselected, remembered across launches (all projects, imported
 * folders included). Off = 'review' (visible Review step, then Apply). On = 'auto':
 * once a draft is ready the client sends the SAME two existing server gates
 * (approve with digest, then merge with digest) with no Review click.
 * 'oneStep' (one confirm for both gates) stays available behind code only.
 */
export type ApplyMode='review'|'oneStep'|'auto';
export const APPLY_MODE:ApplyMode='review';
/** The consent form never offers auto-apply; the only switch is "Approve for me" (A7 panel + Settings). */
export const AUTO_APPLY_OFFERED=false as const;
export const applyModeFor=(approveForMe:boolean):ApplyMode=>approveForMe?'auto':APPLY_MODE;
/** Client-side, like the ZER0 theme preference (src/zer0/theme.ts): no server setting. */
export const APPROVE_FOR_ME_KEY='zer0.approveForMe.v1';
type Store=Pick<Storage,'getItem'|'setItem'>;
type StorageEvents={addEventListener(type:'storage',listener:(e:{key:string|null;newValue:string|null})=>void):void};
export class ApproveForMeSetting{
 private value:boolean;private listeners=new Set<()=>void>();
 /** CR R2: other windows share the stored value; a 'storage' event from another window updates this one. */
 constructor(private readonly storage:Store|undefined,events?:StorageEvents){this.value=this.read();
  events?.addEventListener('storage',e=>{if(e.key!==APPROVE_FOR_ME_KEY&&e.key!==null)return;const on=e.key===null?false:e.newValue==='on';if(on===this.value)return;this.value=on;this.listeners.forEach(l=>l());});}
 private read(){try{return (this.storage?.getItem(APPROVE_FOR_ME_KEY)??null)==='on';}catch{return false;/* unavailable storage stays off */}}
 /** Fail-closed re-read right before a gate is sent: on only if storage still says 'on' (in-memory value when there is no storage). */
 stillOn=()=>{if(!this.value)return false;if(!this.storage)return true;const on=this.read();if(!on&&this.value){this.value=false;this.listeners.forEach(l=>l());}return on;};
 getSnapshot=()=>this.value;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 set(on:boolean){if(on===this.value)return;this.value=on;try{this.storage?.setItem(APPROVE_FOR_ME_KEY,on?'on':'off');}catch{/* in-memory only */}this.listeners.forEach(l=>l());}
}
function browserStorage():Store|undefined{try{return typeof window==='undefined'?undefined:window.localStorage;}catch{return undefined;}}
/** One global switch for every window and project. */
export const approveForMe=new ApproveForMeSetting(browserStorage(),typeof window==='undefined'?undefined:window as unknown as StorageEvents);
