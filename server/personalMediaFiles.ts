/** Closed per-person media records and exact payload publication. The caller owns the physical partition queue. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isPersonalDocumentId,isPersonalDocumentName} from '../shared/contracts/personalLibrary.js';
import {PERSONAL_IMAGINE_LIMITS} from '../shared/contracts/personalImagine.js';
import {validatedImagePrompt} from './imagePrompt.js';
import {settleMediaStages,stagePersonalMedia} from './personalMediaStage.js';
import {PersonalStorageFormatLimit} from './personalStorageQuota.js';

export type MediaKind='library'|'imagine';
export type ImageBinding={conversationId:string;userMessageId:string;contextSha256:string};
type PayloadWitness={device:string;inode:string;directoryDevice:string;directoryInode:string};
type LiveFields={bytes:number;sha256:string}&({state:'live'}|{state:'deleting';payloadWitness:PayloadWitness});
type DocumentFields={kind:'library';id:string;name:string};
type ImageFields={kind:'imagine';id:string;requestId:string;prompt:string;createdAt:number;sequence?:number;binding?:ImageBinding};
export type LiveDocument=DocumentFields&LiveFields;
export type LiveImage=ImageFields&LiveFields;
export type DeadMedia={kind:'library';id:string;state:'deleted'}|{kind:'imagine';id:string;state:'deleted';requestId:string;sequence?:number;binding?:ImageBinding};
export type MediaRecord=LiveDocument|LiveImage|DeadMedia;
export type MediaRow={record:MediaRecord;directory:string;recordSha256:string};
export const MEDIA_METADATA_BYTES=64*1024;
export const MEDIA_ENTRY_LIMIT=65536;
export function assertMediaRecordAdmission(existing:Iterable<unknown>,limit=MEDIA_ENTRY_LIMIT){
 let count=0;
 for(const _ of existing)if(++count>=limit)throw new PersonalStorageFormatLimit('Personal storage has reached its supported record limit.');
}
const digest=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const fail=():never=>{throw Error('Invalid Personal media custody.');};
const shaPattern=/^[a-f0-9]{64}$/;
const ownerUid=()=>process.getuid?.();
const same=(a:fs.Stats,b:fs.Stats)=>a.dev===b.dev&&a.ino===b.ino;
const unchanged=(a:fs.Stats,b:fs.Stats)=>same(a,b)&&a.size===b.size&&a.mode===b.mode&&a.nlink===b.nlink&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs;

function fields(value:Record<string,unknown>,keys:string[]){
 return Object.keys(value).sort().join(',')===keys.sort().join(',');
}
function binding(value:unknown,requestId:string):ImageBinding|undefined{
 if(value===undefined)return undefined;
 if(!value||typeof value!=='object'||Array.isArray(value))return fail();
 const row=value as Record<string,unknown>;
 if(!fields(row,['conversationId','userMessageId','contextSha256'])||!isPersonalDocumentId(row.conversationId)||row.userMessageId!==requestId||
    typeof row.contextSha256!=='string'||!shaPattern.test(row.contextSha256))return fail();
 return row as ImageBinding;
}
export function parseMediaRecord(value:unknown,kind:MediaKind,id:string):MediaRecord{
 if(!value||typeof value!=='object'||Array.isArray(value))return fail();
 const row=value as Record<string,unknown>;
 if(row.version!==1||row.kind!==kind||row.id!==id||!isPersonalDocumentId(id)||!['live','deleting','deleted'].includes(row.state as string))return fail();
 const keys=['version','kind','id','state'];
 if(row.state!=='deleted'){
  keys.push('bytes','sha256');
  if(typeof row.bytes!=='number'||!Number.isSafeInteger(row.bytes)||row.bytes<(kind==='imagine'?1:0)||
     row.bytes>(kind==='imagine'?PERSONAL_IMAGINE_LIMITS.pngBytes:512*1024)||typeof row.sha256!=='string'||!shaPattern.test(row.sha256))return fail();
 }
 if(kind==='library'&&row.state!=='deleted'){
  keys.push('name');
  if(!isPersonalDocumentName(row.name))return fail();
 }
 if(kind==='imagine'){
  keys.push('requestId');
  if(!isPersonalDocumentId(row.requestId))return fail();
  if(Object.hasOwn(row,'binding')){keys.push('binding');binding(row.binding,row.requestId);}
  if(Object.hasOwn(row,'sequence')){keys.push('sequence');if(typeof row.sequence!=='number'||!Number.isSafeInteger(row.sequence)||row.sequence<1)return fail();}
  if(row.state!=='deleted'){
   keys.push('prompt','createdAt');
   if(!validatedImagePrompt(row.prompt)||typeof row.createdAt!=='number'||!Number.isSafeInteger(row.createdAt)||row.createdAt<0)return fail();
  }
 }
 if(row.state==='deleting'){
  keys.push('payloadWitness');
  const value=row.payloadWitness;
  if(!value||typeof value!=='object'||Array.isArray(value))return fail();
  const candidate=value as Record<string,unknown>,names=['device','inode','directoryDevice','directoryInode'];
  if(!fields(candidate,names)||!names.every(name=>typeof candidate[name]==='string'&&/^[0-9]{1,20}$/.test(candidate[name])))return fail();
 }
 if(!fields(row,keys))return fail();
 const {version:_,...record}=row;
 return record as MediaRecord;
}
export function mediaNamespace(partition:string,kind:MediaKind){return path.join(partition,kind==='library'?'library-items-v1':'imagine-items-v1');}
function directory(file:string,missing=false){
 const info=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!info&&missing)return undefined;
 if(!info||!info.isDirectory()||info.uid!==ownerUid()||(info.mode&0o022)!==0||fs.realpathSync(file)!==file)return fail();
 return info;
}
function regular(file:string,max:number,missing=false){
 const info=fs.lstatSync(file,{throwIfNoEntry:false});
 if(!info&&missing)return undefined;
 if(!info||!info.isFile()||info.uid!==ownerUid()||info.nlink!==1||(info.mode&0o077)!==0||info.size>max)return fail();
 return info;
}
function read(file:string,info:fs.Stats){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  if(!unchanged(info,fs.fstatSync(fd)))return fail();
  const bytes=fs.readFileSync(fd),now=regular(file,info.size);
  if(bytes.length!==info.size||!now||!unchanged(now,info)||!unchanged(info,fs.fstatSync(fd)))return fail();
  return bytes;
 }finally{fs.closeSync(fd);}
}
export function syncMediaDirectory(file:string){
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);
 try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function readRow(base:string,kind:MediaKind,id:string):MediaRow{
 const location=path.join(base,id);
 directory(location);
 const file=path.join(location,'record.json'),info=regular(file,MEDIA_METADATA_BYTES)!;
 const bytes=read(file,info);
 const record=parseMediaRecord(JSON.parse(bytes.toString('utf8')),kind,id);
 const payload=regular(path.join(location,'payload'),record.state==='deleted'?0:record.bytes,true);
 if(record.state==='live'&&payload?.size!==record.bytes||record.state==='deleted'&&payload||
    record.state==='deleting'&&payload&&payload.size!==record.bytes)return fail();
 const names=fs.readdirSync(location);
 if(names.length!==(payload?2:1)||names.some(name=>name!=='record.json'&&name!=='payload'))return fail();
 return {record,directory:location,recordSha256:digest(bytes)};
}
export function inspectMedia(partition:string,kind:MediaKind):MediaRow[]{
 const base=mediaNamespace(partition,kind);
 const original=directory(base,true);
 if(!original)return [];
 const rows:MediaRow[]=[],handle=fs.opendirSync(base);
 try{
  for(let next=handle.readSync();next;next=handle.readSync()){
   if(rows.length>=MEDIA_ENTRY_LIMIT)throw new PersonalStorageFormatLimit('Personal storage has reached its supported record limit.');
   if(!isPersonalDocumentId(next.name))return fail();
   rows.push(readRow(base,kind,next.name));
  }
 }finally{handle.closeSync();}
 const updated=directory(base)!;
 if(!unchanged(original,updated))return fail();
 return rows.sort((a,b)=>a.record.id.localeCompare(b.record.id));
}
export function readMediaPayload(row:MediaRow):Buffer {
 if(row.record.state==='deleted')return fail();
 const file=path.join(row.directory,'payload'),bytes=read(file,regular(file,row.record.bytes)!);
 if(bytes.length!==row.record.bytes||digest(bytes)!==row.record.sha256)return fail();
 return bytes;
}
export function mediaPayloadSize(rows:readonly MediaRow[]){
 return rows.reduce((total,row)=>total+(row.record.state==='deleted'?0:row.record.bytes),0);
}
function encode(record:MediaRecord){
 const bytes=Buffer.from(JSON.stringify({version:1,...record}));
 if(bytes.length>MEDIA_METADATA_BYTES)return fail();
 return bytes;
}
export function ensureMediaNamespace(partition:string,kind:MediaKind){
 const base=mediaNamespace(partition,kind);
 if(!directory(base,true)){fs.mkdirSync(base,{mode:0o700});syncMediaDirectory(partition);}
 return base;
}
export function publishMedia(base:string,metadata:DocumentFields|ImageFields,payload:Buffer,check:()=>void){
 const record={...metadata,state:'live' as const,bytes:payload.length,sha256:digest(payload)};
 parseMediaRecord({version:1,...record},metadata.kind,metadata.id);
 const baseBefore=directory(base)!;
 const handle=fs.opendirSync(base);
 try{
  assertMediaRecordAdmission((function*(){for(let item=handle.readSync();item;item=handle.readSync())yield item;})());
 }finally{handle.closeSync();}
 const file=path.join(base,metadata.id),stage=stagePersonalMedia(path.dirname(base),check);
 try{
  stage.write('payload',payload);
  stage.write('record.json',encode(record));
  stage.validate(['payload','record.json']);
  if(!same(baseBefore,directory(base)!)||fs.lstatSync(file,{throwIfNoEntry:false}))return fail();
  check();
  fs.renameSync(stage.directory,file);
  syncMediaDirectory(base);
  syncMediaDirectory(path.dirname(base));
  return record;
 }finally{stage.cleanup();}
}
function replaceRecord(row:MediaRow,next:MediaRecord,check:()=>void){
 const file=path.join(row.directory,'record.json');
 const before=regular(file,MEDIA_METADATA_BYTES)!;
 if(digest(read(file,before))!==row.recordSha256)return fail();
 const stage=stagePersonalMedia(path.dirname(path.dirname(row.directory)),check);
 try{
  stage.write('record.json',encode(next));
  stage.validate(['record.json']);
  if(!unchanged(before,regular(file,MEDIA_METADATA_BYTES)!))return fail();
  check();
  fs.renameSync(path.join(stage.directory,'record.json'),file);
  syncMediaDirectory(row.directory);
 }finally{stage.cleanup();}
}
function payloadWitness(directoryPath:string,file:string,allowMissing=false){
 directory(directoryPath);
 const parent=fs.lstatSync(directoryPath,{bigint:true}),payload=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
 if(!payload&&!allowMissing)return fail();
 const result={directoryDevice:String(parent.dev),directoryInode:String(parent.ino),device:payload?String(payload.dev):'',inode:payload?String(payload.ino):''};
 return result;
}

export function deleteMedia(row:MediaRow,check:()=>void,afterIntent:()=>void=()=>undefined,sequence?:number):boolean{
 const prior=row.record;
 if(prior.state==='deleted')return false;
 const file=path.join(row.directory,'payload');
 let expected:PayloadWitness;
 if(prior.state==='live'){
  expected=payloadWitness(row.directory,file);
  const deleting={...prior,state:'deleting' as const,payloadWitness:expected,...(prior.kind==='imagine'&&sequence!==undefined?{sequence}:{})};
  replaceRecord(row,deleting,check);
  row={...row,record:deleting,recordSha256:digest(encode(deleting))};
  afterIntent();
 }else expected=prior.payloadWitness;
 const current=payloadWitness(row.directory,file,true);
 if(current.directoryDevice!==expected.directoryDevice||current.directoryInode!==expected.directoryInode||
    (current.inode!==''&&(current.device!==expected.device||current.inode!==expected.inode)))return fail();
 const owned=regular(file,prior.bytes,true);
 if(owned){
  const payload=read(file,owned);
  const named=payloadWitness(row.directory,file);
  if(payload.length!==prior.bytes||digest(payload)!==prior.sha256||!unchanged(owned,regular(file,prior.bytes)!)||JSON.stringify(named)!==JSON.stringify(expected))return fail();
  check();
  fs.unlinkSync(file);
  syncMediaDirectory(row.directory);
 }
 const tombstone:DeadMedia=prior.kind==='library'?{kind:prior.kind,id:prior.id,state:'deleted'}:
  {kind:prior.kind,id:prior.id,state:'deleted',requestId:prior.requestId,...(prior.binding?{binding:prior.binding}:{}),...(sequence===undefined&&(prior.sequence===undefined)?{}:{sequence:sequence??prior.sequence})};
 replaceRecord(row,tombstone,check);
 return true;
}
/** Startup maintenance already owns the verified partition and its drained writer. */
export function settleInterruptedPersonalMedia(partition:string,check:()=>void):void{
 settleMediaStages(partition,check);
 for(const kind of ['library','imagine'] as const){
  for(const row of inspectMedia(partition,kind)){
   if(row.record.state==='deleting')deleteMedia(row,check);
  }
 }
}

export function parseMediaDeletion(value:unknown):string{
 if(!value||typeof value!=='object'||Array.isArray(value))return fail();
 const record=value as Record<string,unknown>;
 if(!fields(record,['id'])||!isPersonalDocumentId(record.id))return fail();
 return record.id;
}
