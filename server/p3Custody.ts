/** Fixed separate-service custody. Identity authorizes publication; this module never opens Identity or starts services. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash,createPrivateKey,randomBytes,randomUUID,X509Certificate} from 'node:crypto';
import type {RequiredRootBinding} from './identitySelection.js';
import type {P3Artifacts} from './p3Artifacts.js';
import type {P3ApplicationInput} from './p3Application.js';
import {captureP3ChildConfig,type P3ChildConfig} from './p3ChildConfig.js';
import {parseP3Json} from './p3HttpProtocol.js';
import {bindP3Tls,type P3TlsProvider} from './p3TlsBinding.js';
import {runP3Setup} from './p3Setup.js';
import {parseP3EnrollmentReservation,runP3Enrollment,encodeP3Enrollment,type P3EnrollmentRequest} from './p3Enrollment.js';

export class P3CustodyUnavailable extends Error{constructor(){super('Phone service custody unavailable.');}}
const must=(ok:unknown):void=>{if(!ok)throw new P3CustodyUnavailable();};
const sha=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const origin='https://zeroos.home.arpa' as const;
const materialNames=['ca.pem','ca-key.pem','leaf.pem','leaf-key.pem'] as const;
/** Option A (setup/renew.go): a renewed [leaf, key] under the same CA. Never part of bundle.json, so the custody
 *  record hash (custodySha256 in invite and self-delete bindings) and the CA pin never change on renewal. */
import {P3_LEAF_RENEWAL,P3_LEAF_RENEWAL_TEMP,P3_LEAF_RENEWAL_REJECTED,P3_LEAF_RENEWAL_REJECTED_MAX} from './p3LeafRenewal.js';
type Material=Record<typeof materialNames[number],string>;
type Intent={schema:1;storeId:string;serverId:string;generation:string};
export type P3Node=Omit<P3ChildConfig,'directory'|'serviceId'>;
type Bundle=Intent&{state:'prepared'|'configured';origin:typeof origin;material:Material;node?:P3Node};
export type P3CustodyView={state:'absent'|'unavailable'}|{state:'prepared'|'configured';recordSha256:string;serverId:string;generation:string;origin:typeof origin;caPin:string;expiresAt:string;node?:P3Node;enrollment?:'attempted'};
function exact(v:unknown,keys:readonly string[]):v is Record<string,unknown>{return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).sort().join(',')===[...keys].sort().join(',');}
function intent(v:unknown,storeId:string):Intent{
 must(exact(v,['schema','storeId','serverId','generation']));const x=v as Intent;
 must(x.schema===1&&x.storeId===storeId&&typeof storeId==='string'&&storeId.length>0&&storeId.length<=80&&/^srv[a-z2-7]{16}$/.test(x.serverId)&&/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(x.generation));return Object.freeze({...x});
}
export function p3CustodyPaths(binding:RequiredRootBinding,storeId:string){
 const base=binding.selection.workspaceParent,root=path.join(base,'.zeroos-p3'),slot=path.join(root,sha(storeId));
 must(path.isAbsolute(base)&&path.normalize(base)===base&&Buffer.byteLength(base)<=72&&storeId.length>0&&storeId.length<=80);
 for(const other of [binding.selection.root,binding.selection.configurationDirectory])must(other!==root&&!root.startsWith(other+path.sep)&&!other.startsWith(root+path.sep));
 return Object.freeze({base,root,slot,node:path.join(slot,'node'),control:path.join(base,'p3-control')});
}
/** Namespace presence alone causes a validated Identity pre-read. It does not select a store. */
export function hasP3Custody(binding:RequiredRootBinding):boolean{return fs.lstatSync(path.join(binding.selection.workspaceParent,'.zeroos-p3'),{throwIfNoEntry:false})!==undefined;}
function dir(file:string,privateMode=true):string{
 const s=fs.lstatSync(file);must(s.isDirectory()&&!s.isSymbolicLink()&&s.uid===process.getuid?.()&&(!privateMode||(s.mode&0o777)===0o700)&&fs.realpathSync(file)===file);return [s.dev,s.ino,s.uid,s.mode].join(':');
}
function stat(file:string,max:number):fs.Stats{
 const s=fs.lstatSync(file);must(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1&&s.uid===process.getuid?.()&&(s.mode&0o777)===0o600&&s.size>0&&s.size<=max&&fs.realpathSync(file)===file);return s;
}
function contents(slot:string){const handle=fs.opendirSync(slot),names:string[]=[];try{for(let item=handle.readSync();item;item=handle.readSync()){names.push(item.name);must(names.length<=10+P3_LEAF_RENEWAL_REJECTED_MAX);}}finally{handle.closeSync();}
 // C-N1: bad renewals moved aside (p3LeafRenewal.ts moveAside) are tolerated, never read, never backed up.
 const aside=names.filter(n=>P3_LEAF_RENEWAL_REJECTED.test(n));must(aside.length<=P3_LEAF_RENEWAL_REJECTED_MAX);
 must(names.sort().join(',')===['intent.json','bundle.json','node',...materialNames,...['node-enrollment.json',P3_LEAF_RENEWAL,P3_LEAF_RENEWAL_TEMP].filter(n=>names.includes(n)),...aside].sort().join(','));return names.includes('node-enrollment.json');}
