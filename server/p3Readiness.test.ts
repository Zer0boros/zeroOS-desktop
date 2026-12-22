/** M2/M5 Tier 1 (box, synthetic): fd-4 READY contract, exit-code map, group pass-through, sealed host invite gate. No sockets, no SDK. */
import test from 'node:test';
import assert from 'node:assert/strict';
import {Duplex} from 'node:stream';
import {p3StartupChannel,createP3ReadyParser,p3ExitStage,p3ExitLine,P3_READY_FRAME,P3_EXIT_STAGES} from './p3UnixIngress.js';
import {combinePrivateAccess} from './privateAccessGroup.js';
import {phoneIssuerFixture,callPhoneIssuer} from './p3PhoneInvitation.fixture.js';
import type {RegisteredAccount} from './identity.js';
const BOOT=Buffer.from('ZP3BOOT1\n'),CONFIG=Buffer.from('synthetic-config-frame');
const tick=()=>new Promise(r=>setTimeout(r,20));
/** Fake child end of fd 4: BOOT -> parent config -> READY -> keeps the channel open. */
function fakeChild(){
 const written:Buffer[]=[];let configSent=false,readies=0,losses=0;const abort=new AbortController();
 const channel=new Duplex({read(){},write(chunk,_e,cb){written.push(chunk);cb();}});
 const booted=p3StartupChannel(channel,{abort:abort.signal,configSent:()=>configSent,booted(){},ready(){readies++;},lost(){losses++;}});
 booted.catch(()=>{});
 return {channel,booted,written,send:(b:Buffer|string)=>channel.push(Buffer.from(b)),config(){configSent=true;channel.write(CONFIG);},counts:()=>({readies,losses}),abort};
}
test('M5 fake child: BOOT, config, READY, keep open -> ready once and stays ready',async()=>{
 const c=fakeChild();c.send(BOOT);await c.booted;c.config();c.send(P3_READY_FRAME);await tick();
 assert.deepEqual(c.counts(),{readies:1,losses:0});assert.deepEqual(c.written,[CONFIG]);
 await tick();assert.deepEqual(c.counts(),{readies:1,losses:0},'silence on an open fd 4 is never loss');
});
test('M5 fake child: no frame -> never ready, no loss while open',async()=>{
 const c=fakeChild();c.send(BOOT);await c.booted;c.config();await tick();assert.deepEqual(c.counts(),{readies:0,losses:0});
});
test('M5 fake child: bad frames refuse (wrong bytes, payload, old version, early byte)',async()=>{
 for(const bad of ['ZP3READY2\n','ZP3READY1\nX','ZP3READY1','zp3ready1\n','ZP3BOOT1\n','\n']){
  const c=fakeChild();c.send(BOOT);await c.booted;c.config();c.send(bad);if(bad==='ZP3READY1')c.channel.push(null);await tick();
  assert.deepEqual(c.counts(),{readies:0,losses:1},bad);
 }
 const early=fakeChild();early.send(BOOT);await early.booted;early.send(P3_READY_FRAME);await tick();
 assert.deepEqual(early.counts(),{readies:0,losses:1},'READY before the config frame is refused');
});
test('M5 fake child: two frames -> loss after the first ready',async()=>{
 const c=fakeChild();c.send(BOOT);await c.booted;c.config();c.send(P3_READY_FRAME);await tick();c.send(P3_READY_FRAME);await tick();
 assert.deepEqual(c.counts(),{readies:1,losses:1});
 const joined=fakeChild();joined.send(BOOT);await joined.booted;joined.config();joined.send(Buffer.concat([P3_READY_FRAME,P3_READY_FRAME]));await tick();
 assert.deepEqual(joined.counts(),{readies:0,losses:1});
});
test('M5 fake child: partial chunks buffer up to 10 bytes',async()=>{
 const c=fakeChild();c.send(BOOT);await c.booted;c.config();for(const part of ['Z','P3RE','ADY1','\n']){c.send(part);await tick();}
 assert.deepEqual(c.counts(),{readies:1,losses:0});
});
test('M5 fake child: EOF/close/error before the frame, and fd-4 close after it, are loss',async()=>{
 const eof=fakeChild();eof.send(BOOT);await eof.booted;eof.config();eof.channel.push(null);eof.channel.resume();await tick();assert.deepEqual(eof.counts(),{readies:0,losses:1});
 const after=fakeChild();after.send(BOOT);await after.booted;after.config();after.send(P3_READY_FRAME);await tick();after.channel.destroy();await tick();assert.deepEqual(after.counts(),{readies:1,losses:1});
 const error=fakeChild();error.send(BOOT);await error.booted;error.config();error.channel.destroy(Error('synthetic'));await tick();assert.deepEqual(error.counts(),{readies:0,losses:1});
});
test('M5 BOOT protocol unchanged: wrong or overlong BOOT refuses',async()=>{
 for(const bad of ['ZP3BOOT2\n','ZP3BOOT1\nZ']){const c=fakeChild();c.send(bad);await assert.rejects(c.booted);assert.equal(c.counts().losses,1);}
});
test('M5 closed parser is terminal',()=>{
 const p=createP3ReadyParser();assert.equal(p.push(Buffer.from('ZP3READY1\n')),'ready');assert.equal(p.push(Buffer.alloc(0)),'failed');
 const q=createP3ReadyParser();assert.equal(q.push(Buffer.from('X')),'failed');assert.equal(q.push(Buffer.from('ZP3READY1\n')),'failed');
 assert.equal(P3_READY_FRAME.length,10);
});
test('M2 exit-code map is fixed and logs code + stage only',()=>{
 const expected:Record<number,string>={0:'clean-stop',10:'parent-channel',11:'config',12:'state-lock',13:'start',14:'wait-deadline',15:'needs-login',16:'needs-machine-auth',17:'stopped',18:'err-message',19:'watch',20:'baseline-refused',21:'listen',22:'post-ready-refusal',23:'retirement-unconfirmed'};
 assert.deepEqual({...P3_EXIT_STAGES},expected);assert(Object.isFrozen(P3_EXIT_STAGES));
 for(const code of [1,2,9,24,255,-1,null])assert.equal(p3ExitStage(code as number|null),'unknown');
 assert.equal(p3ExitLine(14,null),'[private] phone link exited code=14 stage=wait-deadline');
 assert.equal(p3ExitLine(2,null),'[private] phone link exited code=2 stage=unknown');
 assert.equal(p3ExitLine(null,'SIGKILL'),'[private] phone link exited code=signal stage=unknown');
 assert.equal(p3ExitLine(null,null),'[private] phone link exited code=none stage=unknown');
 for(const code of [...Object.keys(expected).map(Number),1,99,null])assert.match(p3ExitLine(code,null),/^\[private\] phone link exited code=(\d{1,3}|none) stage=[a-z-]+$/);
});
test('M5 status: group passes child readiness through; not ready without the frame',async()=>{
 const legacy={start:async()=>{},stop:async()=>{},running:()=>false};let value:string='starting';
 const group=combinePrivateAccess(legacy,{start:async()=>{},stop:async()=>{},running:()=>true,readiness:()=>value as 'starting'});
 assert.equal(group.readiness?.(),'starting');value='ready';assert.equal(group.readiness?.(),'ready');value='failed';assert.equal(group.readiness?.(),'failed');
 value='connected';assert.equal(group.readiness?.(),'failed','unknown values fail closed');
 assert.equal(combinePrivateAccess(legacy,{start:async()=>{},stop:async()=>{},running:()=>true}).readiness?.(),'failed','a p3 without readiness is never ready');
 assert.equal(combinePrivateAccess(legacy,{start:async()=>{},stop:async()=>{},running:()=>true,readiness:()=>{throw Error('x');}}).readiness?.(),'failed');
 assert.equal(combinePrivateAccess(legacy).readiness,undefined,'no phone link: no phone status');
});
const claimed=(f:Awaited<ReturnType<typeof phoneIssuerFixture>>)=>(f.identity.snapshot()!.accounts.find(a=>a.id===f.account) as RegisteredAccount).remote.invitations.filter(i=>'policy' in i&&i.policy==='p3-add-device-v1');
test('M5 sealed host phone invite: refuses with a stable code before any work when not ready; works when ready',async t=>{
 let ready=false;const f=await phoneIssuerFixture(t,{phoneLinkReady:()=>ready}),body=await f.body(),n=f.confirms();
 const refused=await callPhoneIssuer(f,JSON.stringify(body));
 assert.equal(refused.status,503);assert.deepEqual(refused.value,{ok:false,code:'ZEROOS-P3-NOT-READY',error:{message:"No invitation was made. The phone link isn't ready yet. Wait until it shows Ready, then try again. If it stays this way, use Restart phone link."}});
 assert.equal(f.confirms(),n);assert.equal(claimed(f).length,0);
 ready=true;const ok=await callPhoneIssuer(f,JSON.stringify(await f.body()));assert.equal(ok.status,200);assert.equal(ok.value.data.status,'prepared');assert.equal(claimed(f).length,1);
});
test('M5 sealed host phone invite: link lost before delivery is not delivered',async t=>{
 let ready=true;const f=await phoneIssuerFixture(t,{phoneLinkReady:()=>ready});f.control.confirm=async()=>{ready=false;};
 const result=await callPhoneIssuer(f,JSON.stringify(await f.body()));
 assert.notEqual(result.value.data.status,'prepared');assert.equal(result.value.data.invitation,undefined);
});
