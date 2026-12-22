import {connectedAvailabilityFixture} from './runtimeAvailability.fixture';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SettingsDrawer} from '../src/zer0/context/SettingsDrawer';
import {createPresentation} from '../src/zer0/presentation';
import {connectionOverview,connectionProjection} from '../src/zer0/state/connectionDiagnostics';
import {NavigationController} from '../src/zer0/state/presentation';
import {ProductClient} from '../src/zer0/api/productClient';
for(const [lifecycle,title] of [['off','Waiting for zeroOS to start'],['starting','zeroOS starting…'],['ready','Connected to zeroOS'],['active','zeroOS working'],['stopping','zeroOS stopping…'],['recovery','zeroOS recovery required'],['startup_failed','zeroOS unavailable for normal Coding operations']])test(`attach-only operational headline ${lifecycle}`,async()=>{
 const calls:string[]=[];
 const nav=new NavigationController(new ProductClient(async input=>{const path=new URL(String(input)).pathname;calls.push(path);
 if(path==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
 if(path==='/session')return new Response(null,{status:204});
 if(path==='/runtime/availability')return Response.json(connectedAvailabilityFixture(lifecycle, lifecycle==='ready'||lifecycle==='active'));
 return Response.json({ok:false,code:'NOT_ACTIVATED'},{status:409});}));
 await nav.connect();const p=connectionProjection(nav.getSnapshot(),null);
 assert.equal(p.status,'online');assert.equal(p.session,'verified');assert.equal(p.product,'not_activated');
 assert.equal(connectionOverview(p,null).title,title);
 const markup=renderToStaticMarkup(createElement(SettingsDrawer,{connection:nav.getSnapshot().connection,diagnostics:p,readiness:null,loading:false,presentation:createPresentation(1440),onClose(){},onToggleNavigation(){},onToggleContext(){},onReconnect(){}}));
 assert.ok(markup.includes(`<dt>ZER0 connection</dt><dd>${title}</dd>`),'Settings must use protected operational state');
 assert.deepEqual(calls,['/health','/session','/runtime/availability','/coding/product/workspaces']);
});
test('both native ZER0 builds exclude the shared server and process authority',()=>{
 for(const file of ['ZER0App.swift','SessionHost.swift','FrontendHost.swift','ReleaseLocation.swift','WindowHost.swift']){
  const source=readFileSync(`native/zer0/${file}`,'utf8');assert.doesNotMatch(source,/Process\(\)|process\.interrupt\(|process\.terminate\(|makeLauncher|makeHelper|startServices|startClicked/);
 }
 for(const file of ['build-dev.py','build-release.py'])assert.doesNotMatch(readFileSync(`native/zer0/${file}`,'utf8'),/APP_SOURCES = \['FrontendServer|ZER0DevelopmentRoot/);
});
test('trusted Quit projection module exists before implementation',async()=>{
 const module=await import('../src/zer0/state/quitProjection').catch(()=>null);
 assert.ok(module?.QuitStatusTracker,'closed frontend Quit projection is required');
});

test('AppKit hide and unhide delegate entry points pause and resume the waiting observer',()=>{
 const app=readFileSync('native/zer0/ZER0App.swift','utf8');
 assert.match(app,/func applicationDidHide\(_ notification: Notification\) \{for host in windows.hosts \{host.applicationVisibilityChanged\(false\)\}\}/);
 assert.match(app,/func applicationDidUnhide\(_ notification: Notification\) \{for host in windows.hosts \{host.applicationVisibilityChanged\(true\)\}\}/);
 const host=readFileSync('native/zer0/WindowHost.swift','utf8');
 assert.match(host,/func applicationVisibilityChanged\(_ visible:Bool\) \{\s*let attached=visible && window.isVisible && !window.isMiniaturized\s*dockBridge\.setVisible\(attached\)\s*waiting\?\.setVisible\(attached\)/);
});

// Unknown required lifecycle is a refused observation, not a fabricated ready state.
test('attach-only unknown lifecycle shows truthful connection refusal',async()=>{
 const nav=new NavigationController(new ProductClient(async input=>{const p=new URL(String(input)).pathname;
 if(p==='/health')return Response.json({ok:true,service:'zeroos-supervisor-api',launcherSessionValid:true});
 if(p==='/session')return new Response(null,{status:204});
 return Response.json(connectedAvailabilityFixture('unknown', false));}));
 await nav.connect();const p=connectionProjection(nav.getSnapshot(),null);
 assert.equal(p.status,'offline');assert.equal(p.code,'SOURCE_UNAVAILABLE');
 assert.equal(connectionOverview(p,null).title,'Connection unverified');
 assert.doesNotMatch(connectionOverview(p,null).title,/service.*not running|Connected/);
});
