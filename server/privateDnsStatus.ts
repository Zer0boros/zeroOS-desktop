/** 206 route 2 (S8-d; docs/architecture-gates/2026-12-08-206-route2-name-service.md §5): read the status that the
 *  launcher's name service child (scripts/zeroos_dns.py) writes to <release>/.zeroos-runtime/private-dns.json.
 *  The file is derived and ephemeral, never canonical. It is read with closed checks (regular file, this user, one link,
 *  small, exact keys, the route's own address) and anything else reads as 'unknown'. 'answering' must be fresh: the child
 *  refreshes it every 20 s, so an older file (a crashed launcher) reads as 'not-running'. answeredBefore (another computer
 *  found zeroOS at this address in an earlier session; the child keeps that in private-dns-seen.json) is reported only
 *  with a fresh 'answering'. */
import fs from 'node:fs';
import path from 'node:path';
import type {PrivateDnsStatus} from '../shared/contracts/privateDns.js';

export const PRIVATE_DNS_STATUS_FILE='private-dns.json';
export const PRIVATE_DNS_FRESH_MS=65_000;
const MAX_BYTES=1024;

export function readPrivateDnsStatus(release:string,ipv4:string|undefined,now=Date.now()):PrivateDnsStatus{
 if(!ipv4)return {state:'not-set-up',lastAnsweredAt:null,answeredBefore:false};
 const file=path.join(release,'.zeroos-runtime',PRIVATE_DNS_STATUS_FILE);
 let descriptor:number;
 try{descriptor=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);}
 catch(error){return (error as NodeJS.ErrnoException).code==='ENOENT'?{state:'not-running',lastAnsweredAt:null,answeredBefore:false}:{state:'unknown',lastAnsweredAt:null,answeredBefore:false};}
 try{
  const stat=fs.fstatSync(descriptor);
  if(!stat.isFile()||stat.nlink!==1||stat.uid!==process.getuid?.()||stat.size<1||stat.size>MAX_BYTES||stat.mode&0o022)return {state:'unknown',lastAnsweredAt:null,answeredBefore:false};
  const buffer=Buffer.alloc(MAX_BYTES+1),size=fs.readSync(descriptor,buffer,0,MAX_BYTES+1,0);
  if(size!==stat.size)return {state:'unknown',lastAnsweredAt:null,answeredBefore:false};
  const v=JSON.parse(buffer.subarray(0,size).toString('utf8')) as Record<string,unknown>;
  const ms=(x:unknown)=>typeof x==='number'&&Number.isSafeInteger(x)&&x>0;
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).sort().join(',')!=='answeredBefore,ipv4,lastAnsweredAt,state,updatedAt,version'||v.version!==1||!ms(v.updatedAt)||(v.lastAnsweredAt!==null&&!ms(v.lastAnsweredAt))||typeof v.answeredBefore!=='boolean')return {state:'unknown',lastAnsweredAt:null,answeredBefore:false};
  if(v.ipv4!==ipv4)return {state:'not-running',lastAnsweredAt:null,answeredBefore:false};
  if(v.state==='port-busy')return {state:'port-busy',lastAnsweredAt:null,answeredBefore:false};
  if(v.state!=='answering')return {state:'unknown',lastAnsweredAt:null,answeredBefore:false};
  const updated=v.updatedAt as number;
  if(updated>now+5_000)return {state:'unknown',lastAnsweredAt:null,answeredBefore:false};
  if(now-updated>PRIVATE_DNS_FRESH_MS)return {state:'not-running',lastAnsweredAt:null,answeredBefore:false};
  return {state:'answering',lastAnsweredAt:v.lastAnsweredAt===null?null:new Date(v.lastAnsweredAt as number).toISOString(),answeredBefore:v.answeredBefore as boolean};
 }catch{return {state:'unknown',lastAnsweredAt:null,answeredBefore:false};}
 finally{fs.closeSync(descriptor);}
}
