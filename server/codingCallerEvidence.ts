/** Approved bounded retrieval. Evidence lives in Coding; private document inputs
 * use that same owner's typed resource claims and identity-bound cleanup. */
import fs from 'node:fs/promises';
import {constants} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {isDeepStrictEqual as equal} from 'node:util';
import {rootIdentity} from './lifecycleStoreIO.js';
import * as coding from './codingAgent.js';
import * as permissions from './permissions.js';
import {assertWorkspaceRootAllowed} from './codingWorkspaceAuthority.js';
import {workspaceRelative,workspaceHash,workspaceScopeIsolated,type WorkspaceRoot} from './codingWorkspaceForms.js';
import {callerHash,callerId,callerRequire as must,type CallerTarget} from './callerContracts.js';
import {allocateCallerContent} from './codingCallerFoundation.js';
import type {CallerEvidence,CallerExecution} from './codingCallerForms.js';
import type {FrozenCallerAuthority} from './callerAuthorityForms.js';
import type {CallerRequest} from './codingCallerProtocol.js';
import {extractDocument,extractCallerDocument} from './documentExtraction.js';
import type {DocumentResource} from './codingCallerResourceForms.js';
export type ReadRequest=Extract<CallerRequest,{family:'READ'}>;
export const callerScopeId=(grantId:string,scope:{path:string;id?:unknown},index:number)=>typeof scope.id==='string'?scope.id:`workspace:${grantId}:${index}`;
const contains=(scope:{kind:string;path:string},relative:string)=>scope.kind==='root'||scope.path===relative||scope.kind==='subtree'&&relative.startsWith(scope.path+'/');
const stamp=(s:Awaited<ReturnType<typeof fs.lstat>>)=>({dev:s.dev,ino:s.ino,size:s.size,mtime:s.mtimeMs,ctime:s.ctimeMs,mode:s.mode});
async function safePath(root:WorkspaceRoot,relative:string){
 if(relative)workspaceRelative(relative);must(equal(await rootIdentity(root.path),root),'WORKSPACE_IDENTITY');
 const stats:Array<{path:string;stamp:ReturnType<typeof stamp>}>=[];let current=root.path;
 for(const part of relative.split('/').filter(Boolean)){current=path.join(current,part);const s=await fs.lstat(current);must(!s.isSymbolicLink(),'SYMLINK');stats.push({path:current,stamp:stamp(s)});}
 return {path:current,check:async()=>{must(equal(await rootIdentity(root.path),root),'WORKSPACE_IDENTITY');for(const row of stats)must(equal(stamp(await fs.lstat(row.path)),row.stamp),'SOURCE_CHANGED');}};
}
/** Metadata only; ACCESS cannot read body data or select a new root. */
export async function observeCallerTarget(root:WorkspaceRoot,relative:string):Promise<CallerTarget>{
 workspaceRelative(relative);let existingIdentity:CallerTarget['existingIdentity']=null,prospectiveParentIdentity:CallerTarget['prospectiveParentIdentity']=null;
 try{const p=await safePath(root,relative),s=await fs.lstat(p.path);existingIdentity={dev:s.dev,ino:s.ino};await p.check();}
 catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;const parent=path.posix.dirname(relative),p=await safePath(root,parent==='.'?'':parent),s=await fs.lstat(p.path);must(s.isDirectory(),'TARGET_PARENT');prospectiveParentIdentity={dev:s.dev,ino:s.ino};await p.check();}
 return {rootIdentity:root,relative,existingIdentity,prospectiveParentIdentity};
}
export async function callerEffectAuthority(root:string,frozen:FrozenCallerAuthority,operation:'read'|'edit'|'create',relative:string){
 must(await permissions.callerAuthorityAtRoot(root,frozen,{workspaceId:frozen.workspaceId,root:frozen.root,operation,relative,profile:null,requiredInputs:[] }),'OUTSIDE_AUTHORITY');
 await assertWorkspaceRootAllowed(root,frozen.root.path);must(equal(await rootIdentity(frozen.root.path),frozen.root),'WORKSPACE_IDENTITY');
 const code=await coding.readCodingWorkspaceStore(root);must(!workspaceScopeIsolated(code,frozen.root),'WORKSPACE_ISOLATED');
 const signal=permissions.projectAuthoritySignal(`workspace:${root}:${frozen.workspaceId}`);signal.throwIfAborted();return ()=>signal.throwIfAborted();
}
export function createCallerEvidenceReader(root:string,e:CallerExecution,frozen:FrozenCallerAuthority,signal:AbortSignal,fence:()=>void){
 let documentMillis=0;
 async function document(bytes:Buffer,extension:'.pdf'|'.docx',callId:string){
  must(documentMillis<20000,'DOCUMENT_TIME');const parent=await rootIdentity(path.join(root,'coding'));
  const resource:DocumentResource={kind:'caller-resource',version:1,id:callerId('dr'),turnId:e.turnId,jobId:callId,purpose:'document',parentIdentity:parent,relativeNames:['job','control'],rootIdentities:[],inputBytes:bytes.length,generatedThreshold:262144,retainedBytes:bytes.length,state:'reserved',cleanupProofRef:null};
  await coding.mutateCodingWorkspaceStore(root,s=>{must(s.caller!.resources.every(r=>r.state==='released'),'DOCUMENT_SLOT');s.caller!.resources.push(resource);s.caller!.executions.find(x=>x.id===e.id)!.resourceIds.push(resource.id);});
  const started=Date.now();let preparationRef:import('./callerContracts.js').CallerRef|null=null;let created=false,closed=false,result:Awaited<ReturnType<typeof extractCallerDocument>>|undefined,extractionError:unknown;
  try{
   fence();must(equal(await rootIdentity(parent.path),parent),'RESOURCE_PARENT');
   for(const relative of resource.relativeNames){await fs.mkdir(path.join(parent.path,relative),{mode:0o700});created=true;const identity=await rootIdentity(path.join(parent.path,relative));resource.rootIdentities.push({relative,identity});await coding.mutateCodingWorkspaceStore(root,s=>{s.caller!.resources.find(r=>r.id===resource.id)!.rootIdentities=structuredClone(resource.rootIdentities);});}
   await coding.mutateCodingWorkspaceStore(root,s=>{s.caller!.resources.find(r=>r.id===resource.id)!.state='present';});
   const file=path.join(parent.path,'job','source'+extension);await fs.writeFile(file,bytes,{flag:'wx',mode:0o600});const code=await coding.readCodingWorkspaceStore(root);const imagePaths=extension==='.pdf'?['/usr/bin/osascript',fileURLToPath(new URL('./callerPdfExtract.jxa',import.meta.url))]:['/usr/bin/unzip'];const images=await Promise.all(imagePaths.map(async image=>({path:image,sha256:workspaceHash(await fs.readFile(image))})));preparationRef=await allocateCallerContent(root,e.id,JSON.stringify({kind:'document-preparation',version:1,resourceId:resource.id,callId,producer:code.recoverySlots!.find(s=>s.turnId===e.turnId)!.producer,input:{path:file,sha256:workspaceHash(bytes),bytes:bytes.length},images,limits:{inputBytes:1048576,outputBytes:262144,chars:65536,milliseconds:10000}}),'caller-evidence');
   result=await extractCallerDocument(file,extension,signal,Math.min(started+10000,started+20000-documentMillis));closed=true;
  }catch(error){
   // The leaf rejects only after close, including cancellation/timeout. A failure
   // before dispatch owns no child. No live child is retired by this cleanup.
   closed=true;extractionError=error;
  }
  {
   documentMillis+=Date.now()-started;
   if(closed){
    try{must(equal(await rootIdentity(parent.path),parent),'RESOURCE_PARENT');for(const relative of resource.relativeNames){const row=resource.rootIdentities.find(r=>r.relative===relative);if(row){must(equal(await rootIdentity(row.identity.path),row.identity),'RESOURCE_IDENTITY');await fs.rm(row.identity.path,{recursive:true});}else{const present=await fs.lstat(path.join(parent.path,relative)).then(()=>true,error=>{if(error.code==='ENOENT')return false;throw error;});must(!present,'RESOURCE_UNCLAIMED_ROOT');}}
     const proof=await allocateCallerContent(root,e.id,JSON.stringify({kind:'document-retirement',version:1,resourceId:resource.id,parent,roots:resource.rootIdentities,preparationRef,childrenClosed:true,deleted:true}),'caller-evidence');
     await coding.mutateCodingWorkspaceStore(root,s=>{const r=s.caller!.resources.find(r=>r.id===resource.id)!;r.state='released';r.retainedBytes=0;r.cleanupProofRef=proof;});
    }catch(error){await coding.mutateCodingWorkspaceStore(root,s=>{s.caller!.resources.find(r=>r.id===resource.id)!.state='unknown';});throw error;}
   }else if(created)await coding.mutateCodingWorkspaceStore(root,s=>{s.caller!.resources.find(r=>r.id===resource.id)!.state='unknown';});
  }
  if(extractionError)throw extractionError;must(result,'DOCUMENT_RESULT');return result;
 }
 async function read(request:ReadRequest,callId:string,beforeIO:()=>Promise<void>=async()=>{}){
  fence();const relative=request.op==='file'?request.relativePath:request.relativeDirectory;
  const pe=await permissions.readCallerPermissions(root),fg=frozen.grants.find(g=>g.grant.operations.includes('read')&&g.grant.scopes.some((s,i)=>callerScopeId(g.grant.id,s,i)===request.scopeId&&contains(s,relative)));
  must(fg,'SCOPE');const current=fg.source==='caller'?pe.callerGrants?.find(g=>g.id===fg.grant.id):pe.workspaceGrants?.find(g=>g.id===fg.grant.id);
  must(current&&current.revokedAt===null&&current.revision>=fg.grant.revision&&equal(current.root,frozen.root)&&current.operations.includes('read')&&current.scopes.some(s=>contains(s,relative)),'OUTSIDE_AUTHORITY');
  must(await permissions.callerAuthorityAtRoot(root,frozen,{workspaceId:frozen.workspaceId,root:frozen.root,operation:'read',relative:relative||'.zer0-caller-list-authority',profile:null,requiredInputs:[]}),'OUTSIDE_AUTHORITY');
  await assertWorkspaceRootAllowed(root,frozen.root.path);const code=await coding.readCodingWorkspaceStore(root);must(!workspaceScopeIsolated(code,frozen.root),'WORKSPACE_ISOLATED');
  const authoritySignal=permissions.projectAuthoritySignal(`workspace:${root}:${frozen.workspaceId}`);authoritySignal.throwIfAborted();
  await beforeIO();const p=await safePath(frozen.root,relative),stat=await fs.lstat(p.path);const priorSources=new Map(code.caller!.evidence.filter(x=>x.turnId===e.turnId).map(x=>[callerHash(x.source),x.source]));const known=[...priorSources.values()].some(x=>x.relative===relative&&x.dev===stat.dev&&x.ino===stat.ino&&x.mtime===Math.trunc(stat.mtimeMs)&&x.ctime===Math.trunc(stat.ctimeMs));must(known||priorSources.size<16&&[...priorSources.values()].reduce((n,x)=>n+x.size,0)+(request.op==='file'?stat.size:262144)<=2097152,'SOURCE_BUDGET');let bytes:Buffer,kind:CallerEvidence['extraction']['kind']='text';let units:Array<{number:number;text:string}>|null=null;
  let directory:Array<{name:string;kind:string}>|null=null,text='';
  if(request.op==='list'){
   must(stat.isDirectory(),'DIRECTORY');const names=await fs.readdir(p.path);must(names.length<=4096,'DIRECTORY_LIMIT');names.sort();directory=[];
   for(const name of names){must(!/[\x00-\x1f\x7f]/.test(name),'DIRECTORY_NAME');const s=await fs.lstat(path.join(p.path,name));directory.push({name,kind:s.isSymbolicLink()?'unsupported-symlink':s.isDirectory()?'directory':s.isFile()?'file':'unsupported'});}
   bytes=Buffer.from(JSON.stringify(directory));must(bytes.length<=262144,'DIRECTORY_BYTES');
  }else{
   must(stat.isFile()&&stat.size<=1048576,'FILE_LIMIT');const handle=await fs.open(p.path,constants.O_RDONLY|constants.O_NOFOLLOW);
   try{must(equal(stamp(await handle.stat()),stamp(stat)),'SOURCE_IDENTITY');bytes=await handle.readFile();must(bytes.length===stat.size&&equal(stamp(await handle.stat()),stamp(stat)),'SOURCE_CHANGED');}finally{await handle.close();}
   const extension=path.extname(relative).toLowerCase();
   if(extension==='.pdf'||extension==='.docx'){must(extension==='.pdf'?bytes.subarray(0,5).equals(Buffer.from('%PDF-')):bytes.subarray(0,4).equals(Buffer.from([0x50,0x4b,3,4])),'DOCUMENT_HEADER');const result=await document(bytes,extension,callId);kind=result.kind;units=result.units;text=units.map(u=>u.text).join('\n');}
   else{must(!['.xlsx','.zip','.png','.jpg','.jpeg','.gif','.webp'].includes(extension),'UNSUPPORTED_EVIDENCE');text=new TextDecoder('utf-8',{fatal:true}).decode(bytes);must(!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text),'BINARY_TEXT');if(extension==='.json')JSON.parse(text);if(extension==='.html'||extension==='.htm'){text=await extractDocument(bytes,extension,{bytes:1048576,chars:65536,timeoutMs:10000,chat:true},signal);kind='html';}}
  }
  await p.check();authoritySignal.throwIfAborted();fence();
  const source:CallerEvidence['source']={rootRef:{owner:'coding',id:frozen.workspaceId,sha256:callerHash(frozen.root)},relative,dev:stat.dev,ino:stat.ino,size:bytes.length,mtime:Math.trunc(stat.mtimeMs),ctime:Math.trunc(stat.ctimeMs),sha256:workspaceHash(bytes)};
  const owned=code.caller!.evidence.filter(x=>x.turnId===e.turnId),sources=new Map(owned.map(x=>[callerHash(x.source),x.source.size]));sources.set(callerHash(source),source.size);must(sources.size<=16&&[...sources.values()].reduce((n,v)=>n+v,0)<=2097152,'SOURCE_BUDGET');
  const extraction={kind,sha256:callerHash({recipe:'caller-extraction/v1',kind,text,directory,units})};
  let start=0;const pageSize=request.op==='file'?request.maxBytes:request.maxEntries;
  if(request.cursor!==null){const previous=owned.find(x=>x.cursor===request.cursor);must(previous&&equal(previous.source,source)&&equal(previous.extraction,extraction),'STALE_CURSOR');start=previous.coverage.end;must(request.cursor===callerHash({executionId:e.id,evidenceId:previous.id,source,extraction,next:start,pageSize}),'CURSOR_RECIPE');}
  let end:number,total:number,data:Record<string,unknown>;const locators:Array<Record<string,number>>=[];
  if(directory){total=directory.length;end=start;while(end<total&&end-start<pageSize&&Buffer.byteLength(JSON.stringify(directory.slice(start,end+1)))<=16384)end++;must(end>start||start===total,'DIRECTORY_PAGE');data={entries:directory.slice(start,end)};}
  else{const encoded=Buffer.from(text);total=encoded.length;end=Math.min(total,start+pageSize);while(end>start&&end<total&&(encoded[end]&0xc0)===0x80)end--;must(end>start||start===total,'UTF8_PAGE_SIZE');
   if(units){let offset=0;for(const u of units){const size=Buffer.byteLength(u.text);const a=Math.max(start,offset),b=Math.min(end,offset+size);if((b>a||size===0&&start<=offset&&end>=offset)&&locators.length>=128){end=Math.min(end,offset);break;}if(b>a||size===0&&start<=offset&&end>=offset)locators.push({number:u.number,start:a-offset,end:b-offset,total:size});offset+=size+1;}}
   const page=encoded.subarray(start,end).toString('utf8');data={text:page,locators:units?locators:[{byteStart:start,byteEnd:end,lineStart:text.slice(0,encoded.subarray(0,start).toString('utf8').length).split('\n').length,lineEnd:encoded.subarray(0,end).toString('utf8').split('\n').length}],offsetMeaning:units?'within-unit UTF-8 bytes':kind==='html'?'normalized HTML text UTF-8 bytes':'source UTF-8 bytes'};
  }
  const evidenceId=callerId('ev'),cursor=end<total?callerHash({executionId:e.id,evidenceId,source,extraction,next:end,pageSize}):null;
  const ref=await allocateCallerContent(root,e.id,typeof data.text==='string'?data.text:JSON.stringify(data.entries),'caller-evidence');
  const evidence:CallerEvidence={kind:'caller-evidence',version:1,id:evidenceId,turnId:e.turnId,scopeRef:{owner:'pe',id:fg.grant.id,sha256:callerHash(fg.grant)},source,extraction,coverage:{kind:directory?'directory-page':kind==='pdf'?'pdf-pages':kind==='docx'?'docx-paragraphs':'byte-range',start,end,total,complete:start===0&&end===total},contentRefs:[ref],cursor,limitations:kind==='docx'?['Body paragraphs only; no headers, footers, comments or layout.']:kind==='pdf'?['Text only; no OCR or image understanding.']:kind==='html'?['Normalized text offsets are not HTML source byte offsets.']:[],createdAt:Date.now()};
  await coding.mutateCodingWorkspaceStore(root,s=>{s.caller!.evidence.push(evidence);s.caller!.executions.find(x=>x.id===e.id)!.evidenceRefs.push({owner:'coding',id:evidence.id,sha256:callerHash(evidence)});});
  return {evidence,data};
 }
 return {read};
}
