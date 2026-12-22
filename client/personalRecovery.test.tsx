/** Synthetic projection/page tests: disposable fixture data only; no live browser, owner services or models. */
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {PersonalLifecycleLabel, PersonalRecentlyDeleted} from '../personal/ui/personalRecovery';
import { PersonalInterface } from '../personal/ui/sharedPresentation';
import { elements, harness, words } from './phase2dUiHarness';

const now = 1_800_000_000_000;
const context = {principal:'person_'+'a'.repeat(32),sessionId:'s_abcdefghijkl',label:'Personal',displayName:'Synthetic',repliesAvailable:true,features:{chat:true,projects:true,library:false,memory:false,imagine:false}};
function row(id:string,state:'active'|'archived'|'deleted',patch:Record<string,unknown>={}) {
 const commands: Record<string,unknown> = {};
 const node = {isConnected:true,querySelector:(selector:string)=>commands[selector]??null,querySelectorAll:()=>[]};
 return {id,title:'Orion '+id,state,updatedAt:now,node,draft:{value:''},send:{disabled:false},stop:{hidden:true},messages:[{user:true,text:'Orion synthetic text',notes:[]}],...(state==='deleted'?{deletedAt:now-1_000,purgeAfter:now+6*86_400_000}:{}),...patch};
}
function view(rows:ReturnType<typeof row>[]) {
 let admitted=true;
 const idle={disabled:false},snapshot={scope:1,confirmed:true,context,status:'Signed in.',availability:'',rows,projects:[],create:idle,refresh:idle,logout:idle,projectSelect:{value:'',options:[]},projectName:{value:''},projectCreate:idle,management:null};
 const store={get:()=>snapshot,subscribe:()=>()=>{},sync(){},run:(_snapshot:unknown,_node:unknown,action:()=>void)=>{if(!admitted)return false;action();return true;},committed(){}};
 const ui=harness(()=>{
  const outer=PersonalInterface({store,client:{},onError(){}} as never);
  return (outer.type as (props:unknown)=>React.ReactNode)(outer.props);
 });
 return {...ui,revoke:()=>{admitted=false;}};
}
function button(tree:React.ReactNode,label:string){const found=elements(tree).find(item=>item.props.onClick&&words(item.props.children).trim()===label);assert.ok(found,'button '+label);return found;}
function shownRows(tree:React.ReactNode){return elements(tree).filter(item=>typeof item.type==='function'&&item.type.name==='PersonalChatRow').map(item=>(item.props as {row:{id:string}}).row.id);}

test('Personal Search has one query across active, archived and deleted chats; empty query has active recents',t=>{
 t.mock.method(Date,'now',()=>now);
 const ui=view([row('active','active'),row('archived','archived'),row('deleted','deleted')]);
 try {
  let tree=ui.render();button(tree,'Search chats').props.onClick?.();tree=ui.render();
  assert.equal(elements(tree).some(item=>item.props.onClick&&words(item.props.children).trim()==='Recently Deleted'),false,'Search must not have lifecycle tabs');
  const search=elements(tree).find(item=>item.type==='input'&&item.props['aria-label']==='Search chats');assert.ok(search);
  assert.deepEqual(shownRows(tree).filter(id=>id!=='active'),[]);
  (search.props as {onChange:(event:unknown)=>void}).onChange({target:{value:'Orion'}});tree=ui.render();
  const main=elements(tree).find(item=>item.type==='main')!;
  assert.deepEqual(shownRows(main).sort(),['active','archived','deleted']);
  const labels=elements(main).filter(item=>item.type===PersonalLifecycleLabel).map(item=>renderToStaticMarkup(item)).join(' ');
  assert.match(labels,/Active/);assert.match(labels,/Archived/);assert.match(labels,/Recently Deleted · 6 days left/);
 } finally {ui.restore();}
});

test('Personal Settings reaches Data & Storage recovery without Admin controls',()=>{
 const ui=view([row('deleted','deleted')]);
 try {
  let tree=ui.render();button(tree,'Settings').props.onClick?.();tree=ui.render();
  button(tree,'Data & Storage').props.onClick?.();tree=ui.render();
  assert.doesNotMatch(words(tree),/Review current Mac time|Permanently delete/);
  assert.ok(elements(tree).some(item=>typeof item.type==='function'&&item.type.name==='PersonalRecentlyDeleted'),'recovery is reachable');
 } finally {ui.restore();}
});

test('Personal recovery labels use canonical deadlines and retained expired rows remain deletion pending',t=>{
 t.mock.method(Date,'now',()=>now);
 assert.match(renderToStaticMarkup(<PersonalLifecycleLabel row={row('future','deleted',{purgeAfter:now+23*86_400_000})}/>),/text-muted[\s\S]*23 days left/);
 assert.match(renderToStaticMarkup(<PersonalLifecycleLabel row={row('soon','deleted',{purgeAfter:now+6*86_400_000})}/>),/text-warn[\s\S]*6 days left/);
 assert.match(renderToStaticMarkup(<PersonalLifecycleLabel row={row('expired','deleted',{purgeAfter:now-1})}/>),/text-fail[\s\S]*deletion pending/);
 assert.match(renderToStaticMarkup(<PersonalLifecycleLabel row={row('unknown','deleted',{purgeAfter:undefined})}/>),/Recovery deadline unavailable/);
});

