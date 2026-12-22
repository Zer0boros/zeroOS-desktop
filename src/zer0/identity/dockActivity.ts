/** Closed decoration only: observed current activity, no execution IDs, commands or content. */
export function dockActivity({visible,connected,chatActive,chatStale,codingActive,codingStale}:{visible:boolean;connected:boolean;chatActive:boolean;chatStale:boolean;codingActive:boolean;codingStale:boolean}){
 return visible&&connected&&(chatActive&&!chatStale||codingActive&&!codingStale);
}

type DockHandler={postMessage:(value:unknown)=>void};
function dockHandler():DockHandler|undefined{
 if(typeof window==='undefined')return;
 const native=window as Window&{webkit?:{messageHandlers?:{zer0DockActivity?:DockHandler}}};
 return native.webkit?.messageHandlers?.zer0DockActivity;
}

/** Existing v1 path: `{version:1,working}` — keep for ZER0Shell / ConversationViews. */
export function publishDockActivity(working:boolean){
 dockHandler()?.postMessage({version:1,working});
}

export type DockNotifyKind='needs_you'|'ready'|'failed';
const NOTIFY_KINDS=new Set<DockNotifyKind>(['needs_you','ready','failed']);
const BADGE_MAX=99;
const NOTIFY_ID_MAX=64;

function validNotifyId(id:string):boolean{
 return typeof id==='string'&&/^[A-Za-z0-9_.-]{1,64}$/.test(id);
}

/** Closed v2 badge update; 0 clears. Does not change working. */
export function publishDockBadge(badge:number,working:boolean){
 if(!Number.isInteger(badge)||badge<0||badge>BADGE_MAX)return;
 dockHandler()?.postMessage({version:2,working,badge});
}

/** One-shot notify for Needs you / Ready / Failed only. */
export function publishDockNotify(kind:DockNotifyKind,working:boolean,id?:string){
 if(!NOTIFY_KINDS.has(kind))return;
 if(id!==undefined&&!validNotifyId(id))return;
 const notify=id===undefined?{kind}:{kind,id};
 dockHandler()?.postMessage({version:2,working,notify});
}

/** Optional combined v2 publish; omitted fields are not sent. */
export function publishDockProjection(input:{working:boolean;badge?:number;notify?:{kind:DockNotifyKind;id?:string}}){
 const body:Record<string,unknown>={version:2,working:!!input.working};
 if(input.badge!==undefined){
  if(!Number.isInteger(input.badge)||input.badge<0||input.badge>BADGE_MAX)return;
  body.badge=input.badge;
 }
 if(input.notify){
  if(!NOTIFY_KINDS.has(input.notify.kind))return;
  if(input.notify.id!==undefined&&!validNotifyId(input.notify.id))return;
  body.notify=input.notify.id===undefined?{kind:input.notify.kind}:{kind:input.notify.kind,id:input.notify.id};
 }
 dockHandler()?.postMessage(body);
}

/** Pure helpers for client tests (no window). */
export const dockActivitySchema={
 badgeMax:BADGE_MAX,
 notifyKinds:[...NOTIFY_KINDS] as DockNotifyKind[],
 validNotifyId,
 buildV1:(working:boolean)=>({version:1 as const,working:!!working}),
 buildV2:(input:{working:boolean;badge?:number;notify?:{kind:DockNotifyKind;id?:string}})=>{
  const body:Record<string,unknown>={version:2,working:!!input.working};
  if(input.badge!==undefined){
   if(!Number.isInteger(input.badge)||input.badge<0||input.badge>BADGE_MAX)return null;
   body.badge=input.badge;
  }
  if(input.notify){
   if(!NOTIFY_KINDS.has(input.notify.kind))return null;
   if(input.notify.id!==undefined&&!validNotifyId(input.notify.id))return null;
   body.notify=input.notify.id===undefined?{kind:input.notify.kind}:{kind:input.notify.kind,id:input.notify.id};
  }
  return body;
 },
};
