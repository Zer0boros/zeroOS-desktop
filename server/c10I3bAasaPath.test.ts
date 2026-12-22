// C10-I3b (native-auth/c10-plan/PLAN.md, "AASA path never reaches privateRequestGuard"). Tests only, Builder C10T.
// Every AASA-path request (any method, Host, query, suffix, site marker) is answered by withAssociation with the association
// wire (exact Content-Type application/json): a spy on the Personal handler, and a module spy on privateRequestGuard (its first
// step, privateListener.ts:58), both record 0 calls. Personal/API paths never answer on the 443 association site (marker
// 'association'): 0 calls as well. And the :8443 Host rule in privateRequestGuard (privateRequestGuard.ts:19) stays the only
// Host rule for Personal routes: with no marker, every non-AASA request, whatever its Host, is delegated to the Personal handler
// and its Host decision is the guard's (exact authority Host served, any other Host refused there with the Personal wire).
// L1/L2 independence: no republish or rpId change (L1); no enrollment options at all (L2). Loopback only, synthetic identity.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type {AddressInfo} from 'node:net';
const realGuard=await import('./privateRequestGuard.js');
let guardCalls:{url:string;host:string}[]=[];
const hostOf=(raw:string[])=>{for(let i=0;i<raw.length;i+=2)if(raw[i].toLowerCase()==='host')return raw[i+1];return '';};
mock.module('./privateRequestGuard.js',{namedExports:{...realGuard,privateRequestGuard:(...a:Parameters<typeof realGuard.privateRequestGuard>)=>{guardCalls.push({url:String(a[0].url),host:hostOf(a[0].rawHeaders)});return realGuard.privateRequestGuard(...a);}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {createPrivateServer,createPrivateHandler}=await import('./privateListener.js');
const {withAssociation}=await import('./privateAssociation.js');
const {AASA,DUMMY_SHA,GENERIC,RP,dummyApps,sha}=await import('./w61Aasa.fixture.js');
const {LEGACY_PRIVATE_AUTHORITY}=await import('../shared/contracts/privateConnection.js');

const WEB=LEGACY_PRIVATE_AUTHORITY.host,ORIGIN=LEGACY_PRIVATE_AUTHORITY.origin,assets={'/':'Personal test page','/personal.js':'// synthetic','/personal.css':''};
type Reply={status:number;headers:http.IncomingHttpHeaders;text:string;body:Buffer};
type Handler=(req:http.IncomingMessage,res:http.ServerResponse)=>void|Promise<void>;
async function listen(t:test.TestContext,server:http.Server){
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));t.after(()=>new Promise<void>(r=>{server.closeAllConnections();server.close(()=>r());}));
 const port=(server.address() as AddressInfo).port;
 return (method:string,target:string,headers:Record<string,string>,body?:string)=>new Promise<Reply>((resolve,reject)=>{
  const q=http.request({host:'127.0.0.1',port,method,path:target,headers:{...headers,...(body===undefined?{}:{'content-type':'application/json','content-length':String(Buffer.byteLength(body))})},agent:false},res=>{const c:Buffer[]=[];res.on('data',d=>c.push(d));res.on('end',()=>{const b=Buffer.concat(c);resolve({status:res.statusCode!,headers:res.headers,text:b.toString('utf8'),body:b});});});
  q.on('error',reject);q.end(body);
 });
}
/** Two servers over one identity: the product createPrivateServer, and the same composition with a spy on the Personal handler. */
async function servers(t:test.TestContext){
 const f=await privateListenerFixture(t);const personal=createPrivateHandler(f.identity,f.binding,assets);let personalCalls=0;
 const spy:Handler=(req,res)=>{personalCalls++;return personal(req,res);};
 const product=await listen(t,createPrivateServer(f.identity,f.binding,assets,undefined,dummyApps()));
 const composed=await listen(t,http.createServer({maxHeaderSize:8192},withAssociation(spy,f.identity.privateAuthority,dummyApps()) as Handler));
 guardCalls=[];return {product,composed,personalCalls:()=>personalCalls};
}
const METHODS=['GET','HEAD','POST','PUT','DELETE','OPTIONS','PATCH'];
const HOSTS=[RP,WEB,RP.toUpperCase(),RP+'.',RP+':443','evil.example','127.0.0.1'];
const TARGETS=[AASA,AASA+'?x=1',AASA+'/',AASA+'.json',AASA+'%2f..',AASA+'/../context',AASA+'?activity=user',AASA+'#frag'];
const MARKERS:(string|undefined)[]=[undefined,'association','web','other'];
const servedShape=(method:string,target:string,host:string,marker:string|undefined)=>method==='GET'&&target===AASA&&host===RP&&(marker===undefined||marker==='association');
function associationWire(r:Reply,method:string,label:string,served:boolean){
 assert.equal(r.headers['content-type'],'application/json',label+': association Content-Type (exact, no charset): the Personal handler never answered');
 assert.equal(r.headers['set-cookie'],undefined,label+': no cookie');
 if(served){assert.equal(r.status,200,label);assert.equal(sha(r.body),DUMMY_SHA,label);return;}
 assert.equal(r.status,403,label+': refused');if(method!=='HEAD')assert.deepEqual(JSON.parse(r.text),GENERIC,label+': generic body');
}

test('C10-I3b: every AASA-path request (any method, Host, query, suffix, marker) is answered by withAssociation; Personal handler and privateRequestGuard see 0 calls',async t=>{
 const s=await servers(t);let count=0;
 for(const method of METHODS)for(const host of HOSTS)for(const target of TARGETS)for(const marker of MARKERS){
  const headers={host,...(marker?{'x-zeroos-site':marker}:{})},body=['POST','PUT','PATCH'].includes(method)?'{}':undefined,served=servedShape(method,target,host,marker);
  for(const [name,send] of [['product',s.product],['composed',s.composed]] as const){
   associationWire(await send(method,target,headers,body),method,`${name} ${method} ${target} Host=${host} marker=${marker??'none'}`,served);count++;
  }
 }
 assert.ok(count>=METHODS.length*HOSTS.length*TARGETS.length*MARKERS.length*2,'matrix ran');
 assert.equal(s.personalCalls(),0,'the Personal handler spy recorded no call for the AASA path');
 assert.deepEqual(guardCalls,[],'privateRequestGuard was never reached by the AASA path');
});

test('C10-I3b: Personal/API paths never answer on the 443 association site (0 Personal handler and 0 guard calls)',async t=>{
 const s=await servers(t);
 for(const [method,target] of [['GET','/'],['GET','/personal.js'],['GET','/context'],['GET','/context?activity=user'],['GET','/users'],['GET','/projects'],['POST','/login/begin'],['POST','/enroll/begin'],['POST','/chat'],['POST','/logout']] as const)
  for(const host of [WEB,RP,'evil.example'])for(const marker of ['association','other','association, association'])for(const [name,send] of [['product',s.product],['composed',s.composed]] as const){
   const r=await send(method,target,{host,origin:ORIGIN,'x-zeroos-personal':'1','x-zeroos-site':marker},method==='POST'?'{}':undefined);
   associationWire(r,method,`${name} ${method} ${target} Host=${host} marker=${marker}`,false);
  }
 assert.equal(s.personalCalls(),0,'Personal handler spy: 0 calls from the association site');
 assert.deepEqual(guardCalls,[],'privateRequestGuard: 0 calls from the association site');
});

test('C10-I3b: the :8443 Host rule in privateRequestGuard stays the only Host rule for Personal routes (no-marker and web-marker traffic is delegated)',async t=>{
 const s=await servers(t);
 const hosts=[WEB,RP,RP+':443',WEB.toUpperCase(),'zeroos.home.arpa.:8443','evil.example:8443'];
 let delegated=0;
 for(const marker of [undefined,'web'])for(const host of hosts)for(const [name,send] of [['product',s.product],['composed',s.composed]] as const){
  const label=`${name} GET / Host=${host} marker=${marker??'none'}`,before=guardCalls.length,r=await send('GET','/',{host,...(marker?{'x-zeroos-site':marker}:{})});
  assert.equal(guardCalls.length,before+1,label+': delegated to the Personal handler, which ran privateRequestGuard');delegated++;
  assert.equal(guardCalls.at(-1)!.host,host,label+': the guard saw the Host unchanged');
  if(host===WEB){assert.equal(r.status,200,label+': exact authority Host served');assert.equal(r.text,'Personal test page',label);}
  else{assert.equal(r.status,403,label+': refused by the guard Host rule');assert.equal(r.headers['content-type'],'application/json; charset=utf-8',label+': Personal wire, not the association refusal');assert.deepEqual(JSON.parse(r.text),GENERIC,label);}
 }
 assert.equal(s.personalCalls(),hosts.length*2,'composed: the Personal handler spy saw every non-AASA request once');
 assert.equal(guardCalls.length,delegated,'one guard call per delegated request');
});
