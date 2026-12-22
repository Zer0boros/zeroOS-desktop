/** Trusted, offline source copier. Never executes package code or preserves links.
 * Approval roots are explicit read scope; digest + stability bind that inventory. */
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const DEPENDENCY_LIMITS=Object.freeze({bytes:1024*1024*1024,entries:100_000});
type Limits={bytes:number;entries:number};
export type DependencyInventory={root:string;digest:string;stabilityDigest:string;bytes:number;entries:number;
  files:{relative:string;mode:number;kind:'dir'|'file';sha256?:string}[]};
export type DependencyApproval={root:string;identity:DependencyInventory;excludeNestedNodeModules?:boolean};
type Options={signal?:AbortSignal;limits?:Limits;excludeGit?:boolean;excludeNestedNodeModules?:boolean};
const within=(root:string,file:string)=>file===root||file.startsWith(root+path.sep);
export function preparationCheckpoint(signal?:AbortSignal) {if(signal?.aborted)throw new Error('Preparation cancelled');}
async function approvedRoots(roots:string[]) {
  for(const root of roots) {
    if(!path.isAbsolute(root)||path.resolve(root)!==root||await fs.realpath(root)!==root||(await fs.lstat(root)).isSymbolicLink())throw new Error('Noncanonical approved root');
    if(!(await fs.stat(root)).isDirectory())throw new Error('Approved source must be a directory');
  }
}
function limits(input:Limits=DEPENDENCY_LIMITS):Limits {
  if(!Number.isSafeInteger(input.bytes)||input.bytes<1||input.bytes>DEPENDENCY_LIMITS.bytes||!Number.isSafeInteger(input.entries)||input.entries<1||input.entries>DEPENDENCY_LIMITS.entries)throw new Error('Unsupported snapshot limit');
  return input;
}
async function inventory(root:string,roots:string[],options:Options,destination?:string,budget={bytes:0,entries:0}):Promise<DependencyInventory> {
  preparationCheckpoint(options.signal);const cap=limits(options.limits);await approvedRoots(roots);
  if(!roots.includes(root))throw new Error('Unapproved source root');
  const hash=createHash('sha256'),stability=createHash('sha256'),files:DependencyInventory['files']=[];
  const beforeBytes=budget.bytes,beforeEntries=budget.entries;
  async function visit(input:string,relative:string,ancestors:Set<string>) {
    preparationCheckpoint(options.signal);
    if(++budget.entries>cap.entries)throw new Error('Dependency entry limit exceeded');
    const link=await fs.lstat(input),resolved=await fs.realpath(input);
    if(!roots.some(r=>within(r,resolved)))throw new Error('Unapproved dependency link target');
    const st=await fs.lstat(resolved),mode=st.mode&0o777;
    if(st.isSymbolicLink()||(!st.isDirectory()&&!st.isFile())||(st.mode&0o7000))throw new Error('Unsupported dependency entry');
    const stamp=(s:typeof st)=>[s.dev,s.ino,s.size,s.mode,s.mtimeMs,s.ctimeMs];
    const linkText=link.isSymbolicLink()?await fs.readlink(input):null;
    stability.update(JSON.stringify([relative,resolved,stamp(link),linkText,stamp(st)]));
    const output=destination?path.join(destination,relative):undefined;
    if(st.isDirectory()) {
      if(ancestors.has(resolved))throw new Error('Dependency link cycle');
      files.push({relative,mode,kind:'dir'});hash.update(JSON.stringify([relative,mode,'dir']));
      if(output)await fs.mkdir(output,{mode:0o700});
      const names=(await fs.readdir(resolved)).sort();const chain=new Set(ancestors).add(resolved);
      for(const name of names) {if(options.excludeGit&&!relative&&name==='.git'||options.excludeNestedNodeModules&&name==='node_modules')continue;await visit(path.join(resolved,name),relative?`${relative}/${name}`:name,chain);}
      if(JSON.stringify(stamp(st))!==JSON.stringify(stamp(await fs.lstat(resolved)))||await fs.realpath(input)!==resolved)throw new Error('Dependency source changed during inventory');
      if(output)await fs.chmod(output,mode);
    } else {
      if((budget.bytes+=st.size)>cap.bytes)throw new Error('Dependency byte limit exceeded');
      const handle=await fs.open(resolved,constants.O_RDONLY|constants.O_NOFOLLOW),content=createHash('sha256');let target:Awaited<ReturnType<typeof fs.open>>|undefined,total=0;
      try {
        if(JSON.stringify(stamp(st))!==JSON.stringify(stamp(await handle.stat())))throw new Error('Dependency source changed before read');
        if(output)target=await fs.open(output,'wx',0o600);
        const buffer=Buffer.alloc(64*1024);
        for(;;){preparationCheckpoint(options.signal);const {bytesRead}=await handle.read(buffer,0,buffer.length,null);if(!bytesRead)break;
          total+=bytesRead;if(total>st.size)throw new Error('Dependency source changed while reading');
          content.update(buffer.subarray(0,bytesRead));if(target)await target.writeFile(buffer.subarray(0,bytesRead));}
        if(total!==st.size||JSON.stringify(stamp(st))!==JSON.stringify(stamp(await handle.stat()))||JSON.stringify(stamp(st))!==JSON.stringify(stamp(await fs.lstat(resolved)))||await fs.realpath(input)!==resolved)throw new Error('Dependency source changed during read');
      } finally {await target?.close();await handle.close();}
      const sha256=content.digest('hex');files.push({relative,mode,kind:'file',sha256});hash.update(JSON.stringify([relative,mode,st.size,sha256]));
      if(output)await fs.chmod(output,mode);
    }
  }
  await visit(root,'',new Set());preparationCheckpoint(options.signal);
  return {root,digest:hash.digest('hex'),stabilityDigest:stability.digest('hex'),bytes:budget.bytes-beforeBytes,entries:budget.entries-beforeEntries,files};
}
export function inspectDependencySource(root:string,roots=[root],options:Options={}) {return inventory(root,roots,options);}
export async function verifyDependencyApprovals(approvals:DependencyApproval[],signal?:AbortSignal) {
  const roots=approvals.map(a=>a.root);if(new Set(roots).size!==roots.length||!roots.length)throw new Error('Invalid approved source closure');
  for(const a of approvals) {
    const current=await inspectDependencySource(a.root,roots,{signal,excludeNestedNodeModules:a.excludeNestedNodeModules});
    if(current.digest!==a.identity.digest||current.stabilityDigest!==a.identity.stabilityDigest||a.identity.root!==a.root)throw new Error('Approved dependency source changed');
  }
}
/** Copies named packages to a new directory; aliases are expanded and count again.
 * A failed preparation may leave only positively owned partial artifacts. */
