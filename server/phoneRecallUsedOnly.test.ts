// Code Reviewer N3 (REVIEW-SERVER-FIX-1120-434B331): the phone's Recall publication check compares only the passages the
// reply actually used (after the background filter), as the Mac does. A change to a found-but-unused passage no longer
// refuses the reply; a change to a used passage still does (RECALL_SOURCE_CHANGED). Real phone routes; fake model.
import test,{mock} from 'node:test';import assert from 'node:assert/strict';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {installedReplyProvider}=await import('./applicationIdentity.js');
const {publishedAccess,PORTLESS}=await import('./personalAccess.fixture.js');
const {loadPersonalAccess}=await import('./personalPreview.js');
type Fixture=Awaited<ReturnType<typeof privateListenerFixture>>;
type Msg={id:string;role:'user'|'assistant';content:string;createdAt:number};
type Seen={role:string;content:string}[];
const reply={ok:true as const,text:'NATURAL REPLY',model:'synthetic',runtime:'mlx-lm' as const,mode:'chat' as const,thinkingHidden:false,completionReason:'eos' as const};
const m=(id:string,role:Msg['role'],content:string,createdAt:number):Msg=>({id,role,content,createdAt});
async function workspace(f:Fixture){return (await f.request('GET','/conversations?access=user',{}, {},true)).value.data.workspace;}
async function setup(t:test.TestContext){
 const sk=await import('./sharedKnowledge.js'),real=sk.sharedKnowledgeDeps.retrieve;sk.sharedKnowledgeDeps.retrieve=async()=>({sources:[]});t.after(()=>{sk.sharedKnowledgeDeps.retrieve=real;});
 const seen:Seen[]=[];let during:undefined|(()=>Promise<void>);
 const p=await publishedAccess(t,PORTLESS,true),a=loadPersonalAccess(p.binding,p.release)!;assert.equal(a.kind,'access');
 const f=await privateListenerFixture(t,{},installedReplyProvider(p.binding,a,(async(messages:Seen)=>{seen.push(messages.map(x=>({role:x.role,content:x.content})));const d=during;during=undefined;await d?.();return reply;}) as never));
 await f.enroll();
 const chats:Msg[][]=[
  [m('u1','user','Remember: the orchidcanary bicycle is a blue Gazelle.',1),m('a1','assistant','Noted.',2)],
  [m('u2','user','hello there',3),m('a2','assistant','An orchidcanary bicycle chain wants oil every month.',4)],
 ];
 const ids:string[]=[];
 for(const [i] of chats.entries()){const w=await workspace(f);const r=await f.request('POST','/conversations/create',{version:1,operationId:'n3'+i,access:'user',expectedRevision:w.revision,experience:'zeroos',projectId:null},{},true);assert.equal(r.status,200,r.text);ids.push(r.value.data.conversationId);}
 return {f,seen,ids,chats,set:(fn:()=>Promise<void>)=>{during=fn;}};
}
async function save(f:Fixture,edit:(conversations:{id:string;messages:Msg[]}[])=>void,currentId?:string){
 const w=await workspace(f);edit(w.conversations);
 const saved=await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:currentId??w.currentId,expectedRevision:w.revision},{},true);assert.equal(saved.status,200,saved.text);
}
async function ask(s:Awaited<ReturnType<typeof setup>>,requestId:string){
 const w=await workspace(s.f);const r=await s.f.request('POST','/conversations/create',{version:1,operationId:requestId,access:'user',expectedRevision:w.revision,experience:'zeroos',projectId:null},{},true);
 const id=r.value.data.conversationId as string;
 await save(s.f,cs=>{cs.find(c=>c.id===id)!.messages=[m('question','user','What is the orchidcanary bicycle?',100)];},id);
 const res=await s.f.request('POST','/chat',{requestId,conversationId:id,userMessageId:'question'},{},true);assert.equal(res.status,200,res.text);return res.value.data;
}

test('N3: a change to a found but unused passage no longer refuses; a change to a used passage still does',async t=>{
 const s=await setup(t);
 await save(s.f,cs=>{for(const [i,id] of s.ids.entries())cs.find(c=>c.id===id)!.messages=s.chats[i];});
 // Precondition: the user's own fact is used; the other chat's assistant line is found but left out by the background filter.
 const first=await ask(s,'n3_first');assert.equal(first.status,'completed',JSON.stringify(first));
 assert.equal(s.seen[0][0].role,'system');assert.match(s.seen[0][0].content,/blue Gazelle/);assert.doesNotMatch(s.seen[0][0].content,/oil every month/);
 s.set(()=>save(s.f,cs=>{cs.find(c=>c.id===s.ids[1])!.messages[1].content='An orchidcanary bicycle chain wants wax every month.';}));
 const unused=await ask(s,'n3_unused');assert.equal(unused.status,'completed',JSON.stringify(unused));
 s.set(()=>save(s.f,cs=>{cs.find(c=>c.id===s.ids[0])!.messages[0].content='Remember: the orchidcanary bicycle is a red Gazelle.';}));
 const used=await ask(s,'n3_used');assert.notEqual(used.status,'completed',JSON.stringify(used));
});

test('installed Personal refuses a Knowledge answer revoked at canonical publication',async t=>{
 const s=await setup(t);
 const shared=await import('./sharedKnowledge.js');
 let checks=0, revokeAtCommit=false;
 shared.sharedKnowledgeDeps.retrieve=async()=>({
  sources:[{name:'private-provenance.txt',sourceId:'synthetic-source',excerpt:'shared only until revoked'}],
  verify:async()=>{ if(++checks===3 && revokeAtCommit) throw Error('Synthetic source revoked before save.'); },
 });
 const valid=await ask(s,'knowledge_still_current');
 assert.equal(valid.status,'completed',JSON.stringify(valid));
 assert.equal(valid.result?.sharedKnowledge,true);
 assert.equal(checks,3);
 checks=0;
 revokeAtCommit=true;
 const result=await ask(s,'knowledge_revoked_at_commit');
 assert.equal(checks,3);
 assert.equal(result.status,'interrupted');
 assert.doesNotMatch(JSON.stringify(result),/shared only until revoked|private-provenance|NATURAL REPLY/);
 assert.equal((await workspace(s.f)).conversations.find((row:{id:string})=>row.id===result.origin.conversationId)?.messages.length,1);
});
