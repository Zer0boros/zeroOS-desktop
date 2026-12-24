import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import type {CodingModelChoices,ModelEntryView,ModelLibraryView,OmlxInstallationStatus} from '../shared/contracts/modelLibrary';
import type {ModelTesterScore,ModelTesterView} from '../shared/contracts/modelTester';
import type {RuntimeComponent,RuntimePrerequisite,RuntimeReleaseCheck} from '../shared/contracts/runtimePrerequisites';
import {ModelLibraryPanel,ModelLibrarySettings,ModelTesterScores} from '../src/components/zeroos/models/ModelLibraryPanel';
import {PrerequisitesSettings,PrerequisitesStatusPanel} from '../src/components/zeroos/system/PrerequisitesSettings';
import {modelLibraryApi} from '../src/lib/zeroos/modelLibraryApi';
import {CodingModelMenu} from '../src/zer0/context/CodingModelMenu';
import {ConversationClient} from '../src/zer0/api/conversationClient';
import {ConversationController} from '../src/zer0/state/conversationController';
import type {ChatMessage} from '../src/lib/zeroos/types';
import {CopyText} from '../src/components/zeroos/CopyText';
import {DictationController} from '../src/zer0/dictation/controller';
import {ConversationComposer,ConversationWorkspace,ResultCard} from '../src/zer0/chat/ConversationWorkspace';
import {conversationFixture,conversationView} from './fixtures/zer0ConversationFixture';
import {deferred,elements,harness,settle,words} from './phase2dUiHarness';

const approved:ModelEntryView={
 id:'approved',folderId:'standard',name:'Qwen 9B',architecture:'Qwen',parameters:9_000_000_000,
 quantizationBits:4,contextTokens:8192,sizeBytes:8_300_000_000,memoryBytes:11_100_000_000,
 availability:'available',fit:'fits',approved:true,
};
const disconnected={...approved,id:'external',folderId:'external-folder',name:'Coder 14B',availability:'disconnected' as const};
const view:ModelLibraryView={
 folders:[{id:'external-folder',name:'Portable Models',external:true,builtIn:false,available:false}],
 models:[approved,disconnected,{...approved,id:'gguf',name:'Example GGUF',availability:'unsupported',approved:false}],
 assignments:{chat:approved.id,coding:approved.id,research:null},autoPick:false,selectionRevision:'e'.repeat(64),
};
const choices:CodingModelChoices={models:[approved,disconnected],assignment:approved.id,override:null,selectionRevision:view.selectionRevision,autoPick:false};
const data=(value:unknown)=>Response.json({ok:true,data:value});
const mlx:RuntimePrerequisite={component:'mlx',state:'detected',versions:[{package:'mlx',version:'0.32.4'},{package:'mlx-lm',version:'0.32.2'}],detectedAt:'2026-11-23T12:00:00Z'};
const omlx:RuntimePrerequisite={component:'omlx',state:'verified',versions:[{package:'omlx',version:'0.8.2'}],detectedAt:'2026-11-23T12:00:00Z'};

test('Settings lists unsupported and disconnected discoveries while offering only approved fits for assignments',()=>{
 const markup=renderToStaticMarkup(<ModelLibrarySettings view={view} busy={false} onAction={()=>{}}/>);
 assert.match(markup,/Choose folder…/);
 assert.match(markup,/Not available — drive disconnected/);
 assert.match(markup,/Models on external drives can take longer to load/);
 assert.match(markup,/Unsupported format/);
 assert.match(markup,/About 11.1 GB of memory/);
 assert.match(markup,/4-bit · 8.3 GB · 8,192 tokens/);
 assert.match(markup,/<option value="external" disabled="">Coder 14B · Not available/);
 assert.doesNotMatch(markup,/<option[^>]*>Example GGUF|aria-label="Approve Example GGUF"/);
 assert.doesNotMatch(markup,/type="checkbox" checked/);
});

test('Settings offers direct reapproval only for a verified replacement and keeps the old choice disabled', () => {
 const replacement = {...approved, availability:'changed' as const, reapprovalAvailable:true as const};
 const missing = {...approved, id:'missing', name:'Missing model', availability:'changed' as const};
 const library = {...view, models:[replacement, missing, disconnected]};
 const render = (busy:boolean) => renderToStaticMarkup(<ModelLibrarySettings view={library} busy={busy} onAction={()=>{}}/>);
 const markup = render(false);
 assert.match(markup, /<option value="approved" disabled=""/);
 assert.match(markup, /The model folder or its contents changed/);
 assert.match(markup, /If you trust this model, approve it again/);
 assert.match(markup, /aria-label="Approve again for Qwen 9B"/);
 assert.doesNotMatch(markup, /aria-label="Approve again for (Missing model|Coder 14B)"/);
 assert.match(render(true), /(?:disabled=""[^>]*aria-label="Approve again for Qwen 9B"|aria-label="Approve again for Qwen 9B"[^>]*disabled="")/);
});

test('changed image-only approval sends the user back to Imagine, never to Coding', () => {
 const model:ModelEntryView = {...approved, id:'picture', name:'Image model', mediaRole:'image', availability:'changed', reapprovalAvailable:true};
 const library:ModelLibraryView = {...view, mediaSetupAvailable:true, models:[model],
   assignments:{chat:null,coding:null,research:null,vision:null,image:model.id}};
 const html=renderToStaticMarkup(<ModelLibrarySettings view={library} busy={false} onAction={()=>{}}/>);
 assert.match(html, /aria-label="Approve again for Image model"/);
 assert.match(html, /select it for Imagine in Default models/);
 assert.doesNotMatch(html, /your Coding chat/);
});

test('Settings tells a Mac administrator when the model still matches and its approval can be renewed', () => {
 const item = {...approved, availability:'changed' as const, reapprovalAvailable:true, approvalVolumeChanged:true};
 const html = renderToStaticMarkup(<ModelLibrarySettings view={{...view,models:[item]}} busy={false} onAction={()=>{}}/>);
 assert.match(html, /Storage refreshed · model files verified/);
 assert.match(html, /aria-label="Renew approval for Qwen 9B"/);
 assert.match(html, /<option value="approved" disabled=""/);
 assert.doesNotMatch(html, /Approve again/);
});

test('an unavailable manually added local folder explains recovery and the cost of removal before Remove',()=>{
 const folder={id:approved.folderId,name:'Local weights',builtIn:false,external:false,available:false};
 const item={...approved,availability:'changed' as const};
 const render=(source:typeof folder)=>renderToStaticMarkup(<ModelLibrarySettings
   view={{...view,folders:[source],models:[item]}} busy={false} onAction={()=>{}}/>);
 const html=render(folder);
 const remove=html.match(/<button[^>]*aria-label="Remove model folder Local weights"[^>]*>/)?.[0];
 assert.ok(remove);
 const description=remove.match(/aria-describedby="([^"]+)"/)?.[1];
 assert.ok(description,'The unavailable folder must explain recovery before Remove.');
 const warning=html.split(`id="${description}"`)[1].split(remove)[0];
 assert.match(warning,/Restore the original folder.*Refresh models.*If it stays unavailable.*Remove.*Choose folder…/);
 assert.match(warning,/Approve and select.*again/);
 assert.match(warning,/keeps your files.*clears.*approvals, defaults and Coding chat choices/);
 assert.match(html,/See Local weights in Model folders/);
 assert.match(html,/<option value="approved" disabled=""/);
 assert.doesNotMatch(html,/Renew approval|Approve again|Check the model folder, then choose Refresh models/);
 for(const other of [{...folder,available:true},{...folder,builtIn:true},{...folder,external:true}]){
   assert.doesNotMatch(render(other),/Restore the original folder|keeps your files|See Local weights in Model folders/);
 }
});

test('an empty approval library shows unassigned roles without approving or assigning a model',()=>{
 const empty={...view,models:[],assignments:{chat:null,coding:null,research:null}};
 const markup=renderToStaticMarkup(<ModelLibrarySettings view={empty} busy={false} onAction={()=>{}}/>);
 for(const role of ['Chat','Coding','Research','Vision','Imagine']){
  assert.match(markup,new RegExp(`<select[^>]*aria-label="${role} default model"[^>]*><option value="" selected="">No model selected</option></select>`));
 }
 assert.doesNotMatch(markup,/Use Main Assistant/);
 assert.match(markup,/No models approved through this library/);
 assert.doesNotMatch(markup,/Remove approval|Choose a model<\/option>/);
});

