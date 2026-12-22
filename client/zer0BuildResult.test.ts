import assert from 'node:assert/strict';import test from 'node:test';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {BuildController} from '../src/zer0/state/buildController';import {BuildClient} from '../src/zer0/api/buildClient';
async function fixture(){const f=await conversationFixture();const posts:object[]=[];let lost=false,held:((r:Response)=>void)|undefined,hold=false;
 f.setHead(conversationView('result-task',{status:'merged'}));
 const result={version:1,taskId:'result-task',revision:'result-revision',candidateDigest:'digest',state:'applied',directory:'/synthetic/output',files:[{path:'app/index.html',change:'created'}]};
 const fetcher=(async(input:any,init:any={})=>{const u=new URL(String(input));if(u.pathname==='/coding/build/result'){if(hold)return new Promise<Response>(r=>{held=r;});return new Response(JSON.stringify({ok:true,data:result}));}if(u.pathname==='/coding/build/reveal'){posts.push(JSON.parse(init.body));if(lost)throw new TypeError('lost response');return new Response(JSON.stringify({ok:true,data:{taskId:result.taskId,directory:result.directory,revealed:true}}));}return f.fetcher(input,init);}) as typeof fetch;
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});await build.selectTask('result-task');await build.loadResult();return {...f,build,posts,lose:()=>{lost=true;},hold:()=>{hold=true;},release:()=>held?.(new Response(JSON.stringify({ok:true,data:result}))),dispose:()=>{build.dispose();f.dispose();}};
}
test('Reveal dispatch is exact once; switching away clears its previous-view notice',async()=>{const f=await fixture();try{await f.build.revealResult();assert.deepEqual(f.posts,[{version:1,id:'result-task',revision:'result-revision',confirm:true}]);assert.equal(f.build.getSnapshot().notice,'Output folder shown in Finder.');f.build.clearSelection();assert.equal(f.build.getSnapshot().notice,null);assert.equal(f.build.getSnapshot().result,null);}finally{f.dispose();}});
test('lost Reveal response latches uncertainty and never redispatches; stale read after disposal is ignored',async()=>{const f=await fixture();try{f.lose();await f.build.revealResult();await f.build.revealResult();assert.equal(f.posts.length,1);assert.equal(f.build.getSnapshot().uncertain?.action,'reveal');f.hold();const read=f.build.loadResult();f.build.dispose();f.release();await read;assert.equal(f.build.getSnapshot().stale,true);assert.notEqual(f.build.getSnapshot().selectedFile,'app/index.html');assert.equal(f.posts.length,1);}finally{f.dispose();}});

