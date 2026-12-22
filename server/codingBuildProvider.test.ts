import assert from 'node:assert/strict';
import { test } from 'node:test';
import { verifyCallerWire } from './modelProvider.js';
import { BUILD_RESPONSE_SCHEMA } from './codingBuild.js';

test('full Build grammar binds exact trusted wire schema; ordinary caller wire remains unchanged',()=>{
  const messages=[{role:'user',content:'synthetic'}];
  const selection={provider:'local-mlx',model:'fixture',runtime:'fixture',mode:'coding' as const,maxTokens:2048,temperature:0.2};
  const wire={op:'chat',messages,maxTokens:2048,mode:'coding',requireContextAdmission:true,temperature:0.2,protocol:1,id:'synthetic',callerResponseFormat:'json-object'};
  verifyCallerWire(JSON.stringify(wire),messages,selection);
  verifyCallerWire(JSON.stringify({...wire,callerResponseSchema:BUILD_RESPONSE_SCHEMA}),messages,selection,BUILD_RESPONSE_SCHEMA);
  assert.throws(()=>verifyCallerWire(JSON.stringify({...wire,callerResponseSchema:{type:'object'}}),messages,selection,BUILD_RESPONSE_SCHEMA));
  assert.throws(()=>verifyCallerWire(JSON.stringify({...wire,callerResponseSchema:BUILD_RESPONSE_SCHEMA}),messages,selection));
  assert.throws(()=>verifyCallerWire(JSON.stringify(wire),messages,selection,BUILD_RESPONSE_SCHEMA));
});

test('trusted provider preserves true cancellation and pre-dispatch settlement evidence',async()=>{
  const {createModelProvider,ModelProviderError}=await import('./modelProvider.js');
  const status={state:'ready' as const,loaded:true,model:'fixture',runtime:'fixture'};
  const selection={provider:'local-mlx',model:'fixture',runtime:'fixture',mode:'coding' as const,maxTokens:2048,temperature:0.2};
  for(const field of ['cancelled','notStarted'] as const) {
    const provider=createModelProvider({getAIRuntimeStatus:()=>status,chatCallerAIRuntime:async()=>{
      throw Object.assign(new Error('trusted runtime settlement'),{[field]:true});
    }} as unknown as import('./modelProvider.js').ModelRuntime);
    await assert.rejects(provider.generateCaller!([],selection,new AbortController().signal,
      {inspectWire:()=>{},beforeDispatch:async()=>{},contextAdmission:{beforeDispatch:async()=>{},settled:()=>{}}}),error=>{
        assert.ok(error instanceof ModelProviderError);assert.equal(error[field],true);return true;
      });
  }
});