test('Chat explains hidden local choices without approving them or changing the existing selection',()=>{
 const found={...approved,id:'local',name:'Found locally',approved:false};
 const settings=(models:ModelEntryView[])=>renderToStaticMarkup(
  <ModelLibrarySettings view={{...view,models}} busy={false} onAction={()=>assert.fail('render must not change settings')}/>);
 const html=settings([approved,found]);
 const chat=html.match(/<select[^>]*aria-label="Chat default model"[\s\S]*?<\/label>/)?.[0]??'';
 assert.match(chat,/To add a Chat model, choose Approve under “Models found on this computer”/);
 assert.match(chat,/<option value="approved" selected=""/);
 assert.doesNotMatch(chat,/Found locally/);
 assert.match(html,/aria-label="Approve Found locally"/);
 const after=settings([approved,{...found,approved:true}]);
 assert.doesNotMatch(after,/To add a Chat model/);
 assert.match(after,/<option value="local">Found locally<\/option>/);
 for(const item of [{...found,fit:'too-large' as const},{...found,availability:'unsupported' as const},
  {...disconnected,approved:false},{...found,mediaRole:'image' as const}]){
  assert.doesNotMatch(settings([approved,item]),/To add a Chat model/);
 }
});

test('pending media models remain discoverable when a previous drive is disconnected',()=>{
 const previous={...disconnected,mediaRole:'image' as const};
 const image={...approved,id:'paint',name:'Paint',mediaRole:'image' as const,approved:false};
 const vision={...approved,id:'look',name:'Look',mediaRole:'vision' as const,approved:false};
 const media={...view,models:[previous,image,vision],mediaSetupAvailable:true};
 const html=renderToStaticMarkup(<ModelLibrarySettings view={media} busy={false} onAction={()=>assert.fail('no action on render')}/>);
 assert.match(html,/To add an Imagine model, choose Approve under “Models found on this computer”/);
 assert.match(html,/To add a Vision model, choose Approve under “Models found on this computer”/);
 assert.match(html,/aria-label="Approve Paint"/);
 assert.match(html,/aria-label="Approve Look"/);
 assert.doesNotMatch(html,/Choose a compatible folder/);
});

test('media guidance points to approval for discoveries and to folders only for absent profiles',()=>{
 const image={...approved,id:'paint',name:'Paint',mediaRole:'image' as const,approved:false};
 const media={...view,models:[image],mediaSetupAvailable:true};
 const html=renderToStaticMarkup(<ModelLibrarySettings view={media} busy={false} onAction={()=>{}}/>);
 assert.match(html,/To add an Imagine model, choose Approve under “Models found on this computer”/);
 assert.match(html,/Choose a compatible folder in “Model folders”, then approve the model/);
 assert.doesNotMatch(html,/folder below|To add a Chat model/);
 const locked=renderToStaticMarkup(<ModelLibrarySettings view={{...media,mediaSetupAvailable:false}} busy={false} onAction={()=>{}}/>);
 assert.match(locked,/could not confirm the workspace/);
 assert.doesNotMatch(locked,/To add an Imagine model|Choose a compatible folder/);
});

test('sidebar Models renders role, defaults, tester, diagnostics and library sections in reading order',async()=>{
 const sidebarView={...view,models:[...view.models,{...approved,approved:false,id:'extra'}],folders:[
  ...view.folders,
  {id:'built-in-hub',name:'hub',external:false,builtIn:true,available:true},
  {id:'built-in-models',name:'models',external:false,builtIn:true,available:true},
 ]};
 const client={...modelLibraryApi,read:async()=>sidebarView,readOmlxStatus:async()=>({installedVersion:'0.8.2'})};
 const panel=harness(()=>ModelLibraryPanel({client,sidebar:{
  roles:observed=><div>{observed?.assignments.coding===approved.id?'Model roles ready':'Model roles'}</div>,
  admission:<div>Recall and Optional-load admission</div>,
 }}));
 try{
  panel.render();panel.flush();await settle();
  const markup=renderToStaticMarkup(panel.render());
  assert.match(markup,/Model roles ready[\s\S]*Default models[\s\S]*Model Tester[\s\S]*Recall and Optional-load admission[\s\S]*Local model library[\s\S]*Model folders[\s\S]*Approved models/);
  assert.doesNotMatch(markup,/>hub<|>models</);
  assert.match(markup,/Default models[\s\S]*To add a Chat model[\s\S]*Local model library/);
  assert.match(markup,/No model selected/);
  assert.doesNotMatch(markup,/Use Main Assistant/);
 assert.match(markup,/Remove model folder Portable Models/);
  // UIP 69192 R1: the defaults card's first section (Default models) has no top border or top padding, so no empty band or stray divider.
  const defaults=/<div class="([^"]*)"><section class="[^"]*"><h3[^>]*>Default models<\/h3>/.exec(markup);
  assert.ok(defaults,'Default models is the first section of its card');
  const classes=defaults[1].split(/\s+/);
  assert.ok(classes.includes('[&amp;&gt;section:first-child]:border-t-0'),'first section drops border-t');
  assert.ok(classes.includes('[&amp;&gt;section:first-child]:pt-0'),'first section drops pt-5');
 }finally{panel.restore();}
});

test('Models offers both selected media roles on demand before the worker first starts',async t=>{
 const {ModelsView}=await import('../src/components/zeroos/workspace');
 const {useZeroOS}=await import('../src/lib/zeroos/store');
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 let poll!:()=>void;
 Object.defineProperty(globalThis,'window',{configurable:true,value:{setTimeout:(fn:()=>void)=>{poll=fn;return 1;},clearTimeout:()=>{}}});
 const before=useZeroOS.getState();
 useZeroOS.setState({access:'user',localSeat:true});
 const cold={state:'stopped',runtime:'mlx-lm',model:'local',loaded:false,
  visionModel:'Local vision',visionAvailable:true,visionLoaded:false,
  imageModel:'Local image',imageAvailable:true,imageLoaded:false};
 let status:unknown={lifecycle:'ready',runtime:cold};
 const requests:string[]=[];
 t.mock.method(globalThis,'fetch',async (input:RequestInfo | URL,init?:RequestInit)=>{
  const {pathname}=new URL(String(input));
  if(pathname==='/lifecycle/status')return Response.json(status);
  if(pathname==='/ram-police/status')return data(null);
  if(pathname==='/runtime/availability')return new Response(null,{status:503});
  assert.equal(init?.method,'POST');
  requests.push(pathname);
  return Response.json({...cold,state:'ready',visionLoaded:pathname.endsWith('/vision/load'),imageLoaded:pathname.endsWith('/image/load')});
 });
 const ui=harness(ModelsView);
 const roles=()=>{
  const library=elements(ui.render()).find(item=>item.type===ModelLibraryPanel);
  assert.ok(library);
  const props=library.props as unknown as {sidebar:{roles:(models:ModelLibraryView)=>React.ReactNode}};
  return props.sidebar.roles(view);
 };
 const button=(label:string)=>elements(roles()).find(item=>item.props['aria-label']===label);
 try{
  roles();ui.flush();await settle();
  for(const [label,key] of [['Vision','vision'],['Image Generation','image']]){
   const labels=words(roles());
   assert.doesNotMatch(labels,/Waiting for runtime status/);
   assert.match(labels,/Local vision\s+ON DEMAND/);
   assert.match(labels,/Local image\s+ON DEMAND/);
   const load=button('Load '+label);
   assert.equal(load?.props.disabled,false);
   load?.props.onClick?.();
   assert.equal(button('Load Vision')?.props.disabled,true);
   assert.equal(button('Load Image Generation')?.props.disabled,true);
   await settle();
   assert.equal(button('Unload '+label)?.props.disabled,false);
   assert.equal(requests.at(-1),'/ai-runtime/capabilities/'+key+'/load');
   status={lifecycle:'active',runtime:cold};poll();await settle();
  }
  useZeroOS.setState({localSeat:false});
  const remote=ui.render();
  assert.match(words(remote),/STOPPED/);
  assert.ok(!elements(remote).some(item=>/^Load (Vision|Image Generation)$/.test(item.props['aria-label']??'')));
  useZeroOS.setState({localSeat:true});
  for(const [lifecycle,runtime] of [['off',cold],['starting',cold],['stopping',cold],
   ['ready',{...cold,state:'starting'}],['ready',{...cold,state:'error'}],
   ['ready',{...cold,visionAvailable:false,imageAvailable:false}],
   ['ready',{...cold,visionAvailable:undefined,imageAvailable:undefined}]]){
   status={lifecycle,runtime};poll();await settle();
   assert.equal(button('Load Vision'),undefined);
   assert.equal(button('Load Image Generation'),undefined);
  }
  assert.deepEqual(requests,['/ai-runtime/capabilities/vision/load','/ai-runtime/capabilities/image/load']);
 }finally{
  ui.restore();
  useZeroOS.setState({access:before.access,localSeat:before.localSeat});
  if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);
  else Reflect.deleteProperty(globalThis,'window');
 }
});

