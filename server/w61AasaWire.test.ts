// Connection09 W61 (A): binding wire rules for the AASA response, as Infra h06-w61 checks them strictly.
// Raw loopback bytes from the real createPrivateServer (ephemeral TCP port). Fixture app IDs only; not Apple retrieval.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
import {privateSecurityHeaders} from './privateRequestGuard.js';
import {createPrivateServer} from './privateListener.js';
import {privateListenerFixture} from './privateListener.fixture.js';
import {withAssociation} from './privateAssociation.js';
import {parseAssociatedApps,aasaBody} from '../shared/contracts/associatedDomains.js';
import {AASA,DUMMY,DUMMY_SHA,GENERIC,PORT_PROFILE,RP,cases,dummyApps,sha} from './w61Aasa.fixture.js';

type Raw={status:number;headers:[string,string][];body:Buffer};
async function serve(t:{after(fn:()=>unknown):void},server:http.Server){
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const port=(server.address() as AddressInfo).port;
 return (head:string)=>new Promise<Raw>((resolve,reject)=>{const s=net.connect(port,'127.0.0.1');const c:Buffer[]=[];s.on('data',d=>c.push(d));s.on('error',reject);
  s.on('end',()=>{const all=Buffer.concat(c),cut=all.indexOf('\r\n\r\n');const lines=all.subarray(0,cut).toString('latin1').split('\r\n');
   resolve({status:Number(lines[0].split(' ')[1]),headers:lines.slice(1).map(l=>{const i=l.indexOf(':');return [l.slice(0,i).toLowerCase(),l.slice(i+1).trim()] as [string,string];}),body:all.subarray(cut+4)});});
  s.end(head+'Connection: close\r\n\r\n');});
}
const one=(r:Raw,name:string)=>{const v=r.headers.filter(([k])=>k===name);assert.equal(v.length,1,`exactly one ${name}`);return v[0][1];};
const none=(r:Raw,pred:(k:string)=>boolean,label:string)=>assert.deepEqual(r.headers.filter(([k])=>pred(k)),[],label);
function assertWire(r:Raw,label:string){
 assert.equal(one(r,'content-type'),'application/json',`${label}: Content-Type exactly application/json (no charset)`);
 assert.equal(one(r,'cache-control'),'no-store',`${label}: Cache-Control exactly no-store`);
 assert.equal(one(r,'x-content-type-options'),'nosniff',label);
 assert.equal(one(r,'content-security-policy'),privateSecurityHeaders['Content-Security-Policy'],`${label}: product CSP`);
 none(r,k=>k==='content-encoding'||k==='transfer-encoding'||k==='set-cookie'||k.startsWith('access-control-')||k==='location',`${label}: no encoding/chunking/cookie/CORS/redirect`);
}
test('W61 wire 200: exact bytes, exact Content-Length, exact headers, no BOM',async t=>{
 const f=await privateListenerFixture(t),send=await serve(t,createPrivateServer(f.identity,f.binding,{'/':'x','/personal.js':'','/personal.css':''},undefined,dummyApps()));
 for(const marker of ['','X-ZeroOS-Site: association\r\n']){
  const r=await send(`GET ${AASA} HTTP/1.1\r\nHost: ${RP}\r\n${marker}`);
  assert.equal(r.status,200);assertWire(r,'200');
  assert.equal(one(r,'content-length'),String(r.body.length),'exact Content-Length');
  assert.notDeepEqual([...r.body.subarray(0,3)],[0xef,0xbb,0xbf],'no BOM');assert.equal(r.body[0],0x7b,'body starts with {');
  assert.equal(sha(r.body),DUMMY_SHA);assert.deepEqual(JSON.parse(r.body.toString()),{webcredentials:{apps:[DUMMY]}});
 }
});
test('W61 wire 403: HEAD, Host with :443, wrong host/path/method all get the exact generic 403 with the same header rules',async t=>{
 const f=await privateListenerFixture(t),send=await serve(t,createPrivateServer(f.identity,f.binding,{'/':'x','/personal.js':'','/personal.css':''},undefined,dummyApps()));
 const generic=Buffer.from(JSON.stringify(GENERIC));
 for(const [label,head,body] of [
  ['HEAD',`HEAD ${AASA} HTTP/1.1\r\nHost: ${RP}\r\nX-ZeroOS-Site: association\r\n`,false],
  ['Host :443',`GET ${AASA} HTTP/1.1\r\nHost: ${RP}:443\r\nX-ZeroOS-Site: association\r\n`,true],
  ['Host :443 unmarked',`GET ${AASA} HTTP/1.1\r\nHost: ${RP}:443\r\n`,true],
  ['Host case',`GET ${AASA} HTTP/1.1\r\nHost: ZEROOS.home.arpa\r\nX-ZeroOS-Site: association\r\n`,true],
  ['Host trailing dot',`GET ${AASA} HTTP/1.1\r\nHost: ${RP}.\r\nX-ZeroOS-Site: association\r\n`,true],
  ['.json',`GET ${AASA}.json HTTP/1.1\r\nHost: ${RP}\r\nX-ZeroOS-Site: association\r\n`,true],
  ['query',`GET ${AASA}?a=1 HTTP/1.1\r\nHost: ${RP}\r\nX-ZeroOS-Site: association\r\n`,true],
  ['POST',`POST ${AASA} HTTP/1.1\r\nHost: ${RP}\r\nX-ZeroOS-Site: association\r\nContent-Length: 0\r\n`,true],
  ['OPTIONS',`OPTIONS ${AASA} HTTP/1.1\r\nHost: ${RP}\r\nX-ZeroOS-Site: association\r\nOrigin: https://${RP}\r\n`,true],
 ] as [string,string,boolean][]){
  const r=await send(head);assert.equal(r.status,403,label);assertWire(r,label);
  assert.equal(one(r,'content-length'),String(generic.length),`${label}: exact Content-Length of the generic body`);
  assert.deepEqual(r.body,body?generic:Buffer.alloc(0),`${label}: exact generic 403 JSON`);
 }
});
test('W61 wire apps: configured order kept; duplicates, non-10-char Team IDs, bare TEAMID.bundle and extra keys refused',()=>{
 const two={webcredentials:['ZZZZZZZZZ9.local.zeroos.phone',DUMMY]};
 assert.equal(aasaBody(parseAssociatedApps(two)),'{"webcredentials":{"apps":["ZZZZZZZZZ9.local.zeroos.phone","DUMMYTEAM0.local.zeroos.phone"]}}','order kept, not sorted');
 const handler=withAssociation(()=>assert.fail('not delegated'),PORT_PROFILE(),parseAssociatedApps(two));assert.equal(typeof handler,'function');
 for(const [label,slot] of [
  ['duplicate',{webcredentials:[DUMMY,DUMMY]}],['team 9',{webcredentials:['DUMMYTEAM.local.zeroos.phone']}],['team 11',{webcredentials:['DUMMYTEAM00.local.zeroos.phone']}],
  ['bare TEAMID.bundle',{webcredentials:['DUMMYTEAM0.phone']}],['lowercase team',{webcredentials:['dummyteam0.local.zeroos.phone']}],['wildcard',{webcredentials:['DUMMYTEAM0.*']}],
  ['extra top key',{webcredentials:[DUMMY],applinks:{}}],['served shape as slot',{webcredentials:{apps:[DUMMY]}}],['apps key',{apps:[DUMMY]}],['non-string',{webcredentials:[DUMMY,1]}],['empty',{webcredentials:[]}],
 ] as [string,unknown][])assert.throws(()=>parseAssociatedApps(slot),/Associated apps are invalid/,label);
 assert.deepEqual(Object.keys(JSON.parse(aasaBody(dummyApps()))),['webcredentials']);assert.deepEqual(Object.keys(JSON.parse(aasaBody(dummyApps())).webcredentials),['apps'],'closed keys at every level');
});
// E-CTYPE-CHARSET / E-CTYPE-CASE (A steering 16:38 CET; Helper2 CORRECTIONS-r3 erratum (a), 7e444db9…): the AASA Content-Type is
// compliant only when it is exactly 'application/json'. A parameter or a case variant is a failure, even though a media-type-only
// evaluator (h03 lib/aasa.mjs:36-37: split(';')[0].trim().toLowerCase()) would accept it.
const strictAasaContentType=(v:unknown)=>v==='application/json';
const lenientMediaType=(v:unknown)=>String(v??'').split(';')[0].trim().toLowerCase()==='application/json';
test('W61 E-CTYPE-CHARSET/E-CTYPE-CASE: a Content-Type with a parameter or a case variant is non-compliant; the product sends exactly application/json',async t=>{
 const ctype=(cases as unknown as {evaluatorMustReject:{id:string;response?:{contentType?:string};failField:string}[]}).evaluatorMustReject.filter(c=>c.failField==='contentType');
 const byId=Object.fromEntries(ctype.map(c=>[c.id,c.response?.contentType]));
 assert.equal(byId['E-CTYPE-CHARSET'],'application/json; charset=utf-8','fixture case E-CTYPE-CHARSET');
 assert.equal(byId['E-CTYPE-CASE'],'Application/JSON','fixture case E-CTYPE-CASE');
 for(const c of ctype)assert.equal(strictAasaContentType(c.response?.contentType),false,`${c.id} is non-compliant`);
 assert.equal(lenientMediaType(byId['E-CTYPE-CHARSET']),true,'the named case discriminates: a media-type-only check would wrongly pass it');
 assert.equal(lenientMediaType(byId['E-CTYPE-CASE']),true,'the named case discriminates: a case-folding check would wrongly pass it');
 assert.equal(strictAasaContentType((cases as unknown as {positive:{response:{headersExact:Record<string,string>}}}).positive.response.headersExact['content-type']),true,'positive fixture');
 const f=await privateListenerFixture(t),send=await serve(t,createPrivateServer(f.identity,f.binding,{'/':'x','/personal.js':'','/personal.css':''},undefined,dummyApps()));
 for(const head of [`GET ${AASA} HTTP/1.1\r\nHost: ${RP}\r\nX-ZeroOS-Site: association\r\n`,`GET ${AASA} HTTP/1.1\r\nHost: ${RP}:443\r\nX-ZeroOS-Site: association\r\n`]){
  const r=await send(head);assert.equal(strictAasaContentType(one(r,'content-type')),true,`product ${r.status} Content-Type is exactly application/json`);
 }
});