const fact=(s:fs.Stats)=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');
function read(file:string,max:number){
 const before=stat(file,max),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{must(fact(fs.fstatSync(fd))===fact(before));const bytes=fs.readFileSync(fd);must(bytes.length===before.size&&fact(fs.fstatSync(fd))===fact(before)&&fact(stat(file,max))===fact(before));return {bytes,identity:fact(before)};}finally{fs.closeSync(fd);}
}
/** Enrollment receipt identity and bytes come from this one descriptor; never round its inode. */
function readEnrollmentMarker(file:string){
 const markerFact=(s:fs.BigIntStats)=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
 const current=()=>{const s=fs.lstatSync(file,{bigint:true});must(s.isFile()&&!s.isSymbolicLink()&&s.nlink===1n&&s.uid===BigInt(process.getuid?.()??-1)&&(s.mode&0o777n)===0o600n&&s.size>0n&&s.size<=1024n&&fs.realpathSync(file)===file);return s;};
 const before=current(),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{const opened=fs.fstatSync(fd,{bigint:true}),identity=markerFact(opened);must(identity===markerFact(before));const bytes=fs.readFileSync(fd);
  must(BigInt(bytes.length)===opened.size&&markerFact(fs.fstatSync(fd,{bigint:true}))===identity&&markerFact(current())===identity);
  return Object.freeze({bytes,identity,device:String(opened.dev),inode:String(opened.ino)});
 }finally{fs.closeSync(fd);}
}
function parse(bytes:Buffer,max:number){try{return parseP3Json(bytes,max,true);}catch{throw new P3CustodyUnavailable();}}
function node(value:unknown,paths:ReturnType<typeof p3CustodyPaths>,serverId:string):P3Node{
 must(exact(value,['tailnetId','selfStableId','selfKey','hostname','controlUrl']));
 try{const {directory:_directory,serviceId:_id,...publicNode}=captureP3ChildConfig({...value as P3Node,directory:paths.node,serviceId:serverId},serverId);return Object.freeze(publicNode);}catch{throw new P3CustodyUnavailable();}
}
function bundle(bytes:Buffer,storeId:string,paths:ReturnType<typeof p3CustodyPaths>):Bundle{
 const v=parse(bytes,8192);must(v&&typeof v==='object');const x=v as Bundle;
 must(exact(v,['schema','storeId','serverId','generation','state','origin','material',...(x.state==='configured'?['node']:[])]));
 const head=intent({schema:x.schema,storeId:x.storeId,serverId:x.serverId,generation:x.generation},storeId);
 must((x.state==='prepared'||x.state==='configured')&&x.origin===origin&&exact(x.material,materialNames)&&Object.values(x.material).every(v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v)));
 return Object.freeze({...head,state:x.state,origin,material:Object.freeze({...x.material}),...(x.state==='configured'?{node:node(x.node,paths,x.serverId)}:{})});
}
/** The renewed pair, verified to be a leaf issued by this CA with the original leaf's profile. Absent: undefined. */
function renewal(slot:string,ca:X509Certificate,original:X509Certificate){
 const file=path.join(slot,P3_LEAF_RENEWAL);if(!fs.lstatSync(file,{throwIfNoEntry:false}))return undefined;
 const {bytes,identity}=read(file,65536+16384);
 try{
  const pair=/^(-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----\r?\n)(-----BEGIN PRIVATE KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PRIVATE KEY-----\r?\n)$/.exec(bytes.toString('utf8'));
  must(pair);const leaf=new X509Certificate(pair![1]);
  must(!leaf.ca&&leaf.checkIssued(ca)&&leaf.verify(ca.publicKey)&&leaf.publicKey.asymmetricKeyType==='ec'&&leaf.publicKey.asymmetricKeyDetails?.namedCurve==='prime256v1'&&leaf.subjectAltName===original.subjectAltName&&JSON.stringify(leaf.keyUsage)===JSON.stringify(original.keyUsage)&&leaf.checkPrivateKey(createPrivateKey(pair![2])));
  return {certificate:pair![1],privateKey:pair![2],identity,from:Date.parse(leaf.validFrom),until:Date.parse(leaf.validTo)};
 }finally{bytes.fill(0);}
}
function material(slot:string,all:boolean){
 const captured=materialNames.map(name=>{const file=path.join(slot,name),max=name.endsWith('-key.pem')?16384:65536;
  // Runtime checks CA-key custody without opening its private contents.
  return {name,file,max,...(all||name!=='ca-key.pem'?read(file,max):{identity:fact(stat(file,max)),bytes:undefined})};});
 const values=Object.fromEntries(captured.filter(x=>x.bytes).map(x=>[x.name,x.bytes!.toString('utf8')])) as Record<typeof materialNames[number],string>;
 const ca=new X509Certificate(values['ca.pem']),leaf=new X509Certificate(values['leaf.pem']);
 must(ca.publicKey.asymmetricKeyType==='ec'&&ca.publicKey.asymmetricKeyDetails?.namedCurve==='prime256v1'&&leaf.publicKey.asymmetricKeyType==='ec'&&leaf.publicKey.asymmetricKeyDetails?.namedCurve==='prime256v1'&&leaf.subjectAltName==='DNS:zeroos.home.arpa'&&JSON.stringify(leaf.keyUsage)===JSON.stringify(['1.3.6.1.5.5.7.3.1']));
 if(all)must(ca.checkPrivateKey(createPrivateKey(values['ca-key.pem'])));
 // C-N1: a bad renewal (invalid, not later than setup's leaf, not time-valid, or not from this CA) is never served and
 // no longer takes the link down: setup's leaf is served while it is itself valid (status 'failed' comes from the
 // renewal check, which moves the file aside). With setup's leaf also invalid or expired, custody stays fail-closed.
 let renewed:ReturnType<typeof renewal>,refused=false;try{renewed=renewal(slot,ca,leaf);}catch{refused=true;}
 const now=Date.now();if(renewed&&!(renewed.until>Date.parse(leaf.validTo)&&now>=renewed.from&&now<renewed.until)){renewed=undefined;refused=true;}
 if(refused)must(now>=Date.parse(leaf.validFrom)&&now<Date.parse(leaf.validTo));
 const served=renewed??{certificate:values['leaf.pem'],privateKey:values['leaf-key.pem'],until:Date.parse(leaf.validTo)};
 const provider={caCertificate:values['ca.pem'],certificate:served.certificate,privateKey:served.privateKey,valid:()=>true,onInvalidated:()=>()=>{}};
 const verified=bindP3Tls(provider,'zeroos.home.arpa');
 // Exact identity of the four setup files only; the renewal pair may be replaced while serving (option A).
 const check=()=>{for(const x of captured)must(fact(stat(x.file,x.max))===x.identity);};check();
 /** The leaf to serve now: a newly installed renewal is read once per file change and verified against this CA. */
 let last=renewed?.identity,current={certificate:served.certificate,privateKey:served.privateKey},until=served.until;
 const serving=()=>{
  try{const s=fs.lstatSync(path.join(slot,P3_LEAF_RENEWAL),{throwIfNoEntry:false}),id=s?fact(s):undefined;
   if(id!==undefined&&id!==last){last=id;const next=renewal(slot,ca,leaf);if(next&&next.until>until){current={certificate:next.certificate,privateKey:next.privateKey};until=next.until;}}
  }catch{/* Keep serving the current leaf; the renewal check reports failure separately. */}
  return Object.freeze({...current});
 };
 return {captured,values,served,pin:verified.pin,expiresAt:new Date(Math.min(Date.parse(ca.validTo),served.until)).toISOString(),check,serving};
}
function tlsProvider(values:Record<typeof materialNames[number],string>,check:()=>void,serving:()=>Readonly<{certificate:string;privateKey:string}>,served:Readonly<{certificate:string;privateKey:string}>):P3TlsProvider{
 let terminal=false,timer:ReturnType<typeof setInterval>|undefined;const listeners=new Set<()=>void>();
 const invalidate=()=>{if(terminal)return;terminal=true;clearInterval(timer);timer=undefined;for(const listener of [...listeners])listener();};
 const valid=()=>{if(terminal)return false;try{check();return true;}catch{invalidate();return false;}};
 return Object.freeze({caCertificate:values['ca.pem'],certificate:served.certificate,privateKey:served.privateKey,valid,current:serving,onInvalidated(listener:()=>void){
  must(typeof listener==='function');const wasTerminal=terminal;listeners.add(listener);if(wasTerminal)listener();else if(valid()&&!timer){timer=setInterval(valid,1000);timer.unref?.();}
  let removed=false;return()=>{if(removed)return;removed=true;listeners.delete(listener);if(!listeners.size){clearInterval(timer);timer=undefined;}};
 }});
}
export function readP3Custody(binding:RequiredRootBinding,storeId:string,artifacts:P3Artifacts){
 binding.assertRoot(binding.selection.root);artifacts.assertCurrentSync();
 return readCustodySlot(binding,storeId,artifacts,p3CustodyPaths(binding,storeId));
}
function readCustodySlot(binding:RequiredRootBinding,storeId:string,artifacts:P3Artifacts,paths:ReturnType<typeof p3CustodyPaths>){
 try{
  const base=dir(paths.base,false);
  if(!fs.lstatSync(paths.root,{throwIfNoEntry:false}))return null;
  const namespace=dir(paths.root);if(!fs.lstatSync(paths.slot,{throwIfNoEntry:false}))return null;
  const attempted=contents(paths.slot);const slot=dir(paths.slot),reservation=read(path.join(paths.slot,'intent.json'),1024),reserved=intent(parse(reservation.bytes,1024),storeId),record=read(path.join(paths.slot,'bundle.json'),8192),selected=bundle(record.bytes,storeId,paths);
  must(JSON.stringify(reserved)===JSON.stringify(intent({schema:selected.schema,storeId:selected.storeId,serverId:selected.serverId,generation:selected.generation},storeId)));
  const enrollment=attempted?read(path.join(paths.slot,'node-enrollment.json'),1024):undefined;
  if(enrollment){const value=parseP3EnrollmentReservation(enrollment.bytes);must(value.storeId===storeId&&value.serverId===selected.serverId&&value.generation===selected.generation&&(!selected.node||(value.expectedTailnetId===selected.node.tailnetId&&value.hostname===selected.node.hostname)));}
  const trust=material(paths.slot,false);for(const x of trust.captured)if(x.bytes)must(sha(x.bytes)===selected.material[x.name]);
  const checkFiles=()=>{try{must(dir(paths.base,false)===base&&dir(paths.root)===namespace&&dir(paths.slot)===slot);must(fact(stat(path.join(paths.slot,'intent.json'),1024))===reservation.identity&&fact(stat(path.join(paths.slot,'bundle.json'),8192))===record.identity);trust.check();if(enrollment)must(fact(stat(path.join(paths.slot,'node-enrollment.json'),1024))===enrollment.identity);}catch{throw new P3CustodyUnavailable();}};
  const check=()=>{binding.assertRoot(binding.selection.root);artifacts.assertCurrentSync();checkFiles();};checkFiles();
  // 69167: TLS validity is polled while registered publications run; it must not recurse into ordinary content layout.
  const custodyCheck=()=>{binding.assertRoot(binding.selection.root);artifacts.assertCustodyCurrentSync();checkFiles();};
  const view:P3CustodyView=Object.freeze({state:selected.state,recordSha256:sha(record.bytes),serverId:selected.serverId,generation:selected.generation,origin,caPin:trust.pin,expiresAt:trust.expiresAt,...(selected.node?{node:selected.node}:enrollment?{enrollment:'attempted' as const}:{})});
  const tls=tlsProvider(trust.values,custodyCheck,trust.serving,trust.served);
  const input: P3ApplicationInput|undefined=selected.node?Object.freeze({service:{serverId:selected.serverId,origin},controlDirectory:paths.control,helper:artifacts.helper,child:{executable:artifacts.child,args:[],config:captureP3ChildConfig({...selected.node,directory:paths.node,serviceId:selected.serverId},selected.serverId)},tls}):undefined;
  return Object.freeze({view,record:selected,paths,check,checkFiles,input,enrollment});
 }catch(error){if(error instanceof P3CustodyUnavailable)throw error;throw new P3CustodyUnavailable();}
}
export async function verifyP3PortableSlot(binding:RequiredRootBinding,storeId:string,artifacts:P3Artifacts,stage:string){
 const selected=path.join(binding.selection.configurationDirectory,path.basename(stage));
 if(selected!==stage||!/^\.portable-custody-[0-9a-f-]{36}$/.test(path.basename(stage)))throw new P3CustodyUnavailable();
 const root=path.join(stage,'.zeroos-p3'),slot=path.join(root,sha(storeId));
 const paths={base:stage,root,slot,node:path.join(slot,'node'),control:path.join(stage,'p3-control')};
 const custody=readCustodySlot(binding,storeId,artifacts,paths);
 if(!custody||custody.view.state!=='configured'||!custody.input?.child.config)throw new P3CustodyUnavailable();
 const complete=material(slot,true);
 try{
  for(const entry of complete.captured)if(!entry.bytes||sha(entry.bytes)!==custody.record.material[entry.name])throw new P3CustodyUnavailable();
  await runP3Setup(artifacts.setup,{operation:'check-state',config:custody.input.child.config});
  complete.check();custody.check();
  return custody;
 }finally{for(const entry of complete.captured)entry.bytes?.fill(0);}
}
export async function captureP3Portable(binding:RequiredRootBinding,storeId:string,artifacts:P3Artifacts,write:(name:string,bytes:Buffer)=>void,stateFile:number){
 const custody=readP3Custody(binding,storeId,artifacts);
 if(!custody||custody.view.state!=='configured'||!custody.input?.child.config)throw new P3CustodyUnavailable();
 const {paths,record}=custody;
 const complete=material(paths.slot,true);
 const names:[string,number][]=[['intent.json',1024],['bundle.json',8192]];
 if(custody.enrollment)names.push(['node-enrollment.json',1024]);
 const records=names.map(([name,limit])=>({name,limit,...read(path.join(paths.slot,name),limit)}));
 try{
  custody.check();complete.check();
  for(const entry of complete.captured){
   if(!entry.bytes||sha(entry.bytes)!==record.material[entry.name])throw new P3CustodyUnavailable();
   write(entry.name,entry.bytes);
  }
  for(const entry of records){
   if((entry.name==='bundle.json'&&sha(entry.bytes)!==custody.view.recordSha256)||fact(stat(path.join(paths.slot,entry.name),entry.limit))!==entry.identity)throw new P3CustodyUnavailable();
   write(entry.name,entry.bytes);
  }
  await runP3Setup(artifacts.setup,{operation:'capture-state',config:custody.input.child.config,destination:stateFile});
  custody.check();complete.check();
  for(const entry of records)if(fact(stat(path.join(paths.slot,entry.name),entry.limit))!==entry.identity)throw new P3CustodyUnavailable();
  return custody;
 }finally{
  for(const entry of complete.captured)entry.bytes?.fill(0);
  for(const entry of records)entry.bytes.fill(0);
 }
}
function syncDirectory(file:string){const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_DIRECTORY|fs.constants.O_NOFOLLOW);try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}}
function exclusive(file:string,value:Buffer|string){
 const bytes=Buffer.from(value),fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,bytes);const identity=fact(fs.fstatSync(fd));fs.fsyncSync(fd);
  const current=read(file,bytes.length);must(fact(fs.fstatSync(fd))===identity&&current.identity===identity&&current.bytes.equals(bytes));
  return Object.freeze({bytes,identity});
 }finally{fs.closeSync(fd);}
}
function ensureDirectory(file:string){if(!fs.lstatSync(file,{throwIfNoEntry:false})){fs.mkdirSync(file,{mode:0o700});syncDirectory(path.dirname(file));}return dir(file);}
export function planP3Custody(binding:RequiredRootBinding,storeId:string,artifacts:P3Artifacts,operation:'prepare'|'configure'|'enroll',publicNode?:unknown,signal?:AbortSignal){
 const paths=p3CustodyPaths(binding,storeId),initial=readP3Custody(binding,storeId,artifacts),base=dir(paths.base,false);
 must(operation==='prepare'?initial===null:initial?.record.state==='prepared'&&!initial.enrollment);
 const alphabet='abcdefghijklmnopqrstuvwxyz234567',serverId=initial?.record.serverId??'srv'+[...randomBytes(16)].map(x=>alphabet[x&31]).join(''),generation=initial?.record.generation??randomUUID();
 const reservation:Intent=Object.freeze({schema:1,storeId,serverId,generation});let selectedNode=operation==='configure'?node(publicNode,paths,serverId):undefined;
 const enrollment=operation==='enroll'?publicNode as {expectedTailnetId:string;authKey:string}:undefined;
 const enrollmentBytes=enrollment?Buffer.from(JSON.stringify({...reservation,expectedTailnetId:enrollment.expectedTailnetId,hostname:'zeroos-'+serverId})):undefined;
 const enrollmentRequest:P3EnrollmentRequest|undefined=enrollmentBytes?{...parseP3EnrollmentReservation(enrollmentBytes),directory:paths.node,reservationBase64url:enrollmentBytes.toString('base64url'),authKey:enrollment!.authKey}:undefined;
 if(enrollmentRequest){must(artifacts.enroll);encodeP3Enrollment(enrollmentRequest);}
 let enrolledReceipt:ReturnType<typeof readEnrollmentMarker>|undefined;
 const check=()=>{binding.assertRoot(binding.selection.root);artifacts.assertCurrentSync();must(dir(paths.base,false)===base);if(initial){initial.check();must(!fs.lstatSync(path.join(paths.slot,'node-enrollment.json'),{throwIfNoEntry:false}));}else must(!fs.lstatSync(paths.slot,{throwIfNoEntry:false}));};check();
 let started=false,publishedCheck:(()=>void)|undefined;
 const proposal:Readonly<{operation:typeof operation;serverId:string;generation:string;origin:typeof origin;node?:P3Node;expectedTailnetId?:string;hostname?:string;invocation?:string}>={operation,serverId,generation,origin,...(selectedNode?{node:selectedNode}:enrollmentRequest?{expectedTailnetId:enrollmentRequest.expectedTailnetId,hostname:enrollmentRequest.hostname,invocation:randomUUID()}:{})};
 return Object.freeze({proposal,check,published:()=>{must(publishedCheck);publishedCheck!();},async publish(frontier:()=>void):Promise<P3CustodyView>{
  must(!started);check();started=true;await artifacts.assertCurrent();check();frontier();
  const namespace=ensureDirectory(paths.root);let slot:string,reserved:ReturnType<typeof exclusive>;
  if(operation==='prepare'){
   fs.mkdirSync(paths.slot,{mode:0o700});slot=dir(paths.slot);reserved=exclusive(path.join(paths.slot,'intent.json'),JSON.stringify(reservation));syncDirectory(paths.slot);syncDirectory(paths.root);
   await runP3Setup(artifacts.setup,{operation:'prepare',directory:paths.slot});
   frontier();artifacts.assertCurrentSync();must(dir(paths.root)===namespace&&dir(paths.slot)===slot&&read(path.join(paths.slot,'intent.json'),1024).identity===reserved.identity);
  }else{slot=dir(paths.slot);reserved=read(path.join(paths.slot,'intent.json'),1024);
   if(enrollmentRequest){const completed=await runP3Enrollment(artifacts.enroll!,enrollmentRequest,signal,()=>{frontier();initial!.check();artifacts.assertCurrentSync();},paths.control);
    const current=readEnrollmentMarker(path.join(paths.slot,'node-enrollment.json'));
    must(current.bytes.equals(enrollmentBytes!)&&sha(current.bytes)===completed.reservation.sha256&&current.device===completed.reservation.device&&current.inode===completed.reservation.inode);enrolledReceipt=current;selectedNode=node(completed.node,paths,serverId);
   }
   await runP3Setup(artifacts.setup,{operation:'check-state',config:captureP3ChildConfig({...selectedNode!,directory:paths.node,serviceId:serverId},serverId)});frontier();initial!.check();
  }
  const trust=material(paths.slot,true),hashes=Object.fromEntries(trust.captured.map(x=>[x.name,sha(x.bytes!)])) as Material;
  if(initial)must(materialNames.every(name=>hashes[name]===initial.record.material[name]));
  const nodeDirectory=ensureDirectory(paths.node),control=ensureDirectory(paths.control);
  const selected:Bundle={...reservation,state:operation==='prepare'?'prepared':'configured',origin,material:hashes,...(selectedNode?{node:selectedNode}:{})},bytes=JSON.stringify(selected);must(Buffer.byteLength(bytes)<=8192);
  const temp=path.join(paths.slot,'bundle.json.tmp-'+randomUUID()),staged=exclusive(temp,bytes);
  const current=()=>{must(dir(paths.base,false)===base&&dir(paths.root)===namespace&&dir(paths.slot)===slot&&dir(paths.node)===nodeDirectory&&dir(paths.control)===control);trust.check();const currentIntent=read(path.join(paths.slot,'intent.json'),1024);must(currentIntent.identity===reserved.identity&&currentIntent.bytes.equals(reserved.bytes));if(enrolledReceipt){const now=readEnrollmentMarker(path.join(paths.slot,'node-enrollment.json'));must(now.device===enrolledReceipt.device&&now.inode===enrolledReceipt.inode&&now.identity===enrolledReceipt.identity&&now.bytes.equals(enrolledReceipt.bytes));}else must(!fs.lstatSync(path.join(paths.slot,'node-enrollment.json'),{throwIfNoEntry:false}));};
  frontier();artifacts.assertCurrentSync();current();const currentStage=read(temp,8192);must(currentStage.identity===staged.identity&&currentStage.bytes.equals(staged.bytes));if(initial)initial.check();else must(!fs.lstatSync(path.join(paths.slot,'bundle.json'),{throwIfNoEntry:false}));
  // No ordinary binding assertion is legal after this prospective frontier.
  binding.retireConfiguration();fs.renameSync(temp,path.join(paths.slot,'bundle.json'));syncDirectory(paths.slot);
  const published=read(path.join(paths.slot,'bundle.json'),8192);must(published.bytes.equals(staged.bytes)&&published.identity.split(':').slice(0,2).join(':')===staged.identity.split(':').slice(0,2).join(':'));
  publishedCheck=()=>{current();const now=read(path.join(paths.slot,'bundle.json'),8192);must(now.identity===published.identity&&now.bytes.equals(published.bytes));};publishedCheck();
  return Object.freeze({state:selected.state,recordSha256:sha(published.bytes),serverId,generation,origin,caPin:trust.pin,expiresAt:trust.expiresAt,...(selectedNode?{node:selectedNode}:{})});
 }});
}
/** 205 S8-b (gate 2026-12-07-205-easy-phone-setup §6): whether this store's unfinished-setup folders exist. Presence only. */
export function p3SlotPresence(binding:RequiredRootBinding,storeId:string,providerSlot:string){
 const paths=p3CustodyPaths(binding,storeId),present=(p:string)=>fs.lstatSync(p,{throwIfNoEntry:false})!==undefined;
 return {p3:present(paths.slot),bundle:present(path.join(paths.slot,'bundle.json')),provider:present(providerSlot)};
}
/** 205 S8-b Connect (gate §5.7 steps a, b, d, e, f, h): reserve, prepare and join exactly as 'prepare' then 'enroll' do, but
 *  STAGE the configured bundle.json for the caller's single retirement. Never retires, renames over, repairs or deletes. The
 *  serverId is fixed at plan time so the confirmed policy still names this exact reservation. */
