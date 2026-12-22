// Helper2 b04 review L1: guards on AppShell's own sync effect (not just the reducer).
// Runs AppShell with a small persistent hook runtime, a stubbed fetch and captured
// window timers, and drives: runtime outage -> service down -> recovery.
import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AppShell } from '../src/components/zeroos/AppShell';
import { ShutdownScreen } from '../src/components/zeroos/ShutdownScreen';
import { BootScreen } from '../src/components/zeroos/BootScreen';
import { SupervisorStatusScreen } from '../src/components/zeroos/SupervisorStatusScreen';
import { RUNTIME_STATUS_UNAVAILABLE_DETAIL, supervisorScreen, type SupervisorView } from '../src/lib/zeroos/supervisorConnection';
import { revalidateStudioAccess, pauseStudioContent } from '../src/lib/zeroos/studioAccess';
import { useZeroOS,STOP_STAGES_LIST } from '../src/lib/zeroos/store';
import {unobservedModelReadiness, type RuntimeAvailabilityV2} from '../shared/contracts/runtimeAvailability';
import {availabilityV2Fixture} from './runtimeAvailability.fixture';
import { words, harness, elements } from './phase2dUiHarness';
import {associationPollingFixture} from '../server/testSupport/associationPollingFixture';
import {withStoppedHostConfiguration} from '../server/supervisor';
import {handleStatus as lifecycleStatus} from '../server/routes/lifecycle';
import {dispatchRoutes} from '../server/routes/dispatch';
import type {RouteContext} from '../server/routes/types';
import { PendingPhoneSetup } from '../src/components/zeroos/PendingPhoneSetup';
import fs from 'node:fs/promises';
import path from 'node:path';

type Route = (path: string, search?: string) => Response | Promise<Response>;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const service = (availability: Response | (() => Response)): Route => (path) => {
  if (path === '/session') return json(200, {});
  if (path === '/health') return json(200, { ok: true, service: 'zeroos-supervisor-api' });
  if (path === '/identity/context') return json(200, { data: { status: 'ready', context: { account: 'studio', subcontexts: { content: true }, writer: 'ok', sessionId: 's1' } } });
  if (path === '/runtime/availability') return typeof availability === 'function' ? availability() : availability.clone();
  if (path === '/ai-runtime/requests') return json(200, {ok: true, sessionId: 'synthetic-supervisor', requests: []});
  return json(404, { error: 'not used by this test' });
};
const RUNTIME_DOWN = service(() => json(503, { error: 'runtime status read failed' }));
function projected(lifecycle: RuntimeAvailabilityV2['service']['lifecycle']): RuntimeAvailabilityV2 {
  if (lifecycle === 'ready' || lifecycle === 'active') return {...availabilityV2Fixture, service:{lifecycle,admission:'open'}};
  const unknown = unobservedModelReadiness;
  return {schemaVersion:2,service:{lifecycle,admission:'closed'},chat:unknown,coding:unknown,research:unknown,
    vision:unknown,image:unknown,reasoning:'unknown',tester:'unavailable',codingSharesChat:null};
}
const RECOVERED = service(() => json(200, projected('off')));
const unknownDetailRuntime = {state:'stopped', loaded:false, visionLoaded:false, imageLoaded:false};
const SERVICE_DOWN: Route = () => { throw new TypeError('fetch failed'); };

