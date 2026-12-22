import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {codingWebsiteEntry} from '../shared/codingWebsiteEntry';
import {CodingFilePanel,CodingWebsiteCard,useCodingFilePanel} from '../src/zer0/filePanel/CodingFilePanel';
import {closePanelTab,exactPanelSource,fileTab,fileTabReadTarget,fileTarget,panelShortcut,targetStillCurrent} from '../src/zer0/filePanel/filePanelState';
import {SourceText,sourceTokens} from '../src/zer0/filePanel/SourceText';
import {BuildClient} from '../src/zer0/api/buildClient';
import {BuildController} from '../src/zer0/state/buildController';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {deferred,harness} from './phase2dUiHarness';
import type {BuildResultView} from '../shared/buildObservation';

const draftId='synthetic-draft',projectId='project-1',taskId='synthetic-task';
const path='app/index.html',style='app/style.css',conversationId='synthetic-file-panel-chat';
const html='<title>Counter &amp; Stopwatch</title>\n<script>document.title = "example"</script>\n';
const result:BuildResultView={version:1,taskId,revision:'r1',candidateDigest:'a'.repeat(64),directory:'/synthetic/Counter',
 state:'draft',files:[{path,change:'created'},{path:style,change:'updated'},{path:'app/old.html',change:'removed'}],
 website:{path,title:'Counter & Stopwatch'}};
const heading=conversationView(taskId,{projectId,bindingDigest:result.candidateDigest,
 draft:{conversationId,access:'user',id:draftId,revision:1,headId:taskId}});
const source={path,text:html,before:null,sha256:'0'.repeat(64)};

async function fixture(){
 const f=await conversationFixture();
 f.setTask(heading);
 f.setResult(taskId,result);
 await f.build.selectTask(taskId);
 await f.build.loadResult();
 return f;
}

test('the same project tabs survive hide/show and switching chats, with exact and bounded tab commands',async()=>{
 const f=await fixture();
 let selected:string|null=conversationId;
 const ui=harness(()=>useCodingFilePanel(selected,()=>{}));
 try{
  const state=f.build.getSnapshot();
  let view=ui.render();
  assert.equal(view.panel.visible,false);
  assert.equal(view.open(state,path),true);
  view=ui.render();
  assert.equal(view.open(state,style),true);
  view=ui.render();
  assert.equal(view.panel.tabs.length,2);
  assert.equal(view.open(state,'app/old.html'),false);
  assert.equal(view.open(state,path),true);
  view=ui.render();
  const first=view.panel.tabs[0].id;
  assert.equal(view.panel.selected,first);
  view.hide();
  view=ui.render();
  assert.equal(view.panel.visible,false);
  view.show();
  assert.equal(ui.render().panel.selected,first);
  selected='other-chat';
  view=ui.render();
  assert.deepEqual(view.panel.tabs,[]);
  assert.equal(view.open(state,path),false);
  selected=conversationId;
  view=ui.render();
  view.add('main');
  view=ui.render();
  assert.equal(view.panel.tabs.at(-1)?.kind,'new');
  view.open(state,path);
  view=ui.render();
  assert.equal(view.panel.tabs.some(tab=>tab.kind==='new'),false);
  view.toggleSplit();
  view=ui.render();
  assert.equal(view.split?.tabs[0]?.kind,'new');
  view.open(state,style);
  view=ui.render();
  assert.equal(view.panel.tabs.length,2);
  assert.equal(view.split?.tabs[0]?.kind,'code');
  view.toggleSplit();
  view=ui.render();
  assert.equal(view.split,null);
  assert.equal(view.panel.tabs.length,2);
  const after=closePanelTab(view.panel,first);
  assert.equal(after.tabs.length,1);
  assert.equal(after.selected,after.tabs[0].id);
  assert.equal(closePanelTab(after,after.selected!).selected,null);
  assert.equal(panelShortcut({key:'2',metaKey:true,shiftKey:false,ctrlKey:false,altKey:false,isComposing:false}),1);
  assert.equal(panelShortcut({key:'2',metaKey:true,shiftKey:false,ctrlKey:false,altKey:true,isComposing:false}),undefined);
 }finally{ui.restore();f.dispose();}
});

