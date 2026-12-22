/** Bounded qualification of the compiled Personal controller. Disposable Identity/DOM/passkeys;
 * in-process signed transport and scripted provider only; no real models, listener socket, Owner data or live UI. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
const baseline=new URL('../',import.meta.url);
mock.module(new URL('server/supervisor.js',baseline).href,{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
type PageNode=import('./personalPage.fixture.js').PageElement;
const {personalPageFixture}=await import(new URL('server/personalPage.fixture.ts',baseline).href);

for(const variant of ['both-on','imagine-off'] as const){
 test('permitted workspace remains visible after cold reopen: '+variant,async t=>{
  const a=await personalPageFixture(t),f=a.f,p=await a.enrolled();
  assert.equal(p.node('content').hidden,false,'both-on initial admission positive control');
  const person=await f.ensurePerson();
  if(variant!=='both-on'){
   const row=f.identity.hostUsersView(f.admin,f.binding).people.find((v:{id:string})=>v.id===person.id)!;
   await f.identity.hostManage(f.admin,{action:'set-feature',targetId:person.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,rolesRevision:row.rolesRevision,feature:'imagine',on:false},f.binding);
  }
  const targets=['/conversations?access=user','/projects'];
  const results=await Promise.allSettled(targets.map(target=>a.request('GET',target)));
  const reads=results.map((r,i)=>({target:targets[i],status:r.status,...(r.status==='rejected'?{kind:r.reason.kind,message:r.reason.message}:{validData:i===0?Array.isArray(r.value.workspace?.conversations):Array.isArray(r.value.projects)})}));
  assert.equal(reads[0].status,'fulfilled');
  assert.equal(reads[1].status,'fulfilled');
  for(const r of reads)if('validData' in r)assert.equal(r.validData,true);
  p.events.get('pagehide')!();
  const from=a.network.length,reopened=await a.page();
  assert.equal(a.network.some((target:string)=>target==='/chat'),false,'no provider/model request');
  assert.equal(reopened.node('content').hidden,false,'permitted workspace must remain visible when another feature is off');
  const reopenedRequests=a.network.slice(from);
  assert.equal(reopenedRequests.includes('/conversations?access=user'),true,'only granted Chat reads');
  assert.equal(reopenedRequests.includes('/projects'),true,'baseline Project reads');
  assert.equal(reopened.node('create-text').disabled,false);
  assert.equal(reopened.node('create-project').disabled,false);
 });
}

async function setFeature(a:Awaited<ReturnType<typeof personalPageFixture>>,feature:'imagine',on:boolean){
 const person=await a.f.ensurePerson(),row=a.f.identity.hostUsersView(a.f.admin,a.f.binding).people.find((v:{id:string})=>v.id===person.id)!;
 await a.f.identity.hostManage(a.f.admin,{action:'set-feature',targetId:person.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,rolesRevision:row.rolesRevision,feature,on},a.f.binding);
}
test('visible passive10s context checks update mixed grants without polling histories or renewing activity',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const a=await personalPageFixture(t,undefined,{manualTimers:true}),p=await a.enrolled();assert.ok([...p.timers.values()].some(x=>x.ms===10000));
 assert.ok([...p.timers.values()].some(x=>x.ms===10000),'automatic access observer exists');
 const before=a.network.length;await p.tick(10000);assert.deepEqual(a.network.slice(before),['/context']);
 p.setVisible(false);const hidden=a.network.length;await p.tick(10000);assert.equal(a.network.length,hidden);p.setVisible(true);
 p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);const draft=p.row().querySelector('.reply-draft')!;draft.value='retain while optional access changes';draft.oninput!();
 await setFeature(a,'imagine',false);await p.tick(10000);assert.equal(p.node('create-text').disabled,false);assert.equal(p.node('create-project').disabled,false);
 await setFeature(a,'imagine',true);await p.tick(10000);assert.equal(p.node('create-project').disabled,false);assert.equal(p.row().querySelector('.reply-draft')!.value,'retain while optional access changes');
 const passive=a.network.length;now+=40*60000;await p.tick(10000);now+=21*60000;await p.tick(10000);assert.equal(p.node('content').hidden,true);assert.equal(a.getResume(),null);assert.equal(a.network.slice(passive).some((s:string)=>s.includes('activity=user')),false);
});
test('an optional grant change retires an old refresh and revalidates baseline Project rows',async t=>{
 const a=await personalPageFixture(t,undefined,{manualTimers:true}),p=await a.enrolled();p.node('project-name').value='Own Project';p.click(p.node('create-project'));await p.wait(()=>p.node('projects').children.length===1&&!p.node('create-project').disabled);
 const old=a.pauseNextResponse('/projects');t.after(old.release);p.click(p.node('reload'));await old.started;
 await setFeature(a,'imagine',false);const allowed=a.pauseNextResponse('/conversations?access=user');t.after(allowed.release);const checking=p.tick(10000);await allowed.started;
 assert.equal(p.node('content').hidden,true);assert.equal(p.node('projects').children.length,0);old.release();await new Promise(r=>setTimeout(r,10));assert.equal(p.node('content').hidden,true);
 allowed.release();await checking;assert.equal(p.node('content').hidden,false);assert.equal(p.node('projects').children.length,1);assert.equal(p.node('create-text').disabled,false);assert.equal(p.node('create-project').disabled,false);
});
test('offline passive recheck conceals; focus and reconnect require fresh context without writes',async t=>{
 const a=await personalPageFixture(t,undefined,{manualTimers:true}),p=await a.enrolled();assert.ok([...p.timers.values()].some(x=>x.ms===10000));a.setOffline(true);await p.tick(10000);assert.equal(p.node('content').hidden,true);
 a.setOffline(false);const from=a.network.length;p.events.get('focus')!();await p.wait(()=>!p.node('content').hidden);assert.equal(a.network.slice(from).some((x:string)=>['/login/finish','/conversations/save','/chat'].includes(x)),false);
});

test('account block fences an admitted reply and passive UI; unblock requires fresh sign-in without replay',async t=>{
 let enter!:()=>void,finish!:(value:{ok:boolean;text:string})=>void,calls=0;const entered=new Promise<void>(r=>enter=r);
 const a=await personalPageFixture(t,async()=>{calls++;enter();return new Promise(r=>finish=r);},{manualTimers:true}),p=await a.enrolled();t.after(()=>finish?.({ok:false,text:''}));
 p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);const draft=p.row().querySelector('.reply-draft')!;draft.value='Synthetic admitted question';draft.oninput!();p.click(p.row().querySelector('.reply-send')!);await entered;
 const person=await a.f.ensurePerson(),row=a.f.identity.hostUsersView(a.f.admin,a.f.binding).people.find((v:{id:string})=>v.id===person.id)!;
 await a.f.identity.hostManage(a.f.admin,{action:'block',targetId:person.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision},a.f.binding);await p.tick(10000);assert.equal(p.node('content').hidden,true);
 finish({ok:true,text:'Blocked result'});await new Promise(r=>setTimeout(r,50));assert.equal(p.node('texts').children.length,0);assert.equal(calls,1);
 await a.f.identity.hostManage(a.f.admin,{action:'unblock',targetId:person.id},a.f.binding);await p.tick(10000);assert.equal(p.node('content').hidden,true,'no automatic reentry');await p.signIn();assert.equal(p.row().all().some((n:PageNode)=>n.textContent==='Blocked result'),false,'block fences publication');assert.equal(calls,1);
});
test('Super removal invalidates the signed session; passkey reentry projects current ordinary access',async t=>{
 const a=await personalPageFixture(t,undefined,{manualTimers:true}),p=await a.enrolled(),person=await a.f.ensurePerson();
 const setSuper=async(on:boolean)=>{const row=a.f.identity.hostUsersView(a.f.admin,a.f.binding).people.find((v:{id:string})=>v.id===person.id)!;await a.f.identity.hostManage(a.f.admin,{action:'set-super',targetId:person.id,accountRevision:row.accountRevision,remoteRevision:row.remoteRevision,rolesRevision:row.rolesRevision,super:on},a.f.binding);};
 await setSuper(true);await p.tick(10000);assert.equal(p.node('content').hidden,true);await p.signIn();assert.equal(p.node('content').all().find((n:PageNode)=>n.id==='users-management')!.hidden,false);
 await setSuper(false);await p.tick(10000);assert.equal(p.node('content').hidden,true);assert.equal(p.node('content').all().find((n:PageNode)=>n.id==='users-management')!.hidden,true);assert.equal(a.getResume(),null);
 await p.signIn();assert.equal(p.node('content').hidden,false);assert.equal(p.node('content').all().find((n:PageNode)=>n.id==='users-management')!.hidden,true);assert.equal((await a.request('GET','/context')).capabilities.super,false);
});

test('unrelated Imagine grant change during Chat reconciles the admitted request and releases controls without replay',async t=>{
 let enter!:()=>void,finish!:(value:{ok:boolean;text:string})=>void,calls=0;const entered=new Promise<void>(r=>enter=r);
 const a=await personalPageFixture(t,async()=>{calls++;enter();return new Promise(r=>finish=r);},{manualTimers:true}),p=await a.enrolled();t.after(()=>finish?.({ok:false,text:''}));
 const settled=a.pauseNextResponse('/chat');t.after(settled.release);
 p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);const draft=p.row().querySelector('.reply-draft')!;draft.value='Allowed Chat question';draft.oninput!();p.click(p.row().querySelector('.reply-send')!);await entered;
 await setFeature(a,'imagine',false);await p.tick(10000);assert.equal(p.node('content').hidden,false);assert.equal(p.row().querySelector('.reply-stop')!.disabled,false,'existing request remains stoppable');
 finish({ok:true,text:'Allowed Chat completed'});await settled.started;settled.release();await p.tick(10000);
 assert.equal(p.node('create-text').disabled,false,'allowed Chat must not remain stuck after unrelated grant update');assert.ok(p.row().all().some((n:PageNode)=>n.textContent==='Allowed Chat completed'));assert.equal(calls,1);assert.equal(p.node('create-project').disabled,false);
});

test('Imagine access update during saved-turn receipt reconciles history without dispatching or replaying Chat',async t=>{
 let calls=0;const a=await personalPageFixture(t,async()=>{calls++;return {ok:true,text:'Not dispatched'};},{manualTimers:true}),p=await a.enrolled();
 p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 const gate=a.pauseNextResponse('/conversations/save');t.after(gate.release);const draft=p.row().querySelector('.reply-draft')!;draft.value='Saved before access update';draft.oninput!();p.click(p.row().querySelector('.reply-send')!);await gate.started;
 await setFeature(a,'imagine',false);await p.tick(10000);gate.release();await new Promise(r=>setTimeout(r,20));assert.equal(calls,0);assert.equal(a.network.includes('/chat'),false);assert.equal(p.node('create-text').disabled,false);assert.equal(p.row().querySelector('.reply-draft')!.value,'');assert.ok(p.row().all().some((n:PageNode)=>n.textContent==='Saved before access update'));
});

// Independent delta review P2: retire passive-loss continuations into the existing read-only recovery path.
test('passive transport loss during admitted Chat reconciles settled controls on reconnect without replay',async t=>{
 let enter!:()=>void,finish!:(v:{ok:boolean;text:string})=>void,calls=0;const entered=new Promise<void>(r=>enter=r);
 const a=await personalPageFixture(t,async()=>{calls++;enter();return new Promise(r=>finish=r);},{manualTimers:true}),p=await a.enrolled();t.after(()=>finish?.({ok:false,text:''}));
 p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 const draft=p.row().querySelector('.reply-draft')!;draft.value='Synthetic pending';draft.oninput!();p.click(p.row().querySelector('.reply-send')!);await entered;
 a.setOffline(true);await p.tick(10000);assert.equal(p.node('content').hidden,true);
 finish({ok:true,text:'Completed while hidden'});await new Promise(r=>setTimeout(r,50));
 a.setOffline(false);await p.tick(10000);await p.tick(10000);
 assert.equal(p.node('content').hidden,false);assert.equal(calls,1);
 assert.equal(p.node('create-text').disabled,false,'automatic successful revalidation must reconcile retired active continuation');
 assert.ok(p.row().all().some((n:PageNode)=>n.textContent==='Completed while hidden'));
 assert.equal(a.network.filter((target:string)=>target==='/chat').length,1);assert.equal(a.network.includes('/chat/cancel'),false);
});

test('draft input updates its Send control without touching unrelated controls or transport',async t=>{
 const app=await personalPageFixture(t,async()=>{throw Error("Typing must not dispatch a reply");});
 const page=await app.enrolled();
 page.click(page.node('create-text'));
 await page.wait(()=>page.node('texts').children.length===1&&!page.node('create-text').disabled);
 const draft:PageNode=page.row().querySelector('.reply-draft');
 const send:PageNode=page.row().querySelector('.reply-send');
 const reload=page.node('reload');
 let unrelatedWrites=0;
 const enabled=reload.disabled;
 Object.defineProperty(reload,'disabled',{configurable:true,get:()=>enabled,set:()=>{unrelatedWrites++;}});
 const requests=app.network.length;
 for(const value of ['a','ab',' ','c']){
  draft.value=value;
  draft.oninput!();
  assert.equal(send.disabled,!value.trim());
 }
 assert.equal(unrelatedWrites,0);
 assert.equal(app.network.length,requests);
});
