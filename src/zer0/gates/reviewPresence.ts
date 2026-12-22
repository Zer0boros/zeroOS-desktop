/**
 * Where the Review panel lives (plan v3 §3a row 1): the right rail opens by itself
 * once per draft (desktop width only); if the user closes it, it stays closed for that
 * draft. Under about 1,100 px it is a sheet opened only from the card.
 */
export type ReviewLayout='desktop'|'drawer'|'compact';
export interface OpenRequest{path?:string;seq:number}
export function reviewSurface(layout:ReviewLayout):'rail'|'sheet'{return layout==='compact'?'sheet':'rail';}
/** One reviewable draft = one task head with a bound digest, ready for review or apply. */
export function reviewDraftKey(task:{id:string;status:string;bindingDigest:string|null;active:boolean}|null|undefined){
 return task&&!task.active&&task.bindingDigest&&['review_ready','approved'].includes(task.status)?task.id:null;
}
export class ReviewPresence{
 private autoOpened=new Set<string>();private listeners=new Set<()=>void>();private request:OpenRequest|null=null;private seq=0;
 subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
 getSnapshot=()=>this.request;
 /** True exactly once per draft, and only where the rail is a fixed panel (never a sheet or overlay). */
 takeAutoOpen(draftKey:string|null,layout:ReviewLayout){if(!draftKey||layout!=='desktop'||this.autoOpened.has(draftKey))return false;this.autoOpened.add(draftKey);return true;}
 /** Explicit open from the ending card, failure card or a file row (A5 onOpenReview). */
 open=(request:{path?:string}={})=>{this.request={...(request.path?{path:request.path}:{}),seq:++this.seq};this.listeners.forEach(l=>l());};
 consume(seq:number){if(this.request?.seq===seq){this.request=null;this.listeners.forEach(l=>l());}}
}
