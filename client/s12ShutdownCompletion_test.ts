import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as ReactActual from "react";

type ElementNode = { type: unknown; props: Record<string, unknown> };
type StateSetter<T> = (next: T | ((current: T) => T)) => void;
type Status = {
  lifecycle: "starting" | "ready" | "active" | "startup_failed" | "stopping" | "off" | "recovery";
  shutdownCompletedAt: string | null;
  stopIndex: number;
  stopStages: Array<{ name: string; state: string; message: string }>;
};

const STOP_STAGES_LIST = [
  "GATE · Stop new work",
  "DRAIN · Park active tasks",
  "DRAIN · Save state",
  "RELEASE · Flush writes",
  "RELEASE · Close services",
  "RELEASE · Unload models",
  "SEAL · Mark clean shutdown",
] as const;
const STOP_HINTS = STOP_STAGES_LIST.map(() => "Waiting");

let storeState: Record<string, unknown>;
const useZeroOS = Object.assign(
  (selector: (state: Record<string, unknown>) => unknown) => selector(storeState),
  {
    getState: () => storeState,
    setState: (patch: Record<string, unknown> | ((state: Record<string, unknown>) => Record<string, unknown>)) => {
      Object.assign(storeState, typeof patch === "function" ? patch(storeState) : patch);
    },
  },
);

type ChatTarget = {requestId:string; sessionId:string} | null | undefined;
let stopImpl: (target?: ChatTarget) => Promise<Status>;
let statusImpl: () => Promise<Status>;
let availabilityImpl: () => Promise<unknown>;

mock.module(new URL("../src/lib/zeroos/store/index.ts", import.meta.url).href, {
  exports: { STOP_HINTS, STOP_STAGES_LIST, useZeroOS },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/lib/zeroos/lifecycleApi.ts", import.meta.url).href, {
  exports: {
    stopSupervisor: (target?: ChatTarget) => stopImpl(target),
    getSupervisorStatus: () => statusImpl(),
    getRuntimeAvailability: () => availabilityImpl(),
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/zeroos/RoleSwitcher.tsx", import.meta.url).href, {
  exports: { DesignBar: "DesignBar" },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/ui/progress.tsx", import.meta.url).href, {
  exports: { Progress: "Progress" },
} as unknown as Parameters<typeof mock.module>[1]);

const hookState: unknown[] = [];
const effects: Array<() => void | (() => void)> = [];
let hookCursor = 0;
let collectEffects = true;

function useState<T>(initial: T | (() => T)): [T, StateSetter<T>] {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = typeof initial === "function" ? (initial as () => T)() : initial;
  return [hookState[index] as T, (next) => {
    hookState[index] = typeof next === "function"
      ? (next as (current: T) => T)(hookState[index] as T)
      : next;
  }];
}

function useRef<T>(initial: T): { current: T } {
  const index = hookCursor++;
  if (!(index in hookState)) hookState[index] = { current: initial };
  return hookState[index] as { current: T };
}

function useEffect(effect: () => void | (() => void)) {
  if (collectEffects) effects.push(effect);
}

const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
mock.module("react", {
  exports: { ...reactNamed, default: reactDefault, useEffect, useRef, useState },
} as unknown as Parameters<typeof mock.module>[1]);

let timerId = 0;
const timers = new Map<number, { delay: number; callback: () => void }>();
Object.assign(globalThis, {
  window: {
    addEventListener() {}, removeEventListener() {},
    setTimeout: (callback: () => void, delay: number) => {
      const id = ++timerId;
      timers.set(id, { delay, callback });
      return id;
    },
    clearTimeout: (id: number) => timers.delete(id),
  },
});

const { ShutdownScreen } = await import("../src/components/zeroos/ShutdownScreen.tsx");
let tree: ElementNode;
let cleanup: void | (() => void);

function render() {
  hookCursor = 0;
  tree = ShutdownScreen() as ElementNode;
  collectEffects = false;
  return tree;
}

function content(node: unknown): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(content).join(" ");
  if (!node || typeof node !== "object" || !("props" in node)) return "";
  return content((node as ElementNode).props.children);
}

