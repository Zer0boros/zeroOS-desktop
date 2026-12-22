import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {privateCaddyfile} from './privateTransport.js';
test('private config has one explicit bind, private socket, internal TLS and no trust install',()=>{
 const text=privateCaddyfile({address:'127.0.0.1',socket:'/private/tmp/example/control/api.sock',caDirectory:'/private/tmp/example/tls'});
 assert.equal(text,readFileSync(new URL('./fixtures/private-caddyfile.txt',import.meta.url),'utf8'),'exact closed Caddyfile inventory');
 for(const required of ['admin off','persist_config off','skip_install_trust','auto_https disable_redirects','tls internal','protocols h1 h2','strict_sni_host on','bind 127.0.0.1','unix//private/tmp/example/control/api.sock'])assert.ok(text.includes(required),required);
 for(const address of ['0.0.0.0','::','localhost','127.0.0.1\nadmin localhost:2019','8.8.8.8',''])assert.throws(()=>privateCaddyfile({address,socket:'/private/tmp/test.sock',caDirectory:'/private/tmp/tls'}));
 assert.throws(()=>privateCaddyfile({address:'127.0.0.1',socket:'/private/tmp/tls/api.sock',caDirectory:'/private/tmp/tls'}));
});
test('Stop during preflight cancels pending transport before any socket or child starts',async t=>{
 const fs=await import('node:fs/promises'),http=await import('node:http'),path=await import('node:path');const {createPrivateTransport}=await import('./privateTransport.js');
 const top=await fs.mkdtemp('/private/tmp/p5-cancel-'),control=path.join(top,'control'),tls=path.join(top,'tls');await fs.mkdir(control,{mode:0o700});await fs.mkdir(tls,{mode:0o700});t.after(()=>fs.rm(top,{recursive:true,force:true}));
 let entered!:()=>void,resume!:()=>void;const ready=new Promise<void>(r=>{entered=r;}),hold=new Promise<void>(r=>{resume=r;});const original=fs.default.lstat.bind(fs.default);
 t.mock.method(fs.default,'lstat',async(...args:Parameters<typeof fs.default.lstat>)=>{if(args[0]===control){entered();await hold;}return original(...args);});
 const server=http.createServer(()=>{throw Error('Supplier reached');}),resource=createPrivateTransport(server,{address:'127.0.0.1',socket:path.join(control,'api.sock'),caDirectory:tls,binary:path.join(top,'absent-binary')});
 const pending=resource.start();const rejected=assert.rejects(pending,/cancelled/);await ready;const stopped=resource.stop();resume();await rejected;await stopped;assert.equal(server.listening,false);assert.equal(resource.running(),false);assert.deepEqual(await fs.readdir(control),[]);
});
test('unselected private composition refuses start and retains closed default',async()=>{
 const {composePrivateAccess}=await import('./privateAccess.js');
 const closed=composePrivateAccess({} as import('./identity.js').IdentityRuntime,null);
 assert.equal(closed.selected,false,'default composition is explicitly unselected');
 await assert.rejects(closed.start(),/not been qualified and selected/);assert.equal(closed.running(),false);await closed.stop();assert.equal(closed.running(),false);
});
test('control-plane shutdown catches transport retirement failure before Identity close',async()=>{
 const fs=await import('node:fs/promises'),vm=await import('node:vm');
 const source=await fs.readFile(new URL('./index.ts',import.meta.url),'utf8');
 const body=source.slice(source.indexOf('async function shutdownControlPlane('),source.indexOf('process.once("SIGINT"')).replace('signal: string','signal');
 let identityClosed=false,serverClosed=false;const state={exitCode:0};
 const shutdown=vm.runInNewContext(body+';shutdownControlPlane',{invitationKeyCleanup:{stop:async()=>{}},hostEntry:{close(){}},console:{log(){},error(){}},shutdownForSignal:async()=>{},privateAccess:{stop:async()=>{throw Error('unverified retirement');}},identity:{close:async()=>{identityClosed=true;}},server:{close(){serverClosed=true;}},process:state});
 await assert.doesNotReject(shutdown('SIGTERM'));assert.equal(state.exitCode,1);assert.equal(identityClosed,false);assert.equal(serverClosed,false);
});

