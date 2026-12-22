/** ZER0 chat Delete: a Project chat is explained, never sent (ZER0-PROJECT-CHAT-DELETE-01). Server rules are unchanged. */
export const CHAT_DELETE_DESCRIPTION='Move this chat to Recently Deleted. This is recoverable Delete, not permanent deletion. Existing live-work protections still apply.';
export const PROJECT_CHAT_DELETE_GUIDANCE='This chat belongs to a project. To delete it, open the chat’s ⋯ menu and choose Project › Standalone. Then open ⋯ again and choose Delete.';
/** The one server refusal for deleting a Project member (server/conversations.ts transitionConversation). */
export const PROJECT_MEMBER_DELETE_REFUSAL='Project chats require a reviewed Project transition.';

export const chatDeleteDescription=(guidance:boolean)=>guidance?PROJECT_CHAT_DELETE_GUIDANCE:CHAT_DELETE_DESCRIPTION;
/** Translates only the exact Project-member refusal; every other message is kept word for word. */
export const chatDeleteMessage=(message:string|null|undefined)=>message===PROJECT_MEMBER_DELETE_REFUSAL?PROJECT_CHAT_DELETE_GUIDANCE:message??null;

export type ChatDeleteOutcome={kind:'deleted'}|{kind:'guidance'}|{kind:'error';message:string};
/** A chat known to be in a Project sends no request. A membership race returns the same guidance. */
export async function confirmChatDelete(chat:{id:string;projectId?:string|null},transition:(id:string,state:'deleted',projectId:string|null)=>Promise<unknown>):Promise<ChatDeleteOutcome>{
 if(chat.projectId)return {kind:'guidance'};
 try{await transition(chat.id,'deleted',null);return {kind:'deleted'};}
 catch(error){const message=error instanceof Error?error.message:'Delete unavailable.';
  return message===PROJECT_MEMBER_DELETE_REFUSAL?{kind:'guidance'}:{kind:'error',message};}
}

export function ChatDeleteActions({guidance,blocked,unsavedReply,error,onConfirm,onClose}:{guidance:boolean;blocked:boolean;unsavedReply:boolean;error:string|null;onConfirm:()=>void;onClose:()=>void}){
 if(guidance)return <button onClick={onClose}>Close</button>;
 return <>{unsavedReply&&<p role="status">Save a copy if needed, then dismiss the unsaved reply before deleting this chat.</p>}<button disabled={blocked||unsavedReply} onClick={onConfirm}>Confirm Delete</button>{error&&<p role="alert">{error}</p>}<button onClick={onClose}>Cancel</button></>;
}
