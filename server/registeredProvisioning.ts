/** Explicit Identity-owned provisioning; no HTTP/default/startup caller or recovery initializer. */
import fs from 'node:fs/promises';
import path from 'node:path';
import {selectIdentityWriteVersion} from './identityFormat.js';
import {randomBytes,randomUUID,createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {parseIdentityStore,type IdentityStore,type RegisteredAccount} from './identity.js';
import {readContentLayout,inspectPersonalStores} from './contentLayout.js';
import type {RequiredRootBinding} from './identitySelection.js';
import {durableWrite} from './lifecycleStoreIO.js';
import {REGISTERED_LIMITS,REGISTERED_PROFILE,type RegisteredPrincipal} from '../shared/contracts/registeredPrincipals.js';
import {MANAGEMENT_MARKER} from '../shared/contracts/personalManagement.js';
const digest=(bytes:string)=>createHash('sha256').update(bytes).digest('hex');
const encode=(value:unknown)=>JSON.stringify(value,null,2)+'\n';
const remote=()=>({version:1 as const,revision:1,blocked:false,userHandle:randomBytes(32).toString('base64url'),credentials:[],invitations:[]});
async function directory(file:string){const s=await fs.lstat(file);if(!s.isDirectory()||s.isSymbolicLink()||await fs.realpath(file)!==file)throw Error('Unsafe registered directory.');return `${s.dev}:${s.ino}`;}
type FileIdentity=Readonly<{dev:number;ino:number}>;
async function regular(file:string,expected?:FileIdentity){const fd=await fs.open(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);try{const s=await fd.stat();if(!s.isFile()||s.nlink!==1||s.size>REGISTERED_LIMITS.identityBytes)throw Error('Unsafe registered record.');if(expected&&(s.dev!==expected.dev||s.ino!==expected.ino))throw Error('Registered record identity changed.');const bytes=await fd.readFile('utf8'),named=await fs.lstat(file);if(named.isSymbolicLink()||named.dev!==s.dev||named.ino!==s.ino)throw Error('Registered record changed.');return bytes;}finally{await fd.close();}}
async function sync(file:string){const handle=await fs.open(file,'r');try{await handle.sync();}finally{await handle.close();}}
async function exclusive(file:string,bytes:string):Promise<FileIdentity>{const h=await fs.open(file,'wx',0o600);let identity:FileIdentity;try{await h.writeFile(bytes);await h.sync();const s=await h.stat();identity={dev:s.dev,ino:s.ino};}finally{await h.close();}await sync(path.dirname(file));return identity;}

export async function prepareRegisteredProvision(root:string,binding:RequiredRootBinding,current:IdentityStore,displayName:string,authority:()=>void,at:string,actor:IdentityStore['activity'][number]['actor']='local-admin',correlation?:Readonly<{mobileInvitationOperationId:string;assertPublication:()=>void}>){
 authority();binding.assertRoot(root);const layout=readContentLayout(root,2);await inspectPersonalStores(layout);layout.check();
 const config=path.join(binding.selection.configurationDirectory,'config.json'),configBytes=await regular(config);binding.assertConfigurationFile(config,configBytes);
 const selection=JSON.parse(configBytes);if(selection.dataRoot!==root||selection.layoutVersion!==2)throw Error('Registered provisioning selection differs.');
 const identity=path.join(root,'identity'),identityFile=path.join(identity,'store.json'),oldIdentity=await regular(identityFile);
 if(!isDeepStrictEqual(parseIdentityStore(oldIdentity),current)||layout.storeId!==current.storeId)throw Error('Registered Identity differs from writer.');
 if(current.accounts.length>=REGISTERED_LIMITS.accounts||current.revision>=Number.MAX_SAFE_INTEGER)throw Error('Registered resource budget exhausted.');
 const id=('person_'+randomBytes(16).toString('hex')) as RegisteredPrincipal,partitionId=randomUUID();
 if((current.accounts.some(a=>a.id===id)||layout.partitions!.some(p=>p.partitionId===partitionId)))throw Error('Registered identifier collision.');
 const account:RegisteredAccount={id:id as RegisteredPrincipal,template:'User',displayName,lifecycle:'pending-confirmation',reason:null,hold:null,revision:1,partitionId,remote:remote()};
 const draft:IdentityStore={...structuredClone(current),schemaVersion:4 as IdentityStore['schemaVersion'],remote:structuredClone(current.remote??remote()),management:structuredClone(current.management??MANAGEMENT_MARKER),revision:current.revision+1,accounts:[...structuredClone(current.accounts),...(account?[account]:[])],activity:[...structuredClone(current.activity),{id:randomUUID(),at,actor,kind:'account-provisioned',target:id,result:'confirmed'}].slice(-200) as IdentityStore['activity']};
 // Correlation is part of the canonical draft BEFORE encoding/hashing the existing publication marker.
 if(correlation){const receipt=draft.mobileInvitations?.find(r=>r.operationId===correlation.mobileInvitationOperationId);if(!receipt||receipt.stage!=='key-issued'||receipt.targetId!==null)throw Error('Invitation provisioning correlation changed.');receipt.targetId=id;receipt.stage='person-created';}
 // Connection08: the same single write-version rule the writer applies (max(read, 4, event)), so finish() bytes match.
 draft.schemaVersion=selectIdentityWriteVersion(current,draft);
 // Keep the live writer in the same canonical representation used by fresh readers and capture.
 const next=parseIdentityStore(encode(draft)),encodedIdentity=encode(next);
 const descriptorFile=path.join(root,'content-layout.json'),oldDescriptor=await regular(descriptorFile),previous=JSON.parse(oldDescriptor);
 const descriptor=encode({...previous,version:2,revision:previous.revision+1,partitions:[...previous.partitions,{principal:id,relativePath:'personal/'+partitionId,partitionId,profile:REGISTERED_PROFILE}]});
 if(Buffer.byteLength(descriptor)>REGISTERED_LIMITS.descriptorBytes)throw Error('Registered descriptor budget exhausted.');
 const parent=path.join(root,'personal'),folder=path.join(parent,partitionId),marker=path.join(root,'.zeroos-layout-incomplete.json');
 try{await fs.lstat(folder);throw Error('Registered target already exists.');}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;}
 const stamps=await Promise.all([root,parent,identity,binding.selection.configurationDirectory].map(async p=>[p,await directory(p)] as const));
 const records=new Map<string,string>([
  ['partition.json',encode({version:2,kind:'zeroos-content-partition',principal:id,storeId:current.storeId,partitionId})],
  ['conversations/user.json',encode({schemaVersion:1,revision:0,access:'user',currentId:'',conversations:[],savedAt:1})],
  ['projects/index.json',encode({schemaVersion:4,revision:0,projects:[],savedAt:1})],
 ]);
 const markerBytes=encode({version:2,kind:'zeroos-registered-provision',operationId:correlation?.mobileInvitationOperationId??randomUUID(),storeId:current.storeId,principal:id,partitionId,previousIdentitySha256:digest(oldIdentity),nextIdentitySha256:digest(encodedIdentity),previousDescriptorSha256:digest(oldDescriptor)});
 let publishing=false,markerIdentity:FileIdentity|undefined;
 const check=async()=>{
  const authorize=publishing&&correlation?correlation.assertPublication:authority;
  authorize();
  for(const [p,stamp]of stamps){if(await directory(p)!==stamp)throw Error('Registered directory changed.');authorize();}
  if(await regular(config)!==configBytes)throw Error('Registered configuration changed.');authorize();
  if(publishing){if(!markerIdentity||await regular(marker,markerIdentity)!==markerBytes)throw Error('Registered publication marker changed.');authorize();}
 };
 return {account,next,
  async publish(){
   await check();layout.check();if(await regular(identityFile)!==oldIdentity||await regular(descriptorFile)!==oldDescriptor)throw Error('Registered source changed before publication.');
   // Once this durable fence exists, every exception preserves all partial bytes.
   markerIdentity=await exclusive(marker,markerBytes);publishing=true;await check();
   await fs.mkdir(folder,{mode:0o700});await sync(parent);
   for(const name of ['conversations','projects']){await check();await fs.mkdir(path.join(folder,name),{mode:0o700});await sync(folder);}
   for(const [name,bytes]of records){await check();await directory(folder);await directory(path.dirname(path.join(folder,name)));await exclusive(path.join(folder,name),bytes);}
   await check();await durableWrite(root,'content-layout.json',descriptor);await check();
  },
  async finish(bytes:string){
   await check();if(bytes!==encodedIdentity||await regular(identityFile)!==encodedIdentity||await regular(descriptorFile)!==descriptor||await regular(marker,markerIdentity)!==markerBytes)throw Error('Registered publication correspondence differs.');
   await directory(folder);for(const [name,value]of records){await directory(path.dirname(path.join(folder,name)));if(await regular(path.join(folder,name))!==value)throw Error('Registered partition changed.');}
   // Remove only this operation's completed fence; never a failed predecessor's marker.
   await check();await fs.unlink(marker);publishing=false;await sync(root);readContentLayout(root,2).check();authority();
  },
 };
}
