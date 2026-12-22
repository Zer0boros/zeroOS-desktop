// Connection07 W65: the one state-touching GET (/context?activity=user renews idle activity) needs a request context that a
// cross-site page cannot produce. Rule (gate amendment, 2026-10-28-users-management.md): Origin equal to the process
// authority origin (native iOS shape), or no Origin with Sec-Fetch-Site: same-origin (same-origin browser fetch shape).
// Any present Sec-Fetch-Site other than same-origin refuses. Fetch Metadata is request context only, never identity:
// cookie, signed proof and session checks are unchanged. Passive GETs keep their existing Origin rule and never renew.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {ACTIVITY_TARGET,PRIVATE_COOKIE,privateRequestGuard}=await import('./privateRequestGuard.js');
const minute=60_000,ACTIVITY='/context?activity=user';
async function clocked(t:test.TestContext){let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await privateListenerFixture(t,{now:()=>now});await f.enroll();return {f,advance:(n:number)=>{now+=n;}};}
// Real request shapes. Browser rows are the headers Chrome 156 actually sent (c07/evidence/w65/chrome-capture.json):
// a same-origin fetch GET carries no Origin and Sec-Fetch-Site: same-origin; cross-site img/no-cors/navigation GETs carry
// no Origin and Sec-Fetch-Site: cross-site. The native iOS shape (owner brief) sends Origin and no Fetch Metadata.
const browserSameOrigin={origin:null,'sec-fetch-site':'same-origin','sec-fetch-mode':'cors','sec-fetch-dest':'empty'};
// Content-Type is left out on purpose: the proof binds the request content type (unchanged, pre-existing), and the fixture
// signs '' for GET. W65 does not touch that binding; whether the native client signs the Content-Type it sends is outside W65.
const nativeIOS=(origin:string)=>({origin,'x-zeroos-personal':'1'});
const refusedShapes:Record<string,Record<string,string|null>>={
 'no Origin and no Fetch Metadata (Infra h03 o2 shape)':{origin:null},
 'no Origin, Sec-Fetch-Site cross-site (img)':{origin:null,'sec-fetch-site':'cross-site','sec-fetch-mode':'no-cors','sec-fetch-dest':'image'},
 'no Origin, Sec-Fetch-Site cross-site (no-cors fetch)':{origin:null,'sec-fetch-site':'cross-site','sec-fetch-mode':'no-cors','sec-fetch-dest':'empty'},
 'no Origin, Sec-Fetch-Site cross-site (navigation)':{origin:null,'sec-fetch-site':'cross-site','sec-fetch-mode':'navigate','sec-fetch-dest':'document'},
 'no Origin, Sec-Fetch-Site same-site':{origin:null,'sec-fetch-site':'same-site'},
 'no Origin, Sec-Fetch-Site none (typed URL)':{origin:null,'sec-fetch-site':'none','sec-fetch-mode':'navigate'},
 'no Origin, Sec-Fetch-Site empty':{origin:null,'sec-fetch-site':''},
 'no Origin, Sec-Fetch-Site Same-Origin (not exact)':{origin:null,'sec-fetch-site':'Same-Origin'},
};
test('W65 repro: a signed activity GET with a valid cookie and proof but no Origin and no Fetch Metadata is refused and does not renew',async t=>{
 const {f,advance}=await clocked(t);advance(50*minute);
 const r=await f.request('GET',ACTIVITY,{},{origin:null},true);assert.equal(r.status,403,'Infra o2: GET /context?activity=user without Origin must be refused');
 advance(11*minute);assert.equal((await f.request('GET','/context',{},{},true)).status,401,'the refused request did not extend idle activity');
});
for(const [name,extra] of Object.entries(refusedShapes))test(`W65 refuses activity GET: ${name}`,async t=>{
 const {f,advance}=await clocked(t);advance(50*minute);
 assert.equal((await f.request('GET',ACTIVITY,{},extra,true)).status,403);
 advance(11*minute);assert.equal((await f.request('GET','/context',{},{},true)).status,401,'no renewal');
});
test('W65 refuses activity GET with the authority Origin but a cross-site Sec-Fetch-Site, and with a foreign Origin',async t=>{
 const {f}=await clocked(t);
 assert.equal((await f.request('GET',ACTIVITY,{},{'sec-fetch-site':'cross-site'},true)).status,403);
 assert.equal((await f.request('GET',ACTIVITY,{},{origin:'https://zeroos.home.arpa:8444'},true)).status,403);
 assert.equal((await f.request('GET',ACTIVITY,{},{origin:'https://zeroos.home.arpa:8443.evil'},true)).status,403);
 // 04b A13: the portless RP origin is a WebAuthn clientDataJSON value only, never an HTTP Origin.
 assert.equal((await f.request('GET',ACTIVITY,{},{origin:'https://zeroos.home.arpa'},true)).status,403,'A13 portless Origin');
});
test('W65 admits the real same-origin browser shape (no Origin, Sec-Fetch-Site same-origin) and it renews activity',async t=>{
 const {f,advance}=await clocked(t);advance(50*minute);
 const r=await f.request('GET',ACTIVITY,{},browserSameOrigin,true);assert.equal(r.status,200,r.text);
 advance(50*minute);assert.equal((await f.request('GET','/context',{},{},true)).status,200,'renewed');advance(11*minute);assert.equal((await f.request('GET','/context',{},{},true)).status,401);
});
test('W65 admits the native iOS shape (authority Origin, no Fetch Metadata) and it renews activity',async t=>{
 const {f,advance}=await clocked(t);advance(50*minute);
 const r=await f.request('GET',ACTIVITY,{},nativeIOS(f.authority.origin),true);assert.equal(r.status,200,r.text);
 advance(50*minute);assert.equal((await f.request('GET','/context',{},{},true)).status,200,'renewed');
});
// o2-native-min (Infra h05-c07 ADDENDUM-01 row; iOS team on the sync board, 15:30 CET): the real native activity GET carries
// only the authority Origin, the session cookie and the signed proof. No x-zeroos-personal, no Content-Type, no Sec-Fetch-Site
// and no body. It must be admitted. The null entries remove any header the fixture would otherwise send.
const nativeMin=(origin:string)=>({origin,'x-zeroos-personal':null,'content-type':null,'content-length':null,'sec-fetch-site':null,'sec-fetch-mode':null,'sec-fetch-dest':null});
test('W65 o2-native-min: authority Origin + session cookie + signed proof only (no x-zeroos-personal, Content-Type or Sec-Fetch-Site) is admitted with 200 and renews',async t=>{
 const {f,advance}=await clocked(t);advance(50*minute);
 assert.equal(f.authority.origin,'https://zeroos.home.arpa:8443','the authority origin of the legacy developer host');
 const r=await f.request('GET',ACTIVITY,{},nativeMin(f.authority.origin),true);assert.equal(r.status,200,r.text);
 advance(50*minute);assert.equal((await f.request('GET','/context',{},{},true)).status,200,'renewed');
});
test('W65 o2-native-min at the guard: exactly Host, Origin, Cookie and the proof header route the activity GET as protected',()=>{
 const route=privateRequestGuard({method:'GET',url:ACTIVITY,rawHeaders:['Host','zeroos.home.arpa:8443','Origin','https://zeroos.home.arpa:8443','Cookie',PRIVATE_COOKIE+'='+'a'.repeat(43),'x-zeroos-proof','opaque']});
 assert.equal(route.kind,'protected');assert.equal(route.target,ACTIVITY);
 assert.deepEqual([...route.headers.keys()].sort(),['cookie','host','origin','x-zeroos-proof']);
});
test('W65 keeps the crypto binding: an admitted request shape still needs the cookie and a proof bound to this exact target',async t=>{
 const {f}=await clocked(t);
 const passive=f.proof('GET','/context','');
 assert.equal((await f.request('GET',ACTIVITY,{},{...browserSameOrigin,'x-zeroos-proof':passive})).status,401,'passive proof cannot be replayed to the activity target');
 assert.equal((await f.request('GET',ACTIVITY,{},{...browserSameOrigin,cookie:null},true)).status,401,'no cookie');
 assert.equal((await f.request('GET',ACTIVITY,{},browserSameOrigin,false)).status,401,'no proof (live cookie: 401, ruling R-1)');
});
test('W65 does not widen or narrow passive GETs: same-origin browser polls without Origin stay admitted and never renew',async t=>{
 const {f,advance}=await clocked(t);
 for(const target of ['/context','/conversations?access=user','/projects'])for(const extra of [{origin:null},browserSameOrigin])assert.equal((await f.request('GET',target,{},extra,true)).status,200,target);
 for(let n=0;n<3;n++){advance(20*minute);const r=await f.request('GET','/context',{},browserSameOrigin,true);assert.equal(r.status,n<2?200:401,'passive polls do not extend the session');}
});
// X C07 r01 I-1: the listener does not import ACTIVITY_TARGET; it renews on its own literal (privateListener.ts:84). Drift between
// the two is caught behaviourally by the renew tests above (W65-M6/M7 drift mutants are killed), not by this equality.
test('W65 guard ACTIVITY_TARGET equals the activity literal (the listener renews on its own literal at privateListener.ts:84)',()=>{
 assert.equal(ACTIVITY_TARGET,ACTIVITY);
});
