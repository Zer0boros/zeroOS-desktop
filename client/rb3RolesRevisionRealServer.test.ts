/** delta-rev (X review H-1, release blocker): the Mac board's real request bodies for set-super, set-power, set-feature and
 *  set-invite are sent through the REAL server code, not a stub. The board client (createUsersAccessClient) talks to the real
 *  Identity.hostManage / hostUsersView (the body server/routes/identity.ts HOST_USERS_ACCESS_ENDPOINT passes on unchanged;
 *  any refusal there is the route's 409), with a temp HOME and seeded people from server/registeredAdmission.fixture.ts.
 *  Fresh-auth Mac confirmations go through the real HostEntry decision path ('approve-fresh'), the same harness as
 *  server/rb3SuperRoles.test.ts and server/rb3CanInvite.test.ts (read only, not edited). /context is read through the real
 *  private handler as that person. Only the authenticator, the native Mac answer and the lifecycle owner are synthetic.
 *  Test-only file: nothing in personal/ or the phone bundle imports it (scripts/build-personal.mjs allow-list unchanged). */
import test from 'node:test';import assert from 'node:assert/strict';import {PassThrough} from 'node:stream';import {randomBytes} from 'node:crypto';import {readFileSync} from 'node:fs';
const {registeredAdmissionFixture}=await import('../server/registeredAdmission.fixture.js');
const {personRoles}=await import('../server/identity.js');
const {HostEntry}=await import('../server/hostEntry.js');
const {createUsersAccessClient,FEATURE_KEYS}=await import('../src/lib/zeroos/usersAccessClient.js');
type Fixture=Awaited<ReturnType<typeof registeredAdmissionFixture>>;
const tick=()=>new Promise(r=>setImmediate(r));
/** set-invite exists on the server from Helper1 rb3-r4 (e91d9ae) on; this branch's own server/ predates it. */
const SERVER_HAS_SET_INVITE=readFileSync(new URL('../server/identity.ts',import.meta.url),'utf8').includes("'set-invite'");

async function setup(t:test.TestContext,names=['Synthetic A']){
 const native={prompts:[] as string[],answers:[] as boolean[],sent:[] as Record<string,unknown>[]};
 const bound={storeId:'',epoch:0},host=new HostEntry({storeId:()=>bound.storeId,now:()=>Date.now(),epoch:()=>bound.epoch,onLoss:()=>{}}),pipe=new PassThrough();host.attach(pipe);
 const key=randomBytes(32).toString('base64url');pipe.write(JSON.stringify({v:1,key})+'\n');const headers={'x-zeroos-host-key':key};t.after(()=>host.close());
 // The Mac app's answer: a new local authentication ('approve-fresh'). HostEntry.respond decides freshness on the server.
 const confirmEffect=async(b:Parameters<NonNullable<InstanceType<typeof HostEntry>['confirmEffect']>>[0])=>{
  native.prompts.push(b.effect.target);bound.storeId=b.storeId;bound.epoch=b.epoch;const p=host.confirmEffect(b);await tick();
  const q=host.poll(headers) as {id:string;digest:string}|undefined;if(q)native.answers.push(host.respond(headers,{id:q.id,digest:q.digest,decision:'approve-fresh'}));
  return p;};
 const f:Fixture=await registeredAdmissionFixture(t,undefined,{nativeConfirmation:{confirm:async()=>({valid:()=>true}),confirmEffect}} as never,names);
 const person=f.client(f.accounts[0].id);await person.enroll();await person.login();
 // Enrollment approval also goes through confirmEffect on r4 (approve-fresh); start the record at the first Mac toggle.
 native.prompts.length=0;native.answers.length=0;native.sent.length=0;
 // The route's 409 text, with the server's own refusal kept as `cause` so a red run shows why ('Management unavailable.' =
 // the exact-key check refused the body; 'Management target changed.' = a stale revision).
 const notDone=(cause:unknown)=>new Error('Not done. Nothing changed. Refresh and try again; zeroOS on this Mac may ask you to unlock once.',{cause});
 // The host transport the board uses, wired to the real server methods instead of fetch. A refusal is the route's 409.
 const real={view:async()=>f.identity.hostUsersView(f.admin,f.binding),
  act:async(body:Record<string,unknown>)=>{native.sent.push(structuredClone(body));try{return await f.identity.hostManage(f.admin,body,f.binding);}catch(e){throw notDone(e);}}};
 const {DeviceRegistry,devicesView}=await import('../server/deviceDetails.js');
 const registry=new DeviceRegistry();
 const board=createUsersAccessClient(real as never,{loadActivity:async()=>({status:'ready',events:[]})} as never,()=>Date.now(),
  {devices:async()=>devicesView(f.identity.snapshot()!,registry,Date.now())});
 const id=f.accounts[0].id,me=async()=>(await board.load()).people.find(p=>p.id===id)!;
 // A role change bumps the person's revisions, which ends their current session (401 ZEROOS-IDENTITY-001); the phone then
 // signs in again and re-reads /context, as personal/main.ts does.
 const context=async()=>{let r=await person.request('GET','/context');
  if(r.status===401){assert.equal((r.value as {code?:unknown}).code,'ZEROOS-IDENTITY-001',r.text);await person.login();r=await person.request('GET','/context');}
  assert.equal(r.status,200,r.text);return (r.value as {data:unknown}).data as {capabilities:{super?:boolean;invite?:boolean};features:Record<string,boolean>;canPower:boolean};};
 return {f,native,board,id,me,context,person};
}
const keys=(b:Record<string,unknown>)=>Object.keys(b).sort();
const ROLE=['accountRevision','action','remoteRevision','rolesRevision','targetId'];