function elements(node: unknown, found: ElementNode[] = []): ElementNode[] {
  if (Array.isArray(node)) {
    for (const child of node) elements(child, found);
    return found;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return found;
  const element = node as ElementNode;
  found.push(element);
  for (const value of Object.values(element.props)) {
    if (typeof value !== "function") elements(value, found);
  }
  return found;
}

async function flush() {
  await new Promise((resolve) => setImmediate(resolve));
  await new Promise((resolve) => setImmediate(resolve));
}

async function mount() {
  if (storeState.lifecycleRequest === "stop") storeState.shutdownHandoff ??= stopImpl();
  render();
  cleanup = effects[0]?.();
  await flush();
  render();
}

async function runTimers(limit = 20) {
  for (let count = 0; timers.size && count < limit; count += 1) {
    const next = [...timers.entries()].sort((left, right) => left[1].delay - right[1].delay)[0];
    timers.delete(next[0]);
    next[1].callback();
    await flush();
  }
  render();
}

async function fireTimer(delay: number) {
  const next = [...timers.entries()].find(([, timer]) => timer.delay === delay);
  assert.ok(next, "expected timer with delay " + delay);
  timers.delete(next[0]);
  next[1].callback();
  await flush();
  render();
}

function reset() {
  cleanup?.();
  cleanup = undefined;
  hookState.length = 0;
  effects.length = 0;
  timers.clear();
  timerId = 0;
  hookCursor = 0;
  collectEffects = true;
  storeState = {
    lifecycle: "ready",
    lifecycleRequest: "stop",
    stopIndex: 0,
    capability: "auto",
    reasoningChats: {},
    reasoningLastActivityAt: 0,
    bootIndex: -1,
    residency: {},
  };
}

function status(lifecycle: Status["lifecycle"], overrides: Partial<Status> = {}): Status {
  return {
    lifecycle,
    shutdownCompletedAt: lifecycle === "off" ? "2026-09-19T12:00:00.000Z" : null,
    stopIndex: lifecycle === "off" ? STOP_STAGES_LIST.length - 1 : 0,
    stopStages: [],
    ...overrides,
  };
}

test("confirmed Supervisor OFF reaches the browser completion screen", async () => {
  reset();
  stopImpl = async () => status("off");
  statusImpl = async () => { throw new Error("status should not be needed"); };
  await mount();

  assert.equal(storeState.lifecycle, "off");
  assert.match(content(tree), /zeroOS has been stopped/);
});

test("loss of the API before OFF confirmation becomes an explicit bounded unconfirmed result", async () => {
  reset();
  stopImpl = async () => status("stopping");
  statusImpl = async () => { throw new Error("synthetic control service disconnect"); };
  await mount();
  await runTimers();

  assert.match(content(tree), /Shutdown completion unconfirmed/);
  assert.match(content(tree), /disconnected before the browser received confirmed OFF/i);
  assert.doesNotMatch(content(tree), /Shutting down zeroOS/);
  assert.equal(storeState.lifecycle, "stopping", "a network error cannot manufacture OFF");
});

test("OFF without the Supervisor completion marker is not presented as clean shutdown", async () => {
  reset();
  stopImpl = async () => status("off", { shutdownCompletedAt: null });
  statusImpl = async () => { throw new Error("synthetic disconnect"); };
  await mount();
  await runTimers();

  assert.match(content(tree), /Shutdown completion unconfirmed/);
  assert.doesNotMatch(content(tree), /zeroOS has been stopped/);
  assert.notEqual(storeState.lifecycle, "off");
});

test("a hung terminal handoff reaches the bounded unconfirmed state and ignores its late result", async () => {
  reset();
  let resolveStop!: (value: Status) => void;
  stopImpl = () => new Promise((resolve) => { resolveStop = resolve; });
  statusImpl = async () => status("stopping");
  await mount();
  await fireTimer(90_000);

  assert.match(content(tree), /did not confirm OFF within 90 seconds/i);
  assert.notEqual(storeState.lifecycle, "off");

  resolveStop(status("off"));
  await flush();
  assert.notEqual(storeState.lifecycle, "off", "a result after the bounded deadline is ignored");
});

test("failed shutdown remains recovery and never becomes clean OFF", async () => {
  reset();
  stopImpl = async () => status("recovery");
  statusImpl = async () => { throw new Error("status should not be needed"); };
  await mount();

  assert.equal(storeState.lifecycle, "recovery");
  assert.equal(storeState.lifecycleRequest, null);
  assert.doesNotMatch(content(tree), /zeroOS has been stopped/);
});

test("a stale shutdown result cannot overwrite a later lifecycle session", async () => {
  reset();
  let resolveStop!: (value: Status) => void;
  stopImpl = () => new Promise((resolve) => { resolveStop = resolve; });
  statusImpl = async () => status("stopping");
  await mount();

  Object.assign(storeState, { lifecycle: "ready", lifecycleRequest: null });
  resolveStop(status("off"));
  await flush();

  assert.equal(storeState.lifecycle, "ready");
});

test("status-first marked OFF settles once and ignores a late STOPPING handoff", async () => {
  reset();
  let resolveStop!: (value: Status) => void;
  stopImpl = () => new Promise((resolve) => { resolveStop = resolve; });
  statusImpl = async () => status("off");
  await mount();
  await runTimers(1);

  assert.equal(storeState.lifecycle, "off");
  resolveStop(status("stopping"));
  await flush();
  assert.equal(storeState.lifecycle, "off");
  assert.match(content(tree), /zeroOS has been stopped/);
});

test("temporary status loss does not discard a later terminal handoff", async () => {
  reset();
  let resolveStop!: (value: Status) => void;
  stopImpl = () => new Promise((resolve) => { resolveStop = resolve; });
  statusImpl = async () => { throw new Error("temporary synthetic status loss"); };
  await mount();
  await runTimers(4);

  assert.doesNotMatch(content(tree), /Shutdown completion unconfirmed/);
  resolveStop(status("off"));
  await flush();
  render();
  assert.equal(storeState.lifecycle, "off");
  assert.match(content(tree), /zeroOS has been stopped/);
});

test("a handoff error after status confirmation cannot undo clean OFF", async () => {
  reset();
  let rejectStop!: (error: Error) => void;
  stopImpl = () => new Promise((_resolve, reject) => { rejectStop = reject; });
  statusImpl = async () => status("off");
  await mount();
  await runTimers(1);

  assert.equal(storeState.lifecycle, "off");
  rejectStop(new Error("late synthetic POST error"));
  await flush();
  assert.equal(storeState.lifecycle, "off");
});

test("a pre-admission snapshot is ignored until status confirms marked OFF", async () => {
  reset();
  stopImpl = () => new Promise<Status>(() => undefined);
  let calls = 0;
  statusImpl = async () => {
    calls += 1;
    if (calls === 1) {
      return {
        ...status("stopping"),
        lifecycle: "ready",
      };
    }
    return calls === 2 ? status("stopping") : status("off");
  };
  await mount();
  await runTimers(3);

  assert.equal(calls, 3);
  assert.equal(storeState.lifecycle, "off");
  assert.match(content(tree), /zeroOS has been stopped/);
});

test("status-first recovery settles once and ignores a late STOPPING handoff", async () => {
  reset();
  let resolveStop!: (value: Status) => void;
  stopImpl = () => new Promise((resolve) => { resolveStop = resolve; });
  statusImpl = async () => status("recovery");
  await mount();
  await runTimers(1);

  assert.equal(storeState.lifecycle, "recovery");
  resolveStop(status("stopping"));
  await flush();
  assert.equal(storeState.lifecycle, "recovery");
});

test("unmount stops status observation and ignores a later terminal handoff", async () => {
  reset();
  let resolveStop!: (value: Status) => void;
  let statusCalls = 0;
  stopImpl = () => new Promise((resolve) => { resolveStop = resolve; });
  statusImpl = async () => {
    statusCalls += 1;
    return status("stopping");
  };
  await mount();
  cleanup?.();
  cleanup = undefined;
  await runTimers(3);
  resolveStop(status("off"));
  await flush();

  assert.equal(statusCalls, 0);
  assert.equal(storeState.lifecycle, "ready");
});

test("optional no-managed-child close-services stage is labeled Not required", async () => {
  reset();
  stopImpl = async () => status("stopping", {
    stopIndex: 4,
    stopStages: STOP_STAGES_LIST.map((name, index) => ({
      name,
      state: index < 4 ? "ready" : index === 4 ? "optional" : "pending",
      message: index === 4
        ? "No separate managed core-service child processes exist in this development build"
        : "Synthetic stage",
    })),
  });
  statusImpl = async () => new Promise<Status>(() => undefined);
  await mount();

  const closeServices = elements(tree).find((element) => content(element).includes("RELEASE · Close services") && element.type === "li");
  assert.ok(closeServices);
  assert.match(content(closeServices), /Not required/);
  assert.doesNotMatch(content(closeServices), /Not yet/);
});

test("a genuinely waiting stage stays incomplete in its label and progress", async () => {
  reset();
  stopImpl = async () => status("stopping", {
    stopIndex: 4,
    stopStages: STOP_STAGES_LIST.map((name, index) => ({
      name,
      state: index < 4 ? "ready" : index === 4 ? "waiting" : "pending",
      message: index === 4 ? "Synthetic managed service is still stopping" : "Synthetic stage",
    })),
  });
  statusImpl = async () => new Promise<Status>(() => undefined);
  await mount();

  const closeServices = elements(tree).find((element) => content(element).includes("RELEASE · Close services") && element.type === "li");
  const progress = elements(tree).find((element) => element.type === "Progress");
  assert.ok(closeServices);
  assert.ok(progress);
  assert.match(content(closeServices), /Waiting/);
  assert.equal(progress.props.value, 57, "only four of seven stages are complete");
});

test("StrictMode effect replay reuses the exact terminal handoff",async()=>{
 reset();let sends=0;let done!:(value:Status)=>void;stopImpl=()=>{sends++;return new Promise(resolve=>{done=resolve;});};statusImpl=async()=>{throw Error('Admin denied');};
 await mount();cleanup?.();cleanup=effects[0]?.();await flush();assert.equal(sends,1);done(status('off'));await flush();render();assert.match(content(tree),/zeroOS has been stopped/);
});

for (const next of ['starting','ready','active','startup_failed','off','recovery'] as const) {
  test('a window watching STOPPING only reads status and follows '+next, async () => {
    reset();
    Object.assign(storeState, { lifecycle: 'stopping', lifecycleRequest: null });
    let sends = 0;
    stopImpl = () => { sends++; return new Promise<Status>(() => {}); };
    statusImpl = async () => ({ ...status(next), bootIndex: 3, runtime: { loaded: next==='ready' || next==='active' } });
    await mount();
    await fireTimer(250);
    assert.equal(sends, 0);
    assert.equal(storeState.lifecycle, next);
    assert.equal(storeState.lifecycleRequest, null);
    assert.doesNotMatch(content(tree), /Shutdown completion unconfirmed/);
  });
}

test('a watching window with expired status access refers to the launcher without claiming success or failure', async () => {
  reset();
  Object.assign(storeState,{ lifecycle:'stopping', lifecycleRequest:null });
  let sends=0;
  stopImpl=()=>{sends++;return new Promise<Status>(()=>{});};
  statusImpl=async()=>{throw Object.assign(Error('status refused'),{status:403});};
  availabilityImpl=async()=>{throw Object.assign(Error('session expired'),{status:401});};
  await mount();
  await fireTimer(250);
  assert.doesNotMatch(content(tree), /0 of 7 complete/);
  for(let i=0;i<3;i++)await fireTimer(250);
  assert.equal(sends,0);
  assert.equal(storeState.lifecycle,'stopping');
  assert.match(content(tree), /This window stopped receiving shutdown updates/);
  assert.match(content(tree), /zeroOS launcher/);
  assert.doesNotMatch(content(tree), /completion unconfirmed|check the launcher output|zeroOS has been stopped/i);
});

test('a local shutdown at observed OFF waits for its clean receipt before showing completion',async()=>{
  reset();storeState.lifecycle='off';
  stopImpl=()=>new Promise<Status>(()=>{});
  await mount();
  assert.match(content(tree),/Shutting down zeroOS/);
  assert.doesNotMatch(content(tree),/zeroOS has been stopped/);
});

test('the real local gesture sends its exact target once across StrictMode and remount, and a later Start permits a fresh gesture', async t => {
  reset();
  storeState.lifecycleRequest = null;
  const {createSessionSlice}=await import('../src/lib/zeroos/store/sessionSlice');
  const slice=createSessionSlice(useZeroOS.setState as never,useZeroOS.getState as never);
  let target:ChatTarget=null;
  const delivered:ChatTarget[]=[];
  let finish!:(value:Status)=>void;
  stopImpl=value=>{delivered.push(value);return new Promise(resolve=>{finish=resolve;});};
  t.mock.method(globalThis,'fetch',async()=>{
    if(target===undefined)throw Error('unknown Chat status');
    return Response.json({ok:true,sessionId:'session',requests:target?[{status:'running',origin:{
      id:target.requestId,access:'user',conversationId:'chat',userMessageId:'message',mode:'chat',capability:'chat',
    }}]:[]});
  });
  window.confirm=()=>true;
  for(const input of [null,{requestId:'reply',sessionId:'session'},undefined] as const){
    target=input;
    const before=delivered.length;
    slice.beginStop();slice.beginStop();
    await flush();
    assert.deepEqual(delivered.slice(before),[input]);
    const handoff=storeState.shutdownHandoff;
    await mount();
    cleanup?.();cleanup=effects[0]?.(); // StrictMode replays the effect.
    cleanup?.();hookState.length=0;effects.length=0;collectEffects=true;
    await mount(); // A different progress screen mounts for the same local gesture.
    assert.equal(storeState.shutdownHandoff,handoff);
    assert.deepEqual(delivered.slice(before),[input]);
    finish(status('off'));
    await flush();
    assert.equal(storeState.lifecycle,'off');
    assert.equal(storeState.shutdownHandoff,undefined);
    slice.start();
    assert.equal(storeState.lifecycleRequest,'start');
    Object.assign(storeState,{lifecycle:'ready',lifecycleRequest:null});
    cleanup?.();hookState.length=0;effects.length=0;collectEffects=true;
  }
});

test('a delayed observer response cannot replace a newer local shutdown gesture',async()=>{
  reset();Object.assign(storeState,{lifecycle:'stopping',lifecycleRequest:null});
  let resolveRead!:(value:Status)=>void;
  statusImpl=()=>new Promise(resolve=>{resolveRead=resolve;});
  await mount();
  await fireTimer(250);
  const newer=new Promise<Status>(()=>{});
  Object.assign(storeState,{lifecycleRequest:'stop',shutdownHandoff:newer});
  resolveRead(status('ready'));
  await flush();
  assert.equal(storeState.shutdownHandoff,newer);
  assert.equal(storeState.lifecycleRequest,'stop');
  assert.equal(storeState.lifecycle,'stopping');
});

for (const next of ['ready','off'] as const) test('content-only status can report '+next+' without a shutdown receipt',async()=>{
  reset();Object.assign(storeState,{lifecycle:'stopping',lifecycleRequest:null});
  stopImpl=()=>{throw Error('Unexpected shutdown');};
  statusImpl=async()=>{throw Object.assign(Error('Admin only'),{status:403});};
  availabilityImpl=async()=>({lifecycle:next,runtime:{loaded:next==='ready'}});
  await mount();await fireTimer(250);
  if(next==='off'){
    assert.equal(storeState.lifecycle,'stopping');
    assert.match(content(tree),/without a clean-shutdown completion marker/);
  }else assert.equal(storeState.lifecycle,'ready');
});

for(const outcome of ['refused','lost','expired'] as const) test('a '+outcome+' real shutdown gesture releases its handoff and allows a later explicit gesture',async t=>{
  reset();
  storeState.lifecycleRequest=null;
  const {createSessionSlice}=await import('../src/lib/zeroos/store/sessionSlice');
  const slice=createSessionSlice(useZeroOS.setState as never,useZeroOS.getState as never);
  t.mock.method(globalThis,'fetch',async()=>Response.json({ok:true,sessionId:'session',requests:[]}));
  const posts:ChatTarget[]=[];
  let finish!:(s:Status)=>void, fail!:(error:Error)=>void;
  stopImpl=target=>{
    posts.push(target);
    return new Promise((resolve,reject)=>{finish=resolve;fail=reject;});
  };
  statusImpl=async()=>{throw Error('offline');};
  slice.beginStop();await flush();await mount();
  const oldFinish=finish;
  if(outcome==='expired')await fireTimer(90_000);
  else {
    fail(outcome==='refused'?Object.assign(Error('The confirmed Chat changed.'),{status:409}):Error('offline'));
    await flush();
    if(outcome==='lost')for(let i=0;i<4;i++)await fireTimer(250);
  }
  render();
  assert.match(content(tree),outcome==='refused'?/The confirmed Chat changed/:/unconfirmed/i);
  assert.equal(storeState.shutdownHandoff,undefined);
  assert.equal(storeState.lifecycleRequest,null);
  assert.deepEqual(posts,[null]);
  cleanup?.();hookState.length=0;effects.length=0;collectEffects=true;
  await mount();
  assert.match(content(tree),outcome==='refused'?/The confirmed Chat changed/:/unconfirmed/i);
  assert.deepEqual(posts,[null],'remount is read-only');
  slice.beginStop();await flush();
  const currentHandoff=storeState.shutdownHandoff;
  assert.ok(currentHandoff);
  oldFinish(status('off'));await flush();
  assert.equal(storeState.shutdownHandoff,currentHandoff);
  assert.equal(storeState.lifecycleRequest,'stop');
  assert.deepEqual(posts,[null,null],'only the later deliberate gesture sends again');
});

test('a 403 immediately removes earlier Admin stage detail while the restricted summary is pending',async()=>{
  reset();Object.assign(storeState,{lifecycle:'stopping',lifecycleRequest:null});
  let count=0;
  statusImpl=async()=>{
    if(count++)throw Object.assign(Error('Admin authorization ended'),{status:403});
    return status('stopping',{stopStages:[{name:STOP_STAGES_LIST[0],state:'running',message:'Synthetic Admin detail'}]});
  };
  let finish!:(value:unknown)=>void;
  availabilityImpl=()=>new Promise(resolve=>{finish=resolve;});
  await mount();await fireTimer(250);
  assert.match(content(tree),/Synthetic Admin detail/);
  await fireTimer(250);
  assert.doesNotMatch(content(tree),/Synthetic Admin detail/);
  finish({lifecycle:'stopping',runtime:{loaded:false}});await flush();
  render();assert.doesNotMatch(content(tree),/Synthetic Admin detail/);
  await fireTimer(250);
  finish({lifecycle:'ready',runtime:{loaded:true}});await flush();
  assert.equal(storeState.lifecycle,'ready');
});
