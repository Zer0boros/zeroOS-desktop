/** Read-only layout authority. No initialization, promotion or account issuance. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,randomUUID} from 'node:crypto';
import {isRegisteredPrincipal,isPartitionId,REGISTERED_LIMITS,type ContentPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {parseIdentityStore} from './identity.js';
const release=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const digest=(b:string|Buffer)=>createHash('sha256').update(b).digest('hex');
const contractBytes=fs.readFileSync(path.join(release,'shared/contracts/contentLayout.json'));
if(digest(contractBytes)!=='f870f17168a09468591f758bf12173360b553167163b72218b4fdc9dfc974458')throw Error('Content reader contract changed.');
export const contentLayoutContract=Object.freeze(JSON.parse(contractBytes.toString()) as {version:9;inventoryVersion:10;personalConversationBytes:number;lazyLocalStores:string[];profile:string;requiredStores:string[];optionalLocalStores:string[];requiredLocalStores:string[];readerFiles:string[]});
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
function directory(p:string){const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||fs.realpathSync(p)!==p)throw Error('Unsafe content directory.');return `${s.dev}:${s.ino}`;}
function regular(file:string,limit=8*1024*1024) {
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try {
  const before=fs.fstatSync(fd);
  if(!before.isFile()||before.nlink!==1||before.size>limit)throw Error('Unsafe content record.');
  const bytes=Buffer.alloc(before.size);
  let offset=0;
  while(offset<bytes.length){
   const count=fs.readSync(fd,bytes,offset,bytes.length-offset,offset);
   if(!count)throw Error('Content record changed.');
   offset+=count;
  }
  const after=fs.fstatSync(fd),named=fs.lstatSync(file);
  if(before.dev!==named.dev||before.ino!==named.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs)throw Error('Content record changed.');
  return {bytes,stamp:`${before.dev}:${before.ino}:${digest(bytes)}`};
 } finally {fs.closeSync(fd);}
}
export type LayoutPartition=Readonly<{principal:Exclude<ContentPrincipal,'studio'>;relativePath:string;partitionId:string;profile:string}>;
export type RootLayoutCapability=Readonly<{layoutVersion:1|2;descriptorVersion?:1|2;root:string;storeId?:string;epoch?:number;partitions?:readonly LayoutPartition[];descriptorDigest?:string;check():void}>;
const capabilities=new WeakSet<object>();
function issue(value:RootLayoutCapability){const capability=Object.freeze(value);capabilities.add(capability);return capability;}
function requireCapability(value:RootLayoutCapability){if(!capabilities.has(value))throw Error('Unissued content capability.');}
export function readContentLayout(root:string,expected?:number):RootLayoutCapability{
 const rootStamp=directory(root);const metaFile=path.join(root,'.zeroos-root.json');
 const metaRecord=regular(metaFile,4096),meta=JSON.parse(metaRecord.bytes.toString());
 if(!meta||meta.product!=='zeroOS'||![1,2].includes(meta.layoutVersion)||typeof meta.createdAt!=='string'||!Number.isFinite(Date.parse(meta.createdAt))||expected!==undefined&&meta.layoutVersion!==expected)throw Error('Content layout mismatch.');
 if(fs.lstatSync(path.join(root,'.zeroos-layout-incomplete.json'),{throwIfNoEntry:false})||fs.lstatSync(path.join(root,'.zeroos-relocation-incomplete.json'),{throwIfNoEntry:false}))throw Error('Content transition incomplete.');
 if(meta.layoutVersion===1){
  if(['content-layout.json','personal','CONTENT-INVENTORY.json'].some(name=>fs.lstatSync(path.join(root,name),{throwIfNoEntry:false})))throw Error('Forward content under legacy layout.');
  return issue({root,layoutVersion:1,check(){if(directory(root)!==rootStamp||regular(metaFile,4096).stamp!==metaRecord.stamp)throw Error('Content layout changed.');readContentLayout(root,1);}});
 }
 const marker=regular(path.join(root,'.zeroos-root'),1);if(marker.bytes.length)throw Error('Invalid root marker.');
 const descriptorFile=path.join(root,'content-layout.json'),d=regular(descriptorFile,REGISTERED_LIMITS.descriptorBytes),v=JSON.parse(d.bytes.toString());
 const registered=v?.version===2;
 if(!exact(v,['version','kind','layoutVersion','storeId','revision','partitions'])||![1,2].includes(v.version as number)||v.kind!=='zeroos-content-layout'||v.layoutVersion!==2||!Number.isSafeInteger(v.revision)||(v.revision as number)<1||!registered&&v.revision!==1||!Array.isArray(v.partitions)||(registered?v.partitions.length>=REGISTERED_LIMITS.accounts:v.partitions.length!==0))throw Error('Invalid content descriptor.');
 const identityDir=path.join(root,'identity'),identityStamp=directory(identityDir),store=parseIdentityStore(regular(path.join(identityDir,'store.json'),REGISTERED_LIMITS.identityBytes).bytes.toString());
 if(v.storeId!==store.storeId||registered!==(store.management!==undefined)||registered&&v.partitions.length!==store.accounts.filter(a=>isRegisteredPrincipal(a.id)).length)throw Error('Content registry correspondence differs.');
 const parent=path.join(root,'personal'),parentStamp=directory(parent),principals=new Set<string>(),partitions=new Set<string>(),paths=new Set<string>();
 const stamps:Array<{root:string;directory:string;manifest:string}>=[],accounts=new Map(store.accounts.map(a=>[a.id,a]));
 const declared=v.partitions.map((p:unknown):LayoutPartition=>{
  if(!exact(p,['principal','relativePath','partitionId','profile'])||p.profile!==contentLayoutContract.profile||!uuid(p.partitionId))throw Error('Unknown content profile.');
  if(!registered||!isRegisteredPrincipal(p.principal)||!isPartitionId(p.partitionId)||p.relativePath!=='personal/'+p.partitionId)throw Error('Unknown content binding.');
  if(principals.has(p.principal as string)||partitions.has(p.partitionId)||paths.has(p.relativePath as string))throw Error('Duplicate content binding.');
  principals.add(p.principal as string);partitions.add(p.partitionId);paths.add(p.relativePath as string);
  const account=accounts.get(p.principal as ContentPrincipal);if(!account||!('partitionId' in account)||account.partitionId!==p.partitionId)throw Error('Content account binding differs.');
  const partitionRoot=path.join(root,p.relativePath as string),partitionStamp=directory(partitionRoot),manifest=regular(path.join(partitionRoot,'partition.json'),4096),m=JSON.parse(manifest.bytes.toString());
  if(!exact(m,['version','kind','principal','storeId','partitionId'])||m.version!==2||m.kind!=='zeroos-content-partition'||m.principal!==p.principal||m.partitionId!==p.partitionId||m.storeId!==store.storeId)throw Error('Content Identity correspondence differs.');
  stamps.push({root:partitionRoot,directory:partitionStamp,manifest:manifest.stamp});return Object.freeze({...p}) as LayoutPartition;
 });
 if(fs.readdirSync(parent).length!==declared.length||fs.readdirSync(parent).some(n=>!paths.has('personal/'+n)))throw Error('Undeclared Personal partition.');
 const check=()=>{const fresh=readContentLayout(root,2);if(directory(root)!==rootStamp||regular(metaFile,4096).stamp!==metaRecord.stamp||regular(descriptorFile,REGISTERED_LIMITS.descriptorBytes).stamp!==d.stamp||directory(parent)!==parentStamp||directory(identityDir)!==identityStamp||fresh.storeId!==store.storeId||fresh.epoch!==store.epoch||stamps.some(p=>directory(p.root)!==p.directory||regular(path.join(p.root,'partition.json'),4096).stamp!==p.manifest))throw Error('Content capability changed.');};
 return issue({root,layoutVersion:2,descriptorVersion:registered?2:1,storeId:store.storeId,epoch:store.epoch,partitions:Object.freeze(declared),descriptorDigest:digest(d.bytes),check});
}
/** Computed by this reader, never read from untrusted capability metadata. */
export function contentReaderFingerprint(){return digest(JSON.stringify(contentLayoutContract.readerFiles.map(name=>[name,digest(regular(path.join(release,name),16*1024*1024).bytes)])));}
/** Maintenance uses only issued, currently verified partition metadata, never caller paths. */
export function checkedLayoutPartitions(layout:RootLayoutCapability){requireCapability(layout);layout.check();return layout.partitions??[];}
export async function inspectPersonalStores(layout:RootLayoutCapability,allowStages=false,inventoryVersion:number=contentLayoutContract.inventoryVersion){
 requireCapability(layout);if(layout.layoutVersion!==2)return null;
 const results=[],checked:Array<{file:string;stamp:string;limit?:number}>=[];layout.check();
 const {inspectPersonalLibrary}=await import('./personalLibrary.js');
 const {parsePersonalMemoryStore}=await import('./personalMemory.js');
 const {parsePersonalBioVaultStore}=await import('./personalBioVault.js');
 const {parsePersonalImagineStore,readPersonalImagineMedia,validatePersonalImageReferences}=await import('./personalImagine.js');
 const {inspectMedia,readMediaPayload}=await import('./personalMediaFiles.js');
 const {PERSONAL_IMAGINE_LIMITS}=await import('../shared/contracts/personalImagine.js');
 const {checkPersonalJsonStage}=await import('./personalJsonFile.js');
 const libraries:Array<{root:string;initial:Awaited<ReturnType<typeof inspectPersonalLibrary>>}>=[];
 for(const part of layout.partitions!){
  const root=path.join(layout.root,part.relativePath),allowed=new Set(['partition.json','conversations','projects','library','memory.json','biovault.json','imagine.json']);
  const namespaces=['library-items-v1','imagine-items-v1'] as const;
  if(inventoryVersion>=10)for(const name of namespaces)allowed.add(name);
  if(fs.readdirSync(root).some(n=>!allowed.has(n) && !(allowStages && checkPersonalJsonStage(root,n))))throw Error('Unknown Personal content.');
  for(const [dir,file] of [['conversations','user.json'],['projects','index.json']]){directory(path.join(root,dir));if(fs.readdirSync(path.join(root,dir)).some(n=>n!==file))throw Error('Unsettled or unsupported Personal files.');}
  const records=contentLayoutContract.requiredStores.map(name=>{
   const file=path.join(root,name),limit=name==='conversations/user.json'&&inventoryVersion>=8?contentLayoutContract.personalConversationBytes:undefined;
   const {bytes,stamp}=regular(file,limit);checked.push({file,stamp,limit});
   return {path:name,sha256:digest(bytes),value:JSON.parse(bytes.toString())};
  });
  const {validatePersonalWorkspace}=await import('./conversations.js');const {parseProjectsStore}=await import('./projects.js');
  const workspace=validatePersonalWorkspace(records[0].value),projects=parseProjectsStore(records[1].value);
  if(workspace.schemaVersion===9&&inventoryVersion<9)throw Error('Personal Imagine conversations require inventory 9.');
  if(projects.schemaVersion!==4||projects.projects.some(p=>p.state!=='active'||p.sourceLinks?.length||p.primarySourceId||p.files||p.memory||p.agents||p.tasks))throw Error('Unsupported Personal Project store.');
  for(const c of workspace.conversations){if(c.projectId&&!projects.projects.some(p=>p.id===c.projectId))throw Error('Personal reference differs.');}
  const library=await inspectPersonalLibrary(root,allowStages); libraries.push({root,initial:library});
  const documents=library.rows.map(r=>({path:'library/'+r.info.id+'.json',state:'present' as const,sha256:r.sha256,schemaVersion:1,revision:1}));
  const privateRecords=[];let imageStore:ReturnType<typeof parsePersonalImagineStore>|undefined;
  for(const [name,parser,limit] of [['memory.json',parsePersonalMemoryStore,1024*1024],['biovault.json',parsePersonalBioVaultStore,1024*1024],['imagine.json',parsePersonalImagineStore,PERSONAL_IMAGINE_LIMITS.storeBytes]] as const){
   const file=path.join(root,name);
   if(!fs.lstatSync(file,{throwIfNoEntry:false}))continue;
   const record=regular(file,limit);
   const store=parser(JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(record.bytes)));
   if(name==='imagine.json'){
    imageStore=store as ReturnType<typeof parsePersonalImagineStore>;
    if(imageStore.schemaVersion===2&&inventoryVersion<9)throw Error('Bound Personal images require inventory 9.');
   }
   privateRecords.push({path:name,state:'present' as const,sha256:digest(record.bytes),schemaVersion:name==='imagine.json'?imageStore!.schemaVersion:1,revision:store.revision});
   checked.push({file,stamp:record.stamp,limit});
  }
  const forwardRows=[];
  for(const name of namespaces){
   if(!fs.lstatSync(path.join(root,name),{throwIfNoEntry:false}))continue;
   const kind=name==='library-items-v1'?'library':'imagine';
   for(const row of inspectMedia(root,kind)){
    if(row.record.state==='deleting')throw Error('Unsettled Personal media deletion.');
    if(row.record.state==='live')readMediaPayload(row);
    const relative=name+'/'+row.record.id+'/record.json',file=path.join(root,relative),read=regular(file,64*1024);
    if(digest(read.bytes)!==row.recordSha256)throw Error('Personal media metadata changed.');
    checked.push({file,stamp:read.stamp,limit:64*1024});
    forwardRows.push({path:relative,state:'present' as const,sha256:row.recordSha256,schemaVersion:1,revision:1});
   }
  }
  validatePersonalImageReferences(workspace,inventoryVersion>=10?{images:await readPersonalImagineMedia(root)}:imageStore);
  results.push({...part,stores:[...records.map(r=>({path:r.path,state:'present' as const,sha256:r.sha256,schemaVersion:r.value.schemaVersion,revision:r.value.revision})),...documents,...privateRecords,...forwardRows]});
 }
 layout.check();for(const {root,initial} of libraries)if(JSON.stringify(await inspectPersonalLibrary(root,allowStages))!==JSON.stringify(initial))throw Error('Personal Library changed during validation.');
 for(const r of checked)if(regular(r.file,r.limit).stamp!==r.stamp)throw Error('Personal store changed during validation.');return results;
}

