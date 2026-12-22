import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile,readdir} from 'node:fs/promises';
import path from 'node:path';
import {parseStoredWorkspace,type ConversationViewWorkspace as ConversationWorkspace} from '../server/conversations';
import {CONVERSATION_SCHEMA_VERSIONS,isConversationSchemaVersion,type ConversationSchemaVersion} from '../shared/contracts/conversationSchema';
import type {WorkspacePayload} from '../src/lib/zeroos/conversationDurability';
import {conversationFixture} from './fixtures/zer0ConversationFixture';

// Compile-time: the server's written version union, the client payload union and the shared list are identical.
type Same<A,B>=(<T>()=>T extends A?1:2) extends (<T>()=>T extends B?1:2)?true:false;
const serverMatches:Same<ConversationWorkspace['schemaVersion'],ConversationSchemaVersion>=true;
const clientMatches:Same<WorkspacePayload['schemaVersion'],ConversationSchemaVersion>=true;
const repo=path.resolve(import.meta.dirname,'..');
const empty=(schemaVersion:unknown)=>({schemaVersion,access:'user',revision:0,currentId:'',conversations:[],savedAt:1});
const serverAccepts=(v:unknown)=>{try{parseStoredWorkspace('user',empty(v));return true;}catch{return false;}};

test('contract: the client list is exactly what the server stored-workspace reader accepts',()=>{
 assert.ok(serverMatches&&clientMatches);
 const probes:unknown[]=[...Array.from({length:33},(_,i)=>i),-1,1.5,'7',null,undefined];
 assert.deepEqual(probes.filter(serverAccepts),[...CONVERSATION_SCHEMA_VERSIONS]);
 for(const v of probes)assert.equal(isConversationSchemaVersion(v),serverAccepts(v),String(v));
});

test('contract: every version the server writes for a feature is accepted by the client (v7 = completionReason)',()=>{
 const message={id:'a1',role:'assistant',content:'Hello',createdAt:2};
 const features:Record<string,object>={plain:{},completion:{completionReason:'eos'},length:{completionReason:'length'}};
 for(const [name,extra] of Object.entries(features)){
  const conversations=[{id:'c1',title:'T',createdAt:1,updatedAt:2,messages:[{id:'u1',role:'user',content:'Hi',createdAt:1},{...message,...extra}]}];
  // The lowest accepted version is the one the server writes for this content.
  const written=Array.from({length:33},(_,v)=>v).find(v=>{try{parseStoredWorkspace('user',{...empty(v),conversations});return true;}catch{return false;}});
  assert.ok(written!==undefined&&isConversationSchemaVersion(written),name+' -> '+written);
  if(name!=='plain')assert.equal(written,7,name);
  const stored=parseStoredWorkspace('user',{...empty(7),revision:4,conversations});
  assert.equal(stored.schemaVersion,7);
  if(name!=='plain')assert.equal(stored.conversations[0].messages[1].completionReason,(extra as {completionReason:string}).completionReason);
 }
});

