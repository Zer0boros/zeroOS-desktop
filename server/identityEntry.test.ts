import test from 'node:test';
import http from 'node:http';
function nativePost(url:string,body:unknown,headers:Record<string,string>){return new Promise<Response>((resolve,reject)=>{const data=JSON.stringify(body);const req=http.request(url,{method:'POST',headers:{'Content-Type':'application/json','Content-Length':String(Buffer.byteLength(data)),...headers}},res=>{const chunks:Buffer[]=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve(new Response(Buffer.concat(chunks),{status:res.statusCode})));});req.on('error',reject);req.end(data);});}
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign} from 'node:crypto';
import {hostFixture} from './testSupport/identityHost.js';
import {browserRegistrationMessage} from '../shared/contracts/identityProof.js';
test('Run17 actual entry handler requires K, one reservation and exact browser-key proof before issuing cookies',async t=>{
 const f=await hostFixture();t.after(f.close);
 const post=(path:string,body:unknown,headers:Record<string,string>={})=>path.startsWith('/identity/host/')?nativePost(f.origin+path,body,headers):fetch(f.origin+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(body)});
 for(const headers of [{},{'x-zeroos-host-key':'wrong'},{'x-zeroos-host-key':f.key,Origin:'http://127.0.0.1:8080'},{'x-zeroos-host-key':f.key,Cookie:'zeroos_session='+f.launcher},{'x-zeroos-host-key':f.key,'Sec-Fetch-Site':'none'}] as Record<string,string>[])assert.equal((await post('/identity/host/entry',{},headers)).status,403);
 assert.equal((await post('/identity/entry',{entry:'forged',surface:'zeroos',admin:true},{Cookie:'zeroos_session='+f.launcher,Origin:'http://127.0.0.1:8080'})).status,403);
 for(const surface of ['zer0','zeroos','admin','owner-personal'])assert.equal((await post('/identity/host/entry',{surface},{Cookie:'zeroos_session='+f.launcher})).status,403);
 const native={'x-zeroos-host-key':f.key};const minted=await(await post('/identity/host/entry',{},native)).json() as {entry:string};assert.equal(minted.entry.length,43);
 const browser={Origin:'http://127.0.0.1:8080'};
 const unpaired=await fetch(f.origin+'/session',{headers:browser});
 assert.equal(unpaired.status,401);assert.equal(unpaired.headers.get('set-cookie'),null);
 const invalid=await post('/identity/entry',{entry:'invalid'},browser);
 assert.equal(invalid.status,403);assert.equal(invalid.headers.get('set-cookie'),null);
 const claims=await Promise.all([post('/identity/entry',{entry:minted.entry},browser),post('/identity/entry',{entry:minted.entry},browser)]);assert.deepEqual(claims.map(r=>r.status).sort(),[200,403]);
 const contested=await claims.find(r=>r.status===200)!.json() as {reservation:string};
 const fresh=await(await post('/identity/host/entry',{},native)).json() as {entry:string};
 const {reservation}=await(await post('/identity/entry',{entry:fresh.entry},browser)).json() as {reservation:string};
 const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),j=key.publicKey.export({format:'jwk'});const publicKey=Buffer.concat([Buffer.from([4]),Buffer.from(j.x!,'base64url'),Buffer.from(j.y!,'base64url')]).toString('base64url');
 const signature=sign('sha256',Buffer.from(browserRegistrationMessage(reservation,publicKey)),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
 assert.equal(f.host.beginPair({entry:contested.reservation,browserKey:publicKey,signature,description:'contested'},'admin'),null);
 const pending=await post('/identity/entry/complete',{reservation,publicKey,signature},browser);assert.equal(pending.status,202);assert.equal(pending.headers.get('set-cookie'),null);const operation=f.host.poll(native)!;assert.ok(f.host.respond(native,{id:operation.id,digest:operation.digest,decision:'approve-fresh'}));
 const completed=await post('/identity/entry/complete',{reservation,publicKey,signature},browser);assert.equal(completed.status,200);assert.match(completed.headers.get('set-cookie')!,/HttpOnly; SameSite=Strict; Path=\/; Max-Age=31536000/);assert.doesNotMatch(completed.headers.get('set-cookie')!,/Infinity/);
 assert.equal((await post('/identity/entry/complete',{reservation,publicKey,signature},browser)).status,403);
 const cookie=completed.headers.getSetCookie().map(value=>value.split(';',1)[0]).join('; ');
 assert.match(cookie,/zeroos_session=/);
 const verified=await fetch(f.origin+'/session',{headers:{...browser,Cookie:cookie}});
 assert.equal(verified.status,204);assert.equal(verified.headers.get('set-cookie'),null);
 for(const path of ['/identity/context','/identity/accounts','/conversations','/config','/assets/synthetic'])for(const origin of [undefined,'http://127.0.0.1:8080'])assert.equal((await fetch(f.origin+path,{headers:{Cookie:cookie,...(origin?{Origin:origin}:{})}})).status,401,path);
 f.host.close();assert.equal((await post('/identity/host/entry',{},native)).status,403);
});
test('native Backup folder selection declines browser credentials and fences lost controller custody',async t=>{
 let calls=0,entered!:()=>void,resume!:()=>void;const during=new Promise<void>(r=>{entered=r;}),released=new Promise<void>(r=>{resume=r;});
 const f=await hostFixture(0,false,undefined,'ready',{backupFolder:{observe:async()=>({path:'/synthetic/backup',saved:false,error:null}),
  async choose(path,action,valid){calls++;assert.equal(path,'/synthetic/backup');assert.equal(action,'once');entered();await released;if(!valid())throw Error('Backup folder selection ended.');}
 }});t.after(f.close);
 const url=f.origin+'/identity/host/backup-folder',body={path:'/synthetic/backup',action:'once'},key={'x-zeroos-host-key':f.key};
 for(const headers of [{},{...key,Origin:'http://127.0.0.1:8080'},{...key,Cookie:'zeroos_session='+f.launcher}])assert.equal((await nativePost(url,body,headers)).status,403);
 assert.equal((await nativePost(url,{...body,untrusted:true},key)).status,409);
 assert.equal(calls,0);
 const request=nativePost(url,body,key);await during;f.host.forget();resume();
 assert.equal((await request).status,409);
 assert.equal(calls,1);
});
test('Disabled Identity provides only a legacy token to a private native launcher',async t=>{
 const f=await hostFixture(0,true);t.after(f.close);
 const call=(path:string)=>nativePost(f.origin+path,{}, {'x-zeroos-host-key':f.key});
 const minted=await (await call('/identity/host/entry')).json() as {legacyEntry:string};
 assert.deepEqual(Object.keys(minted),['legacyEntry']);
 assert.equal(/^[A-Za-z0-9_-]{43}$/.test(minted.legacyEntry),true);
 const exchanged=await fetch(f.origin+'/session',{headers:{Origin:'http://127.0.0.1:8080','X-ZeroOS-Launcher-Entry':minted.legacyEntry}});
 assert.equal(exchanged.status,204);
 assert.equal(exchanged.headers.getSetCookie().length,1);
 assert.equal((await call('/identity/host/unknown')).status,404);
 assert.equal(f.runtime.state,'disabled');
});

