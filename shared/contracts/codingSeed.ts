/** Coding-owned provenance only; it carries no approval or replay capability. */
import {codingReferenceId} from './conversationCoding.js';
export type SeedV1={version:1;operationId:string;filesDigest:string;source:
 {kind:'task';taskId:string;submission:string;candidateDigest:string}|
 {kind:'commit';codingProjectId:string;commit:string;treeDigest:string}|
 {kind:'capture';captureId:string;codingProjectId:string;head:string;bundleSha256:string}};
function closed(v:unknown,keys:string[]):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k)))throw new Error('Invalid seed fields.');return v as Record<string,unknown>;}
function hash(v:unknown){if(typeof v!=='string'||! /^[a-f0-9]{64}$/.test(v))throw new Error('Invalid seed digest.');return v;}
function commit(v:unknown){if(typeof v!=='string'||! /^[a-f0-9]{40,64}$/.test(v))throw new Error('Invalid seed commit.');return v;}
export function parseSeedV1(value:unknown):SeedV1{
 const v=closed(value,['version','operationId','filesDigest','source']);if(v.version!==1)throw new Error('Unsupported seed version.');
 const kind=(v.source as SeedV1['source'])?.kind;let source:SeedV1['source'];
 if(kind==='task'){const s=closed(v.source,['kind','taskId','submission','candidateDigest']);if(!/^task_[a-f0-9-]{36}$/.test(String(s.taskId)))throw new Error('Invalid seed task.');source={kind,taskId:String(s.taskId),submission:hash(s.submission),candidateDigest:hash(s.candidateDigest)};}
 else if(kind==='commit'){const s=closed(v.source,['kind','codingProjectId','commit','treeDigest']);source={kind,codingProjectId:codingReferenceId(s.codingProjectId),commit:commit(s.commit),treeDigest:hash(s.treeDigest)};}
 else if(kind==='capture'){const s=closed(v.source,['kind','captureId','codingProjectId','head','bundleSha256']);source={kind,captureId:codingReferenceId(s.captureId),codingProjectId:codingReferenceId(s.codingProjectId),head:commit(s.head),bundleSha256:hash(s.bundleSha256)};}
 else throw new Error('Unsupported seed source.');
 return {version:1,operationId:codingReferenceId(v.operationId),filesDigest:hash(v.filesDigest),source};
}
