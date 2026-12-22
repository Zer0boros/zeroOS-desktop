import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { checkExtraction } from './documentExtraction.js';
import { ARCHIVE_LIMITS, applyArchivePolicy, type ArchiveEntry, type ArchiveInventory } from './archivePolicy.js';
const root = fileURLToPath(new URL('../', import.meta.url));
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
async function helper(): Promise<string> {
  const lock = JSON.parse(await fs.readFile(path.join(root,'server/archiveEngine.lock.json'),'utf8')) as { helperSha256: string };
  const executable=path.join(root,'runtime/tools/archive/libarchive-3.8.9-arm64/archive-helper');
  try { const st=await fs.lstat(executable);if(!st.isFile()||st.isSymbolicLink()||digest(await fs.readFile(executable))!==lock.helperSha256) throw new Error('identity'); }
  catch { throw new Error('Archive backend is unavailable or its artifact identity does not match.'); }
  return executable;
}
async function invoke(bytes: Buffer, args: string[], maximum: number, signal?: AbortSignal, deadline=Infinity): Promise<Buffer> {
  checkExtraction(signal,deadline);
  if(!bytes.length||bytes.length>ARCHIVE_LIMITS.bytes)throw new Error('Archive exceeds the 1 MiB upload limit or is empty.');
  const executable=await helper();const directory=await fs.mkdtemp(path.join(os.tmpdir(),'zeroos-archive-'));
  try {
    await fs.chmod(directory,0o700);const input=path.join(directory,'archive.bin');await fs.writeFile(input,bytes,{flag:'wx',mode:0o600});
    const fd=await fs.open(input,'r');
    try {
      await fs.unlink(input);checkExtraction(signal,deadline);
      return await new Promise<Buffer>((resolve,reject)=>{
        let size=0;let stderrBytes=0;const chunks:Buffer[]=[];const diagnostics:Buffer[]=[];let failure:Error|undefined;
        const child=spawn(executable,args,{stdio:['ignore','pipe','pipe',fd.fd],env:{LANG:'en_US.UTF-8',LC_ALL:'en_US.UTF-8'}});
        const stop=(error:Error)=>{failure??=error;child.kill('SIGKILL');};
        const abort=()=>stop(new Error('Archive operation cancelled.'));
        const timer=setTimeout(()=>stop(new Error('Archive exceeded its time limit.')),Math.max(1,Math.min(ARCHIVE_LIMITS.timeoutMs,deadline-Date.now())));
        signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
        child.stdout!.on('data',(b:Buffer)=>{size+=b.length;if(size>maximum)stop(new Error('Archive output exceeded its byte limit.'));else chunks.push(b);});
        child.stderr!.on('data',(b:Buffer)=>{stderrBytes+=b.length;if(stderrBytes>16384)stop(new Error('Archive diagnostic output exceeded its limit.'));else diagnostics.push(b);});
        child.once('error',error=>{failure=error;});
        child.once('close',code=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);try{
          checkExtraction(signal,deadline);if(failure)throw failure;
          if(code!==0)throw new Error(`Archive could not be read (corrupt, encrypted, multipart, unsupported, or resource limit): ${Buffer.concat(diagnostics).toString('utf8').slice(0,600)}`);
          resolve(Buffer.concat(chunks,size));
        }catch(error){reject(error);}});
      });
    } finally {await fd.close();}
  } finally {await fs.rm(directory,{recursive:true,force:true});}
}
export async function inspectArchive(bytes: Buffer, signal?: AbortSignal, deadline=Infinity): Promise<ArchiveInventory> {
 const output=await invoke(bytes,['inspect'],ARCHIVE_LIMITS.metadataBytes,signal,deadline);
 const entries:ArchiveEntry[]=[];let format:ArchiveInventory['format']|undefined;
 for(const line of output.toString('utf8').trim().split('\n').filter(Boolean)){
  const value=JSON.parse(line) as {ordinal:number;nameHex:string;type:ArchiveEntry['type'];size:number;encrypted:boolean;format:number};
  const current=value.format===0x50000?'zip':value.format===0xd0000?'rar4':value.format===0x100000?'rar5':undefined;
  if(!current||format&&format!==current||value.ordinal!==entries.length||!/^(?:[a-f0-9]{2})+$/.test(value.nameHex)||!['file','directory','hardlink','symlink','special'].includes(value.type))throw new Error('Archive backend returned invalid inventory.');
  format=current;entries.push({ordinal:value.ordinal,normalizedDisplayName:new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(value.nameHex,'hex')),type:value.type,size:value.size===-1?null:value.size,encrypted:value.encrypted,status:'unsupported'});
 }
 if(!format)throw new Error('Archive is empty or its format is unavailable.');
 return {archiveSha256:digest(bytes),format,entries:applyArchivePolicy(entries)};
}
export async function readArchiveMembers(bytes:Buffer,inventory:ArchiveInventory,signal?:AbortSignal,deadline=Infinity):Promise<Map<number,Buffer>>{
 if(digest(bytes)!==inventory.archiveSha256)throw new Error('Archive identity changed.');
 const approved=inventory.entries.filter(e=>e.status==='readable').map(e=>e.ordinal);if(!approved.length)return new Map();
 const output=await invoke(bytes,['read',approved.join(',')],ARCHIVE_LIMITS.selectedBytes+ARCHIVE_LIMITS.entries*256,signal,deadline);
 const members=new Map<number,Buffer>();let offset=0;let total=0;let current=0;let chunks:Buffer[]=[];let size=0;
 while(offset<output.length){
  if(output.length-offset<8)throw new Error('Archive stream is truncated.');const ordinal=output.readUInt32BE(offset);const length=output.readUInt32BE(offset+4);offset+=8;
  if(ordinal!==approved[current]||length>65536||offset+length>output.length)throw new Error('Archive stream identity/frame is invalid.');
  if(!length){if(inventory.entries[ordinal].size!==size)throw new Error('Archive member size changed.');members.set(ordinal,Buffer.concat(chunks,size));chunks=[];size=0;current++;continue;}
  size+=length;total+=length;if(size>ARCHIVE_LIMITS.memberBytes||total>ARCHIVE_LIMITS.selectedBytes)throw new Error('Archive streamed byte limit exceeded.');chunks.push(output.subarray(offset,offset+length));offset+=length;
 }
 if(current!==approved.length)throw new Error('Archive stream is incomplete.');return members;
}
