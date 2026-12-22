/** Closed untrusted provider protocol. Decoding has no IO or authority effects. */
import { callerObject as object, callerRequire as must, callerText, callerInteger, callerDigest, parseCallerTarget, type CallerTarget } from './callerContracts.js';
import { workspaceRelative } from './codingWorkspaceForms.js';
export type CallerRequest =
 | {family:'READ';op:'file';scopeId:string;relativePath:string;cursor:string|null;maxBytes:number}
 | {family:'READ';op:'list';scopeId:string;relativeDirectory:string;cursor:string|null;maxEntries:number}
 | {family:'EDIT';op:'create';relativePath:string;text:string}
 | {family:'EDIT';op:'edit';relativePath:string;beforeEvidenceId:string;expectedSha256:string;text:string}
 | {family:'CHECK';op:'run';profileId:string;checkKind:'typecheck'|'tests';snapshotId:string|null}
 | {family:'ACCESS';op:'propose';target:CallerTarget;extent:'file'|'subtree';operation:'read'|'edit'|'create'|'check';profileId:string|null;reason:string};
export type CallerResponse =
 | {kind:'zer0.caller-response';version:1;type:'FINAL';text:string;evidenceIds:string[]}
 | {kind:'zer0.caller-response';version:1;type:'CALL';token:string;request:CallerRequest}
 | {kind:'zer0.caller-response';version:1;type:'CONTINUATION_NEEDED';summary:string;evidenceIds:string[]};
/** Scan the JSON grammar before JSON.parse: duplicate keys (including escaped
 * aliases) and non-finite numeric values are never silently normalized. */
export function strictCallerJson(raw:string):unknown {
 must(typeof raw==='string'&&Buffer.byteLength(raw)<=65536,'RESPONSE_BYTES');let i=0,depth=0;
 const ws=()=>{while(/[\t\r\n ]/.test(raw[i]??'!'))i++;};
 const string=()=>{const start=i++;while(i<raw.length){const ch=raw[i++];if(ch==='\\'){i++;continue;}if(ch==='"')return JSON.parse(raw.slice(start,i)) as string;}throw new Error('CALLER_INVALID_JSON_STRING');};
 const value=():void=>{ws();must(++depth<=32,'JSON_DEPTH');const ch=raw[i];
 if(ch==='{'){i++;ws();const keys=new Set<string>();if(raw[i]!=='}')for(;;){must(raw[i]==='"','JSON_KEY');const k=string();must(!keys.has(k),'DUPLICATE_KEY');keys.add(k);ws();must(raw[i++]===':','JSON_COLON');value();ws();if(raw[i]!==',')break;i++;ws();}must(raw[i++]==='}','JSON_OBJECT');}
 else if(ch==='['){i++;ws();if(raw[i]!==']')for(;;){value();ws();if(raw[i]!==',')break;i++;}must(raw[i++ ]===']','JSON_ARRAY');}
 else if(ch==='"')string();else{const m=/^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(raw.slice(i));must(m,'JSON_VALUE');i+=m[0].length;if(!['true','false','null'].includes(m[0]))must(Number.isFinite(Number(m[0])),'JSON_NUMBER');}depth--;};
 value();ws();must(i===raw.length,'JSON_TRAILING');return JSON.parse(raw);
}
export function parseCallerRequest(v:unknown):CallerRequest{
 must(v&&typeof v==='object','REQUEST');const r=v as Record<string,unknown>;let keys:string[];
 if(r.family==='READ'&&['file','list'].includes(String(r.op))){keys=r.op==='file'?['family','op','scopeId','relativePath','cursor','maxBytes']:['family','op','scopeId','relativeDirectory','cursor','maxEntries'];object(r,keys);callerText(r.scopeId);if(r.cursor!==null)callerText(r.cursor,2048);const p=r.op==='file'?r.relativePath:r.relativeDirectory;must(typeof p==='string','PATH');if(p!==''||r.op==='file')workspaceRelative(p);callerInteger(r.op==='file'?r.maxBytes:r.maxEntries,r.op==='file'?16384:200);must(Number(r.op==='file'?r.maxBytes:r.maxEntries)>0,'PAGE');}
 else if(r.family==='EDIT'&&['create','edit'].includes(String(r.op))){keys=r.op==='edit'?['family','op','relativePath','beforeEvidenceId','expectedSha256','text']:['family','op','relativePath','text'];object(r,keys);workspaceRelative(r.relativePath);must(typeof r.text==='string'&&Buffer.byteLength(r.text)<=16384&&!r.text.includes('\0'),'EDIT_TEXT');if(r.op==='edit'){callerText(r.beforeEvidenceId);callerDigest(r.expectedSha256);}}
 else if(r.family==='CHECK'&&r.op==='run'){object(r,['family','op','profileId','checkKind','snapshotId']);callerText(r.profileId);must(['typecheck','tests'].includes(String(r.checkKind)),'CHECK_KIND');if(r.snapshotId!==null)callerText(r.snapshotId);}
 else if(r.family==='ACCESS'&&r.op==='propose'){object(r,['family','op','target','extent','operation','profileId','reason']);parseCallerTarget(r.target);must(['file','subtree'].includes(String(r.extent))&&['read','edit','create','check'].includes(String(r.operation)),'ACCESS');if(r.profileId!==null)callerText(r.profileId);must((r.operation==='check')===(r.profileId!==null),'ACCESS_PROFILE');callerText(r.reason,1024);}
 else throw new Error('CALLER_INVALID_ACTION');return structuredClone(r) as CallerRequest;
}
export function decodeCallerResponse(raw:string,token:string,knownEvidence:readonly string[],finalOnly=false):CallerResponse{
 const v=strictCallerJson(raw);must(v&&typeof v==='object','RESPONSE');const r=v as Record<string,unknown>;must(r.kind==='zer0.caller-response'&&r.version===1,'PROTOCOL');
 if(r.type==='CALL'){object(r,['kind','version','type','token','request']);must(r.token===token,'GENERATION_TOKEN');parseCallerRequest(r.request);if(finalOnly)throw new Error('CALLER_BUDGET_FINAL_ONLY');}
 else if(r.type==='FINAL'||r.type==='CONTINUATION_NEEDED'){object(r,r.type==='FINAL'?['kind','version','type','text','evidenceIds']:['kind','version','type','summary','evidenceIds']);const t=r.type==='FINAL'?r.text:r.summary;must(typeof t==='string'&&t.length<=16000&&Buffer.byteLength(t)<=(r.type==='FINAL'?64000:4096),'PUBLIC_TEXT');must(Array.isArray(r.evidenceIds)&&r.evidenceIds.length<=64&&new Set(r.evidenceIds).size===r.evidenceIds.length&&r.evidenceIds.every(id=>typeof id==='string'&&knownEvidence.includes(id)),'EVIDENCE_SELECTION');}
 else throw new Error('CALLER_INVALID_RESPONSE_TYPE');return structuredClone(r) as CallerResponse;
}
