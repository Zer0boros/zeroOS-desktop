import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { LIBRARY_LIMITS, isPersonalDocumentId, isPersonalDocumentName, type PersonalDocumentInfo } from '../shared/contracts/personalLibrary.js';
export { LIBRARY_LIMITS } from '../shared/contracts/personalLibrary.js';
import { isRegisteredPrincipal } from '../shared/contracts/registeredPrincipals.js';
import { conversationPartitionAccess, type ContentScope } from './contentPartition.js';
import { serializePersonalContent } from './personalContentQueue.js';
import {deleteMedia,ensureMediaNamespace,inspectMedia,mediaPayloadSize,parseMediaDeletion,publishMedia,readMediaPayload,syncMediaDirectory} from './personalMediaFiles.js';
import {settleMediaStages} from './personalMediaStage.js';
import {checkStorageAddition,PersonalStorageItemTooLarge,type PersonalMediaPermit} from './personalStorageQuota.js';
import {personalStorageLimitBytes} from '../shared/contracts/personalStorage.js';

export class PersonalLibraryCapacityError extends Error {}
const maxRecordBytes = 4 * Math.ceil(LIBRARY_LIMITS.documentBytes / 3) + 2048;
const refuse = (): never => { throw Error('Invalid Personal Library document or storage.'); };
type Upload = { name: string; contentBase64: string };
type Row = { info: PersonalDocumentInfo; sha256: string };
function exact(value: unknown, names: string[]): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === names.sort().join(',');
}
function parseUpload(value: unknown,request=false): Upload & { sizeBytes: number } {
  if (!exact(value, ['name', 'contentBase64'])) return refuse();
  const { name, contentBase64 } = value;
  if (!isPersonalDocumentName(name) || typeof contentBase64 !== 'string') return refuse();
  if(contentBase64.length>maxRecordBytes){if(request)throw new PersonalStorageItemTooLarge('A Library upload can be up to 512 KiB.');return refuse();}
  const bytes = Buffer.from(contentBase64, 'base64');
  if(bytes.toString('base64')!==contentBase64)return refuse();
  if(bytes.length>LIBRARY_LIMITS.documentBytes){if(request)throw new PersonalStorageItemTooLarge('A Library upload can be up to 512 KiB.');return refuse();}
  return { name, contentBase64, sizeBytes: bytes.length };
}
function libraryDirectory(directory: string) {
  const st = fs.lstatSync(directory, { throwIfNoEntry: false });
  if (!st) return null;
  if (!st.isDirectory() || fs.realpathSync(directory) !== directory) return refuse();
  return st;
}
function same(a: fs.Stats, b: fs.Stats | null | undefined) {
  return !!b && a.dev === b.dev && a.ino === b.ino;
}
const stageName = (id: string) => '.upload-' + id;
function stageId(name: string) {
  const id = name.slice('.upload-'.length);
  return name === stageName(id) && isPersonalDocumentId(id) ? id : null;
}
/** A staged link can survive abrupt process exit. Ignore only this writer's exact,
 * noncanonical entries, never publish an incomplete stage and never follow links. */
function checkedStage(directory: string, id: string) {
  const stage = fs.lstatSync(path.join(directory, stageName(id)), {throwIfNoEntry:false});
  if (!stage) return null;
  const final = fs.lstatSync(path.join(directory, id+'.json'), {throwIfNoEntry:false});
  if (!stage.isFile() || stage.uid !== process.getuid?.() || (stage.mode & 0o777) !== 0o600 ||
      stage.size > maxRecordBytes || (final ? !same(stage,final) || stage.nlink !== 2 : stage.nlink !== 1)) return refuse();
  return stage;
}
export function isPersonalLibraryStagePath(relative: string) {
  const parts = relative.split('/');
  return parts.length === 4 && parts[0] === 'personal' && isPersonalDocumentId(parts[1]) &&
    parts[2] === 'library' && stageId(parts[3]) !== null;
}
async function loadRecord(directory: string, id: string, allowStages: boolean) {
  const dir = libraryDirectory(directory);
  if (!isPersonalDocumentId(id) || !dir) return refuse();
  const file = path.join(directory, id + '.json');
  const handle = await fs.promises.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.size > maxRecordBytes || (st.nlink !== 1 && !(allowStages && st.nlink === 2 && same(st, checkedStage(directory,id))))) return refuse();
    const bytes = Buffer.alloc(st.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) return refuse();
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (!same(dir, libraryDirectory(directory)) || !same(st, fs.lstatSync(file)) || after.size !== st.size || after.ctimeMs !== st.ctimeMs || after.mtimeMs !== st.mtimeMs || bytes.length !== st.size) return refuse();
    const v: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (!exact(v, ['schemaVersion', 'revision', 'id', 'name', 'contentBase64']) || v.schemaVersion !== 1 || v.revision !== 1 || v.id !== id) return refuse();
    const { name, contentBase64, sizeBytes } = parseUpload({ name: v.name, contentBase64: v.contentBase64 });
    return { info: { id, name, sizeBytes }, contentBase64, stat:st, sha256: createHash('sha256').update(bytes).digest('hex') };
  } finally { await handle.close(); }
}

