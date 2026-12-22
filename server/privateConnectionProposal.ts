/** Fixed, untrusted host-file input. No publication, credential or activation authority. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {parseAssociatedApps} from '../shared/contracts/associatedDomains.js';
import type {RequiredRootBinding} from './identitySelection.js';

export function readAssociationProposal(binding:RequiredRootBinding,storeId:string,configurationSha256:string,expectedRevision:number){
 const base=path.join(binding.selection.workspaceParent,'.zeroos-private-connection'),directory=path.join(base,storeId),file=path.join(directory,'associated-apps-proposal.json');
 const refuse=()=>{throw Error('Prepared phone association is unavailable or changed.');};
 const uid=process.getuid?.();if(uid===undefined)refuse();
 for(const p of [base,directory]){
  const s=fs.lstatSync(p);if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==uid||(s.mode&0o7777)!==0o700||fs.realpathSync(p)!==p)refuse();
 }
 const identify=(s:fs.Stats)=>{
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==uid||(s.mode&0o7777)!==0o600||s.size<1||s.size>4096)refuse();
  return JSON.stringify([s.dev,s.ino,s.size,s.mtimeMs,s.ctimeMs]);
 };
 const before=identify(fs.lstatSync(file));
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  if(identify(fs.fstatSync(fd))!==before)refuse();
  const bytes=Buffer.alloc(4097);let count=0;
  while(count<bytes.length){const n=fs.readSync(fd,bytes,count,bytes.length-count,null);if(!n)break;count+=n;}
  if(count>4096||count!==fs.fstatSync(fd).size||identify(fs.fstatSync(fd))!==before||identify(fs.lstatSync(file))!==before||fs.realpathSync(file)!==file)refuse();
  const raw=bytes.subarray(0,count),value=JSON.parse(raw.toString('utf8'));
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).sort().join(',')!=='associatedApps,configurationSha256,expectedRevision,storeId,version'||value.version!==1||value.storeId!==storeId||value.configurationSha256!==configurationSha256||value.expectedRevision!==expectedRevision)refuse();
  const associatedApps=parseAssociatedApps(value.associatedApps);if(associatedApps.webcredentials.length!==1)refuse();
  return {associatedApps,sha256:createHash('sha256').update(raw).digest('hex'),identity:before};
 }finally{fs.closeSync(fd);}
}