test('only explicit reply transport extends write budget; existing inventory otherwise identical',()=>{
 const settings={address:'127.0.0.1',socket:'/private/tmp/example/control/api.sock',caDirectory:'/private/tmp/example/tls'};
 const normal=privateCaddyfile(settings),reply=privateCaddyfile({...settings,personalReplies:true});
 // better-chats-1 (1), t696u: PERSONAL_REPLY_LIMITS.proxySeconds 155 -> 305 (above the 300 s web client); parallel-gen-1: 305 -> 655 (above the 650 s web client).
 assert.equal(reply,normal.replace('write 20s','write 655s'),'only reply transport gets reviewed long write deadline');assert.notEqual(reply,normal);
});
test('C12 I-6: canonical dotted parent is literal Caddy tokens; traversal and injection refuse',()=>{
 const settings={address:'127.0.0.1',socket:'/private/tmp/first.last/control/api.sock',caDirectory:'/private/tmp/first.last/tls'};
 let text='';assert.doesNotThrow(()=>{text=privateCaddyfile(settings);});assert.ok(text.includes('reverse_proxy unix//private/tmp/first.last/control/api.sock {'));assert.ok(text.includes('root /private/tmp/first.last/tls'));
 for(const parent of ['/private/tmp/../escape','/private/tmp/./alias','/private//tmp/alias','/private/tmp/with space','/private/tmp/line\nbind 0.0.0.0','/private/tmp/quote"','/private/tmp/{env.HOME}','/private/tmp/semicolon;','/private/tmp/back\\slash','/private/tmp/control\0'])assert.throws(()=>privateCaddyfile({...settings,socket:parent+'/control/api.sock'}),parent);
 assert.throws(()=>privateCaddyfile({...settings,caDirectory:'/private/tmp/first.last/control'}),/separate/);
});

test('installed transport remeasures the signed Caddy file immediately before spawn',async t=>{
 const fs=await import('node:fs/promises'),sync=await import('node:fs'),http=await import('node:http');
 const {createHash}=await import('node:crypto'),{createPrivateTransport}=await import('./privateTransport.js');
 const {P3ArtifactUnavailable}=await import('./p3NativePeer.js');
 const root=await fs.mkdtemp('/private/tmp/caddy-pin-');
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const release=root+'/release',runtime=release+'/.zeroos-runtime',binary=runtime+'/personal-caddy';
 await fs.mkdir(runtime,{recursive:true});
 const bytes=Buffer.from('synthetic signed Caddy');
 await fs.writeFile(binary,bytes,{mode:0o700});
 const hash=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
 const names=['p3-peer-query','zeroos-p3','zeroos-p3-setup','zeroos-p3-enroll','personal-caddy'];
 const proof=JSON.stringify({schema:1,files:names.map(name=>({path:'.zeroos-runtime/'+name,type:'file',mode:0o700,bytes:bytes.length,sha256:hash(bytes)}))});
 await fs.writeFile(release+'.inventory.json',proof,{mode:0o600});
 const key='ZEROOS_RELEASE_PERSONAL_INVENTORY_SHA256',previous=process.env[key];
 process.env[key]=hash(proof);
 t.after(()=>{if(previous===undefined)delete process.env[key];else process.env[key]=previous;});
 const server=http.createServer();
 const listen=t.mock.method(server,'listen',(socket:string,ready:()=>void)=>{
   sync.writeFileSync(socket,'synthetic socket placeholder',{mode:0o600});
   sync.writeFileSync(binary,'different bytes');
   ready();return server;
 });
 const resource=createPrivateTransport(server,{address:'127.0.0.1',socket:root+'/control/listener.sock',caDirectory:root+'/ca',personalRelease:release,binary});
 await assert.rejects(resource.start(),P3ArtifactUnavailable);
 assert.equal(listen.mock.callCount(),1);
 assert.equal(resource.running(),false);
 assert.deepEqual(await fs.readdir(root+'/control'),[]);
});