test('Models keeps the selected image on demand while a previous model can be unloaded explicitly',async t=>{
 const {ModelsView}=await import('../src/components/zeroos/workspace');
 const {useZeroOS}=await import('../src/lib/zeroos/store');
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 let poll!:()=>void;
 Object.defineProperty(globalThis,'window',{configurable:true,value:{setTimeout:(fn:()=>void)=>{poll=fn;return 1;},clearTimeout:()=>{}}});
 const before=useZeroOS.getState();
 useZeroOS.setState({access:'user',localSeat:true});
 const runtime={state:'ready',runtime:'mlx-lm',model:'local',loaded:false,imageModel:'New model',
  imageAvailable:true,imageLoaded:false,previousImageLoaded:true,visionAvailable:true,visionLoaded:false};
 const requests:string[]=[];
 t.mock.method(globalThis,'fetch',async (input:RequestInfo | URL,init?:RequestInit)=>{
  const {pathname}=new URL(String(input));
  if(pathname==='/lifecycle/status')return Response.json({lifecycle:'ready',runtime});
  if(pathname==='/ram-police/status')return data(null);
  if(pathname==='/runtime/availability')return new Response(null,{status:503});
  assert.equal(init?.method,'POST');
  requests.push(pathname);
  // Control replies report the worker, which can still refer to the old model.
  if(pathname.endsWith('/image/load'))return Response.json({error:{message:'Not enough memory.'}},{status:409});
  return Response.json({state:'ready',imageModel:'Old model',imageLoaded:pathname.endsWith('/vision/load'),visionLoaded:true});
 });
 const ui=harness(ModelsView);
 const roles=()=>{
  const panel=elements(ui.render()).find(item=>item.type===ModelLibraryPanel);
  assert.ok(panel);
  return (panel.props as unknown as {sidebar:{roles:(v:ModelLibraryView)=>React.ReactNode}}).sidebar.roles(view);
 };
 const button=(label:string)=>elements(roles()).find(item=>item.props['aria-label']===label);
 try{
  roles();ui.flush();await settle();
  assert.match(words(roles()),/New model\s+ON DEMAND/);
  assert.match(words(roles()),/previous image model.*free memory/i);
  assert.equal(button('Load Image Generation')?.props.disabled,false);
  assert.equal(button('Unload Previous image model')?.props.disabled,false);
  assert.equal(button('Unload Image Generation'),undefined);
  assert.deepEqual(requests,[]);
  useZeroOS.setState({localSeat:false});
  const remote=ui.render();
  assert.ok(!elements(remote).some(item=>item.props['aria-label']==='Unload Previous image model'));
  assert.doesNotMatch(words(remote),/Unload to free memory/);
  useZeroOS.setState({localSeat:true});
  runtime.state='stopped';poll();await settle();
  assert.equal(button('Unload Previous image model'),undefined);
  runtime.state='ready';poll();await settle();
  button('Load Image Generation')?.props.onClick?.();await settle();
  assert.equal(button('Unload Previous image model')?.props.disabled,false);
  assert.deepEqual(requests,['/ai-runtime/capabilities/image/load']);
  button('Load Vision')?.props.onClick?.();await settle();
  assert.match(words(roles()),/New model\s+ON DEMAND/);
  button('Unload Previous image model')?.props.onClick?.();
  assert.equal(button('Load Image Generation')?.props.disabled,true);
  await settle();
  assert.match(words(roles()),/New model\s+ON DEMAND/);
  assert.doesNotMatch(words(roles()),/previous image model|Old model/i);
  assert.equal(button('Load Image Generation')?.props.disabled,false);
  assert.deepEqual(requests,['/ai-runtime/capabilities/image/load','/ai-runtime/capabilities/vision/load','/ai-runtime/capabilities/image/unload']);
 }finally{
  ui.restore();
  useZeroOS.setState({access:before.access,localSeat:before.localSeat});
  if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);
  else Reflect.deleteProperty(globalThis,'window');
 }
});

test('unavailable media roles use the matching model check before suggesting runtime repair',async t=>{
 const {ModelsView}=await import('../src/components/zeroos/workspace');
 const {useZeroOS}=await import('../src/lib/zeroos/store');
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{configurable:true,value:{setTimeout:()=>1,clearTimeout:()=>{}}});
 const before=useZeroOS.getState();
 useZeroOS.setState({access:'user',localSeat:true});
 const runtime={state:'ready',runtime:'mlx-lm',model:'local main',loaded:false,
  imageModel:'Z-Image Turbo',imageAvailable:false,imageLoaded:false,
  visionModel:'Vision test',visionAvailable:false,visionLoaded:false};
 t.mock.method(globalThis,'fetch',async(input:RequestInfo | URL)=>{
  const {pathname}=new URL(String(input));
  if(pathname==='/lifecycle/status')return Response.json({lifecycle:'ready',runtime});
  if(pathname==='/ram-police/status')return data(null);
  assert.fail('Unexpected local API '+pathname);
 });
 const ui=harness(ModelsView);
 try{
  ui.render();
  ui.flush();
  await settle();
  const panel=elements(ui.render()).find(item=>item.type===ModelLibraryPanel);
  assert.ok(panel);
  const {sidebar}=panel.props as unknown as {sidebar:{roles:(v:ModelLibraryView)=>React.ReactNode}};
  const render=(change:Partial<ModelEntryView>)=>{
   const image:ModelEntryView={...approved,id:'image',mediaRole:'image',name:runtime.imageModel,...change};
   const vision:ModelEntryView={...approved,id:'vision',mediaRole:'vision',name:runtime.visionModel,availability:'disconnected'};
   return renderToStaticMarkup(sidebar.roles({...view,models:[...view.models,image,vision],
    assignments:{...view.assignments,image:image.id,vision:vision.id},mediaSetupAvailable:true}));
  };
  const missing=render({availability:'changed'});
  assert.match(missing,/Model files could not be verified/);
  assert.match(missing,/Refresh models/);
  assert.match(missing,/drive disconnected/i);
  assert.doesNotMatch(missing,/Check mflux|Check MLX-VLM|Load Image Generation|Load Vision/);
  assert.match(render({availability:'changed',reapprovalAvailable:true}),/Approve again/);
  const renewed=render({availability:'changed',reapprovalAvailable:true,approvalVolumeChanged:true});
  assert.match(renewed,/Renew approval/);
  const item: ModelEntryView={...approved,mediaRole:'image',availability:'changed',reapprovalAvailable:true,approvalVolumeChanged:true};
  const settings=renderToStaticMarkup(<ModelLibrarySettings view={{...view,models:[item]}} busy={false} onAction={()=>{}}/>);
  assert.match(settings,/Choose Renew approval, then select it for Imagine/);
  assert.match(settings,/aria-label="Renew approval for Qwen 9B"/);
  assert.doesNotMatch(settings,/approve (it )?again/i);
  assert.doesNotMatch(renewed,/Approve again|Check mflux/);
  assert.match(render({availability:'available'}),/Check mflux/);
  assert.match(render({availability:'changed',name:'Earlier selection'}),/Check mflux/);
 }finally{
  ui.restore();
  useZeroOS.setState({access:before.access,localSeat:before.localSeat});
  if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);
  else Reflect.deleteProperty(globalThis,'window');
 }
});

