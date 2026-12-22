/** Disposable pinned child process; no SDK, service listener or real network. */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {runP3Enrollment,type P3EnrollmentRequest} from './p3Enrollment.js';

const secret='tskey-auth-SYNTHETIC_PROCESS_INPUT';
const reservation={schema:1 as const,storeId:'process-fixture',serverId:'srvabcdefghijklmnop',generation:'12345678-1234-4123-8123-123456789abc',expectedTailnetId:'tailnet-fixture',hostname:'zeroos-srvabcdefghijklmnop'};
const input:P3EnrollmentRequest={...reservation,directory:'/private/tmp/p3-process-fixture/node',reservationBase64url:Buffer.from(JSON.stringify(reservation)).toString('base64url'),authKey:secret};
const delay=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function child(t:test.TestContext,mode:string,markerWriteDelayMs=0){
 const base=await fs.mkdtemp(path.join(process.env.TMPDIR??'/private/tmp','p3-enrollment-process-'));
 t.after(()=>fs.rm(base,{recursive:true,force:true}));const file=path.join(base,'child'),started=path.join(base,'started'),control=path.join(base,'control'),observed=path.join(base,'observed');
 await fs.mkdir(control,{mode:0o700});
 const script=`#!${process.execPath}
const fs=require('node:fs'),path=require('node:path'),net=require('node:net'),crypto=require('node:crypto');
const mode=${JSON.stringify(mode)},started=${JSON.stringify(started)},channel=new net.Socket({fd:4,readable:true,writable:true});
let incoming=Buffer.alloc(0),handled=false;
channel.on('error',()=>process.exit(2));
channel.on('data',b=>{incoming=Buffer.concat([incoming,b]);if(handled||incoming.length<12||incoming.length<12+incoming.readUInt32BE(8))return;handled=true;
 const request=JSON.parse(incoming.subarray(12).toString());
 if(process.argv.length!==2||JSON.stringify(process.argv).includes(request.authKey)||JSON.stringify(process.env).includes(request.authKey))process.exit(3);
 if(mode==='paths'&&!process.env.TS_LOGS_DIR)fs.mkdirSync(path.join('.local','share','tailscale'),{recursive:true,mode:0o700});
 // Expose creation before completed publication when exercising readiness polling.
 if(${markerWriteDelayMs}>0){fs.writeFileSync(started,'',{mode:0o600});Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,${markerWriteDelayMs});}
 fs.writeFileSync(started,'started',{mode:0o600});
 fs.writeFileSync(${JSON.stringify(observed)},JSON.stringify({cwd:process.cwd(),env:process.env}),{mode:0o600});
 const response={schema:1,node:{tailnetId:request.expectedTailnetId,selfStableId:'self-fixture',selfKey:'nodekey:'+'1'.repeat(64),hostname:request.hostname,controlUrl:'https://controlplane.tailscale.com'},reservation:{device:'1',inode:'2',sha256:crypto.createHash('sha256').update(Buffer.from(request.reservationBase64url,'base64url')).digest('hex')}};
 if(mode==='hang'){setInterval(()=>{},1000);return;}
 if(mode==='late'){setTimeout(()=>channel.end(JSON.stringify(response)+'\\n',()=>channel.destroy()),100);return;}
 if(mode==='stdout')process.stdout.write(request.authKey);
 if(mode==='stderr')process.stderr.write(request.authKey);
 if(mode==='wrong-tailnet')response.node.tailnetId='wrong';
 if(mode==='wrong-reservation')response.reservation.sha256='0'.repeat(64);
 if(mode==='extra-field')response.extra=true;
 if(mode==='nonzero'){process.exitCode=7;}
 let raw=JSON.stringify(response)+'\\n';
 if(mode==='duplicate')raw=raw.replace('{','{"schema":1,');
 if(mode==='garbage')raw+='{}';
 if(mode==='oversized')raw+=' '.repeat(5000);
 if(mode==='unterminated')raw=raw.trim();
 channel.end(raw,()=>channel.destroy());
});
`;
 await fs.writeFile(file,script,{mode:0o700});return{base,started,control,observed,pin:{path:file,sha256:createHash('sha256').update(script).digest('hex')}};
}
async function waitStarted(file:string,wait=delay){for(let i=0;i<500;i++){if(await fs.readFile(file,'utf8').then(value=>value==='started',()=>false))return;await wait(2);}throw Error('synthetic child did not receive frame');}

