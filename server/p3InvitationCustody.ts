/** Private provider credentials, separate from canonical content, exports and the closed P3 TLS slot.
 * Setup is local only. Identity/StoppedHostConfiguration owns authorization and retirement. */
import fs from 'node:fs';
import {creationFacts,verifyFileRename,verifyPreviousCreation,type PortableCreation} from './portableCreation.js';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import type {RequiredRootBinding} from './identitySelection.js';
import type {P3Artifacts} from './p3Artifacts.js';
import type {readP3Custody} from './p3Custody.js';
import {isDeepStrictEqual} from 'node:util';
import {MOBILE_INVITATION_LIMITS,invitationKeySettled,type MobileInvitationRecord} from './identityMobileInvitations.js';
import type {KeyReceipt} from './identityDeviceKeyMints.js';
/** 205 S8-c: custody reads invite and Add iPhone mint receipts alike (gate add-iphone-mint §4). invitationKeySettled reads
 *  only `cleanup` and `keyId`; the narrow receipt is passed through this one cast so identityMobileInvitations.ts stays unchanged. */
const receiptSettled=(r:KeyReceipt)=>invitationKeySettled(r as MobileInvitationRecord,()=>false);
import {parseP3Json} from './p3HttpProtocol.js';
import {createInvitationProvider,type InvitationProvider,type InvitationProviderBinding} from './p3InvitationProvider.js';
export type P3ProviderView={state:'absent'|'unavailable'}|{state:'configured';fingerprint:string};
type Persisted=NonNullable<ReturnType<typeof readP3Custody>>;
type Credentials=Readonly<{clientId:string;clientSecret:string}>;
type PublicBinding=Omit<InvitationProviderBinding,'providerSha256'>;
const maxBytes=4096;
export const PORTABLE_PROVIDER_CORRESPONDENCE='portable-revocations.json';
const portableBytes=2*1024*1024;
type PortableReceipt=Readonly<{operationId:string;keyId:string;binding:InvitationProviderBinding}>;
type PortableCorrespondence=Readonly<{version:1;operationId:string;current:InvitationProviderBinding;receipts:readonly PortableReceipt[]}>;
const identifier=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const keyIdentifier=/^[A-Za-z0-9_-]{1,128}$/;
const fingerprint=/^[0-9a-f]{64}$/;
const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
class Unavailable extends Error{constructor(){super('Phone invitation provider custody unavailable.');}}
function must(value:unknown):asserts value{if(!value)throw new Unavailable();}
const exact=(v:unknown,keys:readonly string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');
const exists=(file:string)=>fs.lstatSync(file,{throwIfNoEntry:false})!==undefined;
const directory=(file:string,privateMode=true)=>{const s=fs.lstatSync(file,{bigint:true});must(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===BigInt(process.getuid?.()??-1)&&(!privateMode||(s.mode&0o777n)===0o700n)&&fs.realpathSync(file)===file);return [s.dev,s.ino,s.uid,s.mode].join(':');};
const fact=(s:fs.BigIntStats)=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
function read(file:string,maximum=maxBytes){
 const stat=()=>{const s=fs.lstatSync(file,{bigint:true});must(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid?.()??-1)&&(s.mode&0o777n)===0o600n&&s.size>0n&&s.size<=BigInt(maximum)&&fs.realpathSync(file)===file);return s;};
 const before=stat(),identity=fact(before),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{must(fact(fs.fstatSync(fd,{bigint:true}))===identity);const buffer=Buffer.alloc(Math.max(Math.min(maxBytes,maximum),Number(before.size))+1);let size=0;try{while(size<buffer.length){const n=fs.readSync(fd,buffer,size,buffer.length-size,null);if(!n)break;size+=n;}must(size<=maximum&&BigInt(size)===before.size&&fact(fs.fstatSync(fd,{bigint:true}))===identity&&fact(stat())===identity);return {bytes:Buffer.from(buffer.subarray(0,size)),identity,node:[before.dev,before.ino].join(':')};}finally{buffer.fill(0);}}finally{fs.closeSync(fd);}
}
function names(slot:string,allowed:readonly string[]){const h=fs.opendirSync(slot),found:string[]=[];try{for(let e=h.readSync();e;e=h.readSync()){found.push(e.name);must(found.length<=allowed.length);}}finally{h.closeSync();}must(found.sort().join(',')===[...allowed].sort().join(','));}
function syncDirectory(file:string){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
export function p3InvitationCustodyPaths(binding:RequiredRootBinding,storeId:string){
 const base=binding.selection.workspaceParent,root=path.join(base,'.zeroos-p3-provider'),slot=path.join(root,sha(storeId));
 must(path.isAbsolute(base)&&path.normalize(base)===base&&storeId.length>0&&storeId.length<=80);
 for(const other of [binding.selection.root,binding.selection.configurationDirectory])must(other!==root&&!root.startsWith(other+path.sep)&&!other.startsWith(root+path.sep));
 return Object.freeze({base,root,slot,file:path.join(slot,'credentials.json')});
}
function selected(binding:RequiredRootBinding,storeId:string,persisted:Persisted,artifacts:P3Artifacts){
 must(persisted.record.storeId===storeId&&persisted.view.state==='configured'&&persisted.record.node);
 const file=path.join(binding.selection.configurationDirectory,'config.json'),raw=fs.readFileSync(file,'utf8');binding.assertConfigurationFile(file,raw);persisted.check();
 const v=persisted.view;if(v.state!=='configured')throw new Unavailable();
 const publicBinding:PublicBinding=Object.freeze({storeId,serverId:v.serverId,origin:v.origin,caPin:v.caPin,tailnetId:persisted.record.node!.tailnetId,configurationSha256:sha(raw),custodySha256:v.recordSha256});
 const rootIdentity=directory(binding.selection.root,false),config=fs.lstatSync(file,{bigint:true}),configIdentity=fact(config);
 const files=()=>{must(directory(binding.selection.root,false)===rootIdentity&&fact(fs.lstatSync(file,{bigint:true}))===configIdentity&&fs.realpathSync(file)===file&&fs.readFileSync(file,'utf8')===raw);persisted.checkFiles();artifacts.assertFilesCurrentSync();};
 // This checker also runs under the registered publisher's marker: exact custody, never ordinary layout recursion.
 const check=()=>{binding.assertRoot(binding.selection.root);binding.assertConfigurationCustody(file,raw);files();};check();
 return {publicBinding,check,files};
}
function providerBinding(persisted:Persisted,configSha:string):PublicBinding{
 const record=persisted.record,view=persisted.view;
 must(view.state==='configured'&&record.node);
 return {storeId:record.storeId,serverId:view.serverId,origin:view.origin,caPin:view.caPin,tailnetId:record.node.tailnetId,configurationSha256:configSha,custodySha256:view.recordSha256};
}
// Rebind and restore must produce identical bytes for the same provider.
function serializeBoundCredentials(binding:PublicBinding,credentials:Credentials):Buffer{
 return Buffer.from(JSON.stringify({version:1,binding,...credentials,networkRequirements:'dedicated-service-no-tailnet-lock-v1'}));
}
function parseCredentials(bytes:Buffer,binding:PublicBinding):Credentials{
 const v=parseP3Json(bytes,maxBytes,true);
 must(exact(v,['version','binding','clientId','clientSecret','networkRequirements'])&&v.version===1&&v.networkRequirements==='dedicated-service-no-tailnet-lock-v1'&&isDeepStrictEqual(v.binding,binding));
 must(typeof v.clientId==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(v.clientId)&&typeof v.clientSecret==='string'&&/^tskey-client-[!-~]{1,500}$/.test(v.clientSecret));
 return Object.freeze({clientId:v.clientId,clientSecret:v.clientSecret});
}
function stableParts(binding:InvitationProviderBinding){
 const {configurationSha256:_config,providerSha256:_provider,...bits}=binding;
 return bits;
}
function readCorrespondence(file:string,current:InvitationProviderBinding){
 if(!exists(file))return null;
 const item=read(file,portableBytes);
 try{
  const v=parseP3Json(item.bytes,portableBytes,true);
  must(exact(v,['version','operationId','current','receipts'])&&v.version===1&&typeof v.operationId==='string'&&identifier.test(v.operationId)&&exact(v.current,Object.keys(current))&&typeof v.current.providerSha256==='string'&&fingerprint.test(v.current.providerSha256));
  const {providerSha256:storedFingerprint,...storedBinding}=v.current;
  const {providerSha256:currentFingerprint,...activeBinding}=current;
  must(isDeepStrictEqual(storedBinding,activeBinding));
  must(Array.isArray(v.receipts)&&v.receipts.length>0&&v.receipts.length<=MOBILE_INVITATION_LIMITS.unresolved+MOBILE_INVITATION_LIMITS.terminal);
  const receipts=new Map<string,PortableReceipt>();
  for(const value of v.receipts){
   must(exact(value,['operationId','keyId','binding'])&&typeof value.operationId==='string'&&identifier.test(value.operationId)&&!receipts.has(value.operationId)&&typeof value.keyId==='string'&&keyIdentifier.test(value.keyId));
   must(exact(value.binding,Object.keys(current))&&isDeepStrictEqual(stableParts(value.binding as InvitationProviderBinding),stableParts(current))&&typeof value.binding.configurationSha256==='string'&&fingerprint.test(value.binding.configurationSha256)&&typeof value.binding.providerSha256==='string'&&fingerprint.test(value.binding.providerSha256));
   receipts.set(value.operationId,value as PortableReceipt);
  }
  return {record:v as PortableCorrespondence,receipts,identity:item.identity,enabled:storedFingerprint===currentFingerprint};
 }finally{item.bytes.fill(0);}
}
function capture(binding:RequiredRootBinding,storeId:string,persisted:Persisted,artifacts:P3Artifacts){
 const source=selected(binding,storeId,persisted,artifacts),paths=p3InvitationCustodyPaths(binding,storeId),base=directory(paths.base,false),namespace=exists(paths.root)?directory(paths.root):null,slot=exists(paths.slot)?directory(paths.slot):null;
 const parents=()=>{must(directory(paths.base,false)===base);must(namespace===null?!exists(paths.root):directory(paths.root)===namespace);must(slot===null?!exists(paths.slot):directory(paths.slot)===slot);};parents();
 let captured:ReturnType<typeof read>|undefined,credentials:Credentials|undefined,fingerprint:string|null=null;
 const correspondenceFile=path.join(paths.slot,PORTABLE_PROVIDER_CORRESPONDENCE);
 const expectedNames=['credentials.json',...(exists(correspondenceFile)?[PORTABLE_PROVIDER_CORRESPONDENCE]:[])];
 let correspondence:ReturnType<typeof readCorrespondence>=null;
 if(slot!==null){names(paths.slot,expectedNames);captured=read(paths.file);fingerprint=sha(captured.bytes);
  try{credentials=parseCredentials(captured.bytes,source.publicBinding);
   correspondence=readCorrespondence(correspondenceFile,{...source.publicBinding,providerSha256:fingerprint});
  }catch{throw new Unavailable();}finally{captured.bytes.fill(0);}
 }
 // Keep no raw secret bytes in snapshots/check closures. Immutable stats and digest bind the selected file.
 const identity=captured?.identity;
 const custodyFiles=()=>{parents();if(identity){names(paths.slot,expectedNames);const now=read(paths.file);try{must(now.identity===identity&&sha(now.bytes)===fingerprint);}finally{now.bytes.fill(0);}
  if(correspondence){const current=read(correspondenceFile,portableBytes);try{must(current.identity===correspondence.identity);}finally{current.bytes.fill(0);}}
 }};
 const check=()=>{source.check();custodyFiles();};check();
 return {paths,source,base,namespace,slot,identity,fingerprint,credentials,correspondence,correspondenceFile,expectedNames,custodyFiles,check};
}
export function captureP3PortableProvider(binding:RequiredRootBinding,storeId:string,persisted:Persisted,artifacts:P3Artifacts,write:(name:string,bytes:Buffer)=>void){
 const current=capture(binding,storeId,persisted,artifacts);
 if(current.identity===undefined)return false;
 const exact=read(current.paths.file);
 try{
  current.check();
  must(exact.identity===current.identity&&sha(exact.bytes)===current.fingerprint);
  write('credentials.json',exact.bytes);
  if(current.correspondence?.enabled){
   const historical=read(current.correspondenceFile,portableBytes);
   try{must(historical.identity===current.correspondence.identity);write(PORTABLE_PROVIDER_CORRESPONDENCE,historical.bytes);}
   finally{historical.bytes.fill(0);}
  }
  current.check();
  return true;
 }finally{exact.bytes.fill(0);}
}
export function preparePortableProvider(stage:string,persisted:Persisted,archivedConfig:string,nextConfig:string,operationId:string,receipts:readonly KeyReceipt[],local?:Readonly<{binding:RequiredRootBinding;persisted:Persisted;artifacts:P3Artifacts;receipts:readonly KeyReceipt[]}>,receipt?:{creation:PortableCreation;credentials:unknown;historical:unknown;slot:unknown}){
 const prior=providerBinding(persisted,archivedConfig),next=providerBinding(persisted,nextConfig);
 const slot=path.join(stage,'.zeroos-p3-provider',sha(prior.storeId)),file=path.join(slot,'credentials.json'),historicalFile=path.join(slot,PORTABLE_PROVIDER_CORRESPONDENCE);
 const outstanding=receipts.filter(r=>r.keyId&&!receiptSettled(r));
 const localSlot=local?capture(local.binding,prior.storeId,local.persisted,local.artifacts):null;
 if(!exists(slot)){must(outstanding.length===0&&!localSlot?.credentials);return false;}
 directory(slot);
 const checkCreation=()=>{
  if(!receipt)return;
  receipt.creation.checkRoot();
  verifyPreviousCreation(slot,receipt.slot);
  verifyPreviousCreation(file,receipt.credentials);
  verifyPreviousCreation(historicalFile,receipt.historical);
 };
 checkCreation();
 const archived=read(file);
 let bytes:Buffer|undefined;
 try{
  const credentials=parseCredentials(archived.bytes,prior),current={...prior,providerSha256:sha(archived.bytes)};
  const historical=readCorrespondence(historicalFile,current);
  if(localSlot?.credentials){
   must(isDeepStrictEqual(localSlot.credentials,credentials)&&
     isDeepStrictEqual(stableParts({...localSlot.source.publicBinding,providerSha256:localSlot.fingerprint!}),stableParts(current)));
   for(const active of local!.receipts.filter(r=>!receiptSettled(r))){
    const same=outstanding.find(r=>r.operationId===active.operationId);
    must(active.keyId&&same?.keyId===active.keyId&&isDeepStrictEqual(same.binding,active.binding));
    const exact={operationId:active.operationId,keyId:active.keyId,binding:active.binding};
    must(isDeepStrictEqual(active.binding,{...localSlot.source.publicBinding,providerSha256:localSlot.fingerprint})||
      localSlot.correspondence?.enabled===true&&isDeepStrictEqual(localSlot.correspondence.receipts.get(active.operationId),exact));
   }
   localSlot.check();
  }
  const rebound=outstanding.map(r=>{
   const exactReceipt={operationId:r.operationId,keyId:r.keyId!,binding:r.binding};
   must(isDeepStrictEqual(r.binding,current)||historical?.enabled===true&&isDeepStrictEqual(historical.receipts.get(r.operationId),exactReceipt));
   return exactReceipt;
  });
  if(archivedConfig===nextConfig)return false;
  bytes=serializeBoundCredentials(next,credentials);
  must(bytes.length<=maxBytes&&identifier.test(operationId));
  const currentBinding={...next,providerSha256:sha(bytes)};
  const temporary=path.join(slot,'.rebound-'+operationId);
  const fd=fs.openSync(temporary,'wx',0o600);
  try{
   fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);
   if(receipt){
    const created=fs.fstatSync(fd,{bigint:true});
    const original=creationFacts(created);
    verifyPreviousCreation(temporary,original);
    checkCreation();
    fs.renameSync(temporary,file);
    const updated=fs.fstatSync(fd,{bigint:true});
    verifyFileRename(original,creationFacts(updated));
    receipt.creation.add(file,updated);
   }
  }finally{fs.closeSync(fd);}
  if(!receipt)fs.renameSync(temporary,file);
  if(historical){
   if(receipt)verifyPreviousCreation(historicalFile,receipt.historical);
   fs.unlinkSync(historicalFile); // Exact authenticated correspondence in the private stage.
  }
  if(rebound.length){
   const output=Buffer.from(JSON.stringify({version:1,operationId,current:currentBinding,receipts:rebound}));
   must(output.length<=portableBytes);
   const handoff=fs.openSync(historicalFile,'wx',0o600);
   try{
    fs.writeFileSync(handoff,output);fs.fsyncSync(handoff);
    receipt?.creation.add(historicalFile,fs.fstatSync(handoff,{bigint:true}));
   }finally{fs.closeSync(handoff);}
  }
  syncDirectory(slot);
  localSlot?.check();
  return !!localSlot?.credentials;
 }finally{archived.bytes.fill(0);bytes?.fill(0);}
}
export function readP3InvitationCustody(binding:RequiredRootBinding,storeId:string,persisted:Persisted,artifacts:P3Artifacts):Readonly<{view:P3ProviderView;provider:InvitationProvider|null;check:()=>void}>{
 try{const c=capture(binding,storeId,persisted,artifacts);const provider=c.credentials?createInvitationProvider({...c.source.publicBinding,providerSha256:c.fingerprint!},{...c.credentials,tag:'tag:zeroos-phone-'+c.source.publicBinding.serverId},c.check):null;
  const selectedProvider=provider&&c.correspondence?.enabled?Object.freeze({...provider,revocationAuthorized:(receipt:PortableReceipt)=>{
   c.check();return isDeepStrictEqual(c.correspondence!.receipts.get(receipt.operationId),receipt);
  }}):provider;
  return Object.freeze({view:provider?{state:'configured' as const,fingerprint:c.fingerprint!}:{state:'absent' as const},provider:selectedProvider,check:c.check});
 }catch{throw new Unavailable();}
}
/** `replace` (69169 N5): only over saved credentials, and only with a different client secret. The swap is the same
 *  atomic rename; the provider built from the old file fails its own check() at once, so the old key is not used again. */
