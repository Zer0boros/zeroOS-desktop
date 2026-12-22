import {constants} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

const LIMIT=8192;
const identity=(s:Awaited<ReturnType<typeof fs.lstat>>)=>[s.dev,s.ino,s.mode,s.nlink,s.uid,s.size,s.mtimeMs,s.ctimeMs].join(':');
/** Called only inside Backup's root/capture ownership. No configuration writer. */
export async function captureBackupConfiguration(file:string,expectedRoot:string,layoutVersion:number,home:string){
 const parent=path.dirname(file);
 const custody=async()=>{
  const directory=await fs.lstat(parent),stat=await fs.lstat(file);
  if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid?.()||(directory.mode&0o022)!==0||await fs.realpath(parent)!==parent
    ||!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.uid!==process.getuid?.()||(stat.mode&0o022)!==0||stat.size>LIMIT)throw Error('Selected configuration custody is unsafe.');
  return stat;
 };
 try{
  const before=await custody(),handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  let bytes:Buffer;
  try{
   if(identity(await handle.stat())!==identity(before))throw Error('Selected configuration changed before capture.');
   const buffer=Buffer.alloc(LIMIT+1);const {bytesRead}=await handle.read(buffer,0,buffer.length,0);bytes=buffer.subarray(0,bytesRead);
   if(bytesRead!==before.size||bytesRead>LIMIT||identity(await handle.stat())!==identity(before))throw Error('Selected configuration changed during capture.');
  }finally{await handle.close();}
  const parsed=JSON.parse(bytes.toString('utf8'));
  const declared=parsed?.dataRoot;
  const selected=typeof declared==='string'?(declared==='~'?home:declared.startsWith('~/')?path.join(home,declared.slice(2)):declared):'';
  if(!path.isAbsolute(selected)||await fs.realpath(selected)!==expectedRoot||(parsed.layoutVersion??1)!==layoutVersion)throw Error('Selected configuration differs from the admitted root.');
  const assertCurrent=async()=>{
   if(identity(await custody())!==identity(before))throw Error('Selected configuration changed during Backup capture.');
   const next=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
   try{const buffer=Buffer.alloc(LIMIT+1),read=await next.read(buffer,0,buffer.length,0);if(identity(await next.stat())!==identity(before)||!buffer.subarray(0,read.bytesRead).equals(bytes))throw Error('Selected configuration changed during Backup capture.');}finally{await next.close();}
  };
  await assertCurrent();
  return {bytes,assertCurrent};
 }catch(error){throw Error(`Backup configuration capture refused: ${error instanceof Error?error.message:'unavailable'}`);}
}

/** 69191: the Runtime settings file (`runtime-preferences.json`) sits next to config.json and is captured with it,
 *  under the same custody, only for a configuration Backup. A missing file is normal (defaults, or a build that never
 *  saved one) and returns undefined. Its contents are not interpreted here: every reader goes through
 *  runtimePreferences.ts, which applies the adaptive/manual migration and ignores a saved `parallelReplies` key. */
export const RUNTIME_PREFERENCES_FILE='runtime-preferences.json';
const PREFERENCES_LIMIT=4096;
export async function captureBackupRuntimePreferences(file:string){
 const parent=path.dirname(file);
 const custody=async()=>{
  const directory=await fs.lstat(parent),stat=await fs.lstat(file);
  if(!directory.isDirectory()||directory.isSymbolicLink()||directory.uid!==process.getuid?.()||(directory.mode&0o022)!==0||await fs.realpath(parent)!==parent
    ||!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||stat.uid!==process.getuid?.()||(stat.mode&0o022)!==0||stat.size>PREFERENCES_LIMIT)throw Error('Runtime settings custody is unsafe.');
  return stat;
 };
 try{
  if(!await fs.lstat(file).then(()=>true,(error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return false;throw error;}))return undefined;
  const before=await custody(),handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW);
  let bytes:Buffer;
  try{
   if(identity(await handle.stat())!==identity(before))throw Error('Runtime settings changed before capture.');
   const buffer=Buffer.alloc(PREFERENCES_LIMIT+1);const {bytesRead}=await handle.read(buffer,0,buffer.length,0);bytes=buffer.subarray(0,bytesRead);
   if(bytesRead!==before.size||identity(await handle.stat())!==identity(before))throw Error('Runtime settings changed during capture.');
  }finally{await handle.close();}
  const assertCurrent=async()=>{if(identity(await custody())!==identity(before))throw Error('Runtime settings changed during Backup capture.');};
  return {bytes,assertCurrent};
 }catch(error){throw Error(`Backup runtime settings capture refused: ${error instanceof Error?error.message:'unavailable'}`);}
}
