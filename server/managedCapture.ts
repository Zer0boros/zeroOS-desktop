/** Versioned artifact manifest owned by Backup; no live store or source rewrite. */
import fs from 'node:fs/promises';import {constants} from 'node:fs';import path from 'node:path';import os from 'node:os';import {createHash,randomUUID} from 'node:crypto';import {isDeepStrictEqual} from 'node:util';
import {codingGit,createPortableGitBundle} from './codingGit.js';
import {type PortableCreation,writeCapturedFile} from './portableCreation.js';import {closed} from '../shared/contracts/managedCoding.js';import {parseRootDataVolume,type RootDataVolume} from '../shared/contracts/fsIdentity.js';
import {persistedCodingCandidate,codingCandidateContentDigest} from './codingCandidate.js';
export const managedManifestPath='coding/managed-capture/manifest.json';
type FileRef={path:string;bytes:number;sha256:string};
type ManagedCaptureV1={version:1;captureId:string;sourceRoot:{dev:number;ino:number};area:{id:string;dev:number;ino:number}|null;locations:{codingProjectId:string;allocationKey:string;head:string;bundle:FileRef}[];failed:{taskId:string;submission:string;candidateDigest:string;file:FileRef}[];excluded:{taskId:string;reason:string}[];bytes:number;sha256:string};
export type UnavailableManagedLocation={codingProjectId:string;allocationKey:string;path:string;reason:'missing-location'|'missing-revoked-area'|'missing-active-area'};
export type ManagedAreaExclusion={areaId:string;path:string;reason:'missing-revoked-area'|'missing-active-area'|'unregistered-entry'};
type ManagedCaptureV2=Omit<ManagedCaptureV1,'version'>&{version:2;unavailableLocations:UnavailableManagedLocation[];areaExclusions:ManagedAreaExclusion[]};
type ManagedCaptureV3=Omit<ManagedCaptureV2,'version'|'area'>&{version:3;areas:NonNullable<ManagedCaptureV1['area']>[];defaultAreaId:string|null};
/** Capture4 = capture3 whose source root carries the restart-stable Data-volume identity. */
type ManagedCaptureV4=Omit<ManagedCaptureV3,'version'|'sourceRoot'>&{version:4;sourceRoot:{dev:number;ino:number;volume:RootDataVolume}};
export type ManagedCapture=ManagedCaptureV1|ManagedCaptureV2|ManagedCaptureV3|ManagedCaptureV4;
/** Descriptive evidence only: these paths must never be opened as restore destinations. */
export function managedCaptureExclusionLabels(capture:{excluded:{taskId:string;reason:string}[];unavailableLocations?:UnavailableManagedLocation[];areaExclusions?:ManagedAreaExclusion[]}){
 return [...(capture.unavailableLocations??[]).map(l=>`${l.codingProjectId} ${JSON.stringify(l.path)}: ${l.reason}`),...(capture.areaExclusions??[]).map(a=>`${a.areaId} ${JSON.stringify(a.path)}: ${a.reason}`),...capture.excluded.map(t=>`${t.taskId}: ${t.reason}`)];
}
const hash=(v:string|Buffer)=>createHash('sha256').update(v).digest('hex');
const integer=(n:unknown)=>{if(!Number.isSafeInteger(n)||Number(n)<0)throw new Error('Invalid capture integer.');return Number(n);};
const digest=(s:unknown)=>{if(typeof s!=='string'||!/^[a-f0-9]{64}$/.test(s))throw new Error('Invalid capture digest.');return s;};
const id=(s:unknown)=>{if(typeof s!=='string'||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,199}$/.test(s))throw new Error('Invalid capture identity.');return s;};
const commit=(s:unknown)=>{if(typeof s!=='string'||!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s))throw new Error('Invalid capture commit.');return s;};
function identity(v:unknown){const r=closed(v,['dev','ino']);return {dev:integer(r.dev),ino:integer(r.ino)};}
function file(v:unknown,expected:string):FileRef{const r=closed(v,['path','bytes','sha256']);if(r.path!==expected)throw new Error('Unsafe capture path.');return {path:expected,bytes:integer(r.bytes),sha256:digest(r.sha256)};}
function parseManagedCaptureV1(value:unknown):ManagedCaptureV1{
 const v=closed(value,['version','captureId','sourceRoot','area','locations','failed','excluded','bytes','sha256']);if(v.version!==1||!Array.isArray(v.locations)||!Array.isArray(v.failed)||!Array.isArray(v.excluded)||v.locations.length>1024||v.failed.length+v.excluded.length>80)throw new Error('Unsupported capture form.');
 let area:ManagedCaptureV1['area']=null;if(v.area!==null){const a=closed(v.area,['id','dev','ino']);area={id:id(a.id),dev:integer(a.dev),ino:integer(a.ino)};}
 const locations=v.locations.map(x=>{const l=closed(x,['codingProjectId','allocationKey','head','bundle']),codingProjectId=id(l.codingProjectId);return {codingProjectId,allocationKey:digest(l.allocationKey),head:commit(l.head),bundle:file(l.bundle,`coding/managed-capture/${codingProjectId}.bundle`)};});
 const failed=v.failed.map(x=>{const l=closed(x,['taskId','submission','candidateDigest','file']),taskId=id(l.taskId);return {taskId,submission:digest(l.submission),candidateDigest:digest(l.candidateDigest),file:file(l.file,`coding/managed-capture/${taskId}.json`)};});
 const excluded=v.excluded.map(x=>{const l=closed(x,['taskId','reason']);if(typeof l.reason!=='string'||!l.reason||l.reason.length>1000)throw new Error('Invalid capture exclusion.');return {taskId:id(l.taskId),reason:l.reason};});
 if(new Set(locations.map(l=>l.codingProjectId)).size!==locations.length||new Set([...failed,...excluded].map(f=>f.taskId)).size!==failed.length+excluded.length)throw new Error('Duplicate capture reference.');
 const result:ManagedCaptureV1={version:1,captureId:id(v.captureId),sourceRoot:identity(v.sourceRoot),area,locations,failed,excluded,bytes:integer(v.bytes),sha256:digest(v.sha256)};
 const {sha256,...body}=result;if(hash(JSON.stringify(body))!==sha256||result.bytes!==[...locations.map(l=>l.bundle),...failed.map(f=>f.file)].reduce((n,f)=>n+f.bytes,0))throw new Error('Capture manifest integrity failed.');return result;
}
/** Version 1 keeps its exact closed fields and digest projection. */
export function parseManagedCapture(value:unknown):ManagedCapture{
 if(value&&typeof value==='object'&&'version'in value&&value.version===4){
  const v=closed(value,['version','captureId','sourceRoot','areas','defaultAreaId','locations','failed','excluded','bytes','unavailableLocations','areaExclusions','sha256']),s=closed(v.sourceRoot,['dev','ino','volume']);
  const sourceRoot={dev:integer(s.dev),ino:integer(s.ino),volume:parseRootDataVolume(s.volume)};
  // Bounded adapter: reuse capture3 artifact validation on the same body without the volume.
  const {sha256:_v4,...v4}=v as Record<string,unknown>,inner={...v4,version:3,sourceRoot:{dev:sourceRoot.dev,ino:sourceRoot.ino}};
  const legacy=parseManagedCapture({...inner,sha256:hash(JSON.stringify(inner))}) as ManagedCaptureV3;
  const {sha256:_v3,...fields}=legacy,body={...fields,version:4 as const,sourceRoot};
  if(hash(JSON.stringify(body))!==digest(v.sha256))throw new Error('Capture manifest integrity failed.');return {...body,sha256:digest(v.sha256)};
 }
 if(value&&typeof value==='object'&&'version'in value&&value.version===3){
  const v=closed(value,['version','captureId','sourceRoot','areas','defaultAreaId','locations','failed','excluded','bytes','unavailableLocations','areaExclusions','sha256']);
  if(!Array.isArray(v.areas)||v.areas.length>64)throw new Error('Invalid capture areas.');
  const areas=v.areas.map(x=>{const a=closed(x,['id','dev','ino']);return {id:id(a.id),dev:integer(a.dev),ino:integer(a.ino)};});
  if(new Set(areas.map(a=>a.id)).size!==areas.length)throw new Error('Duplicate capture area identity.');
  const defaultAreaId=v.defaultAreaId===null?null:id(v.defaultAreaId);
  // Bounded legacy adapter reuses only artifact validation, never live authority.
  const legacyBody={version:2,captureId:v.captureId,sourceRoot:v.sourceRoot,area:null,locations:v.locations,failed:v.failed,excluded:v.excluded,bytes:v.bytes,unavailableLocations:v.unavailableLocations,areaExclusions:v.areaExclusions};
  const legacy=parseManagedCapture({...legacyBody,sha256:hash(JSON.stringify(legacyBody))}) as ManagedCaptureV2;
  const body={version:3 as const,captureId:legacy.captureId,sourceRoot:legacy.sourceRoot,areas,defaultAreaId,locations:legacy.locations,failed:legacy.failed,excluded:legacy.excluded,bytes:legacy.bytes,unavailableLocations:legacy.unavailableLocations,areaExclusions:legacy.areaExclusions};
  if(hash(JSON.stringify(body))!==digest(v.sha256))throw new Error('Capture manifest integrity failed.');return {...body,sha256:digest(v.sha256)};
 }
 if(!value||typeof value!=='object'||!('version'in value)||value.version!==2)return parseManagedCaptureV1(value);
 const v=closed(value,['version','captureId','sourceRoot','area','locations','failed','excluded','bytes','unavailableLocations','areaExclusions','sha256']);
 if(!Array.isArray(v.unavailableLocations)||!Array.isArray(v.areaExclusions)||v.unavailableLocations.length>1024||v.areaExclusions.length>1024)throw new Error('Unsupported capture exclusions.');
 const sourcePath=(v:unknown)=>{if(typeof v!=='string'||v.length>4096||!path.isAbsolute(v)||path.normalize(v)!==v||v.includes('\0'))throw new Error('Invalid descriptive source path.');return v;};
 const unavailableLocations=v.unavailableLocations.map(x=>{const l=closed(x,['codingProjectId','allocationKey','path','reason']);if(l.reason!=='missing-location'&&l.reason!=='missing-revoked-area'&&l.reason!=='missing-active-area')throw new Error('Invalid unavailable location reason.');return {codingProjectId:id(l.codingProjectId),allocationKey:digest(l.allocationKey),path:sourcePath(l.path),reason:l.reason} as UnavailableManagedLocation;});
 const areaExclusions=v.areaExclusions.map(x=>{const a=closed(x,['areaId','path','reason']);if(a.reason!=='missing-revoked-area'&&a.reason!=='missing-active-area'&&a.reason!=='unregistered-entry')throw new Error('Invalid area exclusion reason.');return {areaId:id(a.areaId),path:sourcePath(a.path),reason:a.reason} as ManagedAreaExclusion;});
 const legacyBody={version:1,captureId:v.captureId,sourceRoot:v.sourceRoot,area:v.area,locations:v.locations,failed:v.failed,excluded:v.excluded,bytes:v.bytes};
 const legacy=parseManagedCaptureV1({...legacyBody,sha256:hash(JSON.stringify(legacyBody))});
 const {sha256:_legacyHash,...fields}=legacy;
 const body={...fields,version:2 as const,unavailableLocations,areaExclusions};
 if(new Set([...legacy.locations,...unavailableLocations].map(l=>l.codingProjectId)).size!==legacy.locations.length+unavailableLocations.length||new Set(unavailableLocations.map(l=>l.path)).size!==unavailableLocations.length||new Set(areaExclusions.map(a=>a.path)).size!==areaExclusions.length)throw new Error('Duplicate capture exclusion.');
 if(hash(JSON.stringify(body))!==digest(v.sha256))throw new Error('Capture manifest integrity failed.');
 return {...body,sha256:digest(v.sha256)};
}
async function safeFile(root:string,relative:string){
 let dir=root;for(const part of relative.split('/').slice(0,-1)){dir=path.join(dir,part);const s=await fs.lstat(dir);if(!s.isDirectory()||s.isSymbolicLink())throw new Error('Unsafe capture directory.');}
 const target=path.join(root,relative),before=await fs.lstat(target);if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1)throw new Error('Unsafe capture file.');const handle=await fs.open(target,constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const opened=await handle.stat();if(opened.dev!==before.dev||opened.ino!==before.ino)throw new Error('Capture file changed.');const h=createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))h.update(chunk);const after=await handle.stat(),named=await fs.lstat(target);if(!isDeepStrictEqual([before.dev,before.ino,before.size,before.mtimeMs,before.ctimeMs],[after.dev,after.ino,after.size,after.mtimeMs,after.ctimeMs])||named.dev!==before.dev||named.ino!==before.ino)throw new Error('Capture file changed.');return {path:relative,bytes:before.size,sha256:h.digest('hex')};}finally{await handle.close();}
}
export async function writeManagedCapture(root:string,description:Awaited<ReturnType<typeof import('./codingAgent.js').describeManagedDependencies>>,creation?:PortableCreation){
 const coding=path.join(root,'coding'),staging=path.join(coding,'managed-capture');
 if(creation){
  const parent=creation.require(coding);
  if(!parent){
   await fs.mkdir(coding,{mode:0o700});
   creation.add(coding,await fs.lstat(coding,{bigint:true}));
  }else if(parent.kind!=='directory')throw new Error('Invalid Portable managed capture directory.');
 }else await fs.mkdir(coding,{recursive:true});
 await fs.mkdir(staging,{mode:0o700});
 if(creation)creation.add(staging,await fs.lstat(staging,{bigint:true}));
 await description.verify();
 const locations:ManagedCapture['locations']=[],failed:ManagedCapture['failed']=[];
 for(const l of description.locations){
  await l.verify();
  const relative=`coding/managed-capture/${l.codingProjectId}.bundle`,file=path.join(root,relative);
  if(creation){
   const target=await fs.open(file,'wx',0o600);
   try{
    await createPortableGitBundle(l.path,target.fd);
    await target.sync();
    creation.add(file,await target.stat({bigint:true}));
   }finally{await target.close();}
  }else await codingGit(l.path,['bundle','create',file,'--all']);
  await codingGit(l.path,['bundle','verify',file]);
  await l.verify();
  locations.push({codingProjectId:l.codingProjectId,allocationKey:l.allocationKey,head:l.head,bundle:await safeFile(root,relative)});
 }
 for(const f of description.failed){
  await f.verify();
  const relative=`coding/managed-capture/${f.taskId}.json`;
  await writeCapturedFile(path.join(root,relative),JSON.stringify(f.candidate)+'\n',creation);
  failed.push({taskId:f.taskId,submission:f.submission,candidateDigest:codingCandidateContentDigest(f.candidate),file:await safeFile(root,relative)});
 }
 for(const l of description.locations)await l.verify();for(const f of description.failed)await f.verify();
 await description.verify();
 const body={version:description.multiArea?('volume'in description.sourceRoot?4 as const:3 as const):2 as const,captureId:'capture_'+randomUUID(),sourceRoot:description.sourceRoot,...(description.multiArea?{areas:description.areas,defaultAreaId:description.defaultAreaId}:{area:description.area}),locations,failed,excluded:description.excluded,bytes:[...locations.map(l=>l.bundle),...failed.map(f=>f.file)].reduce((n,f)=>n+f.bytes,0),unavailableLocations:description.unavailableLocations,areaExclusions:description.areaExclusions};
 const manifest=parseManagedCapture({...body,sha256:hash(JSON.stringify(body))});const text=JSON.stringify(manifest)+'\n';if(Buffer.byteLength(text)>1024*1024)throw new Error('Capture manifest exceeds limit.');await writeCapturedFile(path.join(root,managedManifestPath),text,creation);return manifest;
}
/** Git verification uses an owned disposable repository, never an original path. */
export async function withCapturedRepository<T>(root:string,location:ManagedCapture['locations'][number],use:(repository:string)=>Promise<T>){
 const before=await safeFile(root,location.bundle.path);if(!isDeepStrictEqual(before,location.bundle))throw new Error('Bundle integrity failed.');
 const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-capture-verify-'));
 try{const gitDir=path.join(scratch,'.git');await codingGit(scratch,['--git-dir',gitDir,'init']);await codingGit(scratch,['bundle','verify',path.join(root,location.bundle.path)]);await codingGit(scratch,['bundle','unbundle',path.join(root,location.bundle.path)]);await codingGit(scratch,['cat-file','-e',`${location.head}^{commit}`]);if(!isDeepStrictEqual(await safeFile(root,location.bundle.path),before))throw new Error('Bundle changed during verification.');return await use(scratch);}finally{await fs.rm(scratch,{recursive:true});}
}
export async function validateManagedCapture(root:string){
 try{await fs.lstat(path.join(root,managedManifestPath));}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}
 const before=await safeFile(root,managedManifestPath);if(before.bytes>1024*1024)throw new Error('Capture manifest exceeds limit.');const manifest=parseManagedCapture(JSON.parse(await readCaptureText(root,before,1024*1024)));
 for(const l of manifest.locations)await withCapturedRepository(root,l,async()=>{});
 for(const f of manifest.failed){if(!isDeepStrictEqual(await safeFile(root,f.file.path),f.file)||f.file.bytes>2*1024*1024)throw new Error('Failed capture integrity failed.');const candidate=persistedCodingCandidate(JSON.parse(await readCaptureText(root,f.file,2*1024*1024)));if(codingCandidateContentDigest(candidate)!==f.candidateDigest)throw new Error('Failed capture candidate digest differs.');}
 await (await import('./codingAgent.js')).validateManagedCaptureRecords(root,manifest);
 if(!isDeepStrictEqual(await safeFile(root,managedManifestPath),before))throw new Error('Capture manifest changed.');return manifest;
}

export async function readCaptureText(root:string,reference:FileRef,limit:number){
 if(reference.bytes>limit)throw new Error('Capture text exceeds limit.');const handle=await fs.open(path.join(root,reference.path),constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const stat=await handle.stat();if(!stat.isFile()||stat.nlink!==1||stat.size!==reference.bytes)throw new Error('Unsafe capture text.');const bytes=await handle.readFile();if(bytes.length!==reference.bytes||hash(bytes)!==reference.sha256||!Buffer.from(bytes.toString('utf8')).equals(bytes))throw new Error('Capture text integrity failed.');return bytes.toString('utf8');}finally{await handle.close();}
}