export function planP3InvitationCustody(binding:RequiredRootBinding,storeId:string,persisted:Persisted,artifacts:P3Artifacts,input:unknown,expectedFingerprint:unknown,replace=false,readReceipts?:()=>readonly KeyReceipt[],client?:ClientCheck){
 const c=capture(binding,storeId,persisted,artifacts);
 const prior={...c.source.publicBinding,providerSha256:c.fingerprint??''};
 const snapshot=client?.rows()??[];
 const pending:PhoneKey[]=[],operations=new Set<string>();
 for(const row of snapshot){
  const r=row.receipt;
  must(r.cleanup!=='unknown');
  if(receiptSettled(r))continue;
  must(c.credentials&&r.keyId&&replace&&!operations.has(r.operationId));
  const exactLink={operationId:r.operationId,keyId:r.keyId,binding:r.binding};
  must(isDeepStrictEqual(r.binding,prior)||c.correspondence?.enabled&&isDeepStrictEqual(c.correspondence.receipts.get(r.operationId),exactLink));
  if(!row.cleaned)pending.push(row);
  operations.add(r.operationId);
 }
 const verificationPlan=verification(client?.provider??null,prior,pending);
 const after=snapshot.map(row=>operations.has(row.receipt.operationId)
  ?{...row,receipt:{...row.receipt,cleanup:'revoked' as const}}:row);
 let recorded=operations.size===0;
 const checkSettled=()=>{
  if(client)must(isDeepStrictEqual(client.rows(),recorded?after:snapshot));
  if(!c.correspondence?.enabled)return;
  must(readReceipts);const receipts=readReceipts();
  for(const link of c.correspondence.receipts.values()){
   const current=receipts.find(row=>row.operationId===link.operationId);
   if(current)must(current.keyId===link.keyId&&isDeepStrictEqual(current.binding,link.binding)&&
    (receiptSettled(current)||!recorded&&operations.has(current.operationId)));
  }
 };
 must(c.fingerprint===expectedFingerprint&&(!replace||c.fingerprint!==null&&!!c.credentials&&exact(input,['clientId','clientSecret','networkRequirementsConfirmed'])&&input.clientSecret!==c.credentials.clientSecret)&&exact(input,['clientId','clientSecret','networkRequirementsConfirmed'])&&input.networkRequirementsConfirmed===true&&typeof input.clientId==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(input.clientId)&&typeof input.clientSecret==='string'&&/^tskey-client-[!-~]{1,500}$/.test(input.clientSecret));
 const bytes=serializeBoundCredentials(c.source.publicBinding,{clientId:input.clientId,clientSecret:input.clientSecret});
 if(bytes.length>maxBytes){bytes.fill(0);throw new Unavailable();}
 parseCredentials(bytes,c.source.publicBinding);
 const fingerprint=sha(bytes),proposal=Object.freeze({operation:'provider' as const,...c.source.publicBinding,previousFingerprint:c.fingerprint,fingerprint,...(operations.size?{cleanupSha256:sha(JSON.stringify(snapshot))}:{})});let started=false,publishedCheck:(()=>void)|undefined;
 const check=()=>{binding.assertConfigurationFile(path.join(binding.selection.configurationDirectory,'config.json'),fs.readFileSync(path.join(binding.selection.configurationDirectory,'config.json'),'utf8'));c.check();checkSettled();};
 return Object.freeze({proposal,check,
  // Only Identity writes this result. Recheck the exact post-write rows before switching clients.
  settlements:Object.freeze([...operations]),
  beforeSettlement(){must(!recorded&&!started);verificationPlan.assertVerified();check();},
  settled(){must(!recorded&&!started);verificationPlan.assertVerified();recorded=true;check();},
  requiresVerification:verificationPlan.requiresVerification,verify:verificationPlan.verify,published:()=>{must(publishedCheck);publishedCheck!();},publish(frontier:()=>void):P3ProviderView{
  must(!started&&recorded);verificationPlan.assertVerified();check();started=true;frontier();check();
  if(c.credentials){
   // A private sibling stage cannot make the current slot unreadable if the
   // process stops before publication. Keep the old selection until rename.
   const parents=()=>must(directory(c.paths.base,false)===c.base&&directory(c.paths.root)===c.namespace&&directory(c.paths.slot)===c.slot);
   let stage:ReturnType<typeof stageSettingsFile>|undefined;
   try{
    stage=stageSettingsFile(c.paths.root,bytes,maxBytes,parents);
    frontier();check();stage.verify();
    binding.retireConfiguration();
    c.source.files();c.custodyFiles();checkSettled();
    const node=stage.move(c.paths.file);
    syncDirectory(c.paths.slot);syncDirectory(c.paths.root);
    const historical=c.correspondence?.identity;
    publishedCheck=()=>{
     parents();c.source.files();names(c.paths.slot,c.expectedNames);
     if(historical){
      const current=read(c.correspondenceFile,portableBytes);
      try{must(current.identity===historical);}finally{current.bytes.fill(0);}
     }
     const now=read(c.paths.file);
     try{must(now.node===node&&sha(now.bytes)===fingerprint);parseCredentials(now.bytes,c.source.publicBinding);}finally{now.bytes.fill(0);}
    };
    publishedCheck();return {state:'configured',fingerprint};
   }finally{stage?.remove();bytes.fill(0);}
  }
  const ensure=(file:string)=>{if(!exists(file)){fs.mkdirSync(file,{mode:0o700});syncDirectory(path.dirname(file));}return directory(file);};
  const namespace=ensure(c.paths.root),slot=ensure(c.paths.slot),tempName='credentials.json.tmp-'+randomUUID(),temp=path.join(c.paths.slot,tempName);
  if(c.namespace!==null)must(namespace===c.namespace);if(c.slot!==null)must(slot===c.slot);
  names(c.paths.slot,c.identity?c.expectedNames:[]);
  const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);let node:string;
  try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);const s=fs.fstatSync(fd,{bigint:true});node=[s.dev,s.ino].join(':');const staged=read(temp);try{must(staged.node===node&&staged.bytes.equals(bytes));}finally{staged.bytes.fill(0);}}finally{fs.closeSync(fd);bytes.fill(0);}
  const topology=()=>{must(directory(c.paths.base,false)===c.base&&directory(c.paths.root)===namespace&&directory(c.paths.slot)===slot);c.source.files();};
  frontier();c.source.check();topology();checkSettled();names(c.paths.slot,[tempName,...(c.identity?c.expectedNames:[])]);
  if(c.correspondence){const historical=read(c.correspondenceFile,portableBytes);try{must(historical.identity===c.correspondence.identity);}finally{historical.bytes.fill(0);}}
  if(c.identity){const old=read(c.paths.file);try{must(old.identity===c.identity&&sha(old.bytes)===c.fingerprint);}finally{old.bytes.fill(0);}}else must(!exists(c.paths.file));
  const stage=read(temp);try{must(stage.node===node&&sha(stage.bytes)===fingerprint);}finally{stage.bytes.fill(0);}
  binding.retireConfiguration();fs.renameSync(temp,c.paths.file);syncDirectory(c.paths.slot);
  const result=read(c.paths.file);let identity:string;try{must(result.node===node&&sha(result.bytes)===fingerprint);identity=result.identity;}finally{result.bytes.fill(0);}
  publishedCheck=()=>{topology();names(c.paths.slot,c.expectedNames);const now=read(c.paths.file);try{must(now.identity===identity&&sha(now.bytes)===fingerprint);}finally{now.bytes.fill(0);}};publishedCheck();
  return {state:'configured',fingerprint};
 }});
}
/** 205 S8-b Connect (gate §5.5, §5.7 h-i): stage credentials.json in today's exact version-1 format, bound to the STAGED bundle
 *  bytes (custodySha256) and the FINAL config.json bytes (configurationSha256). The caller retires once, then commits here
 *  first (credentials -> bundle -> config). Refuses when any provider custody for this store already exists. */
