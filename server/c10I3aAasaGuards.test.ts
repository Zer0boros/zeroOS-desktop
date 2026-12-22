// C10-I3a (native-auth/c10-plan/PLAN.md, "one server: AASA and W65/W66 together"). Tests only, Builder C10T.
// ONE createPrivateServer with the associatedApps slot, over loopback (ephemeral TCP port, 127.0.0.1, never DNS):
//  - the AASA GET on the association site (Host = RP host) is 200 with the exact association Content-Type;
//  - the AASA on the :8443 web site, and with a no-marker wrong Host, is the association 403 (exact Content-Type, no charset);
//  - the W65 o2-native-min activity GET on the web site is admitted; cross-site and no-Origin-no-Fetch-Metadata are refused;
//  - the W66 page meta names the authority origin and the W66 Host variants are refused before the page is served;
//  - Personal routes on the association site are 403 and never reach the Personal handler (no identity call, association wire).
// L1/L2 independence (c09 correction on step09): no profile republish, no rpId change (L1 untouched); no excludeCredentials
// input at all (L2 untouched). Only the c09 slot as stored at 1852a4d7 (one fixture app ID) is used.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {createPrivateServer}=await import('./privateListener.js');
const {AASA,DUMMY_SHA,GENERIC,RP,dummyApps,sha}=await import('./w61Aasa.fixture.js');
const {LEGACY_PRIVATE_AUTHORITY,withPersonalAuthority}=await import('../shared/contracts/privateConnection.js');
const {PRIVATE_COOKIE}=await import('./privateRequestGuard.js');

const ACTIVITY='/context?activity=user',WEB=LEGACY_PRIVATE_AUTHORITY.host,ORIGIN=LEGACY_PRIVATE_AUTHORITY.origin;
const ASSOCIATION_CT='application/json',PERSONAL_CT='application/json; charset=utf-8';
const PAGE='<!doctype html><html><head><title>Personal</title></head><body>Personal test page</body></html>';
const metaValues=(html:string)=>[...html.matchAll(/<meta\s+name="zeroos-personal-origin"\s+content="([^"]*)">/g)].map(m=>m[1]);
type Reply={status:number;headers:http.IncomingHttpHeaders;body:Buffer;text:string};

async function oneServer(t:test.TestContext){
 const f=await privateListenerFixture(t);assert.deepEqual({...f.identity.privateAuthority},{...LEGACY_PRIVATE_AUTHORITY},'legacy authority control');
 // The enrollment ceremony's own sign-in issues the session; capture its token (the fixture keeps the cookie internal).
 let token='';const finish=f.identity.finishRemoteAuthentication.bind(f.identity);
 const capture=t.mock.method(f.identity,'finishRemoteAuthentication',async(...a:Parameters<typeof finish>)=>{const session=await finish(...a);token=session.token;return session;});
 await f.enroll();capture.mock.restore();assert.ok(token,'enrollment sign-in issued a session');
 const cookie=`${PRIVATE_COOKIE}=${token}`,proof=(method:string,target:string)=>f.proof(method,target,'');
 // Spies on the identity entry points the Personal handler uses for any non-static route.
 const seen={admitRemote:0,beginRemoteAuthentication:0,beginRemoteEnrollment:0};
 for(const name of Object.keys(seen) as (keyof typeof seen)[]){const original=(f.identity as any)[name].bind(f.identity);t.mock.method(f.identity as any,name,(...a:unknown[])=>{seen[name]++;return original(...a);});}
 const server=createPrivateServer(f.identity,f.binding,{'/':withPersonalAuthority(PAGE,ORIGIN),'/personal.js':'// synthetic','/personal.css':''},undefined,dummyApps());
 await new Promise<void>(res=>server.listen(0,'127.0.0.1',res));t.after(()=>new Promise<void>(res=>{server.closeAllConnections();server.close(()=>res());}));
 const port=(server.address() as AddressInfo).port;
 const send=(method:string,target:string,headers:Record<string,string>,body?:string)=>new Promise<Reply>((resolve,reject)=>{
  const q=http.request({host:'127.0.0.1',port,method,path:target,headers:{...headers,...(body===undefined?{}:{'content-length':String(Buffer.byteLength(body))})},agent:false},res=>{const c:Buffer[]=[];res.on('data',d=>c.push(d));res.on('end',()=>{const b=Buffer.concat(c);resolve({status:res.statusCode!,headers:res.headers,body:b,text:b.toString('utf8')});});});
  q.on('error',reject);q.end(body);
 });
 const signedActivity=(extra:Record<string,string>)=>({host:WEB,cookie,'x-zeroos-proof':proof('GET',ACTIVITY),...extra});
 return {f,send,seen,cookie,proof,signedActivity,calls:()=>seen.admitRemote+seen.beginRemoteAuthentication+seen.beginRemoteEnrollment};
}
function associationRefusal(r:Reply,label:string){
 assert.equal(r.status,403,label+': status');assert.equal(r.headers['content-type'],ASSOCIATION_CT,label+': association Content-Type (exact, no charset)');
 assert.deepEqual(JSON.parse(r.text),GENERIC,label+': generic body');for(const h of ['set-cookie','location','www-authenticate'])assert.equal(r.headers[h],undefined,label+': no '+h);
}
function personalRefusal(r:Reply,label:string){
 assert.equal(r.status,403,label+': status');assert.equal(r.headers['content-type'],PERSONAL_CT,label+': refused by the Personal handler (its Content-Type)');
 assert.equal(r.headers['set-cookie'],undefined,label+': no cookie');assert.equal(r.text.includes('webcredentials'),false,label+': never the AASA body');
}