test('private process returns only closed public fields after positive exit; input key is not argv/environment',async t=>{
 const f=await child(t,'valid');let checks=0;const value=await runP3Enrollment(f.pin,input,undefined,()=>{checks++;},f.control);
 assert.equal(checks,2);assert.equal(value.node.tailnetId,reservation.expectedTailnetId);assert.equal(value.node.hostname,reservation.hostname);assert.equal(JSON.stringify(value).includes(secret),false);assert.equal(await fs.readFile(f.started,'utf8'),'started');
});
for(const mode of ['stdout','stderr','wrong-tailnet','wrong-reservation','extra-field','nonzero','duplicate','garbage','oversized','unterminated'])test('private process refuses '+mode+' without returning diagnostics or key',async t=>{
 const f=await child(t,mode);await assert.rejects(runP3Enrollment(f.pin,input,undefined,()=>{},f.control),error=>error instanceof Error&&!error.message.includes(secret));
});
test('aborted admission never spawns; in-flight abort and late output cannot succeed',async t=>{
 const early=await child(t,'valid'),before=new AbortController();before.abort();await assert.rejects(runP3Enrollment(early.pin,input,before.signal,()=>{},early.control));await assert.rejects(fs.stat(early.started));
 for(const mode of ['hang','late']){const f=await child(t,mode),controller=new AbortController(),done=runP3Enrollment(f.pin,input,controller.signal,()=>{},f.control);const refused=assert.rejects(done);await waitStarted(f.started);controller.abort();await refused;}
});
test('post-exit authority refusal prevents a public result',async t=>{
 const f=await child(t,'valid');let checks=0;await assert.rejects(runP3Enrollment(f.pin,input,undefined,()=>{if(++checks===2)throw Error('synthetic authority expired');},f.control),/authority expired/);assert.equal(checks,2);
});


test('owned deadline refuses a hung child and waits for process retirement',async t=>{
 const f=await child(t,'hang',100),realTimeout=setTimeout,controller=new AbortController();t.mock.timers.enable({apis:['setTimeout']});
 const done=runP3Enrollment(f.pin,input,controller.signal,()=>{},f.control),refused=assert.rejects(done);
 try{
  await waitStarted(f.started,ms=>new Promise<void>(resolve=>realTimeout(resolve,ms)));
  assert.equal(await fs.readFile(f.started,'utf8'),'started');t.mock.timers.tick(60001);await refused;
 }finally{
  // A readiness/assertion failure must not strand a child behind a frozen deadline.
  t.mock.timers.reset();controller.abort();await refused;
 }
});


test('enrollment confines ancillary paths to private control, with no inherited HOME/XDG or key',async t=>{
 const f=await child(t,'paths'),release=path.join(f.base,'release'),previous=process.cwd();
 await fs.mkdir(release);await fs.writeFile(path.join(release,'manifest'),'unchanged');
 try{process.chdir(release);await runP3Enrollment(f.pin,input,undefined,()=>{},f.control);}finally{process.chdir(previous);}
 assert.deepEqual(await fs.readdir(release),['manifest']);
 assert.equal(await fs.readFile(path.join(release,'manifest'),'utf8'),'unchanged');
 const observed=JSON.parse(await fs.readFile(f.observed,'utf8'));
 assert.equal(observed.cwd,f.control);
 // Darwin may inject this non-secret runtime variable into a spawned executable.
 delete observed.env.__CF_USER_TEXT_ENCODING;
 assert.deepEqual(observed.env,{PATH:'/usr/bin:/bin',TS_LOGS_DIR:f.control});
 assert.deepEqual(await fs.readdir(f.control),[]);
});

test('invalid control directory refuses before the child receives enrollment',async t=>{
 const f=await child(t,'valid'),link=path.join(f.base,'link'),publicDir=path.join(f.base,'public');
 await fs.symlink(f.control,link);await fs.mkdir(publicDir,{mode:0o755});
 // The refusal needs an actually public synthetic directory, even under umask 077.
 await fs.chmod(publicDir,0o755);
 for(const control of [path.join(f.base,'missing'),link,publicDir,'relative',f.control+'/../control',f.pin.path]){
  await assert.rejects(runP3Enrollment(f.pin,input,undefined,()=>{},control));
  await assert.rejects(fs.stat(f.started));
 }
});
