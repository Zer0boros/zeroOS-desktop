/** ARE 217 #63: after Stop, build.uncertain clears only when the stopped task is observed cancelled; a Send blocked by uncertain is never silent. Synthetic QA data only. */
import assert from 'node:assert/strict';import {test} from 'node:test';
const H=await import('./are217sendAfterStop63.fixture.ts');
const {harness,chooseExternal,coding,responses,controls}=H;
export const NOTICE="The last Stop hasn't finished yet. Check the project, then try again.";
/** Design Reviewer wording: default line, and the named line for Stop, Apply and Discard. */
export const GENERIC="The last action hasn't finished yet. Check the project, then try again.";
export const named=(name:string)=>"The last "+name+" hasn't finished yet. Check the project, then try again.";
function assertCopy(notice:unknown,expected:string){assert.equal(notice,expected,'the blocked Send shows the ruled one-line notice');assert.doesNotMatch(String(notice),/Mac|device|macOS/i,'no Mac, device or macOS in user text');}
type F=Awaited<ReturnType<typeof harness>>;
/** Starts a Coding task on the fixture's external project and holds it while generating. */
async function heldTask(f:F){
 let release=()=>{};let entered!:()=>void;const started=new Promise<void>(r=>entered=r);
 controls.hold=(signal:AbortSignal)=>new Promise<void>((resolve,reject)=>{entered();release=resolve;signal.addEventListener('abort',()=>reject(signal.reason??new Error('aborted')),{once:true});});
 responses.push({action:'WRITE',path:'src/cancelled.txt',text:'must not exist\n'},{action:'FINAL',summary:'done'});
 f.navigation.setDraft('Build a page that says hello');await f.chat.send();
 chooseExternal(f);await f.chat.approve({projectId:f.project.id});await started;await f.refresh();
 return {release:()=>{controls.hold=undefined;release();}};
}
async function settled(f:F){const task=await f.settle();controls.hold=undefined;await f.refresh();return task;}
async function assistantAfter(f:F,before:number){let m:any[]=[];for(let i=0;i<600;i++){m=await H.messages(f);if(m.length>=before+2&&m.at(-1)?.role==='assistant')break;await new Promise(r=>setTimeout(r,10));}return m;}

test('#63 (a): after Stop, build.uncertain clears once the stopped task is observed cancelled, and the next Coding chat Send reaches the server',async()=>{
 const f=await harness();let hold:{release:()=>void}|undefined;
 try{
  hold=await heldTask(f);
  await f.build.stopCurrent();
  const task=await settled(f);hold.release();
  const bs:any=f.build.getSnapshot();
  console.log('# (a) task='+task.status+' active='+String(task.active)+' uncertain='+JSON.stringify(bs.uncertain??null)+' build.notice='+JSON.stringify(bs.notice??null));
  assert.equal(task.status,'cancelled');
  assert.equal(bs.uncertain??null,null,'Stop left build.uncertain set after the task settled as cancelled: '+JSON.stringify(bs.uncertain??null));
  const text='What is a function?';
  assert.equal((f.chat as any).canSend(text),true,'Send is available after the stopped task settled');
  const before=(await H.messages(f)).length,reqs=f.requests.length;
  f.navigation.setDraft(text);await f.chat.send();
  const newReqs=f.requests.slice(reqs).filter((r:any)=>r.method==='POST').map((r:any)=>r.path);
  console.log('# (a) POST requests after send: '+JSON.stringify(newReqs)+' draft='+JSON.stringify(f.navigation.getSnapshot().draft));
  assert.ok(newReqs.includes('/conversations/route'),'the post-Stop send reached the server');
  const m=await assistantAfter(f,before);
  console.log('# (a) messages after: '+JSON.stringify(m.slice(before).map((x:any)=>[x.role,String(x.content).slice(0,120)])));
 }finally{hold?.release();f.dispose();}
});

test('#63 (b): while a Stop outcome is truly unresolved (task still active), Send shows the one-line notice, keeps the draft and makes no request',async()=>{
 const f=await harness();let hold:{release:()=>void}|undefined;
 try{
  hold=await heldTask(f);
  const active:any=f.build.getSnapshot().task;
  assert.equal(active?.active,true,'fixture: the task is still running');
  // Synthetic unresolved Stop: the cancel outcome is unknown while the task is still observed active.
  (f.build.getSnapshot() as any).uncertain={action:'stop',id:active.id};
  const text='What is a function?';
  assert.equal((f.chat as any).canSend(text),false,'uncertain still blocks Send');
  const reqs=f.requests.length;
  f.navigation.setDraft(text);await f.chat.send();
  const newReqs=f.requests.slice(reqs).map((r:any)=>r.method+' '+r.path);
  const s:any=f.chat.getSnapshot();
  console.log('# (b) requests after send: '+JSON.stringify(newReqs)+' draft='+JSON.stringify(f.navigation.getSnapshot().draft)+' chat.notice='+JSON.stringify(s.notice??null)+' uncertain='+JSON.stringify((f.build.getSnapshot() as any).uncertain??null));
  assert.deepEqual(newReqs.filter((r:string)=>r.startsWith('POST')),[],'no request while the Stop outcome is unresolved');
  assert.equal(f.navigation.getSnapshot().draft,text,'draft kept');
  assertCopy(s.notice,NOTICE);
  assert.deepEqual((f.build.getSnapshot() as any).uncertain,{action:'stop',id:active.id},'still unresolved: uncertain kept');
 }finally{hold?.release();await settled(f).catch(()=>{});f.dispose();}
});

for(const [action,expected] of [['apply',named('Apply')],['discard',named('Discard')],['continue',GENERIC],['retire',GENERIC],['synthetic-unknown',GENERIC]] as const)
test('#63 (b) wording: a blocked Coding Send names the unresolved '+action+' action, or uses the generic line',async()=>{
 const f=await harness();let hold:{release:()=>void}|undefined;
 try{
  hold=await heldTask(f);
  const active:any=f.build.getSnapshot().task;assert.equal(active?.active,true,'fixture: the task is still running');
  (f.build.getSnapshot() as any).uncertain={action,id:active.id};
  const text='What is a function?';
  assert.equal((f.chat as any).canSend(text),false,'uncertain still blocks Send');
  const reqs=f.requests.length;
  f.navigation.setDraft(text);await f.chat.send();
  const s:any=f.chat.getSnapshot();
  console.log('# (b '+action+') chat.notice='+JSON.stringify(s.notice??null));
  assert.deepEqual(f.requests.slice(reqs).filter((r:any)=>r.method==='POST'),[],'no request while unresolved');
  assert.equal(f.navigation.getSnapshot().draft,text,'draft kept');
  assertCopy(s.notice,expected);
 }finally{hold?.release();await settled(f).catch(()=>{});f.dispose();}
});
