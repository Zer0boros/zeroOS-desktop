// F2 v2 (signed 8f9de05 preview). After Shut down + Start, a reachable zeroOS refused ZER0's local
// session with 401 ZEROOS-SESSION-001 (server/identityRoutes.test.ts "launcher bearer ... required
// first"). The page then showed the gated shell with "Waiting for zeroOS ... to start" and a refresh
// that could never succeed. Re-entry stays the deliberate native Local services → Reconnect; the page
// only names it. No page message, bridge change, automatic entry or pairing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ZER0Shell} from '../src/zer0/ZER0Shell';
import {interpretStudioContext,revalidateStudioAccess,studioAccess} from '../src/lib/zeroos/studioAccess';
import {localServicesLocation,sessionEndedDirections,SESSION_ENDED_STATUS} from '../src/zer0/state/sessionEnded';

const read=(p:string)=>readFileSync(new URL(`../${p}`,import.meta.url),'utf8');
type Mode='session-ended'|'signed-out'|'transport';
async function poll(mode:Mode,times=3){
  const paths:string[]=[];const saved=Object.getOwnPropertyDescriptor(globalThis,'fetch');
  Object.defineProperty(globalThis,'fetch',{configurable:true,writable:true,value:async(input:RequestInfo|URL)=>{
    const path=new URL(String(input instanceof Request?input.url:input)).pathname;paths.push(path);
    if(path==='/session')return mode==='signed-out'?new Response(null,{status:204}):Response.json({ok:false,code:'ZEROOS-SESSION-001'},{status:401});
    if(path==='/health'){if(mode==='transport')throw new TypeError('Failed to fetch');return Response.json({ok:true,service:'zeroos-supervisor-api'});}
    if(path==='/identity/context')return mode==='signed-out'?Response.json({ok:false,code:'ZEROOS-IDENTITY-001'},{status:401}):Response.json({ok:false,code:'ZEROOS-SESSION-001'},{status:401});
    throw new Error('Unexpected request '+path);
  }});
  try{for(let i=0;i<times;i++)await revalidateStudioAccess('content');}finally{if(saved)Object.defineProperty(globalThis,'fetch',saved);else Reflect.deleteProperty(globalThis,'fetch');}
  return paths;
}
const render=()=>renderToStaticMarkup(createElement(ZER0Shell));
const REFRESH='aria-label="Reconnect and refresh reads"';

test('only a 401 launcher-session refusal from a reachable service is marked as an ended local session',()=>{
  const ended=interpretStudioContext(401,{reason:'ZEROOS-SESSION-001'});
  assert.deepEqual({phase:ended.phase,enabled:ended.enabled,reachable:ended.reachable,sessionEnded:ended.sessionEnded},{phase:'unavailable',enabled:false,reachable:true,sessionEnded:true});
  assert.doesNotMatch(ended.message,/Studio|sign-in|trusted local controller|restart/i);
  for(const status of [403,503])assert.equal(interpretStudioContext(status,{reason:'ZEROOS-SESSION-001'}).sessionEnded,undefined,String(status));
  const signedOut=interpretStudioContext(401,{reason:'ZEROOS-IDENTITY-001'});
  assert.equal(signedOut.phase,'no-session');assert.equal(signedOut.sessionEnded,undefined);
});

test('ended local session: the active gated header names the native Reconnect and drops the refresh that cannot succeed',async()=>{
  const paths=await poll('session-ended');
  assert.equal(studioAccess.get().phase,'unavailable');assert.equal(studioAccess.get().sessionEnded,true);
  const html=render();
  assert.ok(html.includes(`<span>${SESSION_ENDED_STATUS}</span>`));
  assert.ok(html.includes(`<p>${sessionEndedDirections('at the top of this window').replace(/'/g,'&#x27;')}</p>`),html.slice(html.indexOf('<main'),html.indexOf('</main>')));
  assert.ok(!html.includes(REFRESH),'no in-page refresh while the session is ended');
  assert.ok(html.includes('aria-label="Settings" disabled'),'Settings stays unavailable in this state');
  assert.ok(!html.includes('Waiting for zeroOS to start'));
  assert.doesNotMatch(html,/restart|sign-in|Pair ZER0/i);
  // No automatic entry, resume or pairing: polling reads only the bootstrap, health and context routes.
  assert.deepEqual([...new Set(paths)].sort(),['/health','/identity/context','/session']);
});