test('C10-I3a one server: AASA on the association site is 200 (exact Content-Type); on the web site and with a no-marker wrong Host it is the association 403',async t=>{
 const s=await oneServer(t);
 for(const [label,headers] of [['association marker',{host:RP,'x-zeroos-site':'association'}],['no marker (direct)',{host:RP}]] as [string,Record<string,string>][]){
  const r=await s.send('GET',AASA,headers);assert.equal(r.status,200,label);assert.equal(r.headers['content-type'],ASSOCIATION_CT,label+': exact Content-Type');
  assert.equal(sha(r.body),DUMMY_SHA,label+': the fixture AASA bytes');assert.equal(r.headers['set-cookie'],undefined,label);
  assert.equal(metaValues(r.text).length,0,label+': no page meta in the AASA');
 }
 for(const [label,headers] of [
  ['web site (:8443 marker) with the RP Host',{host:RP,'x-zeroos-site':'web'}],
  ['web site (:8443 marker) with the web Host',{host:WEB,'x-zeroos-site':'web'}],
  ['no marker, web :8443 Host',{host:WEB}],
  ['no marker, foreign Host',{host:'evil.example'}],
  ['no marker, uppercase RP Host',{host:RP.toUpperCase()}],
  ['no marker, RP Host with a port',{host:RP+':443'}],
 ] as [string,Record<string,string>][])associationRefusal(await s.send('GET',AASA,headers),'AASA '+label);
 assert.equal(s.calls(),0,'no AASA request touched identity');
});

test('C10-I3a one server: W65 o2-native-min activity GET on the web site is admitted beside the slot; cross-site and no-Origin-no-Fetch-Metadata are refused',async t=>{
 const s=await oneServer(t);
 const before=s.seen.admitRemote;
 const min=await s.send('GET',ACTIVITY,s.signedActivity({origin:ORIGIN}));
 assert.equal(min.status,200,'o2-native-min admitted: '+min.text);assert.equal(min.headers['content-type'],PERSONAL_CT);assert.equal(JSON.parse(min.text).ok,true);
 assert.ok(s.seen.admitRemote>before,'admitted through the Personal handler');
 const web=await s.send('GET',ACTIVITY,s.signedActivity({origin:ORIGIN,'x-zeroos-site':'web'}));assert.equal(web.status,200,'o2-native-min through the :8443 web site marker: '+web.text);
 const same=await s.send('GET',ACTIVITY,s.signedActivity({'sec-fetch-site':'same-origin','sec-fetch-mode':'cors','sec-fetch-dest':'empty'}));assert.equal(same.status,200,'same-origin browser shape control: '+same.text);
 for(const [label,extra] of [
  ['cross-site (no Origin, Sec-Fetch-Site cross-site)',{'sec-fetch-site':'cross-site','sec-fetch-mode':'no-cors','sec-fetch-dest':'image'}],
  ['cross-site with the authority Origin',{origin:ORIGIN,'sec-fetch-site':'cross-site'}],
  ['cross-site via the web site marker',{'x-zeroos-site':'web','sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document'}],
  ['no Origin and no Fetch Metadata',{}],
  ['no Origin and no Fetch Metadata via the web site marker',{'x-zeroos-site':'web'}],
 ] as [string,Record<string,string>][])personalRefusal(await s.send('GET',ACTIVITY,s.signedActivity(extra)),'activity '+label);
 associationRefusal(await s.send('GET',ACTIVITY,s.signedActivity({origin:ORIGIN,'x-zeroos-site':'association'})),'activity via the association site');
});

