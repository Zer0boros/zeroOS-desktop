import {personalNativePins,readPersonalFile as read} from './personalNativeInventory.js';
/** Fixed package artifacts. The source inventory inherits its anchor from Python selection. */
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import type {RequiredRootBinding} from './identitySelection.js';
import {inventoryDigest,loadPersonalSelection} from './personalPreview.js';
import {P3ArtifactUnavailable,p3Executable,verifyP3Executable} from './p3NativePeer.js';

const metadata='server/p3ArtifactPins.json';
const names=['p3-peer-query','zeroos-p3','zeroos-p3-setup'] as const;
const enrollmentName='zeroos-p3-enroll';
const hash=(b:Buffer)=>createHash('sha256').update(b).digest('hex');
export class P3ProductInventoryUnavailable extends Error{constructor(){super('Product source inventory unavailable.');}}
/** ``setupStoreId`` (205 S8-b, gate §5.7): the setup-only loader for iPhone setup with no stored profile; every check below is
 *  the same, run against the fixed profile of that store (loadPersonalAccess). Never used to compose or serve. */
export async function loadP3Artifacts(binding:RequiredRootBinding|null,release:string,setupStoreId?:string){
 const profile=binding?.selection.personalAccess??binding?.selection.personalPreview;
 if(!binding||!profile)return null;
 // Canonical selection failures are deliberately not recast as optional P3 absence.
 const personal=loadPersonalSelection(binding,release,setupStoreId);if(!personal)throw new P3ArtifactUnavailable();
 const inventory=()=>{try{
  if(profile.release!==release||!path.isAbsolute(release)||path.normalize(release)!==release)throw new P3ProductInventoryUnavailable();
  const value:unknown=JSON.parse(read(path.join(release,'product-source-inventory.json'),16*1024*1024).toString());
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.entries(value).some(([p,h])=>!p||path.isAbsolute(p)||p.split('/').some(s=>!s||s==='.'||s==='..')||typeof h!=='string'||!/^[a-f0-9]{64}$/.test(h))||inventoryDigest(value)!==profile.productInventorySha256)throw new P3ProductInventoryUnavailable();
  return value as Record<string,string>;
 }catch{throw new P3ProductInventoryUnavailable();}};
 const finalPinsRequired=binding.selection.personalAccess?.nativeInventoryRequired===true;
 const selected=inventory(),file=path.join(release,metadata);
 if(!(metadata in selected)){if(finalPinsRequired||fs.existsSync(file)||fs.lstatSync(file,{throwIfNoEntry:false}))throw new P3ArtifactUnavailable();return null;}
 const capture=()=>{personal.assertCurrent();const expected=inventory()[metadata],raw=read(file,1024);if(hash(raw)!==expected)throw new P3ArtifactUnavailable();
  let pins:unknown;try{pins=JSON.parse(raw.toString());}catch{throw new P3ArtifactUnavailable();}if(!pins||typeof pins!=='object'||Array.isArray(pins)||![names,[...names,enrollmentName]].some(keys=>Object.keys(pins!).sort().join(',')===[...keys].sort().join(','))||Object.values(pins).some(v=>typeof v!=='string'||!/^[a-f0-9]{64}$/.test(v)))throw new P3ArtifactUnavailable();
  if(finalPinsRequired){
    if(!(enrollmentName in pins))throw new P3ArtifactUnavailable();
    return personalNativePins(release,process.env.ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256);
  }
  return pins as Record<typeof names[number],string>&Partial<Record<typeof enrollmentName,string>>;
 };
 const custodyFiles=[path.join(release,'product-source-inventory.json'),file,...names.map(n=>path.join(release,'.zeroos-runtime',n))];
 const facts=()=>custodyFiles.map(p=>{try{const s=fs.lstatSync(p);if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||s.uid!==process.getuid?.()||(s.mode&0o022)!==0||fs.realpathSync(p)!==p)throw new P3ArtifactUnavailable();return [s.dev,s.ino,s.uid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(':');}catch{if(p===custodyFiles[0])throw new P3ProductInventoryUnavailable();throw new P3ArtifactUnavailable();}});
 // Capture before both parsing and hashing; qualification must not leave an observation gap.
 if(finalPinsRequired)custodyFiles.push(release+'.inventory.json');
 const captured=facts();
 const pins=capture(),helper=p3Executable({path:path.join(release,'.zeroos-runtime',names[0]),sha256:pins[names[0]]}),child=p3Executable({path:path.join(release,'.zeroos-runtime',names[1]),sha256:pins[names[1]]}),setup=p3Executable({path:path.join(release,'.zeroos-runtime',names[2]),sha256:pins[names[2]]});
 const enroll=pins[enrollmentName]?p3Executable({path:path.join(release,'.zeroos-runtime',enrollmentName),sha256:pins[enrollmentName]!}):undefined;
 if(enroll){custodyFiles.push(enroll.path);captured.push(facts().at(-1)!);}
 const assertFilesCurrentSync=()=>{const current=facts();if(current.some((f,i)=>f!==captured[i]))throw new P3ArtifactUnavailable();};
 const assertCurrentSync=()=>{personal.assertCurrent();assertFilesCurrentSync();};
 // 69167: immutable transport custody only. Same root/config custody, package marker, inventory, assets and artifact files,
 // but NEVER ordinary content-layout validation (an owned registered publication is not a custody change).
 const assertCustodyCurrentSync=()=>{personal.assertPublicationCurrent();assertFilesCurrentSync();};
 const assertCurrent=async()=>{assertCurrentSync();const current=capture();if(names.some(n=>current[n]!==pins[n])||current[enrollmentName]!==pins[enrollmentName])throw new P3ArtifactUnavailable();await Promise.all([helper,child,setup,...(enroll?[enroll]:[])].map(verifyP3Executable));assertCurrentSync();};
 await assertCurrent();return Object.freeze({helper,child,setup,enroll,assertCurrent,assertCurrentSync,assertCustodyCurrentSync,assertFilesCurrentSync});
}

export type P3Artifacts=NonNullable<Awaited<ReturnType<typeof loadP3Artifacts>>>;
