import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createBuildPreviewOpener,openBuildPreview} from './codingBuildPreview.js';

test('legacy adapters refuse on every platform without invoking checkpoint or runner',async()=>{
 for(const platform of ['darwin','linux','win32'] as const){
  let effects=0;const open=createBuildPreviewOpener(async()=>{effects++;return {stdout:''};},platform);
  await assert.rejects(open({worktree:'/synthetic/app',checkpoint:async()=>{effects++;}}),/Preview.*disabled/i);
  assert.equal(effects,0);
 }
});
test('default opener refuses even substituted input without any property or filesystem access',async()=>{
 const input={get worktree():string{throw new Error('Path accessed');},get checkpoint():()=>Promise<void>{throw new Error('Checkpoint accessed');}};
 await assert.rejects(openBuildPreview(input),/Preview.*disabled/i);
});
