/** Routine-safe: disposable privateListenerFixture root, synthetic DOM/storage/passkeys/native confirmation,
 * in-process transport and scripted provider only. No network, models, GUI, installed apps or Owner data. */
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {parsePrivateConnection} from '../shared/contracts/privateConnection.js';
import {invitationShareLink,comparisonCode} from '../shared/contracts/personalEnrollment.js';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {personalPageFixture}=await import('./personalPage.fixture.js');
const authority={mode:'stored-profile' as const,origin:'https://zeroos.home.arpa',rpId:'zeroos.home.arpa',host:'zeroos.home.arpa',port:443};

test('portless Mac host new-person and targeted invitations compose with compiled Personal approval, private history and reopen without replay',async t=>{
 let calls=0;
 const a=await personalPageFixture(t,async()=>({ok:true,text:'Synthetic answer '+(++calls)}),{authority,approvalWait:true}),f=a.f;
 // Bind the disposable config as a real stored portless profile before the first invitation pins it.
 const profile=parsePrivateConnection({version:1,origin:authority.origin,rpId:authority.rpId,bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects',certificate:{provider:'caddy-internal'},storeId:f.identity.snapshot()!.storeId},true);
 await fs.writeFile(path.join(f.binding.selection.configurationDirectory,'config.json'),JSON.stringify({dataRoot:f.root,layoutVersion:2,privateConnection:profile}));
 const b=await personalPageFixture(t,undefined,{listener:f,approvalWait:true});
 const rows=()=>f.identity.hostUsersView(f.admin,f.binding);
 const row=(id:string)=>rows().people.find(p=>p.id===id)!;
 const manage=(action:string,id:string,extra:Record<string,unknown>={})=>{const r=row(id);return f.identity.hostManage(f.admin,{action,targetId:id,accountRevision:r.accountRevision,remoteRevision:r.remoteRevision,...extra},f.binding);};
 const first=await f.identity.hostManage(f.admin,{action:'invite',displayName:'Synthetic Browser A'},f.binding);
 const second=await f.identity.hostManage(f.admin,{action:'invite',displayName:'Synthetic Browser B'},f.binding);
 assert.ok(first.targetId&&second.targetId);assert.notEqual(first.targetId,second.targetId);
 assert.equal(rows().origin,authority.origin);
 const begin=async(browser:typeof a,invite:NonNullable<typeof first.invitation>,id:string)=>{
  const url=new URL(invitationShareLink(invite.secret,rows().origin));assert.equal(url.origin,authority.origin);
  const page=await browser.page(url.hash);assert.equal(page.location.hash,'','fragment consumed before ceremony');
  page.click(page.node('enroll'));await page.wait(()=>page.node('readback').textContent.includes('Review by')&&!page.node('enroll').disabled);
  const pending=row(id).pending[0];assert.ok(pending);assert.equal(pending.status,'pending');
  assert.ok(page.node('readback').textContent.includes(comparisonCode(pending.readBack)));
  assert.equal(page.node('content').hidden,true);assert.equal(browser.getResume(),null);
  assert.equal(browser.network.some(n=>n.startsWith('/conversations')||n==='/projects'),false,'no private reads before approval');
  // Pending credential also refuses the actual login route, without disrupting the page's approval wait.
  const start=browser.requests.find(r=>r.url==='/enroll/begin')!.body as {browserKey:string};
  assert.equal((await f.request('POST','/login/begin',{credentialId:pending.id,browserKey:start.browserKey})).status,403);
  assert.equal(page.node('content').hidden,true);assert.equal(browser.getResume(),null);
  return {page,pending};
 };
 const continueApproved=async(page:Awaited<ReturnType<typeof a.page>>)=>{const check=page.node('approval').children.find(n=>n.id==='check-again')!;assert.ok(check,'actual compiled page approval wait is running');page.click(check);await page.wait(()=>!page.node('content').hidden&&!page.node('create-text').disabled);};
 const ap=await begin(a,first.invitation!,first.targetId),bp=await begin(b,second.invitation!,second.targetId);
 await assert.rejects(manage('approve',second.targetId,{credentialId:ap.pending.id,readBack:ap.pending.readBack}),/unavailable/,'wrong person cannot approve A');
 await assert.rejects(manage('approve',first.targetId,{credentialId:ap.pending.id,readBack:'0'.repeat(64)}),/unavailable/,'wrong comparison cannot approve A');
 assert.equal(row(first.targetId).pending[0].status,'pending');
 await manage('approve',first.targetId,{credentialId:ap.pending.id,readBack:ap.pending.readBack});
 await continueApproved(ap.page);assert.equal(bp.page.node('content').hidden,true);assert.equal(b.getResume(),null,'A approval cannot admit B');
 await manage('approve',second.targetId,{credentialId:bp.pending.id,readBack:bp.pending.readBack});await continueApproved(bp.page);
 const save=async(page:typeof ap.page,title:string,text:string)=>{
  page.node('project-name').value=title+' Project';page.click(page.node('create-project'));await page.wait(()=>page.node('projects').children.length===1&&!page.node('create-text').disabled);
  page.node('project-select').value=page.node('project-select').children[1].value;page.click(page.node('create-text'));await page.wait(()=>page.node('texts').children.length===1&&!page.node('create-text').disabled);
  const input=page.row().querySelector('.reply-draft')!;input.value=text;input.oninput?.();page.click(page.row().querySelector('.reply-send')!);await page.wait(()=>page.node('status').textContent==='Saved.');
 };
 await save(ap.page,'A','A PRIVATE QUESTION');await save(bp.page,'B','B PRIVATE QUESTION');assert.equal(calls,2);
 const aw=await a.request('GET','/conversations?access=user'),bw=await b.request('GET','/conversations?access=user');
 assert.match(JSON.stringify(aw),/A PRIVATE QUESTION/);assert.doesNotMatch(JSON.stringify(aw),/B PRIVATE QUESTION/);
 assert.match(JSON.stringify(bw),/B PRIVATE QUESTION/);assert.doesNotMatch(JSON.stringify(bw),/A PRIVATE QUESTION/);
 // A's signed request with B's cookie and an exact repeated A write are both refused.
 const other=[...b.requests].reverse().find(r=>r.url==='/conversations?access=user')!;
 await assert.rejects(a.request('GET','/conversations?access=user',undefined,{cookie:other.headers.cookie}),/Sign in again/,'fresh A proof cannot admit B cookie');
 assert.match(JSON.stringify(await a.request('GET','/conversations?access=user')),/A PRIVATE QUESTION/,'fresh A proof with A cookie still succeeds');
 const write=a.requests.find(r=>r.url==='/conversations/save')!;
 assert.equal((await f.request(write.method,write.url,write.body,write.headers)).status,401);
 const writes=a.network.filter(n=>['/chat','/conversations/create','/conversations/save','/projects/create'].includes(n)).length;
 ap.page.events.get('pagehide')!();const reopened=await a.page();assert.equal(reopened.node('content').hidden,false);
 assert.deepEqual(reopened.row().querySelectorAll('.message-body').map(n=>n.textContent),['A PRIVATE QUESTION','Synthetic answer 1']);
 assert.equal(reopened.node('projects').children.length,1);assert.doesNotMatch(reopened.node('content').all().map(n=>n.textContent).join(' '),/B PRIVATE QUESTION/);
 reopened.click(reopened.node('logout'));await reopened.wait(()=>reopened.node('status').textContent==='Signed out on this page.');
 // A stale browser-local hint can be bypassed only by an explicit new picker, still through real Identity and its account partition.
 a.seedCredentialHint('stale_hint');const signedOut=await a.page();assert.equal(signedOut.node('content').hidden,true);
 const beforeChooser=a.requests.length;signedOut.click(signedOut.node('login'));
 await signedOut.wait(()=>signedOut.node('status').textContent.includes('could not start passkey')&&!signedOut.node('choose-passkey').disabled);
 assert.equal(signedOut.node('content').hidden,true);assert.equal(signedOut.node('texts').children.length,0);
 assert.deepEqual(a.requests.slice(beforeChooser).map(r=>r.url),['/login/begin']);
 signedOut.click(signedOut.node('choose-passkey'));await signedOut.wait(()=>!signedOut.node('content').hidden&&!signedOut.node('create-text').disabled);
 const challenges=a.requests.slice(beforeChooser).filter(r=>r.url==='/login/begin').map(r=>r.body as {credentialId?:string});
 assert.equal(challenges.length,2);assert.equal(challenges[0].credentialId,'stale_hint');assert.equal(Object.hasOwn(challenges[1],'credentialId'),false);
 assert.doesNotMatch(signedOut.node('content').all().map(n=>n.textContent).join(' '),/B PRIVATE QUESTION/);
 assert.deepEqual(signedOut.savedRow().querySelectorAll('.message-body').map(n=>n.textContent),['A PRIVATE QUESTION','Synthetic answer 1']);
 assert.equal(a.network.filter(n=>['/chat','/conversations/create','/conversations/save','/projects/create'].includes(n)).length,writes);assert.equal(calls,2);
 // Mac Add device targets the existing person; a separate browser then sees only that person's history.
 const added=await manage('invite',first.targetId),c=await personalPageFixture(t,undefined,{listener:f,approvalWait:true});
 const cp=await begin(c,added.invitation!,first.targetId);assert.equal(rows().people.length,2);
 await manage('approve',first.targetId,{credentialId:cp.pending.id,readBack:cp.pending.readBack});await continueApproved(cp.page);
 assert.deepEqual(cp.page.savedRow().querySelectorAll('.message-body').map(n=>n.textContent),['A PRIVATE QUESTION','Synthetic answer 1']);assert.equal(calls,2);
});
