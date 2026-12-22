import type {Conversation} from '../../lib/zeroos/types';

const cleanTitle=(value:string)=>value.replace(/\[truncated\]/giu,' ').replace(/\s+/gu,' ').trim();
const requestPrefix=/^(?:(?:please|can you|could you|would you)\s+)*(?:make|build|create|write|generate|implement|design)\s+(?:(?:me|us)\s+)?(?:(?:a|an|the)\s+)?/iu;
const detailBoundary=/[,;!?]|\.(?=\s|$)|\s+(?=(?:with|without|using|in|that|which|including|and\s+then)\b)/iu;

/** Name the first requested deliverable locally, leaving later instructions in the prompt. */
export function shortCodingChatTitle(prompt:string):string{
 const source=cleanTitle(prompt);
 const request=source.replace(requestPrefix,'');
 const subject=request.split(detailBoundary,1)[0]?.trim()||request;
 const words=(subject||source).split(' ').filter(Boolean);
 const title:string[]=[];
 let length=0;
 for(const word of words){
  const nextLength=length+Array.from(word).length+(title.length?1:0);
  if(nextLength>46||title.length>=6){
   if(title.length)break;
   continue;
  }
  title.push(word);
  length=nextLength;
 }
 const result=title.join(' ').replace(/[.:]+$/u,'');
 return result.replace(/^\p{L}/u,letter=>letter.toUpperCase())||'New Chat';
}

/** Recognize old prompt titles without overwriting independently named chats. */
export function chatDisplayTitle(chat:Pick<Conversation,'title'|'experience'|'messages'>):string{
 const saved=cleanTitle(chat.title);
 if(chat.experience==='zer0'){
  const prompt=chat.messages.find(message=>message.role==='user')?.content;
  if(prompt){
   const first=cleanTitle(prompt);
   if(saved===first||saved===cleanTitle(prompt.slice(0,80)))
    return shortCodingChatTitle(prompt);
  }
 }
 return saved||'New Chat';
}
