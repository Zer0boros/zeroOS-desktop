import assert from "node:assert/strict";
import test from "node:test";

import {
  createModelProvider,
  ModelProviderError,
  type AIRuntimeMessage,
  type AIRuntimeReply,
  type AIRuntimeStatus,
  type ModelRuntime,
} from "./modelProvider.js";

function makeStatus(): AIRuntimeStatus {
  return {
    state: "ready",
    runtime: "mlx-lm",
    model: "test-model",
    loaded: true,
    reasoningAvailable: true,
    visionAvailable: false,
    visionLoaded: false,
    imageAvailable: false,
    imageLoaded: false,
  };
}

function makeRuntime(chat: ModelRuntime["chatAIRuntime"]): ModelRuntime {
  const status = makeStatus();
  return {
    startAIRuntime: async () => status,
    loadAIRuntime: async () => ({ ...status, loadSeconds: 0 }),
    loadCapability: async (capability) => {
      if (capability === "reasoning" || capability === "coding") {
        return { ...status, capability, sharedWith: "main" as const };
      }
      return { ...status, capability };
    },
    unloadCapability: async (capability) => {
      if (capability === "vision" || capability === "image") {
        return { ...status, capability };
      }
      throw new Error("shared capability cannot be unloaded");
    },
    chatAIRuntime: chat,
    countPromptTokens: async (messages) => ({ promptTokens: messages.reduce((total, message) => total + message.content.length, 0) }),
    visionAIRuntime: async () => {
      throw new Error("vision is unavailable in this fake runtime");
    },
    imageAIRuntime: async () => {
      throw new Error("image is unavailable in this fake runtime");
    },
    cancelCurrentGeneration: () => ({ ok: true as const, cancelled: false, reason: "No active AI generation" }),
    getAIRuntimeStatus: () => status,
    stopAIRuntime: async () => ({ ...status, state: "stopped", loaded: false }),
  };
}

test("provider delegates chat while keeping authority outside its contract", async () => {
  let received: AIRuntimeMessage[] = [];
  let receivedMode: string | undefined;
  const reply: AIRuntimeReply = {
    ok: true,
    text: "local reply",
    model: "test-model",
    runtime: "mlx-lm",
    mode: "coding",
    thinkingHidden: true,
  };
  const provider = createModelProvider(
    makeRuntime(async (messages, _maxTokens, mode) => {
      received = messages;
      receivedMode = mode;
      return reply;
    }),
    "test-provider",
  );

  assert.equal(provider.id, "test-provider");
  assert.equal(provider.supports("chat"), true);
  assert.equal(provider.supports("reasoning"), true);
  assert.equal(provider.supports("coding"), true);
  assert.equal(provider.supports("vision"), false);

  const result = await provider.chat([{ role: "user", content: "hello" }], 100, "coding");
  assert.deepEqual(result, reply);
  assert.deepEqual(received, [{ role: "user", content: "hello" }]);
  assert.equal(receivedMode, "coding");
  assert.equal("executeTool" in provider, false);
  assert.equal("writeFile" in provider, false);
});

test("provider failures carry a controlled error without inventing output", async () => {
  const provider = createModelProvider(
    makeRuntime(async () => {
      throw new Error("worker unavailable");
    }),
  );

  await assert.rejects(
    provider.chat([{ role: "user", content: "hello" }]),
    (error: unknown) =>
      error instanceof ModelProviderError &&
      error.code === "ZEROOS-MODEL-PROVIDER-001" &&
      error.message.includes("worker unavailable") &&
      !error.message.includes("local reply"),
  );
});

test('B-02 provider forwards the Health wire admission callback to the runtime', async () => {
  let received: ((wire:string)=>void)|undefined;
  const provider=createModelProvider(makeRuntime(async (_messages,_max,_mode,_thinking,_context,_signal,_preview,inspect)=>{
    received=inspect;
    return {ok:true,text:'synthetic',model:'test-model',runtime:'mlx-lm',mode:'chat',thinkingHidden:false};
  }));
  const inspect=(wire:string)=>assert.equal(wire,'exact-wire');
  await provider.chat([{role:'user',content:'synthetic'}],768,'chat',undefined,false,undefined,undefined,inspect);
  assert.equal(received,inspect);
  received?.('exact-wire');
});