export async function copyApprovedDependencies(approvals:DependencyApproval[],packages:{name:string;root:string;location?:string}[],destination:string,signal?:AbortSignal,inputLimits?:Limits) {
  preparationCheckpoint(signal);const cap=limits(inputLimits);await verifyDependencyApprovals(approvals,signal);
  const roots=approvals.map(a=>a.root),locations=new Set<string>();
  for(const p of packages) {
    if(!/^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/.test(p.name)||['.','..'].includes(p.name)||locations.has(p.location??`node_modules/${p.name}`)||!roots.includes(p.root))throw new Error('Unapproved or invalid package closure');
    locations.add(p.location??`node_modules/${p.name}`);
  }
  await fs.mkdir(destination,{mode:0o700});const budget={bytes:0,entries:0};
  for(const p of [...packages].sort((a,b)=>(a.location??`node_modules/${a.name}`).split('/').length-(b.location??`node_modules/${b.name}`).split('/').length)) {
    const location=p.location??`node_modules/${p.name}`;
    if(!location.startsWith('node_modules/')||location.includes('..')||location.includes('\\')||location.includes('\0'))throw new Error('Invalid package location');
    const target=path.join(destination,location.slice('node_modules/'.length));
    await fs.mkdir(path.dirname(target),{recursive:true,mode:0o700});
    const approval=approvals.find(a=>a.root===p.root)!;
    await inventory(p.root,roots,{signal,limits:cap,excludeNestedNodeModules:approval.excludeNestedNodeModules},target,budget);
  }
  await verifyDependencyApprovals(approvals,signal);
  return inspectDependencySource(destination,[destination],{signal,limits:cap});
}
/** Inventory-bound source copies omit only root Git metadata, never ignored additions.
 * Caller validates source eligibility: complete-clean primary plus captured/confirmed
 * draft for project checks, or the approved compiler inventory. This copier performs
 * no Git cleanliness assertion itself; its historical export name is retained. */
export async function copyCleanCheckSource(root:string,destination:string,expected:DependencyInventory,signal?:AbortSignal) {
  const before=await inspectDependencySource(root,[root],{signal,excludeGit:true});
  if(before.digest!==expected.digest||before.stabilityDigest!==expected.stabilityDigest)throw new Error('Candidate source changed');
  await inventory(root,[root],{signal,excludeGit:true},destination);
  const after=await inspectDependencySource(root,[root],{signal,excludeGit:true});
  if(before.digest!==after.digest||before.stabilityDigest!==after.stabilityDigest)throw new Error('Candidate source changed during copy');
}