test('Models can load Imagine with Chat idle and explains unavailable Vision without a dead control',async t=>{
 const {ModelsView}=await import('../src/components/zeroos/workspace');
 const {useZeroOS}=await import('../src/lib/zeroos/store');
 const previousWindow=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{configurable:true,value:{setTimeout:()=>1,clearTimeout:()=>{}}});
 const before=useZeroOS.getState();
 useZeroOS.setState({access:'user',localSeat:true});
 const controlRequests:string[]=[];
 const runtime={state:'ready',runtime:'mlx-lm',model:'local main',loaded:false,visionAvailable:false,imageAvailable:true,imageLoaded:false};
 const observation=deferred<Response>();
 t.mock.method(globalThis,'fetch',async (input:RequestInfo | URL,init?:RequestInit)=>{
  const {pathname}=new URL(String(input));
  if(pathname==='/lifecycle/status')return observation.promise;
  if(pathname==='/ram-police/status')return data(null);
  if(pathname.startsWith('/ai-runtime/capabilities/image/')){
   assert.equal(init?.method,'POST');controlRequests.push(pathname);
   return Response.json({...runtime,imageLoaded:pathname.endsWith('/load')});
  }
  assert.fail('Unexpected local API '+pathname);
 });
 const ui=harness(ModelsView);
 const image=(action:'Load'|'Unload')=>elements(roles()).find(item=>item.props['aria-label']===`${action} Image Generation`);
 const roles=()=>{
  const library=elements(ui.render()).find(item=>item.type===ModelLibraryPanel);
  assert.ok(library);
  const props=library.props as unknown as {sidebar:{roles:(models:ModelLibraryView)=>React.ReactNode}};
  return props.sidebar.roles(view);
 };
 try{
  assert.equal(image('Load'),undefined);
  ui.flush();
  observation.resolve(Response.json({lifecycle:'ready',runtime}));
  await settle();
  const markup=renderToStaticMarkup(roles());
  assert.match(markup,/Vision needs an approved local model/);
  assert.doesNotMatch(markup,/aria-label="Load Vision"/);
  const load=image('Load');
  assert.equal(load?.props.disabled,false);
  load?.props.onClick?.();
  await settle();
  const unload=image('Unload');
  assert.equal(unload?.props.disabled,false);
  unload?.props.onClick?.();
  await settle();
  assert.equal(image('Load')?.props.disabled,false);
  assert.deepEqual(controlRequests,['/ai-runtime/capabilities/image/load','/ai-runtime/capabilities/image/unload']);
  useZeroOS.setState({access:'user',localSeat:false});
  assert.ok(!elements(ui.render()).some(item=>item.props['aria-label']==='Load Image Generation'));
 }finally{
  ui.restore();
  useZeroOS.setState({access:before.access,localSeat:before.localSeat});
  if(previousWindow)Object.defineProperty(globalThis,'window',previousWindow);
  else Reflect.deleteProperty(globalThis,'window');
 }
});

test('Settings shows verified oMLX status without waiting to render the Model library',async()=>{
 const pending=deferred<OmlxInstallationStatus>();
 let next=pending.promise;
 const client={...modelLibraryApi,read:async()=>view,readOmlxStatus:()=>next};
 const panel=harness(()=>ModelLibraryPanel({client}));
 try{
  panel.render();panel.flush();await settle();
  const markup=renderToStaticMarkup(panel.render());
  assert.match(markup,/Approved models/);
  assert.doesNotMatch(markup,/Checking local folders|oMLX/);
  pending.resolve({installedVersion:'0.8.2'});await settle();
  assert.match(renderToStaticMarkup(panel.render()),/oMLX · Installed · 0\.8\.2/);
  next=Promise.resolve({installedVersion:null});
  const refresh=elements(panel.render()).find(item=>item.props.children==='Refresh models');
  assert.ok(refresh?.props.onClick);
  refresh.props.onClick();await settle();
  assert.match(renderToStaticMarkup(panel.render()),/oMLX · Not available on this computer/);
 }finally{panel.restore();}
});

