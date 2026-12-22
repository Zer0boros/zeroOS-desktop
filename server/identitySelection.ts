import {assertSelectedContentLayout} from './contentLayout.js';
/** Package-owned selection before owner composition. Never a browser/env enable switch. */
import fs from 'node:fs';
import {parseExternalDataRoot,parseSelectedConfiguration,type ExternalDataRoot} from '../shared/contracts/privateConnection.js';
import {LEGACY_ENROLLED,assertEnrolledAuthority,readRegularStore} from './enrolledAuthority.js';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import type {PersonalAccessProfile,PersonalPreviewProfile} from './personalPreview.js';
/** RB3 phone B1: schema-3 production carries identity.workspace (one directory name under the bound home; PROFILE-SCHEMA3-FROZEN v2).
 * Mirrors scripts/identity_selection.py WORKSPACE_PATTERN. */
export const WORKSPACE_PATTERN=/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** FROZEN v3 (audit N-R2): names the Owner's home already uses; compared case-insensitively (APFS). Mirrors identity_selection.py. */
export const RESERVED_WORKSPACES:ReadonlySet<string>=new Set(['zeroos','library','applications','desktop','documents','downloads','movies','music','pictures','public','sites','.trash']);
/** 206 fix 8 (gate 2026-12-08-206-data-folder-name): the data folder, in exactly this spelling, is the one accepted reserved name. Mirrors identity_selection.py DATA_FOLDER. */
export const DATA_FOLDER='ZeroOS';
export function validWorkspace(w:unknown):w is string{
 return typeof w==='string'&&!w.startsWith('.')&&WORKSPACE_PATTERN.test(w)&&!w.toLowerCase().startsWith('zeroos-p2-preview-')&&(w===DATA_FOLDER||!RESERVED_WORKSPACES.has(w.toLowerCase()));
}
/** The bound production workspace directory, or a refusal. Never ~/.zeroos, never a constant default. */
export function productionWorkspace(selection:Readonly<RequiredSelection>):string{
 const w=selection.workspace;
 if(selection.scope!=='production'||!validWorkspace(w))throw Error('Production workspace binding is missing or invalid.');
 const base=path.join(selection.home,w);
 if(selection.workspaceParent!==base||selection.configurationDirectory!==path.join(base,'.zeroos'))throw Error('Production workspace binding differs.');
 if(selection.externalRoot){
  const external=parseExternalDataRoot(selection.externalRoot,selection.root,2);
  if(!selection.rootIdentity||String(selection.rootIdentity[1])!==external.inode)throw Error('External data folder binding differs.');
 }else if(!selection.root.startsWith(base+path.sep))throw Error('Production workspace binding differs.');
 return base;
}
export type RequiredSelection={mode:'production-required';scope:'production'|'preview';workspace?:string;root:string;home:string;configurationDirectory:string;workspaceParent:string;externalRoot?:ExternalDataRoot;rootIdentity?:readonly [number,number]|null;configSha256?:string;configIdentity?:readonly [number,number];personalPreview?:PersonalPreviewProfile;personalAccess?:PersonalAccessProfile};
export class RequiredRootBinding {
 private retiredTarget:string|null=null;
 private configurationRetired=false;
 retireConfiguration(){this.configurationRetired=true;}
 async duringRetiredRootTransition<T>(target:string,effect:()=>Promise<T>):Promise<T>{
  if(this.retiredTarget!==null)throw Error("Root publication already in progress.");
  this.retiredTarget=target;try{return await effect();}finally{this.retiredTarget=null;}
 }
 constructor(readonly selection:Readonly<RequiredSelection>){}
 configurationDirectory(home:string){if(home!==this.selection.home)throw Error('Identity account binding changed.');return this.selection.configurationDirectory;}
 assertRoot(root:string){
  if(this.configurationRetired)throw Error('Configuration saved prospectively; restart required.');
  if(this.retiredTarget===root)return;
  if(root!==this.selection.root)throw Error('Identity data-root binding changed; retire the process before changing roots.');
  if(this.selection.rootIdentity!==undefined){
   const stat=fs.lstatSync(root,{throwIfNoEntry:false}),expected=this.selection.rootIdentity;
   if(expected===null?stat!==undefined:!stat||stat.isSymbolicLink()||stat.dev!==expected[0]||stat.ino!==expected[1]||fs.realpathSync(root)!==root)throw Error('Identity root directory binding changed.');
  }
 }
 /** Exact selected configuration/profile custody, also usable by the owner of an incomplete-layout publication. */
 assertConfigurationCustody(file:string,raw:string){
  if(file!==path.join(this.selection.configurationDirectory,'config.json'))throw Error('Required configuration path changed.');
  const stat=fs.lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1||fs.realpathSync(file)!==file)throw Error('Required configuration file changed.');
  if(this.configurationRetired)throw Error('Configuration saved prospectively; restart required.');
  const value=parseSelectedConfiguration(JSON.parse(raw));
  if(JSON.stringify(value.externalRoot)!==JSON.stringify(this.selection.externalRoot))throw Error('External data drive binding changed.');
  if(value.externalRoot)this.assertRoot(value.dataRoot);
  const store=readRegularStore(path.join(value.dataRoot,'identity/store.json')) as {storeId?:unknown}|null;
  if(value.externalRoot&&store?.storeId!==value.externalRoot.storeId)throw Error('External data folder store binding differs.');
  if(value.privateConnection&&store?.storeId!==value.privateConnection.storeId)throw Error('Profile store binding differs.');
  if(store)assertEnrolledAuthority(store,value.privateConnection??LEGACY_ENROLLED);
  if(this.retiredTarget!==null){if(value.dataRoot!==this.selection.root&&value.dataRoot!==this.retiredTarget)throw Error('Retired root publication differs.');return;}
  const id=this.selection.configIdentity;
  if(id&&(stat.dev!==id[0]||stat.ino!==id[1]))throw Error('Required configuration identity changed.');
  if(this.selection.configSha256&&createHash('sha256').update(raw).digest('hex')!==this.selection.configSha256)throw Error('Required configuration bytes changed.');
 }
 /** Ordinary callers always retain the selected-layout fence. */
 assertConfigurationFile(file:string,raw:string){
  this.assertConfigurationCustody(file,raw);
  const value=parseSelectedConfiguration(JSON.parse(raw));assertSelectedContentLayout(value.dataRoot,value.layoutVersion);
 }
 assertConfigurationPresent(present:boolean){if(!present)throw Error('Required Identity configuration is missing; no default is permitted.');}
}
let binding:RequiredRootBinding|null=null;
export function requiredIdentityBinding(){return binding;}
export function selectRequiredIdentity():RequiredRootBinding|null {
 binding=null; // RB3 phone B1: a refused re-selection never leaves an earlier binding in force.
 const release=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
 const marker=path.join(release,'identity-build.json'),backend=path.join(release,'backend-release.json');
 const exists=(p:string)=>fs.lstatSync(p,{throwIfNoEntry:false})!==undefined;
 if(!exists(marker)&&!exists(backend)&&!exists(path.join(release,'personal-preview.json'))&&!exists(path.join(release,'personal-access.json'))){binding=null;return null;}
 const python=path.join(release,'runtime/python/bin/zeroos-python');
 const result=JSON.parse(execFileSync(python,['-E','-s','-B',path.join(release,'scripts/identity_selection.py'),'check'],{encoding:'utf8'}));
 // RB3 phone B1 (audit 4e6e914): an installed Identity/Personal package never runs unbound, and schema-3 production binds only its
 // profile workspace (identity.workspace), never the canonical ~/.zeroos.
 if(result.mode!=='production-required'&&(exists(marker)||exists(path.join(release,'personal-access.json'))))throw Error('Installed Identity release requires its production Identity binding.');
 if(result.mode==='production-required'&&result.configurationDirectory===path.join(result.home,'.zeroos'))throw Error('Production Identity must not bind the canonical configuration.');
 if(result.mode==='production-required'&&result.scope==='production')productionWorkspace(result);
 binding=result.mode==='production-required'?new RequiredRootBinding(Object.freeze(result)):null;
 return binding;
}