async function withShell(run: (shell: {
  observe(): void; expireRecheck(): void; visibility(value: string): void; presentation(): void; setRoute(route: Route): void; sync(): void; hydrate(): void; fireTimer(): Promise<void>; settle(): Promise<void>; render(): React.ReactElement; view(): SupervisorView;
}) => Promise<void>) {
  const g = globalThis as Record<string, unknown>;
  const oldDocument = g.document;
  const visibilityListeners = new Set<() => void>();
  g.document = { visibilityState: 'visible', documentElement:{getAttribute:()=> 'ltr'}, addEventListener: (name: string, fn: () => void) => { if (name === 'visibilitychange') visibilityListeners.add(fn); }, removeEventListener: (_name: string, fn: () => void) => visibilityListeners.delete(fn) };
  const cleanups: Array<() => void> = [];
  const oldFetch = g.fetch, hadWindow = 'window' in g, oldWindow = g.window;
  let route: Route = RUNTIME_DOWN;
  const timers: Array<() => void> = [];
  const session = new Map<string, string>();
  g.fetch = async (input: unknown) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    return route(url.pathname,url.search);
  };
  g.window = {
    fetch: g.fetch, addEventListener() {}, removeEventListener() {}, setInterval: () => 1, clearInterval() {},
    setTimeout: (fn: () => void) => timers.push(fn), clearTimeout() {}, performance: globalThis.performance,
    sessionStorage: { getItem: (k: string) => session.get(k) ?? null, setItem: (k: string, v: string) => void session.set(k, v), removeItem: (k: string) => void session.delete(k) },
  };
  const states: unknown[] = [];
  const refs: Array<{ current: unknown }> = [];
  let effects: Array<() => unknown> = [];
  const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
  const render = () => {
    let si = 0, ri = 0; effects = [];
    const previous = internals.H;
    internals.H = {
      useSyncExternalStore: (_s: unknown, get: () => unknown) => get(), useDebugValue() {}, useLayoutEffect() {},
      useEffect: (fn: () => unknown) => void effects.push(fn), useCallback: (fn: unknown) => fn, useMemo: (fn: () => unknown) => fn(), useEffectEvent: (fn: unknown) => fn,
      useRef: (v: unknown) => (refs[ri++] ??= { current: v }),
      useState: (init: unknown) => {
        const i = si++;
        if (!(i in states)) states[i] = typeof init === 'function' ? (init as () => unknown)() : init;
        return [states[i], (n: unknown) => { states[i] = typeof n === 'function' ? (n as (v: unknown) => unknown)(states[i]) : n; }];
      },
    };
    try { return AppShell() as React.ReactElement; } finally { internals.H = previous; }
  };
  const settle = async () => { for (let i = 0; i < 60; i++) await new Promise((r) => setImmediate(r)); };
  const previousStore = useZeroOS.getState();
  useZeroOS.setState({ hydrated: true });
  try {
    render();
    await run({
      observe: () => { const fn = effects.find(e => String(e).includes('observeStudioFetch')); assert.ok(fn); const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup as () => void); },
      expireRecheck: () => { const fn = timers.find(fn => fn.name === 'expireRecheck'); assert.ok(fn, 'return recheck deadline scheduled'); fn(); },
      presentation: () => {
        // The focus listener also reads pageShownRef. Only the presentation effect records the BootScreen owner.
        const matches = effects.filter(e => String(e).includes('pageShownRef') && String(e).includes('bootIdentity'));
        assert.equal(matches.length, 1, 'expected one AppShell presentation effect');
        matches[0]();
      },
      visibility: value => { (g.document as {visibilityState:string}).visibilityState = value; visibilityListeners.forEach(fn => fn()); },
      setRoute: (next) => { route = next; },
      // The supervisor sync effect is the one that owns connectionRetries.
      sync: () => { const fn = effects.find((e) => String(e).includes('connectionRetries')); assert.ok(fn, 'AppShell sync effect not found'); const cleanup = fn(); if (typeof cleanup === 'function') cleanups.push(cleanup as () => void); },
      hydrate: () => { const fn = effects.find((e) => String(e).includes('conversationsReady')); assert.ok(fn, 'AppShell hydration effect not found'); fn(); },
      fireTimer: async () => { const fn = timers.shift(); assert.ok(fn, 'expected a scheduled retry'); fn(); await settle(); },
      settle, render,
      // useState slots 4-7 (rb1: the personal-preview slot 0 is gone; RB3 B2: the User Memory drawer slot is gone): checked, error, runtimeUnavailable, reconnecting.
      view: () => ({ checked: states[4], error: states[5], runtimeUnavailable: states[6], reconnecting: states[7] }) as SupervisorView,
    });
  } finally {
    cleanups.forEach(fn => fn());
    g.document = oldDocument;
    useZeroOS.setState(previousStore, true);
    g.fetch = oldFetch;
    if (hadWindow) g.window = oldWindow; else delete g.window;
  }
}

test('L1 AppShell:197 — a failed runtime-status read in the sync effect shows the runtime-unavailable card', async () => {
  await withShell(async (shell) => {
    shell.sync(); await shell.settle();
    assert.equal(supervisorScreen(shell.view()), 'runtime-unavailable');
    const tree = shell.render();
    assert.equal(tree.type, SupervisorStatusScreen, 'the runtime card must replace the app');
    assert.match(renderToStaticMarkup(tree), new RegExp(RUNTIME_STATUS_UNAVAILABLE_DETAIL.replace(/[.;]/g, '\\$&')));
  });
});

for (const lifecycle of ['off', 'starting'] as const) test(`allowed ${lifecycle} offers ordinary BootScreen without protected-content hydration`, async () => {
  await withShell(async shell => {
    shell.setRoute(RECOVERED); shell.sync(); await shell.settle();
    assert.equal(shell.view().checked, true);
    let conversationReads = 0, projectReads = 0;
    useZeroOS.setState({lifecycle, lifecycleRequest: null, stopIndex: -1,
      hydrateConversations: async () => { conversationReads++; return true; },
      hydrateProjects: async () => { projectReads++; },
    });
    const tree = shell.render(); shell.hydrate(); await shell.settle();
    assert.equal(conversationReads, 0); assert.equal(projectReads, 0);
    assert.equal(tree.type, BootScreen, 'Start must not wait for READY-only hydration');
  });
});

test('allowed explicit start request retains the existing BootScreen', async () => {
  await withShell(async shell => {
    shell.setRoute(RECOVERED); shell.sync(); await shell.settle();
    useZeroOS.setState({lifecycle: 'off', lifecycleRequest: 'start', stopIndex: -1});
    assert.equal(shell.render().type, BootScreen);
  });
});