async function sources(dir:string):Promise<string[]>{
 const out:string[]=[];let entries;try{entries=await readdir(path.join(repo,dir),{withFileTypes:true});}catch{return out;}
 for(const e of entries){const rel=path.join(dir,e.name);
  if(e.isDirectory()){if(!['node_modules','build','.build','dist','tests'].includes(e.name))out.push(...await sources(rel));}
  else if(/\.(ts|tsx|swift|mjs|js)$/.test(e.name)&&!/\.test\./.test(e.name))out.push(rel);}
 return out;
}
test('contract: no client reader hard-codes a conversation schemaVersion list',async()=>{
 const files=(await Promise.all(['src/zer0','src/lib/zeroos','shared','native'].map(sources))).flat();
 assert.ok(files.length>20,'scan found the client sources');
 const offenders:string[]=[];
 for(const file of files){
  const text=await readFile(path.join(repo,file),'utf8');
  text.split('\n').forEach((line,i)=>{
   // A literal run like [1,2,3,4,5,6] or a `schemaVersion !== N && ... !== M` chain.
   if(/\[\s*1\s*,\s*2\s*,\s*3\s*,\s*4\s*,\s*5\b/.test(line)&&!file.endsWith('conversationSchema.ts'))offenders.push(file+':'+(i+1));
   if(/schemaVersion\s*!==?\s*\d[^\n]*schemaVersion\s*!==?\s*\d[^\n]*schemaVersion\s*!==?\s*\d/.test(line))offenders.push(file+':'+(i+1));
  });
 }
 assert.deepEqual(offenders,[]);
 const controller=await readFile(path.join(repo,'src/zer0/state/conversationController.ts'),'utf8');
 assert.match(controller,/isConversationSchemaVersion\(workspace\.schemaVersion\)/);
});

const history=(schemaVersion:ConversationSchemaVersion,experience:'zer0'|'zeroos'):WorkspacePayload=>({schemaVersion,access:'user',revision:3,currentId:'c7',savedAt:1,conversations:[{id:'c7',title:'Earlier',createdAt:1,updatedAt:2,experience,messages:[
 {id:'u1',role:'user',content:'Hi',createdAt:1},
 {id:'a1',role:'assistant',content:'Hello',createdAt:2,...(schemaVersion===7?{completionReason:'eos' as const}:{})}]}]});

test('ZER0 adopts every server-writable history version, including 7',async t=>{
 for(const v of CONVERSATION_SCHEMA_VERSIONS){
  const f=await conversationFixture();t.after(f.dispose);f.setWorkspace(history(v,'zer0'));
  await f.chat.refresh();
  const s=f.chat.getSnapshot();
  assert.equal(s.workspace?.schemaVersion,v,'v'+v);assert.equal(s.workspace?.conversations.length,1);
  assert.doesNotMatch(String(s.error??''),/Unsupported conversation history/,'v'+v);
 }
 // Unknown future versions still refuse rather than guess.
 const f=await conversationFixture();t.after(f.dispose);f.setWorkspace({...history(7,'zer0'),schemaVersion:8 as never});
 await f.chat.refresh();
 const s8=f.chat.getSnapshot();
 assert.notEqual(s8.workspace?.schemaVersion,8);
 assert.match(String(s8.error??''),/Unsupported conversation history/,'v8 is refused out loud');
 assert.ok(!s8.workspace?.conversations.some(c=>c.id==='c7'),'v8 chats are not adopted');
 // Nothing from a v8 history is ever written back.
 f.navigation.setDraft('Still there?');await f.chat.send().catch(()=>undefined);
 for(const c of f.calls.filter(c=>c.path==='/conversations/save')){
  assert.notEqual(c.body.schemaVersion,8);
  assert.ok(!(c.body.conversations as WorkspacePayload['conversations']).some(x=>x.id==='c7'),'v8 chat not sent back');
 }
});

for(const experience of ['zer0','zeroos'] as const){
 test(`ZER0 sends on a v7 history (${experience} chat): one save with expectedRevision, completion kept, routed`,async t=>{
  const f=await conversationFixture();t.after(f.dispose);f.setWorkspace(history(7,experience));
  const chat=f.chat;if(experience==='zeroos')chat.setExperience('zeroos');
  await chat.refresh();await chat.select('c7');assert.equal(chat.getSnapshot().selectedId,'c7');
  f.navigation.setDraft('What is a counter?');await chat.send();
  assert.equal(chat.getSnapshot().error??null,null);
  const save=f.calls.find(c=>c.path==='/conversations/save')!;assert.ok(save,'save sent');
  assert.equal(save.body.expectedRevision,3);
  const sent=(save.body.conversations as WorkspacePayload['conversations']).find(c=>c.id==='c7')!;
  assert.equal(sent.messages.find(m=>m.id==='a1')?.completionReason,'eos','v7 field is not stripped');
  assert.ok(sent.messages.some(m=>m.role==='user'&&m.content==='What is a counter?'),'new user turn saved');
  assert.ok(f.calls.some(c=>c.path==='/conversations/route'),'turn routed');
  // What ZER0 sends back is accepted by the real server reader as v7.
  assert.equal(parseStoredWorkspace('user',{...empty(7),revision:4,currentId:'c7',conversations:save.body.conversations}).schemaVersion,7);
 });
}
