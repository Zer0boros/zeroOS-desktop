// W61 RED tests (Helper2, tests only; no product file changed). Contract: native-auth/c09/CONTRACT-PROPOSAL-r2.md.
// Fixtures in ./fixtures/w61/ are byte-identical copies of native-auth/c09/fixtures (aasa-dummy.json, aasa.schema.json,
// http-cases-r2.json, negative/*). Coordinator answers OQ-4/5/6/7/9 (not Owner): Node route, typed app-ID slot in the stored
// host profile, GET only with Host exactly the RP host, Cache-Control no-store, one dummy app ID.
// The W61 modules do not exist at 323ca40. Tests load them through contract()/route(), which turn an absent module or
// export into one labelled assertion ("W61 RED [module-absent]" / "[export-absent]"), so a red result never comes from
// setup, syntax or an import of an existing module. Specifiers are runtime strings so tsc does not resolve them.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import type {AddressInfo} from 'node:net';
import {parsePrivateConnection,profileAuthority,type PrivateAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import type {PrivateRequest} from './privateRequestGuard.js';

/** The single fixture app ID (OQ-9). Never a provisioned app. */
export const DUMMY='DUMMYTEAM0.local.zeroos.phone';
export const RP='zeroos.home.arpa';
export const AASA='/.well-known/apple-app-site-association';
export const GENERIC={ok:false,error:{message:'Personal request unavailable.'}};
export const sha=(b:Buffer|string)=>createHash('sha256').update(b).digest('hex');
const fx=(name:string)=>readFileSync(new URL(`./fixtures/w61/${name}`,import.meta.url));
export const dummyBytes=fx('aasa-dummy.json');
export const DUMMY_SHA='d7d8a8f0f063c86612d8bfe048b347080430e97c79d6070668c9c8294d8714e6';
export const schema=JSON.parse(fx('aasa.schema.json').toString('utf8')) as Record<string,unknown>;
export type RefuseCase={id:string;planIds?:string[];request:{method?:string;hostHeader?:string;target?:string;port?:number;scheme?:string;sni?:string;headers?:Record<string,string>;cookie?:boolean;originHeader?:string};expect:unknown};
export const cases=JSON.parse(fx('http-cases-r2.json').toString('utf8')) as {rpId:string;path:string;configuredAppIds:string[];
 positive:{response:{status:number;headersExact:Record<string,string>;headersRequired:string[];headersForbidden:string[];bodySha256:string;bodyMaxBytes:number}};
 serverMustRefuse:RefuseCase[];configMustRefuse:{id:string;appIds?:unknown;extraKey?:string}[]};
/** Expected rejection layer per negative body (CONTRACT-PROPOSAL-r2.md 3.1). */
export const NEGATIVES:Readonly<Record<string,'parse'|'keys'|'wc-keys'|'count'|'dup'|'pattern'|'set-mismatch'>>={
 'neg-not-json.txt':'parse','neg-not-object.json':'parse','neg-applinks.json':'keys','neg-appclips.json':'keys','neg-missing-webcredentials.json':'keys',
 'neg-extra-key.json':'wc-keys','neg-missing-entry.json':'count','neg-duplicate.json':'dup','neg-short-teamid.json':'pattern','neg-wildcard.json':'pattern',
 'neg-wrong-team.json':'set-mismatch','neg-wrong-bundle.json':'set-mismatch','neg-extra-entry.json':'set-mismatch'};
export const negative=(name:string)=>fx(`negative/${name}`);
const ID=new RegExp(((schema.properties as any).webcredentials.properties.apps.items.pattern) as string);
/** Test-side evaluator of aasa.schema.json plus the set check; returns the first failing layer or 'ok'. */
export function evaluate(bytes:Buffer,configured:readonly string[]=[DUMMY]):string{
 let v:unknown;try{v=JSON.parse(bytes.toString('utf8'));}catch{return 'parse';}
 if(!v||typeof v!=='object'||Array.isArray(v))return 'parse';
 if(Object.keys(v).join()!=='webcredentials')return 'keys';
 const wc=(v as Record<string,unknown>).webcredentials;if(!wc||typeof wc!=='object'||Array.isArray(wc)||Object.keys(wc).join()!=='apps')return 'wc-keys';
 const apps=(wc as Record<string,unknown>).apps;if(!Array.isArray(apps)||apps.length<1||apps.length>8)return 'count';
 if(new Set(apps).size!==apps.length)return 'dup';
 if(!apps.every(a=>typeof a==='string'&&a.length<=160&&ID.test(a)))return 'pattern';
 if(apps.length!==configured.length||!configured.every(a=>apps.includes(a)))return 'set-mismatch';
 return bytes.length<=131072?'ok':'size';
}

// ---- Interface A implements in Connection09 (documented in native-auth/c09/tests/REPORT.md section 1) ----
export type AssociatedApps={readonly webcredentials:readonly string[]};
export type Handler=(req:http.IncomingMessage,res:http.ServerResponse)=>void|Promise<void>;
/** shared/contracts/associatedDomains.ts (new). */
export type AssociatedDomainsModule={AASA_PATH:string;AASA_MAX_APPS:number;AASA_MAX_BYTES:number;
 parseAssociatedApps(value:unknown):AssociatedApps;aasaBody(apps:AssociatedApps):string};
/** server/privateAssociation.ts (new). */
export type PrivateAssociationModule={
 associationRequestGuard(req:PrivateRequest,authority:PrivateAuthority):boolean;
 createAssociationHandler(authority:PrivateAuthority,apps:AssociatedApps):Handler;
 withAssociation(next:Handler,authority:PrivateAuthority,apps:AssociatedApps|undefined):Handler};
const CONTRACT={spec:'../shared/contracts/associatedDomains.js',file:'shared/contracts/associatedDomains.ts',exports:['AASA_PATH','AASA_MAX_APPS','AASA_MAX_BYTES','parseAssociatedApps','aasaBody']};
const ROUTE={spec:'./privateAssociation.js',file:'server/privateAssociation.ts',exports:['associationRequestGuard','createAssociationHandler','withAssociation']};
async function load<T>(m:{spec:string;file:string;exports:string[]}):Promise<T>{
 let mod:Record<string,unknown>;
 try{mod=await import(m.spec) as Record<string,unknown>;}
 catch(error){
  const e=error as {code?:string;message?:string};
  // Only the W61 module itself being absent is the expected red reason; anything else is rethrown unchanged.
  if(e.code==='ERR_MODULE_NOT_FOUND'&&String(e.message).includes(path.basename(m.file,'.ts')))assert.fail(`W61 RED [module-absent] ${m.file} does not exist yet`);
  throw error;
 }
 const missing=m.exports.filter(x=>!(x in mod));
 if(missing.length)assert.fail(`W61 RED [export-absent] ${m.file} lacks ${missing.join(', ')}`);
 return mod as T;
}
export const contract=()=>load<AssociatedDomainsModule>(CONTRACT);
export const route=()=>load<PrivateAssociationModule>(ROUTE);

// ---- Typed app-ID slot in the stored host profile (coordinator OQ-5) ----
export const STORE='3f2b8c1e-4d5a-4b6c-8d7e-9f0a1b2c3d4e';
export const profileInput=(origin:string,rpId:string,bindAddress='192.168.7.9')=>({version:1,origin,rpId,bindAddress,serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}});
export const storedProfile=(slot:unknown,origin=`https://${RP}:8443`,rpId=RP)=>({...profileInput(origin,rpId),storeId:STORE,...(slot===undefined?{}:{associatedApps:slot})});
/** Parses a stored profile that carries the slot; a refusal of the key itself is the expected red reason at 323ca40. */
export function parseSlot(slot:unknown,origin=`https://${RP}:8443`,rpId=RP):PrivateConnectionProfile&{associatedApps?:AssociatedApps}{
 const value=storedProfile(slot,origin,rpId);
 try{return parsePrivateConnection(value,true) as PrivateConnectionProfile&{associatedApps?:AssociatedApps};}
 catch(error){
  // The same profile without the slot must parse; otherwise the fixture itself is wrong (never a W61 red reason).
  assert.doesNotThrow(()=>parsePrivateConnection(storedProfile(undefined,origin,rpId),true),'fixture profile must parse without the slot');
  throw error;
 }
}
export async function slotAccepted(){
 let parsed;try{parsed=parseSlot({webcredentials:[DUMMY]});}
 catch(error){assert.fail(`W61 RED [slot-absent] parsePrivateConnection(stored) refuses privateConnection.associatedApps (${(error as Error).message})`);}
 assert.deepEqual(parsed.associatedApps,{webcredentials:[DUMMY]},'slot round-trips');return parsed;
}
export const PORT_PROFILE=()=>profileAuthority(storedProfile(undefined) as PrivateConnectionProfile);
export const PORTLESS_PROFILE=()=>profileAuthority(storedProfile(undefined,`https://${RP}`) as PrivateConnectionProfile);

