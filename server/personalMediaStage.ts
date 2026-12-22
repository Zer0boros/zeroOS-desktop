/** Positive exact ownership proof for interrupted private Personal media writers. */
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {isPersonalDocumentId} from '../shared/contracts/personalLibrary.js';

const PREFIX='.personal-media-stage-';
const leaves=['payload','record.json'] as const;
type Leaf=typeof leaves[number];
type FileId=Readonly<{device:string;inode:string}>;
type Receipt=Readonly<{version:1;operation:string;partition:FileId;stage:FileId}>;
type LeafReceipt=Receipt&Readonly<{leaf:Leaf;file:FileId}>;
const unsafe=():never=>{throw Error('Unverified Personal media staging requires inspection.');};
const uid=()=>process.getuid?.();
const closed=(value:object,keys:string[])=>Object.keys(value).sort().join(',')===keys.sort().join(',');
function same(a:FileId,b:FileId){return a.device===b.device&&a.inode===b.inode;}
function identity(info:fs.BigIntStats):FileId{return {device:String(info.dev),inode:String(info.ino)};}
function readDirectory(file:string){
 const s=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
 if(!s)return undefined;
 if(!s.isDirectory()||s.uid!==BigInt(uid()??-1)||fs.realpathSync(file)!==file||(s.mode&0o077n)!==0n)return unsafe();
 return {id:identity(s),info:s};
}
function readFile(file:string,bound:number){
 const s=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
 if(!s)return undefined;
 if(!s.isFile()||s.uid!==BigInt(uid()??-1)||s.nlink!==1n||(s.mode&0o077n)!==0n||s.size>BigInt(bound))return unsafe();
 return {id:identity(s),info:s};
}
function current(file:string,expect:FileId){
 const actual=fs.lstatSync(file,{bigint:true,throwIfNoEntry:false});
 if(!actual||!same(identity(actual),expect))return unsafe();
 return actual;
}
function sync(file:string){
 const fd=fs.openSync(file,fs.constants.O_DIRECTORY|fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW);
 try{fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
}
function object(value:unknown):Record<string,unknown>{
 if(!value||typeof value!=='object'||Array.isArray(value))return unsafe();
 return value as Record<string,unknown>;
}
function validId(id:unknown):FileId{
 const value=object(id);
 if(!closed(value,['device','inode'])||!Object.values(value).every(v=>typeof v==='string'&&/^[0-9]{1,20}$/.test(v)))return unsafe();
 return value as FileId;
}
function writeReceipt(file:string,value:Receipt|LeafReceipt){
 const fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
 try{fs.writeFileSync(fd,JSON.stringify(value));fs.fsyncSync(fd);}finally{fs.closeSync(fd);}
 sync(path.dirname(file));
}
function readReceipt(file:string,operation:string,leaf?:Leaf){
 const expected=readFile(file,1024);
 if(!expected)return undefined;
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 try{
  if(!same(identity(fs.fstatSync(fd,{bigint:true})),expected.id))return unsafe();
  const bytes=fs.readFileSync(fd);
  const after=current(file,expected.id);
  if(bytes.length!==Number(expected.info.size)||after.ctimeNs!==expected.info.ctimeNs||after.mtimeNs!==expected.info.mtimeNs)return unsafe();
  const value=object(JSON.parse(bytes.toString('utf8')));
  if(!closed(value,['version','operation','partition','stage',...(leaf?['leaf','file']:[])])||value.version!==1||value.operation!==operation||
      (leaf&&value.leaf!==leaf))return unsafe();
  const record:Receipt={version:1,operation,partition:validId(value.partition),stage:validId(value.stage)};
  return {id:expected.id,info:expected.info,record,...(leaf?{file:validId(value.file)}:{})};
 }finally{fs.closeSync(fd);}
}
function identityParent(partition:string){
 const onDisk=fs.lstatSync(partition,{bigint:true});
 if(!onDisk.isDirectory()||onDisk.uid!==BigInt(uid()??-1)||fs.realpathSync(partition)!==partition||(onDisk.mode&0o022n)!==0n)return unsafe();
 return identity(onDisk);
}
function names(partition:string,operation:string){
 const root=path.join(partition,PREFIX+operation);
 return {root,receipt:root+'.owner',leaf:(value:Leaf)=>root+(value==='payload'?'.payload-owner':'.record-owner')};
}
function unlink(file:string,id:FileId,check:()=>void){
 readFile(file,2*1024*1024);
 current(file,id);check();fs.unlinkSync(file);
}
function cleanup(partition:string,operation:string,check:()=>void){
 const paths=names(partition,operation),parent=identityParent(partition),stage=readDirectory(paths.root),receipt=readReceipt(paths.receipt,operation);
 const leafReceipts=leaves.map(leaf=>({leaf,file:paths.leaf(leaf),owned:readReceipt(paths.leaf(leaf),operation,leaf)}));
 if(receipt&&(!same(receipt.record.partition,parent)||stage&&!same(receipt.record.stage,stage.id)))return unsafe();
 for(const {owned} of leafReceipts){
  if(owned&&(!receipt||!same(receipt.record.partition,owned.record.partition)||!same(receipt.record.stage,owned.record.stage)))return unsafe();
 }
 const guard=()=>{
  if(!same(identityParent(partition),parent))return unsafe();
  if(receipt){
   const now=current(paths.receipt,receipt.id);
   if(now.ctimeNs!==receipt.info.ctimeNs||now.mtimeNs!==receipt.info.mtimeNs)return unsafe();
  }
  check();
 };
 if(stage){
  const entries=fs.readdirSync(paths.root);
  const owned=entries.map(name=>{
   if(!leaves.includes(name as Leaf))return unsafe();
   const file=path.join(paths.root,name),item=readFile(file,2*1024*1024)!;
   const proof=leafReceipts.find(row=>row.leaf===name)?.owned;
   if((proof?.file&&!same(proof.file,item.id))||(!proof&&item.info.size!==0n))return unsafe();
   return {file,item,proof};
  });
  for(const {file,item,proof} of owned){
   current(paths.root,stage.id);
   if(proof){
    const name=path.basename(file) as Leaf;
    const now=current(paths.leaf(name),proof.id);
    if(now.ctimeNs!==proof.info.ctimeNs||now.mtimeNs!==proof.info.mtimeNs)return unsafe();
   }else if(current(file,item.id).size!==0n)return unsafe();
   unlink(file,item.id,guard);
  }
  if(fs.readdirSync(paths.root).length||!readDirectory(paths.root))return unsafe();
  current(paths.root,stage.id);guard();fs.rmdirSync(paths.root);sync(partition);
 }
 for(const {file,owned} of leafReceipts)if(owned)unlink(file,owned.id,guard);
 sync(partition);
 if(receipt)unlink(paths.receipt,receipt.id,guard);
 sync(partition);
}

export function settleMediaStages(partition:string,check:()=>void){
 const operations=new Set<string>();
 for(const file of fs.readdirSync(partition)){
  if(!file.startsWith(PREFIX))continue;
  const operation=file.slice(PREFIX.length).split('.')[0],suffix=file.slice(PREFIX.length+operation.length);
  if(!isPersonalDocumentId(operation)||!['','.owner','.payload-owner','.record-owner'].includes(suffix))return unsafe();
  operations.add(operation);
 }
 if(operations.size>32)return unsafe();
 for(const operation of operations)cleanup(partition,operation,check);
}

export function stagePersonalMedia(partition:string,check:()=>void,afterReceipt?:(point:'stage'|Leaf,privatePath:string)=>void){
 const operation=randomUUID(),paths=names(partition,operation),parent=identityParent(partition);
 fs.mkdirSync(paths.root,{mode:0o700});
 const stage=readDirectory(paths.root)!.id;
 const receipt:Receipt={version:1,operation,partition:parent,stage};
 writeReceipt(paths.receipt,receipt);
 afterReceipt?.('stage',paths.root);
 const validate=()=>{if(!same(identityParent(partition),parent)||!same(readDirectory(paths.root)?.id??unsafe(),stage))return unsafe();check();};
 return Object.freeze({
  directory:paths.root,
  write(leaf:Leaf,bytes:Buffer){
   validate();
   const file=path.join(paths.root,leaf),fd=fs.openSync(file,fs.constants.O_WRONLY|fs.constants.O_CREAT|fs.constants.O_EXCL|fs.constants.O_NOFOLLOW,0o600);
   try{
    const id=identity(fs.fstatSync(fd,{bigint:true}));
    writeReceipt(paths.leaf(leaf),{...receipt,leaf,file:id});
    afterReceipt?.(leaf,file);
    current(file,id);validate();fs.writeFileSync(fd,bytes);fs.fsyncSync(fd);
    current(file,id);
   }finally{fs.closeSync(fd);}
  },
  validate(leavesExpected:readonly Leaf[]){
   validate();
   const files=fs.readdirSync(paths.root);
   if(files.length!==leavesExpected.length||files.some(name=>!leavesExpected.includes(name as Leaf)))return unsafe();
   for(const leaf of leavesExpected){
    const b=readReceipt(paths.leaf(leaf),operation,leaf),p=readFile(path.join(paths.root,leaf),2*1024*1024);
    if(!b?.file||!p||!same(b.file,p.id)||!same(b.record.stage,stage)||!same(b.record.partition,parent))return unsafe();
   }
   sync(paths.root);
  },
  cleanup:()=>cleanup(partition,operation,check)
 });
}
