import {execFile} from 'node:child_process';
import {constants,lstatSync,type BigIntStats} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {verifiedCodingGit} from './codingDeveloperTools.js';

const git=promisify(execFile);
const maximumConfigBytes=64*1024;
const unsupported=()=>new Error('Choose a Git project without custom configuration helpers, includes or alternate object stores.');

function observe(file:string){
 try{return lstatSync(file,{bigint:true});}
 catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;throw error;}
}
function sameIdentity(a:BigIntStats,b:BigIntStats){
 return a.ino===b.ino&&a.dev===b.dev&&a.mode===b.mode;
}
function sameFile(a:BigIntStats,b:BigIntStats){
 return sameIdentity(a,b)&&a.nlink===b.nlink&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
}
function matches(file:string,expected:BigIntStats|null,compare:typeof sameFile){
 const current=observe(file);
 return expected ? !!current&&compare(expected,current) : current===null;
}

async function localConfig(file:string,optional:boolean,guard:()=>void){
 guard();
 let handle;
 try{handle=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);}
 catch(error){if(optional&&(error as NodeJS.ErrnoException).code==='ENOENT')return null;throw unsupported();}
 let bytes:Buffer,snapshot:BigIntStats;
 try{
  snapshot=await handle.stat({bigint:true});
  if(!snapshot.isFile()||snapshot.nlink!==1n||snapshot.size>BigInt(maximumConfigBytes))throw unsupported();
  bytes=Buffer.alloc(Number(snapshot.size));
  let length=0;
  while(length<bytes.length){
   const {bytesRead}=await handle.read(bytes,length,bytes.length-length,length);
   if(!bytesRead)throw unsupported();
   length+=bytesRead;
  }
  const after=await handle.stat({bigint:true}),named=observe(file);
  if(!named||!sameFile(snapshot,after)||!sameFile(after,named))throw unsupported();
 }finally{await handle.close();}
 guard();
 const executable=await verifiedCodingGit();
 guard();
 const parser=git(executable,['--no-pager','config','--no-includes','--file','-','--null','--list'],{
  cwd:'/',env:{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'},encoding:'utf8',timeout:5000,maxBuffer:256*1024,
 });
 parser.child.stdin?.on('error',()=>{/* A parser refusal is collected from its exit. */});
 parser.child.stdin?.end(bytes);
 const {stdout}=await parser.catch(()=>{throw unsupported();});
 const unsafe=stdout.split('\0').some(record=>{
  const key=record.split('\n',1)[0];
  return /^(?:include|includeif|filter)\./i.test(key)
   || /^diff\..+\.(?:command|textconv)$/i.test(key)
   || /^merge\..+\.driver$/i.test(key);
 });
 if(unsafe)throw unsupported();
 return snapshot;
}

/** Preflight fixed, local metadata and return its synchronous publication fence. */
export async function assertPickedRepositoryConfig(metadata:string,guard:()=>void){
 guard();
 const metadataStat=observe(metadata);
 if(!metadataStat?.isDirectory())throw unsupported();
 const objects=path.join(metadata,'objects'),objectStore=observe(objects);
 if(!objectStore?.isDirectory())throw unsupported();
 const info=path.join(objects,'info'),objectInfo=observe(info);
 if(objectInfo&&!objectInfo.isDirectory())throw unsupported();
 const redirects=[path.join(metadata,'commondir'),...['alternates','http-alternates'].map(name=>path.join(info,name))];
 const directoryFence=()=>{
  guard();
  if(!matches(metadata,metadataStat,sameIdentity)||!matches(objects,objectStore,sameIdentity)
   ||!matches(info,objectInfo,sameIdentity)||redirects.some(observe))throw unsupported();
 };
 directoryFence();
 const config=path.join(metadata,'config'),worktree=path.join(metadata,'config.worktree');
 const base=await localConfig(config,false,directoryFence),extra=await localConfig(worktree,true,directoryFence);
 const check=()=>{
  directoryFence();
  if(!base||!matches(config,base,sameFile)||!matches(worktree,extra,sameFile))throw unsupported();
 };
 check();
 return check;
}