test('C10-I3a one server: W66 page meta names the authority origin; W66 Host variants are refused before the page beside the slot',async t=>{
 const s=await oneServer(t);
 for(const [label,headers] of [['web Host',{host:WEB}],['web site marker',{host:WEB,'x-zeroos-site':'web'}],['forwarded headers',{host:WEB,'x-forwarded-host':RP,'forwarded':'host='+RP+';proto=https'}]] as [string,Record<string,string>][]){
  const r=await s.send('GET','/',headers);assert.equal(r.status,200,label);assert.deepEqual(metaValues(r.text),[ORIGIN],label+': exactly one meta naming the authority origin');
  assert.equal(r.text.includes('webcredentials'),false,label+': the page is never the AASA');
 }
 const variants={uppercase:WEB.toUpperCase(),'trailing dot':WEB.replace(/:([0-9]+)$/,'.:$1'),'port missing (the RP Host)':WEB.replace(/:[0-9]+$/,'')};
 assert.deepEqual(Object.values(variants),['ZEROOS.HOME.ARPA:8443','zeroos.home.arpa.:8443',RP]);
 for(const [name,host] of Object.entries(variants)){
  for(const marker of [undefined,'web']){
   const label=`W66 Host variant ${name}${marker?' via the web site marker':''}`,r=await s.send('GET','/',{host,...(marker?{'x-zeroos-site':marker}:{})});
   personalRefusal(r,label);assert.deepEqual(metaValues(r.text),[],label+': page not served');assert.equal(r.text.includes('</head>'),false,label);
  }
 }
 const viaAssociation=await s.send('GET','/',{host:WEB,'x-zeroos-site':'association'});associationRefusal(viaAssociation,'page via the association site');assert.deepEqual(metaValues(viaAssociation.text),[]);
});

test('C10-I3a one server: Personal routes on the association site are the association 403 and never reach the Personal handler',async t=>{
 const s=await oneServer(t),A={'x-zeroos-site':'association'};
 const before=s.calls();
 const rows:[string,string,Record<string,string>,string?][]=[
  ['GET','/',{host:WEB,...A}],['GET','/personal.js',{host:WEB,...A}],['GET','/context',{host:WEB,origin:ORIGIN,cookie:s.cookie,'x-zeroos-proof':s.proof('GET','/context'),...A}],
  ['GET',ACTIVITY,s.signedActivity({origin:ORIGIN,...A})],['GET','/users',{host:WEB,origin:ORIGIN,cookie:s.cookie,...A}],
  ['POST','/login/begin',{host:WEB,origin:ORIGIN,'content-type':'application/json','x-zeroos-personal':'1',...A},JSON.stringify({browserKey:'x'})],
  ['POST','/enroll/begin',{host:RP,origin:ORIGIN,'content-type':'application/json','x-zeroos-personal':'1',...A},JSON.stringify({invitation:'x',browserKey:'x'})],
  ['GET','/context',{host:RP,...A}],['GET','/',{host:RP,...A}],
 ];
 for(const [method,target,headers,body] of rows)associationRefusal(await s.send(method,target,headers,body),`${method} ${target} (Host ${headers.host}) on the association site`);
 assert.equal(s.calls(),before,'no Personal identity entry point was called for association-site traffic');
 // Control: the same signed Personal read on the web site does reach the Personal handler.
 const ok=await s.send('GET','/context',{host:WEB,origin:ORIGIN,cookie:s.cookie,'x-zeroos-proof':s.proof('GET','/context')});
 assert.equal(ok.status,200,ok.text);assert.ok(s.calls()>before,'control reached the Personal handler');
});
