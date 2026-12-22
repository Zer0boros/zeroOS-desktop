/** Closed, server-issued references; never a permission or executable request. */
export type CodingProjectRef = { version:1; codingProjectId:string };
export type ConversationWorkRef = ({ version:1 }|{version:2;previousTask:{taskId:string;submission:string}})&{ requestId:string; taskId:string; draftId:string;
  expectedDraftRevision:number; userTextSha256:string };
export type ConversationCodingOrigin = { access:'user'|'advanced'|'admin'; conversationId:string;
  userMessageId:string; requestId:string; userTextSha256:string };
export type CodingProposal = { kind:'zeroos.conversation-proposal'; version:1; route:'chat'|'build'|'ask' };
const object=(v:unknown,keys:string[]):Record<string,unknown>=>{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))throw new Error('Invalid conversation Coding contract.');return v as Record<string,unknown>;
};
export function codingReferenceId(v:unknown):string{if(typeof v!=='string'||! /^[A-Za-z0-9_-]{1,200}$/.test(v))throw new Error('Invalid conversation Coding identity.');return v;}
const digest=(v:unknown)=>{if(typeof v!=='string'||! /^[a-f0-9]{64}$/.test(v))throw new Error('Invalid conversation Coding digest.');return v;};
export function parseCodingProjectRef(v:unknown):CodingProjectRef{const o=object(v,['version','codingProjectId']);if(o.version!==1)throw new Error('Unsupported Coding project reference.');return {version:1,codingProjectId:codingReferenceId(o.codingProjectId)};}
export function parseConversationWorkRef(v:unknown):ConversationWorkRef{
 const version=(v as ConversationWorkRef)?.version;
 const o=object(v,['version','requestId','taskId','draftId','expectedDraftRevision','userTextSha256',...(version===2?['previousTask']:[])]);
 if((o.version!==1&&o.version!==2)||(o.version===1?o.expectedDraftRevision!==0:!Number.isSafeInteger(o.expectedDraftRevision)||Number(o.expectedDraftRevision)<1||Number(o.expectedDraftRevision)>Number.MAX_SAFE_INTEGER)||! /^task_[a-f0-9-]{36}$/.test(String(o.taskId))||! /^draft_[a-f0-9-]{36}$/.test(String(o.draftId)))throw new Error('Unsupported conversation work reference.');
 const common={requestId:codingReferenceId(o.requestId),taskId:String(o.taskId),draftId:String(o.draftId),expectedDraftRevision:Number(o.expectedDraftRevision),userTextSha256:digest(o.userTextSha256)};
 if(version===1)return {version:1,...common};
 const previous=object(o.previousTask,['taskId','submission']);
 if(!/^task_[a-f0-9-]{36}$/.test(String(previous.taskId)))throw new Error('Invalid previous Coding task.');
 return {version:2,...common,previousTask:{taskId:String(previous.taskId),submission:digest(previous.submission)}};
}
export function parseConversationCodingOrigin(v:unknown):ConversationCodingOrigin{
 const o=object(v,['access','conversationId','userMessageId','requestId','userTextSha256']);if(!['user','advanced','admin'].includes(String(o.access)))throw new Error('Invalid conversation access.');
 return {access:o.access as ConversationCodingOrigin['access'],conversationId:codingReferenceId(o.conversationId),userMessageId:codingReferenceId(o.userMessageId),requestId:codingReferenceId(o.requestId),userTextSha256:digest(o.userTextSha256)};
}
export function parseCodingProposal(v:unknown):CodingProposal{const o=object(v,['kind','version','route']);if(o.kind!=='zeroos.conversation-proposal'||o.version!==1||!['chat','build','ask'].includes(String(o.route)))throw new Error('Unsupported conversation proposal.');return {kind:o.kind,version:1,route:o.route as CodingProposal['route']};}
/** Current typed text only. Quoted/data text and attachment presence never authorize work. */
export function proposeCodingRoute(text:string,hasAttachments=false):CodingProposal{
 if(typeof text!=='string'||text.length>8000||!text.trim()||text.includes('\0'))throw new Error('Conversation request is unavailable or too large.');
 const typed=text.trim();
 // Ignore quoted examples when finding targets/negation, without turning a quote into a request.
 const plain=typed.replace(/```[\s\S]*?```|`[^`]*`|"[^"]*"|“[^”]*”/g,' ');
 const action=/^(?:(?:please|can you|could you|would you|will you|i would like you to|i want you to)\s+)*(build|create|make|write|edit|change|update|add|remove|fix|implement|generate)\b/i.exec(plain);
 let route:CodingProposal['route']='chat';
 if(action){
  const rest=plain.slice(action[0].length);
  const negate=new RegExp(`\\b(?:do not|don't|don’t|never)\\s+${action[1]}\\b`,'i').test(rest)||/\b(?:without (?:creating|editing|changing|writing)|no[, ]+just)\b/i.test(rest);
  const example=/\b(?:example|sample|snippet)\b/i.test(rest)&&! /\b(?:src|app|lib|server|test|tests)\/|\b(?:in|inside|into|under)\s+(?:(?:my|the|this|our|a)\s+)?(?:app|project|repo|repository)\b/i.test(rest);
  const prose=/^\s+(?:(?:me|a|an|the|some|one|short|brief|small)\s+)*(?:poem|haiku|story|song|essay|joke|dinner|plan)\b/i.test(rest)||/^(?:create|make|write|generate)$/i.test(action[1])&&/^\s+(?:(?:me|a|an|the|some|one|short|brief|small)\s+)*document\b/i.test(rest);
  const fileTarget=/\b(?:attached|attachment|uploaded|upload|this file|document)\b/i.test(rest);
  const codingTarget=/\b(?:app|application|html(?: page)?|web\s?page|website|site|landing page|home\s?page|portfolio|online (?:store|shop)|game|dashboard|calculator|api|script|code|coding|project|repository|repo|component|module|function|button|counter)\b|\b(?:src|app|lib|server|test|tests)\//i.test(rest);
  const ambiguous=/\b(?:or explain|or describe|or discuss)\b/i.test(rest)||/^\s+(?:it|this|that|something)\b/i.test(rest)&&!codingTarget;
  if(!negate&&!example&&!prose)route=fileTarget||ambiguous||codingTarget&&hasAttachments?'ask':codingTarget?'build':'chat';
 }
 return {kind:'zeroos.conversation-proposal',version:1,route};
}
