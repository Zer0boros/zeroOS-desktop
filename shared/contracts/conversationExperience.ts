/** Reviewed Run31-R1 v5 forms. Pure parsing only; later packets own their writers. */
export const MAX_CONVERSATION_ID_LENGTH = 200;
export type ConversationExperience='zeroos'|'zer0';
export type ReadState={throughMessageId:string|null;forcedUnread:boolean};
export type ForkRef={version:1;kind:'history'|'code-copy';operationId:string;source:{access:'user'|'advanced'|'admin';conversationId:string;revision:number;throughMessageId:string}|null;messageMap:{sourceId:string;newId:string;sha256:string}[];omitted:{attachments:number;systemRows:number};seedOperationId:string|null;createdAt:number};
export type ReferenceSnapshot={sourceConversationId:string;sourceRevision:number;throughMessageId:string;titleAtCapture:string;rows:{id:string;role:'user'|'assistant';content:string;sha256:string}[];coverage:{includedIds:string[];excludedCount:number;completeRange:boolean};sha256:string};
export type InputRef={version:1;projectContext:{projectId:string;projectRevision:number;selectedSourceIds:string[]}|null;references:ReferenceSnapshot[]};
export type ConversationOrganization={version:1;revision:number;sort:'recent'|'manual';sections:{id:string;name:string;order:number}[];projectPlacements:{projectId:string;pinned:boolean;sectionId:string|null;order:number}[]};
export type ConversationExperienceFields={experience?:ConversationExperience;sectionId?:string|null;sortOrder?:number;readState?:ReadState;forkRef?:ForkRef};
export const EXPERIENCE_FIELDS=['experience','sectionId','sortOrder','readState','forkRef'] as const;
function fail():never{throw new Error('Invalid closed Conversations v5 form.');}
function object(v:unknown,keys:readonly string[]):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))fail();return v as Record<string,unknown>;}
function text(v:unknown,max=200):string{if(typeof v!=='string'||!v||v.length>max||v.includes('\0'))fail();return v;}
function integer(v:unknown):number{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<0)fail();return v;}
function bool(v:unknown):boolean{if(typeof v!=='boolean')fail();return v;}
function nullable(v:unknown){return v===null?null:text(v);}
function array(v:unknown,max:number):unknown[]{if(!Array.isArray(v)||v.length>max)fail();return v;}
function sha(v:unknown){if(typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v))fail();return v;}
function unique(values:string[]){if(new Set(values).size!==values.length)fail();}
export function parseExperience(v:unknown):ConversationExperience{if(v!=='zeroos'&&v!=='zer0')fail();return v;}
export function experienceLabel(v:ConversationExperience|undefined){return v==='zeroos'?'zeroOS':v==='zer0'?'ZER0':'Legacy';}
/** Owner amendment 2026-10-16: the selected experience owns visible history. Untagged Legacy belongs to ordinary zeroOS Chat. */
export function conversationInExperience(row:{experience?:ConversationExperience},experience:ConversationExperience){return experience==='zer0'?row.experience==='zer0':row.experience!=='zer0';}
export function parseForkRef(value:unknown):ForkRef{
 const v=object(value,['version','kind','operationId','source','messageMap','omitted','seedOperationId','createdAt']);if(v.version!==1||!['history','code-copy'].includes(String(v.kind)))fail();text(v.operationId);integer(v.createdAt);nullable(v.seedOperationId);
 if(v.source!==null){const s=object(v.source,['access','conversationId','revision','throughMessageId']);if(!['user','advanced','admin'].includes(String(s.access)))fail();text(s.conversationId);text(s.throughMessageId);integer(s.revision);}
 const rows=array(v.messageMap,20000).map(r=>{const m=object(r,['sourceId','newId','sha256']);text(m.sourceId);sha(m.sha256);return text(m.newId);});unique(rows);
 const o=object(v.omitted,['attachments','systemRows']);integer(o.attachments);integer(o.systemRows);
 if(v.kind==='history'&&(v.source===null||v.seedOperationId!==null)||v.kind==='code-copy'&&v.seedOperationId===null)fail();return structuredClone(value) as ForkRef;
}
export function parseExperienceFields(item:Record<string,unknown>):ConversationExperienceFields{
 const out:ConversationExperienceFields={};
 if(Object.hasOwn(item,'experience'))out.experience=parseExperience(item.experience);
 if(Object.hasOwn(item,'sectionId'))out.sectionId=nullable(item.sectionId);
 if(Object.hasOwn(item,'sortOrder'))out.sortOrder=integer(item.sortOrder);
 if(Object.hasOwn(item,'readState')){const r=object(item.readState,['throughMessageId','forcedUnread']);out.readState={throughMessageId:nullable(r.throughMessageId),forcedUnread:bool(r.forcedUnread)};}
 if(Object.hasOwn(item,'forkRef'))out.forkRef=parseForkRef(item.forkRef);return out;
}
export function parseInputRef(value:unknown):InputRef{
 const v=object(value,['version','projectContext','references']);if(v.version!==1)fail();
 if(v.projectContext!==null){const p=object(v.projectContext,['projectId','projectRevision','selectedSourceIds']);text(p.projectId);integer(p.projectRevision);unique(array(p.selectedSourceIds,8).map(x=>text(x)));}
 let chars=0;const sources:string[]=[];
 for(const r of array(v.references,2)){const s=object(r,['sourceConversationId','sourceRevision','throughMessageId','titleAtCapture','rows','coverage','sha256']);sources.push(text(s.sourceConversationId));integer(s.sourceRevision);text(s.throughMessageId);text(s.titleAtCapture,240);sha(s.sha256);let size=0;
  const ids=array(s.rows,12).map(row=>{const m=object(row,['id','role','content','sha256']);if(!['user','assistant'].includes(String(m.role))||typeof m.content!=='string')fail();size+=m.content.length;sha(m.sha256);return text(m.id);});unique(ids);if(size>8000)fail();chars+=size;
  const c=object(s.coverage,['includedIds','excludedCount','completeRange']);integer(c.excludedCount);bool(c.completeRange);if(JSON.stringify(array(c.includedIds,12).map(x=>text(x)))!==JSON.stringify(ids))fail();
 }unique(sources);if(chars>12000)fail();return structuredClone(value) as InputRef;
}
export function parseOrganization(value:unknown):ConversationOrganization{
 const v=object(value,['version','revision','sort','sections','projectPlacements']);if(v.version!==1||!['recent','manual'].includes(String(v.sort)))fail();integer(v.revision);
 const ids=array(v.sections,64).map(row=>{const s=object(row,['id','name','order']);text(s.name,240);integer(s.order);return text(s.id);});unique(ids);
 unique(array(v.projectPlacements,500).map(row=>{const p=object(row,['projectId','pinned','sectionId','order']);bool(p.pinned);integer(p.order);const section=nullable(p.sectionId);if(section!==null&&!ids.includes(section))fail();return text(p.projectId);}));return structuredClone(value) as ConversationOrganization;
}
/** Keep all server-issued v5 fields through both shipped browser serializers. */
export function experienceFields(value:ConversationExperienceFields){return Object.fromEntries(EXPERIENCE_FIELDS.filter(k=>Object.hasOwn(value,k)).map(k=>[k,structuredClone(value[k])])) as ConversationExperienceFields;}