export function planP3ConnectCustody(binding:RequiredRootBinding,storeId:string,artifacts:P3Artifacts,signal?:AbortSignal){
 const paths=p3CustodyPaths(binding,storeId),base=dir(paths.base,false);
 const alphabet='abcdefghijklmnopqrstuvwxyz234567',serverId='srv'+[...randomBytes(16)].map(x=>alphabet[x&31]).join(''),generation=randomUUID();
 const reservation:Intent=Object.freeze({schema:1,storeId,serverId,generation});
 const check=()=>{binding.assertRoot(binding.selection.root);artifacts.assertCurrentSync();must(dir(paths.base,false)===base);};check();
 let started=false;
 return Object.freeze({serverId,generation,check,async stage(frontier:()=>void,writePolicy:()=>Promise<void>,mint:()=>Promise<{expectedTailnetId:string;authKey:string}>){
  must(!started);started=true;check();must(!fs.lstatSync(paths.slot,{throwIfNoEntry:false}));await artifacts.assertCurrent();check();frontier();must(artifacts.enroll);
  const namespace=ensureDirectory(paths.root);
  fs.mkdirSync(paths.slot,{mode:0o700});const slot=dir(paths.slot),reserved=exclusive(path.join(paths.slot,'intent.json'),JSON.stringify(reservation));syncDirectory(paths.slot);syncDirectory(paths.root);
  await runP3Setup(artifacts.setup,{operation:'prepare',directory:paths.slot});
  frontier();artifacts.assertCurrentSync();must(dir(paths.root)===namespace&&dir(paths.slot)===slot&&read(path.join(paths.slot,'intent.json'),1024).identity===reserved.identity);
  const prepared=material(paths.slot,true),preparedHashes=Object.fromEntries(prepared.captured.map(x=>[x.name,sha(x.bytes!)])) as Material;
  const preparedCheck=()=>{must(dir(paths.base,false)===base&&dir(paths.root)===namespace&&dir(paths.slot)===slot);prepared.check();const currentIntent=read(path.join(paths.slot,'intent.json'),1024);must(currentIntent.identity===reserved.identity&&currentIntent.bytes.equals(reserved.bytes));};
  // §5.7(c): the prepared slot is recoverable before asking the provider to save policy.
  preparedCheck();await writePolicy();frontier();preparedCheck();
  const nodeDirectory=ensureDirectory(paths.node),control=ensureDirectory(paths.control);
  const slotCheck=()=>{preparedCheck();must(dir(paths.node)===nodeDirectory&&dir(paths.control)===control);};
  const join=await mint();frontier();slotCheck();
  const enrollmentBytes=Buffer.from(JSON.stringify({...reservation,expectedTailnetId:join.expectedTailnetId,hostname:'zeroos-'+serverId}));
  const request:P3EnrollmentRequest={...parseP3EnrollmentReservation(enrollmentBytes),directory:paths.node,reservationBase64url:enrollmentBytes.toString('base64url'),authKey:join.authKey};encodeP3Enrollment(request);
  const completed=await runP3Enrollment(artifacts.enroll!,request,signal,()=>{frontier();slotCheck();artifacts.assertCurrentSync();},paths.control);
  const receipt=readEnrollmentMarker(path.join(paths.slot,'node-enrollment.json'));
  must(receipt.bytes.equals(enrollmentBytes)&&sha(receipt.bytes)===completed.reservation.sha256&&receipt.device===completed.reservation.device&&receipt.inode===completed.reservation.inode);
  const selectedNode=node(completed.node,paths,serverId);must(selectedNode.tailnetId===join.expectedTailnetId);
  await runP3Setup(artifacts.setup,{operation:'check-state',config:captureP3ChildConfig({...selectedNode,directory:paths.node,serviceId:serverId},serverId)});frontier();slotCheck();
  const trust=material(paths.slot,true),hashes=Object.fromEntries(trust.captured.map(x=>[x.name,sha(x.bytes!)])) as Material;
  must(materialNames.every(name=>hashes[name]===preparedHashes[name]));
  const selected:Bundle={...reservation,state:'configured',origin,material:hashes,node:selectedNode},bytes=JSON.stringify(selected);must(Buffer.byteLength(bytes)<=8192);
  const temp=path.join(paths.slot,'bundle.json.tmp-'+randomUUID()),staged=exclusive(temp,bytes);
  const current=()=>{slotCheck();trust.check();const now=readEnrollmentMarker(path.join(paths.slot,'node-enrollment.json'));must(now.device===receipt.device&&now.inode===receipt.inode&&now.identity===receipt.identity&&now.bytes.equals(receipt.bytes));};
  const view:P3CustodyView=Object.freeze({state:'configured',recordSha256:sha(staged.bytes),serverId,generation,origin,caPin:trust.pin,expiresAt:trust.expiresAt,node:selectedNode});
  let published:ReturnType<typeof read>|undefined;
  return Object.freeze({view,node:selectedNode,
   /** Before retirement: the staged record and everything it names are exactly as built. */
   check(){current();const stage=read(temp,8192);must(stage.identity===staged.identity&&stage.bytes.equals(staged.bytes));must(!fs.lstatSync(path.join(paths.slot,'bundle.json'),{throwIfNoEntry:false}));},
   /** After the caller's one retirement only: the rename, its directory sync and an exact read-back. */
   commit(){must(!published);fs.renameSync(temp,path.join(paths.slot,'bundle.json'));syncDirectory(paths.slot);
    const now=read(path.join(paths.slot,'bundle.json'),8192);must(now.bytes.equals(staged.bytes)&&now.identity.split(':').slice(0,2).join(':')===staged.identity.split(':').slice(0,2).join(':'));published=now;},
   published(){must(published);current();const now=read(path.join(paths.slot,'bundle.json'),8192);must(now.identity===published!.identity&&now.bytes.equals(published!.bytes));},
  });
 }});
}
/** 205 S8-b Start again (gate §6): a person-confirmed MOVE of this store's unfinished slots to
 *  <workspaceParent>/.zeroos-p3-set-aside/<UTC time>/{p3,p3-provider}. Same volume rename; zeroOS never deletes them. */