test('source and diff bytes are literal text; the website title is plain candidate metadata',()=>{
 assert.deepEqual(codingWebsiteEntry([{path,after:{text:'<!-- <title>Ignored</title> -->'+html}}]),result.website);
 assert.deepEqual(codingWebsiteEntry([{path:'index.html',after:{text:'<p>Untitled</p>'}}]),{path:'index.html',title:'index.html'});
 assert.equal(codingWebsiteEntry([{path,after:null}]),undefined);
 const long='x'.repeat(8000);
 const input='const value = 3; // retained '+long;
 assert.equal(sourceTokens('app/index.js',input).map(part=>part.text).join(''),input);
 const js=renderToStaticMarkup(<SourceText path="app/index.js" text={'const value = 3; // retained\n'+long}/>);
 assert.match(js,/data-syntax="keyword">const/);
 assert.match(js,/data-syntax="number">3/);
 assert.ok(js.includes(long),'the full long line is rendered');
 const markup=renderToStaticMarkup(<SourceText path={path} text={html}/>);
 assert.doesNotMatch(markup,/<script|<title>/);
 assert.match(markup,/&lt;script/);
 assert.equal((markup.match(/aria-hidden="true">[1-3]<\/span>/g)??[]).length,3);
});

test('website Open menu offers the external action and the panel retains Code tabs only',async()=>{
 const f=await fixture();
 const ui=harness(()=>useCodingFilePanel(conversationId,()=>{}));
 try{
  const state=f.build.getSnapshot(),target=fileTarget(state,path)!;
  let controller=ui.render();
  controller.open(state,path);
  controller=ui.render();
  const website=controller;
  ui.restore();
  const card=renderToStaticMarkup(<CodingWebsiteCard state={state} panel={website} build={f.build}/>);
  assert.match(card,/Counter &amp; Stopwatch - Website/);
  assert.match(card,/<summary>Open<\/summary>/);
  assert.match(card,/>Open in browser<\/button>/);
  assert.match(card,/Open a copy in TextEdit/);
  const markup=renderToStaticMarkup(<CodingFilePanel controller={website} id="files" conversationId={conversationId}
   build={f.build} buildState={state} shortcuts={false}/>);
  assert.match(markup,/Reading verified source/);
  assert.match(markup,/aria-keyshortcuts="Meta\+1"/);
  assert.doesNotMatch(markup,/aria-label="Back"|Ask for changes|Live preview|Local address/);
  assert.doesNotMatch(markup,/<iframe|<webview|srcdoc|(?:href|src|value)="https?:\/\//i);
  assert.equal(targetStillCurrent({...state,stale:true},target),false);
  assert.equal(targetStillCurrent({...state,task:{...heading,draft:{...heading.draft!,headId:'other'}}},target),false);
  assert.equal(exactPanelSource({...result,file:source},target),true);
  assert.equal(exactPanelSource({...result,revision:'old',file:source},target),false);
  assert.equal(fileTab(target).kind,'code');
 }finally{ui.restore();f.dispose();}
});

test('a Code tab opened on a draft keeps loading the same file when auto-Apply finishes',async()=>{
 const f=await fixture();
 const ui=harness(()=>useCodingFilePanel(conversationId,()=>{}));
 try{
  const draft=f.build.getSnapshot(),target=fileTarget(draft,path)!;
  const controller=ui.render();
  assert.equal(controller.open(draft,path),true);
  const opened=ui.render();
  ui.restore();
  f.setTask({...heading,status:'applying',active:true});
  await f.build.refresh();
  const applying=f.build.getSnapshot();
  assert.equal(applying.task?.status,'applying');
  const pending=renderToStaticMarkup(<CodingFilePanel controller={opened} id="files" conversationId={conversationId}
   build={f.build} buildState={applying} shortcuts={false}/>);
  assert.match(pending,/Reading verified source/);
  assert.equal(fileTabReadTarget(applying,target),undefined,'bytes stay hidden during Apply');
  f.setTask({...heading,status:'merged'});
  f.setResult(taskId,{...result,state:'applied',revision:'r2'});
  await f.build.refresh();
  await f.build.loadResult();
  const applied=f.build.getSnapshot();
  assert.equal(applied.result?.revision,'r2');
  const markup=renderToStaticMarkup(<CodingFilePanel controller={opened} id="files" conversationId={conversationId}
   build={f.build} buildState={applied} shortcuts={false}/>);
  assert.match(markup,/Reading verified source/);
  assert.doesNotMatch(markup,/This file version is unavailable/);
  assert.equal(targetStillCurrent(applied,target),false,'old action links remain fenced');
  const refreshed=fileTabReadTarget(applied,target)!;
  assert.deepEqual(refreshed,{...target,status:'merged',resultRevision:'r2'});
  assert.equal(exactPanelSource({...result,file:source},refreshed),false,'old draft bytes are rejected');
  const receipt=await f.build.readPanelSource(refreshed,new AbortController().signal);
  assert.equal(receipt.revision,'r2');
  assert.equal(receipt.file.path,path);
  assert.match(receipt.file.text,/verified bytes/);
  const unavailable=renderToStaticMarkup(<CodingFilePanel controller={opened} id="files" conversationId={conversationId}
   build={f.build} buildState={{...applied,stale:true}} shortcuts={false}/>);
  assert.match(unavailable,/This file version is unavailable/);
  assert.doesNotMatch(unavailable,/Open it again from the current result|verified bytes/);
  assert.match(unavailable,/Close this tab/);
  assert.equal(fileTabReadTarget({...applied,stale:true},target),undefined);
  assert.equal(fileTabReadTarget({...applied,task:{...applied.task!,draft:{...applied.task!.draft!,headId:'other'}}},target),undefined);
  assert.equal(fileTabReadTarget({...applied,result:{...applied.result!,candidateDigest:'b'.repeat(64)}},target),undefined);
  assert.equal(fileTabReadTarget({...applied,result:{...applied.result!,files:[{path,change:'removed'}]}},target),undefined);
 }finally{ui.restore();f.dispose();}
});

test('a delayed source read stays pinned to the current file, grant observation and exact result',async()=>{
 const f=await fixture();
 const reply=deferred<Response>(),entered=deferred<void>();
 let defer=false;
 const fetcher:typeof fetch=async(input,init)=>{
  const url=new URL(String(input));
  if(url.pathname==='/coding/build/result'&&url.searchParams.get('path')){
   assert.equal(url.searchParams.get('sourceDiff'),'1');
   if(defer){entered.resolve(undefined);return reply.promise;}
   return new Response(JSON.stringify({ok:true,data:{...result,file:source}}));
  }
  return f.fetcher(input,init);
 };
 const build=new BuildController(f.navigation,new BuildClient(fetcher),{set:()=>0 as never,clear:()=>{}});
 try{
  await build.selectTask(taskId);await build.loadResult();
  const target=fileTarget(build.getSnapshot(),path)!;
  const receipt=await build.readPanelSource(target,new AbortController().signal);
  assert.deepEqual(receipt.file,source);
  defer=true;
  const read=build.readPanelSource(target,new AbortController().signal);
  await entered.promise;
  await build.selectTask(null);
  reply.resolve(new Response(JSON.stringify({ok:true,data:{...result,file:source}})));
  await assert.rejects(read,/no longer matches/);
 }finally{build.dispose();f.dispose();}
});

test('a restored project explains a refused earlier file without exposing stale content',async()=>{
 const f=await fixture();
 try{
  const target=fileTarget(f.build.getSnapshot(),path)!;
  for(const reason of ['Applied output HEAD changed.','Applied output HEAD changed during inspection.']){
   f.setResult(taskId,reason);
   await assert.rejects(f.build.readPanelSource(target,new AbortController().signal),(err:unknown)=>{
    assert.ok(err instanceof Error);
    assert.match(err.message,/project.*changed/i);
    assert.match(err.message,/latest|current/i);
    assert.doesNotMatch(err.message,/HEAD|commit|git/i);
    return true;
   });
  }
  f.setResult(taskId,'Folder permission expired.');
  await assert.rejects(f.build.readPanelSource(target,new AbortController().signal),/Folder permission expired/);
  f.setResult(taskId,result);
  const restored=await f.build.readPanelSource(target,new AbortController().signal);
  assert.equal(restored.file.path,path);
 }finally{f.dispose();}
});