for (const phase of ['held', 'no-session', 'checking'] as const) test(`OFF ${phase} never bypasses access recovery to Start`, async () => {
  await withShell(async shell => {
    shell.setRoute(RECOVERED); shell.sync(); await shell.settle();
    useZeroOS.setState({lifecycle: 'off', lifecycleRequest: null, stopIndex: -1});
    if (phase === 'checking') pauseStudioContent();
    else {
      shell.setRoute(path => path !== '/identity/context' ? RECOVERED(path)
        : phase === 'no-session' ? json(401, {code: 'ZEROOS-IDENTITY-001'})
        : json(200, {data: {status: 'ready', context: {account: 'studio', sessionId: 's1', writer: 'ok', subcontexts: {content: false}}}}));
      await revalidateStudioAccess();
    }
    const tree = shell.render();
    assert.notEqual(tree.type, BootScreen);
    assert.match(words(tree), /Content paused/);
  });
});

for (const origin of ['http://127.0.0.1:8080', 'https://remote.example', 'http://127.0.0.1:8090']) {
  test(`restored tab shows Open zeroOS only for a confirmed local launcher refusal at ${origin}`, async () => {
    await withShell(async shell => {
      Object.assign(window, { location: { origin } });
      const reads: string[] = [];
      const refused = (status: number): Route => path => {
        reads.push(path);
        if (path === '/session' || path === '/identity/context') return json(status, { code: 'ZEROOS-SESSION-001' });
        return RECOVERED(path);
      };
      shell.setRoute(refused(401)); shell.sync(); await shell.settle();
      const text = words(shell.render());
      assert.match(text, /Check connection again/);
      assert.doesNotMatch(text, /New chat|Start zeroOS/);
      assert.ok(reads.includes('/identity/context'));
      assert.ok(reads.every(path => ['/session', '/health', '/identity/context'].includes(path)));
      if (origin === 'http://127.0.0.1:8080') {
        assert.match(text, /In the zeroOS app on this Mac, choose Open zeroOS/);
        assert.doesNotMatch(text, /Waiting for the local zeroOS service/);
      } else {
        assert.doesNotMatch(text, /Open zeroOS/);
      }
      for (const unavailable of [SERVICE_DOWN, refused(403)]) {
        shell.setRoute(unavailable); await revalidateStudioAccess();
        assert.match(words(shell.render()), /Waiting for the local zeroOS service/);
        assert.doesNotMatch(words(shell.render()), /Open zeroOS/);
      }
      shell.setRoute(RECOVERED); shell.sync(); await shell.settle();
      assert.equal(shell.render().type, BootScreen);
    });
  });
}

for (const lifecycle of ['ready', 'active'] as const) test(`${lifecycle} waits for hydration and never reuses another session's content`, async () => {
  await withShell(async shell => {
    shell.setRoute(RECOVERED); shell.sync(); await shell.settle();
    useZeroOS.setState({lifecycle, lifecycleRequest: null, stopIndex: -1,
      hydrateConversations: async () => true, hydrateProjects: async () => {},
    });
    assert.match(words(shell.render()), /Refreshing your content/);
    shell.hydrate(); await shell.settle();
    assert.doesNotMatch(words(shell.render()), /Refreshing your content/);
    shell.setRoute(path => path !== '/identity/context' ? RECOVERED(path)
      : json(200, {data: {status: 'ready', context: {account: 'studio', sessionId: 'different-session', writer: 'ok', subcontexts: {content: true}}}}));
    await revalidateStudioAccess();
    assert.match(words(shell.render()), /Refreshing your content/);
  });
});

for (const lifecycle of ['recovery', 'startup_failed'] as const) test(`${lifecycle} retains the unhydrated identity fence`, async () => {
  await withShell(async shell => {
    shell.setRoute(RECOVERED); shell.sync(); await shell.settle();
    useZeroOS.setState({lifecycle, lifecycleRequest: null, stopIndex: -1});
    assert.match(words(shell.render()), /Refreshing your content/);
  });
});

test('a shell status read leaves a confirmed local shutdown under the progress screen’s ownership', async () => {
  await withShell(async shell => {
    const shutdownHandoff = new Promise<never>(() => {});
    useZeroOS.setState({lifecycle:'ready', lifecycleRequest:'stop', shutdownHandoff});
    // This content summary can report OFF without a completion receipt.
    shell.setRoute(RECOVERED);
    shell.sync();
    await shell.settle();
    assert.equal(useZeroOS.getState().lifecycleRequest,'stop');
    assert.equal(useZeroOS.getState().shutdownHandoff,shutdownHandoff);
    assert.equal(shell.render().type,ShutdownScreen);
  });
});