test('delta-rev H-1 (A 08:22): Super ON then Can invite ON from the Mac board, through the real server; /context then has super and invite',{skip:SERVER_HAS_SET_INVITE?false:'this branch\'s server/ has no set-invite yet (Helper1 rb3-r4 e91d9ae); run on r4 + delta-rev'},async t=>{
 const {native,board,id,me,context}=await setup(t);
 assert.deepEqual((await context()).capabilities,{super:false,invite:false});
 await board.setSuper(await me(),true);
 assert.deepEqual(native.prompts,[`${id}: grant super`]);assert.deepEqual(native.answers,[true],'approve-fresh resolved the fresh-auth prompt');
 assert.deepEqual(keys(native.sent.at(-1)!),[...ROLE,'super'].sort());
 await board.setInvite(await me(),true);
 assert.deepEqual(native.prompts,[`${id}: grant super`,`${id}: allow invite`]);assert.deepEqual(native.answers,[true,true]);
 assert.deepEqual(keys(native.sent.at(-1)!),[...ROLE,'canInvite'].sort());
 const c=await context();assert.equal(c.capabilities.super,true);assert.equal(c.capabilities.invite,true);
});

test('delta-rev H-1: every Mac toggle body (set-super, set-power, set-feature; set-invite where the server has it) is accepted by the real server, ON and OFF',async t=>{
 const {f,native,board,id,me,context}=await setup(t);
 const roles=()=>personRoles(f.identity.snapshot()!,id as never)!;
 await board.setSuper(await me(),true);assert.equal(roles().super,true);assert.equal((await context()).capabilities.super,true);
 await board.setPower(await me(),true);assert.equal(roles().canPower,true);assert.deepEqual(keys(native.sent.at(-1)!),[...ROLE,'canPower'].sort());assert.equal((await context()).canPower,true);
 await board.setPower(await me(),false);assert.equal(roles().canPower,false);
 const feature=FEATURE_KEYS.find(k=>roles().features[k]===false)!;assert.ok(feature,'a feature that is off by default');
 await board.setFeature(await me(),feature,true);assert.equal(roles().features[feature],true);assert.deepEqual(keys(native.sent.at(-1)!),[...ROLE,'feature','on'].sort());assert.equal((await context()).features[feature],true);
 await board.setFeature(await me(),feature,false);assert.equal(roles().features[feature],false);
 if(SERVER_HAS_SET_INVITE){
  await board.setInvite(await me(),true);assert.equal((await context()).capabilities.invite,true);
  await board.setInvite(await me(),false);assert.equal((await context()).capabilities.invite,false);
 }
 await board.setSuper(await me(),false);assert.equal(roles().super,false);
 assert.ok(native.prompts.length>=5,'each change was confirmed on this Mac');
});

test('Add device for an existing account shows the newly issued QR once and dispatches one invite during confirmation',async t=>{
 const {board,native,id}=await setup(t);
 const {UsersAccessBoardController}=await import('../src/lib/zeroos/usersAccessBoard.js');
 const {invitesTab}=await import('../src/components/zeroos/users-access/UsersAccessBoard.js');
 const {renderToStaticMarkup}=await import('react-dom/server');
 const c=new UsersAccessBoardController(board);await c.load();c.open(id);
 const inviteBodies=()=>native.sent.filter(b=>b.action==='invite');
 const first=c.addDevice();await c.addDevice();await first;
 assert.equal(inviteBodies().length,1);assert.equal(c.state.note?.tone,'ok');assert.equal(c.state.tab,'invites');
 const previous=c.madeInvite(c.state.shown)!;
 assert.equal(previous.personId,id);assert.match(renderToStaticMarkup(invitesTab(c.state,c)),/data-ua-new-invite/);
 c.tab('people');c.open(id);await c.addDevice();
 const next=c.madeInvite(c.state.shown)!;
 assert.equal(inviteBodies().length,2);assert.notEqual(next.id,previous.id);
 assert.equal(c.state.data!.invites.filter(i=>i.targetId===id).length,2);
 const html=renderToStaticMarkup(invitesTab(c.state,c));
 assert.ok(html.includes(next.code!));assert.ok(!html.includes(previous.code!));assert.equal(c.madeInvite(previous.id),null);
 c.dismissInvite();assert.doesNotMatch(renderToStaticMarkup(invitesTab(c.state,c)),/data-ua-new-invite/);
});

