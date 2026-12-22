import test from 'node:test';
import assert from 'node:assert/strict';
import type {FormEvent, ReactNode} from 'react';
import {MemoryCard,MemoryDetail,MemoryTextFields} from '../src/components/zeroos/presentation/Memory';
import {PageHeader} from '../src/components/zeroos/primitives';
import {LEGACY_PRIVATE_ORIGIN} from '../shared/contracts/privateConnection';
import {PERSONAL_MEMORY_LIMITS as limits} from '../shared/contracts/personalMemory';
import {clientForToolGrant, personalPlaces} from '../personal/ui/sharedPresentation';
import {PersonalMemory, readPersonalMemory} from '../personal/ui/personalMemory';
import {parseContext, deriveCapabilities} from '../personal/ui/capabilityView';
import {PersonalClient, PersonalRequestError} from './personalClient';
import {deferred, elements, harness, settle, words} from './phase2dUiHarness';

function expandedElements(node:ReactNode){return elements(node).flatMap(e=>[MemoryCard,MemoryDetail,MemoryTextFields].includes(e.type as typeof MemoryCard)?elements((e.type as (props:unknown)=>ReactNode)(e.props)):[e]);}
const id='3df865ee-3a93-4da8-aeeb-8ad5bbcf01fc';
const note={id,title:'Groceries',body:'Get oats',createdAt:10,updatedAt:11,status:'active' as const};
const features={chat:true,projects:true,library:true,memory:true,imagine:false,biovault:false};
const context={principal:'person_'+'a'.repeat(32),sessionId:'s_abcdefghijkl',label:'User',repliesAvailable:true,features};

test('only verified per-person feature availability and an exact nonnegative revision expose Memory',()=>{
  for(const [extra,expected] of [
    [{},false], [{availableFeatures:features},false], [{toolGrantRevision:1},false],
    [{availableFeatures:features,toolGrantRevision:0},true],[{availableFeatures:features,toolGrantRevision:'1'},false],
    [{availableFeatures:features,toolGrantRevision:1,features:{...features,memory:false}},false],
    [{availableFeatures:{...features,memory:false},toolGrantRevision:1},false],
    [{availableFeatures:features,toolGrantRevision:1},true]
  ] as const){
    const raw=parseContext({...context,...extra});assert.ok(raw.ok);
    const saved=parseContext(raw.context,'super');assert.ok(saved.ok);
    assert.equal(personalPlaces(saved.context).includes('memory'),expected);
    assert.equal(deriveCapabilities(saved.context).some(c=>c.id==='memory'),expected);
  }
  for(const raw of [{revision:0,memories:[note]}, {revision:2,memories:[note,note]},
    {revision:1,memories:[{...note,id:'foreign'}]}, {revision:1,memories:[{...note,body:'a'.repeat(limits.body+1)}]}])
    assert.throws(()=>readPersonalMemory(raw));
});

test('production client signs the revision captured when the tool opens, refuses malformed routes and gives scoped quota/conflict feedback',async()=>{
  const paths:string[]=[];let code='';
  const client=new PersonalClient(async(url,init)=>{
    const u=new URL(String(url));paths.push(u.pathname+u.search);
    assert.ok(new Headers(init?.headers).get('x-zeroos-proof'));
    return code?Response.json({ok:false,error:{code,message:'untrusted detail'}},{status:409}):Response.json({ok:true,data:{}});
  },LEGACY_PRIVATE_ORIGIN);
  await client.useBrowserKey(await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},false,['sign','verify']));
  client.acceptSession('s_abcdefghijkl');
  const old=clientForToolGrant(client,3),fresh=clientForToolGrant(client,7);
  await fresh.read('/memory'); await old.read('/memory');
  for(const action of ['create','update','archive'])await fresh.write('/memory/'+action,{});
  for(const path of ['/memory','/memory?grant=-1','/memory?grant=02','/memory?grant=2&owner=me','/memory?grant=2#extra','/memory/archive?grant=1'])await assert.rejects(client.read(path));
  await assert.rejects(client.call('/memory/create?grant=7',{}));
  assert.deepEqual(paths,['/memory?grant=7','/memory?grant=3','/memory/create?grant=7','/memory/update?grant=7','/memory/archive?grant=7']);
  for(const [path,error,copy] of [['/memory/create','PERSONAL_MEMORY_FULL',/256 notes/],['/memory/archive','PERSONAL_MEMORY_CHANGED',/Refresh Memory/],['/library/upload','PERSONAL_LIBRARY_FULL',/32 files/]] as const){
    code=error;await assert.rejects(fresh.write(path,{}),(e:unknown)=>e instanceof PersonalRequestError&&e.kind==='operation'&&copy.test(e.message));
  }
  assert.equal(client.signedIn,true);
});

