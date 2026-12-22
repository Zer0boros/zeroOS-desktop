/** SSE #2: startup replay of a stranded registered-provisioning marker (registeredProvisioning.ts publish/finish).
 *
 * Publication order (each step durable before the next): marker (wx+fsync) -> personal/<partition>/ and its seed records
 * -> content-layout.json (+1 partition) -> identity/store.json (next) -> marker unlinked. So at rest:
 *   identity == previousIdentitySha256  -> ROLL BACK: descriptor back to the exact previous bytes (proved by
 *       previousDescriptorSha256), the partition folder and any descriptor temporaries MOVED to
 *       .zeroos-quarantine/provision-<operationId>/ (never deleted), marker unlinked.
 *   identity == nextIdentitySha256      -> COMPLETE: descriptor and seed records verified exactly, marker unlinked.
 *   anything else, or any hash/shape mismatch -> refuse; nothing is changed (all checks precede the first effect).
 * Every effect is idempotent and fsynced, and the marker is removed last, so a crash at any point replays to the same end.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {durableWriteChecked} from './lifecycleStoreIO.js';
import {REGISTERED_PROFILE,isPartitionId,isRegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';

export const PROVISION_MARKER='.zeroos-layout-incomplete.json';
export const PROVISION_MARKER_KIND='zeroos-registered-provision';
export const QUARANTINE_DIR='.zeroos-quarantine';
export class ProvisionReplayRefusal extends Error{constructor(readonly reason:'marker-invalid'|'partition-owned'|'identity-mismatch'|'descriptor-mismatch'|'records-mismatch'|'unsafe-entry'|'marker-changed'|'quarantine-conflict'){super(`Registered provisioning replay refused (${reason}).`);this.name='ProvisionReplayRefusal';}}
type Marker={version:2;kind:typeof PROVISION_MARKER_KIND;operationId:string;storeId:string;principal:string;partitionId:string;previousIdentitySha256:string;nextIdentitySha256:string;previousDescriptorSha256:string};
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const encode=(value:unknown)=>JSON.stringify(value,null,2)+'\n';
const hex64=(v:unknown)=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
async function entry(p:string){try{return await fs.lstat(p);}catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}}
async function syncDir(p:string){const h=await fs.open(p,'r');try{await h.sync();}finally{await h.close();}}
async function plainFile(p:string){const s=await entry(p);if(!s||!s.isFile()||s.isSymbolicLink()||s.nlink!==1)throw new ProvisionReplayRefusal('unsafe-entry');return fs.readFile(p,'utf8');}
function parseMarker(raw:string):Marker|'other'{
  let m:unknown;try{m=JSON.parse(raw);}catch{throw new ProvisionReplayRefusal('marker-invalid');}
  const v=m as Partial<Marker>|null;if(!v||typeof v!=='object'||v.kind!==PROVISION_MARKER_KIND)return 'other';
  const keys=['version','kind','operationId','storeId','principal','partitionId','previousIdentitySha256','nextIdentitySha256','previousDescriptorSha256'];
  if(Object.keys(v).length!==keys.length||keys.some(k=>!Object.hasOwn(v,k))||v.version!==2||typeof v.operationId!=='string'||!/^[A-Za-z0-9-]{1,64}$/.test(v.operationId)||typeof v.storeId!=='string'||!isRegisteredPrincipal(v.principal)||!isPartitionId(v.partitionId)||!hex64(v.previousIdentitySha256)||!hex64(v.nextIdentitySha256)||!hex64(v.previousDescriptorSha256))throw new ProvisionReplayRefusal('marker-invalid');
  return v as Marker;
}
/** The exact seed records publish() writes for this marker (registeredProvisioning.ts records map). */
function seedRecords(m:Marker){return new Map<string,string>([
  ['partition.json',encode({version:2,kind:'zeroos-content-partition',principal:m.principal,storeId:m.storeId,partitionId:m.partitionId})],
  ['conversations/user.json',encode({schemaVersion:1,revision:0,access:'user',currentId:'',conversations:[],savedAt:1})],
  ['projects/index.json',encode({schemaVersion:4,revision:0,projects:[],savedAt:1})],
]);}
/** publish() wrote encode({...previous,version:2,revision:previous.revision+1,partitions:[...previous.partitions,ours]}). Recover
 *  the previous bytes and prove them against previousDescriptorSha256 (previous.version was 1 or 2). */