export async function createContentInventory(layout:RootLayoutCapability,captureId=randomUUID()){
 return buildContentInventory(layout,captureId);
}
async function buildContentInventory(layout:RootLayoutCapability,captureId:string,requestedVersion?:unknown){
 requireCapability(layout);
 if(layout.layoutVersion!==2)throw Error('Content inventory requires layout2.');
 let minimum=3;
 const stores=await inspectPersonalStores(layout);
 for(const part of layout.partitions!){
  const root=path.join(layout.root,part.relativePath);
  if(['library-items-v1','imagine-items-v1'].some(name=>fs.lstatSync(path.join(root,name),{throwIfNoEntry:false})))minimum=10;
  if(fs.lstatSync(path.join(root,'conversations/user.json')).size>8*1024*1024)minimum=Math.max(minimum,8);
  if(fs.lstatSync(path.join(root,'imagine.json'),{throwIfNoEntry:false}))minimum=Math.max(minimum,7);
  if(fs.lstatSync(path.join(root,'biovault.json'),{throwIfNoEntry:false}))minimum=Math.max(6,minimum);
  if(fs.lstatSync(path.join(root,'memory.json'),{throwIfNoEntry:false}))minimum=Math.max(5,minimum);
  else if(fs.lstatSync(path.join(root,'library'),{throwIfNoEntry:false}))minimum=Math.max(4,minimum);
 }
 if(stores?.some(p=>p.stores.some(s=>s.path==='conversations/user.json'&&s.schemaVersion===9||s.path==='imagine.json'&&s.schemaVersion===2)))minimum=Math.max(minimum,9);
 const version=requestedVersion===undefined?minimum:requestedVersion;
 if(typeof version!=='number'||![layout.descriptorVersion,3,4,5,6,7,8,9,10].includes(version)||(minimum>3&&version<minimum))throw Error('Unsupported content inventory version.');
 if(!uuid(captureId))throw Error('Invalid capture identity.');
 const local=[...contentLayoutContract.requiredLocalStores,...contentLayoutContract.optionalLocalStores].map(name=>{
  const file=path.join(layout.root,name);if(fs.existsSync(path.dirname(file)))directory(path.dirname(file));
  if(!fs.lstatSync(file,{throwIfNoEntry:false})){
   if(version>=3&&contentLayoutContract.lazyLocalStores.includes(name))return {path:name,state:'absent' as const,reason:'absent-at-capture'};
   if(contentLayoutContract.requiredLocalStores.includes(name))throw Error('Required local store missing.');
   return {path:name,state:'absent' as const,reason:'not-initialized'};
  }
  const bytes=regular(file).bytes,v=JSON.parse(bytes.toString());return {path:name,state:'present' as const,sha256:digest(bytes),schemaVersion:v.schemaVersion,...(v.revision===undefined?{}:{revision:v.revision})};
 });
 layout.check();
 const objects=await (await import('./relocationValidation.js')).inventory(layout.root,{ignoreRootEntries:['CONTENT-INVENTORY.json']});
 layout.check();
 return {objects,version,kind:'zeroos-content-inventory',captureId,layoutVersion:2,storeId:layout.storeId,epoch:layout.epoch,descriptorDigest:layout.descriptorDigest,local,partitions:stores,exclusions:['models','runtime-unless-requested','machine-local-session','private-import-staging']};
}
export async function validateContentInventory(layout:RootLayoutCapability){
 const stored=regular(path.join(layout.root,'CONTENT-INVENTORY.json'),16*1024*1024);
 const value=JSON.parse(stored.bytes.toString());const actual=await buildContentInventory(layout,value.captureId,value.version);
 // Compare structures, not property insertion order; extra fields also refuse.
 const canonical=(v:unknown):string=>JSON.stringify(v,(_k,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.entries(x).sort(([a],[b])=>a.localeCompare(b))):x);
 if(canonical(JSON.parse(stored.bytes.toString()))!==canonical(actual))throw Error('Content inventory differs from restored stores.');
 layout.check();return {inventoryDigest:digest(stored.bytes),readerFingerprint:contentReaderFingerprint(),descriptorDigest:layout.descriptorDigest!};
}

/** Legacy uninitialized selection remains valid, but forward bytes never hide
 * behind a layout1 config. This is read-only and never creates a root. */
export function assertSelectedContentLayout(root:string,version:number){
 const exists=(n:string)=>fs.lstatSync(path.join(root,n),{throwIfNoEntry:false})!==undefined;
 if(version===2){readContentLayout(root,2);return;}
 if(version!==1)throw Error('Unsupported selected layout.');
 if(['personal','content-layout.json','CONTENT-INVENTORY.json','.zeroos-layout-incomplete.json'].some(exists))throw Error('Forward content under legacy selection.');
 if(exists('.zeroos-root.json'))readContentLayout(root,1);
}