test('transport loss keeps the existing waiting copy and its read-only retry unchanged',async()=>{
  await poll('transport');
  assert.equal(studioAccess.get().phase,'unavailable');assert.equal(studioAccess.get().reachable,false);assert.equal(studioAccess.get().sessionEnded,undefined);
  const html=render();
  assert.ok(html.includes('<span>Waiting for zeroOS</span>'));assert.ok(html.includes('<p>Waiting for zeroOS to start</p>'));
  assert.ok(html.includes(REFRESH),'read-only retry offered for an unreachable service');
  assert.ok(!html.includes(SESSION_ENDED_STATUS));
  const shell=read('src/zer0/ZER0Shell.tsx');
  assert.ok(shell.includes(`${REFRESH} title="Reconnect and refresh reads" onClick={()=>void revalidateStudioAccess('content')}`),'gated retry is the unchanged access recheck');
  assert.ok(shell.includes(`${REFRESH} title="Reconnect and refresh reads" disabled={state.connection.status==='loading'} onClick={()=>void controller.connect().then(()=>chat.refresh())}`),'full-shell header retry unchanged');
  assert.ok(shell.includes('onReconnect={()=>void controller.connect().then(()=>chat.refresh())}'),'Settings retry unchanged');
});

test('explicit sign-out or Forget (401 ZEROOS-IDENTITY-001) keeps Content paused and never re-enters',async()=>{
  const paths=await poll('signed-out');
  assert.equal(studioAccess.get().phase,'no-session');assert.equal(studioAccess.get().sessionEnded,undefined);
  const html=render();
  assert.ok(html.includes('<h1>Content paused</h1>'));assert.ok(html.includes('Check access again'));
  assert.ok(!html.includes(SESSION_ENDED_STATUS));
  assert.deepEqual([...new Set(paths)].sort(),['/health','/identity/context','/session']);
});

test('the page has no new route to native sign-in: no reconnect message and an unchanged decoration bridge',()=>{
  for(const file of ['src/zer0/state/sessionEnded.ts','src/lib/zeroos/studioAccess.ts'])assert.doesNotMatch(read(file),/zer0ConnectionStatus|postMessage|zer0:revalidate/,file);
  const shell=read('src/zer0/ZER0Shell.tsx');
  assert.doesNotMatch(shell,/request:\s*'reconnect'|dispatchEvent\(new (Custom)?Event\('zer0:revalidate'/,'the page never asks for or fakes the native revalidation');
  assert.equal(shell.split('zer0ConnectionStatus?.postMessage(').length-1,1,'one existing diagnostics publication');
  assert.ok(shell.includes('zer0ConnectionStatus?.postMessage(diagnostics)'),'it posts only the decoration projection');
  const swift=read('native/zer0/WindowHost.swift');
  const bridge=swift.slice(swift.indexOf('final class ConnectionStatusBridge'),swift.indexOf('/// Owner-window coordinates only'));
  assert.ok(bridge.includes('let value=ConnectionProjection(message.body),gate.accept(value) else{return}'));
  assert.doesNotMatch(bridge,/reconnect/i);
});

test('the named location follows the traced native chrome placement',()=>{
  // ChromePresentation: the marker names the window-button side; Local services sits opposite.
  const chrome=read('native/zer0/ChromePresentation.swift');
  assert.ok(chrome.includes('let side = window.windowTitlebarLayoutDirection == .rightToLeft ? "right" : "left"'));
  assert.ok(chrome.includes('right ? services.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 12) : services.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -12)'));
  assert.ok(read('native/zer0/WindowHost.swift').includes('services.setAccessibilityLabel("Local services and connection")'));
  assert.equal(localServicesLocation('left'),'at the top right of this window');
  assert.equal(localServicesLocation('right'),'at the top left of this window');
  assert.equal(localServicesLocation(undefined),'at the top of this window');
});

test('native and page diagnostics say ended or needs reconnecting, not refused',()=>{
  assert.ok(read('native/zer0/ConnectionDiagnostics.swift').includes('"The session ended or needs reconnecting. Choose Reconnect."'));
  assert.ok(read('src/zer0/state/connectionDiagnostics.ts').includes("AUTHORITY_DENIED:'The session ended or needs reconnecting. Choose Reconnect in Local services (⋯).'"));
  for(const file of ['native/zer0/ConnectionDiagnostics.swift','src/zer0/state/connectionDiagnostics.ts'])assert.doesNotMatch(read(file),/session was refused/i,file);
});
