import assert from 'node:assert/strict';
import test from 'node:test';
import {conversationFixture} from './fixtures/zer0ConversationFixture';
import {elements,harness,words} from './phase2dUiHarness';
import {ManagedFolderConsent,SeedControls} from '../src/zer0/chat/ConversationWorkspace';

test('lost exact-folder confirmation reconciles by GET without another grant or Build POST',async()=>{
 const f=await conversationFixture();try{
  f.navigation.setDraft('Hello');await f.chat.send();const id=f.chat.getSnapshot().selectedId!;
  f.workspace().conversations.find(c=>c.id===id)!.codingProjectRef={version:1,codingProjectId:'p'};
  f.setFolderApproval({version:1,conversationId:id,expectedRevision:f.workspace().revision,folder:{version:1,codingProjectId:'p',path:'/synthetic/area/exact',allowedRoots:['app'],areaId:'a',areaRevision:1,peRevision:2,head:'a'.repeat(40),identityDigest:'b'.repeat(64),authorized:false}},true);
  await f.chat.inspectFolderApproval();const card=ManagedFolderConsent({chat:f.chat,state:f.chat.getSnapshot()});assert.match(words(card),/\/synthetic\/area\/exact/);assert.match(words(card),/Allowed roots:\s+app/);
  const posts=f.calls.filter(c=>c.method==='POST').length;await f.chat.confirmFolderApproval();assert.equal(f.chat.getSnapshot().phase,'uncertain');assert.doesNotMatch(f.chat.getSnapshot().notice??'',/^Folder allowed/);
  await f.chat.refresh();await f.chat.inspectFolderApproval();assert.equal(f.chat.getSnapshot().folderApproval?.folder.authorized,true);assert.equal(f.chat.getSnapshot().phase,'idle');assert.match(words(ManagedFolderConsent({chat:f.chat,state:f.chat.getSnapshot()})),/currently allowed/);
  await f.chat.confirmFolderApproval();assert.equal(f.calls.filter(c=>c.method==='POST').length,posts+1);assert.equal(f.calls.filter(c=>c.path==='/conversations/coding-project/approval'&&c.method==='POST').length,1);
 }finally{f.dispose();}
});

test('restored capture UI names exclusions and exposes no adoption for unavailable locations',async()=>{
 const f=await conversationFixture();f.setRestoredCaptures({captureId:'capture',locations:[],failed:[],excluded:[{taskId:'failed-task',reason:'source-unavailable'}],unavailableLocations:[{codingProjectId:'missing-project',allocationKey:'a'.repeat(64),path:'/synthetic/absent',reason:'missing-location'}],areaExclusions:[{areaId:'area',path:'/synthetic/unregistered',reason:'unregistered-entry'}],external:['/synthetic/external']});
 const h=harness(()=>SeedControls({recovery:true,chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot()}));try{
  const button=elements(h.render()).find(e=>e.type==='button'&&words(e)==='Show restored work')!;assert.ok(button);button.props.onClick!();for(let i=0;i<20;i++)await new Promise(r=>setImmediate(r));
  const tree=h.render(),text=words(tree);for(const expected of ['Some files weren’t restored','They can’t be opened from here','missing-project','/synthetic/absent','missing-location','/synthetic/unregistered','unregistered-entry','failed-task','/synthetic/external'])assert.ok(text.includes(expected),expected);
  assert.equal(elements(tree).filter(e=>e.type==='button'&&words(e).startsWith('Open in a new chat')).length,0);
 }finally{h.restore();f.dispose();}
});

for(const action of ['send','cancel','newer-read'] as const)test('late folder inspection cannot overwrite '+action,async()=>{
 const f=await conversationFixture();let sending:Promise<void>|undefined;try{
  f.navigation.setDraft('Hello');await f.chat.send();const id=f.chat.getSnapshot().selectedId!;
  const view={version:1,conversationId:id,expectedRevision:f.workspace().revision,folder:{version:1,codingProjectId:'p',path:'/synthetic/exact',allowedRoots:['app'],areaId:'a',areaRevision:1,peRevision:2,head:'a'.repeat(40),identityDigest:'b'.repeat(64),authorized:false}};
  f.setFolderApproval(view);f.holdFolderRead();const reading=f.chat.inspectFolderApproval();
  if(action==='send'){f.navigation.setDraft('Second message');f.holdRead();sending=f.chat.send();assert.equal(f.chat.getSnapshot().phase,'saving');}
  else if(action==='cancel')f.chat.cancelFolderApproval();
  else{f.setFolderApproval({...view,folder:{...view.folder,authorized:true}});await f.chat.inspectFolderApproval();f.setFolderApproval(view);}
  f.releaseFolderRead();await reading;
  if(action==='send'){assert.equal(f.chat.getSnapshot().phase,'saving');assert.equal(f.chat.canSend(),false);assert.equal(f.chat.getSnapshot().folderApproval,null);}
  else if(action==='cancel')assert.equal(f.chat.getSnapshot().folderApproval,null);
  else assert.equal(f.chat.getSnapshot().folderApproval?.folder.authorized,true);
 }finally{f.releaseRead(structuredClone(f.workspace()));await sending;f.dispose();}
});