/** Internal read-only inventory for the backup reader and the live Library owner. */
export async function inspectPersonalLibrary(partition: string, allowStages = false): Promise<{ present: boolean; rows: Row[] }> {
  const directory = path.join(partition, 'library'), dir = libraryDirectory(directory);
  if (!dir) return { present: false, rows: [] };
  const names = fs.readdirSync(directory).sort();
  if (names.length > LIBRARY_LIMITS.documents * 2) return refuse();
  const rows: Row[] = [];
  let total = 0;
  for (const name of names) {
    const id = stageId(name);
    if (allowStages && id && checkedStage(directory,id)) continue;
    if (!name.endsWith('.json') || rows.length >= LIBRARY_LIMITS.documents) return refuse();
    const { info, sha256 } = await loadRecord(directory, name.slice(0, -5), allowStages);
    if ((total += info.sizeBytes) > LIBRARY_LIMITS.totalBytes) return refuse();
    rows.push({ info, sha256 });
  }
  const after = libraryDirectory(directory);
  if (!same(dir, after) || dir.ctimeMs !== after!.ctimeMs || dir.mtimeMs !== after!.mtimeMs) return refuse();
  return { present: true, rows };
}
function fsyncDirectory(directory: string) {
  const fd = fs.openSync(directory, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export async function personalLibraryStorageBytes(partition:string){
  const {rows}=await inspectPersonalLibrary(partition,true);
  const forward=inspectMedia(partition,'library'),ids=new Set(forward.map(row=>row.record.id));
  return mediaPayloadSize(forward)+rows.reduce((total,row)=>total+(ids.has(row.info.id)?0:row.info.sizeBytes),0);
}

export function createPersonalLibrary(scope: ContentScope, recheck: () => void, storage?:PersonalMediaPermit) {
  const binding = conversationPartitionAccess(scope);
  if (!isRegisteredPrincipal(scope.principal) || typeof recheck !== 'function') return refuse();
  const directory = path.join(binding.root, 'library');
  const check = () => { binding.check(); recheck(); };
  const list=async()=>{
    check();const {rows}=await inspectPersonalLibrary(binding.root,true);
    const forward=inspectMedia(binding.root,'library'),ids=new Set(forward.map(r=>r.record.id));
    const documents=rows.filter(row=>!ids.has(row.info.id)).map(row=>row.info);
    for(const {record} of forward)if(record.kind==='library'&&record.state==='live')documents.push({id:record.id,name:record.name,sizeBytes:record.bytes});
    check();return documents;
  };
  return Object.freeze({
    async list() {
      check();
      return serializePersonalContent(scope,async()=>({documents:(await list()).map(document=>({...document,canDelete:true as const})),canDelete:true as const}));
    },
    async read(id: string) {
      check();
      return serializePersonalContent(scope, async () => {
        check();
        const item=inspectMedia(binding.root,'library').find(row=>row.record.id===id);
        if(item){
          const {record}=item;
          if(record.kind!=='library'||record.state!=='live')return refuse();
          const contentBase64=readMediaPayload(item).toString('base64');check();
          return {id:record.id,name:record.name,sizeBytes:record.bytes,contentBase64};
        }
        const doc=await loadRecord(directory,id,true);check();
        return {...doc.info,contentBase64:doc.contentBase64};
      });
    },
    async delete(input:unknown){
      const id=parseMediaDeletion(input);check();
      return serializePersonalContent(scope,async()=>{
        check();
        let item=inspectMedia(binding.root,'library').find(row=>row.record.id===id);
        const legacy=libraryDirectory(directory)&&fs.lstatSync(path.join(directory,id+'.json'),{throwIfNoEntry:false});
        if(!item&&!legacy)return refuse();
        if(item?.record.state==='deleted'&&!legacy)return {documents:await list(),removed:false};
        await storage?.prepareStorage();check();settleMediaStages(binding.root,check);
        if(legacy){
          const prior=await loadRecord(directory,id,true),file=path.join(directory,id+'.json');
          if(!item){
            publishMedia(ensureMediaNamespace(binding.root,'library'),{kind:'library',id,name:prior.info.name},Buffer.from(prior.contentBase64,'base64'),check);
            item=inspectMedia(binding.root,'library').find(row=>row.record.id===id);
          }
          if(!item||item.record.kind!=='library'||item.record.state!=='live'||item.record.name!==prior.info.name||
             !readMediaPayload(item).equals(Buffer.from(prior.contentBase64,'base64')))return refuse();
          const current=fs.lstatSync(file);
          if(!same(legacy,current)||!same(prior.stat,current)||current.nlink!==1||current.size!==prior.stat.size||
             current.mtimeMs!==prior.stat.mtimeMs||current.ctimeMs!==prior.stat.ctimeMs)return refuse();
          check();fs.unlinkSync(file);fsyncDirectory(directory);
        }
        if(!item)return refuse();
        const removed=deleteMedia(item,check);return {documents:await list(),removed};
      });
    },
    async upload(input: unknown) {
      check();
      const { name, contentBase64, sizeBytes } = parseUpload(input,true);
      return serializePersonalContent(scope, async () => {
        check();
        if(storage){
          await storage.prepareStorage();check();settleMediaStages(binding.root,check);
          const other=await (await import('./personalImagine.js')).personalImagineStorageBytes(binding.root);
          const used=await personalLibraryStorageBytes(binding.root)+other;
          const admit=()=>{check();checkStorageAddition(used,sizeBytes,storage.storageLimitBytes);};
          admit();
          const id=randomUUID();
          publishMedia(ensureMediaNamespace(binding.root,'library'),{kind:'library',id,name},Buffer.from(contentBase64,'base64'),admit);
          check();return {id,name,sizeBytes};
        }
        const { present, rows } = await inspectPersonalLibrary(binding.root, true);
        check();
        if (rows.length >= LIBRARY_LIMITS.documents || rows.reduce((n, row) => n + row.info.sizeBytes, sizeBytes) > LIBRARY_LIMITS.totalBytes)
          throw new PersonalLibraryCapacityError('Personal Library storage limit reached.');
        if (present) {
          for (const name of fs.readdirSync(directory)) {
            const id = stageId(name);
            if (id && checkedStage(directory,id)) fs.unlinkSync(path.join(directory, name));
          }
        }
        if (!present) { check(); fs.mkdirSync(directory, { mode: 0o700 }); fsyncDirectory(binding.root); }
        const dir = libraryDirectory(directory)!;
        const id = randomUUID(), file = path.join(directory, id + '.json');
        const temp = path.join(directory, stageName(id));
        const fd = fs.openSync(temp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | fs.constants.O_NOFOLLOW, 0o600);
        const owned = fs.fstatSync(fd);
        try {
          fs.writeFileSync(fd, JSON.stringify({ schemaVersion: 1, revision: 1, id, name, contentBase64 }));
          fs.fsyncSync(fd);
          check();
          if (!same(dir, libraryDirectory(directory)) || !same(owned, fs.lstatSync(temp))) return refuse();
          // Exclusive hard link publishes complete bytes without replacing an existing document.
          fs.linkSync(temp, file);
        } finally {
          try {
            if (same(dir, libraryDirectory(directory)) && same(owned, fs.lstatSync(temp, { throwIfNoEntry: false }))) fs.unlinkSync(temp);
          } finally { fs.closeSync(fd); }
        }
        fsyncDirectory(directory);
        check(); return { id, name, sizeBytes };
      });
    },
  });
}
