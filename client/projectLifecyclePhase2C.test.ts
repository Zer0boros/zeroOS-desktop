import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button } from '../src/components/ui/button.tsx';
import { conversationEffectivelyActive } from '../src/lib/zeroos/conversationLifecycle.ts';
import { deleteProject, restoreDeletedProject, reviewProjectDelete } from '../src/lib/zeroos/projectsApi.ts';
import { requiresJsonContentType } from '../server/requestGuard.ts';

const storage = {getItem:()=>null,setItem:()=>{},removeItem:()=>{}};
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage});
Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:storage,sessionStorage:storage,addEventListener:()=>{}}});
const [{useZeroOS},{ProjectsView,SettingsView,projectArchiveLists}] = await Promise.all([
  import('../src/lib/zeroos/store/index.ts'),import('../src/components/zeroos/workspace.tsx'),
]);

const active = {id:'active',name:'Active',note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0,state:'active' as const};
const archived = {...active,id:'archived',name:'Archived',state:'archived' as const,archivedAt:2};
const deleted = {...active,id:'deleted',name:'Deleted',state:'deleted' as const,deletedAt:100,purgeAfter:100+30*24*60*60*1000,
  beforeDeleteState:'active' as const,deletionReceipt:{members:[{access:'user' as const,id:'c',disposition:'pending' as const}]}};
const chat = {id:'c',title:'Deleted chat',createdAt:1,updatedAt:2,state:'deleted' as const,
  deletedAt:100,purgeAfter:100+30*24*60*60*1000,beforeDeleteState:'active' as const,
  messages:[{id:'m',role:'user' as const,content:'synthetic',createdAt:1}]};

test('Active and Archived views exclude deleted Projects; recovery routes through Settings',()=>{
  const lists=projectArchiveLists([active,archived,deleted]);
  assert.deepEqual(lists.active.map(p=>p.id),['active']);
  assert.deepEqual(lists.archived.map(p=>p.id),['archived']);
  assert.deepEqual(lists.deleted.map(p=>p.id),['deleted']);
  useZeroOS.setState({projects:[active,archived,deleted],access:'user',conversations:[chat],currentId:'c',
    workspaces:{user:{conversations:[chat],currentId:'c'},advanced:{conversations:[],currentId:''},admin:{conversations:[],currentId:''}}});
  assert.doesNotMatch(renderToStaticMarkup(createElement(ProjectsView)),/Recently Deleted/);
  useZeroOS.getState().openProjectFromLibrary('deleted');
  assert.equal(useZeroOS.getState().nav,'settings');
  assert.equal(useZeroOS.getState().projectNavigationTarget?.id,'deleted');
  assert.match(renderToStaticMarkup(createElement(SettingsView)),/Data &amp; Storage/);
});

test('deleted chat and deleted Project never look active in the browser',()=>{
  assert.equal(conversationEffectivelyActive(chat,[]),false);
  assert.equal(conversationEffectivelyActive({...chat,state:'active',projectId:'deleted'},[deleted]),false);
  const before=useZeroOS.getState().conversations;
  useZeroOS.getState().newConversation('deleted');
  assert.deepEqual(useZeroOS.getState().conversations,before);
});

test('reviewed delete and Restore requests preserve the S36 JSON request guard contract',async t=>{
  const seen: Request[]=[];
  t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL,init?:RequestInit)=>{
    const request=new Request(input,init);seen.push(request);
    return Response.json({ok:true,data:request.url.endsWith('delete-review')
      ? {project:active,token:'fixture',members:[],revisions:{user:0,advanced:0,admin:0}} : deleted});
  });
  await reviewProjectDelete('active');
  await deleteProject('active','fixture',[]);
  await restoreDeletedProject('deleted','fixture',[]);
  assert.deepEqual(seen.map(request=>new URL(request.url).pathname),
    ['/projects/active/delete-review','/projects/delete','/projects/deleted/restore-deleted']);
  for(const request of seen) {
    assert.equal(request.method,'POST');
    assert.equal(request.credentials,'include');
    assert.equal(requiresJsonContentType(new URL(request.url).pathname,request.method),true);
    assert.equal(request.headers.get('content-type'),'application/json');
  }
  assert.deepEqual(await seen[1].json(),{id:'active',token:'fixture',selected:[],confirm:true});
});

test('Delete dialog shows the Delete-specific linked Recently Deleted conflict without Archive wording',async t=>{
  useZeroOS.setState({projects:[active],access:'user',conversations:[],currentId:'',
    workspaces:{user:{conversations:[],currentId:''},advanced:{conversations:[],currentId:''},admin:{conversations:[],currentId:''}}});
  const message='This Project still has chats in Recently Deleted. Restore those chats before deleting the Project.';
  const requests:Request[]=[];
  t.mock.method(globalThis,'fetch',(input:RequestInfo|URL,init?:RequestInit)=>{
    requests.push(new Request(input,init));
    return Promise.resolve(Response.json({ok:false,code:'ZEROOS-PROJECT-DELETE-DELETED-MEMBERS',
      error:{message}},{status:409}));
  });
  const internals=(React as unknown as {__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE:{H:unknown}})
    .__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const previous=internals.H;
  const slots:unknown[]=[];
  let cursor=0;
  internals.H={
    useState(initial?:unknown){const slot=cursor++;if(!(slot in slots))slots[slot]=typeof initial==='function'
      ?(initial as()=>unknown)():initial;
      return [slots[slot],(value:unknown)=>{slots[slot]=typeof value==='function'
        ?(value as(prior:unknown)=>unknown)(slots[slot]):value;}];},
    useRef(initial:unknown){const slot=cursor++;if(!(slot in slots))slots[slot]={current:initial};return slots[slot];},
    useEffect(){cursor++;},
    useCallback(value:unknown){cursor++;return value;},
    useSyncExternalStore(_subscribe:unknown,getSnapshot:()=>unknown){cursor++;return getSnapshot();},
    useDebugValue(){cursor++;},
  };
  type Element=React.ReactElement<{children?:React.ReactNode;onClick?:()=>void;disabled?:boolean}>;
  const elements=(value:unknown):Element[]=>{
    if(Array.isArray(value))return value.flatMap(elements);
    if(!React.isValidElement(value))return [];
    const element=value as Element;
    return [element,...Object.values(element.props).flatMap(elements)];
  };
  const words=(value:unknown):string=>Array.isArray(value)?value.map(words).join(' ')
    :React.isValidElement(value)?words((value as Element).props.children)
      :typeof value==='string'?value:'';
  const render=()=>{cursor=0;return ProjectsView();};
  try {
    const trigger=elements(render()).find(element=>element.type===Button && words(element.props.children).trim()==='Delete project');
    assert.ok(trigger?.props.onClick);
    trigger.props.onClick();
    for(let i=0;i<4;i++)await new Promise<void>(resolve=>setImmediate(resolve));
    const tree=render();
    assert.deepEqual(requests.map(request=>new URL(request.url).pathname),['/projects/active/delete-review']);
    assert.match(words(tree),/This Project still has chats in Recently Deleted\. Restore those chats before deleting the Project\./);
    assert.doesNotMatch(words(tree),/Reopen Archive/);
    const buttons=elements(tree).filter(element=>element.type===Button);
    assert.equal(buttons.find(element=>words(element.props.children).includes('Delete project only'))?.props.disabled,true);
    assert.equal(buttons.find(element=>words(element.props.children).includes('Delete project and chats'))?.props.disabled,true);
  } finally {internals.H=previous;}
});
