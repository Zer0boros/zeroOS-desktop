/** Fixed retired-process worker adapter. Existing dataRoot remains the only transaction owner. */
import path from 'node:path';
import fs from 'node:fs/promises';
import * as dataRoot from './dataRoot.js';
import {readIdentityCheckpoint} from './identity.js';
import {requiredIdentityBinding} from './identitySelection.js';
import {markSessionRunning} from './stateIntegrity.js';
import {consequenceBytes} from '../shared/contracts/nativeConfirmation.js';
export async function runRetiredRootChange(change:dataRoot.RootChange,assertBeforeEffect:()=>void,
 options:{authority?:dataRoot.RootAuthority;prepareMutation?:()=>Promise<unknown>}={}) {
 const configured=await dataRoot.configuredRoot(options.authority);
 const source=await readIdentityCheckpoint(configured.path);
 if(source&&source.store.authRun.state!=='clean')throw Error('Identity finalization is unconfirmed; root transition refused.');
 const destination=await dataRoot.canonicalRoot(change.action==='move'?change.to??'':change.path||configured.path);
 if(await fs.lstat(destination).then(()=>true,(e:NodeJS.ErrnoException)=>{if(e.code==='ENOENT')return false;throw e;})){const target=await readIdentityCheckpoint(destination);if(target&&target.store.authRun.state!=='clean')throw Error('Destination Identity finalization is unconfirmed.');}
 const owner=dataRoot.beginDataRootTransition();if(!owner)throw Error('Existing data-root work is unsettled.');
 const execute=()=>dataRoot.changeAuthority(change,owner,options.authority,options.prepareMutation??(()=>markSessionRunning('Retired-process data-root transition; validation required.')),async effect=>{
  if(effect.kind!==`data-root.${change.action}`||effect.target!==destination)throw Error('Offline root proof differs from the effect owner.');
  const exact=consequenceBytes(effect);let used=false;
  return {consume(current){if(used||consequenceBytes(current)!==exact)throw Error('Offline root approval is stale or used.');used=true;assertBeforeEffect();}};
 });
 try {
  const binding=requiredIdentityBinding();
  if(binding&&(destination===binding.selection.configurationDirectory||destination.startsWith(binding.selection.configurationDirectory+path.sep)||binding.selection.configurationDirectory.startsWith(destination+path.sep)))throw Error('Data root overlaps required configuration.');
  if(binding?.selection.scope==='preview'&&!destination.startsWith(binding.selection.workspaceParent+path.sep))throw Error('Preview target escapes its namespace.');
  return binding?await binding.duringRetiredRootTransition(destination,execute):await execute();
 }finally{owner();}
}
