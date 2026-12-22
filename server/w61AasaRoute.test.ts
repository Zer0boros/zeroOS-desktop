// W61 Node route (coordinator OQ-4: a Node route, not a Caddy respond). RED until A lands server/privateAssociation.ts.
// In-process loopback server on an ephemeral port with explicit Host headers; never 443, never DNS. See w61Aasa.fixture.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import {LEGACY_PRIVATE_AUTHORITY,profileAuthority,type PrivateConnectionProfile} from '../shared/contracts/privateConnection.js';
import {privateRequestGuard,privateSecurityHeaders,PRIVATE_COOKIE,type PrivateRequest} from './privateRequestGuard.js';
import {AASA,DUMMY,DUMMY_SHA,GENERIC,NEGATIVES,PORTLESS_PROFILE,PORT_PROFILE,RP,assertRefused,cases,dummyApps,negative,route,serve,sha,storedProfile,type Handler,type RefuseCase} from './w61Aasa.fixture.js';

const COOKIE=`${PRIVATE_COOKIE}=${'a'.repeat(43)}`;
const raw=(method:string|undefined,url:string|undefined,...headers:string[]):PrivateRequest=>({method,url,rawHeaders:headers});
const HEADERS_SNAPSHOT={
 'Cache-Control':'no-store','Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
 'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY','Permissions-Policy':'camera=(), microphone=(), geolocation=()'};
/** Positive outcome per P-AASA-GET (D1, D2, D4, OQ-7 no-store). */
function assertServed(r:{status:number;headers:Record<string,unknown>;body:Buffer},label:string){
 const p=cases.positive.response;
 assert.equal(r.status,200,`${label}: status`);
 assert.equal(sha(r.body),DUMMY_SHA,`${label}: body is aasa-dummy.json`);assert.ok(r.body.length<=p.bodyMaxBytes);
 for(const [h,v] of Object.entries(p.headersExact))assert.equal(r.headers[h],v,`${label}: ${h}`);
 for(const h of p.headersRequired)assert.ok(r.headers[h],`${label}: ${h} present`);
 for(const h of p.headersForbidden)assert.equal(r.headers[h],undefined,`${label}: no ${h}`);
 for(const [h,v] of Object.entries(privateSecurityHeaders))assert.equal(r.headers[h.toLowerCase()],v,`${label}: ${h} same as privateSecurityHeaders`);
}
async function handlerFor(authority=PORT_PROFILE()){const m=await route();return m.createAssociationHandler(authority,dummyApps());}

test('W61 T18 pin: privateSecurityHeaders are unchanged (green before and after)',()=>{
 assert.deepEqual({...privateSecurityHeaders},HEADERS_SNAPSHOT);
});

test('W61 D4/D5 pin: privateRequestGuard keeps refusing the AASA path and the native-origin login on every authority (green before and after)',()=>{
 for(const a of [LEGACY_PRIVATE_AUTHORITY,PORT_PROFILE(),PORTLESS_PROFILE()]){
  assert.throws(()=>privateRequestGuard(raw('GET',AASA,'Host',a.host)),/Personal request unavailable/,`${a.origin}: AASA not a general route`);
  assert.throws(()=>privateRequestGuard(raw('GET',AASA,'Host',RP)),/Personal request unavailable/);
  if(a.origin!==`https://${RP}`)assert.throws(()=>privateRequestGuard(raw('POST','/login/finish','Host',a.host,'Origin',`https://${RP}`,'Content-Type','application/json','X-ZeroOS-Personal','1','Content-Length','2'))
   ,/Personal request unavailable/,'D04b-2: Origin https://zeroos.home.arpa stays refused unless it is the web origin');
 }
});

test('W61 OQ-6 guard: associationRequestGuard is true only for GET, the exact path and exactly one Host equal to the RP host',async()=>{
 const {associationRequestGuard:g}=await route();
 for(const a of [PORT_PROFILE(),PORTLESS_PROFILE(),LEGACY_PRIVATE_AUTHORITY]){
  assert.equal(g(raw('GET',AASA,'Host',RP),a),true,`${a.origin}: exact`);
  assert.equal(g(raw('GET',AASA,'host',RP,'Cookie',COOKIE,'Origin','https://evil.example','X-Forwarded-Host','evil.example','X-Forwarded-For','203.0.113.10'),a),true,'cookie, Origin and X-Forwarded-* are ignored');
  const no:[string,PrivateRequest][]=[
   ['HEAD',raw('HEAD',AASA,'Host',RP)],['POST',raw('POST',AASA,'Host',RP)],['lowercase get',raw('get',AASA,'Host',RP)],['no method',raw(undefined,AASA,'Host',RP)],
   [':443',raw('GET',AASA,'Host',`${RP}:443`)],[':8443',raw('GET',AASA,'Host',`${RP}:8443`)],['upper',raw('GET',AASA,'Host',RP.toUpperCase())],['dot',raw('GET',AASA,'Host',`${RP}.`)],
   ['no host',raw('GET',AASA)],['two hosts',raw('GET',AASA,'Host',RP,'Host',RP)],['host value missing',raw('GET',AASA,'Host')],
   ['query',raw('GET',`${AASA}?x=1`,'Host',RP)],['slash',raw('GET',`${AASA}/`,'Host',RP)],['json',raw('GET',`${AASA}.json`,'Host',RP)],['root',raw('GET','/apple-app-site-association','Host',RP)],
   ['no url',raw('GET',undefined,'Host',RP)],['absolute form',raw('GET',`https://${RP}${AASA}`,'Host',RP)],['CRLF',raw('GET',AASA,'Host',`${RP}\r\nX: y`)]];
  for(const [label,req] of no)assert.equal(g(req,a),false,`${a.origin}: ${label}`);
 }
 assert.doesNotThrow(()=>g({rawHeaders:[]} as PrivateRequest,PORT_PROFILE()),'never throws');
});

