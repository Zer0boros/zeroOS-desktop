import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {personalPageFixture}=await import('./personalPage.fixture.js');
const minute=60_000;
test('shared New chat callback discards an unsent view draft, stays ordinary and repeated blank New writes nothing',async t=>{
 let actions!:{select:(id:string|null,kind?:'chat'|'imagine')=>void;newChat:()=>void};
 const f=await personalPageFixture(t,undefined,{captureSharedNavigation:value=>{actions=value;}}),p=await f.enrolled();
 const first=p.row().querySelector('.reply-send')!.dataset.replySend;
 const draft=p.row().querySelector('.reply-draft')!;draft.value='Unsent synthetic draft';draft.oninput!();actions.newChat();
 const second=p.row().querySelector('.reply-send')!.dataset.replySend;assert.notEqual(second,first);assert.equal(p.row().querySelector('.reply-draft')!.value,'');
 actions.newChat();assert.equal(p.row().querySelector('.reply-send')!.dataset.replySend,second);assert.equal(p.node('content').dataset.entryKind,'chat');
 assert.equal(f.network.includes('/conversations/save'),false);assert.ok(!JSON.stringify([...f.tab]).includes('Unsent synthetic draft'));
});
test('ordinary close and reopen10min resumes the same signed session without login or write replay',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await personalPageFixture(t),p=await f.enrolled();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 const text=p.row().querySelector('.legacy-draft')!;text.value='Saved before closing';p.click(p.row().querySelector('.save-text')!);await p.wait(()=>p.node('status').textContent==='Text saved.');
 const logins=f.network.filter(n=>n==='/login/finish').length,writes=f.network.filter(n=>n==='/conversations/save').length;p.events.get('pagehide')!();assert.equal(p.node('content').hidden,true);now+=10*minute;
 const reopened=await f.page();assert.equal(reopened.node('content').hidden,false,'valid existing session must resume');assert.equal(reopened.node('texts').children.length,1);assert.equal(f.network.filter(n=>n==='/login/finish').length,logins);assert.equal(f.network.filter(n=>n==='/conversations/save').length,writes);assert.equal(f.network.includes('/logout'),false);
});

test('61 idle minutes refuses before private reads and requires passkey without replay',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await personalPageFixture(t),p=await f.enrolled();p.events.get('pagehide')!();now+=61*minute;const before=f.network.length,reopened=await f.page();assert.equal(reopened.node('content').hidden,true);assert.match(reopened.node('status').textContent,/Sign in again/);assert.equal(f.network.slice(before).some(n=>n.startsWith('/conversations')||n==='/projects'),false);assert.equal(f.getResume(),null);
});
test('offline sign-out forgets the public descriptor and never claims server revocation or automatically signs in again',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled();assert.ok(f.getResume());f.setOffline(true);p.click(p.node('logout'));await p.wait(()=>p.node('status').textContent.includes('Server sign-out was not confirmed'));assert.equal(p.node('content').hidden,true);assert.equal(f.getResume(),null);f.setOffline(false);const before=f.network.length,reopened=await f.page();assert.equal(reopened.node('content').hidden,true);assert.equal(f.network.length,before,'cookie alone cannot trigger content or issuance');
});
test('lost browser data uses discoverable enrolled passkey login, not a new invitation',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled(),enrollments=f.network.filter(n=>n==='/enroll/begin').length;p.events.get('pagehide')!();await f.loseBrowserData();const reopened=await f.page();assert.equal(reopened.node('content').hidden,true);await reopened.signIn();assert.equal(reopened.node('content').hidden,false);assert.equal(f.network.filter(n=>n==='/enroll/begin').length,enrollments);assert.ok(f.getResume());
});
test('wrong browser key cannot resume the remembered session',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled();p.events.get('pagehide')!();await f.replaceKey();const reopened=await f.page();assert.equal(reopened.node('content').hidden,true);assert.match(reopened.node('status').textContent,/Sign in again/);
});
test('stale tab refusal cannot erase newer session descriptor or show private rows',async t=>{
 const f=await personalPageFixture(t),old=await f.enrolled(),first=f.getResume()!,newer=await f.page();assert.equal(newer.node('content').hidden,false);await newer.signIn();const second=f.getResume()!;assert.notEqual(second.sessionId,first.sessionId);
 old.click(old.node('reload'));await old.wait(()=>old.node('content').hidden&&old.node('status').textContent.includes('Sign in again'));assert.equal(f.getResume()?.sessionId,second.sessionId);
 const reopened=await f.page();assert.equal(reopened.node('content').hidden,false);assert.equal(f.getResume()?.expiresAt,second.expiresAt);
});
test('back-forward restore revalidates the same session and original absolute deadline',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await personalPageFixture(t),p=await f.enrolled(),descriptor=f.getResume();p.events.get('pagehide')!();now+=10*minute;p.events.get('pageshow')!({persisted:true});await p.wait(()=>!p.node('content').hidden&&!p.node('create-text').disabled);assert.deepEqual(f.getResume(),descriptor);assert.equal(f.network.filter(n=>n==='/login/finish').length,1);
});
test('explicit Refresh is meaningful admitted read activity while automatic revalidation is passive',async t=>{
 let now=Date.now();t.mock.method(Date,'now',()=>now);const f=await personalPageFixture(t),p=await f.enrolled();
 for(let n=0;n<2;n++){now+=50*minute;p.click(p.node('reload'));await p.wait(()=>!p.node('reload').disabled||p.node('content').hidden);assert.equal(p.node('content').hidden,false,'explicit Refresh preserves active reading beyond1h');}
 assert.ok(f.network.includes('/context?activity=user'),'user intent is bound into the signed existing context request');p.events.get('pagehide')!();now+=61*minute;const reopened=await f.page();assert.equal(reopened.node('content').hidden,true);
});