test('Closing the native launcher lane while the body is pending prevents a legacy token',async t=>{
 const f=await hostFixture(0,true);t.after(f.close);
 const authentic=f.host.authentic.bind(f.host);
 let received!:()=>void;
 const checked=new Promise<void>(resolve=>{received=resolve;});
 f.host.authentic=headers=>{
  const authorized=authentic(headers);
  received();
  return authorized;
 };
 const response=new Promise<number>((resolve,reject)=>{
  const request=http.request(f.origin+'/identity/host/entry',{method:'POST',headers:{
   'x-zeroos-host-key':f.key,'content-type':'application/json','content-length':'2',
  }},res=>{res.resume();resolve(res.statusCode!);});
  request.on('error',reject);
  request.flushHeaders();
  void checked.then(()=>{f.host.close();request.end('{}');});
 });
 assert.equal(await response,403);
});


test('native picker handoff rejects browser credentials, path injection and replay',async t=>{
 const f=await hostFixture();t.after(f.close);const native={'x-zeroos-host-key':f.key};
 const abort=new AbortController(),pending=f.host.requestBackupFolderPicker(()=>{},abort.signal);t.after(()=>abort.abort());
 const item=f.host.backupFolderPicker(native)!;
 for(const headers of [{},{...native,Origin:'http://127.0.0.1:8080'},{...native,Cookie:'zeroos_session='+f.launcher}])
  assert.equal((await nativePost(f.origin+'/identity/host/backup-folder-picker',{id:item.id},headers)).status,403);
 assert.equal((await nativePost(f.origin+'/identity/host/backup-folder-picker',{id:item.id,path:'/arbitrary'},native)).status,403);
 assert.equal((await nativePost(f.origin+'/identity/host/backup-folder-picker',{id:item.id},native)).status,200);assert.equal(await pending,true);
 assert.equal((await nativePost(f.origin+'/identity/host/backup-folder-picker',{id:item.id},native)).status,409);
});