for (const lifecycle of ['ready', 'recovery'] as const) test('a fresh '+lifecycle+' read reconciles an unknown Stop without certifying a markerless OFF', async () => {
  await withShell(async shell => {
    const issue = { detail: 'The confirmed shutdown is unverified.' };
    useZeroOS.setState({lifecycle:'stopping', lifecycleRequest:null, shutdownHandoff:undefined, shutdownIssue:issue});
    shell.setRoute(RECOVERED);
    shell.render(); shell.sync(); await shell.settle();
    assert.equal(useZeroOS.getState().shutdownIssue, issue);
    assert.equal(shell.render().type, ShutdownScreen);
    const actions:string[]=[];
    shell.setRoute(async path => {
      if (path.startsWith('/lifecycle/stop')) actions.push(path);
      if (path !== '/runtime/availability') return RECOVERED(path);
      return json(200,projected(lifecycle));
    });
    shell.sync(); await shell.settle();
    assert.equal(useZeroOS.getState().lifecycle,lifecycle);
    assert.equal(useZeroOS.getState().shutdownIssue,undefined);
    assert.notEqual(shell.render().type,ShutdownScreen);
    assert.deepEqual(actions,[]);
  });
});

test('a delayed shell read from a settled gesture cannot dismiss a new one', async () => {
  await withShell(async shell => {
    const issue = {detail:'Unconfirmed earlier shutdown.'};
    useZeroOS.setState({lifecycle:'ready',lifecycleRequest:null,shutdownIssue:issue});
    let answer!:(response:Response)=>void;
    shell.setRoute(path => path === '/runtime/availability' ? new Promise(resolve=>{answer=resolve;}) : RECOVERED(path));
    shell.render(); shell.sync(); await shell.settle();
    const next=new Promise<never>(()=>{});
    useZeroOS.setState({lifecycleRequest:'stop',shutdownHandoff:next,shutdownIssue:undefined});
    answer(await RECOVERED('/runtime/availability')); await shell.settle();
    assert.equal(useZeroOS.getState().lifecycle,'ready');
    assert.equal(useZeroOS.getState().shutdownHandoff,next);
    assert.equal(useZeroOS.getState().lifecycleRequest,'stop');
  });
});

test('an earlier READY summary cannot undo the newer confirmed local OFF',async()=>{
 await withShell(async shell=>{
   const cleanOff={lifecycle:'off',runtime:unknownDetailRuntime,shutdownCompletedAt:'2026-11-28T05:00:00.000Z',stopStages:[],bootStages:[],bootIndex:-1,stopIndex:6,recovery:{progress:0}};
   const ready=()=>json(200,projected('ready'));
   let answer!:(r:Response)=>void; let stops=0;
   shell.setRoute(p=>p==='/runtime/availability'?ready():RECOVERED(p));shell.sync();await shell.settle();
   assert.equal(useZeroOS.getState().lifecycle,'ready');
   shell.setRoute(p=>{
      if(p==='/runtime/availability')return new Promise(r=>{answer=r});
      if(p==='/lifecycle/stop'){stops++;return json(200,cleanOff);}
      return RECOVERED(p);
   });
   shell.render();shell.sync();await shell.settle();assert.equal(typeof answer,'function');
   useZeroOS.getState().beginStop();await shell.settle();assert.equal(stops,1);
   const component=harness(ShutdownScreen);
   try {component.render();component.flush();await shell.settle();
    assert.equal(useZeroOS.getState().lifecycle,'off');assert.equal(useZeroOS.getState().lifecycleRequest,null);
    answer(ready());await shell.settle();
    assert.equal(useZeroOS.getState().lifecycle,'off','old READY must not reverse real ShutdownScreen clean OFF receipt');
   }finally{component.restore();}
 });
});



for (const newer of ['completed Start','concurrent status'] as const) test('a delayed OFF read cannot overwrite '+newer, async () => {
  await withShell(async shell => {
    const ready = () => json(200,projected('ready'));
    shell.setRoute(RECOVERED); shell.sync(); await shell.settle();
    let answer!:(response:Response)=>void;
    shell.setRoute(path => path === '/runtime/availability' ? new Promise(resolve=>{answer=resolve;}) : RECOVERED(path));
    shell.render(); shell.sync(); await shell.settle();
    if(newer==='completed Start'){
      useZeroOS.getState().start();
      assert.equal(useZeroOS.getState().lifecycleRequest,'start');
      useZeroOS.setState({lifecycle:'ready', lifecycleRequest:null});
    } else {
      shell.setRoute(path=>path==='/runtime/availability'?ready():RECOVERED(path));
      shell.sync(); await shell.settle();
    }
    assert.equal(useZeroOS.getState().lifecycle,'ready');
    answer(await RECOVERED('/runtime/availability')); await shell.settle();
    assert.equal(useZeroOS.getState().lifecycle,'ready');
  });
});