test('Prerequisites shows observed versions, dates and status with a read-only action',()=>{
 const media = {...mlx, mediaLibraries: {'mlx-vlm':'0.6.17', mflux:'0.19.1'}};
 const markup=renderToStaticMarkup(<PrerequisitesStatusPanel observations={{mlx:media,omlx}} onRefresh={()=>{}}/>);
 assert.match(markup,/Vision library<\/dt><dd>MLX-VLM 0\.6\.17/);
 assert.match(markup,/Imagine library<\/dt><dd>mflux 0\.19\.1/);
 assert.match(markup,/MLX 0\.32\.4 · MLX LM 0\.32\.2/);
 assert.match(markup,/Verified[\s\S]*oMLX 0\.8\.2/);
 assert.match(markup,/>Detected<[\s\S]*2026/);
 assert.equal(markup.match(/<button/g)?.length,1);
 assert.match(markup,/>Check again</);
 assert.match(markup,/>Last checked</);
 assert.doesNotMatch(markup,/Last updated|\/Applications\//);
 const absent: RuntimePrerequisite={component:'omlx',state:'missing',versions:[],detectedAt:null};
 const missing=renderToStaticMarkup(<PrerequisitesStatusPanel observations={{mlx,omlx:absent}}
   checks={{omlx:{installed:absent,approvedVersions:omlx.versions,comparison:'unknown'}}} onRefresh={()=>{}}/>);
 assert.match(missing,/Not installed[\s\S]*Installed version<\/dt><dd>Not installed/);
 assert.match(missing,/Last checked<\/dt><dd>—/);
 assert.match(missing,/mflux could not be confirmed/);
 assert.match(missing,/This optional component isn’t installed/);
 assert.doesNotMatch(missing,/Verified|Could not compare installed versions/);
});

test('Prerequisites checks approved versions only when requested and explains separate oMLX management',async()=>{
 const checked:string[]=[];
 const read=async (key:RuntimeComponent)=>key==='mlx'?mlx:omlx;
 const check=async (key:RuntimeComponent):Promise<RuntimeReleaseCheck>=>{
   checked.push(key);
   const installed=await read(key);
   return {installed,approvedVersions:installed.versions,comparison:'matches'};
 };
 const panel=harness(()=>PrerequisitesSettings({read,check}));
 try {
   panel.render();panel.flush();await settle();
   assert.deepEqual(checked,[]);
   panel.render().props.onRefresh();panel.render();panel.flush();await settle();
   assert.deepEqual(checked,['mlx','omlx']);
   const markup=renderToStaticMarkup(panel.render());
   assert.match(markup,/Approved versions[\s\S]*Matches this release/);
   assert.match(markup,/oMLX is managed separately/);
 } finally {panel.restore();}
});

test('each Prerequisites read settles independently and stale delivery is cancelled',async()=>{
 const pending=deferred<RuntimePrerequisite>();
 const signals:AbortSignal[]=[];
 const requests:string[]=[];
 const panel=harness(()=>PrerequisitesSettings({read(key,signal){
   assert.ok(signal);
   signals.push(signal);
   requests.push(key);
   return key==='mlx'?Promise.resolve(mlx):pending.promise;
 }}));
 try {
   panel.render();panel.flush();await settle();
   assert.deepEqual(requests,['mlx','omlx']);
   const markup=renderToStaticMarkup(panel.render());
   assert.match(markup,/MLX 0\.32\.4[\s\S]*oMLX[\s\S]*Checking…/);
   assert.match(markup,/<button[^>]*disabled=""[^>]*aria-busy="true"[^>]*>Checking…<\/button>/);
   const count=panel.updates();
   panel.unmount();
   assert.ok(signals.every(signal=>signal.aborted));
   pending.resolve(omlx);await settle();
   assert.equal(panel.updates(),count);
 } finally {panel.restore();}
});

test('Prerequisites tab belongs to local Mac Admin Settings',async()=>{
 const {SettingsView}=await import('../src/components/zeroos/workspace');
 const {useZeroOS}=await import('../src/lib/zeroos/store');
 const before=useZeroOS.getState();
 useZeroOS.setState({access:'user',localSeat:false,projectNavigationTarget:null});
 const view=harness(SettingsView);
 const tab=()=>elements(view.render()).find(item=>item.type==='button'&&words(item.props.children)==='Prerequisites');
 try {
   assert.equal(tab(),undefined);
   useZeroOS.setState({localSeat:true});
   assert.ok(tab()?.props.onClick);
   tab()?.props.onClick?.();
   assert.ok(elements(view.render()).some(item=>item.type===PrerequisitesSettings));
   useZeroOS.setState({localSeat:false});
   assert.ok(!elements(view.render()).some(item=>item.type===PrerequisitesSettings));
 } finally {
   view.restore();
   useZeroOS.setState({access:before.access,localSeat:before.localSeat,projectNavigationTarget:before.projectNavigationTarget});
 }
});

test('Model Tester separates verified test counts from incomplete tasks and no receipt',()=>{
 const example:ModelTesterScore={
  role:'coding',modelId:'approved',modelName:'Qwen 9B',fixtureId:'N1',fixtureName:'To-do app',
  finished:true,passed:false,steps:12,timeMs:12_500,
  checks:{passed:1,failed:2,total:3,complete:true},tests:{passed:2,failed:1,total:3,status:'failed'},
  measuredAt:'2026-11-21T09:00:00Z',error:null,
 };
 const markup=renderToStaticMarkup(<ModelTesterScores scores={[
  example,
  {...example,fixtureId:'R5',fixtureName:'Clamp',finished:false,tests:null},
 ]}/>);
 assert.match(markup,/>Project tests<\/th>/);
 assert.match(markup,/1 of 3 independent checks passed/);
 assert.match(markup,/2 passed · 1 failed/);
 assert.match(markup,/Didn’t finish[\s\S]*No test receipt/);
 assert.match(markup,/12.5 s/);
});

test('Model Tester keeps paused scores visible, blocks Start and explains lifecycle recovery', async () => {
  const hello: ModelTesterScore = {
    modelId: approved.id, modelName: approved.name, role: 'coding', fixtureId: 'hello', fixtureName: 'Hello World website',
    finished: true, passed: true, steps: 3, timeMs: 67_200, measuredAt: '2026-11-29T09:00:00Z', error: null,
    checks: { passed: 2, failed: 0, total: 2, complete: true }, tests: null,
  };
  let status: ModelTesterView = {run: null, scores: [hello], error: null};
  const client = {...modelLibraryApi, read: async () => view, readOmlxStatus: async () => ({installedVersion: null}),
    readTester: async () => status, updateTester: async () => assert.fail('Refresh must never start another model run')};
  const panel = harness(() => ModelLibraryPanel({client}));
  try {
    panel.render(); panel.flush(); await settle();
    const tester = elements(panel.render()).find(e => 'models' in e.props && 'client' in e.props);
    assert.ok(tester && typeof tester.type === 'function');
    const testerProps = tester.props;
    const component = tester.type as (props: typeof testerProps) => React.ReactElement;
    const rendered = harness(() => component(testerProps));
    try {
      rendered.render(); rendered.flush(); await settle();
      const checkbox = elements(rendered.render()).find(e => e.type === 'input' && 'onChange' in e.props);
      assert.ok(checkbox);
      (checkbox.props as {onChange: (event: {currentTarget: {checked: boolean}}) => void}).onChange({currentTarget:{checked:true}});
      const button = (label: string) => elements(rendered.render()).find(e => e.props.children === label && e.props.onClick);
      assert.equal(button('Start tests')?.props.disabled, false);
      status = {...status, error: 'Model Tester could not confirm that its work stopped. The tester paused for safety.'};
      button('Refresh results')?.props.onClick?.(); await settle();
      assert.equal(button('Start tests')?.props.disabled, true);
      assert.equal(button('Refresh results')?.props.disabled, false);
      const markup = renderToStaticMarkup(rendered.render());
      assert.match(markup, /Review and run recovery/);
      assert.match(markup, /Hello World website/);
      assert.match(markup, /2 of 2 independent checks passed/);
      status = {...status, error: null};
      button('Refresh results')?.props.onClick?.(); await settle();
      assert.equal(button('Start tests')?.props.disabled, false);
      assert.doesNotMatch(renderToStaticMarkup(rendered.render()), /Review and run recovery/);
      status = {...status, error: 'Model Tester could not finish. Check that the selected models are available and fit this computer.'};
      button('Refresh results')?.props.onClick?.(); await settle();
      assert.equal(button('Start tests')?.props.disabled, false, 'an ordinary model error does not require lifecycle recovery');
      assert.doesNotMatch(renderToStaticMarkup(rendered.render()), /Review and run recovery/);
    } finally { rendered.restore(); }
  } finally { panel.restore(); }
});

function mountModelMenuDocument(t: import('node:test').TestContext) {
 const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
 Object.defineProperty(globalThis,'document',{configurable:true,value:new EventTarget()});
 t.after(()=>{
  if(previous)Object.defineProperty(globalThis,'document',previous);
  else Reflect.deleteProperty(globalThis,'document');
 });
}

test('Coding model popover points to Settings → Models when no choices are available',async t=>{
 mountModelMenuDocument(t);
 let getChoices:()=>Promise<CodingModelChoices>=async()=>({models:[],assignment:null,override:null,selectionRevision:view.selectionRevision,autoPick:false});
 let scope='empty';
 const presenter=harness(()=>CodingModelMenu({scope,enabled:true,busy:false,read:()=>getChoices(),choose:async()=>choices}));
 try{
  presenter.render();presenter.flush();await settle();
  assert.match(words(presenter.render()),/Approve a model in zeroOS under Settings → Models/);
  scope='error';
  getChoices=async()=>{throw Error('unavailable');};
  presenter.render();presenter.flush();await settle();
  assert.match(words(presenter.render()),/Check Settings → Models in zeroOS/);
 }finally{presenter.restore();}
});

test('Coding model popover refreshes per chat, with no stale label during a switch',async t=>{
 mountModelMenuDocument(t);
 let scope='first',current:CodingModelChoices={...choices,override:approved.id};
 const calls:Array<string|null>=[];
 const presenter=harness(()=>CodingModelMenu({scope,enabled:true,busy:false,read:async()=>current,choose:async (id,revision)=>{
  assert.equal(revision,current.selectionRevision);
  calls.push(id);return {...choices,override:id};
 }}));
 try{
  presenter.render();presenter.flush();await settle();
  assert.ok(elements(presenter.render()).some(item=>item.props['aria-label']==='Coding model · Qwen 9B'));
  const unavailable=elements(presenter.render()).find(item=>item.type==='button'&&words(item).includes('Coder 14B'));
  assert.equal(unavailable?.props.disabled,true);
  const clear=elements(presenter.render()).find(item=>item.type==='button'&&words(item).includes('Use Coding default'));
  clear?.props.onClick?.();await settle();
  assert.deepEqual(calls,[null]);

  scope='second';current={...choices,assignment:null};
  assert.ok(elements(presenter.render()).some(item=>item.props['aria-label']==='Coding model'));
  presenter.flush();await settle();
  assert.match(words(presenter.render()),/No Coding default/);
 }finally{presenter.restore();}
});

test('a Coding draft can reselect the same model when its displayed revision changed',async t=>{
 mountModelMenuDocument(t);
 let staged={id:approved.id,selectionRevision:'a'.repeat(64)};
 const sent:Array<{id:string|null;selectionRevision:string}>=[];
 const presenter=harness(()=>CodingModelMenu({scope:'draft',enabled:true,busy:false,stagedModel:staged,read:async()=>choices,
  choose:async(id,selectionRevision)=>{
   sent.push({id,selectionRevision});
   if(id)staged={id,selectionRevision};
   return null;
  }}));
 const option=()=>elements(presenter.render()).find(item=>item.type==='button'&&words(item).includes(approved.name)
  &&!words(item).includes('Use Coding default'));
 try{
  presenter.render();presenter.flush();await settle();
  assert.equal(option()?.props.disabled,false);
  option()?.props.onClick?.();await settle();
  assert.deepEqual(sent,[{id:approved.id,selectionRevision:choices.selectionRevision}]);
  assert.equal(option()?.props.disabled,true);
 }finally{presenter.restore();}
});

test('a fresh Coding draft binds the choice once after creating the chat and before dispatching Send',async t=>{
 const f=await conversationFixture();
 const recorded:string[]=[];
 const models=new Map<string,string|null>();
 const client=new ConversationClient(async(input,init)=>{
  const url=new URL(String(input)),payload=init?.body?JSON.parse(String(init.body)):null;
  recorded.push(url.pathname);
  if(url.pathname==='/conversations/create'){
   const current=f.workspace();
   const conversationId='new-coding';
   f.setWorkspace({...current,revision:current.revision+1,conversations:[{
    id:conversationId,title:'New chat',experience:'zer0',messages:[],createdAt:1,updatedAt:1,
   }]});
   return data({conversationId,revision:current.revision+1});
  }
  if(url.pathname==='/conversations/models'){
   assert.equal(url.searchParams.get('experience'),'zer0');
   if(payload){
    assert.equal(payload.access,'user');
    assert.equal(payload.conversationId,'new-coding');
    assert.equal(payload.selectionRevision,choices.selectionRevision);
    models.set(payload.conversationId,payload.modelId);
   }
   return data({...choices,override:models.get(payload?.conversationId??url.searchParams.get('conversationId')??'')??null});
  }
  return f.fetcher(input,init);
 });
 const chat=new ConversationController(f.navigation,f.build,client);
 t.after(()=>{chat.dispose();f.dispose();});
 await chat.refresh();
 assert.equal(await chat.selectCodingModel(null,approved.id,choices.selectionRevision),null);
 assert.deepEqual(chat.getSnapshot().draftCodingModel,{id:approved.id,selectionRevision:choices.selectionRevision});
 assert.equal(recorded.filter(value=>value==='/conversations/models').length,0);
 f.navigation.setDraft('Build a to-do app');
 await chat.send();
 assert.equal(models.get('new-coding'),approved.id);
 assert.equal(chat.getSnapshot().draftCodingModel,undefined);
 assert.ok(recorded.indexOf('/conversations/create')<recorded.indexOf('/conversations/models'));
 assert.ok(recorded.indexOf('/conversations/models')<recorded.indexOf('/conversations/save'));
 assert.ok(recorded.indexOf('/conversations/save')<recorded.indexOf('/conversations/route'));
 assert.equal(recorded.filter(value=>value==='/conversations/models').length,1);
});

test('Coding reply keeps its own model when the model menu changes and copies only answer text',async t=>{
 const f=await conversationFixture();t.after(()=>f.dispose());
 mountModelMenuDocument(t);
 const assigned={...approved,id:'coder',name:'Coder 14B'};
 const models={...choices,assignment:assigned.id,models:[assigned,approved]};
 const reply:ChatMessage={id:'answer',role:'assistant',createdAt:2,capability:'chat',provenanceOrigin:'server-recorded',content:'Use map().',model:'Qwen3-8B',completionReason:'eos'};
 const row={id:'code',experience:'zer0' as const,title:'Types',createdAt:1,updatedAt:2,messages:[
  {id:'question',role:'user' as const,createdAt:1,content:'Which method?',model:'Untrusted'},reply,
 ]};
 f.setWorkspace({...f.workspace(),conversations:[row],currentId:row.id});
 await f.chat.refresh();await f.chat.select(row.id);
 const props=()=>({chat:f.chat,state:f.chat.getSnapshot(),build:f.build,buildState:f.build.getSnapshot()});
 const page=()=>renderToStaticMarkup(<ConversationWorkspace {...props()}/>);
 const menu=harness(()=>CodingModelMenu({scope:row.id,enabled:true,busy:false,read:async()=>models,choose:async id=>({...models,override:id})}));
 try{
  menu.render();menu.flush();await settle();
  const selected=()=>words(elements(menu.render()).find(e=>e.type==='summary'));
  assert.match(selected(),/Coder 14B/);
  const first=page();
  assert.match(first,/data-message-id="answer"[^>]*>.*data-transcript-noncontent="">Model · Qwen3-8B<\/p>/s);
  assert.equal(first.match(/Model · /g)?.length,1);
  assert.doesNotMatch(first,/Untrusted|Coder 14B/);
  const button=elements(menu.render()).find(e=>e.type==='button'&&words(e).includes('Qwen 9B'));
  button?.props.onClick?.();await settle();
  assert.match(selected(),/Qwen 9B/);
  await f.chat.refresh();
  assert.equal(page(),first);
  const copies=elements(ConversationWorkspace(props())).filter(e=>e.type===CopyText);
  assert.deepEqual(copies.map(e=>(e.props as {text:string}).text),[reply.content]);
 }finally{menu.restore();}
});

test('Coding reply withholds missing, unsafe and non-inference labels and leaves ordinary Chat alone',async t=>{
 const f=await conversationFixture();t.after(()=>f.dispose());
 const reply:ChatMessage={id:'answer',role:'assistant',createdAt:2,capability:'chat',provenanceOrigin:'server-recorded',content:'Use map().',model:'Qwen3-8B',completionReason:'eos'};
 const page=(patch:Partial<ChatMessage>,experience:'zer0'|'zeroos'='zer0',stale=false)=>{
  const row={id:'thread',title:'Types',createdAt:1,updatedAt:2,experience,messages:[{...reply,...patch}]};
  const state={...f.chat.getSnapshot(),experienceForNew:experience,selectedId:row.id,stale,workspace:{...f.workspace(),conversations:[row]}};
  return renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={state} build={f.build} buildState={f.build.getSnapshot()}/>);
 };
 assert.match(page({model:'Coder 14B'}),/Model · Coder 14B/);
 for(const model of [undefined,'','  ','unknown','unselected','/opt/models/private','folder/private','C:\\Temp\\private','token=private','model\nprivate','model\u202eprivate','x'.repeat(121)])
  assert.doesNotMatch(page({model}),/Model ·|private/);
 for(const patch of [{error:'failed'},{provenanceOrigin:undefined},{completionReason:undefined},{completionReason:undefined,recallSources:[],thinkingHidden:false},{assetId:'asset_img_1'}])
  assert.doesNotMatch(page(patch),/Model ·/);
 assert.doesNotMatch(page({},'zer0',true),/Model ·/);
 assert.doesNotMatch(page({},'zeroos'),/Model ·/);
});

