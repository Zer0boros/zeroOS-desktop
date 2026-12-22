// Fixed child of identity_setup.py; no public CLI target or environment override.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {requiredIdentity} from '../server/qualificationStartup.ts';
import {runRetiredRootChange} from '../server/offlineRootTransition.ts';
import {nativeEffects} from '../server/nativeEffects.ts';
import {initializeSelectedIdentity} from '../server/personalPreview.ts';
if(process.argv.length!==3||!/^\d+$/.test(process.argv[2])||!requiredIdentity)throw Error('Fixed required-profile setup custody is unavailable.');
const control=Number(process.argv[2]);
for(const fd of [0,control]){const stat=fs.fstatSync(fd);if(!stat.isFIFO()||stat.uid!==process.getuid())throw Error('Owned private setup pipes required.');}
let bytes='';for await(const chunk of process.stdin){bytes+=chunk;if(Buffer.byteLength(bytes)>65536)throw Error('Setup binding too large.');}
const binding=JSON.parse(bytes),target=binding.target;
const selected=requiredIdentity.selection;
if(!['initialize-local-identity','change-data-root'].includes(target.action)||target.home!==selected.home||target.uid!==process.getuid()||(target.action==='initialize-local-identity'&&target.identityTarget!==selected.root+'/identity'))throw Error('Setup target differs from required selection.');
const release=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const coding=target.action==='initialize-local-identity' && selected.scope==='preview' &&
 selected.personalPreview===undefined && selected.personalAccess===undefined && target.setupLifecycle?.kind==='coding-preview-first-use';
const digest=createHash('sha256').update(bytes).digest('hex');
const reasons=new Set(['approval-expired','controller-unavailable','reader-unverified','target-unverified']);
class BeforeIdentityWrite extends Error {}
function refuse(reason,message){if(coding)throw new BeforeIdentityWrite(reason);throw Error(message);}
function privateRefusal(error){
 if(error.status!==78 || error.signal || !Buffer.isBuffer(error.stdout) || error.stdout.length>1024)return;
 let row;
 try{row=JSON.parse(error.stdout.toString('utf8'));}catch{return;}
 if(!row || !reasons.has(row.reason))return;
 // Python emits compact, sorted ASCII JSON. Exact bytes reject extra or duplicate fields.
 const expected=JSON.stringify({approvalDigest:digest,kind:'coding-first-use-pre-effect',operationId:binding.operationId,reason:row.reason});
 if(error.stdout.equals(Buffer.from(expected)))return row.reason;
}
const frontier=()=>{
 try{
  execFileSync(path.join(release,'runtime/python/bin/zeroos-python'),
   ['-E','-s','-B',path.join(release,'scripts/identity_setup.py'),coding?'--verify-coding-first-use-frontier':'--verify-bound-frontier'],
   {input:coding?bytes:JSON.stringify(binding),stdio:['pipe','pipe','pipe']});
 }catch(error){
  const reason=coding && privateRefusal(error);
  if(reason)throw new BeforeIdentityWrite(reason);
  throw error;
 }
 try{
  const current=fs.lstatSync(selected.root),config=fs.lstatSync(target.config.path);
  if(current.dev!==target.root[0]||current.ino!==target.root[1]||config.dev!==target.config.identity[0]||config.ino!==target.config.identity[1]||createHash('sha256').update(fs.readFileSync(target.config.path)).digest('hex')!==target.config.sha256)throw Error('Setup binding changed.');
 }catch(error){if(coding)throw new BeforeIdentityWrite('target-unverified');throw error;}
 if(Date.now()>=binding.expiresAt)refuse('approval-expired','Setup proof expired before effect.');
 try{const read=fs.readSync(control,Buffer.alloc(1),0,1,null);if(read>=0)refuse('controller-unavailable','Controller ended or cancelled before effect.');}
 catch(error){
  if(error.code!=='EAGAIN'&&error.code!=='EWOULDBLOCK'){
   if(coding)throw new BeforeIdentityWrite('controller-unavailable');
   throw error;
  }
 }
};
try{
 let result;
 if(target.action==='initialize-local-identity')result=await initializeSelectedIdentity(requiredIdentity,frontier);
 else {nativeEffects.bind({state:'offline-native-proof-required'});const changed=await runRetiredRootChange(target.change,frontier);if(!changed.ok)throw Error(changed.error.message);result={state:'completed',dataRoot:changed.data.path};}
 console.log(JSON.stringify({operationId:binding.operationId,...result}));
}catch(error){
 if(!coding || !(error instanceof BeforeIdentityWrite) || !reasons.has(error.message))throw error;
 console.log(JSON.stringify({kind:'coding-first-use-pre-effect',operationId:binding.operationId,approvalDigest:digest,reason:error.message}));
 process.exitCode=78;
}