async function reconnectFixture(){
 const f=await conversationFixture(),pending:Array<(response:Response)=>void>=[],methods:string[]=[];
 f.setHead(conversationView('result-task',{status:'merged'}));
 f.setTask(conversationView('earlier-task',{status:'merged'}));
 const fetcher:typeof fetch=async(input,init)=>{
  methods.push(init?.method??'GET');
  if(new URL(String(input)).pathname==='/coding/build/result')return new Promise<Response>(resolve=>pending.push(resolve));
  return f.fetcher(input,init);
 };
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
 build.attach();await build.selectTask('result-task');
 const release=(index:number,revision='current',refused=false,taskId='result-task')=>pending[index]?.(new Response(JSON.stringify(refused?
  {ok:false,error:{message:'Current result grant unavailable.'}}:
  {ok:true,data:{version:1,taskId,revision,candidateDigest:'digest',state:'applied',directory:'/synthetic/output',files:[{path:'app/index.html',change:'created'}]}}
 ),{status:refused?403:200}));
 return {build,pending,methods,release,async reconnect(){f.navigation.pauseContent('Synthetic disconnected observation');await f.navigation.connect();await build.selectTask('result-task');},
  dispose(){build.dispose();pending.forEach((_,index)=>release(index));f.dispose();}};
}
test('disconnect during result verification retires loading so same-task reconnect can reread',async()=>{
 const f=await reconnectFixture();const old=f.build.loadResult();
 try{
  assert.equal(f.pending.length,1);assert.equal(f.build.getSnapshot().resultLoading,true);
  await f.reconnect();assert.equal(f.build.getSnapshot().stale,false);
  assert.equal(f.build.getSnapshot().resultLoading,false,'retired read must not block the same saved task after reconnect');
  f.release(0,'old');await old;assert.equal(f.build.getSnapshot().result,null);
  const fresh=f.build.loadResult();assert.equal(f.pending.length,2);f.release(1);await fresh;
  assert.equal(f.build.getSnapshot().result?.revision,'current');assert.equal(f.build.getSnapshot().resultLoading,false);
  assert.ok(f.methods.every(method=>method==='GET'),'verification cannot replay a write');
 }finally{f.dispose();await old;}
});
test('late pre-disconnect result cannot overwrite or unlock the newer verification read',async()=>{
 const f=await reconnectFixture();const old=f.build.loadResult();let fresh:Promise<void>|undefined;
 try{
  await f.reconnect();fresh=f.build.loadResult();assert.equal(f.pending.length,2);
  f.release(0,'old');await old;
  assert.equal(f.build.getSnapshot().result,null);assert.equal(f.build.getSnapshot().resultLoading,true,'old finally cannot clear the current read');
  f.release(1,'fresh');await fresh;assert.equal(f.build.getSnapshot().result?.revision,'fresh');assert.equal(f.build.getSnapshot().resultLoading,false);
 }finally{f.dispose();await old;await fresh;}
});
test('fresh verification refusal remains visible after reconnect and never replays a mutation',async()=>{
 const f=await reconnectFixture();const old=f.build.loadResult();let fresh:Promise<void>|undefined;
 try{
  await f.reconnect();fresh=f.build.loadResult();assert.equal(f.pending.length,2);
  f.release(1,'',true);await fresh;
  assert.equal(f.build.getSnapshot().result,null);assert.equal(f.build.getSnapshot().resultLoading,false);assert.equal(f.build.getSnapshot().resultError,'Current result grant unavailable.');
  f.release(0,'old');await old;assert.equal(f.build.getSnapshot().resultError,'Current result grant unavailable.');assert.equal(f.build.getSnapshot().result,null);
  assert.ok(f.methods.every(method=>method==='GET'));
 }finally{f.dispose();await old;await fresh;}
});
test('disposing an in-flight result read clears its loading state without adopting late bytes',async()=>{
 const f=await reconnectFixture();const pending=f.build.loadResult();
 try{f.build.dispose();assert.equal(f.build.getSnapshot().resultLoading,false);f.release(0);await pending;assert.equal(f.build.getSnapshot().result,null);assert.equal(f.build.getSnapshot().stale,true);}
 finally{f.dispose();await pending;}
});

test('earlier-turn verification retires on disconnect, rereads after reconnect and fences the old completion',async()=>{
 const f=await reconnectFixture();await f.build.loadHistory(['earlier-task']);
 const entry=()=>f.build.getSnapshot().history!['earlier-task']!;
 const old=f.build.loadHistoricalResult('earlier-task');let fresh:Promise<void>|undefined;
 try{
  assert.equal(entry().resultLoading,true);await f.reconnect();
  assert.equal(entry().resultLoading,false,'retired earlier-turn read must not stay loading');
  assert.equal(entry().stale,true,'earlier task must be observed again before another result read');
  await f.build.loadHistoricalResult('earlier-task');assert.equal(f.pending.length,1,'stale historical observation cannot read files');
  await f.build.loadHistory(['earlier-task']);assert.equal(entry().stale,false);
  fresh=f.build.loadHistoricalResult('earlier-task');assert.equal(f.pending.length,2);
  f.release(0,'old',false,'earlier-task');await old;
  assert.equal(entry().result,null);assert.equal(entry().resultLoading,true,'old finally cannot unlock current earlier-turn read');
  f.release(1,'fresh',false,'earlier-task');await fresh;
  assert.equal(entry().result?.revision,'fresh');assert.equal(entry().resultLoading,false);
  assert.ok(f.methods.every(method=>method==='GET'));
 }finally{f.dispose();await old;await fresh;}
});

test('disposing an earlier-turn result read retires loading and does not adopt late bytes',async()=>{
 const f=await reconnectFixture();await f.build.loadHistory(['earlier-task']);const pending=f.build.loadHistoricalResult('earlier-task');
 const entry=()=>f.build.getSnapshot().history!['earlier-task']!;
 try{f.build.dispose();assert.equal(entry().resultLoading,false);assert.equal(entry().stale,true);f.release(0,'old',false,'earlier-task');await pending;assert.equal(entry().result,null);}
 finally{f.dispose();await pending;}
});