function previousDescriptor(current:string,m:Marker):string|null{
  let d:{version?:unknown;revision?:unknown;partitions?:unknown};try{d=JSON.parse(current);}catch{return null;}
  if(!d||!Array.isArray(d.partitions)||typeof d.revision!=='number'||d.version!==2)return null;
  const last=d.partitions.at(-1);
  if(encode(last)!==encode({principal:m.principal,relativePath:'personal/'+m.partitionId,partitionId:m.partitionId,profile:REGISTERED_PROFILE}))return null;
  for(const version of [2,1]){const bytes=encode({...d,version,revision:d.revision-1,partitions:d.partitions.slice(0,-1)});if(sha(bytes)===m.previousDescriptorSha256)return bytes;}
  return null;
}
async function directory(p:string,optional=false){const s=await entry(p);if(!s&&optional)return;if(!s||!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(p)!==p||s.uid!==process.getuid?.())throw new ProvisionReplayRefusal('unsafe-entry');}
async function checkQuarantine(root:string,m:Marker,moves:ReadonlyArray<{source:string;name:string}>){
  const base=path.join(root,QUARANTINE_DIR),target=path.join(base,`provision-${m.operationId}`);
  await directory(base,true);await directory(target,true);
  for(const {source,name}of moves)if(await entry(source)&&await entry(path.join(target,name)))throw new ProvisionReplayRefusal('quarantine-conflict');
}
async function moveIntoQuarantine(root:string,m:Marker,source:string,name:string){
  const base=path.join(root,QUARANTINE_DIR),target=path.join(base,`provision-${m.operationId}`),destination=path.join(target,name);
  const [from,to]=await Promise.all([entry(source),entry(destination)]);
  if(!from)return; // already moved by an earlier replay
  if(to)throw new ProvisionReplayRefusal('quarantine-conflict');
  await fs.mkdir(base,{recursive:true,mode:0o700});await fs.mkdir(target,{recursive:true,mode:0o700});await syncDir(root);await syncDir(base);
  await fs.rename(source,destination);await syncDir(target);await syncDir(path.dirname(source));
}

