import assert from 'node:assert/strict';
import test from 'node:test';
import {Button} from '../src/components/ui/button.tsx';
import {Dialog} from '../src/components/ui/dialog.tsx';
import {PurgeClockNotice} from '../src/components/zeroos/PurgeClockNotice.tsx';
import {harness,elements,words,settle,deferred} from './phase2dUiHarness.ts';
const storage={getItem:()=>null,setItem:()=>{},removeItem:()=>{}};
Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage});
Object.defineProperty(globalThis,'window',{configurable:true,value:{localStorage:storage,sessionStorage:storage,addEventListener:()=>{},removeEventListener:()=>{},confirm:()=>true}});
const [{ProjectsView},{useZeroOS}]=await Promise.all([import('../src/components/zeroos/workspace.tsx'),import('../src/lib/zeroos/store/index.ts')]);
const project=(id:string)=>({id,name:`Project ${id}`,state:'active' as const,note:'',updatedAt:1,chats:0,files:0,memory:0,agents:0,tasks:0});
const review=(id:string)=>({project:{id,name:`Project ${id}`,state:'active'},token:id,revisions:{user:0,advanced:0,admin:0},members:[{access:'user',id:'chat',title:'Chat'}]});
const button=(tree:ReturnType<typeof ProjectsView>,label:string)=>{const b=elements(tree).find(e=>e.type===Button&&words(e.props.children).includes(label));assert.ok(b,label);return b;};
function projects(){useZeroOS.setState({projects:[project('A'),project('B')],conversations:[],access:'user'});return harness(ProjectsView);}

test('Delete consent stays in-app and one rapid double click submits once',async t=>{
 t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,data:review('A')}));let popups=0,calls=0;const done=deferred<boolean>();
 t.mock.method(window,'confirm',()=>{popups++;return true;});const ui=projects();useZeroOS.setState({deleteProject:async()=>{calls++;return done.promise;}});
 try{button(ui.render(),'Delete project').props.onClick?.();await settle();const action=button(ui.render(),'Delete project and chats');action.props.onClick?.();action.props.onClick?.();assert.equal(popups,0);assert.equal(calls,1);done.resolve(true);await settle();}finally{ui.restore();}
});
test('closed Delete review cannot populate a reopened dialog',async t=>{
 const a=deferred<Response>(),b=deferred<Response>();let requests=0;t.mock.method(globalThis,'fetch',()=>++requests===1?a.promise:b.promise);const ui=projects();
 try{button(ui.render(),'Delete project').props.onClick?.();button(ui.render(),'Cancel').props.onClick?.();button(ui.render(),'Delete project').props.onClick?.();a.resolve(Response.json({ok:true,data:review('A')}));await settle();assert.equal(button(ui.render(),'Delete project and chats').props.disabled,true);b.resolve(Response.json({ok:true,data:review('A')}));await settle();assert.equal(button(ui.render(),'Delete project and chats').props.disabled,false);}finally{ui.restore();}
});
test('clock status failure is unknown rather than a confirmed or unconfirmed assertion',async t=>{
 t.mock.method(globalThis,'fetch',async()=>{throw new Error('Synthetic unavailable');});const ui=harness(PurgeClockNotice);
 try{ui.render();ui.flush();await settle();assert.match(words(ui.render()),/status.*(unknown|unavailable)|Unable to verify/i);}finally{ui.restore();}
});
test('clock duplicate confirmation is fenced and known failure removes confirmed status',async t=>{
 let confirms=0;const done=deferred<Response>();t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{
 const path=String(input);if(path.endsWith('/review'))return Response.json({ok:true,data:{token:'t',observedAt:1700000000000,lifetimeMs:30000,warning:'Overdue deletion'}});
 if(path.endsWith('/confirm')){confirms++;return done.promise;}
 return Response.json({ok:true,data:{confirmationRequired:confirms===0?false:true,fault:null}});
 });const ui=harness(PurgeClockNotice);
 try{ui.render();ui.flush();await settle();button(ui.render(),'Review current time').props.onClick?.();await settle();const c=button(ui.render(),'Confirm this time');c.props.onClick?.();c.props.onClick?.();assert.equal(confirms,1);done.resolve(Response.json({ok:false,error:{message:'Clock confirmation is stale.'}},{status:409}));await settle();assert.doesNotMatch(words(ui.render()),/Clock confirmed for this zeroOS session/);}finally{ui.restore();}
});
test('clock review exposes expiry and contained explicit consent',async t=>{
 t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>Response.json({ok:true,data:String(input).endsWith('/review')?{token:'t',observedAt:1700000000000,lifetimeMs:30000,warning:'Overdue deletion'}:{confirmationRequired:true,fault:null}}));const ui=harness(PurgeClockNotice);
 try{ui.render();ui.flush();await settle();button(ui.render(),'Review current time').props.onClick?.();await settle();const tree=ui.render();assert.ok(elements(tree).some(e=>e.type===Dialog));assert.match(words(tree),/expires|remaining/i);}finally{ui.restore();}
});