test('Coding reply and Build each show their own model once in one conversation',async t=>{
 const f=await conversationFixture();t.after(()=>f.dispose());
 const task=conversationView('build',{status:'merged',inference:{engine:'mlx',fellBack:false,modelName:'Coder 14B'},
  draft:{id:'draft',access:'user',headId:'build',conversationId:'code',revision:1}});
 const messages:ChatMessage[]=[
  {id:'answer',role:'assistant',createdAt:1,content:'Use map().',capability:'chat',provenanceOrigin:'server-recorded',model:'Qwen3-8B',completionReason:'length'},
  {id:'build-turn',role:'user',createdAt:2,content:'Build the page',workRef:{version:1,requestId:'request',taskId:'build',draftId:'draft',expectedDraftRevision:0,userTextSha256:'0'.repeat(64)}},
 ];
 const row={id:'code',experience:'zer0' as const,title:'Types',createdAt:1,updatedAt:2,messages};
 const state={...f.chat.getSnapshot(),selectedId:row.id,stale:false,workspace:{...f.workspace(),conversations:[row]}};
 const page=renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={state} build={f.build} buildState={{...f.build.getSnapshot(),task,stale:false}}/>);
 assert.deepEqual(page.match(/Model · [^<]*/g),['Model · Qwen3-8B','Model · Coder 14B']);
});

test('More checks uses the model actually recorded by inference and hides it when the observation is stale',async t=>{
 const f=await conversationFixture();
 t.after(()=>f.dispose());
 const task=conversationView('done',{status:'merged',inference:{engine:'omlx',fellBack:false,modelName:'Qwen 9B',modelReason:'Used this chat’s model.'}});
 const state={...f.build.getSnapshot(),task,stale:false};
 const observed=renderToStaticMarkup(<ResultCard build={f.build} state={state}/>);
 assert.match(observed,/More checks[\s\S]*Engine · oMLX[\s\S]*Model · Qwen 9B[\s\S]*Used this chat’s model/);
 const stale=renderToStaticMarkup(<ResultCard build={f.build} state={{...state,stale:true}}/>);
 assert.doesNotMatch(stale,/Qwen 9B|Used this chat/);
});

test('first authenticated model offer shows exact roles, obtains a new choice, and confirms only the displayed proposal',async t=>{
  const {FirstRunModelOffer}=await import('../src/components/zeroos/models/FirstRunModelOffer');
  const chat={id:'a'.repeat(64),name:'Synthetic Chat',variant:'small',revision:'a'.repeat(40)};
  const coding={id:'b'.repeat(64),name:'Synthetic Coder',variant:'medium',revision:'b'.repeat(40)};
  const offers:unknown[]=[];
  t.mock.method(modelLibraryApi,'offer',async (choice?:Parameters<typeof modelLibraryApi.offer>[0])=>{
    offers.push(choice);
    return {state:'offer' as const,offerId:choice?'second':'first',digest:choice?'two':'one',
      chat,coding:choice?coding:chat,choices:{chat:[chat],coding:[chat,coding]}};
  });
  const confirmations:unknown[]=[];
  t.mock.method(modelLibraryApi,'confirm',async(id:string,digest:string)=>{
    confirmations.push([id,digest]);return {state:'saved' as const,chat:'cold' as const};
  });
  const ui=harness(FirstRunModelOffer);
  t.after(()=>ui.restore());
  assert.equal(ui.render(),null);ui.flush();await settle();
  let view=ui.render();
  assert.match(words(view),/Synthetic Chat \(small\) is estimated to fit this computer. Use it for Chat and Coding/);
  const click=(text:string)=>elements(view).find(e=>e.type==='button' && words(e)===text)!.props.onClick!();
  click('Choose another model');
  view=ui.render();
  const select=elements(view).filter(e=>e.type==='select')[1];
  (select.props as unknown as {onChange:(e:{target:{value:string}})=>void}).onChange({target:{value:coding.id}});
  await settle();
  view=ui.render();
  assert.match(words(view),/Synthetic Coder \(medium\) for Coding/);
  assert.deepEqual(offers,[undefined,{chatId:chat.id,codingId:coding.id}]);
  assert.deepEqual(confirmations,[]);
  click('Approve and use');await settle();
  assert.deepEqual(confirmations,[['second','two']]);
  assert.match(words(ui.render()),/Choice saved\. Chat is waiting to load/);
});

test('first Open with an empty release shows no prompt or confirmation',async t=>{
  const {FirstRunModelOffer}=await import('../src/components/zeroos/models/FirstRunModelOffer');
  t.mock.method(modelLibraryApi,'offer',async()=>({state:'no-qualified-model'}));
  const ui=harness(FirstRunModelOffer);
  try {assert.equal(ui.render(),null);ui.flush();await settle();assert.equal(ui.render(),null);}
  finally {ui.restore();}
});