export async function replayProvisionMarker(root:string):Promise<'none'|'other'|'rolled-back'|'completed'>{
  await directory(root);
  const markerFile=path.join(root,PROVISION_MARKER),stat=await entry(markerFile);
  if(!stat)return 'none';
  if(!stat.isFile()||stat.isSymbolicLink()||stat.uid!==process.getuid?.())throw new ProvisionReplayRefusal('unsafe-entry');
  const raw=await fs.readFile(markerFile,'utf8'),m=parseMarker(raw);if(m==='other')return 'other';
  await directory(path.join(root,'identity'));await directory(path.join(root,'personal'));
  const identity=await plainFile(path.join(root,'identity','store.json')),descriptorFile=path.join(root,'content-layout.json'),descriptor=await plainFile(descriptorFile);
  let store:{storeId?:unknown;accounts?:Array<{id?:unknown;partitionId?:unknown}>};try{store=JSON.parse(identity);}catch{throw new ProvisionReplayRefusal('identity-mismatch');}
  if(store.storeId!==m.storeId)throw new ProvisionReplayRefusal('identity-mismatch');
  const ours=(store.accounts??[]).some(a=>a.id===m.principal&&a.partitionId===m.partitionId);
  // Audit A3: the partition (and principal) this marker names must belong to no other identity account or descriptor
  // entry. Rollback quarantines personal/<partitionId>; completion keeps it. Either way an owned id is refused untouched.
  const others=(store.accounts??[]).filter(a=>!(a.id===m.principal&&a.partitionId===m.partitionId));
  if(others.some(a=>a.partitionId===m.partitionId||a.id===m.principal))throw new ProvisionReplayRefusal('partition-owned');
  const descriptorPartitions=(text:string)=>{try{const d=JSON.parse(text) as {partitions?:Array<{principal?:unknown;partitionId?:unknown;relativePath?:unknown}>};return Array.isArray(d.partitions)?d.partitions:null;}catch{return null;}};
  const ownedIn=(text:string)=>{const parts=descriptorPartitions(text);if(parts===null)throw new ProvisionReplayRefusal('descriptor-mismatch');return parts.some(p=>p.partitionId===m.partitionId||p.principal===m.principal||p.relativePath==='personal/'+m.partitionId);};
  const folder=path.join(root,'personal',m.partitionId);
  if(sha(identity)===m.previousIdentitySha256&&!ours){
    // Plan fully before the first effect.
    const restore=sha(descriptor)===m.previousDescriptorSha256?null:previousDescriptor(descriptor,m);
    if(sha(descriptor)!==m.previousDescriptorSha256&&restore===null)throw new ProvisionReplayRefusal('descriptor-mismatch');
    if(ownedIn(restore??descriptor))throw new ProvisionReplayRefusal('partition-owned');
    const f=await entry(folder);if(f&&(!f.isDirectory()||f.isSymbolicLink()))throw new ProvisionReplayRefusal('unsafe-entry');
    const moves=[...(f?[{source:folder,name:m.partitionId}]:[]),...(await fs.readdir(root)).filter(n=>n.startsWith('content-layout.json.tmp-')).map(name=>({source:path.join(root,name),name}))];
    await checkQuarantine(root,m,moves);
    if(await fs.readFile(markerFile,'utf8')!==raw)throw new ProvisionReplayRefusal('marker-changed');
    if(restore!==null)await durableWriteChecked(root,'content-layout.json',restore,descriptor);
    for(const {source,name}of moves)await moveIntoQuarantine(root,m,source,name);
    if(await fs.readFile(markerFile,'utf8')!==raw)throw new ProvisionReplayRefusal('marker-changed');
    await fs.unlink(markerFile);await syncDir(root);return 'rolled-back';
  }
  if(sha(identity)===m.nextIdentitySha256&&ours){
    const restore=previousDescriptor(descriptor,m);if(restore===null)throw new ProvisionReplayRefusal('descriptor-mismatch');
    if(ownedIn(restore))throw new ProvisionReplayRefusal('partition-owned');
    const f=await entry(folder);if(!f||!f.isDirectory()||f.isSymbolicLink())throw new ProvisionReplayRefusal('records-mismatch');
    await directory(path.join(folder,'conversations'));await directory(path.join(folder,'projects'));
    for(const [name,bytes]of seedRecords(m))if(await plainFile(path.join(folder,name)).catch(()=>null)!==bytes)throw new ProvisionReplayRefusal('records-mismatch');
    // Not part of this publication's three seed records: preserve it visibly, never discard it or guess its meaning.
    const moves:Array<{source:string;name:string}>=[];
    for(const [dir,allowed]of [[folder,['partition.json','conversations','projects']],[path.join(folder,'conversations'),['user.json']],[path.join(folder,'projects'),['index.json']]] as const){
      for(const name of await fs.readdir(dir))if(!(allowed as readonly string[]).includes(name)){const source=path.join(dir,name);moves.push({source,name:'unexpected-'+Buffer.from(path.relative(folder,source)).toString('hex')});}
    }
    for(const name of await fs.readdir(root))if(name.startsWith('content-layout.json.tmp-'))moves.push({source:path.join(root,name),name});
    await checkQuarantine(root,m,moves);
    if(await fs.readFile(markerFile,'utf8')!==raw)throw new ProvisionReplayRefusal('marker-changed');
    for(const {source,name}of moves)await moveIntoQuarantine(root,m,source,name);
    await fs.unlink(markerFile);await syncDir(root);return 'completed';
  }
  throw new ProvisionReplayRefusal('identity-mismatch');
}
export function provisionReplayLine(result:'rolled-back'|'completed'|'refused',reason?:string){
  return `[identity] provision-replay at=${new Date().toISOString()} result=${result}${result==='refused'?` reason=${reason??'io'}`:''}`;
}
