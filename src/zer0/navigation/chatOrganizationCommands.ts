import type {Conversation} from '../../lib/zeroos/types';

export const CHAT_COMMANDS=['rename','pin','read','project','section','delete'] as const;
export type ChatCommand=typeof CHAT_COMMANDS[number];
export function chatUnread(conversation:Conversation){
 const latest=conversation.messages.filter(m=>m.role==='user'||m.role==='assistant').at(-1)?.id??null;
 return !!conversation.readState&&(conversation.readState.forcedUnread||conversation.readState.throughMessageId!==latest);
}
export function chatCommandLabel(command:ChatCommand,conversation:Conversation){
 switch(command){
  case 'rename':return 'Rename';
  case 'pin':return conversation.pinned?'Unpin':'Pin';
  case 'read':return chatUnread(conversation)?'Mark as read':'Mark as unread';
  case 'project':return 'Move to Project / standalone';
  case 'section':return 'Section';
  case 'delete':return 'Move to Recently Deleted';
 }
}
/** The same closed arguments are used by pointer, context menu and keyboard paths. */
export function chatOrganizationArgs(conversation:Conversation,command:'rename'|'pin'|'read'|'project'|'section'|'reorder',value?:string|null,workspaceRevision=0){
 switch(command){
  case 'rename':return {op:'rename-chat',conversationId:conversation.id,expectedTitle:conversation.title,title:value};
  case 'pin':return {op:'pin',conversationId:conversation.id,expectedPinned:!!conversation.pinned,pinned:!conversation.pinned};
  case 'read':return chatUnread(conversation)?
   {op:'mark-read',conversationId:conversation.id,expectedReadState:conversation.readState,throughMessageId:conversation.messages.filter(m=>m.role==='user'||m.role==='assistant').at(-1)?.id??null}:
   {op:'mark-unread',conversationId:conversation.id,expectedReadState:conversation.readState??null};
  case 'project':return {op:'set-project',conversationId:conversation.id,expectedRevision:workspaceRevision,expectedProjectId:conversation.projectId??null,projectId:value};
  case 'section':return {op:'move',conversationId:conversation.id,expectedSectionId:conversation.sectionId??null,sectionId:value,beforeId:null};
  case 'reorder':return {op:'move',conversationId:conversation.id,expectedSectionId:conversation.sectionId??null,sectionId:conversation.sectionId??null,beforeId:value};
 }
}
