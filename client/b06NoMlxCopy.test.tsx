// Kitty c10 G2 (no MLX on visible surfaces): boot/stop checklist hints, the RAM hint, the Security row,
// the model fallbacks and the Supervisor stage messages use neutral "local model" copy. Wire/protocol
// values (stage labels used as stageMap keys, model ids, provider) are unchanged. No network.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {BootScreen, BootChecklist} from '../src/components/zeroos/BootScreen';
import {ShutdownScreen} from '../src/components/zeroos/ShutdownScreen';
import {useZeroOS,BOOT_STAGES_LIST,STOP_STAGES_LIST,BOOT_HINTS,STOP_HINTS} from '../src/lib/zeroos/store';
const BOOT_HINT='Load the local Chat model, if one is selected';
const STOP_HINT='Local model stops and leaves memory';
const set=(p:Record<string,unknown>)=>{Object.assign(useZeroOS.getInitialState(),p);useZeroOS.setState(p);};
const src=(p:string)=>fs.readFileSync(new URL(`../${p}`,import.meta.url),'utf8');
test('startup and shutdown checklists use their intended stage labels',()=>{
 assert.deepEqual(BOOT_STAGES_LIST,['Supervisor','System','Critical storage','State integrity','Core services','RAM Police','AI runtime','Main Assistant','Reasoning']);
 assert.deepEqual(STOP_STAGES_LIST,['GATE · Stop new work','DRAIN · Park active tasks','DRAIN · Save state','RELEASE · Flush writes','RELEASE · Close services','RELEASE · Unload models','SEAL · Mark clean shutdown']);
 assert.equal(BOOT_HINTS[BOOT_STAGES_LIST.indexOf('AI runtime')],BOOT_HINT);
 assert.equal(STOP_HINTS[STOP_STAGES_LIST.indexOf('RELEASE · Unload models')],STOP_HINT);
});
test('MLX: the starting checklist shows the neutral hint and no MLX',()=>{
 set({lifecycle:'starting',lifecycleRequest:'start',bootIndex:0});
 const html=renderToStaticMarkup(<BootScreen/>);
 assert.ok(html.includes(BOOT_HINT),'boot hint');assert.doesNotMatch(html,/MLX/i);
});
test('startup shows only observed stages and keeps an unloaded model waiting',()=>{
 const html=renderToStaticMarkup(<BootChecklist boot={{lifecycle:'starting',message:'Checking Core services',bootStages:[
   {name:'Security',state:'ready',message:'Placeholder'},
   {name:'Unknown stage',state:'ready',message:'Not displayed'},
   {name:'System',state:'ready',message:'System checked'},
   {name:'Core services',state:'running',message:'Checking'},
   {name:'AI runtime',state:'waiting',message:'No local Chat model is selected.'},
 ]}}/>);
 assert.match(html,/1<!--.*?--> of <!--.*?-->9<!--.*?--> ready|1 of 9 ready/);
 assert.match(html,/data-stage-name="AI runtime"(?:(?!<\/li>)[\s\S])*data-stage-label[^>]*>Waiting/);
 assert.match(html,/data-stage-name="Supervisor"(?:(?!<\/li>)[\s\S])*data-stage-label[^>]*>Queued/);
 assert.doesNotMatch(html,/data-stage-name="(?:Security|Unknown stage)"/);
 assert.match(html,/translateX\(-78%\)/);
});
test('MLX: the stopping checklist shows the neutral hint and no MLX',()=>{
 set({lifecycle:'stopping',lifecycleRequest:'stop',stopIndex:0,shutdownHandoff:new Promise(()=>{})});
 const html=renderToStaticMarkup(<ShutdownScreen/>);
 assert.match(html,/Shutting down zeroOS/);assert.ok(html.includes(STOP_HINT),'stop hint');assert.doesNotMatch(html,/MLX/i);
});
test('MLX: RAM hint, Security row and unobserved models use neutral copy',()=>{
 const ram=src('src/components/zeroos/system/RamPolice.tsx'),sec=src('src/components/zeroos/system/Security.tsx'),ws=src('src/components/zeroos/workspace.tsx');
 assert.ok(ram.includes('`macOS unified-memory sample · local model process memory not separated`'));assert.doesNotMatch(ram,/macOS unified-memory sample[^`\n]*MLX/);
 assert.ok(sec.includes('<Row label="Model sources" value="Fixed local model identifiers" />'));assert.doesNotMatch(sec,/MLX/);
 assert.ok(ws.includes('observedChat?.model?.replace(/^mlx-community\\//, "")'),'observed model names omit the vendor prefix');
 assert.ok(ws.includes('observedChat?.selection === "unset" ? "No model selected" : "Model status unavailable"'));
 assert.ok(ws.includes('mediaRole("Vision", runtime?.visionModel'));
 assert.ok(ws.includes('mediaRole("Image Generation", runtime?.imageModel'));
 assert.doesNotMatch(ws,/"(?:Qwen|FLUX)[^"\n]*"/);
});
test('MLX: Supervisor stage messages shown in the checklist are neutral',()=>{
 const sup=src('server/supervisor.ts'),boot=src('server/bootstrap.ts');
 assert.ok(sup.includes('message: `Local model runtime ready · ${loaded.model} · Model Ledger updated`,'));
 assert.ok(sup.includes('message: "Local model stopped · no longer in memory",'));
 assert.ok(boot.includes('message: `Local model runtime ready · ${loaded.model}`,'));
 for(const s of [sup,boot])assert.doesNotMatch(s,/message: [`"'][^`"']*MLX/);
});

test('OFF tells users and advanced users to wait for the administrator',()=>{
 for(const access of ['user','advanced']) {
  set({lifecycle:'off',lifecycleRequest:null,access,localSeat:false});
  const html=renderToStaticMarkup(<BootScreen/>);
  assert.match(html,/Waiting for the administrator to start zeroOS\./);
  assert.doesNotMatch(html,/<button[^>]*>Start zeroOS<\/button>/);
 }
});
test('OFF retains Start for an administrator and the local Mac seat',()=>{
 for(const seat of [{access:'admin',localSeat:false},{access:'user',localSeat:true}]) {
  set({lifecycle:'off',lifecycleRequest:null,...seat});
  const html=renderToStaticMarkup(<BootScreen/>);
  assert.match(html,/<button[^>]*>Start zeroOS<\/button>/);
  assert.doesNotMatch(html,/Waiting for the administrator/);
 }
});