test('caller adapter binds exact tuple and prepared wire; substitution never dispatches',async()=>{
 const messages:AIRuntimeMessage[]=[{role:'user',content:'Owner request'}],selection={provider:'local-mlx',model:'test-model',runtime:'mlx-lm',mode:'coding' as const,maxTokens:256,temperature:.35};
 const reply:AIRuntimeReply={ok:true,text:'public',model:'test-model',runtime:'mlx-lm',mode:'coding',thinkingHidden:true,callerResponseFormat:'json-object'};const runtime=makeRuntime(async()=>reply);let dispatches=0,substitute=false;const tuples:unknown[]=[];
 runtime.chatCallerAIRuntime=async(m,tuple,_signal,hooks)=>{tuples.push(tuple);hooks.inspectWire(JSON.stringify({op:'chat',messages:m,maxTokens:substitute?1024:tuple.maxTokens,mode:tuple.mode,requireContextAdmission:true,callerResponseFormat:'json-object',temperature:tuple.temperature,protocol:1,id:'adapter:1'}));await hooks.contextAdmission.beforeDispatch();await hooks.beforeDispatch();return reply;};
 runtime.countCallerPromptTokens=async(_m,tuple)=>{tuples.push(tuple);return {promptTokens:10,contextWindowTokens:4096};};
 const provider=createModelProvider(runtime),hooks={inspectWire:()=>{},beforeDispatch:async()=>{dispatches++;},contextAdmission:{beforeDispatch:async()=>{},settled:()=>{}}};
 assert.equal((await provider.generateCaller!(messages,selection,undefined,hooks)).provider,'local-mlx');assert.deepEqual(tuples[0],selection);assert.equal(dispatches,1);await provider.countCallerTokens!(messages,selection);assert.deepEqual(tuples[1],selection);
 substitute=true;await assert.rejects(provider.generateCaller!(messages,selection,undefined,hooks),/WIRE_SELECTION/);assert.equal(dispatches,1);await assert.rejects(provider.generateCaller!(messages,{...selection,model:'foreign'},undefined,hooks),/selection unavailable/);assert.equal(dispatches,1);
});


test('caller adapter refuses a missing or changed structured-generation marker before dispatch',async()=>{
 const {verifyCallerWire}=await import('./modelProvider.js');
 const selection={provider:'local-mlx',model:'test-model',runtime:'mlx-lm',mode:'coding' as const,maxTokens:256,temperature:0};
 const messages:AIRuntimeMessage[]=[{role:'user',content:'synthetic'}];
 const value={op:'chat',messages,maxTokens:256,mode:'coding',requireContextAdmission:true,temperature:0,protocol:1,id:'synthetic:1'};
 assert.throws(()=>verifyCallerWire(JSON.stringify(value),messages,selection));
 for(const callerResponseFormat of ['text',null,false])assert.throws(()=>verifyCallerWire(JSON.stringify({...value,callerResponseFormat}),messages,selection));
 verifyCallerWire(JSON.stringify({...value,callerResponseFormat:'json-object'}),messages,selection);
});

test('Personal provider uses only owned ordinary method and sanitizes final text',async()=>{
 const runtime=makeRuntime(async()=>{throw Error('host contextual entry must not run');});let seen:unknown,calls=0;
 runtime.chatPersonalAIRuntime=async(messages,model,signal,check)=>{calls++;check();signal.throwIfAborted();seen={messages,model};return {ok:true,text:'<think>PRIVATE THOUGHT</think>safe answer',model,runtime:'mlx-lm',mode:'chat',thinkingHidden:false,completionReason:'eos'};};
 const p=createModelProvider(runtime);assert.equal(typeof p.personalText,'function','Personal provider adapter must exist');let checks=0;
 const reply=await p.personalText!([{role:'user',content:'PERSONAL ONLY'}],new AbortController().signal,()=>{checks++;});assert.equal(reply.text,'safe answer','Personal output contains final text only');assert.equal(checks,3);assert.equal(calls,1);assert.deepEqual(seen,{messages:[{role:'user',content:'PERSONAL ONLY'}],model:'test-model'});
 runtime.chatPersonalAIRuntime=async()=>({ok:true,text:'<think>unclosed private',model:'test-model',runtime:'mlx-lm',mode:'chat',thinkingHidden:false,completionReason:'length'});await assert.rejects(p.personalText!([{role:'user',content:'q'}],new AbortController().signal,()=>{}),/safe final/);
});
