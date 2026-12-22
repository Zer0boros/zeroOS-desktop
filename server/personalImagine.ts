import {mediaResultAuthority, publishMediaResult, type MediaPublication} from './mediaPublication.js';
import {createHash,randomUUID} from 'node:crypto';
import {crc32,deflateSync,inflateSync} from 'node:zlib';
import {checkPromptFilter} from './promptFilterFeedback.js';
import {PERSONAL_IMAGINE_LIMITS as limits,type PersonalImage,type PersonalGallery,type PersonalImageRead,type PersonalImageEngineState} from '../shared/contracts/personalImagine.js';
import {isPartitionId,isRegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {contentPromptFilterEnabled,conversationPartitionAccess,type ContentScope} from './contentPartition.js';
import {serializePersonalContent} from './personalContentQueue.js';
import {readPersonalJson,publishPersonalJson} from './personalJsonFile.js';
import {imageConversationPrompt,validatedImagePrompt} from './imagePrompt.js';
import {createConversationOwner,type StoredMessage,type ConversationWorkspace} from './conversations.js';
import {deleteImagineMedia,imagineMediaBytes,imagineMediaRevision,imagePayload,mergedImagineMedia,publishImagineMedia,type ImagineMedia} from './personalImagineMedia.js';
import {parseMediaDeletion} from './personalMediaFiles.js';
import type {PersonalMediaPermit} from './personalStorageQuota.js';

export class PersonalImagineConflictError extends Error {}
export class PersonalImagineFullError extends Error {}
export class PersonalImagineUnavailableError extends Error {}
export class PersonalImagineBusyError extends Error {}
export class PersonalImagineCapacityError extends Error {}
export class PersonalImagineSavedError extends Error {}
export type PersonalImageEngine = {ready():boolean;state?():PersonalImageEngineState;generate(prompt:string,signal:AbortSignal,check:()=>void):Promise<Buffer>};
export type PersonalImageBinding={conversationId:string;userMessageId:string;contextSha256:string};
type RecordRow={id:string;requestId:string;prompt:string;createdAt:number;contentBase64:string;binding?:PersonalImageBinding};
type Store={schemaVersion:1|2;revision:number;images:RecordRow[]};
const empty=():Store=>({schemaVersion:1,revision:0,images:[]});
const refuse=():never=>{throw Error('Invalid Personal Imagine data.');};
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const validPrompt=(v:unknown):v is string=>validatedImagePrompt(v)!==null&&typeof v==='string'&&!/\p{Cs}/u.test(v);
const imageSize=limits.width*limits.height*3, rowBytes=limits.width*3;
const signature=Buffer.from('89504e470d0a1a0a','hex');
const ihdr=Buffer.from('00000200000002000802000000','hex'); // 512 x 512 RGB8, no interlace.
function chunk(name:string,content:Buffer){
 const bytes=Buffer.alloc(content.length+12);bytes.writeUInt32BE(content.length);bytes.write(name,4,'ascii');content.copy(bytes,8);
 bytes.writeUInt32BE(crc32(bytes.subarray(4,bytes.length-4)),bytes.length-4);return bytes;
}
/** Encode raw RGB only. No model metadata, EXIF, file references or uploaded image formats. */
export function personalPng(rgb:Buffer) {
 if(rgb.length!==imageSize)return refuse();
 const scan=Buffer.alloc(imageSize+limits.height);
 for(let y=0;y<limits.height;y++)rgb.copy(scan,y*(1+rowBytes)+1,y*rowBytes,(y+1)*rowBytes);
 return Buffer.concat([signature,chunk('IHDR',ihdr),chunk('IDAT',deflateSync(scan)),chunk('IEND',Buffer.alloc(0))]);
}
function decodePng(value:unknown){
 if(typeof value!=='string'||value.length>4*Math.ceil(limits.pngBytes/3))return refuse();
 const bytes=Buffer.from(value,'base64');
 if(bytes.length>limits.pngBytes||bytes.toString('base64')!==value||!bytes.subarray(0,8).equals(signature))return refuse();
 let offset=8;
 for(const name of ['IHDR','IDAT','IEND']){
  if(offset+12>bytes.length)return refuse();
  const length=bytes.readUInt32BE(offset),end=offset+8+length;
  if(end+4>bytes.length||bytes.toString('latin1',offset+4,offset+8)!==name||crc32(bytes.subarray(offset+4,end))!==bytes.readUInt32BE(end))return refuse();
  const payload=bytes.subarray(offset+8,end);
  if(name==='IHDR'&&!payload.equals(ihdr)||name==='IEND'&&length!==0)return refuse();
  if(name==='IDAT'){
   const result=inflateSync(payload,{maxOutputLength:imageSize+limits.height,info:true}) as unknown as {buffer:Buffer;engine:{bytesWritten:number}};
   if(result.engine.bytesWritten!==length||result.buffer.length!==imageSize+limits.height)return refuse();
   for(let y=0;y<limits.height;y++)if(result.buffer[y*(1+rowBytes)]!==0)return refuse();
  }
  offset=end+4;
 }
 if(offset!==bytes.length)return refuse();return bytes.length;
}
export function parsePersonalImagineStore(v:unknown):Store{
 if(!exact(v,['schemaVersion','revision','images'])||![1,2].includes(v.schemaVersion as number)||!Array.isArray(v.images)||!v.images.length||
    v.images.length>limits.images||v.revision!==v.images.length)return refuse();
 let total=0;const ids=new Set<string>(),requests=new Set<string>();
 const images=v.images.map((r:unknown):RecordRow=>{
  const bound=!!r&&typeof r==='object'&&Object.hasOwn(r,'binding');
  if(!exact(r,['id','requestId','createdAt','prompt','contentBase64',...(bound?['binding']:[])])||!isPartitionId(r.id)||!isPartitionId(r.requestId)||ids.has(r.id)||requests.has(r.requestId)||
     typeof r.createdAt!=='number'||!Number.isSafeInteger(r.createdAt)||r.createdAt<0||!validPrompt(r.prompt)||typeof r.contentBase64!=='string')return refuse();
  if(bound&&(v.schemaVersion!==2||!exact(r.binding,['conversationId','userMessageId','contextSha256'])||!isPartitionId(r.binding.conversationId)||!isPartitionId(r.binding.userMessageId)||r.binding.userMessageId!==r.requestId||typeof r.binding.contextSha256!=='string'||!/^[a-f0-9]{64}$/.test(r.binding.contextSha256)))return refuse();
  ids.add(r.id);requests.add(r.requestId);total+=decodePng(r.contentBase64);if(total>limits.totalPngBytes)return refuse();
  return {id:r.id,requestId:r.requestId,prompt:r.prompt,createdAt:r.createdAt,contentBase64:r.contentBase64,...(bound?{binding:r.binding as PersonalImageBinding}:{})};
 });
 return {schemaVersion:v.schemaVersion as 1|2,revision:images.length,images};
}
export function personalImageContextDigest(conversationId: string, userMessageId: string, messages: readonly StoredMessage[]) {
  const canonical = messages.map(m => ({ id: m.id, role: m.role, content: m.content, createdAt: m.createdAt, ...(m.personalImageId ? { personalImageId: m.personalImageId } : {}) }));
  return createHash('sha256').update(JSON.stringify({ conversationId, userMessageId, messages: canonical })).digest('hex');
}
const conversationPrompt=(messages:readonly StoredMessage[])=>imageConversationPrompt(messages.map(m=>({...m,...(m.personalImageId?{capability:'image',assetId:m.personalImageId}:{})})));
/** Image-only orphans are valid; a committed assistant reference must have its exact same-person source row. */
export function validatePersonalImageReferences(workspace: ConversationWorkspace, store: {images:readonly {id:string;prompt?:string;binding?:PersonalImageBinding;deleted?:boolean}[]}|undefined) {
  for (const c of workspace.conversations) {
    if (c.personalKind !== 'imagine')
      continue;
    for (const [index, m] of c.messages.entries()) {
      if (!m.personalImageId)
        continue;
      const user = c.messages[index - 1], row = store?.images.find(r => r.id === m.personalImageId);
      const messages = c.messages.slice(0, index);
      if (user?.role !== 'user' || !row?.binding || row.binding.conversationId !== c.id || row.binding.userMessageId !== user.id ||
        row.binding.contextSha256 !== personalImageContextDigest(c.id, user.id, messages) || (!row.deleted&&row.prompt !== conversationPrompt(messages)))
        throw Error('Personal image reference differs.');
    }
  }
}
const info=(row:ImagineMedia):PersonalImage=>{
 if(row.deleted||row.prompt===undefined||row.createdAt===undefined)return refuse();
 return {id:row.id,prompt:row.prompt,createdAt:row.createdAt,width:512,height:512,sizeBytes:row.sizeBytes};
};
const legacyRow=(row:RecordRow):ImagineMedia=>({...row,sizeBytes:Buffer.byteLength(row.contentBase64,'base64'),deleted:false,legacy:row});
const loadLegacy=(root:string)=>readPersonalJson(root,'imagine',empty,parsePersonalImagineStore);
export async function personalImagineStorageBytes(root:string){return imagineMediaBytes(mergedImagineMedia(root,await loadLegacy(root)));}
export const readPersonalImagineMedia=async(root:string)=>mergedImagineMedia(root,await loadLegacy(root));
function showDeletedImages(workspace:ConversationWorkspace,rows:readonly ImagineMedia[]):ConversationWorkspace{
 const deleted=new Set(rows.filter(r=>r.deleted).map(r=>r.id));
 if(!deleted.size)return workspace;
 return {...workspace,conversations:workspace.conversations.map(c=>c.personalKind==='imagine'?{...c,messages:c.messages.map(m=>{
  if(!m.personalImageId||!deleted.has(m.personalImageId))return m;
  const {personalImageId:_,...message}=m;
  return {...message,content:'Picture deleted'};
 })}:c)};
}
let generatingPartition:string|null=null;
export function createPersonalImagine(scope:ContentScope,permit:()=>void,engine:PersonalImageEngine,storage?:PersonalMediaPermit){
 const partition=conversationPartitionAccess(scope);if(!isRegisteredPrincipal(scope.principal))return refuse();
 const check=()=>{partition.check();permit();};
 const read=()=>loadLegacy(partition.root);
 const listRows=async()=>mergedImagineMedia(partition.root,await read());
 const gallery=async()=>{
  const snapshot=await read(),rows=mergedImagineMedia(partition.root,snapshot);
  check();
  return {images:rows.filter(row=>!row.deleted).map(row=>({...info(row),canDelete:true as const})),canGenerate:engine.ready(),engineState:engine.state?.()??'idle',
   revision:imagineMediaRevision(rows,snapshot.store.revision),canDelete:true as const};
 };
 const conversations=createConversationOwner(scope,{check});
 return Object.freeze({
  conversations,
  async workspace() {
    return serializePersonalContent(scope, async () => {
      check();
      const { workspace } = await conversations.loadWorkspace('user');
      const rows=await listRows();
      check();validatePersonalImageReferences(workspace,{images:rows});
      return showDeletedImages(workspace,rows);
    });
  },
  async generateConversation(input: unknown, signal: AbortSignal) {
    if (!exact(input, ['requestId', 'conversationId', 'userMessageId']) || !isPartitionId(input.requestId) || !isPartitionId(input.conversationId) || !isPartitionId(input.userMessageId) || input.requestId !== input.userMessageId)
      return refuse();
    const { requestId, conversationId, userMessageId } = input;
    let media: MediaPublication | undefined;
    const current = () => { signal.throwIfAborted(); check(); media?.check(); };
    current();
    const turn = await conversations.readImagineTurn(conversationId, userMessageId);
    current();
    const binding = { conversationId, userMessageId, contextSha256: personalImageContextDigest(conversationId, userMessageId, turn.messages) };
    const prompt = conversationPrompt(turn.messages);
    if (!prompt)
      throw new PersonalImagineConflictError('Imagine context is invalid or exceeds the image prompt limit.');
    const existing = (rows: readonly ImagineMedia[]) => {
      const prior = rows.find(r => r.requestId === requestId);
      if (prior && (prior.deleted || prior.prompt !== prompt || prior.binding?.conversationId !== binding.conversationId || prior.binding?.userMessageId !== binding.userMessageId || prior.binding?.contextSha256 !== binding.contextSha256))
        throw new PersonalImagineConflictError('Image request changed.');
      return prior;
    };
    const prior = await serializePersonalContent(scope, async () => {
      current();
      const rows=await listRows();
      current();
      validatePersonalImageReferences(turn.workspace,{images:rows});
      const found=existing(rows);
      if (!storage && !found && rows.length>=limits.images)
        throw new PersonalImagineFullError('Your image gallery is full.');
      return found;
    });
    if (turn.imageId) {
      if (!prior || prior.id !== turn.imageId)
        throw new PersonalImagineConflictError('Saved image reference changed.');
      const { workspace } = await conversations.loadWorkspace('user');
      current();
      return { image: info(prior), workspace:showDeletedImages(workspace,await listRows()) };
    }
    const reservation = await conversations.reserveImagineReply(conversationId, userMessageId, current);
    let ownsGeneration = false, committed = false;
    try {
      reservation.check();
      if (personalImageContextDigest(conversationId, userMessageId, reservation.messages) !== binding.contextSha256)
        throw new PersonalImagineConflictError('Image context changed.');
      let generated:RecordRow|undefined;
      if (!prior) {
        const checkPrompt=()=>checkPromptFilter(prompt,'image',contentPromptFilterEnabled(scope));
        checkPrompt();
        if (generatingPartition!==null)
          throw new PersonalImagineBusyError('Another image is being generated.');
        if (!engine.ready())
          throw new PersonalImagineUnavailableError("Image generation isn't working. Contact your Admin.");
        generatingPartition=partition.root;
        ownsGeneration = true;
        const rgb = await engine.generate(prompt, signal, () => {reservation.check();checkPrompt();});
        reservation.check();
        media = mediaResultAuthority(rgb);
        generated={id:randomUUID(),requestId,prompt,createdAt:Date.now(),contentBase64:personalPng(rgb).toString('base64'),binding};
      }
      const image=prior??legacyRow(generated!);
      const imageInfo=info(image);
      const workspace = await publishMediaResult(media, () => reservation.publish({ id: 'imagine_' + image.id, role: 'assistant', content: 'The image is ready.', createdAt: imageInfo.createdAt, personalImageId: image.id }, async () => {
        // The Conversations writer already owns the physical-partition queue.
        // Commit image first; a later chat-write failure leaves a recoverable orphan.
        reservation.check();
        const snapshot=await read();
        reservation.check();
        const saved=existing(mergedImagineMedia(partition.root,snapshot));
        if (saved) {
          if (saved.id !== image.id)
            throw new PersonalImagineConflictError('Image identity changed.');
          committed = true;
          return;
        }
        if (prior)
          throw new PersonalImagineConflictError('Saved image is unavailable.');
        if(storage&&generated){await publishImagineMedia(partition.root,generated,read,storage,reservation.check);committed=true;return;}
        const {stat,store}=snapshot;
        if (store.images.length >= limits.images || store.images.reduce((n, r) => n + legacyRow(r).sizeBytes, info(image).sizeBytes) > limits.totalPngBytes)
          throw new PersonalImagineFullError('Your image gallery is full.');
        const bytes = Buffer.from(JSON.stringify({ schemaVersion: 2, revision: store.revision + 1, images: [generated!, ...store.images] }));
        if (bytes.length > limits.storeBytes)
          throw new PersonalImagineFullError('Your image gallery is full.');
        publishPersonalJson(partition.root, 'imagine', stat, bytes, reservation.check);
        committed = true;
      }));
      current();
      return { image: info(image), workspace:showDeletedImages(workspace,await listRows()) };
    }
    catch (error) {
      current();
      if (committed)
        throw new PersonalImagineSavedError('Image saved, conversation update not confirmed. Retry this saved turn to reconcile it.');
      throw error;
    }
    finally {
      reservation.release();
      if (ownsGeneration)
        generatingPartition=null;
    }
  },
  async list():Promise<PersonalGallery>{
   check();return serializePersonalContent(scope,gallery);
  },
  /** Caller holds the partition writer until the verified metadata-only report commits. */
  async assertReportableImage(id:string){
   check();const owned=(await listRows()).find(r=>r.id===id);check();
   if(!owned||owned.deleted)return refuse();
  },
  async read(id:string):Promise<PersonalImageRead>{
   if(!isPartitionId(id))return refuse();check();
   return serializePersonalContent(scope,async()=>{check();const row=(await listRows()).find(r=>r.id===id);check();if(!row||row.deleted)return refuse();
    return {...info(row),mediaType:'image/png',contentBase64:imagePayload(row).toString('base64')};});
  },
  async delete(input:unknown){
   if(!exact(input,['id','expectedRevision'])||typeof input.expectedRevision!=='number'||!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision<0)return refuse();
   const id=parseMediaDeletion({id:input.id}),expected=input.expectedRevision;check();
   if(generatingPartition===partition.root){
    const owned=(await listRows()).find(row=>row.id===id);
    check();
    if(!owned)return refuse();
    if(!owned.deleted&&generatingPartition===partition.root)throw new PersonalImagineBusyError('Another image is being generated.');
   }
   return serializePersonalContent(scope,async()=>{
    check();const owned=(await listRows()).find(row=>row.id===id);if(!owned)return refuse();
    if(generatingPartition===partition.root&&!owned.deleted)throw new PersonalImagineBusyError('Another image is being generated.');
    const result=await deleteImagineMedia(partition.root,id,expected,read,storage,check,()=>{throw new PersonalImagineConflictError('Image gallery changed.');});
    const snapshot=await gallery();check();return {...snapshot,...result,deletedImageIds:[id]};
   });
  },
  async generate(input:unknown,signal:AbortSignal):Promise<PersonalImage>{
   if(!exact(input,['prompt','requestId']))return refuse();
   const {prompt,requestId}=input;if(!validPrompt(prompt)||!isPartitionId(requestId))return refuse();
   let media: MediaPublication | undefined;
   const current=()=>{signal.throwIfAborted();check();media?.check();};
   const existing=(rows:readonly ImagineMedia[])=>{
    const prior=rows.find(r=>r.requestId===requestId);
    if(prior&&(prior.deleted||prior.prompt!==prompt||prior.binding))throw new PersonalImagineConflictError('Image request changed.');
    return prior;
   };
   current();
   const prior=await serializePersonalContent(scope,async()=>{current();const rows=await listRows();current();
    const found=existing(rows);if(!storage&&!found&&rows.length===limits.images)throw new PersonalImagineFullError('Your image gallery is full.');return found;});
   current();if(prior)return info(prior);
   const checkPrompt=()=>checkPromptFilter(prompt,'image',contentPromptFilterEnabled(scope));
   checkPrompt();
   if(generatingPartition!==null)throw new PersonalImagineBusyError('Another image is being generated.');
   if(!engine.ready())throw new PersonalImagineUnavailableError("Image generation isn't working. Contact your Admin.");
   generatingPartition=partition.root;
   try{
    const rgb=await engine.generate(prompt,signal,()=>{current();checkPrompt();});current();
    media=mediaResultAuthority(rgb);
    const content=personalPng(rgb);
    return await publishMediaResult(media, () => serializePersonalContent(scope,async()=>{
     current();const snapshot=await read();current();const saved=existing(mergedImagineMedia(partition.root,snapshot));if(saved)return info(saved);
     const row={id:randomUUID(),requestId,prompt,createdAt:Date.now(),contentBase64:content.toString('base64')};
     if(storage){await publishImagineMedia(partition.root,row,read,storage,current);current();return info(legacyRow(row));}
     const {stat,store}=snapshot;
     if(store.images.length>=limits.images||store.images.reduce((n,r)=>n+legacyRow(r).sizeBytes,content.length)>limits.totalPngBytes)throw new PersonalImagineFullError('Your image gallery is full.');
     const bytes=Buffer.from(JSON.stringify({schemaVersion:store.schemaVersion,revision:store.revision+1,images:[row,...store.images]}));
     if(bytes.length>limits.storeBytes)throw new PersonalImagineFullError('Your image gallery is full.');
     publishPersonalJson(partition.root,'imagine',stat,bytes,current);current();return info(legacyRow(row));
    }));
   }finally{generatingPartition=null;}
  },
 });
}