test('W61 D1/D2/D3 route: GET with Host zeroos.home.arpa returns exactly aasa-dummy.json with the private security headers and no-store',async t=>{
 const send=await serve(t,await handlerFor());
 assertServed(await send('GET',AASA),'P-AASA-GET');
 const body=(await send('GET',AASA)).body.toString('utf8');
 for(const name of Object.keys(NEGATIVES))assert.notEqual(body,negative(name).toString('utf8'),`served body is never ${name}`);
});

test('W61 D4/D12 route: a cookie or forwarding headers never change the outcome and never set a cookie',async t=>{
 const send=await serve(t,await handlerFor());
 assertServed(await send('GET',AASA,{host:RP,cookie:COOKIE}),'N-COOKIE');
 assertServed(await send('GET',AASA,{host:RP,'x-forwarded-for':'203.0.113.10','x-forwarded-host':RP,'x-forwarded-proto':'http'}),'N-XFF');
 assertRefused(await send('GET',AASA,{host:'evil.example','x-forwarded-host':RP}),'X-Forwarded-Host cannot supply the host');
});

const HTTP_CASES=cases.serverMustRefuse.filter(c=>typeof c.expect==='object'&&(c.expect as {status?:number}).status===403);
test(`W61 D5/D7/D8/D9/D10/T15 route: ${HTTP_CASES.length} refusal cases from http-cases-r2.json return the generic 403`,async t=>{
 const send=await serve(t,await handlerFor());
 assertServed(await send('GET',AASA),'control');
 assert.ok(HTTP_CASES.length>=18,'fixture coverage');
 for(const c of HTTP_CASES){
  const q=c.request;const method=q.method??'GET';const headers:Record<string,string>={host:q.hostHeader??RP,...(q.originHeader?{origin:q.originHeader}:{}),...(q.headers??{})};
  const r=await send(method,q.target??AASA,headers,method==='POST'?'{}':undefined);
  if(method==='HEAD'){assert.equal(r.status,403,`${c.id}: status`);assert.equal(r.body.length,0);assert.equal(r.headers['set-cookie'],undefined);continue;}
  assertRefused(r,c.id);
 }
});

test('W61 D14 route: a stored-profile authority serves the same body for its own RP host only',async t=>{
 const other='lab.zeroos.home.arpa';
 const a=profileAuthority(storedProfile(undefined,`https://${other}:8443`,other) as PrivateConnectionProfile);
 const send=await serve(t,await handlerFor(a));
 assertServed(await send('GET',AASA,{host:other}),'own RP host');
 assertRefused(await send('GET',AASA,{host:RP}),'another RP host');
 assertRefused(await send('GET',AASA,{host:`${other}:8443`}),'own web host with port');
});

test('W61 fail closed: createAssociationHandler refuses invalid app IDs at construction',async()=>{
 const m=await route();
 assert.doesNotThrow(()=>m.createAssociationHandler(PORT_PROFILE(),dummyApps()),'control');
 for(const bad of [{webcredentials:[]},{webcredentials:['TEAMID.bundle']},{webcredentials:[DUMMY,DUMMY]},undefined,null])
  assert.throws(()=>m.createAssociationHandler(PORT_PROFILE(),bad as never),JSON.stringify(bad));
});

test('W61 composition: withAssociation serves AASA itself, delegates every other request unchanged, and is the identity without a slot',async t=>{
 const m=await route();
 let delegated=0;
 const next:Handler=(_req,res)=>{delegated++;res.writeHead(403,{'Content-Type':'application/json','X-W61-Next':'1'});res.end(JSON.stringify(GENERIC));};
 assert.equal(m.withAssociation(next,PORT_PROFILE(),undefined),next,'no slot: no AASA route at all');
 const send=await serve(t,m.withAssociation(next,PORT_PROFILE(),dummyApps()));
 assertServed(await send('GET',AASA),'served');assert.equal(delegated,0);
 const r=await send('GET','/context',{host:`${RP}:8443`});assert.equal(r.headers['x-w61-next'],'1','general API reaches next unchanged');assert.equal(delegated,1);
 const w=await send('GET',AASA,{host:`${RP}:8443`});assert.notEqual(w.status,200,'D5: web host never gets the AASA');assert.notEqual(sha(w.body),DUMMY_SHA);
});