// R06-1: a retired page view must release its logout UI lock without accepting late results.
test('review06 BFCache during logout leaves passkey login usable after restore',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled();
 p.click(p.node('logout'));p.events.get('pagehide')!();
 for(let i=0;i<20;i++)await new Promise<void>(r=>setImmediate(r));
 p.events.get('pageshow')!({persisted:true});
 for(let i=0;i<20;i++)await new Promise<void>(r=>setImmediate(r));
 assert.equal(p.node('content').hidden,true);assert.equal(f.getResume(),null);
 assert.equal(p.node('login').disabled,false,'BFCache restore must not retain stale signingOut lock');
 await p.signIn();assert.equal(p.node('content').hidden,false);
});

test('review06 late logout result cannot clear a newer BFCache sign-in or its descriptor',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled(),original=f.getResume()!,gate=f.pauseNextLogoutResponse();
 t.after(()=>gate.release());p.click(p.node('logout'));await gate.started;p.events.get('pagehide')!();p.events.get('pageshow')!({persisted:true});
 await p.wait(()=>!p.node('status').textContent.includes('Checking remembered'));
 assert.equal(p.node('login').disabled,false,'retiring logout releases only its old UI lock');assert.equal(p.node('content').hidden,true);
 await p.signIn();const current=f.getResume()!;assert.notEqual(current.sessionId,original.sessionId);const status=p.node('status').textContent;
 gate.release();for(let i=0;i<20;i++)await new Promise<void>(r=>setImmediate(r));
 assert.equal(p.node('content').hidden,false,'old logout completion cannot hide new verified content');assert.deepEqual(f.getResume(),current);assert.equal(p.node('status').textContent,status);
 p.click(p.node('reload'));await p.wait(()=>!p.node('reload').disabled);assert.equal(p.node('content').hidden,false,'new session remains admitted after late completion');
});

test('fresh sign-in starts in one local blank chat and repeated New chat writes nothing',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled();
 assert.equal(p.node('texts').children.length,1);
 assert.equal(p.row().dataset.localDraft,'true');
 assert.equal(p.row().querySelector('.reply-draft')!.value,'');
 p.click(p.node('create-text'));p.click(p.node('create-text'));
 assert.equal(p.node('texts').children.length,1);
 assert.equal(f.network.includes('/conversations/save'),false);assert.equal(f.network.includes('/chat'),false);
});

