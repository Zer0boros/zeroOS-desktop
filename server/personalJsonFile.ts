import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isPartitionId} from '../shared/contracts/registeredPrincipals.js';

type Kind = 'memory' | 'biovault' | 'imagine';
const kinds:readonly Kind[]=['memory','biovault','imagine'];
const maxBytes=(kind:Kind)=>kind==='imagine'?24*1024*1024:1024*1024;
const refuse=():never=>{throw Error('Invalid private record file.');};
const prefix=(kind:Kind)=>'.'+kind+'-stage-';
const isStage=(kind:Kind,name:string)=>name.startsWith(prefix(kind)) && isPartitionId(name.slice(prefix(kind).length));
export function isPersonalJsonStagePath(relative:string) {
  const parts=relative.split('/');
  return parts.length===3 && parts[0]==='personal' && isPartitionId(parts[1]) && kinds.some(kind=>isStage(kind,parts[2]));
}
export function checkPersonalJsonStage(partition:string,name:string,kind?:Kind) {
  const owner=kind ? (isStage(kind,name)?kind:undefined) : kinds.find(item=>isStage(item,name));
  if (!owner)return false;
  const stat=fs.lstatSync(path.join(partition,name));
  if (!stat.isFile() || stat.uid!==process.getuid?.() || stat.nlink!==1 || (stat.mode & 0o777)!==0o600 || stat.size>maxBytes(owner)) return refuse();
  return true;
}
function unchanged(a:fs.Stats | undefined,b:fs.Stats | undefined) {
  if (!a || !b) return a===b;
  return a.dev===b.dev && a.ino===b.ino && a.size===b.size && a.ctimeMs===b.ctimeMs && a.mtimeMs===b.mtimeMs && a.nlink===b.nlink;
}
export async function readPersonalJson<T>(partition:string,kind:Kind,empty:()=>T,parse:(v:unknown)=>T) {
  const file=path.join(partition,kind+'.json');
  const stat=fs.lstatSync(file,{throwIfNoEntry:false});
  if (!stat) return {stat,store:empty()};
  if (!stat.isFile() || stat.nlink!==1 || stat.size>maxBytes(kind)) return refuse();
  const fd=await fs.promises.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  try {
    if (!unchanged(stat,await fd.stat())) return refuse();
    const bytes=Buffer.alloc(stat.size);
    let offset=0;
    while (offset<bytes.length) {
      const {bytesRead}=await fd.read(bytes,offset,bytes.length-offset,offset);
      if (!bytesRead) return refuse();
      offset+=bytesRead;
    }
    if (!unchanged(stat,await fd.stat()) || !unchanged(stat,fs.lstatSync(file))) return refuse();
    return {stat,store:parse(JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)))};
  } finally { await fd.close(); }
}
export function publishPersonalJson(partition:string,kind:Kind,prior:fs.Stats | undefined,bytes:Buffer,check:()=>void) {
  if(bytes.length>maxBytes(kind))return refuse();
  const file=path.join(partition,kind+'.json');
  for (const name of fs.readdirSync(partition)) {
    if (checkPersonalJsonStage(partition,name,kind)) fs.unlinkSync(path.join(partition,name));
  }
  const stage=path.join(partition,prefix(kind)+randomUUID());
  const fd=fs.openSync(stage,fs.constants.O_CREAT|fs.constants.O_WRONLY|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
  const owner=fs.fstatSync(fd);
  const stillOwned=()=>{const s=fs.lstatSync(stage,{throwIfNoEntry:false});return s?.dev===owner.dev && s.ino===owner.ino && s.nlink===1;};
  try {
    fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);
    check();
    if (!stillOwned() || !unchanged(prior,fs.lstatSync(file,{throwIfNoEntry:false}))) return refuse();
    fs.renameSync(stage,file);
    const dir=fs.openSync(partition,fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW|fs.constants.O_RDONLY);
    try {fs.fsyncSync(dir);} finally {fs.closeSync(dir);}
  } finally {
    try {if(stillOwned())fs.unlinkSync(stage);} finally {fs.closeSync(fd);}
  }
}