test('Memory edits only the signed user’s returned record, archives it read-only and retires late results', async()=>{
  const writes:{path:string;data:unknown}[]=[];
  const late=deferred<unknown>();let editing=false, active=true;
  const client={
    read:async()=>({revision:1,memories:[note]}),
    write:async(path:string,data:unknown)=>{writes.push({path,data});if(editing)return late.promise;return {revision:2,memory:{...note,status:'archived'}};}
  };
  const panel=harness(()=>PersonalMemory({client,admitted:()=>active,onError:()=>assert.fail('No error expected')}));
  const control=(title:string)=>{
    const all=expandedElements(panel.render()),header=all.find(e=>e.type===PageHeader);
    return [...all,...elements((header?.props as {actions?:ReactNode})?.actions)].find(e=>typeof e.props.onClick==='function'&&words(e).trim()===title);
  };
  try{
    panel.render(); panel.flush();await settle();
    assert.ok(expandedElements(panel.render()).some(e=>words(e).includes('Get oats')));
    control('Archive memory')!.props.onClick!();await settle();
    assert.deepEqual(writes,[{path:'/memory/archive',data:{id,expectedRevision:1}}]);
    control('Archived')!.props.onClick!();
    assert.ok(expandedElements(panel.render()).some(e=>words(e).includes('Get oats')));assert.equal(control('Edit memory'),undefined);
    control('Add memory')!.props.onClick!(); editing=true;
    const change=(tag:string,value:string)=>{
      const el=expandedElements(panel.render()).find(e=>e.props['aria-label']===(tag==='input'?'Memory title':'Memory text'))!;
      (el.props as {onChange:(e:{currentTarget:{value:string}})=>void}).onChange({currentTarget:{value}});
    };
    change('input','Private note');change('textarea','Private body');
    const form=elements(panel.render()).find(e=>e.type==='form')!;
    (form.props as {onSubmit:(event:Pick<FormEvent,'preventDefault'>)=>void}).onSubmit({preventDefault(){}});
    assert.deepEqual(writes[1],{path:'/memory/create',data:{title:'Private note',body:'Private body',expectedRevision:2}});
    panel.unmount(); active=false;
    const before=panel.updates();late.resolve({revision:3,memory:{...note,title:'Private note',body:'Private body'}});await settle();
    assert.equal(panel.updates(),before);
  }finally{panel.restore();}
});


test('Personal Memory offers the existing Mac search and selectable detail workflow',async()=>{
 const panel=harness(()=>PersonalMemory({client:{read:async()=>({revision:1,memories:[note]}),write:async()=>assert.fail('No write expected')},admitted:()=>true,onError:()=>assert.fail()}));
 try {panel.render();panel.flush();await settle();const tree=panel.render();
  assert.ok(elements(tree).find(e=>e.props['aria-label']==='Search memory'),'search must be present');
  const header=elements(tree).find(e=>e.type===PageHeader)!;
  assert.match(words((header.props as {actions:ReactNode}).actions),/Add memory/);
 }finally{panel.restore();}
});


test('Memory search and detail selection do not mutate records and archived notes have no new authority',async()=>{
 const other={...note,id:'6c72de44-dc30-44c2-9027-c5b5cebb8836',title:'Travel',body:'Pack a map'};
 const archived={...note,id:'9c72de44-dc30-44c2-9027-c5b5cebb8836',title:'Old note',status:'archived' as const};
 const panel=harness(()=>PersonalMemory({client:{read:async()=>({revision:3,memories:[note,other,archived]}),write:async()=>assert.fail('Search/selection cannot write')},admitted:()=>true,onError:()=>assert.fail()}));
 try{panel.render();panel.flush();await settle();
  const cards=()=>elements(panel.render()).filter(e=>e.type===MemoryCard);
  assert.equal(cards().length,2);
  (cards()[1].props as unknown as {onSelect:()=>void}).onSelect();
  assert.equal((elements(panel.render()).find(e=>e.type===MemoryDetail)!.props as {title:string}).title,'Travel');
  const search=elements(panel.render()).find(e=>e.props['aria-label']==='Search memory')!;
  (search.props as unknown as {onChange:(e:unknown)=>void}).onChange({currentTarget:{value:'oats'}});
  assert.deepEqual(cards().map(e=>(e.props as {title:string}).title),['Groceries']);
  (search.props as unknown as {onChange:(e:unknown)=>void}).onChange({currentTarget:{value:''}});
  elements(panel.render()).find(e=>words(e)==='Archived'&&typeof e.props.onClick==='function')!.props.onClick!();
  (cards().find(e=>(e.props as {title:string}).title==='Old note')!.props as unknown as {onSelect:()=>void}).onSelect();
  const detail=elements(panel.render()).find(e=>e.type===MemoryDetail)!;
  assert.match(words(detail),/read-only/);assert.doesNotMatch(words(detail),/Edit memory|Archive memory|Reactivate|Delete permanently/);
 }finally{panel.restore();}
});

test('Memory retires the search text with content after a rejected read', async () => {
  let reads = 0;
  const panel = harness(() => PersonalMemory({
    client: {
      read: async () => {
        if (++reads === 2) throw new Error('Access could not be confirmed');
        return { revision: 1, memories: [note] };
      },
      write: async () => assert.fail('No mutation expected'),
    },
    admitted: () => true,
    onError: () => {},
  }));
  const refresh = () => {
    const header = elements(panel.render()).find(e => e.type === PageHeader)!;
    const actions = (header.props as { actions: ReactNode }).actions;
    elements(actions).find(e => words(e) === 'Refresh Memory')!.props.onClick!();
  };
  try {
    panel.render();
    panel.flush();
    await settle();
    const search = elements(panel.render()).find(e => e.props['aria-label'] === 'Search memory')!;
    (search.props as unknown as { onChange: (e: unknown) => void }).onChange({ currentTarget: { value: 'private search phrase' } });
    refresh();
    await settle();
    assert.equal(elements(panel.render()).find(e => e.props['aria-label'] === 'Search memory'), undefined);
    refresh();
    await settle();
    const next = elements(panel.render()).find(e => e.props['aria-label'] === 'Search memory')!;
    assert.equal((next.props as { value: string }).value, '');
  } finally {
    panel.restore();
  }
});
