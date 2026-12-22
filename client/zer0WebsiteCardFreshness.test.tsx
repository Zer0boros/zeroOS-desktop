import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {BuildResultView,BuildTaskView} from '../shared/buildObservation';
import {BuildClient} from '../src/zer0/api/buildClient';
import {TurnBuildActivity} from '../src/zer0/chat/ConversationWorkspace';
import {fileTarget} from '../src/zer0/filePanel/filePanelState';
import {BUILD_RESULT_LINK_STALE,BuildController} from '../src/zer0/state/buildController';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {deferred,settle} from './phase2dUiHarness';

const path='app/index.html',conversationId='synthetic-site',access='user';
const first={commit:'a'.repeat(40),parent:'0'.repeat(40),tree:'1'.repeat(40)};
const second={commit:'b'.repeat(40),parent:first.commit,tree:'2'.repeat(40)};
const turn=(id:string,patch:Partial<BuildTaskView>)=>conversationView(id,{
 draft:{id:'draft-'+id,revision:1,conversationId,access,headId:id},bindingDigest:'digest-'+id,...patch,
});
const page=(taskId:string):BuildResultView=>({version:1,taskId,revision:'version-'+taskId,
 candidateDigest:'digest-'+taskId,directory:'/synthetic/site',state:'applied',files:[{path,change:'updated'}],
 website:{path,title:'Counter'}});

async function fixture(){
 const f=await conversationFixture();
 const opens:string[]=[];
 const waiting=deferred<void>(),release=deferred<void>();
 let hold=false;
 const client=new BuildClient(async(input,init)=>{
  const url=new URL(String(input));
  if(hold&&url.pathname==='/coding/build/result'&&url.searchParams.get('id')==='original'){
   const reply=await f.fetcher(input,init);
   waiting.resolve();await release.promise;return reply;
  }
  if(url.pathname!=='/coding/build/open-source')return f.fetcher(input,init);
  const request=JSON.parse(String(init?.body));
  assert.equal(request.destination,'browser');
  opens.push(request.id);
  return Response.json({ok:true,data:{opened:true,taskId:request.id,revision:request.revision,path:request.path}});
 });
 const build=new BuildController(f.navigation,client);
 const card=(id:string)=>renderToStaticMarkup(<TurnBuildActivity
  reference={{version:1,requestId:'request-'+id,taskId:id,draftId:'draft-'+id,expectedDraftRevision:0,userTextSha256:'0'.repeat(64)}}
  conversationId={conversationId} access={access} latest={id==='edit'} build={build} state={build.getSnapshot()}
  filePanel={{open:()=>true,canOpen:()=>true}}/>);
 const edit=turn('edit',{status:'merged',savedVersion:second});
 const publish=async(task:BuildTaskView)=>{
  f.setTask(task);
  f.setWorkspace({...f.workspace(),revision:f.workspace().revision+1});
  await build.refresh();
 };
 f.setTask(turn('edit',{status:'review_ready'}));
 await build.selectTask('edit');
 for(const id of ['original','other']){
  f.setTask(turn(id,{status:'merged',projectId:id==='other'?'separate':'project-1',savedVersion:first}));
  f.setResult(id,page(id));
 }
 await build.loadHistory(['original','other']);
 for(const id of ['original','other'])await build.loadHistoricalResult(id);
 const earlier=(id:string)=>build.getSnapshot().history![id]!;
 return {f,build,opens,card,edit,publish,earlier,hold:()=>{hold=true;},waiting,release,dispose:()=>{build.dispose();f.dispose();}};
}

test('an edit then Go back one version never reoffers the earlier website as the current saved page',async()=>{
 const h=await fixture();
 try{
  const original=fileTarget(h.earlier('original'),path)!;
  assert.match(h.card('original'),/>Open in browser</);
  await h.build.openPanelSource(original,original.resultRevision!,'browser');
  await h.publish(h.edit);
  h.f.setResult('edit',page('edit'));
  await h.build.loadResult();
  assert.match(h.card('edit'),/>Open in browser</);
  const current=fileTarget(h.build.getSnapshot(),path)!;
  await h.build.openPanelSource(current,current.resultRevision!,'browser');
  await h.publish({...h.edit,undo:{state:'undone'}});
  await h.build.loadHistory(['original','other']);
  assert.doesNotMatch(h.card('original'),/>Open in browser</);
  assert.match(h.card('original'),/This page is from an earlier save/);
  assert.doesNotMatch(h.card('edit'),/>Open in browser</);
  await assert.rejects(h.build.openPanelSource(original,original.resultRevision!,'browser'),{message:BUILD_RESULT_LINK_STALE});
  assert.deepEqual(h.opens,['original','edit']);
 }finally{h.dispose();}
});

test('a historical page read begun before a save cannot reinstate its browser action afterward',async()=>{
 const h=await fixture();
 try{
  h.hold();
  const loading=h.build.loadHistoricalResult('original');
  await h.waiting.promise;
  await h.publish(h.edit);
  h.release.resolve();
  await loading;
  assert.doesNotMatch(h.card('original'),/>Open in browser</);
  assert.match(h.card('original'),/This page is from an earlier save/);
  assert.equal(h.earlier('original').result,null);
  assert.equal(h.earlier('original').resultLoading,false);
 }finally{h.release.resolve();h.dispose();}
});

test('a delayed source recovery after switching tasks cannot resurrect a website replaced during the read',async()=>{
 const h=await fixture();
 try{
  await h.build.selectTask('original',{access,conversationId,draftId:'draft-original'});
  await h.build.loadResult();
  await h.build.selectTask('edit',{access,conversationId,draftId:'draft-edit'});
  h.hold();
  await h.build.loadHistory(['original']);
  await h.waiting.promise;
  assert.equal(h.earlier('original').resultLoading,true);
  await h.publish(h.edit);
  h.release.resolve();
  await settle();
  assert.equal(h.earlier('original').resultLoading,false);
  assert.doesNotMatch(h.card('original'),/>Open in browser</);
  assert.match(h.card('original'),/This page is from an earlier save/);
 }finally{h.release.resolve();h.dispose();}
});

test('a pending edit leaves the current site available and a save leaves unrelated projects available',async()=>{
 const h=await fixture();
 try{
  assert.match(h.card('original'),/>Open in browser</);
  const other=fileTarget(h.earlier('other'),path)!;
  await h.publish(h.edit);
  assert.match(h.card('other'),/>Open in browser</);
  await h.build.openPanelSource(other,other.resultRevision!,'browser');
  assert.deepEqual(h.opens,['other']);
  assert.doesNotMatch(h.card('original'),/>Open in browser</);
 }finally{h.dispose();}
});

test('a fresh server read can verify the original commit again, but a refusal never exposes a stale link',async()=>{
 const h=await fixture();
 try{
  await h.publish(h.edit);
  h.f.setResult('original','Applied output HEAD changed.');
  await h.build.loadHistoricalResult('original');
  assert.doesNotMatch(h.card('original'),/>Open in browser</);
  assert.match(h.card('original'),/couldn’t verify the files/);
  // Simulate the server verifying the original commit again after an external Git change.
  h.f.setResult('original',page('original'));
  await h.build.loadHistoricalResult('original');
  await h.publish(h.edit);
  assert.match(h.card('original'),/>Open in browser</);
  const restored=fileTarget(h.earlier('original'),path)!;
  await h.build.openPanelSource(restored,restored.resultRevision!,'browser');
  assert.deepEqual(h.opens,['original']);
 }finally{h.dispose();}
});
