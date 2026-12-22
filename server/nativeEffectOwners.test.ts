import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {NativeEffectGate, effectDescriptor} from './nativeEffects.js';
test('enabled owner refuses missing admission; disabled is explicit; binding is once-only',async()=>{
 const gate=new NativeEffectGate();const effect=effectDescriptor('storage.eject','/dev/disk9','Eject synthetic device.',{device:9});
 gate.bind({get state(){return 'ready';}});
 await assert.rejects(gate.confirm(effect),/authority/);
 assert.throws(()=>gate.bind({state:'disabled'}));
 let count=0;const permit=await gate.confirm(effect,async()=>({consume:()=>{count++;}}));permit.consume(effect);assert.equal(count,1);
 const disabled=new NativeEffectGate();disabled.bind({state:'disabled'});const p=await disabled.confirm(effect);p.consume(effect);assert.throws(()=>p.consume(effect));
});

test('enabled direct root helpers cannot bypass the confirmed change owner',async()=>{
 const {nativeEffects}=await import('./nativeEffects.js');const roots=await import('./dataRoot.js');nativeEffects.bind({state:'ready'});
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'native-root-gate-'));
 try {for(const action of [roots.create,roots.adopt,roots.repair])await assert.rejects(action(path.join(dir,'target')),/Native root/);
 await assert.rejects(roots.move(path.join(dir,'a'),path.join(dir,'b'),{lifecycle:'off'}),/Native root/);}
 finally{await fs.rm(dir,{recursive:true,force:true});}
});
