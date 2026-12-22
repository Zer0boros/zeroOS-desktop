/** View identities are read-only data. Canonical existence/access is checked by Conversations. */
export type ConversationOpen={version:1;access:'user'|'advanced'|'admin';conversationId:string};
export function parseConversationOpen(value:unknown):ConversationOpen|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).length!==3||v.version!==1||!['user','advanced','admin'].includes(String(v.access))||typeof v.conversationId!=='string'||!v.conversationId.trim()||v.conversationId.length>200||v.conversationId.includes('\0'))return null;
 return {version:1,access:v.access as ConversationOpen['access'],conversationId:v.conversationId};
}
export type QuitProjection={version:1;taskActive:boolean;taskAwaitingAccess:boolean;taskStatusUnknown:boolean;sendUnconfirmed:boolean;actionUnconfirmed:boolean;unsentDraft:boolean};
export function combineQuitProjections(values:QuitProjection[]):QuitProjection{
 const flag=(key:Exclude<keyof QuitProjection,'version'>)=>values.some(v=>v[key]);
 return {version:1,taskActive:flag('taskActive'),taskAwaitingAccess:flag('taskAwaitingAccess'),taskStatusUnknown:flag('taskStatusUnknown'),sendUnconfirmed:flag('sendUnconfirmed'),actionUnconfirmed:flag('actionUnconfirmed'),unsentDraft:flag('unsentDraft')};
}
export function initialConversationOpen():ConversationOpen|null{
 if(typeof window==='undefined')return null;
 const native=(window as Window&{__ZER0_CONVERSATION_OPEN__?:unknown}).__ZER0_CONVERSATION_OPEN__;
 if(native!==undefined)return parseConversationOpen(native);
 const params=new URLSearchParams(window.location.hash.slice(1)),id=params.get('conversation');
 return id?parseConversationOpen({version:1,access:params.get('access')??'user',conversationId:id}):null;
}
export function nativeConversationViewsAvailable(){return typeof window!=='undefined'&&!!(window as Window&{__ZER0_NATIVE_CONVERSATION_VIEWS__?:boolean}).__ZER0_NATIVE_CONVERSATION_VIEWS__;}
export async function openConversationWindow(open:ConversationOpen){
 const valid=parseConversationOpen(open);if(!valid)throw new Error('Conversation view identity is invalid.');
 const handler=(window as Window&{webkit?:{messageHandlers?:{zer0ConversationViews?:{postMessage:(v:unknown)=>Promise<unknown>}}}}).webkit?.messageHandlers?.zer0ConversationViews;
 if(!nativeConversationViewsAvailable()||!handler)throw new Error('New windows require the native ZER0 host.');
 const reply=await handler.postMessage({...valid,action:'new-window'});
 if(!reply||typeof reply!=='object'||(reply as {ok?:boolean}).ok!==true)throw new Error((reply as {message?:string})?.message??'Window opening was not confirmed. No request was repeated.');
}