test('only a validated same-tab saved position survives reload; unsent text never leaves the page',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled();
 const editor=p.row().querySelector('.legacy-draft')!;editor.value='Persisted only through Save';
 p.click(p.row().querySelector('.save-text')!);await p.wait(()=>p.node('status').textContent==='Text saved.');
 const key='zeroos-personal-tab-chat-v1',hint=JSON.parse(f.tab.get(key)!);
 assert.deepEqual(Object.keys(hint).sort(),['id','kind','principal','sessionId','version']);assert.equal(hint.kind,'chat');assert.equal(hint.version,2);assert.equal(hint.sessionId,f.getResume()!.sessionId);
 const reload=()=>f.page();p.events.get('pagehide')!();const saved=await reload();
 assert.equal(saved.node('content').dataset.entryChat,hint.id);assert.equal(saved.row().dataset.localDraft,'false');
 f.tab.set(key,JSON.stringify({id:hint.id,principal:hint.principal,sessionId:hint.sessionId}));const legacy=await reload();assert.equal(legacy.node('content').dataset.entryChat,hint.id,'legacy ordinary hint remains compatible');
 saved.click(saved.node('create-text'));const draft=saved.row().querySelector('.reply-draft')!;draft.value='Unsent private text';draft.oninput!();
 assert.deepEqual(JSON.parse(f.tab.get(key)!),{...hint,id:null});assert.ok(!f.tab.get(key)!.includes('Unsent private text'));const before=f.network.length;saved.events.get('pagehide')!();const blank=await reload();
 assert.equal(blank.row().dataset.localDraft,'true');assert.equal(blank.row().querySelector('.reply-draft')!.value,'');assert.ok(!f.network.slice(before).some(x=>x.includes('login')||x.includes('save')||x==='/chat'));
 for(const damaged of [{...hint,principal:'another-person'},{...hint,sessionId:'s_aaaaaaaaaaaa'},{...hint,id:'missing-chat'},{...hint,draft:'unexpected storage content'}]){
  f.tab.set(key,JSON.stringify(damaged));const r=await reload();assert.equal(r.row().dataset.localDraft,'true');assert.equal(f.tab.size,0);
 }
 f.tab.set(key,JSON.stringify(hint));const newTab=await f.page('','navigate');assert.equal(newTab.row().dataset.localDraft,'true','a new tab ignores a copied opener preference');
 f.tab.set(key,JSON.stringify(hint));await newTab.signIn();assert.equal(newTab.row().dataset.localDraft,'true');assert.equal(f.tab.size,0,'a new login starts blank');
});

test('archived and deleted selections fall back to a fresh composer even if still present in the own workspace',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled();
 const editor=p.row().querySelector('.legacy-draft')!;editor.value='Saved row';
 p.click(p.row().querySelector('.save-text')!);await p.wait(()=>p.node('status').textContent==='Text saved.');
 const key='zeroos-personal-tab-chat-v1',savedHint=f.tab.get(key)!;
 const id=JSON.parse(savedHint).id;
 for(const action of ['archive','delete']){
  const {workspace}=await f.request('GET','/conversations?access=user');
  await f.request('POST','/conversations/'+action,{access:'user',conversationId:id,expectedRevision:workspace.revision});
  f.tab.set(key,savedHint);const reopened=await f.page();
  assert.equal(reopened.row().dataset.localDraft,'true');assert.equal(reopened.savedRow().dataset.state,action==='archive'?'archived':'deleted');
  assert.equal(f.tab.size,0);assert.notEqual(reopened.node('content').dataset.entryChat,id);
 }
});

test('first verified workspace stays concealed until browser resume storage settles',async t=>{
 let observed=false;const f=await personalPageFixture(t,undefined,{beforeRemember:async node=>{
  observed=true;assert.equal(node('content').hidden,true);assert.equal(node('texts').children.length,0);
 }});
 const p=await f.enrolled();assert.ok(observed);assert.ok(f.getResume(),'resume write completed before content was available');assert.equal(p.node('content').hidden,false);
});

