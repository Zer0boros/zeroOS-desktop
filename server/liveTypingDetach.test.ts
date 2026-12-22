// live-typing-1: the preview survives the listener's 640 s body-less close (S-3 detach): a poll of the same request
// shows the full typed text, it keeps growing, and a Stop after the close keeps the typed text. Fake provider only.
import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>true,beginAIRequest:()=>true,endAIRequest:()=>{}}});
const {privateListenerFixture}=await import('./privateListener.fixture.js');
const {PERSONAL_REPLY_LIMITS}=await import('../shared/contracts/personalReply.js');
type Sink=import('../shared/contracts/publicPreview.js').PreviewSink;

test('a detached run (after the 640 s close) shows its typed text on poll, keeps typing, and Stop keeps the text',async t=>{
 let sink!:Sink,entered!:()=>void,finish!:(v:{ok:boolean;text:string;cancelled?:boolean})=>void;const ready=new Promise<void>(r=>entered=r);
 const f=await privateListenerFixture(t,{},async(signal,context)=>{sink=context.publicPreview!;entered();return new Promise(x=>{finish=x;signal.addEventListener('abort',()=>x({ok:false,text:'',cancelled:true}),{once:true});});});
 await f.enroll();const created=await f.request('POST','/conversations/create',{version:1,operationId:'lt',access:'user',expectedRevision:0,experience:'zeroos',projectId:null},{},true);assert.equal(created.status,200,created.text);
 const id=created.value.data.conversationId,w=(await f.request('GET','/conversations?access=user',{},{},true)).value.data.workspace;w.conversations[0].messages=[{id:'question',role:'user',content:'ONLY PERSONAL',createdAt:1}];
 assert.equal((await f.request('POST','/conversations/save',{access:'user',conversations:w.conversations,currentId:id,expectedRevision:1},{},true)).status,200);
 t.after(()=>finish?.({ok:false,text:''}));
 const poll=async()=>(await f.request('GET','/chat/requests?requestId=lt_detached',{},{},true)).value.data;
 const saved=async()=>JSON.parse(await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8')).conversations[0].messages;
 t.mock.timers.enable({apis:['setTimeout']});
 const work=f.request('POST','/chat',{requestId:'lt_detached',conversationId:id,userMessageId:'question'},{},true);await ready;
 sink({sequence:1,text:'Typed before the close'});
 t.mock.timers.tick(PERSONAL_REPLY_LIMITS.httpMs);t.mock.timers.reset();
 assert.equal(f.getResponse()!.destroyed,true,'the 640 s deadline closed HTTP');
 const after=await poll();assert.equal(after.status,'running');assert.equal(after.preview,'Typed before the close','a rejoin replays the full typed text');
 sink({sequence:2,text:'Typed before the close, and after it'});
 let d;for(let i=0;i<300;i++){d=await poll();if(d.preview==='Typed before the close, and after it')break;await new Promise(r=>setTimeout(r,10));}
 assert.equal(d.preview,'Typed before the close, and after it','the detached run keeps typing');
 assert.equal((await f.request('POST','/chat/cancel',{requestId:'lt_detached'},{},true)).status,200);
 assert.equal((await work).status,0,'the closed response is sent nothing');
 for(let i=0;i<300;i++){d=await poll();if(d.status!=='running')break;await new Promise(r=>setTimeout(r,10));}
 assert.equal(d.status,'cancelled');assert.equal(d.assistant.content,'Typed before the close, and after it');assert.equal(d.assistant.endedEarly,'stopped');assert.equal('preview' in d,false);
 const messages=await saved();assert.equal(messages.length,2);
 // R-1 (Owner 19:37 CET): on disk the kept reply has only the keys builds 69182/69181 accept; the marker is the id suffix.
 assert.deepEqual(Object.keys(messages[1]).sort(),['content','createdAt','id','role']);assert.match(messages[1].id,/^reply_[0-9a-f]{64}_stopped$/);assert.equal(messages[1].id,d.assistant.id);
});