export function stageP3ConnectCredentials(binding:RequiredRootBinding,storeId:string,publicBinding:PublicBinding,input:Readonly<{clientId:string;clientSecret:string}>){
 const paths=p3InvitationCustodyPaths(binding,storeId),base=directory(paths.base,false);
 must(exact(publicBinding,['storeId','serverId','origin','caPin','tailnetId','configurationSha256','custodySha256'])&&publicBinding.storeId===storeId&&fingerprint.test(publicBinding.configurationSha256)&&fingerprint.test(publicBinding.custodySha256));
 must(typeof input.clientId==='string'&&/^[A-Za-z0-9_-]{1,256}$/.test(input.clientId)&&typeof input.clientSecret==='string'&&/^tskey-client-[!-~]{1,500}$/.test(input.clientSecret));
 must(!exists(paths.slot));
 const bytes=Buffer.from(JSON.stringify({version:1,binding:{...publicBinding},clientId:input.clientId,clientSecret:input.clientSecret,networkRequirements:'dedicated-service-no-tailnet-lock-v1'}));must(bytes.length<=maxBytes);
 const digest=sha(bytes);
 if(!exists(paths.root)){fs.mkdirSync(paths.root,{mode:0o700});syncDirectory(paths.base);}
 const namespace=directory(paths.root);fs.mkdirSync(paths.slot,{mode:0o700});syncDirectory(paths.root);const slot=directory(paths.slot);
 const tempName='credentials.json.tmp-'+randomUUID(),temp=path.join(paths.slot,tempName);let node:string;
 const fd=fs.openSync(temp,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);const s=fs.fstatSync(fd,{bigint:true});node=[s.dev,s.ino].join(':');}finally{fs.closeSync(fd);bytes.fill(0);}
 syncDirectory(paths.slot);
 const topology=()=>{must(directory(paths.base,false)===base&&directory(paths.root)===namespace&&directory(paths.slot)===slot);};
 let identity:string|undefined;
 return Object.freeze({fingerprint:digest,
  check(){topology();names(paths.slot,[tempName]);const stage=read(temp);try{must(stage.node===node&&sha(stage.bytes)===digest);}finally{stage.bytes.fill(0);}},
  commit(){must(identity===undefined);fs.renameSync(temp,paths.file);syncDirectory(paths.slot);const result=read(paths.file);try{must(result.node===node&&sha(result.bytes)===digest);identity=result.identity;}finally{result.bytes.fill(0);}},
  published(){must(identity!==undefined);topology();names(paths.slot,['credentials.json']);const now=read(paths.file);try{must(now.identity===identity&&sha(now.bytes)===digest);}finally{now.bytes.fill(0);}},
 });
}
/** 205 S8-b Finish (gate §6): the saved credentials' fingerprint, only when they are exactly bound to this configured record
 *  and to the given FINAL config.json digest (the profile not yet saved); otherwise null. Read-only; secret bytes zero-filled. */
