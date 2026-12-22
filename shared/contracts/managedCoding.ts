/** Only the verified populated/unregistered area collision is a proven pre-effect refusal. */
export const MANAGED_AREA_COLLISION = 'ZEROOS-MANAGED-AREA-COLLISION';
/** Closed PE-owned managed area forms. Tiny fixture limits never become defaults. */
export type ManagedLimits={budgetBytes:number;freeFloorBytes:number;maxLocations:number};
import {identityKeys,parseRootDataVolume,type RootDataVolume} from './fsIdentity.js';
export type ManagedArea={id:string;path:string;dev:number;ino:number;volume?:RootDataVolume;dataRoot:{path:string;dev:number;ino:number;volume?:RootDataVolume};limits:ManagedLimits;revision:number;grantedAt:number;revokedAt:number|null};
export type ManagedVolume={totalBytes:number;freeBytes:number};
export const managedHeadroom=128*1024*1024;
export function closed(value:unknown,keys:string[]):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||keys.some(k=>!Object.hasOwn(value,k)))throw new Error('Invalid managed contract fields.');return value as Record<string,unknown>;
}
function integer(v:unknown,min=0){if(!Number.isSafeInteger(v)||Number(v)<min)throw new Error('Invalid managed integer.');return Number(v);}
export function parseManagedLimits(value:unknown):ManagedLimits{const v=closed(value,['budgetBytes','freeFloorBytes','maxLocations']);return {budgetBytes:integer(v.budgetBytes,1),freeFloorBytes:integer(v.freeFloorBytes),maxLocations:integer(v.maxLocations,1)};}
export function defaultManagedLimits(volume:ManagedVolume):ManagedLimits{
 if(!Number.isSafeInteger(volume.totalBytes)||!Number.isSafeInteger(volume.freeBytes)||volume.totalBytes<=0||volume.freeBytes<0||volume.freeBytes>volume.totalBytes)throw new Error('Volume usage unavailable.');
 const GiB=1024**3,step=256*1024**2;
 return {budgetBytes:Math.floor(Math.min(16*GiB,Math.max(GiB,volume.freeBytes*.1))/step)*step,freeFloorBytes:Math.max(10*GiB,Math.ceil(volume.totalBytes*.05)),maxLocations:256};
}
export function validateManagedLimits(limits:ManagedLimits,volume:ManagedVolume){
 parseManagedLimits(limits);const defaults=defaultManagedLimits(volume);
 if(limits.budgetBytes<512*1024**2||limits.freeFloorBytes<defaults.freeFloorBytes||limits.budgetBytes>volume.freeBytes-limits.freeFloorBytes||limits.maxLocations<16||limits.maxLocations>1024)throw new Error('Managed limits exceed available volume or permitted bounds.');return limits;
}
export function parseManagedArea(value:unknown):ManagedArea{
 const v=closed(value,identityKeys(value,['id','path','dev','ino','dataRoot','limits','revision','grantedAt','revokedAt'])),r=closed(v.dataRoot,identityKeys(v.dataRoot,['path','dev','ino']));
 if(typeof v.id!=='string'||!/^area_[a-f0-9]{64}$/.test(v.id)||typeof v.path!=='string'||!v.path.startsWith('/')||typeof r.path!=='string'||!r.path.startsWith('/'))throw new Error('Invalid managed identity.');
 return {id:v.id,path:v.path,dev:integer(v.dev),ino:integer(v.ino),...(v.volume!==undefined?{volume:parseRootDataVolume(v.volume)}:{}),dataRoot:{path:r.path,dev:integer(r.dev),ino:integer(r.ino),...(r.volume!==undefined?{volume:parseRootDataVolume(r.volume)}:{})},limits:parseManagedLimits(v.limits),revision:integer(v.revision,1),grantedAt:integer(v.grantedAt,1),revokedAt:v.revokedAt===null?null:integer(v.revokedAt,1)};
}
