// smooth-stream-1 (Owner t2378u/t2379u, t2384u): the request entry's live preview throttle (chatRequests.ts), with an
// injected clock (no wall time, no real timers). Covers: updates at most every 50 ms for a steady stream; a fast stream
// is never slowed (leading edge immediate, at most one pending trailing timer of <= 50 ms, the latest text is the one
// delivered, no timer when none is needed); cancel drops the pending timer; the phone's snapshot shape is unchanged
// (preview stays a plain string, no new field); the entry uses the shared throttle, not a literal 250.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {createPreviewThrottle,PREVIEW_INTERVAL_MS}=await import('./previewThrottle.js');
const {personalChatRequestView}=await import('./chatRequests.js');

class Clock{
 t=1000;next=0;timers=new Map<number,{at:number;fn:()=>void;ms:number}>();set=(fn:()=>void,ms:number)=>{const id=++this.next;this.timers.set(id,{at:this.t+ms,fn,ms});return id;};
 clear=(id:unknown)=>{this.timers.delete(id as number);};now=()=>this.t;
 advance(to:number){for(;;){const due=[...this.timers].filter(([,x])=>x.at<=to).sort((a,b)=>a[1].at-b[1].at)[0];if(!due)break;this.t=due[1].at;this.timers.delete(due[0]);due[1].fn();}this.t=to;}
}
function harness(gate=()=>true){
 const c=new Clock(),shown:{at:number;text:string}[]=[];let latest='';
 const th=createPreviewThrottle(()=>{if(!gate())return false;shown.push({at:c.t,text:latest});return true;},{now:c.now,set:c.set,clear:c.clear});
 return {c,shown,push:(text:string)=>{latest=text;th.push();},th};
}

test('the interval is 50 ms',()=>{assert.equal(PREVIEW_INTERVAL_MS,50);});

test('cadence: a 20 ms stream is shown at most every 50 ms, first piece at once',()=>{
 const h=harness();let text='';
 for(let i=0;i<50;i++){h.c.advance(1000+i*20);text+='w'+i+' ';h.push(text);}
 h.c.advance(1000+50*20+100);
 assert.equal(h.shown[0].at,1000,'the first piece is not delayed');
 const gaps=h.shown.slice(1).map((s,i)=>s.at-h.shown[i].at);
 assert.ok(gaps.every(g=>g>=PREVIEW_INTERVAL_MS&&g<=PREVIEW_INTERVAL_MS),JSON.stringify(gaps));
 assert.equal(h.shown.at(-1)!.text,text,'the last text is shown (trailing edge)');
});

test('t2384u: a fast stream is not slowed: at most one pending timer of <= 50 ms, latest text delivered, no extra waits',()=>{
 const h=harness();let text='',maxPending=0;
 for(let i=0;i<200;i++){h.c.advance(1000+i);text+='x';h.push(text);maxPending=Math.max(maxPending,h.c.timers.size);
  for(const t of h.c.timers.values())assert.ok(t.ms<=PREVIEW_INTERVAL_MS&&t.ms>0,'a pending wait is never longer than the window');}
 assert.equal(maxPending,1,'coalesced, never queued');
 const end=1000+199;h.c.advance(end+PREVIEW_INTERVAL_MS);
 assert.equal(h.shown.at(-1)!.text,text,'no text lost');
 assert.ok(h.shown.at(-1)!.at-end<=PREVIEW_INTERVAL_MS,'the tail is shown within one window of the last token');
 assert.equal(h.c.timers.size,0,'nothing left waiting');
 // A push after a quiet period goes out at once, with no timer at all.
 const quiet=h.c.t+1000;h.c.advance(quiet);const n=h.shown.length;h.push(text+'y');
 assert.equal(h.shown.length,n+1);assert.equal(h.shown.at(-1)!.at,quiet);assert.equal(h.c.timers.size,0);
});

test('a refused delivery (entry no longer running) does not start a new window; cancel drops the pending timer',()=>{
 let open=false;const h=harness(()=>open);
 h.push('a');assert.equal(h.shown.length,0);open=true;h.push('ab');assert.equal(h.shown.length,1,'not held by the refused one');
 h.c.advance(1010);h.push('abc');assert.equal(h.c.timers.size,1);h.th.cancel();assert.equal(h.c.timers.size,0);
 h.c.advance(2000);assert.equal(h.shown.length,1);
});

test('wire/rollback guard: the phone snapshot keeps its shape (preview is a plain string, nothing new)',()=>{
 const origin={id:'r',conversationId:'c',userMessageId:'u',access:'user',capability:'chat',mode:'chat'} as const;
 const running={origin,status:'running',preview:{sequence:3,text:'Hello'}} as any;
 assert.deepEqual(personalChatRequestView(running),{origin,status:'running',preview:'Hello'});
 assert.deepEqual(personalChatRequestView({...running,preview:{sequence:4,text:'Hello',disabled:true}}),{origin,status:'running'});
 assert.deepEqual(personalChatRequestView({origin,status:'completed',preview:{sequence:4,text:'Hello'}} as any),{origin,status:'completed'});
 const src=fs.readFileSync(new URL('./chatRequests.ts',import.meta.url),'utf8');
 assert.match(src,/createPreviewThrottle\(/,'the entry uses the shared throttle');
 assert.doesNotMatch(src,/const delay = 250/,'no private 250 ms throttle left');
 const contract=fs.readFileSync(new URL('../shared/contracts/publicPreview.ts',import.meta.url),'utf8');
 assert.match(contract,/export type PublicPreview = Readonly<\{ sequence: number; text: string; disabled\?: boolean \}>;/);
});

test('Stop/timeout tail: the text kept on an early end is the latest accepted, even inside a pending window',async()=>{
 const {createPublicPreviewGate}=await import('../shared/contracts/publicPreview.js');
 const gate=createPublicPreviewGate(),c=new Clock();let shown='';
 const th=createPreviewThrottle(()=>{shown=gate.get().text;return true;},{now:c.now,set:c.set,clear:c.clear});
 gate.accept({sequence:1,text:'Hel'});th.push();c.advance(1010);gate.accept({sequence:2,text:'Hello wor'});th.push();
 assert.equal(shown,'Hel','the phone has not seen the tail yet');th.cancel();
 assert.equal(gate.get().text,'Hello wor','keepTyped reads the gate: the pending tail is kept');
 const src=fs.readFileSync(new URL('./chatRequests.ts',import.meta.url),'utf8');
 assert.match(src,/const keepTyped=async\(endedEarly:EndedEarly\)=>\{\n\s+.*\n\s+const typed=previewGate\.get\(\)/,'keepTyped keeps the gate latest');
});