export function p3ConnectCredentialsBound(binding:RequiredRootBinding,storeId:string,persisted:Persisted,finalConfigSha256:string):string|null{
 try{const paths=p3InvitationCustodyPaths(binding,storeId);names(paths.slot,['credentials.json']);const item=read(paths.file);
  try{parseCredentials(item.bytes,providerBinding(persisted,finalConfigSha256));return persisted.record.storeId===storeId?sha(item.bytes):null;}finally{item.bytes.fill(0);}
 }catch{return null;}
}

type PhoneKey = Readonly<{receipt:KeyReceipt;cleaned:boolean;canVerify:boolean}>;
type ClientCheck=Readonly<{provider:InvitationProvider|null;rows:()=>readonly PhoneKey[]}>;
function verification(provider:InvitationProvider|null,prior:InvitationProviderBinding,rows:readonly PhoneKey[]){
 const ids=rows.map(row=>{must(row.canVerify&&row.receipt.keyId);return row.receipt.keyId;});
 if(ids.length)must(provider?.verifyRevoked&&isDeepStrictEqual(provider.binding,prior)&&new Set(ids).size===ids.length);
 let verified=ids.length===0;
 return {requiresVerification:!!ids.length,assertVerified(){must(verified);},
  async verify(check:()=>void,signal?:AbortSignal){
   if(verified)return;
   const current=()=>{must(!signal?.aborted);check();provider!.check();must(isDeepStrictEqual(provider!.binding,prior));};
   current();must(await provider!.verifyRevoked!(ids,current,signal));current();verified=true;
  }};
}

