import {connectedAvailabilityFixture} from '../client/runtimeAvailability.fixture';
import {ConversationProjects} from '../src/zer0/navigation/ConversationProjects';
/** Run D: real ZER0 transports/controllers → existing routes → canonical owners.
 * Existing Build fixture supplies disposable HOME/Git/PE and a synthetic provider.
 * Only bootstrap readiness is stubbed; no product API/model
 * process, personal data, caller activation or external opener is used. */
import assert from 'node:assert/strict';
import {after, mock, test} from 'node:test';
import {EventEmitter} from 'node:events';
import {createElement,type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ManagedFolderConsent,DraftActivity} from '../src/zer0/chat/ConversationWorkspace';
import type {RouteContext} from './routes/types.js';
const {CONTENT_UI_ORIGIN}=await import('./requestGuard.js');
const chooser=await import('./storageFolderChooser.js');
let pickedParent:string|undefined;let zer0Caller=false;
export const setZer0Caller=(on:boolean)=>{zer0Caller=on;};let pickCount=0;
mock.module(new URL('./storageFolderChooser.ts',import.meta.url).href,{namedExports:{...chooser,browseZER0Folder:async()=>{
 pickCount++;
 return pickedParent?{cancelled:false,path:pickedParent}:{cancelled:true};
},
}});
const {coding, fixture, fs, path, responses, calls, controls}=await import('./codingBuild.fixture.js');
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import {BuildClient} from '../src/zer0/api/buildClient';
import {BuildController} from '../src/zer0/state/buildController';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
const conversations=await import('./conversations.js');
const adapter=await import('./conversationCodingAdapter.js');
const conversationRoute=await import('./routes/conversations.js');
const codingRoute=await import('./routes/coding.js');
const projectRoute=await import('./routes/projects.js');
const runtimeRoute=await import('./routes/aiRuntime.js');
const modelRoutes=await import('./routes/models.js');
const modelRoute={handle:modelRoutes.handleControl};
const {localMlxProvider:provider}=await import('./modelProvider.js');
const oldChat=provider.chat.bind(provider),oldStatus=provider.status.bind(provider);
const chatInputs:Array<{messages:Parameters<typeof provider.chat>[0];maxTokens:number|undefined}>=[];
Object.assign(provider,{status:()=>({...oldStatus(),contextWindowTokens:131072}),
 countTokens:async()=>({promptTokens:20}),chat:async(...args:Parameters<typeof provider.chat>)=>{chatInputs.push({messages:structuredClone(args[0]),maxTokens:args[1]});if(args[1]===256){const text=JSON.parse(args[0][1].content).text as string;return {ok:true,text:JSON.stringify({version:2,route:/^What /.test(text)?'chat':'build',reason:'Scripted current-turn proposal'}),model:'fixture',runtime:'fixture'};}return {...await oldChat(...args),ok:true,text:'Canonical synthetic final reply'};}});
after(async()=>{await coding.prepareForShutdown();});
export async function harness(empty=false){
 const f=await fixture();
 chatInputs.length=0;
 if(empty){const {config}=await import('./codingBuild.fixture.js');f.root=await fs.mkdtemp(path.join(path.dirname(f.root),'empty-'));await config.writeConfig({dataRoot:f.root,layoutVersion:1});}const requests:Array<{method:string;path:string;body:Record<string,unknown>}>=[];let loseRoute=false;
 const fetcher:typeof fetch=async(input,init={})=>{
  const url=new URL(String(input)),method=init.method??'GET',body=init.body?JSON.parse(String(init.body)) as Record<string,unknown>:{};
  const entry:any={method,path:url.pathname,body};requests.push(entry);
  if(url.pathname==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));
  if(url.pathname==='/session')return new Response(null,{status:204});
  if(url.pathname==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));
  let result:Response|undefined;
  const context={req:Object.assign(new EventEmitter(),{method,headers:{origin:CONTENT_UI_ORIGIN}}),res:new EventEmitter(),url,sessionSecret:'synthetic',...(zer0Caller?{checkUploadAdmission:()=>{}}:{}),readJson:async()=>body,
   sendJson:(_res:unknown,status:number,value:unknown)=>{result=new Response(JSON.stringify(value),{status});}} as unknown as RouteContext;
  let handled=false;
  for(const route of [conversationRoute,codingRoute,runtimeRoute,modelRoute,projectRoute])if(await route.handle(context)){handled=true;break;}
  assert.ok(handled&&result,'Only the existing in-process owner routes may handle requests');
  if(url.pathname==='/conversations/route'&&loseRoute){loseRoute=false;throw new TypeError('Synthetic lost admitted response');}
  try{entry.status=result!.status;entry.response=JSON.parse(await result!.clone().text());}catch{ /* Recording the response is best effort. */ }
  return result!;
 };
 const navigation=new NavigationController(new ProductClient(fetcher));
 const buildClient=new BuildClient(fetcher),build=new BuildController(navigation,buildClient),client=new ConversationClient(fetcher),chat=new ConversationController(navigation,build,client);
 await navigation.connect();await chat.refresh();assert.equal(chat.getSnapshot().stale,false);
 const refresh=async()=>{await chat.refresh();assert.equal(chat.getSnapshot().stale,false);};
 const settle=async()=>{for(let i=0;i<600;i++){await refresh();const task=build.getSnapshot().task;if(task&&!task.active&&(await coding.codingRuntimeCutoverReadiness()).reason!=='Coding operation is outstanding.')return task;await new Promise(r=>setTimeout(r,10));}throw new Error('Actual owner task did not settle');};
 return {...f,navigation,build,buildClient,client,chat,fetcher,requests,refresh,settle,loseNextRoute:()=>{loseRoute=true;},dispose:()=>{chat.dispose();build.dispose();}};
}
// Exercise the existing explicit external-folder controller path. No folder can be approved just by sending text.
export function chooseExternal(f:Awaited<ReturnType<typeof harness>>){
 const state=f.chat.getSnapshot();
 assert.equal(state.phase,'idle');
 assert.equal(state.managed?.status,'needs-area-consent');
 assert.ok(state.firstWorkingLocation);
 f.chat.useExternalFolder();
 assert.equal(f.chat.getSnapshot().phase,'consent');
}

export {coding,fixture,fs,path,responses,calls,controls,conversations,adapter,provider,chatInputs,ConversationController};
export const {git,permissions,configuredBuildLease}=await import('./codingBuild.fixture.js');
export const setPicked=(p?:string)=>{pickedParent=p;};
export const picks=()=>pickCount;
export async function messages(f:any){await f.refresh();const s=f.chat.getSnapshot();return (s.workspace?.conversations.find((c:any)=>c.id===s.selectedId)?.messages??[]) as any[];}
export async function waitAssistant(f:any,count:number){for(let i=0;i<500;i++){const m=await messages(f);if(m.length>=count&&m.at(-1)?.role==='assistant')return m;await new Promise(r=>setTimeout(r,10));}throw new Error('Fixture wait: no assistant reply reached message count '+count+'; phase='+f.chat.getSnapshot().phase+' notice='+f.chat.getSnapshot().notice+' error='+f.chat.getSnapshot().error);}
export async function applyCurrent(f:any){f.build.prepareAction('review');await f.build.confirmAction();assert.equal(f.build.getSnapshot().task?.status,'approved',f.build.getSnapshot().error??'');f.build.prepareAction('apply');await f.build.confirmAction();assert.equal(f.build.getSnapshot().task?.status,'merged',f.build.getSnapshot().error??'');}
