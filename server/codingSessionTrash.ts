/**
 * 69202 Coding session Delete: the only file effect is Apple's NSFileManager.trashItem on one folder
 * the deletion module already verified. It runs through the system JavaScript-for-Automation bridge,
 * inline, with the path passed as an argument (never interpolated). No Finder automation, no rename
 * into ~/.Trash, no removal fallback. `locate` resolves the current path of an exact disk identity
 * through a file reference, so a retry can find a moved folder without listing any Trash.
 */
import {execFile} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

export type CodingSessionTrash={
 /** Moves exactly `location` to the Trash and returns where the system put it. Throws on refusal. */
 move(location:string):Promise<string>;
 /** Current path of the item with this exact device and inode, or null when none exists. */
 locate(dev:number,ino:number):Promise<string|null>;
 /** Whether a located path is inside a Trash this adapter recognises. */
 inTrash(location:string):boolean;
};

const OSASCRIPT='/usr/bin/osascript';
// A file reference taken before the move follows the same item into the Trash. `Ref()` out-parameters
// crash osascript on macOS 27 (exit 139, observed 28 Nov 2026), so only the `$()` error form is used.
const MOVE=`function run(argv){ObjC.import('Foundation');const url=$.NSURL.fileURLWithPath(argv[0]);const ref=url.fileReferenceURL;
if(!ref||ref.isNil())return JSON.stringify({ok:false,message:'Item unavailable.'});
const error=$();const ok=$.NSFileManager.defaultManager.trashItemAtURLResultingItemURLError(url,null,error);
if(!ok)return JSON.stringify({ok:false,message:ObjC.unwrap(error.localizedDescription)||'Trash unavailable.'});
const p=ref.filePathURL;return JSON.stringify({ok:true,path:(p&&!p.isNil())?ObjC.unwrap(p.path):null});}`;
const LOCATE=`function run(argv){ObjC.import('Foundation');const ref=$.NSURL.fileURLWithPath(argv[0]).fileReferenceURL;
if(!ref||ref.isNil())return JSON.stringify({path:null});const p=ref.filePathURL;return JSON.stringify({path:(p&&!p.isNil())?ObjC.unwrap(p.path):null});}`;

function script(source:string,argument:string,timeout:number):Promise<Record<string,unknown>>{
 return new Promise((resolve,reject)=>{
  execFile(OSASCRIPT,['-l','JavaScript','-e',source,argument],{timeout,maxBuffer:64*1024,env:{PATH:'/usr/bin:/bin',HOME:os.homedir()}},(error,stdout)=>{
   if(error){reject(new Error('Trash unavailable.'));return;}
   try{const value=JSON.parse(String(stdout).trim());if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('shape');resolve(value as Record<string,unknown>);}
   catch{reject(new Error('Trash result unreadable.'));}
  });
 });
}

export const nativeCodingSessionTrash:CodingSessionTrash={
 async move(location){
  if(!path.isAbsolute(location)||location.includes('\0'))throw new Error('Trash target must be an absolute path.');
  const result=await script(MOVE,location,30_000);
  if(result.ok!==true||typeof result.path!=='string'||!path.isAbsolute(result.path))throw new Error(typeof result.message==='string'?result.message:'Trash unavailable.');
  return result.path;
 },
 async locate(dev,ino){
  if(!Number.isSafeInteger(dev)||!Number.isSafeInteger(ino)||dev<0||ino<=0)return null;
  const result=await script(LOCATE,`/.vol/${dev}/${ino}`,10_000);
  return typeof result.path==='string'&&path.isAbsolute(result.path)?result.path:null;
 },
 inTrash(location){
  const home=os.homedir();
  return location.startsWith(path.join(home,'.Trash')+path.sep)||/^\/Volumes\/[^/]+\/\.Trashes\/\d+\//.test(location);
 },
};