export function planP3SetAside(binding:RequiredRootBinding,storeId:string,providerSlot:string){
 const paths=p3CustodyPaths(binding,storeId),base=dir(paths.base,false),parent=path.join(paths.base,'.zeroos-p3-set-aside');
 must(path.dirname(path.dirname(providerSlot))===paths.base&&path.basename(providerSlot)===path.basename(paths.slot));
 const capture=(p:string)=>fs.lstatSync(p,{throwIfNoEntry:false})?dir(p):null;
 const slots=[[paths.slot,capture(paths.slot),'p3'],[providerSlot,capture(providerSlot),'p3-provider']] as const;must(slots.some(([,identity])=>identity!==null));
 /** serverIds this Mac's own unfinished files name (intent.json; the saved invite key's binding). Unreadable files name none. */
 const named=(file:string,pick:(v:Record<string,unknown>)=>unknown)=>{try{const {bytes}=read(file,4096);try{const v=parse(bytes,4096) as Record<string,unknown>;const id=pick(v);return typeof id==='string'&&/^srv[a-z2-7]{16}$/.test(id)?[id]:[];}finally{bytes.fill(0);}}catch{return [];}};
 const serverIds=[...new Set([...named(path.join(paths.slot,'intent.json'),v=>v.storeId===storeId?v.serverId:undefined),...named(path.join(providerSlot,'credentials.json'),v=>{const b=v.binding as Record<string,unknown>|undefined;return b&&typeof b==='object'&&b.storeId===storeId?b.serverId:undefined;})])];
 const check=()=>{binding.assertRoot(binding.selection.root);must(dir(paths.base,false)===base);for(const [p,identity] of slots)must(capture(p)===identity);};check();
 let target:string|null=null;
 const published=()=>{
  must(target!==null&&dir(paths.base,false)===base);
  for(const [p,identity,name] of slots){
   must(!fs.lstatSync(p,{throwIfNoEntry:false}));
   if(identity!==null)must(dir(path.join(target!,name))===identity);
  }
 };
 return Object.freeze({serverIds,check,published,move(){
  check();
  const parentIdentity=ensureDirectory(parent);
  const stamp=new Date().toISOString().replace(/[-:]/g,'').replace('.','-');
  target=path.join(parent,stamp+'-'+randomUUID());
  fs.mkdirSync(target,{mode:0o700});syncDirectory(parent);
  const targetIdentity=dir(target);
  for(const [p,identity,name] of slots)if(identity!==null){
   must(dir(parent)===parentIdentity&&dir(target)===targetIdentity&&dir(p)===identity);
   const destination=path.join(target,name);
   must(!fs.lstatSync(destination,{throwIfNoEntry:false}));
   fs.renameSync(p,destination);syncDirectory(path.dirname(p));syncDirectory(target);
  }
  published();
 }});
}