test('expired clock offer cannot confirm; explicit re-review and Cancel send no confirmation',async t=>{
 let now=0;const timers:Array<()=>void>=[];t.mock.method(performance,'now',()=>now);
 t.mock.method(globalThis,'setInterval',(fn:()=>void)=>{timers.push(fn);return timers.length as unknown as ReturnType<typeof setInterval>;});t.mock.method(globalThis,'clearInterval',()=>{});
 const paths:string[]=[];t.mock.method(globalThis,'fetch',async(input:RequestInfo|URL)=>{const p=String(input);paths.push(p);return Response.json({ok:true,data:p.endsWith('/review')?{token:'t',observedAt:1700000000000,lifetimeMs:30000,warning:'Overdue deletion'}:{confirmationRequired:true,fault:null}});});
 const ui=harness(PurgeClockNotice);try{ui.render();ui.flush();await settle();button(ui.render(),'Review current time').props.onClick?.();await settle();const tree=ui.render();ui.flush();const stale=button(tree,'Confirm this time');now=30001;timers.forEach(f=>f());await settle();assert.match(words(ui.render()),/review has expired/i);stale.props.onClick?.();assert.equal(paths.some(p=>p.endsWith('/confirm')),false);button(ui.render(),'Review time again').props.onClick?.();await settle();assert.equal(paths.filter(p=>p.endsWith('/review')).length,2);button(ui.render(),'Cancel').props.onClick?.();await settle();assert.equal(paths.some(p=>p.endsWith('/confirm')),false);}finally{ui.restore();}
});
test('Delete Project-only uses reviewed scope; Escape and unmount do not mutate or adopt late reviews',async t=>{
 let calls=0;const scopes:boolean[]=[];t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,data:review('A')}));const ui=projects();useZeroOS.setState({deleteProject:async(_id,all,r)=>{calls++;scopes.push(all);assert.equal(r?.token,'A');return true;}});
 try{ui.render();ui.flush();button(ui.render(),'Delete project').props.onClick?.();await settle();const dialog=elements(ui.render()).find(e=>e.type===Dialog&&e.props.onOpenChange);assert.ok(dialog);dialog.props.onOpenChange?.(false);assert.equal(calls,0);button(ui.render(),'Delete project').props.onClick?.();await settle();button(ui.render(),'Delete project only').props.onClick?.();await settle();assert.deepEqual(scopes,[false]);}finally{ui.restore();}
});
test('clock ignores delayed status and review after unmount',async t=>{
 const pending=deferred<Response>();t.mock.method(globalThis,'fetch',()=>pending.promise);const ui=harness(PurgeClockNotice);
 try{ui.render();ui.flush();ui.unmount();const before=ui.updates();pending.resolve(Response.json({ok:true,data:{confirmationRequired:false,fault:null}}));await settle();assert.equal(ui.updates(),before);}finally{ui.restore();}
});
