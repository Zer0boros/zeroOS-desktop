/**
 * W64: claim-code rate-limit grouping ("source") for /enroll/begin. Grouping only: never authority, never logged or returned.
 * Behind the supervised Caddy the private server listens on a 0600 unix socket, so the socket peer is always Caddy.
 * REQUIRES S3: this header is trustworthy only because the generated product Caddyfile overwrites it (`header_up
 * X-ZeroOS-Client-Addr {remote_host}`, set, never append; privateTransport.ts, landed with S3 on connection-step07 and
 * pinned by clientSource.test.ts "S3 …" and "Connection12 …"). S2 must never ship without S3 (X W64-S2 review r01 M-1).
 * Only that header, only on the private socket, groups claims. TCP peers never read it. Anything missing or invalid fails
 * closed to one named shared bucket. Grouping only: clients behind one NAT or shared address share a group (not per-person).
 * Gate: docs/architecture-gates/2026-10-28-users-management.md item 5, :29, :47 and the Connection07 amendment (2026-10-29).
 */
import {isIP} from 'node:net';
export const CLIENT_ADDR_HEADER='x-zeroos-client-addr';
export const PROXY_MISSING='proxy-missing';
/** D3: written but inactive while private binds refuse IPv6 (privateTransport.ts). */
export const IPV6_GROUP_BY_64=false;
export type PeerKind='private-socket'|'direct';
const MAX_ADDRESS_LENGTH=45;
function ipv6Groups(value:string):number[]{
 let text=value.toLowerCase();
 const dotted=text.lastIndexOf(':');
 if(text.includes('.')){const o=text.slice(dotted+1).split('.').map(Number);text=text.slice(0,dotted+1)+((o[0]<<8)|o[1]).toString(16)+':'+((o[2]<<8)|o[3]).toString(16);}
 const [head,tail]=text.includes('::')?text.split('::'):[text,undefined];
 const parts=(s:string|undefined)=>s?s.split(':').map(g=>parseInt(g,16)):[];
 const h=parts(head),t=parts(tail);
 return tail===undefined?h:[...h,...Array(8-h.length-t.length).fill(0),...t];
}
/** Strict single address: no lists, ports, zones, brackets or padding. Returns null when unusable. */
export function normalizeClientAddress(value:unknown,groupIpv6By64=IPV6_GROUP_BY_64):string|null{
 if(typeof value!=='string'||value.length===0||value.length>MAX_ADDRESS_LENGTH||value.includes('%'))return null;
 const family=isIP(value);
 if(family===4)return value;
 if(family!==6)return null;
 const g=ipv6Groups(value);
 if(g.length!==8||g.some(n=>!Number.isInteger(n)||n<0||n>0xffff))return null;
 if(g.slice(0,5).every(n=>n===0)&&g[5]===0xffff)return [g[6]>>8,g[6]&255,g[7]>>8,g[7]&255].join('.');
 return groupIpv6By64?g.slice(0,4).map(n=>n.toString(16)).join(':')+'::/64':g.map(n=>n.toString(16)).join(':');
}
/**
 * peer: how the server was composed AND bound ('private-socket' only for createPrivateServer while listening on a unix path,
 * decided at request entry; L-1). socketAddress: req.socket.remoteAddress captured synchronously at request entry (undefined
 * on a unix socket). header: the raw X-ZeroOS-Client-Addr value, read only for 'private-socket' with no socket address.
 */
export function claimSource(peer:PeerKind,socketAddress:string|undefined,header:unknown):string{
 const value=socketAddress!==undefined?socketAddress:peer==='private-socket'?header:undefined;
 const address=normalizeClientAddress(value);
 return address===null?PROXY_MISSING:'addr:'+address;
}
