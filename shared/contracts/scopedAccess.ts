/** Closed prospective Route B authority. Legacy roots never acquire tree scope. */
import path from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {identityKeys,parseRootDataVolume,type RootDataVolume} from './fsIdentity.js';
export type RepositoryTreeScope={version:1;kind:'repository-tree'};
export type DirectoryIdentity={path:string;dev:number;ino:number;volume?:RootDataVolume};
export type RepositoryIdentity={path:string;device:number;inode:number;commonPath:string;commonDevice:number;commonInode:number;volume?:RootDataVolume};
export type ScopedLocation={version:1;id:string;tenure:string;operationId:string;kind:'recursive-parent'|'exact-project';directory:DirectoryIdentity;dataRoot:DirectoryIdentity;revision:number;grantedAt:number;revokedAt:number|null};
export type ScopedBinding={version:1;id:string;projectId:string;locationId:string;tenure:string;repository:RepositoryIdentity;branch:string;scope:RepositoryTreeScope;revision:number;grantedAt:number;revokedAt:number|null};
export const SCOPED_LIMITS={locations:64,bindings:1024,bytes:8*1024*1024};
export function scopedCheck(ok:unknown,why:string):asserts ok{if(!ok)throw new Error('Scoped access: '+why);}
export function scopedObject(v:unknown,keys:string[]):Record<string,unknown>{scopedCheck(v&&typeof v==='object'&&!Array.isArray(v),'object required');const o=v as Record<string,unknown>;scopedCheck(keys.length===Object.keys(o).length&&keys.every(k=>Object.hasOwn(o,k)),'unknown or missing fields');return o;}
function integer(v:unknown){scopedCheck(Number.isSafeInteger(v)&&Number(v)>=0,'invalid integer');}
function id(v:unknown){scopedCheck(typeof v==='string'&&/^[\w-]{1,200}$/.test(v),'invalid identity');}
function absolute(v:unknown){scopedCheck(typeof v==='string'&&v.length<=4096&&path.isAbsolute(v)&&path.normalize(v)===v&&!/[\x00-\x1f]/.test(v),'invalid path');}
export function parseDirectory(v:unknown):DirectoryIdentity{const o=scopedObject(v,identityKeys(v,['path','dev','ino']));absolute(o.path);integer(o.dev);integer(o.ino);if(o.volume!==undefined)parseRootDataVolume(o.volume);return structuredClone(o) as DirectoryIdentity;}
export function parseRepository(v:unknown):RepositoryIdentity{const o=scopedObject(v,identityKeys(v,['path','device','inode','commonPath','commonDevice','commonInode']));absolute(o.path);absolute(o.commonPath);for(const k of ['device','inode','commonDevice','commonInode'])integer(o[k]);if(o.volume!==undefined)parseRootDataVolume(o.volume);return structuredClone(o) as RepositoryIdentity;}
export function parseTreeScope(v:unknown):RepositoryTreeScope{scopedCheck(isDeepStrictEqual(v,{version:1,kind:'repository-tree'}),'unsupported project scope');return {version:1,kind:'repository-tree'};}
export function withinScope(root:string,child:string){const rel=path.relative(root,child);return rel===''||(!rel.startsWith('..')&&!path.isAbsolute(rel));}
export function parseScopedLocation(v:unknown):ScopedLocation{const o=scopedObject(v,['version','id','tenure','operationId','kind','directory','dataRoot','revision','grantedAt','revokedAt']);scopedCheck(o.version===1&&(o.kind==='recursive-parent'||o.kind==='exact-project'),'unsupported location');for(const k of ['id','tenure','operationId'])id(o[k]);for(const k of ['revision','grantedAt'])integer(o[k]);if(o.revokedAt!==null)integer(o.revokedAt);parseDirectory(o.directory);parseDirectory(o.dataRoot);return structuredClone(o) as ScopedLocation;}
export function parseScopedBinding(v:unknown):ScopedBinding{const o=scopedObject(v,['version','id','projectId','locationId','tenure','repository','branch','scope','revision','grantedAt','revokedAt']);scopedCheck(o.version===1,'unsupported binding');for(const k of ['id','projectId','locationId','tenure'])id(o[k]);for(const k of ['revision','grantedAt'])integer(o[k]);if(o.revokedAt!==null)integer(o.revokedAt);parseRepository(o.repository);scopedCheck(typeof o.branch==='string'&&o.branch.length>0&&o.branch.length<=1024&&o.branch!=='HEAD'&&!/[\x00-\x1f]/.test(o.branch),'named branch required');parseTreeScope(o.scope);return structuredClone(o) as ScopedBinding;}
export function locationCovers(l:ScopedLocation,r:RepositoryIdentity){return (l.kind==='recursive-parent'?withinScope(l.directory.path,r.path):l.directory.path===r.path)&&withinScope(l.directory.path,r.commonPath);}
