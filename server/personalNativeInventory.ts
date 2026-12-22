import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {P3ArtifactUnavailable} from './p3NativePeer.js';

export function readPersonalFile(file:string,max:number):Buffer{
 let before:fs.Stats;try{before=fs.lstatSync(file);}catch{throw new P3ArtifactUnavailable();}
 if(!before.isFile()||before.isSymbolicLink()||before.nlink!==1||before.uid!==process.getuid?.()||(before.mode&0o022)!==0||before.size<1||before.size>max||fs.realpathSync(file)!==file)throw new P3ArtifactUnavailable();
 let fd:number;try{fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);}catch{throw new P3ArtifactUnavailable();}
 try{const opened=fs.fstatSync(fd);if(opened.dev!==before.dev||opened.ino!==before.ino)throw new P3ArtifactUnavailable();const raw=fs.readFileSync(fd),after=fs.fstatSync(fd),current=fs.lstatSync(file);
 if(current.dev!==before.dev||current.ino!==before.ino||after.size!==before.size||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs||raw.length!==before.size)throw new P3ArtifactUnavailable();return raw;
 }catch{throw new P3ArtifactUnavailable();}finally{fs.closeSync(fd);}
}

const nativeNames=['p3-peer-query','zeroos-p3','zeroos-p3-setup','zeroos-p3-enroll','personal-caddy'] as const;
type NativeName=typeof nativeNames[number];

export function personalNativePins(release:string,approved:string|undefined):Record<NativeName,string>{
  if(!approved || !/^[a-f0-9]{64}$/.test(approved) || !path.isAbsolute(release) || path.normalize(release)!==release)
    throw new P3ArtifactUnavailable();
  const raw=readPersonalFile(release+'.inventory.json',16*1024*1024);
  if(createHash('sha256').update(raw).digest('hex')!==approved)throw new P3ArtifactUnavailable();
  const proof=JSON.parse(raw.toString('utf8'));
  if(proof?.schema!==1 || !Array.isArray(proof.files))throw new P3ArtifactUnavailable();
  const pins:Partial<Record<NativeName,string>>={};
  for(const row of proof.files){
    if(typeof row?.path!=='string')throw new P3ArtifactUnavailable();
    const name=nativeNames.find(n=>row.path==='.zeroos-runtime/'+n);
    if(!name)continue;
    if(name in pins || row.type!=='file' || row.mode!==0o700 || !Number.isSafeInteger(row.bytes)
        || row.bytes<=0 || row.bytes>256*1024*1024 || typeof row.sha256!=='string' || !/^[a-f0-9]{64}$/.test(row.sha256))
      throw new P3ArtifactUnavailable();
    pins[name]=row.sha256;
  }
  if(Object.keys(pins).length!==nativeNames.length)throw new P3ArtifactUnavailable();
  return pins as Record<NativeName,string>;
}
