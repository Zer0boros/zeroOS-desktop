/** Fixed, private child of the existing native stopped maintenance owner. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,createPrivateKey,X509Certificate} from 'node:crypto';
import {requiredIdentity} from '../server/qualificationStartup.ts';
import {captureDataRoot} from '../server/backupCapture.ts';
import {objectID,PortableCreation,receiptDescriptor} from '../server/portableCreation.ts';
import {readIdentityCheckpoint} from '../server/identity.ts';
import {parseSelectedConfiguration,profileAuthority} from '../shared/contracts/privateConnection.ts';
import {privateConnectionCertificatePaths} from '../server/config.ts';
import {qualifyExternalPem} from '../server/privateCertificate.ts';
import {existingPrivateCa} from '../server/privateTransport.ts';
import {captureP3Portable,hasP3Custody} from '../server/p3Custody.ts';
import {captureP3PortableProvider} from '../server/p3InvitationCustody.ts';
import {loadP3Artifacts} from '../server/p3Artifacts.ts';
import {validateCallerAgentSessions} from '../server/agentSessions.ts';
import {validateCallerFoundation} from '../server/codingCallerFoundation.ts';

const release=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const fail=()=>{throw Error('Stopped portable capture is unavailable.');};
const uid=process.getuid();
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const owner=(fd,type,modes)=>{const s=fs.fstatSync(fd);if(s.uid!==uid||!s[type]()||!modes.includes(s.mode&0o777))fail();return s;};
const fact=s=>[s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeNs,s.ctimeNs].join(':');
const named=(file,isDirectory)=>{
 const s=fs.lstatSync(file,{bigint:true});
 if(s.uid!==BigInt(uid)||fs.realpathSync(file)!==file||!(isDirectory?s.isDirectory():s.isFile()&&s.nlink===1n))fail();
 return s;
};
function readFixed(file,limit,privateFile=false){
 const before=named(file,false);
 if(before.size===0n||before.size>BigInt(limit)||(before.mode&(privateFile?0o077n:0o022n))!==0n)fail();
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  if(fact(fs.fstatSync(fd,{bigint:true}))!==fact(before))fail();
  const bytes=fs.readFileSync(fd);
  const check=()=>{if(fact(named(file,false))!==fact(before))fail();};
  check();
  if(BigInt(bytes.length)!==before.size||fact(fs.fstatSync(fd,{bigint:true}))!==fact(before))fail();
  return {bytes,check};
 }finally{fs.closeSync(fd);}
}
function write(file,bytes,creation){
 const fd=fs.openSync(file,'wx',0o600);
 try{fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);creation.add(file,fs.fstatSync(fd,{bigint:true}));}finally{fs.closeSync(fd);}
}
function lockChecks(selected,descriptors){
 if(!Array.isArray(descriptors)||descriptors.length<3||descriptors.length>64||new Set(descriptors).size!==descriptors.length||
    descriptors.some(fd=>!Number.isSafeInteger(fd)||fd<3))fail();
 if(descriptors.length<4)fail();
 const others=descriptors.slice(4);
 const expected=[
  path.join(selected.home,'Library/Application Support/zeroOS/installation.lock'),
  path.join(selected.configurationDirectory,'identity-maintenance.lock'),
  path.join(release,'.zeroos-runtime/launcher.lock'),
  path.join(path.dirname(selected.root),'.zeroos-promotion.lock'),
 ];
 const checks=expected.map((file,index)=>{
  const opened=owner(descriptors[index],'isFile',[0o600]);
  const initial=named(file,false);
  if(BigInt(opened.dev)!==initial.dev||BigInt(opened.ino)!==initial.ino)fail();
  return ()=>{if(fact(named(file,false))!==fact(initial))fail();};
 });
 for(const fd of others)owner(fd,'isFile',[0o600,0o644]);
 return ()=>checks.forEach(check=>check());
}
async function captureLegacy(profile,selected,writeLegacy){
 const readers=[];
 const retain=(key,file,max,privateFile)=>{
  const item=readFixed(file,max,privateFile);
  readers.push(item);
  writeLegacy(key,item.bytes);
  return item.bytes;
 };
 const checks=()=>readers.forEach(item=>item.check());
 try{
  if(profile?.certificate.provider==='external-pem'){
   const paths=privateConnectionCertificatePaths(requiredIdentity,profile);
   await qualifyExternalPem(paths,profileAuthority(profile));
   retain('certificate.pem',paths.certificate,65536,false);
   retain('private-key.pem',paths.privateKey,16384,true);
   await qualifyExternalPem(paths,profileAuthority(profile));
  }else{
   const ca=path.join(selected.workspaceParent,'private-ca');
   await existingPrivateCa(ca);
   const local=path.join(ca,'pki/authorities/local');
   const root=retain('certificate.pem',path.join(local,'root.crt'),65536,false);
   const rootKey=retain('private-key.pem',path.join(local,'root.key'),16384,true);
   const intermediate=retain('intermediate.pem',path.join(local,'intermediate.crt'),65536,false);
   const intermediateKey=retain('intermediate-key.pem',path.join(local,'intermediate.key'),16384,true);
   const caCert=new X509Certificate(root),issuer=new X509Certificate(intermediate);
   if(!issuer.ca||!issuer.checkIssued(caCert)||!issuer.verify(caCert.publicKey)||
      !caCert.checkPrivateKey(createPrivateKey(rootKey))||!issuer.checkPrivateKey(createPrivateKey(intermediateKey)))fail();
  }
  checks();
  return checks;
 }finally{for(const item of readers)item.bytes.fill(0);}
}
let phase='stopped-admission';
try{
 if(process.argv.length!==2||!requiredIdentity||requiredIdentity.selection.scope!=='production')fail();
 owner(0,'isFIFO',[0o600,0o640,0o660]);
 const input=Buffer.alloc(8193);
 let length=0;
 while(length<input.length){const bytes=fs.readSync(0,input,length,input.length-length,null);if(!bytes)break;length+=bytes;}
 if(length>8192)fail();
 const request=JSON.parse(input.subarray(0,length).toString('utf8'));
 input.fill(0);
 if(Object.keys(request).sort().join(',')!=='lifecycleSha256,locks,privateStage,receiptFd,stageIdentity'||!/^([a-f0-9]{64})$/.test(request.lifecycleSha256))fail();
 const selected=requiredIdentity.selection,stage=request.privateStage;
 if(typeof stage!=='string'||path.dirname(stage)!==selected.configurationDirectory||!/^\.portable-capture-[a-f0-9]{32}$/.test(path.basename(stage)))fail();
 const stageIdentity=named(stage,true);
 if((stageIdentity.mode&0o777n)!==0o700n||objectID(stageIdentity)!==request.stageIdentity||fs.readdirSync(stage).length)fail();
 const control=lockChecks(selected,request.locks);
 const receipt=receiptDescriptor(request.receiptFd,[0,1,2,...request.locks]);
 const creation=new PortableCreation(stage,request.stageIdentity);
 const mkdir=(file)=>{
  fs.mkdirSync(file,{mode:0o700});
  creation.add(file,fs.lstatSync(file,{bigint:true}));
 };
 const configPath=path.join(selected.configurationDirectory,'config.json');
 const config=readFixed(configPath,8192);
 const configuration=parseSelectedConfiguration(JSON.parse(config.bytes));
 const marker=readFixed(path.join(selected.configurationDirectory,'last-session.json'),8192);
 const lifecycle=JSON.parse(marker.bytes);
 if(lifecycle.schemaVersion!==1||lifecycle.state!=='clean'||hash(marker.bytes)!==request.lifecycleSha256)fail();
 const check=()=>{
  control();marker.check();config.check();
  requiredIdentity.assertConfigurationFile(configPath,config.bytes.toString('utf8'));
  requiredIdentity.assertRoot(selected.root);
  const current=named(stage,true);
  if(current.dev!==stageIdentity.dev||current.ino!==stageIdentity.ino)fail();
 };
 check();
 phase='identity';
 const identity=await readIdentityCheckpoint(selected.root);
 if(configuration.layoutVersion!==2||!identity)fail();
 const storeId=identity.store.storeId;
 phase='service-custody';
 const artifacts=await loadP3Artifacts(requiredIdentity,release);
 const p3Namespace=path.join(selected.workspaceParent,'.zeroos-p3');
 const p3Present=hasP3Custody(requiredIdentity);
 const providerPresent=fs.lstatSync(path.join(selected.workspaceParent,'.zeroos-p3-provider'),{throwIfNoEntry:false})!==undefined;
 if((p3Present&&!artifacts)||(!p3Present&&providerPresent))fail();
 const legacy=!!configuration.privateConnection||fs.lstatSync(path.join(selected.workspaceParent,'private-ca'),{throwIfNoEntry:false})!==undefined;
 phase='coding-history';
 try{
  await validateCallerAgentSessions(selected.root);
  await validateCallerFoundation(selected.root,true);
 }catch(error){
  if(error instanceof Error && error.message==='CALLER_UNRESOLVED')phase='coding-unsettled';
  throw error;
 }
 phase='data-capture';
 const capture=await captureDataRoot(selected.root,{temporaryRoot:stage,includeRuntime:true,portableCreation:creation,captureIdentity:async copy=>{check();await copy();check();}});
 let p3Check,legacyCheck;
 {
  creation.renameDirectory(capture.dataRoot,path.join(stage,'Data'));
  let service='none';
  phase='service-custody';
  {
   const base=path.join(stage,'Service');
   mkdir(base);
   write(path.join(base,'config.json'),config.bytes,creation);
   if(p3Present){
    const expected=hash(storeId);
    if(fs.readdirSync(p3Namespace).join(',')!==expected)fail();
    if(providerPresent&&fs.readdirSync(path.join(selected.workspaceParent,'.zeroos-p3-provider')).join(',')!==expected)fail();
    const slot=path.join(base,'p3');
    mkdir(slot);
    const stateFile=path.join(slot,'tailscaled.state');
    const state=fs.openSync(stateFile,'wx',0o600);
    try{
     const p3=await captureP3Portable(requiredIdentity,storeId,artifacts,(name,bytes)=>write(path.join(slot,name),bytes,creation),state);
     captureP3PortableProvider(requiredIdentity,storeId,p3,artifacts,(name,bytes)=>write(path.join(slot,name),bytes,creation));
     fs.fsyncSync(state);
     creation.add(stateFile,fs.fstatSync(state,{bigint:true}));
     p3Check=p3.check;
    }finally{fs.closeSync(state);}
    service='p3';
   }
   if(legacy){
    const slot=path.join(base,'legacy');
    mkdir(slot);
    legacyCheck=await captureLegacy(configuration.privateConnection,selected,(name,bytes)=>write(path.join(slot,name),bytes,creation));
    service=service==='p3'?'legacy+p3':'legacy';
   }
  }
  check();p3Check?.();legacyCheck?.();
  phase='capture-receipt';
  await capture.cleanup();
  write(path.join(stage,'INFO.json'),JSON.stringify({version:1,capturedAt:capture.capturedAt,contentLayoutVersion:2,service}),creation);
  check();
 }
 creation.finish(receipt);
 console.log(JSON.stringify({captured:true,excludedPaths:capture.excludedPaths??{}}));
}catch{
 process.exitCode=1;
 // A bounded code is the only diagnostic returned. Exceptions can contain local paths or custody data.
 console.error('PORTABLE_CAPTURE_FAILURE='+phase);
}
