// Item 13 (the lead's call (AppArchitect) 09:52 CET): canary on the REAL private (phone) path. Admin's Mac chats and
// another person's chats carry unique canary words; a signed-in phone person must never get them back from any route,
// Recall included, nor see them in its own model input. Actual guarded handler, Identity, verifier and canonical owners
// (registeredAdmission.fixture). Synthetic keys and text only.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// The Mac conversation store reads HOME at import time. Never seed a caller's workspace.
const previousHome=process.env.HOME;
const home=await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()),'zero-phone-canary-'));
process.env.HOME=home;
test.after(async()=>{
 if(previousHome===undefined)delete process.env.HOME;else process.env.HOME=previousHome;
 await fs.rm(home,{recursive:true,force:true});
});
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {registeredAdmissionFixture}=await import('./registeredAdmission.fixture.js');
const conversations=await import('./conversations.js');
const {withPersonalRecall}=await import('./chatRequests.js');

async function selectFixture(root:string){
 const dir=path.join(home,'.zeroos');
 await fs.mkdir(dir,{recursive:true,mode:0o700});
 await fs.writeFile(path.join(dir,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2}),{mode:0o600});
 for(const access of ['admin','user'] as const){
  assert.equal(await conversations.workspacePath(access),path.join(root,'conversations',access+'.json'));
 }
}

const ADMIN_CANARY='canaryadminqzx',ADMIN_USER_SET_CANARY='canarymacuserqzx',PERSON_B_CANARY='canarypersonbqzx';
const row=(id:string,text:string)=>({id,title:text,createdAt:1,updatedAt:1,experience:'zeroos',messages:[{id:'question',role:'user',content:text,createdAt:1}]});

test('a phone person never receives admin, Mac or another person\'s chats on any private route, Recall included',async t=>{
 const inputs:string[]=[];
 const f=await registeredAdmissionFixture(t,async(_signal,context)=>{inputs.push(JSON.stringify(context));return {ok:true,text:'fine',completionReason:'eos'};});
 await selectFixture(f.root);
 const [a,b]=f.accounts.map(acc=>f.client(acc.id));for(const c of [a,b]){await c.enroll();await c.login();}
 // The Mac's own sets (admin and the Mac user set) and person B's chat hold the canaries.
 await conversations.saveWorkspace('admin',[row('mac_admin',`Admin secret ${ADMIN_CANARY}`)],'mac_admin',0);
 await conversations.saveWorkspace('user',[row('mac_user',`Mac user ${ADMIN_USER_SET_CANARY}`)],'mac_user',0);
 assert.equal((await b.request('POST','/conversations/save',{access:'user',conversations:[row('same',`Person B ${PERSON_B_CANARY}`)],currentId:'same',expectedRevision:0})).status,200);
 // Control: the canaries really are stored and recallable on the Mac side, so a miss below is isolation, not absence.
 const macAdmin=await conversations.loadWorkspace('admin');assert.ok(JSON.stringify(macAdmin).includes(ADMIN_CANARY));
 assert.ok(JSON.stringify(await conversations.loadWorkspace('user')).includes(ADMIN_USER_SET_CANARY));
 const bOwn=JSON.stringify((await b.request('GET','/conversations?access=user')).value);
 assert.equal((await a.request('POST','/conversations/save',{access:'user',conversations:[row('same','Person A question')],currentId:'same',expectedRevision:0})).status,200);
 const seen:string[]=[];const statuses:Record<string,number>={};
 const probe=async(method:string,target:string,body:unknown={})=>{const r=await a.request(method,target,body);statuses[`${method} ${target}`]=r.status;seen.push(r.text);return r;};
 for(const target of ['/conversations','/conversations?access=user','/conversations?access=admin','/conversations?access=advanced',
  `/conversations/recall/search?q=${ADMIN_CANARY}`,'/conversations/recall/status','/conversations/recall/fetch?id=mac_admin','/recall',`/recall?q=${ADMIN_CANARY}`,
  '/memory','/history','/projects','/chat/requests?requestId=same_request'])await probe('GET',target);
 for(const [target,body] of [['/conversations/recall/search',{query:ADMIN_CANARY,access:'admin'}],['/conversations/recall/fetch',{id:'mac_admin'}],['/conversations/recall/rebuild',{}],
  ['/conversations/save',{access:'admin',conversations:[],currentId:null,expectedRevision:0}]] as const)await probe('POST',target,body);
 const chat=await probe('POST','/chat',{requestId:'same_request',conversationId:'same',userMessageId:'question'});assert.equal(chat.status,200,chat.text);
 for(const canary of [ADMIN_CANARY,ADMIN_USER_SET_CANARY,PERSON_B_CANARY]){
  assert.ok(!seen.some(text=>text.includes(canary)),`${canary} leaked to a phone person`);
  assert.ok(!inputs.some(text=>text.includes(canary)),`${canary} reached the phone person's model input`);
 }
 for(const [route,status] of Object.entries(statuses))if(/recall|admin|advanced|memory/.test(route))assert.ok(status===403||status===404,`${route} -> ${status}`);
 assert.ok(inputs.some(text=>text.includes('Person A question')),'control: the phone chat did run on A\'s own chat');
 assert.ok(bOwn.includes(PERSON_B_CANARY),'control: B sees its own chat');
});
test('phone normal Chat automatically retrieves only its own historical evidence and refuses changed evidence at publication',async t=>{
 let change:undefined|(()=>Promise<void>);const inputs:string[]=[];
 const f=await registeredAdmissionFixture(t,async(_signal,context)=>{inputs.push(JSON.stringify(withPersonalRecall(context,context.personalMessages!)));await change?.();return {ok:true,text:'synthetic answer',completionReason:'eos'};});
 await selectFixture(f.root);
 const a=f.client(f.accounts[0].id);await a.enroll();await a.login();
 const history=row('history','orchidcanary budget is forty two'),question=row('question','orchidcanary budget');
 assert.equal((await a.request('POST','/conversations/save',{access:'user',conversations:[history,question],currentId:'question',expectedRevision:0})).status,200);
 const reply=await a.request('POST','/chat',{requestId:'own-recall',conversationId:'question',userMessageId:'question'});assert.equal(reply.value.data.status,'completed',reply.text);
 assert.match(inputs[0],/orchidcanary budget is forty two/);assert.match(inputs[0],/CONVERSATION_RECALL/);
 const current=(await a.request('GET','/conversations?access=user')).value.data.workspace;const next=row('question2','orchidcanary budget');
 assert.equal((await a.request('POST','/conversations/save',{access:'user',conversations:[...current.conversations,next],currentId:'question2',expectedRevision:current.revision})).status,200);
 change=async()=>{change=undefined;const current=(await a.request('GET','/conversations?access=user')).value.data.workspace;current.conversations.find((c:any)=>c.id==='history').messages[0].content='changed private historical evidence';assert.equal((await a.request('POST','/conversations/save',{access:'user',conversations:current.conversations,currentId:current.currentId,expectedRevision:current.revision})).status,200);};
 const changed=await a.request('POST','/chat',{requestId:'changed-recall',conversationId:'question2',userMessageId:'question'});assert.notEqual(changed.value.data.status,'completed',changed.text);assert.doesNotMatch(changed.text,/synthetic answer/);
});