test('reload during initial history hydration resumes the already verified session and retires the older delivery',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled();const original=f.getResume()!.sessionId;
 const gate=f.pauseNextResponse('/conversations?access=user');t.after(gate.release);
 p.click(p.node('login'));await gate.started;
 assert.notEqual(f.getResume()?.sessionId,original);assert.ok(f.getResume());assert.equal(p.node('content').hidden,true);
 p.events.get('pagehide')!();const count=f.network.filter(x=>x==='/login/finish').length;
 const newer=await f.page();assert.equal(newer.row().dataset.localDraft,'true');assert.equal(f.network.filter(x=>x==='/login/finish').length,count);
 gate.release();for(let i=0;i<10;i++)await new Promise<void>(resolve=>setImmediate(resolve));
 assert.equal(p.node('content').hidden,true);assert.equal(p.node('texts').children.length,0);
});

test('a delayed successful context for an older login does not erase the newer browser session locator',async t=>{
 const f=await personalPageFixture(t),used=await f.enrolled();
 used.click(used.node('logout'));await used.wait(()=>used.node('content').hidden&&!used.node('login').disabled&&f.getResume()===null);
 const a=await f.page(),b=await f.page();
 const pause=f.pauseNextResponse('/context');t.after(pause.release);
 a.click(a.node('login'));await pause.started;
 await b.signIn();const before=f.getResume();assert.ok(before);
 pause.release();
 await a.wait(()=>a.node('content').hidden&&!a.node('login').disabled);
 assert.equal(f.getResume()?.sessionId,before.sessionId,'late earlier verification must not replace or clear newer tab descriptor');
 const reload=await f.page();assert.equal(reload.node('content').hidden,false);
});

test('when the older verified writer publishes first, the newer login wins only after a fresh cookie-bound check',async t=>{
 const f=await personalPageFixture(t),used=await f.enrolled();
 used.click(used.node('logout'));await used.wait(()=>!used.node('login').disabled&&f.getResume()===null);
 const a=await f.page(),b=await f.page(),oldContext=f.pauseNextResponse('/context');t.after(oldContext.release);
 a.click(a.node('login'));await oldContext.started;
 const newContext=f.pauseNextResponse('/context');t.after(newContext.release);
 b.click(b.node('login'));await newContext.started;
 const oldPublication=f.pauseNextSessionPublication();t.after(oldPublication.release);
 oldContext.release();await oldPublication.started;const oldId=f.getResume()?.sessionId;assert.ok(oldId);
 const before=f.network.filter(x=>x==='/context').length;newContext.release();
 await b.wait(()=>!b.node('content').hidden&&!b.node('create-text').disabled);
 const newId=f.getResume()?.sessionId;assert.ok(newId);assert.notEqual(newId,oldId);
 assert.equal(f.network.filter(x=>x==='/context').length,before+1);
 oldPublication.release();await a.wait(()=>a.node('content').hidden&&!a.node('login').disabled);
 assert.equal(f.getResume()?.sessionId,newId);assert.equal((await f.page()).node('content').hidden,false);
});
test('a previously successful context delivered after another tab signs out reveals no history or selection',async t=>{
 const f=await personalPageFixture(t),used=await f.enrolled();
 used.click(used.node('logout'));await used.wait(()=>!used.node('login').disabled&&f.getResume()===null);
 const a=await f.page(),b=await f.page(),pause=f.pauseNextResponse('/context');t.after(pause.release);
 a.click(a.node('login'));await pause.started;
 await b.signIn();b.click(b.node('logout'));await b.wait(()=>!b.node('login').disabled&&f.getResume()===null);
 pause.release();await a.wait(()=>a.node('content').hidden&&!a.node('login').disabled);
 assert.equal(f.getResume(),null);assert.equal(f.tab.size,0);assert.equal((await f.page()).node('content').hidden,true);
});