test('a verified Admin downgrade clears displayed detail and discards an earlier Admin read', async () => {
  await withShell(async shell => {
    let admin = true;
    let answer!: (response:Response) => void;
    shell.setRoute(path => {
      if (path === '/identity/context') return json(200, {data: {status:'ready',context:{
        account:'studio',context:admin?'admin':'content',sessionId:'s1',writer:'ok',subcontexts:{content:true,admin},
      }}});
      if (path === '/runtime/availability') return json(200, projected('stopping'));
      if (path === '/lifecycle/status') return new Promise(resolve => {answer=resolve;});
      return RECOVERED(path);
    });
    await revalidateStudioAccess();
    shell.render(); shell.sync(); await shell.settle();
    const polls:Array<() => void> = [];
    window.setTimeout = ((callback:() => void, delay:number) => {
      if (delay===250) polls.push(callback);
      return polls.length;
    }) as typeof window.setTimeout;
    const detail = (message:string) => json(200, {lifecycle:'stopping',runtime:unknownDetailRuntime,bootStages:[],bootIndex:-1,stopIndex:0,
      stopStages:[{name:STOP_STAGES_LIST[0],state:'running',message}]});
    const component = harness(ShutdownScreen);
    try {
      component.render(); component.flush();
      polls.shift()!(); await shell.settle();
      answer(detail('Previously visible Admin stage')); await shell.settle();
      assert.match(words(component.render()), /Previously visible Admin stage/);
      polls.shift()!(); await shell.settle();
      admin=false;
      await revalidateStudioAccess();
      assert.doesNotMatch(words(component.render()), /Previously visible Admin stage/);
      answer(detail('Delayed private Admin stage')); await shell.settle();
      assert.doesNotMatch(words(component.render()), /Delayed private Admin stage/);
      assert.equal(useZeroOS.getState().stopIndex,-1);
    } finally {component.restore();}
  });
});

test('L1 AppShell:201 — after reconnecting from the runtime card, the next status read clears the splash', async () => {
  await withShell(async (shell) => {
    shell.sync(); await shell.settle();
    assert.equal(supervisorScreen(shell.view()), 'runtime-unavailable');
    // The service stops answering: an access revalidation fails (as the visibility/pause
    // handler would), studio.generation changes, React re-runs the sync effect.
    shell.setRoute(SERVICE_DOWN);
    await revalidateStudioAccess();
    shell.render(); shell.sync(); await shell.settle();
    assert.equal(shell.view().reconnecting, true, 'precondition: retrying from the runtime card shows the reconnect splash');
    assert.equal(shell.render().type, SupervisorStatusScreen);
    // The service and runtime come back; the scheduled retry reads status successfully.
    shell.setRoute(RECOVERED);
    await shell.fireTimer();
    assert.equal(shell.view().reconnecting, false, 'the status read must clear the reconnect splash');
    assert.equal(supervisorScreen(shell.view()), 'app');
    assert.notEqual(shell.render().type, SupervisorStatusScreen, 'splash stuck after recovery');
  });
});