/** A deterministic v1 operation id distinguishes this particular handoff from a
 * portable restore or a different transition. It is not an authorization or a
 * receipt for a deletion. A retry still requires a fresh admin confirmation. */
function settingsCorrespondence(original:Buffer,current:InvitationProviderBinding,receipts:readonly PortableReceipt[]){
 if(!receipts.length)return null;
 const content=JSON.stringify({current,receipts});
 const id=createHash('sha256').update('zeroOS-mode-v1\0').update(content).update('\0').update(original).digest('hex');
 const operationId=[id.slice(0,8),id.slice(8,12),'8'+id.slice(13,16),'a'+id.slice(17,20),id.slice(20,32)].join('-');
 const bytes=Buffer.from(JSON.stringify({version:1,operationId,current,receipts}));
 must(bytes.length<=portableBytes);
 return bytes;
}

function stageSettingsFile(root:string,bytes:Buffer,limit:number,checkParents:()=>void){
 const temporary=path.join(root,'mode-'+randomUUID()+'.tmp');
 let node:string|undefined;
 const remove=()=>{
  if(!node)return;
  try{
   checkParents();
   const s=fs.lstatSync(temporary,{bigint:true});
   if([s.dev,s.ino].join(':')===node)fs.unlinkSync(temporary);
  }catch{/* Never remove a disputed stage. */}
 };
 const verify=()=>{
  checkParents();
  const item=read(temporary,limit);
  try{must(node===item.node&&item.bytes.equals(bytes));}finally{item.bytes.fill(0);}
 };
 try{
  checkParents();
  const fd=fs.openSync(temporary,fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_WRONLY|fs.constants.O_NOFOLLOW,0o600);
  try{
   const s=fs.fstatSync(fd,{bigint:true});node=[s.dev,s.ino].join(':');
   fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);
  }finally{fs.closeSync(fd);}
  verify();
  return {temporary,verify,remove,move(destination:string){
   verify();fs.renameSync(temporary,destination);const published=node;node=undefined;return published!;
  }};
 }catch(error){remove();throw error;}
}

