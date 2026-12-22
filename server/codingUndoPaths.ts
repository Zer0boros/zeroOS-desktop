import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {CodingCandidate} from './codingCandidate.js';

// Indexed by the bound candidate, so the record cannot introduce a path.
export type VerifiedUndoPaths = {
  protectedDepths: ReadonlyMap<string,number>;
  fileModes: Map<string,number>;
  appliedFileModes: Map<string,number>;
  identities: ReadonlyMap<string,string>;
};
export type AppliedPaths = {version:1|2; pins:string[]};
const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url');
const changed = () => new Error('The folder changed since Apply.');
export function validAppliedPaths(value:unknown, count:number): value is AppliedPaths {
  const v=value as AppliedPaths;
  if(!v || Object.keys(v).length!==2 || !Array.isArray(v.pins) || v.pins.length!==count) return false;
  if(v.version===1) return v.pins.every(pin=>typeof pin==='string' && /^\d{1,5}:[\w-]{43}$/.test(pin));
  return v.version===2 && v.pins.every(pin=>typeof pin==='string' && /^[0-9a-z]{3}(?:[0-7]{3}|---):[\w-]{43}$/.test(pin));
}

// Three base-36 digits for depth, three octal digits for mode (--- for additions).
// With the separator and full SHA-256 this uses 50 characters, 60 bytes in the sidecar.
function pinFor(name:string,depth:number,before:number|undefined,chain:string[],after:number|undefined) {
  if(!Number.isInteger(depth) || depth<1 || depth>=36**3) throw changed();
  const prefix=depth.toString(36).padStart(3,'0')+(before===undefined?'---':before.toString(8).padStart(3,'0'));
  return prefix+':'+hash([name,prefix,chain,after]);
}

function checkMode(image:CodingCandidate['entries'][number]['before'],mode:number|undefined) {
  if(image===null ? mode!==undefined : mode===undefined || !Number.isInteger(mode) || mode<0 || mode>0o777
    || Boolean(mode&0o111)!==(image.mode==='100755')) throw changed();
}

async function route(root:string, relative:string) {
  const chain:string[]=[];
  let location=root, mode:number|undefined;
  for(const part of ['', ...relative.split('/')]) {
    location=path.join(location,part);
    let stat;
    try { stat=await fs.lstat(location,{bigint:true}); }
    catch(error) { if((error as NodeJS.ErrnoException).code==='ENOENT') break; throw error; }
    if(stat.isSymbolicLink() || !(stat.isDirectory() || stat.isFile())) throw changed();
    chain.push([stat.dev,stat.ino,stat.isDirectory()?'d':'f'].join('/'));
    if(stat.isFile()) {
      if(location===path.join(root,relative)) mode=Number(stat.mode & 0o7777n);
      break;
    }
  }
  if(!chain[0]?.endsWith('/d')) throw changed();
  return {chain,mode};
}

export async function beforeApplyPaths(root:string, candidate:CodingCandidate) {
  const depths=Object.assign([] as number[],{fileModes:new Map<string,number>()});
  for(const entry of candidate.entries) {
    const {chain,mode}=await route(root,entry.path);
    checkMode(entry.before,mode);
    if(mode!==undefined) depths.fileModes.set(entry.path,mode);
    depths.push(Math.min(entry.path.split('/').length,chain.filter(v=>v.endsWith('/d')).length));
  }
  return depths;
}

export async function captureAppliedPaths(root:string, candidate:CodingCandidate, depths:Awaited<ReturnType<typeof beforeApplyPaths>>, writes?:import('./codingCandidate.js').ApplyWrites):Promise<AppliedPaths> {
  const pins:string[]=[];
  for(const [index,entry] of candidate.entries.entries()) {
    const {chain,mode}=await route(root,entry.path);
    if(writes) {
      const parts=entry.path.split('/');
      if(!writes.completed.has(entry.path)||writes.appliedFileModes.get(entry.path)!==mode||
        chain.some((id,i)=>writes.identities.get(parts.slice(0,i).join('/'))!==id)) throw changed();
    }
    const depth=depths[index];
    const before=depths.fileModes.get(entry.path);
    checkMode(entry.before,before);
    checkMode(entry.after,mode);
    pins.push(pinFor(entry.path,depth,before,chain,mode));
  }
  return {version:2,pins};
}

export async function verifyAppliedPaths(root:string, candidate:CodingCandidate, proof:AppliedPaths|undefined, remaining:string[]) {
  if(!validAppliedPaths(proof,candidate.entries.length) || proof.version!==2) throw changed();
  const fileModes=new Map<string,number>(), appliedFileModes=new Map<string,number>();
  const identities = new Map<string,string>();
  const protectedDepths = new Map<string,number>();
  const todo=new Set(remaining), allowed=new Set<string>(), created=new Set<string>();
  for(const [index,entry] of candidate.entries.entries()) {
    const parts=entry.path.split('/');
    for(let i=1;i<=parts.length;i++) allowed.add(parts.slice(0,i).join('/'));
    if(!todo.has(entry.path)) continue;
    const pin=proof.pins[index], depth=parseInt(pin.slice(0,3),36);
    const before=pin.slice(3,6)==='---'?undefined:parseInt(pin.slice(3,6),8);
    checkMode(entry.before,before);
    const {chain,mode}=await route(root,entry.path);
    checkMode(entry.after,mode);
    if(depth>parts.length || pin!==pinFor(entry.path,depth,before,chain,mode)) throw changed();
    if(before!==undefined) fileModes.set(entry.path,before);
    if(mode!==undefined) appliedFileModes.set(entry.path,mode);
    for(const [i,identity] of chain.entries()) {
      const name=parts.slice(0,i).join('/');
      if(identities.has(name) && identities.get(name)!==identity) throw changed();
      identities.set(name,identity);
    }
    protectedDepths.set(entry.path,depth-1);
    for(let i=depth;i<parts.length && chain[i]?.endsWith('/d');i++) created.add(parts.slice(0,i).join('/'));
  }
  for(const directory of created) {
    for(const name of await fs.readdir(path.join(root,directory))) {
      if(!allowed.has(directory+'/'+name)) throw changed();
    }
  }
  return {protectedDepths,identities,fileModes,appliedFileModes};
}