for (const outcome of ['complete','runtime-reservation','held','no-session','unavailable','different-session','removed','expiry'] as const) test(`OFF native phone confirmation hidden handoff: ${outcome}`, async () => {
  await withShell(async shell => {
    shell.setRoute(RECOVERED); shell.sync(); await shell.settle();
    useZeroOS.setState({lifecycle: 'off', lifecycleRequest: null, stopIndex: -1});
    const initialShell = shell.render(); assert.equal(initialShell.type, BootScreen); shell.observe(); shell.presentation();
    const original = globalThis.fetch;
    const pending = {status:'ready',root:'/synthetic/root',storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3',epoch:1,revision:3,configurationSha256:'1'.repeat(64),legacyOrigin:null,associationProposal:{sha256:'a'.repeat(64)},profile:{version:1,storeId:'ba7b1fa0-87c6-4e2d-b6d1-a8d7d9ba2ae3',origin:'https://alpha.test:8443',rpId:'alpha.test',bindAddress:'127.0.0.1',serviceMode:'personal-text-projects',certificate:{provider:'external-pem',certificate:'leaf.pem',privateKey:'key.pem'}}};
    let signal: AbortSignal | undefined, complete!: (response: Response) => void, posts = 0;
    globalThis.fetch = async (input, init) => {
      if (!String(input).includes('/identity/private-connection')) return original(input, init);
      if (init?.method !== 'POST') return Response.json({ok:true,data:pending});
      posts++; signal = init.signal!;
      return new Promise((resolve,reject) => {complete=resolve;signal!.addEventListener('abort',()=>reject(Error('request cancelled')),{once:true});});
    };
    const ui = harness(() => PendingPhoneSetup());
    try {
      ui.render(); ui.flush(); await shell.settle();
      elements(ui.render()).find(e=>words(e)==='Finish iPhone setup')!.props.onClick!(); await shell.settle();
      assert.equal(posts,1); assert.equal(signal?.aborted,false);
      shell.visibility('hidden'); const hidden = shell.render();
      // React removes the child when AppShell replaces BootScreen. Run the real child's cleanup.
      if (hidden.type !== BootScreen) ui.unmount();
      assert.equal(signal?.aborted,false,'native activation must not cancel its browser-owned request');
      assert.equal(hidden.type,BootScreen); assert.equal((hidden.props as {accessChecking?:boolean}).accessChecking,true);
      if (outcome === 'complete' || outcome === 'runtime-reservation') {
        if (outcome === 'runtime-reservation') {
          let runtimeReads = 0, handlerCalls = 0;
          await withStoppedHostConfiguration(async () => {
            shell.setRoute(async (pathname,search) => {
              if (pathname !== '/runtime/availability') return RECOVERED(pathname);
              assert.equal(search,'?schema=2');
              runtimeReads++;
              let response!:Response;
              await dispatchRoutes({req:{method:'GET'},res:{},url:new URL('http://127.0.0.1:8787/runtime/availability'+search),sendJson:(_res,status,body)=>{response=json(status,body);}} as RouteContext,[async context=>{handlerCalls++;return lifecycleStatus(context);}]);
              assert.equal(response.status,200);
              return response;
            });
            shell.sync(); await shell.settle();
            assert.equal(runtimeReads,1); assert.equal(handlerCalls,1,'memory-only observation reaches its existing handler');
            const during = shell.render();
            if(during.type !== BootScreen || during.key !== initialShell.key) ui.unmount();
            assert.equal(signal?.aborted,false,'expected stopped-owner observation contention must not cancel native confirmation');
            assert.equal(during.type,BootScreen);
          });
          shell.setRoute(RECOVERED);
        }
        complete(Response.json({ok:true,data:{...pending,status:'restart-required',associationProposal:undefined,configurationSha256:'2'.repeat(64)}}));
        await shell.settle(); assert.match(words(ui.render()),/iPhone setup saved/); assert.equal(posts,1);
        shell.visibility('visible'); await shell.settle(); const returned = shell.render(); assert.equal(returned.type,BootScreen); assert.equal(returned.key,initialShell.key);
      } else {
        if (outcome === 'removed') useZeroOS.setState({lifecycleRequest:'stop'});
        else if (outcome === 'expiry') {
          // Do not settle the async return read before firing the existing deadline.
          shell.visibility('visible'); shell.expireRecheck();
        } else {
          shell.setRoute(path => path !== '/identity/context' ? RECOVERED(path)
            : outcome === 'no-session' ? json(401,{code:'ZEROOS-IDENTITY-001'})
            : outcome === 'unavailable' ? json(503,{})
            : json(200,{data:{status:'ready',context:{account:'studio',sessionId:outcome === 'different-session'?'s2':'s1',writer:'ok',subcontexts:{content:outcome !== 'held'}}}}));
          await revalidateStudioAccess();
        }
        const ended = shell.render();
        assert.ok(ended.type !== BootScreen || ended.key !== initialShell.key,'real loss/expiry/replacement removes old component lifetime');
        ui.unmount(); assert.equal(signal?.aborted,true,'real unmount must cancel existing request');
        await shell.settle(); assert.doesNotMatch(words(ui.render()),/iPhone setup saved/); assert.equal(posts,1);
      }
    } finally {ui.restore();globalThis.fetch=original;}
  });
});


test('real retained BootScreen makes all controls inert during access checking', () => {
  const previous=useZeroOS.getState();
  const initial=useZeroOS.getInitialState();
  const originalInitial={...initial};
  const offAdmin={lifecycle:'off',lifecycleRequest:null,access:'admin',localSeat:true} as const;
  try {
    Object.assign(initial,offAdmin);
    useZeroOS.setState(offAdmin);
    const html=renderToStaticMarkup(<BootScreen accessChecking />);
    assert.match(html, /inert=""/); assert.match(html,/aria-busy="true"/);
    assert.match(html,/Start zeroOS/);
  } finally {
    Object.assign(initial,originalInitial);
    useZeroOS.setState(previous);
  }
});

function lifecycleBoundary(outer:React.ReactElement){
  const internals=(React as unknown as {__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE:{H:unknown}}).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE,prior=internals.H;
  internals.H={useSyncExternalStore:(_s:unknown,get:()=>unknown)=>get(),useDebugValue(){},useEffect(){},useLayoutEffect(){},useEffectEvent:(fn:unknown)=>fn,useRef:(current:unknown)=>({current}),useState:(v:unknown)=>[typeof v==='function'?(v as ()=>unknown)():v,()=>{}],useCallback:(fn:unknown)=>fn,useMemo:(fn:()=>unknown)=>fn()};
  let boundary!:React.ReactElement<{children:React.ReactNode}>;
  try{boundary=(outer.type as (props:unknown)=>React.ReactElement<{children:React.ReactNode}>)(outer.props);}finally{internals.H=prior;}
  return boundary;
}

for(const completed of [false,true])test(`actual AppShell OFF Admin reaches Network without Start: completed shutdown=${completed}`,async()=>{
 await withShell(async shell=>{
  const admin:Route=path=>path==='/identity/context'?json(200,{data:{status:'ready',context:{account:'studio',context:'admin',sessionId:'s1',writer:'ok',subcontexts:{content:true,admin:true}}}}):RECOVERED(path);
  shell.setRoute(admin);shell.sync();await shell.settle();
  let starts=0;useZeroOS.setState({lifecycle:'off',lifecycleRequest:null,stopIndex:completed?STOP_STAGES_LIST.length-1:-1,localSeat:true,start:()=>{starts++;}});
  const outer=shell.render();
  const {OffNetworkSetup}=await import('../src/components/zeroos/OffNetworkSetup');
  // Walk the actual lifecycle screen to its setup boundary, then retain that component's hook state across the click.
  const boundary=lifecycleBoundary(outer);
  assert.equal(boundary.type,OffNetworkSetup);
  const ui=harness(()=>OffNetworkSetup(boundary.props));
  try{const closed=ui.render();assert.match(renderToStaticMarkup(closed),/Network settings/,'the actual outer shell must expose normal OFF navigation');elements(closed).find(e=>!!e.props.onClick&&words(e)==='Network settings')!.props.onClick!();const open=ui.render();assert.match(words(open),/Back to OFF/);
   const {NetworkView,NetworkPagePresentation}=await import('../src/components/zeroos/system/Network');const network=elements(open).find(e=>e.type===NetworkView)!;assert.ok(network);
   const original=globalThis.fetch;let posts=0;
   const stored={version:1 as const,origin:'https://preview.test',rpId:'preview.test',bindAddress:'127.0.0.1',listenPort:8443,serviceMode:'personal-text-projects' as const,certificate:{provider:'external-pem' as const,certificate:'leaf.pem',privateKey:'key.pem'},storeId:'00000000-0000-4000-8000-000000000000'};
   const snapshot={status:'ready',root:'/synthetic/root',storeId:stored.storeId,epoch:1,revision:1,configurationSha256:'1'.repeat(64),profile:stored,legacyOrigin:null};
   globalThis.fetch=async(url,init)=>{if(new URL(String(url)).pathname==='/identity/p3-network-status'){assert.equal(init?.method,undefined);return Response.json({ok:false},{status:503});}assert.equal(new URL(String(url)).pathname,'/identity/private-connection');if(init?.method==='POST'){posts++;assert.deepEqual(JSON.parse(String(init.body)),{routeAction:'select-current',expectedRevision:1,configurationSha256:'1'.repeat(64)});return Response.json({ok:true,data:{...snapshot,status:'restart-required',profile:{...stored,version:2,routeBinding:{version:1,nodeId:'preview_node',tailnetDnsName:'preview.ts.net',ipv4:'100.64.10.1'}}}});}return Response.json({ok:true,data:snapshot});};
   const page=harness(()=>NetworkView(network.props));
   try{page.render();page.flush();await shell.settle();const profile=page.render(),presented=NetworkPagePresentation(profile.props);
    const output=process.env.OFF_NETWORK_EVIDENCE_DIR;
    if(output){assert.ok(output.startsWith('/private/tmp/'));await fs.mkdir(output,{recursive:true});
     const replace=(node:React.ReactNode):React.ReactNode=>node===network?presented:Array.isArray(node)?React.Children.map(node,replace):React.isValidElement<{children?:React.ReactNode}>(node)?React.cloneElement(node,{children:replace(node.props.children)}):node;
     await fs.writeFile(path.join(output,completed?'stopped-off.html':'initial-off.html'),renderToStaticMarkup(closed));await fs.writeFile(path.join(output,completed?'stopped-network.html':'initial-network.html'),renderToStaticMarkup(replace(open)));
    }
    // 205 S8-a: the Home network row is step 2 of the "Other computers (browser)" section (OtherComputersSection's control).
    const {OtherComputersSection}=await import('../src/components/zeroos/system/P3EasySetup');
    const homeRow=elements(presented).filter(e=>e.type===OtherComputersSection).flatMap(e=>elements(OtherComputersSection(e.props as Parameters<typeof OtherComputersSection>[0])));
    homeRow.find(e=>!!e.props.onClick&&words(e)==='Set up')!.props.onClick!();await shell.settle();assert.equal(posts,1);assert.equal(page.render().props.view?.status,'restart-required');assert.equal(starts,0);
   }finally{page.restore();globalThis.fetch=original;}
   // Network r2-5 / t2059u: Personal tools is an emergency switch on the OFF screen; it changes only while zeroOS is off.
   const {PersonalToolsSection,PersonalToolsPresentation}=await import('../src/components/zeroos/users-access/PersonalToolsSection');
   const toolsElement=elements(open).find(e=>e.type===PersonalToolsSection);assert.ok(toolsElement,'the OFF screen keeps a Personal tools control');
   let toolPosts=0;
   globalThis.fetch=async(url,init)=>{assert.equal(new URL(String(url)).pathname,'/identity/private-connection');if(init?.method==='POST'){toolPosts++;assert.deepEqual(JSON.parse(String(init.body)),{serviceMode:'personal-granted-tools-v1',expectedRevision:1,configurationSha256:'1'.repeat(64)});return Response.json({ok:true,data:{...snapshot,status:'restart-required',profile:{...stored,serviceMode:'personal-granted-tools-v1'}}});}return Response.json({ok:true,data:snapshot});};
   const tools=harness(()=>PersonalToolsSection(toolsElement!.props));
   try{tools.render();tools.flush();await shell.settle();const shown=PersonalToolsPresentation(tools.render().props);
    assert.match(words(shown),/Emergency switch\. You can change it only while zeroOS is off\./);assert.doesNotMatch(words(shown),/Users & Access|on this page/);
    const enable=elements(shown).find(e=>!!e.props.onClick&&words(e)==='Enable personal tools')!;assert.ok(enable);assert.equal(enable.props.disabled,false,'changeable while OFF');
    enable.props.onClick!();await shell.settle();assert.equal(toolPosts,1);assert.equal(tools.render().props.view?.status,'restart-required');assert.equal(starts,0);
   }finally{tools.restore();globalThis.fetch=original;}
   pauseStudioContent();assert.equal((ui.render() as React.ReactElement<{inert?:boolean}>).props.inert,true,'retained same-session setup is inert during recheck');await revalidateStudioAccess();
   elements(open).find(e=>!!e.props.onClick&&words(e)==='Back to OFF')!.props.onClick!();assert.match(words(ui.render()),/Network settings/);assert.equal(starts,0);assert.equal(useZeroOS.getState().lifecycle,'off');assert.equal(useZeroOS.getState().lifecycleRequest,null);
  }finally{ui.restore();}
 });
});

for(const state of ['ordinary','held','checking','disabled','starting','unknown'] as const)test(`actual AppShell refuses OFF setup navigation for ${state}`,async()=>{
 await withShell(async shell=>{
  shell.setRoute(path=>path==='/identity/context'?json(200,{data:state==='disabled'?{status:'unavailable',state:'disabled'}:{status:'ready',context:{account:'studio',context:state==='ordinary'?'content':'admin',sessionId:'s1',writer:'ok',subcontexts:{content:state!=='held',admin:state!=='ordinary'}}}}):RECOVERED(path));
  if(state!=='unknown'){shell.sync();await shell.settle();}
  useZeroOS.setState({lifecycle:state==='starting'?'starting':'off',lifecycleRequest:null,stopIndex:-1,localSeat:true});if(state==='checking')pauseStudioContent();
  const outer=shell.render();
  if(outer.type===BootScreen||outer.type===ShutdownScreen){const boundary=lifecycleBoundary(outer),{OffNetworkSetup}=await import('../src/components/zeroos/OffNetworkSetup');if(boundary.type===OffNetworkSetup){const ui=harness(()=>OffNetworkSetup(boundary.props));try{assert.doesNotMatch(renderToStaticMarkup(ui.render()),/Network settings|Home network/);}finally{ui.restore();}}else assert.doesNotMatch(renderToStaticMarkup(boundary),/Network settings|Home network/);}
  else assert.doesNotMatch(renderToStaticMarkup(outer),/Network settings|Home network/);
 });
});


for(const decision of ['approve','deny'] as const)test(`actual pending association owner survives real authenticated health and availability polls: ${decision}`,async t=>{
 const f=await associationPollingFixture(t);
 await withShell(async shell=>{
  shell.setRoute((path,search)=>f.fetch('http://127.0.0.1:8787'+path+(search??'')));shell.sync();await shell.settle();
  useZeroOS.setState({lifecycle:'off',lifecycleRequest:null,stopIndex:-1});
  const before=shell.render();assert.equal(before.type,BootScreen,words(before));shell.observe();shell.presentation();
  const original=globalThis.fetch;globalThis.fetch=f.fetch;
  const ui=harness(()=>PendingPhoneSetup());
  try{
   ui.render();ui.flush();await shell.settle();
   elements(ui.render()).find(e=>words(e)==='Finish iPhone setup')!.props.onClick!();
   await f.nativeEntered;assert.equal(f.posts,1);await f.verifyUnchanged();
   shell.visibility('hidden');assert.equal(shell.render().type,BootScreen);
   for(let poll=0;poll<3;poll++){
    shell.sync();await shell.settle();const current=shell.render();
    if(current.type!==BootScreen||current.key!==before.key)ui.unmount();
    assert.equal(current.type,BootScreen,'real stopped-owner polls must not replace the pending setup');
    assert.equal(current.key,before.key);
   }
   const reads=f.observations.filter(v=>v.path==='/health'||v.path==='/runtime/availability');
   assert.ok(reads.filter(v=>v.path==='/health').length>=3);assert.ok(reads.filter(v=>v.path==='/runtime/availability').length>=3);
   assert.ok(reads.every(v=>v.status===200));
   assert.equal((await f.unauthenticated('http://127.0.0.1:8787/runtime/availability')).status,401);
   for(const url of ['/config','/conversations?access=user','/backup/status','/health?extra=1','/runtime/availability?extra=1'])assert.equal((await f.fetch('http://127.0.0.1:8787'+url)).status,409,url);
   assert.equal((await f.fetch('http://127.0.0.1:8787/health',{method:'POST',body:'{}'})).status,409);
   assert.ok(f.observations.some(v=>v.path==='/ai-runtime/requests'&&v.status===409),'protected OFF chat observation stays refused without removing boot');
   if(decision==='approve')f.approve();else f.deny();
   await f.postSettled;await shell.settle();assert.equal(f.posts,1);
   if(decision==='approve'){assert.match(words(ui.render()),/iPhone setup saved/);await f.verifySaved();}
   else{assert.match(words(ui.render()),/not confirmed/);assert.doesNotMatch(words(ui.render()),/setup saved/);await f.verifyUnchanged();}
  }finally{f.deny();ui.restore();globalThis.fetch=original;await shell.settle();}
 });
});
