/** Shared fixture for the zer0a-gates client tests (not a test file). */
import assert from 'node:assert/strict';
import {ProductClient} from '../src/zer0/api/productClient';
import {NavigationController} from '../src/zer0/state/presentation';
import type {BuildTaskPage,BuildTaskView,BuildCatalog} from '../shared/buildObservation';
import {parseCandidateReview} from '../src/zer0/gates/reviewAdapter';
import {createReviewGates} from '../src/zer0/gates/reviewGates';
import {ApproveForMeSetting,applyModeFor,type ApplyMode} from '../src/zer0/gates/applyMode';
import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
/** Mirrors server/codingCandidate.ts render(): one whole-file hunk per entry. */
export function review(entries:{path:string;before:string|null;after:string|null}[]){
 const lines=(v:string,p:string)=>{if(!v)return '';const t=v.endsWith('\n'),rows=v.split('\n');if(t)rows.pop();return rows.map(r=>`${p}${r}\n`).join('')+(t?'':'\\ No newline at end of file\n');};
 const count=(v:string)=>v?v.split('\n').length-(v.endsWith('\n')?1:0):0;
 return entries.map(({path,before,after})=>`diff --git a/${path} b/${path}\n${!before?'new file mode 100644\n':!after?'deleted file mode 100644\n':''}--- ${before!==null?`a/${path}`:'/dev/null'}\n+++ ${after!==null?`b/${path}`:'/dev/null'}\n@@ -${count(before??'')?1:0},${count(before??'')} +${count(after??'')?1:0},${count(after??'')} @@\n${lines(before??'','-')}${lines(after??'','+')}`).join('');
}
export const ENTRIES=[{path:'app/index.html',before:'<h1>Old</h1>\n<p>keep</p>\n',after:'<h1>New</h1>\n<p>keep</p>\n'},{path:'app/new.js',before:null,after:'export const a=1;'},{path:'app/old.css',before:'body{}\n',after:null}];

// ---- Real BuildController against a scripted Coding API: the two server gates are sent unchanged. ----
export const project={id:'cp_fixture',name:'todo-app',path:'/synthetic/Projects/todo-app',allowedRoots:['app'],approvalScope:'scope',createdByBuild:true};
export function view(id:string,patch:Partial<BuildTaskView>={}):BuildTaskView{return {id,projectId:project.id,prompt:'Build',status:'review_ready',updatedAt:1,budget:{steps:1,maxSteps:200,chargedTokens:1,maxTokens:2000000,elapsedMs:25,maxWallMs:3600000},bindingDigest:'d1d1d1d1d1d1d1d1',evidence:[],interruption:false,dispositionAvailable:false,interruptionReason:null,active:false,continuedFrom:null,successors:[],latestStep:null,latestRun:null,stepCount:0,runCount:0,previewAvailable:false,...patch};}
export const page=(task:BuildTaskView,revision='r1'):BuildTaskPage=>({version:1,id:task.id,revision,unchanged:false,reset:true,task,steps:[],runs:[],nextCursor:null});
export const envelope=(data:unknown,status=200)=>new Response(JSON.stringify(status<300?{ok:true,data}:{ok:false,error:{message:String(data)}}),{status});
export type Call={path:string;method:string;body:Record<string,unknown>|null};
export async function fixture(mode?:()=>ApplyMode,script:(call:Call,state:{task:BuildTaskView})=>Promise<Response|void>|Response|void=()=>{},setting=new ApproveForMeSetting(undefined)){
 const calls:Call[]=[];const state={task:view('task_a')};const catalog:BuildCatalog={version:1,projects:[project],tasks:[],nextCursor:null};
 const requestFetch:typeof fetch=async(input,init)=>{const url=new URL(String(input)),call={path:url.pathname,method:init?.method??'GET',body:init?.body?JSON.parse(String(init.body)) as Record<string,unknown>:null};calls.push(call);const scripted=await script(call,state);if(scripted)return scripted;
  if(call.path==='/health')return new Response(JSON.stringify({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true}));if(call.path==='/session')return new Response(null,{status:204});if(call.path==='/runtime/availability')return new Response(JSON.stringify(connectedAvailabilityFixture('ready', true)));if(call.path==='/coding/product/workspaces')return envelope({items:[],nextCursor:null});
  if(call.path==='/coding/build/catalog')return envelope(catalog);if(call.path==='/coding/projects/build-destination')return envelope({path:'/synthetic',scope:'app'});
  if(call.path==='/coding/build/task')return envelope(page(state.task,`r-${state.task.status}-${state.task.bindingDigest}`));
  if(call.path==='/coding/build/candidate')return envelope({id:'task_a',revision:'c1',text:review(ENTRIES),nextCursor:null,totalChars:1,reset:true});
  if(call.path==='/coding/build/result')return envelope({version:1,taskId:'task_a',revision:'res',candidateDigest:state.task.bindingDigest,state:state.task.status==='merged'?'applied':'draft',directory:'/synthetic/Projects/todo-app',files:[]});
  if(call.path==='/coding/tasks/review'){state.task={...state.task,status:'approved'};return envelope({id:'task_a'});}
  if(call.path==='/coding/tasks/merge'){state.task={...state.task,status:'merged'};return envelope({id:'task_a'});}
  throw new Error('Unexpected '+call.path);};
 const {BuildClient}=await import('../src/zer0/api/buildClient');const {BuildController}=await import('../src/zer0/state/buildController');
 const nav=new NavigationController(new ProductClient(requestFetch));await nav.connect();nav.setScreen('build');const build=new BuildController(nav,new BuildClient(requestFetch));
 await build.open();await build.selectTask('task_a');
 const gates=createReviewGates(build,mode,setting);gates.panelAvailable=()=>true;
 /** What the panel does: read the candidate, render each card. */
 const showAll=async()=>{await build.loadDiff();const p=parseCandidateReview(build.getSnapshot().diff);assert.ok(p.complete);const d=build.getSnapshot().task!.bindingDigest!;gates.seen.begin(d,p.files.map(f=>f.path));for(const f of p.files)gates.seen.markShown(d,f.path);};
 const posts=()=>calls.filter(c=>c.method==='POST');
 return {build,gates,calls,posts,state,showAll};
}
