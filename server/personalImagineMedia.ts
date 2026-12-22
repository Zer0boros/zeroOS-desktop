import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {deleteMedia,ensureMediaNamespace,inspectMedia,publishMedia,readMediaPayload,syncMediaDirectory,type ImageBinding,type MediaRow} from './personalMediaFiles.js';
import {personalLibraryStorageBytes} from './personalLibrary.js';
import {settleMediaStages} from './personalMediaStage.js';
import {checkStorageAddition,type PersonalMediaPermit} from './personalStorageQuota.js';

type LegacyImage={id:string;requestId:string;prompt:string;createdAt:number;contentBase64:string;binding?:ImageBinding};
type LegacyRead={store:{revision:number;images:LegacyImage[]};stat?:fs.Stats};
export type ImagineMedia={id:string;requestId:string;binding?:ImageBinding;prompt?:string;createdAt?:number;sizeBytes:number;deleted:boolean;sequence?:number;forward?:MediaRow;legacy?:LegacyImage};
const hash=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
const fail=():never=>{throw Error('Personal Imagine media changed.');};

export function mergedImagineMedia(partition:string,legacy:LegacyRead):ImagineMedia[]{
 const forward=inspectMedia(partition,'imagine');
 const result:ImagineMedia[]=[];
 for(const row of forward){
  const r=row.record;
  if(r.kind!=='imagine')return fail();
  result.push(r.state==='live'?{id:r.id,requestId:r.requestId,binding:r.binding,prompt:r.prompt,createdAt:r.createdAt,sizeBytes:r.bytes,deleted:false,sequence:r.sequence,forward:row}:
   {id:r.id,requestId:r.requestId,binding:r.binding,sizeBytes:r.state==='deleted'?0:r.bytes,deleted:true,sequence:r.sequence,forward:row});
 }
 const ids=new Set(result.map(row=>row.id)),requests=new Set(result.map(row=>row.requestId));
 if(requests.size!==result.length)return fail();
 for(const row of legacy.store.images){
  if(ids.has(row.id)){
   const current=result.find(item=>item.id===row.id)!;
   if(current.deleted||current.requestId!==row.requestId||current.prompt!==row.prompt||current.createdAt!==row.createdAt||!isDeepStrictEqual(current.binding,row.binding)||current.forward?.record.state!=='live'||
      current.forward.record.sha256!==hash(Buffer.from(row.contentBase64,'base64')))return fail();
   continue;
  }
  if(requests.has(row.requestId))return fail();
  requests.add(row.requestId);
  result.push({...row,sizeBytes:Buffer.byteLength(row.contentBase64,'base64'),deleted:false,legacy:row});
 }
 return result.sort((a,b)=>(b.createdAt??0)-(a.createdAt??0)||a.id.localeCompare(b.id));
}
export function imagePayload(row:ImagineMedia):Buffer{
 if(row.deleted)return fail();
 if(row.forward)return readMediaPayload(row.forward);
 return row.legacy?Buffer.from(row.legacy.contentBase64,'base64'):fail();
}
export const imagineMediaRevision=(rows:readonly ImagineMedia[],legacyRevision=0)=>Math.max(legacyRevision,rows.reduce((max,row)=>Math.max(max,row.sequence??0),0));
export function imagineMediaBytes(rows:readonly ImagineMedia[]){
 return rows.reduce((total,row)=>total+row.sizeBytes,0);
}
export async function migrateImagineMedia(partition:string,readLegacy:()=>Promise<LegacyRead>,check:()=>void){
 settleMediaStages(partition,check);
 const source=await readLegacy();
 if(!source.stat)return mergedImagineMedia(partition,source);
 const prior=mergedImagineMedia(partition,source),ids=new Set(prior.filter(row=>row.forward).map(row=>row.id));
 for(const [index,row] of source.store.images.entries()){
  if(ids.has(row.id))continue;
  const {id,requestId,prompt,createdAt,binding}=row;
  publishMedia(ensureMediaNamespace(partition,'imagine'),{kind:'imagine',id,requestId,prompt,createdAt,sequence:source.store.revision-index,...(binding?{binding}:{})},Buffer.from(row.contentBase64,'base64'),check);
 }
 const checked=await readLegacy();
 const file=path.join(partition,'imagine.json');
 if(!checked.stat||checked.stat.dev!==source.stat.dev||checked.stat.ino!==source.stat.ino||
    checked.stat.ctimeMs!==source.stat.ctimeMs||checked.stat.mtimeMs!==source.stat.mtimeMs||
    !isDeepStrictEqual(checked.store,source.store))return fail();
 const rows=mergedImagineMedia(partition,checked);
 for(const old of checked.store.images){
  const next=rows.find(row=>row.id===old.id);
  if(!next?.forward||!readMediaPayload(next.forward).equals(Buffer.from(old.contentBase64,'base64')))return fail();
 }
 const current=fs.lstatSync(file);
 if(!current.isFile()||current.nlink!==1||current.dev!==checked.stat.dev||current.ino!==checked.stat.ino||current.size!==checked.stat.size||current.mtimeMs!==checked.stat.mtimeMs||current.ctimeMs!==checked.stat.ctimeMs)return fail();
 check();
 fs.unlinkSync(file);
 syncMediaDirectory(partition);
 return mergedImagineMedia(partition,{store:{revision:0,images:[]}});
}
export async function publishImagineMedia(partition:string,record:LegacyImage,readLegacy:()=>Promise<LegacyRead>,storage:PersonalMediaPermit,check:()=>void){
 await storage.prepareStorage();
 check();
 const rows=await migrateImagineMedia(partition,readLegacy,check);
 if(rows.some(row=>row.id===record.id||row.requestId===record.requestId))return fail();
 const used=imagineMediaBytes(rows)+await personalLibraryStorageBytes(partition);
 const payload=Buffer.from(record.contentBase64,'base64');
 const admit=()=>{check();checkStorageAddition(used,payload.length,storage.storageLimitBytes);};
 admit();
 const {id,requestId,prompt,createdAt,binding}=record;
 publishMedia(ensureMediaNamespace(partition,'imagine'),{kind:'imagine',id,requestId,prompt,createdAt,sequence:imagineMediaRevision(rows)+1,...(binding?{binding}:{})},payload,admit);
}
export async function deleteImagineMedia(partition:string,id:string,expectedRevision:number,readLegacy:()=>Promise<LegacyRead>,storage:PersonalMediaPermit|undefined,check:()=>void,onStale:()=>never){
 const before=await readLegacy(),rows=mergedImagineMedia(partition,before);
 const initial=rows.find(row=>row.id===id);
 if(!initial)return fail();
 if(expectedRevision!==imagineMediaRevision(rows,before.store.revision))return onStale();
 if(initial.forward?.record.state==='deleted')return {id,removed:false};
 await storage?.prepareStorage();
 check();
 const migrated=await migrateImagineMedia(partition,readLegacy,check),selected=migrated.find(row=>row.id===id);
 if(!selected?.forward)return fail();
 const sequence=selected.forward.record.state==='deleting'?selected.sequence:imagineMediaRevision(migrated)+1;
 const removed=deleteMedia(selected.forward,check,undefined,sequence);
 return {id,removed};
}