test('Recently Deleted searches, sorts canonical timestamps, opens and restores only supplied deleted rows',()=>{
 const calls:string[]=[];
 const rows=[row('active','active'),row('archived','archived'),row('z','deleted',{purgeAfter:now+1,deletedAt:now-2}),row('a','deleted',{purgeAfter:now+2,deletedAt:now-1})];
 const props={rows,canRestore:(row:{id:string})=>row.id!=='z',onRestore:(row:{id:string})=>calls.push('restore:'+row.id),onOpen:(row:{id:string})=>calls.push('open:'+row.id),onRefresh:()=>calls.push('refresh'),refreshDisabled:false};
 const ui=harness(()=>PersonalRecentlyDeleted(props));
 const titles=(tree:React.ReactNode)=>elements(tree).filter(item=>item.type==='button').map(item=>words(item.props.children));
 try {
  let tree=ui.render();assert.deepEqual(titles(tree),['Orion z','Orion a']);
  assert.doesNotMatch(words(tree),/Orion active|Orion archived|Permanently delete|Review current Mac time|Projects/);
  const sort=elements(tree).find(item=>item.type==='select')!;
  const changeSort=(value:string)=>{(sort.props as {onChange:(event:unknown)=>void}).onChange({target:{value}});return ui.render();};
  for(const [value,expected] of [['latest',['Orion a','Orion z']],['name-asc',['Orion a','Orion z']],['name-desc',['Orion z','Orion a']],['recently-deleted',['Orion a','Orion z']],['oldest-deleted',['Orion z','Orion a']]] as const)assert.deepEqual(titles(changeSort(value)),expected,value);
  tree=changeSort('name-asc');
  button(tree,'Orion a').props.onClick?.();
  const restores=elements(tree).filter(item=>item.props.onClick&&words(item.props.children)==='Restore chat');
  assert.equal(restores[0].props.disabled,false);assert.equal(restores[1].props.disabled,true);
  restores[0].props.onClick?.();button(tree,'Refresh').props.onClick?.();
  assert.deepEqual(calls,['open:a','restore:a','refresh']);
  const search=elements(tree).find(item=>item.type==='input')!;
  (search.props as {onChange:(event:unknown)=>void}).onChange({target:{value:'Orion z'}});tree=ui.render();assert.deepEqual(titles(tree),['Orion z']);
  (search.props as {onChange:(event:unknown)=>void}).onChange({target:{value:'missing'}});assert.match(words(ui.render()),/No matching recoverable chats/);
 } finally {ui.restore();}
});

test('Personal Search restore delegates to the existing control and rejects a retired view action',()=>{
 let restored=0;
 const restore={disabled:false,isConnected:true,click:()=>{restored++;}};
 const node={isConnected:true,querySelector:(selector:string)=>selector==='.chat-restore'?restore:null,querySelectorAll:()=>[]};
 const ui=view([row('deleted','deleted',{node})]);
 try {
  let tree=ui.render();button(tree,'Search chats').props.onClick?.();tree=ui.render();
  const search=elements(tree).find(item=>item.type==='input'&&item.props['aria-label']==='Search chats')!;
  (search.props as {onChange:(event:unknown)=>void}).onChange({target:{value:'Orion'}});tree=ui.render();
  const action=button(tree,'Restore');action.props.onClick?.();assert.equal(restored,1);
  ui.revoke();action.props.onClick?.();assert.equal(restored,1,'retired view cannot reach the controller');
 } finally {ui.restore();}
});


test('compiled Personal page carries canonical deleted timestamps into the presentation projection',async t=>{
 const {personalPageFixture}=await import('../server/personalPage.fixture');
 const fixture=await personalPageFixture(t),page=await fixture.enrolled();
 page.click(page.node('create-text'));
 page.row().querySelector('.legacy-draft')!.value='Synthetic recovery metadata';
 page.click(page.row().querySelector('.save-text')!);
 await page.wait(()=>page.node('status').textContent==='Text saved.');
 const remove=page.row().querySelector('.chat-delete')!;remove.dataset.deleteConfirmed='true';page.click(remove);
 await page.wait(()=>page.node('status').textContent==='Chat moved to Recently Deleted.');
 const saved=(await fixture.request('GET','/conversations?access=user')).workspace.conversations[0];
 assert.equal(saved.state,'deleted');
 assert.ok(Number.isFinite(saved.deletedAt));assert.ok(Number.isFinite(saved.purgeAfter));
 assert.equal(page.row().dataset.deletedAt,String(saved.deletedAt));
 assert.equal(page.row().dataset.purgeAfter,String(saved.purgeAfter));
 assert.equal(fixture.network.includes('/chat'),false,'no generation required');
});
