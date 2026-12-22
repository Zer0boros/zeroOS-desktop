/** OPT-IN: disposable loopback TLS/Unix socket only; never system trust or LAN. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import https from 'node:https';
import {createPrivateServer} from './privateListener.js';
import {createPrivateTransport,privateCaddyfile,CADDY_MAC_ARM64_SHA256} from './privateTransport.js';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {privateListenerFixture} from './privateListener.fixture.js';
async function recordConfig(config:string,label:string){
 if(!process.env.ZEROOS_PRIVATE_EVIDENCE)return;
 const binary='/private/tmp/zero-p5-caddy/extracted/caddy',bytes=await fs.readFile(config);
 const sha=(value:Buffer|string)=>createHash('sha256').update(value).digest('hex');
 const record={head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),tree:execFileSync('git',['rev-parse','HEAD^{tree}'],{encoding:'utf8'}).trim(),status:execFileSync('git',['status','--porcelain'],{encoding:'utf8'}),node:process.version,caddyVersion:execFileSync(binary,['version'],{encoding:'utf8'}).trim(),caddySha256:sha(await fs.readFile(binary)),configSha256:sha(bytes),configFile:label+'.Caddyfile'};
 await fs.writeFile(path.join(process.env.ZEROOS_PRIVATE_EVIDENCE,label+'.Caddyfile'),bytes);
 await fs.writeFile(path.join(process.env.ZEROOS_PRIVATE_EVIDENCE,label+'.json'),JSON.stringify(record,null,2));
}
async function recordLiveConfig(control:string,label:string){
 const owner=JSON.parse(await fs.readFile(path.join(control,'transport-owner.json'),'utf8'));await recordConfig(owner.config,label);
}
const enabled=process.env.ZEROOS_PRIVATE_LOOPBACK==='1';
test('pinned Caddy -> restricted socket -> actual private handler; wrong Host/SNI refuse',{skip:!enabled},async t=>{
 const f=await privateListenerFixture(t),top=await fs.mkdtemp('/private/tmp/p5-tls-'),control=path.join(top,'control'),caDirectory=path.join(top,'tls');
 await fs.mkdir(control,{mode:0o700});await fs.mkdir(caDirectory,{mode:0o700});
 const server=createPrivateServer(f.identity,f.binding,{'/':'Personal test page','/personal.js':'// no host UI','/personal.css':''});
 const resource=createPrivateTransport(server,{address:'127.0.0.1',socket:path.join(control,'api.sock'),caDirectory,binary:'/private/tmp/zero-p5-caddy/extracted/caddy'});
 t.after(async()=>{await resource.stop();await fs.rm(top,{recursive:true,force:true});});await resource.start();assert.equal(resource.running(),true);await recordLiveConfig(control,'initial-run');
 const ca=await fs.readFile(path.join(caDirectory,'pki/authorities/local/root.crt'));
 const request=(target:string,host='zeroos.home.arpa:8443',servername='zeroos.home.arpa')=>new Promise<{status:number;body:string}>((resolve,reject)=>{
  const req=https.get({hostname:'127.0.0.1',port:8443,servername,path:target,headers:{Host:host},ca,timeout:2000},res=>{let body='';res.on('data',b=>{body+=b;});res.on('end',()=>resolve({status:res.statusCode!,body}));});req.on('error',reject);req.on('timeout',()=>req.destroy(Error('timeout')));
 });
 assert.deepEqual(await request('/'),{status:200,body:'Personal test page'});
 for(const target of ['/bootstrap','/models','/context','/%63ontext','/conversations?access=admin'])assert.equal((await request(target)).status,403,target);
 assert.notEqual((await request('/','127.0.0.1:8443')).status,200);
 await assert.rejects(request('/','zeroos.home.arpa:8443','wrong.home.arpa'));
 const custody=JSON.parse(await fs.readFile(path.join(control,'transport-owner.json'),'utf8'));
 assert.notEqual(custody.socket,path.join(control,'api.sock'));assert.equal((await fs.stat(custody.socket)).mode&0o777,0o600);
 await resource.stop();assert.equal(resource.running(),false);await assert.rejects(request('/'));assert.deepEqual(await fs.readdir(control),[]);assert.ok((await fs.stat(path.join(caDirectory,'pki/authorities/local/root.crt'))).isFile());
 const restarted=createPrivateTransport(createPrivateServer(f.identity,f.binding,{'/':'Personal test page','/personal.js':'// no host UI','/personal.css':''}),{address:'127.0.0.1',socket:path.join(control,'api.sock'),caDirectory,binary:'/private/tmp/zero-p5-caddy/extracted/caddy'});
 try{await restarted.start();assert.equal(restarted.running(),true);await recordLiveConfig(control,'restarted-run');assert.deepEqual(await request('/'),{status:200,body:'Personal test page'});assert.deepEqual(await fs.readFile(path.join(caDirectory,'pki/authorities/local/root.crt')),ca);}finally{await restarted.stop();}
});

test('pinned Caddy adapted configuration exactly matches the closed listener inventory',{skip:!enabled},async t=>{
 const binary='/private/tmp/zero-p5-caddy/extracted/caddy';assert.equal(createHash('sha256').update(await fs.readFile(binary)).digest('hex'),CADDY_MAC_ARM64_SHA256);
 const top=await fs.mkdtemp('/private/tmp/p4-adapt-');t.after(()=>fs.rm(top,{recursive:true,force:true}));
 const config=path.join(top,'Caddyfile');await fs.writeFile(config,privateCaddyfile({address:'127.0.0.1',socket:'/private/tmp/check/control/api.sock',caDirectory:'/private/tmp/check/tls'}));
 await recordConfig(config,'adapted-input');
 const actual=JSON.parse(execFileSync(binary,['adapt','--config',config,'--adapter','caddyfile'],{encoding:'utf8'}));
 const expected=JSON.parse(await fs.readFile(new URL('./fixtures/private-caddy-adapted.json',import.meta.url),'utf8'));
 assert.deepEqual(actual,expected,'exact adapted inventory excludes extra sites, wildcard binds and changed authority');
 if(process.env.ZEROOS_PRIVATE_EVIDENCE)await fs.writeFile(path.join(process.env.ZEROOS_PRIVATE_EVIDENCE,'adapted-caddy.json'),JSON.stringify(actual,null,2));
});
test('SIGKILLed backend leaves custody that refuses restart after socket/config removal',{skip:!enabled},async t=>{
 const {spawn}=await import('node:child_process'),{createServer}=await import('node:http');
 const top=await fs.mkdtemp('/private/tmp/p4-orphan-'),control=path.join(top,'control'),caDirectory=path.join(top,'tls');await fs.mkdir(control,{mode:0o700});await fs.mkdir(caDirectory,{mode:0o700});
 const settings={address:'127.0.0.1',socket:path.join(control,'api.sock'),caDirectory,binary:'/private/tmp/zero-p5-caddy/extracted/caddy'};
 // Capture only the directly created child handle's PID; no discovery or stale-PID signalling.
 const code=`import {spawn as realSpawn} from 'node:child_process';import {mock} from 'node:test';import {createServer} from 'node:http';
 mock.module('node:child_process',{namedExports:{spawn:(...args)=>{const child=realSpawn(...args);process.send({childPid:child.pid});return child;}}});
 const {createPrivateTransport}=await import(${JSON.stringify(new URL('./privateTransport.ts',import.meta.url).href)});
 const resource=createPrivateTransport(createServer((_req,res)=>res.end('synthetic')),${JSON.stringify(settings)});await resource.start();process.send({ready:true});`;
 const parent=spawn(process.execPath,['--experimental-test-module-mocks','--import','tsx','--input-type=module','-e',code],{cwd:process.cwd(),env:process.env,stdio:['ignore','ignore','pipe','ipc']});
 let childPid=0,stderr='';parent.stderr!.on('data',chunk=>{stderr+=chunk;});
 t.after(async()=>{
  if(parent.exitCode===null&&parent.signalCode===null)parent.kill('SIGKILL');
  if(childPid){
   try{process.kill(childPid,'SIGKILL');}catch(error){if((error as NodeJS.ErrnoException).code!=='ESRCH')throw error;}
   let retired=false;for(let i=0;i<100;i++){try{process.kill(childPid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH'){retired=true;break;}throw error;}await new Promise(r=>setTimeout(r,20));}
   assert.equal(retired,true,'fixture-owned orphan must retire before cleanup');
  }
  await fs.rm(top,{recursive:true,force:true});
 });
 await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('parent not ready: '+stderr)),20000);parent.on('message',(value:unknown)=>{const m=value as {childPid?:number;ready?:boolean};if(m.childPid)childPid=m.childPid;if(m.ready){clearTimeout(timer);resolve();}});parent.once('exit',()=>{clearTimeout(timer);reject(Error('parent exited: '+stderr));});});
 await recordLiveConfig(control,'orphan-run');
 assert.ok(childPid>0);await new Promise<void>(resolve=>{parent.once('exit',()=>resolve());parent.kill('SIGKILL');});
 process.kill(childPid,0); // Demonstrate the surviving owned child; not a claim of automatic parent-death cleanup.
 const record=JSON.parse(await fs.readFile(path.join(control,'transport-owner.json'),'utf8'));
 await fs.unlink(record.socket).catch((e:NodeJS.ErrnoException)=>{if(e.code!=='ENOENT')throw e;});await fs.unlink(record.config);
 const next=createPrivateTransport(createServer((_req,res)=>res.end('new')),settings);await assert.rejects(next.start(),/EEXIST/,'stale custody must block a new start even after endpoints are removed');await next.stop();
 assert.deepEqual(JSON.parse(await fs.readFile(path.join(control,'transport-owner.json'),'utf8')),record);
});
