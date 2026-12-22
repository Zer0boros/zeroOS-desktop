/** Fixed offline caller only. Native custody/checkpoint/locks are owned by its parent worker. */
import fs from 'node:fs/promises';
import {mkdirSync,lstatSync,realpathSync} from 'node:fs';
import path from 'node:path';
import {inspectForSetup,MARKER_FILE,ZEROOS_LAYOUT} from './dataRoot.js';
import {initializeIdentityStore,readIdentityCheckpoint} from './identity.js';
export async function initializeLocalIdentity(root:string,assertBeforeEffect:()=>void,options:Parameters<typeof initializeIdentityStore>[1]={}){
 const real=await fs.realpath(root),before=await fs.lstat(root),directory=path.join(root,'identity');
 if(real!==root||!before.isDirectory()||before.isSymbolicLink())throw Error('Setup root is not a real directory.');
 if(await fs.lstat(directory).then(()=>true,(e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return false;throw e;}))throw Error('Identity already exists or is partial; no retry.');
 const layout=await inspectForSetup(root);
 if(layout.status!=='available'||!layout.hasMarker||layout.missingDirs.length||layout.relocationState==='incomplete')throw Error('First setup requires an existing complete zeroOS data root.');
 for(const entry of [MARKER_FILE,...ZEROOS_LAYOUT]){const item=await fs.lstat(path.join(root,entry));if(item.isSymbolicLink()||(entry===MARKER_FILE&&!item.isFile()))throw Error('The data root layout is not a real local layout.');}
 const current=lstatSync(root);
 if(current.dev!==before.dev||current.ino!==before.ino||current.isSymbolicLink()||realpathSync(root)!==root)throw Error('Setup root changed.');
 assertBeforeEffect();
 // The decision and first mutation have no asynchronous gap. Any later failure is partial/unknown.
 mkdirSync(directory,{mode:0o700});
 try {
  await initializeIdentityStore(directory,options);
  const checkpoint=await readIdentityCheckpoint(root);
  if(!checkpoint||checkpoint.store.authRun.state!=='clean')throw Error('Identity read-back is incomplete.');
  return {state:'completed' as const,storeId:checkpoint.store.storeId,epoch:checkpoint.store.epoch};
 }catch(error){throw Error('Identity initialization attempted; partial state retained and completion unconfirmed.',{cause:error});}
}
