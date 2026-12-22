/** Bounded offline npm-lock and TypeScript-config interpretation for a trusted check caller.
 * It reads only an explicitly inventoried private copy; it never resolves packages
 * from the host, runs configuration code, or interprets lock URLs as fetch requests. */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import type { DependencyInventory } from './codingDependencySnapshot.ts';

const require=createRequire(import.meta.url);
const semver=require('semver') as {validRange:(range:string)=>string|null;satisfies:(version:string,range:string)=>boolean};
const ts=require('typescript') as typeof import('typescript');
export const COMPATIBILITY_TOOLS={semver:require.resolve('semver'),typescript:require.resolve('typescript'),semverVersion:require('semver/package.json').version,typescriptVersion:ts.version};
export type SelectedPackage={name:string;location:string;root:string;manifest:any};
const within=(root:string,file:string)=>file===root||file.startsWith(root+path.sep);
const object=(value:unknown):Record<string,any>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,any>:{};
const named=(name:string)=>/^(?:@[a-zA-Z0-9._-]+\/)?[a-zA-Z0-9._-]+$/.test(name)&&name!=='.'&&name!=='..';
export function packageAt(location:string) {
  const parts=location.split('/');let i=0,name='';
  while(i<parts.length){if(parts[i++]!=='node_modules')throw new Error('Unsupported install-relative package location');
    if(parts[i]?.startsWith('@')){if(i+1>=parts.length)throw new Error('Invalid scoped package location');name=parts[i++]+'/'+parts[i++];}
    else name=parts[i++]??'';
    if(!named(name))throw new Error('Invalid package name in installation');
  }
  return name;
}
function parentOf(location:string) {const i=location.lastIndexOf('/node_modules/');return i<0?'':location.slice(0,i);}
function resolveLocation(from:string,name:string,available:Set<string>,peer=false) {
  let at=peer?parentOf(from):from;
  for(;;){const key=at?`${at}/node_modules/${name}`:`node_modules/${name}`;if(available.has(key))return key;if(!at)return null;at=parentOf(at);}
}
function satisfies(version:string,selector:string,label:string) {
  if(typeof selector!=='string'||!semver.validRange(selector)||!semver.satisfies(version,selector))throw new Error('Locked version does not satisfy declared range: '+label);
}
function platformMatches(pkg:any,platform:{os:string;arch:string}) {
  for(const [key,current] of [['os',platform.os],['cpu',platform.arch]] as const){const rules=pkg[key];if(rules===undefined)continue;if(!Array.isArray(rules)||rules.some(x=>typeof x!=='string'))throw new Error('Unsupported package platform metadata');
    if(rules.includes('!'+current)||rules.some(x=>!x.startsWith('!'))&&!rules.includes(current))return false;
  }
  if(pkg.libc!==undefined&&platform.os!=='linux')return false;
  return true;
}
export function validateLockedGraph(manifest:any,lock:any,selected:SelectedPackage[],platform:{os:string;arch:string}) {
  if(lock.lockfileVersion!==3||!object(lock.packages)['']||manifest.type!=='module')throw new Error('Unsupported npm lock-v3 / ESM project format');
  const rootLock=object(lock.packages['']);
  for(const group of ['dependencies','devDependencies','optionalDependencies'] as const){const declared=object(manifest[group]),locked=object(rootLock[group]);
    if(JSON.stringify(Object.entries(declared).sort())!==JSON.stringify(Object.entries(locked).sort()))throw new Error('Manifest/lock dependency mismatch');}
  const byLocation=new Map<string,SelectedPackage>();
  for(const p of selected){if(packageAt(p.location)!==p.name||byLocation.has(p.location))throw new Error('Duplicate or invalid approved package location');byLocation.set(p.location,p);
    const entry=object(lock.packages[p.location]);
    if(entry.link||!entry.version||p.manifest.name!==p.name||p.manifest.version!==entry.version)throw new Error('Installed package identity differs from lock');
    if(!platformMatches(entry,platform)||!platformMatches(p.manifest,platform))throw new Error('Selected package is incompatible with this platform');
    for(const group of ['dependencies','optionalDependencies','peerDependencies'] as const){const actual=object(p.manifest[group]),recorded=object(entry[group]);
      if(JSON.stringify(Object.entries(actual).sort())!==JSON.stringify(Object.entries(recorded).sort()))throw new Error('Package dependency declarations differ from lock: '+p.location);}
    const actualMeta=object(p.manifest.peerDependenciesMeta),recordedMeta=object(entry.peerDependenciesMeta);
    for(const name of Object.keys({...actualMeta,...recordedMeta}))if(Boolean(actualMeta[name]?.optional)!==Boolean(recordedMeta[name]?.optional))throw new Error('Peer omission metadata differs from lock');
  }
  const available=new Set(byLocation.keys()),reached=new Set<string>(),queue:{from:string;group:string;name:string;range:string;optional:boolean;peer:boolean}[]=[];
  const enqueue=(from:string,owner:any)=>{
    for(const group of ['dependencies','devDependencies','optionalDependencies','peerDependencies'] as const){if(from&&group==='devDependencies')continue;
      for(const [name,range] of Object.entries(object(owner[group]))){if(!named(name))throw new Error('Invalid declared package name');
        queue.push({from,group,name,range:String(range),optional:group==='optionalDependencies'||group==='peerDependencies'&&Boolean(owner.peerDependenciesMeta?.[name]?.optional),peer:group==='peerDependencies'});}}
  };
  enqueue('',manifest);
  for(let i=0;i<queue.length;i++){if(i>100_000)throw new Error('Dependency closure exceeds entry limit');const edge=queue[i],location=resolveLocation(edge.from,edge.name,available,edge.peer);
    if(!location){if(edge.optional)continue;throw new Error('Missing required approved package: '+edge.name+' from '+(edge.from||'<root>'));}
    const target=byLocation.get(location)!;satisfies(target.manifest.version,edge.range,edge.name+' from '+(edge.from||'<root>'));
    if(!reached.has(location)){reached.add(location);enqueue(location,target.manifest);}
  }
  if(reached.size!==selected.length)throw new Error('Unreachable approved package in private closure');
  return [...reached].sort();
}
export type ConfigSelection={chain:{path:string;sha256:string}[];files:{path:string;sha256:string}[];resolvedFiles:string[];optionsSha256:string;toolVersion:string};
export function parseApprovedConfig(candidate:string,dependencies:string,compiler:string,configName:string,candidateInventory:DependencyInventory,dependencyInventory:DependencyInventory,compilerInventory:DependencyInventory):ConfigSelection {
  if(ts.version!=='5.9.3'||COMPATIBILITY_TOOLS.semverVersion!=='6.3.1')throw new Error('Unqualified configuration/range interpretation tool');
  const files=new Set<string>(),dirs=new Set<string>(),sourceFiles=new Set<string>(),chain=new Map<string,string>();
  for(const [root,inventory,source] of [[candidate,candidateInventory,true],[dependencies,dependencyInventory,false],[compiler,compilerInventory,false]] as const)
    for(const e of inventory.files){const p=path.join(root,e.relative);(e.kind==='file'?files:dirs).add(p);if(source&&e.kind==='file')sourceFiles.add(p);}
  const approved=(name:string)=>within(candidate,name)||within(dependencies,name)||within(compiler,name);
  const fileExists=(name:string)=>approved(path.resolve(name))&&files.has(path.resolve(name));
  const directoryExists=(name:string)=>approved(path.resolve(name))&&dirs.has(path.resolve(name));
  const readFile=(name:string)=>{const p=path.resolve(name);if(!fileExists(p))return undefined;const st=fs.lstatSync(p);if(!st.isFile()||st.isSymbolicLink())throw new Error('Private config view changed');return fs.readFileSync(p,'utf8');};
  const listEntries=(dir:string)=>{const d=path.resolve(dir);if(!directoryExists(d))return {files:[],directories:[]};const names={files:[] as string[],directories:[] as string[]};
    for(const f of sourceFiles)if(path.dirname(f)===d)names.files.push(path.basename(f));
    for(const sub of dirs)if(within(candidate,sub)&&path.dirname(sub)===d)names.directories.push(path.basename(sub));
    names.files.sort();names.directories.sort();return names;};
  const readDirectory=(dir:string,extensions?:readonly string[],excludes?:readonly string[],includes?:readonly string[],depth?:number)=>
    (ts as any).matchFiles(path.resolve(dir),extensions,excludes,includes,true,candidate,depth,listEntries,(p:string)=>p) as string[];
  const host:import('typescript').ParseConfigHost={useCaseSensitiveFileNames:true,readDirectory,fileExists,readFile,trace:()=>{}};
  const config=path.resolve(candidate,configName);if(!within(candidate,config)||!fileExists(config))throw new Error('Missing approved TypeScript config');
  const inspected=new Set<string>();
  const inspectConfig=(name:string)=>{const p=path.resolve(name);if(!within(candidate,p)||!fileExists(p))throw new Error('Config extends outside approved candidate');
    if(inspected.has(p))return;inspected.add(p);const content=readFile(p)!;chain.set(p,createHash('sha256').update(content).digest('hex'));
    const parsed=ts.parseConfigFileTextToJson(p,content);if(parsed.error)throw new Error('Invalid TypeScript JSONC config: '+ts.flattenDiagnosticMessageText(parsed.error.messageText,' '));
    const raw=object(parsed.config);if(raw.references||object(raw.compilerOptions).plugins||object(raw.compilerOptions).composite||object(raw.compilerOptions).incremental)throw new Error('Unsupported config plugin/build setting');
    const pathField=(value:unknown)=>{if(typeof value!=='string')throw new Error('Unsupported config path');const prefix=value.split(/[*?]/,1)[0],target=path.resolve(path.dirname(p),prefix);if(!within(candidate,target))throw new Error('Config path outside approved candidate');};
    for(const field of ['files','include','exclude'] as const)if(raw[field]!==undefined){if(!Array.isArray(raw[field]))throw new Error('Unsupported config path list');raw[field].forEach(pathField);}
    if(raw.extends!==undefined){const list=Array.isArray(raw.extends)?raw.extends:[raw.extends];for(const next of list){if(typeof next!=='string'||!next.startsWith('.'))throw new Error('Only local config extends are supported');let target=path.resolve(path.dirname(p),next);if(!path.extname(target))target+='.json';if(!within(candidate,target))throw new Error('Config extends outside approved candidate');inspectConfig(target);}}
  };
  inspectConfig(config);
  const raw=ts.readConfigFile(config,readFile);if(raw.error)throw new Error('Invalid TypeScript config: '+ts.flattenDiagnosticMessageText(raw.error.messageText,' '));
  const parsed=ts.parseJsonConfigFileContent(raw.config,host,path.dirname(config),undefined,config);
  if(parsed.errors.length)throw new Error('Unsupported TypeScript config: '+parsed.errors.map(e=>ts.flattenDiagnosticMessageText(e.messageText,' ')).join('; '));
  if(!parsed.fileNames.length)throw new Error('TypeScript config selected zero input files');
  const selections=parsed.fileNames.map(name=>{const p=path.resolve(name);if(!within(candidate,p)||!sourceFiles.has(p))throw new Error('Config selected input outside approved candidate');return {path:p,sha256:createHash('sha256').update(fs.readFileSync(p)).digest('hex')};}).sort((a,b)=>a.path.localeCompare(b.path));
  for(const key of ['baseUrl','rootDir'] as const){const value=parsed.options[key] as string|undefined;if(value&&!within(candidate,path.resolve(value)))throw new Error('Compiler path outside approved candidate');}
  const pathsBase=(parsed.options.pathsBasePath??parsed.options.baseUrl??candidate) as string;
  for(const values of Object.values(parsed.options.paths??{}))for(const value of values){const resolved=path.resolve(pathsBase,value.replaceAll('*','x'));if(!within(candidate,resolved))throw new Error('Alias path outside approved candidate');}
  for(const root of parsed.options.typeRoots??[])if(!approved(path.resolve(root)))throw new Error('Type root outside approved private inputs');
  const optionsSha256=createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(parsed.options).filter(([key])=>key!=='configFile')))).digest('hex');
  return {chain:[...chain].map(([p,sha256])=>({path:p,sha256})).sort((a,b)=>a.path.localeCompare(b.path)),files:selections,resolvedFiles:selections.map(x=>x.path),optionsSha256,toolVersion:ts.version};
}
