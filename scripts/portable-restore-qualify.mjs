/** Local qualification and checked staged provider correspondence update. */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash,createPrivateKey,X509Certificate} from 'node:crypto';
import {requiredIdentity} from '../server/qualificationStartup.ts';
import {qualifyRestoredRoot} from '../server/restoreQualification.ts';
import {readIdentityCheckpoint} from '../server/identity.ts';
import {parseSelectedConfiguration,profileAuthority} from '../shared/contracts/privateConnection.ts';
import {qualifyExternalPem} from '../server/privateCertificate.ts';
import {existingPrivateCa} from '../server/privateTransport.ts';
import {loadP3Artifacts} from '../server/p3Artifacts.ts';
import {verifyP3PortableSlot,readP3Custody} from '../server/p3Custody.ts';
import {preparePortableProvider} from '../server/p3InvitationCustody.ts';
import {deviceMintReceipt} from '../server/identityDeviceKeyMints.ts';
import {PortableCreation,receiptDescriptor} from '../server/portableCreation.ts';

const release=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=()=>{throw Error('Portable restore qualification unavailable.');};
const uid=process.getuid();
const owned=(file,directory)=>{
 const s=fs.lstatSync(file);
 if(s.uid!==uid||fs.realpathSync(file)!==file||!(directory?s.isDirectory()&&(s.mode&0o777)===0o700:s.isFile()&&s.nlink===1&&(s.mode&0o022)===0))fail();
 return s;
};
const read=(file,limit)=>{
 const before=owned(file,false),fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  const opened=fs.fstatSync(fd);
  if(opened.dev!==before.dev||opened.ino!==before.ino||opened.size!==before.size||opened.size>limit)fail();
  const bytes=fs.readFileSync(fd),after=owned(file,false);
  if(bytes.length!==before.size||after.dev!==before.dev||after.ino!==before.ino||after.mtimeMs!==before.mtimeMs||after.ctimeMs!==before.ctimeMs)fail();
  return bytes;
 }finally{fs.closeSync(fd);}
};
async function verifyLegacy(profile,stage,storeId){
 if(profile?.certificate.provider==='external-pem'){
  const slot=path.join(stage,'.zeroos-private-connection',storeId),names=profile.certificate;
  await qualifyExternalPem({certificate:path.join(slot,names.certificate),privateKey:path.join(slot,names.privateKey)},profileAuthority(profile));
  return;
 }
 const base=path.join(stage,'private-ca');
 await existingPrivateCa(base);
 const local=path.join(base,'pki/authorities/local'),keys=[];
 try{
  const root=new X509Certificate(read(path.join(local,'root.crt'),65536)),issuer=new X509Certificate(read(path.join(local,'intermediate.crt'),65536));
  keys.push(read(path.join(local,'root.key'),16384),read(path.join(local,'intermediate.key'),16384));
  if(!issuer.ca||!issuer.checkIssued(root)||!issuer.verify(root.publicKey)||
     !root.checkPrivateKey(createPrivateKey(keys[0]))||!issuer.checkPrivateKey(createPrivateKey(keys[1])))fail();
 }finally{for(const key of keys)key.fill(0);}
}
try{
 if(process.argv.length!==2||!requiredIdentity||!fs.fstatSync(0).isFIFO()||fs.fstatSync(0).uid!==uid)fail();
 const input=fs.readFileSync(0);
 if(input.length>32768)fail();
 const request=JSON.parse(input.toString('utf8'));
 input.fill(0);
 if(Object.keys(request).sort().join(',')!=='archiveStage,createdAt,custodyIdentity,custodyStage,locks,mode,nextConfig,operation,providerFacts,receiptFd'||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(request.operation)||
    !['none','p3','legacy','legacy+p3'].includes(request.mode)||typeof request.nextConfig!=='string')fail();
 const {archiveStage,custodyStage,operation,mode}=request;
 const selected=requiredIdentity.selection;
 if(path.basename(archiveStage)!=='.zeroos-portable-archive-'+operation||
    custodyStage!==path.join(selected.configurationDirectory,'.portable-custody-'+operation))fail();
 owned(archiveStage,true);owned(custodyStage,true);
 if(!Array.isArray(request.locks)||request.locks.length>64||request.locks.some(fd=>!Number.isSafeInteger(fd)||fd<3))fail();
 const receipt=receiptDescriptor(request.receiptFd,[0,1,2,...request.locks]);
 const creation=new PortableCreation(custodyStage,request.custodyIdentity);
 if(!request.providerFacts||Object.keys(request.providerFacts).sort().join(',')!=='credentials,historical,slot')fail();
 const data=path.join(archiveStage,'ZeroOS');
 owned(data,true);
 const next=parseSelectedConfiguration(JSON.parse(request.nextConfig));
 const previous=read(path.join(archiveStage,'Service/config.json'),8192);
 const previousConfig=parseSelectedConfiguration(JSON.parse(previous));
 if(JSON.stringify(previousConfig.privateConnection)!==JSON.stringify(next.privateConnection))fail();
 const point={backupSchemaVersion:'3',createdAt:request.createdAt,includedRuntime:true,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true};
 const result=await qualifyRestoredRoot({root:data,temporaryPath:archiveStage,backupName:'portable',recoveryPoint:point});
 if(result.services.some(row=>row.status!=='PASS'&&!(row.service==='Derived Recall'&&row.status==='DEGRADED')))fail();
 const identity=await readIdentityCheckpoint(data);
 if(!identity||identity.evidence.operationId===null)fail();
 const storeId=identity.store.storeId;
 if(next.privateConnection?.storeId!==undefined&&next.privateConnection.storeId!==storeId)fail();
 let providerRebind=false;
 if(mode.includes('p3')){
  const artifacts=await loadP3Artifacts(requiredIdentity,release);
  if(!artifacts)fail();
  const p3=await verifyP3PortableSlot(requiredIdentity,storeId,artifacts,custodyStage);
  const current=await readIdentityCheckpoint(selected.root);
  const localP3=current?.store.storeId===storeId?readP3Custody(requiredIdentity,storeId,artifacts):null;
  // 205 S8-c: Add iPhone mint receipts are custody receipts too (gate add-iphone-mint §4).
  const keyReceipts=store=>[...(store.mobileInvitations??[]),...(store.deviceKeyMints??[]).map(deviceMintReceipt)];
  const local=localP3?{binding:requiredIdentity,persisted:localP3,artifacts,receipts:keyReceipts(current.store)}:undefined;
  if(!localP3&&fs.lstatSync(path.join(selected.workspaceParent,'.zeroos-p3-provider'),{throwIfNoEntry:false}))fail();
  providerRebind=preparePortableProvider(custodyStage,p3,hash(previous),hash(request.nextConfig),operation,keyReceipts(identity.store),local,{creation,...request.providerFacts});
 }else if([...(identity.store.mobileInvitations??[]),...(identity.store.deviceKeyMints??[])].some(receipt=>receipt.keyId&&receipt.cleanup!=='revoked'))fail();
 if(mode.includes('legacy'))await verifyLegacy(next.privateConnection,custodyStage,storeId);
 creation.finish(receipt);
 console.log(JSON.stringify({qualified:true,providerRebind}));
}catch{
 process.exitCode=1;
 console.error('Portable checkpoint data or private service custody could not be qualified.');
}