test('Mac Remove device keeps the account, sibling session and saved chat; foreign and stale targets cannot revoke',async t=>{
 const {f,person,board,id,native}=await setup(t,['Synthetic A','Synthetic B']);
 const second=f.client(f.accounts[0].id),toRemove=await second.enroll() as {id:string};await second.login();
 const foreign=f.client(f.accounts[1].id),other=await foreign.enroll() as {id:string};await foreign.login();
 const chat={id:'kept',title:'Synthetic kept chat',createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'m',role:'user',content:'kept',createdAt:1}]};
 const save=await person.request('POST','/conversations/save',{access:'user',conversations:[chat],currentId:chat.id,expectedRevision:0});assert.equal(save.status,200,save.text);
 const readChat=async()=>{
  const r=await person.request('GET','/conversations?access=user');assert.equal(r.status,200,r.text);
  return (r.value as {data:{workspace:{conversations:{messages:{content:string}[]}[]}}}).data.workspace;
 };
 const before=await readChat();
 const {UsersAccessBoardController}=await import('../src/lib/zeroos/usersAccessBoard.js');
 const c=new UsersAccessBoardController(board);await c.load();c.open(id);const selected=c.selected()!;
 const command={action:'revoke-device',targetId:id,accountRevision:selected.accountRevision,remoteRevision:selected.remoteRevision,credentialId:toRemove.id};
 const rev=f.identity.snapshot()!.revision;
 for(const wrong of [{credentialId:other.id},{credentialId:'unknown'},{remoteRevision:selected.remoteRevision-1}]){
  await assert.rejects(f.identity.hostManage(f.admin,{...command,...wrong},f.binding));assert.equal(f.identity.snapshot()!.revision,rev);
 }
 c.askRemoveDevice(toRemove.id);const first=c.confirm();await c.confirm();await first;
 assert.equal(c.state.note?.tone,'ok');assert.deepEqual(native.sent.filter(b=>b.action==='revoke-device'),[command]);
 const after=c.selected()!;assert.equal(after.id,id);assert.equal(after.status,'approved');assert.equal(after.accountRevision,selected.accountRevision);
 assert.deepEqual(after.devices.map(d=>d.id),selected.devices.filter(d=>d.id!==toRemove.id).map(d=>d.id));
 assert.equal((await second.request('GET','/context')).status,401);
 assert.equal((await foreign.request('GET','/context')).status,200);
 assert.deepEqual(await readChat(),before);
 assert.equal(before.conversations[0].messages[0].content,'kept');
 // The final credential can be removed deliberately. Cancel has no effect; recovery uses the existing person.
 const last=after.devices[0].id,originalPartition=f.accounts[0].partitionId;
 c.askRemoveDevice(last);const dialog=c.state.dialog;assert.ok(dialog?.kind==='confirm');
 assert.match(dialog.confirm.text,/last approved passkey/i);assert.match(dialog.confirm.text,/synced cop/i);assert.match(dialog.confirm.text,/Add device.*same person/i);
 c.close();assert.equal(native.sent.filter(b=>b.action==='revoke-device').length,1);assert.equal((await person.request('GET','/context')).status,200);
 c.askRemoveDevice(last);await c.confirm();assert.equal(c.state.note?.tone,'ok');
 assert.equal(c.selected()?.status,'approved');assert.equal(c.selected()?.approvedCredentials,0);
 assert.equal((await person.request('GET','/context')).status,401);
 assert.equal((await person.request('POST','/login/begin',{credentialId:last,browserKey:person.browserKey},false)).status,403);
 await c.addDevice();const invite=c.madeInvite(c.state.shown);assert.ok(invite?.code&&invite.personId===id);
 const replacement=f.client(f.accounts[0].id),start=await replacement.request('POST','/enroll/begin',{invitation:invite.code,browserKey:replacement.browserKey},false);
 assert.equal(start.status,200);const options=(start.value as {data:{id:string;userHandle:string;challenge:string}}).data;
 replacement.auth.userHandle=options.userHandle;
 const registration=await replacement.request('POST','/enroll/finish',{id:options.id,response:replacement.auth.registration(options.challenge)},false);
 assert.equal(registration.status,200);const pending=(registration.value as {data:{id:string;readBack:string}}).data;
 await c.load();c.review(pending.id);assert.equal(c.state.data?.requests.find(r=>r.id===pending.id)?.readBack,pending.readBack);c.match(true);await c.approve();
 assert.equal(c.state.note?.tone,'ok');assert.equal(c.selected()?.id,id);assert.equal(c.selected()?.approvedCredentials,1);
 const savedAccount=f.identity.snapshot()!.accounts.find(a=>a.id===id);assert.ok(savedAccount&&'partitionId' in savedAccount);assert.equal(savedAccount.partitionId,originalPartition);
 await replacement.login();const history=await replacement.request('GET','/conversations?access=user');assert.equal(history.status,200);
 assert.deepEqual((history.value as {data:{workspace:unknown}}).data.workspace,before);

});