// ---- In-process HTTP (loopback, ephemeral port; never 443, never DNS) ----
export type Reply={status:number;headers:http.IncomingHttpHeaders;body:Buffer};
export async function serve(t:{after(fn:()=>unknown):void},handler:Handler){
 const server=http.createServer({maxHeaderSize:8192},(req,res)=>{Promise.resolve(handler(req,res)).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const port=(server.address() as AddressInfo).port;
 return (method:string,target:string,headers:Record<string,string>={host:RP},body?:string)=>new Promise<Reply>((resolve,reject)=>{
  const req=http.request({host:'127.0.0.1',port,method,path:target,headers:{...headers,...(body===undefined?{}:{'content-length':String(Buffer.byteLength(body))})},agent:false},res=>{
   const chunks:Buffer[]=[];res.on('data',c=>chunks.push(c));res.on('end',()=>resolve({status:res.statusCode!,headers:res.headers,body:Buffer.concat(chunks)}));});
  req.on('error',reject);req.end(body);
 });
}
export const dummyApps=():AssociatedApps=>({webcredentials:[DUMMY]});
/** Asserts the generic 403 refusal: never a redirect, cookie or AASA body. */
export function assertRefused(r:Reply,label:string){
 assert.equal(r.status,403,`${label}: status`);assert.deepEqual(JSON.parse(r.body.toString('utf8')),GENERIC,`${label}: generic body`);
 for(const h of ['location','set-cookie','www-authenticate','refresh'])assert.equal(r.headers[h],undefined,`${label}: no ${h}`);
}