test('deferring a displayed proposal keeps it dismissed on the next Open',async t=>{
  const {FirstRunModelOffer}=await import('../src/components/zeroos/models/FirstRunModelOffer');
  const store=new Map<string,string>(), old=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:{getItem:(k:string)=>store.get(k),setItem:(k:string,v:string)=>store.set(k,v)}});
  t.after(()=>{if(old)Object.defineProperty(globalThis,'localStorage',old);else Reflect.deleteProperty(globalThis,'localStorage');});
  const chat={id:'a'.repeat(64),name:'Synthetic Chat',variant:'small',revision:'a'.repeat(40)};
  t.mock.method(modelLibraryApi,'offer',async()=>({state:'offer',offerId:'one',digest:'digest',chat,coding:null,choices:{chat:[chat],coding:[]}}));
  const first=harness(FirstRunModelOffer);
  try {
    first.render();first.flush();await settle();
    elements(first.render()).find(e=>e.type==='button'&&words(e)==='Not now')!.props.onClick!();
    assert.equal(first.render(),null);
  } finally { first.restore(); }
  const next=harness(FirstRunModelOffer);
  try { next.render();next.flush();await settle();assert.equal(next.render(),null); }
  finally { next.restore(); }
});

test('an expired offer can be reissued without confirming the former proposal again',async t=>{
  const {FirstRunModelOffer}=await import('../src/components/zeroos/models/FirstRunModelOffer');
  const chat={id:'a'.repeat(64),name:'Synthetic Chat',variant:'small',revision:'a'.repeat(40)};
  let count=0;
  t.mock.method(modelLibraryApi,'offer',async()=>({state:'offer',offerId:String(++count),digest:'digest',chat,coding:null,choices:{chat:[chat],coding:[]}}));
  const attempts:string[]=[];
  t.mock.method(modelLibraryApi,'confirm',async (id:string)=>{attempts.push(id);throw new Error('fixture expiry');});
  const ui=harness(FirstRunModelOffer);
  try {
    ui.render();ui.flush();await settle();
    elements(ui.render()).find(e=>e.type==='button'&&words(e)==='Approve and use')!.props.onClick!();await settle();
    elements(ui.render()).find(e=>e.type==='button'&&words(e)==='Check setup again')!.props.onClick!();
    ui.render();ui.flush();await settle();
    assert.match(words(ui.render()),/Use it for Chat/);
    assert.deepEqual(attempts,['1']);assert.equal(count,2);
  } finally {ui.restore();}
});

test('the confirmed Chat offer names its model only after a ready observation',async t=>{
  const {FirstRunModelOffer}=await import('../src/components/zeroos/models/FirstRunModelOffer');
  const chat={id:'a'.repeat(64),name:'Synthetic Chat',variant:'small',revision:'a'.repeat(40)};
  t.mock.method(modelLibraryApi,'offer',async()=>({state:'offer',offerId:'one',digest:'digest',chat,coding:null,choices:{chat:[chat],coding:[]}}));
  t.mock.method(modelLibraryApi,'confirm',async()=>({state:'saved',chat:'ready'}));
  const ui=harness(FirstRunModelOffer);
  try {
    ui.render();ui.flush();await settle();
    elements(ui.render()).find(e=>e.type==='button'&&words(e)==='Approve and use')!.props.onClick!();await settle();
    assert.match(words(ui.render()),/Chat is ready with Synthetic Chat/);
  } finally {ui.restore();}
});

test('a saved model that exceeds physical memory points to a smaller choice',async t=>{
  const {FirstRunModelOffer}=await import('../src/components/zeroos/models/FirstRunModelOffer');
  const chat={id:'a'.repeat(64),name:'Synthetic Chat',variant:'small',revision:'a'.repeat(40)};
  t.mock.method(modelLibraryApi,'offer',async()=>({state:'offer',offerId:'one',digest:'digest',chat,coding:null,choices:{chat:[chat],coding:[]}}));
  t.mock.method(modelLibraryApi,'confirm',async()=>({state:'saved',chat:'cold',reason:'too-large'}));
  const ui=harness(FirstRunModelOffer);
  try {
    ui.render();ui.flush();await settle();
    elements(ui.render()).find(e=>e.type==='button'&&words(e)==='Approve and use')!.props.onClick!();await settle();
    const notice=words(ui.render());
    assert.match(notice,/Choice saved\. This model does not fit on this computer\. Choose a smaller model in Settings → Models\./);
    assert.doesNotMatch(notice,/waiting to load/i);
  } finally {ui.restore();}
});

test("Models separates memory fit from verified Vision and Imagine eligibility",()=>{
 const unverified={...approved,name:"Qwen2-VL",architecture:"Qwen2VLForConditionalGeneration"};
 const vision={...approved,name:"Qwen3-VL",mediaRole:"vision" as const,id:"supported"};
 const model={...view,mediaSetupAvailable:true,models:[unverified,vision]};
 const markup=renderToStaticMarkup(<ModelLibrarySettings view={model} busy={false} onAction={()=>{}}/>);
 assert.match(markup,/Fits in memory/);
 assert.match(markup,/No verified Vision profile/);
 assert.match(markup,/Qwen3-VL-2B/);
 const options=markup.split('aria-label="Vision default model"')[1].split('</select>')[0];
 assert.doesNotMatch(options,/Qwen2-VL/);
 assert.match(options,/Qwen3-VL/);
 assert.match(markup,/FLUX.2 Klein/);
 assert.match(markup,/Z-Image Turbo/);
 assert.match(markup,/Experimental.*9B.*8-bit/);
 assert.match(markup,/separate.*terms/i);
});

test('a device-only manual model folder explains restart limits before approval',()=>{
 const folder={id:'local',name:'Local',external:false,builtIn:false,available:true,recheckAfterRestart:true};
 const render=(source:typeof folder)=>renderToStaticMarkup(<ModelLibrarySettings
  view={{...view,folders:[source]}} busy={false} onAction={()=>{}}/>);
 assert.match(render(folder),/may need to choose this folder again after restarting your Mac/);
 for(const source of [{...folder,builtIn:true},{...folder,available:false},{...folder,external:true},{...folder,recheckAfterRestart:false}]){
  assert.doesNotMatch(render(source),/may need to choose this folder again/);
 }
});
for(const preferenceStatus of ['default-only','unverified'] as const)test('an unverifiable Coding choice is read-only '+preferenceStatus,async t=>{
 mountModelMenuDocument(t);
 const menu=harness(()=>CodingModelMenu({scope:'test',enabled:true,busy:false,
   read:async()=>({...choices,preferenceStatus,assignment:preferenceStatus==='default-only'?approved.id:null}),choose:async()=>{throw Error('no writes allowed');}}));
 try{
  menu.render();menu.flush();await settle();
  const rendered=menu.render(),text=words(rendered);
  assert.match(text,/verify/i);
  assert.match(text,preferenceStatus==='default-only'?/using the default/i:/saved choice/i);
  assert.equal(elements(rendered).filter(el=>el.type==='button'&&!el.props.disabled).length,0);
 }finally{menu.restore();}
});
for(const staged of [true,false])test('lost workspace proof explains a '+(staged?'pending choice':'disconnected assignment'),async t=>{
 mountModelMenuDocument(t);
 const menu=harness(()=>CodingModelMenu({scope:'new',enabled:true,busy:false,
   stagedModel:staged?{id:approved.id,selectionRevision:choices.selectionRevision}:undefined,
   read:async()=>({...choices,preferenceStatus:'default-only',assignment:disconnected.id}),choose:async()=>{throw Error('no writes');}}));
 try{
  menu.render();menu.flush();await settle();
  const rendered=menu.render(),text=words(rendered);
  assert.doesNotMatch(text,/using the default/i);
  assert.match(text,staged?/pending choice/i:/drive disconnected/i);
  assert.equal(elements(rendered).filter(el=>el.type==='button'&&!el.props.disabled).length,0);
 }finally{menu.restore();}
});

