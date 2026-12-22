import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const execute=promisify(execFile);
for(const [enabled,scope]of [[false,'preview'],[true,'production'],[true,'preview'],[true,null]] as const)test(`capture diagnostics enabled=${enabled}, scope=${scope} preserve ownership`,async()=>{
 const source=`import assert from 'node:assert/strict';import {mock} from 'node:test';const url=${JSON.stringify(new URL('./identitySelection.ts',import.meta.url).href)};mock.module(${JSON.stringify(new URL('./stateIntegrity.ts',import.meta.url).href)},{exports:{markSessionRunning:()=>{throw Error('Unexpected marker write in running-mode diagnostic fixture');}}});const selected=await import(url);mock.module(url,{exports:{...selected,requiredIdentityBinding:()=>(${scope?JSON.stringify({selection:{scope}}):'null'})}});const {OrdinaryOperations}=await import(${JSON.stringify(new URL('./ordinaryOperations.ts',import.meta.url).href)});
 const operations=new OrdinaryOperations();operations.open('running');const owner=operations.acquire(),other=operations.acquire(),released=operations.acquire();released.release();const gate=operations.beginCapture(owner);
 await assert.rejects(gate.drain(1),/capture deadline/);assert.equal(operations.hasWork(),true);gate.release();const next=operations.acquire();assert.ok(next);next.release();other.release();owner.release();assert.equal(operations.hasWork(),false);`;
 const env={...process.env};delete env.ZEROOS_PREVIEW_BACKUP_DIAGNOSTICS;if(enabled)env.ZEROOS_PREVIEW_BACKUP_DIAGNOSTICS='1';
 const result=await execute(process.execPath,['--experimental-test-module-mocks','--import',fileURLToPath(new URL('../node_modules/tsx/dist/loader.mjs',import.meta.url)),'--input-type=module','--eval',source],{env,maxBuffer:65536});
 const lines=result.stderr.split('\n').filter(line=>line.startsWith('[backup-capture-drain] '));assert.equal(lines.length,enabled&&scope==='preview'?1:0);
 if(enabled&&scope==='preview'){const value=JSON.parse(lines[0].slice('[backup-capture-drain] '.length));assert.equal(value.held.length,1);assert.equal(value.held[0].kind,'ordinary');assert.ok(value.held[0].heldMs>=0);assert.deepEqual(Object.keys(value.held[0]).sort(),['callsite','heldMs','kind']);assert.doesNotMatch(lines[0],/\/private|\/Users|file:|http:|token|secret|body|dataRoot/);}
});
