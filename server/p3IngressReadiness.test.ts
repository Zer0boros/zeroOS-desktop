/** 69167 regression (box, synthetic child + helper scripts; no SDK, no network): CR A4.
 * A UI/status read (readiness()) is observation only. It must not poll TLS custody or retire a healthy phone link;
 * genuine custody invalidation still reaches 'failed' through the subscribed listener. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {p3TlsFixture} from './p3Tls.fixture.js';
import {createP3UnixIngress,p3Service} from './p3UnixIngress.js';
const service=p3Service({serverId:'srvabcdefghijklmnop',origin:'https://zeroos.home.arpa'});
const sleep=(ms:number)=>new Promise(r=>setTimeout(r,ms));

test('readiness() has no side effects on a running READY link; genuine invalidation still fails it',async t=>{
 const fx=await p3TlsFixture(t),control=path.join(fx.dir,'c'),bin=path.join(fx.dir,'b'),pidFile=path.join(fx.dir,'child.pid');
 await fs.mkdir(control,{mode:0o700});await fs.mkdir(bin,{mode:0o700});
 const child=`#!${process.execPath}\nconst fs=require('node:fs');const sock=process.argv[process.argv.length-1];fs.writeFileSync(${JSON.stringify(pidFile)},String(process.pid));fs.writeSync(4,'ZP3BOOT1\\n');const iv=setInterval(()=>{if(fs.existsSync(sock)){clearInterval(iv);setTimeout(()=>fs.writeSync(4,'ZP3READY1\\n'),150);}},20);setInterval(()=>{},1000);process.on('SIGTERM',()=>process.exit(0));\n`;
 const helper=`#!${process.execPath}\nconst fs=require('node:fs');process.stdout.write(JSON.stringify({uid:process.getuid(),pid:Number(fs.readFileSync(${JSON.stringify(pidFile)},'utf8')),pidversion:1})+'\\n');\n`;
 const pin=async(name:string,script:string)=>{const file=path.join(bin,name);await fs.writeFile(file,script,{mode:0o700});return {path:file,sha256:createHash('sha256').update(script).digest('hex')};};
 let live=true,validCalls=0,listener:(()=>void)|undefined;
 const tls={certificate:fx.certificate,privateKey:fx.privateKey,valid:()=>{validCalls++;return live;},onInvalidated:(fn:()=>void)=>{listener=fn;return()=>{listener=undefined;};}};
 const ingress=createP3UnixIngress({service,controlDirectory:control,helper:await pin('helper',helper),child:{executable:await pin('child',child),args:[]},tls,personalHandler:(_q,s)=>{s.destroy();}});
 let stopped=false;t.after(async()=>{if(!stopped)await ingress.stop().catch(()=>{});});
 await ingress.start();
 for(let i=0;i<100&&ingress.readiness()!=='ready';i++)await sleep(30);
 assert.equal(ingress.readiness(),'ready','synthetic child reached READY');
 // A custody re-check would now fail (e.g. a transient refusal). Status reads must not observe it, poll it or act on it.
 live=false;const before=validCalls;
 for(let i=0;i<5;i++)assert.equal(ingress.readiness(),'ready');
 assert.equal(validCalls,before,'readiness() never calls TLS valid()');
 await sleep(100);assert.equal(ingress.readiness(),'ready','the link was not retired by a status read');
 // Genuine invalidation (the custody owner's terminal listener) still fails the link.
 assert.ok(listener,'ingress subscribed to custody invalidation');listener!();
 assert.equal(ingress.readiness(),'failed');assert.equal(ingress.ready(),false);
 await ingress.stop();stopped=true;
});