for (const scenario of ['confirmed','held-confirmation','held-write','failed-read','missing-row','new-draft','new-draft-read-first','late-default','late-read-error','refused-bind'] as const)
test('Coding61 confirmation and closed picker '+scenario, async t=>{
 mountModelMenuDocument(t);
 const f=await conversationFixture();
 const events:string[]=[];
 const observations:{at:string;phase:string;confirmed:boolean;notice:string|null;staged:string|null;stored:string|null;label:string;canSend:boolean;hasDraft:boolean}[]=[];
 const selected=new Map<string,string|null>();
 const releaseRead=deferred<void>(),readStarted=deferred<void>();
 const pausedRead=scenario==='late-default'||scenario==='late-read-error';
 const fromDraft=scenario.startsWith('new-draft')||pausedRead||scenario==='refused-bind';
 const small={...approved,id:'chat-8',name:'Local 8B'},large={...approved,id:'chat-14',name:'Local 14B'};
 const started=deferred<void>(),go=deferred<void>(),writing=deferred<void>(),commit=deferred<void>();
 let checking=false,scopeAtSend:string|null=null;
 const client=new ConversationClient(async(input,init)=>{
  const url=new URL(String(input)),body=init?.body?JSON.parse(String(init.body)):null;
  if(url.pathname==='/conversations/create'){
   events.push('create');
   const result=await f.fetcher(input,init);
   checking=true;return result;
  }
  if(url.pathname==='/conversations'&&checking){
   checking=false;events.push('confirm');started.resolve();
   if(scenario==='held-confirmation')await go.promise;
   if(scenario==='failed-read')throw new TypeError('Synthetic response lost');
   if(scenario==='missing-row')return data({workspace:{...f.workspace(),conversations:[]}});
  }
  if(url.pathname==='/conversations/models'){
   const id=body?.conversationId??url.searchParams.get('conversationId');
   if(body){
    events.push('write-override');
    assert.equal(body.modelId,small.id);
    assert.equal(body.conversationId,f.workspace().conversations[0].id);
    if(scenario==='refused-bind')return Response.json({ok:false,error:'Selection changed'},{status:409});
    if(scenario==='held-write'||scenario==='new-draft-read-first'||pausedRead){
     writing.resolve();await commit.promise;
    }
    selected.set(body.conversationId,body.modelId);
   }else events.push(id?'read-by-id':'read-draft');
   const result={...choices,models:[large,small],assignment:large.id,override:selected.get(id)??null};
   if(!body&&id&&pausedRead&&!selected.has(id)){
    readStarted.resolve();await releaseRead.promise;
    if(scenario==='late-read-error')throw new TypeError('Late read failed');
   }
   return data(result);
  }
  if(url.pathname==='/conversations/save')events.push('save');
  if(url.pathname==='/conversations/route'){
   events.push('route');
   scopeAtSend=selected.get(body.conversationId)??null;
  }
  return f.fetcher(input,init);
 });
 const chat=new ConversationController(f.navigation,f.build,client);
 await chat.refresh();
 const dictation=new DictationController(f.navigation);
 const ui=harness(()=>{
  const composer=ConversationComposer({chat,state:chat.getSnapshot(),navigation:f.navigation,
   nav:f.navigation.getSnapshot(),build:f.build,input:{current:null},dictation,
   dictationState:dictation.getSnapshot(),taskState:{readinessLoading:false} as never});
  const menu=elements(composer).find(el=>el.type===CodingModelMenu);
  assert.ok(menu);
  return CodingModelMenu(menu.props as React.ComponentProps<typeof CodingModelMenu>);
 });
 const mount=async()=>{ui.render();ui.flush();await settle();};
 const label=()=>words(elements(ui.render()).find(e=>e.type==='summary')!).trim();
 function observe(at:string){
   const s=chat.getSnapshot();
   observations.push({at,phase:s.phase,confirmed:!!s.selectedId,notice:s.notice,staged:s.draftCodingModel?.id??null,
     stored:selected.get(s.selectedId??'')??null,label:label(),canSend:chat.canSend(),hasDraft:!!f.navigation.getSnapshot().draft});
 }
 const query='What is a counter?';
 try{
  if(!fromDraft){
   const opening=chat.newChat();
   if(scenario==='held-confirmation'){
    await started.promise;await mount();f.navigation.setDraft(query);
    observe('during read');
    assert.equal(chat.canSend(),false);
    await chat.send();
    assert.ok(!events.includes('route'));
    go.resolve();
   }
   await opening;
  }
  await mount();observe('before selection');
  const option=elements(ui.render()).find(e=>e.type==='button'&&words(e).includes(small.name));
  assert.equal(option?.props.disabled,false);
  option?.props.onClick?.();
  f.navigation.setDraft(query);
  if(scenario==='held-write'){
   await writing.promise;observe('pending write');
   assert.equal(chat.canSend(),false);
   await chat.send();
   assert.ok(!events.includes('save')&&!events.includes('route'));
   commit.resolve();
  }
  await settle();
  observe('chosen and typed');
  assert.equal(label(),small.name);
  if(scenario==='failed-read'||scenario==='missing-row'){
   assert.equal(chat.getSnapshot().notice,'Chat unconfirmed. Refresh conversation to check again.');
   await chat.send();
   assert.equal(chat.canSend(),false);assert.ok(!events.includes('route'));
   await chat.refresh();
   await mount();observe('refreshed');
   assert.equal(chat.getSnapshot().selectedId,f.workspace().conversations[0].id);
   assert.equal(f.navigation.getSnapshot().draft,query);assert.equal(label(),small.name);
  }
  assert.equal(chat.canSend(),true);
  const sending=chat.send();
  if(scenario==='new-draft-read-first'||pausedRead){
   await writing.promise;
   await mount();observe('read new id before binding');
   if(pausedRead)await readStarted.promise;else assert.equal(label(),small.name);
   assert.ok(!events.includes('save')&&!events.includes('route'));
   commit.resolve();
  }
  await sending;await mount();observe('after send');
  if(scenario==='refused-bind'){
   assert.equal(f.navigation.getSnapshot().draft,query);
   assert.equal(chat.getSnapshot().draftCodingModel?.id,small.id);
   assert.ok(!events.includes('save')&&!events.includes('route'));
   assert.equal(selected.size,0);return;
  }
  if(pausedRead){
   assert.equal(label(),small.name,'Acknowledged choice should be visible before any prior read resolves');
   releaseRead.resolve();await settle();await mount();observe('late response delivered');
   assert.doesNotMatch(words(ui.render()),/couldn’t be loaded/);
  }
  const closed=label();
  assert.equal(events.filter(s=>s==='create').length,1);
  assert.equal(events.filter(s=>s==='write-override').length,1);
  assert.equal(events.filter(s=>s==='route').length,1);
  assert.ok(events.indexOf('write-override')<events.indexOf('save'));
  assert.ok(events.indexOf('save')<events.indexOf('route'));
  assert.equal(scopeAtSend,small.id);
  const menu=ui.render();
  (menu.props as {onToggle:(event:{currentTarget:{open:boolean}})=>void}).onToggle({currentTarget:{open:true}});
  await mount();observe('opened picker');
  assert.equal(label(),small.name);
  assert.equal(closed,small.name,'Closed picker must agree with the acknowledged model binding');
 }finally{
  t.diagnostic('REPORT '+JSON.stringify({scenario,events,scopeAtSend,observations}));
  go.resolve();commit.resolve();releaseRead.resolve();ui.restore();chat.dispose();f.dispose();
 }
});

test('Coding61 consumes only the matching acknowledgement once, then trusts fresh reads',async t=>{
 mountModelMenuDocument(t);
 const large={...approved,id:'chat-14',name:'Local 14B'};
 const available={...choices,assignment:large.id,models:[large,approved]};
 const saved={...available,override:approved.id};
 let scope='first',enabled=true,current:CodingModelChoices=available,reads=0;
 let draftModelSaved:{conversationId:string;choices:CodingModelChoices}|undefined;
 const presenter=harness(()=>CodingModelMenu({scope,enabled,busy:false,draftModelSaved,
   read:async()=>{reads++;return current;},choose:async()=>available}));
 const label=()=>words(elements(presenter.render()).find(e=>e.type==='summary')!).trim();
 const render=async()=>{presenter.render();presenter.flush();await settle();};
 try{
  await render();assert.equal(label(),large.name);
  draftModelSaved={conversationId:'elsewhere',choices:saved};
  await render();assert.equal(label(),large.name);
  draftModelSaved={conversationId:scope,choices:saved};
  await render();assert.equal(label(),approved.name);assert.equal(reads,1);
  scope='second';await render();assert.equal(label(),large.name);
  scope='first';await render();assert.equal(label(),large.name);
  enabled=false;draftModelSaved={conversationId:scope,choices:saved};
  await render();assert.doesNotMatch(label(),/Local 14B|Qwen 9B/);
  current={...available,models:[],assignment:null,preferenceStatus:'unverified'};
  enabled=true;await render();assert.equal(label(),'Check model');
  assert.equal(reads,4);
 }finally{presenter.restore();}
});
test('only a compatible user folder offers explicit approval of a local fine-tune', () => {
 const model = {...approved,approved:false,architecture:'Image generation pipeline',mediaRole:'image' as const};
 const render = (offer?:string) => renderToStaticMarkup(<ModelLibrarySettings
   view={{...view,models:[{...model,localTransformerOffer:offer}]}} busy={false} onAction={()=>{}}/>);
 assert.doesNotMatch(render(),/Approve fine-tune|Verified Imagine/);
 assert.match(render('b'.repeat(64)),/Approve fine-tune for Qwen 9B/);
 assert.doesNotMatch(render('b'.repeat(64)),/b{64}/);
});