/** Only the stopped-host writer may advance a network settings save. A new save
 * needs positive settlement for both kinds of phone key. Preserve all non-durable
 * cleanup obligations, including those a fresh process will need to check again. */
export async function planPhoneSettingsSave(binding:RequiredRootBinding,storeId:string,nextHash:string,receipts:()=>readonly PhoneKey[],provider:InvitationProvider|null){
 const paths=p3InvitationCustodyPaths(binding,storeId);
 const present=()=>{directory(paths.base,false);if(!exists(paths.root))return false;directory(paths.root);return exists(paths.slot);};
 if(!present()){
  const check=()=>must(!present()&&receipts().every(row=>receiptSettled(row.receipt)));
  check();
  return {effect:null,check,published:check,commit:undefined};
 }
 const release=(binding.selection.personalAccess??binding.selection.personalPreview)?.release;
 must(release&&fingerprint.test(nextHash));
 const {loadP3Artifacts}=await import('./p3Artifacts.js'),{readP3Custody}=await import('./p3Custody.js');
 const artifacts=await loadP3Artifacts(binding,release,storeId);must(artifacts);
 const persisted=readP3Custody(binding,storeId,artifacts);must(persisted);
 const source=selected(binding,storeId,persisted,artifacts);
 const target={...source.publicBinding,configurationSha256:nextHash};
 if(nextHash===source.publicBinding.configurationSha256){
  // Re-saving an unchanged profile must never complete an unrelated handoff.
  const unchanged=capture(binding,storeId,persisted,artifacts);
  return {effect:null,check:unchanged.check,published:unchanged.custodyFiles,commit:undefined};
 }
 const base=directory(paths.base,false),root=directory(paths.root),slot=directory(paths.slot);
 const mapFile=path.join(paths.slot,PORTABLE_PROVIDER_CORRESPONDENCE);
 const parents=()=>must(directory(paths.base,false)===base&&directory(paths.root)===root&&directory(paths.slot)===slot);
 const topology=(hasMap:boolean)=>{
  parents();names(paths.slot,['credentials.json',...(hasMap?[PORTABLE_PROVIDER_CORRESPONDENCE]:[])]);
 };
 const mapSnapshot=()=>{
  if(!exists(mapFile))return null;
  const item=read(mapFile,portableBytes);
  try{return {identity:item.identity,digest:sha(item.bytes)};}finally{item.bytes.fill(0);}
 };
 const snapshot=receipts(),allLinks:PortableReceipt[]=[];
 for(const {receipt:r} of snapshot){
  must(r.cleanup!=='unknown');
  if(!receiptSettled(r)){
   must(r.keyId);allLinks.push({operationId:r.operationId,keyId:r.keyId,binding:r.binding});
  }
 }
 const priorMap=mapSnapshot();
 topology(!!priorMap);
 function prepare(bytes:Buffer){
  const credentials=parseCredentials(bytes,atTarget?target:source.publicBinding);
  const original=serializeBoundCredentials(source.publicBinding,credentials);
  const next=serializeBoundCredentials(target,credentials);
  try{
   must(bytes.equals(atTarget?next:original)&&next.length<=maxBytes);
   const before={...source.publicBinding,providerSha256:sha(original)};
   const after={...target,providerSha256:sha(next)};
   const links=allLinks;
   const map=settingsCorrespondence(original,after,links);
   const digest=map?sha(map):null;
   const mapReady=!!map&&priorMap?.digest===digest;
   if(mapReady){
    // The exact map was already published under confirmation. Do not infer
    // cleanup from it. Finish only this exact pair, keeping every obligation.
    must(readCorrespondence(mapFile,after)?.enabled);
   }else{
    must(!atTarget||(!priorMap&&!map));
    const historical=readCorrespondence(mapFile,before);
    for(const link of links)must(isDeepStrictEqual(link.binding,before)||
     historical?.enabled&&isDeepStrictEqual(historical.receipts.get(link.operationId),link));

   }
   const pending=snapshot.filter(row=>!receiptSettled(row.receipt)&&!row.cleaned);
   const validation=verification(provider,before,mapReady?[]:pending);
   const effect={requiresVerification:validation.requiresVerification,before:before.providerSha256,after:after.providerSha256,nextHash,
    previousMap:priorMap?.digest??null,map:digest,mapReady,resume:atTarget};
   return {next,map,after,effect,validation};
  }catch(error){next.fill(0);throw error;}finally{original.fill(0);}
 }
 const initial=read(paths.file),initialDigest=sha(initial.bytes);
 const atTarget=(()=>{
  try{parseCredentials(initial.bytes,target);return true;}catch{return false;}
 })();
 const {effect,validation}=(()=>{
  try{const plan=prepare(initial.bytes);plan.next.fill(0);return {effect:plan.effect,validation:plan.validation};}
  finally{initial.bytes.fill(0);}
 })();
 let node=initial.node;
 const checkBytes=(expectedNode:string,digest:string)=>{
  const item=read(paths.file);
  try{must(item.node===expectedNode&&sha(item.bytes)===digest);}finally{item.bytes.fill(0);}
 };
 function check(){
  source.check();topology(!!priorMap);
  must(isDeepStrictEqual(receipts(),snapshot)&&isDeepStrictEqual(mapSnapshot(),priorMap));
  const now=read(paths.file);
  try{must(now.identity===initial.identity&&sha(now.bytes)===initialDigest);}finally{now.bytes.fill(0);}
 }
 check();
 function verifyMap(){
  topology(!!effect.map);
  must((mapSnapshot()?.digest??null)===effect.map);
  if(effect.map)must(readCorrespondence(mapFile,{...target,providerSha256:effect.after})?.enabled);
 }
 function published(){
  persisted!.checkFiles();artifacts!.assertFilesCurrentSync();verifyMap();checkBytes(node,effect.after);
 }
 return {effect,check,published,verify:validation.verify,commit(retire:()=>void){
  validation.assertVerified();check();
  const current=read(paths.file);
  let staged:ReturnType<typeof stageSettingsFile>|undefined,history:ReturnType<typeof stageSettingsFile>|undefined,next:Buffer|undefined;
  try{
   must(current.identity===initial.identity&&sha(current.bytes)===initialDigest);
   const plan=prepare(current.bytes);next=plan.next;must(isDeepStrictEqual(plan.effect,effect));
   if(!effect.resume){
    staged=stageSettingsFile(paths.root,next,maxBytes,parents);
    const test=read(staged.temporary);
    try{parseCredentials(test.bytes,target);}finally{test.bytes.fill(0);}
   }
   if(plan.map&&!effect.mapReady){
    history=stageSettingsFile(paths.root,plan.map,portableBytes,parents);
    must(readCorrespondence(history.temporary,plan.after)?.enabled);
   }
   check();retire();
   // Publish history first. A partial pair fails the existing strict reader
   // until the same setting is explicitly confirmed and committed again.
   source.files();topology(!!priorMap);checkBytes(initial.node,initialDigest);
   must(isDeepStrictEqual(mapSnapshot(),priorMap));
   if(history)history.move(mapFile);
   else if(!plan.map&&priorMap)fs.unlinkSync(mapFile); // No surviving keys.
   if(plan.map||priorMap){
    syncDirectory(paths.slot);syncDirectory(paths.root);verifyMap();
   }
   source.files();checkBytes(initial.node,initialDigest);
   if(staged)node=staged.move(paths.file);
   syncDirectory(paths.slot);syncDirectory(paths.root);published();
  }finally{current.bytes.fill(0);next?.fill(0);history?.remove();staged?.remove();}
 }};
}
