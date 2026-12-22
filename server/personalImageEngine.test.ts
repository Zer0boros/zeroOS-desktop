import test,{mock} from 'node:test';
import assert from 'node:assert/strict';

let eligible=true,state:'idle'|'starting'|'ready'='idle';
let accepting=true,begun=0,ended=0,calls=0,failure:Error|undefined;
class OptionalModelCapacityError extends Error {}
mock.module(new URL('./mlxRuntime.js',import.meta.url).href,{namedExports:{
 personalImageEligibility:()=>eligible,personalImageEngineState:()=>state,OptionalModelCapacityError,
 personalImageAIRuntime:async(_prompt:string,_signal:AbortSignal,check:()=>void)=>{calls++;check();if(failure)throw failure;return Buffer.alloc(3);},
 // 205 S6: semanticRecall (loaded through personalImagine) imports the shared mapped-release check from mlxRuntime.
 mappedReleaseFolder:()=>undefined,resolveMlxInterpreter:()=>{throw new Error('No interpreter in this test');},
}});
mock.module(new URL('./supervisor.js',import.meta.url).href,{namedExports:{
 canAcceptAIRequests:()=>accepting,beginAIRequest:()=>{if(!accepting)return false;begun++;return true;},endAIRequest:()=>{ended++;},
}});
const {residentPersonalImageEngine:engine}=await import('./personalImageEngine.js');
const {PersonalImagineCapacityError,PersonalImagineUnavailableError}=await import('./personalImagine.js');

test('host Imagine projects read-only eligibility, preparation and residency while READY',async()=>{
 assert.equal(engine.ready(),true);assert.equal(engine.state?.(),'idle');assert.equal(calls,0,'gallery eligibility never loads');
 state='starting';assert.equal(engine.ready(),true);assert.equal(engine.state?.(),'starting');
 state='ready';assert.equal(engine.state?.(),'ready');
 eligible=false;assert.equal(engine.ready(),false);eligible=true;
 accepting=false;assert.equal(engine.ready(),false);assert.equal(engine.state?.(),'idle');await assert.rejects(engine.generate('x',new AbortController().signal,()=>{}),PersonalImagineUnavailableError);assert.equal(begun,0);accepting=true;
 await engine.generate('x',new AbortController().signal,()=>{});assert.equal(begun,1);assert.equal(ended,1);
 failure=new OptionalModelCapacityError('private host policy detail');
 await assert.rejects(engine.generate('x',new AbortController().signal,()=>{}),(e:unknown)=>e instanceof PersonalImagineCapacityError&&!e.message.includes('private'));
 failure=Error('private model path');await assert.rejects(engine.generate('x',new AbortController().signal,()=>{}),(e:unknown)=>e instanceof PersonalImagineUnavailableError&&!e.message.includes('private'));
 assert.equal(begun,3);assert.equal(ended,3);
 const previous=calls;await assert.rejects(engine.generate('x',new AbortController().signal,()=>{throw Error('grant changed');}),/grant changed/);assert.equal(calls,previous);
});
