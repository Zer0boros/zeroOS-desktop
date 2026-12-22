import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {SettingsDrawer} from '../src/zer0/context/SettingsDrawer';
import {NavigationController} from '../src/zer0/state/presentation';
import {createPresentation} from '../src/zer0/presentation';
import {APPEARANCES} from '../src/lib/zeroos/appearance';

// Missing theme controls must be observable in the real Settings dialog, not a fixture menu.
test('Settings exposes both native radio modes and every real independently selectable appearance',()=>{
 const html=renderToStaticMarkup(React.createElement(SettingsDrawer,{connection:new NavigationController().getSnapshot().connection,readiness:null,loading:false,presentation:createPresentation(1440),onClose(){},onToggleNavigation(){},onToggleContext(){},onReconnect(){}}));
 assert.match(html,/<fieldset[^>]*>[\s\S]*?<legend>Color mode<\/legend>/);
 assert.match(html,/type="radio"[^>]*value="dark"/);assert.match(html,/type="radio"[^>]*value="light"/);
 assert.match(html,/<fieldset[^>]*>[\s\S]*?<legend>Appearance<\/legend>/);
 assert.equal((html.match(/name="zer0-appearance"/g)??[]).length,APPEARANCES.length);
 for(const {id,name} of APPEARANCES)assert.ok(html.includes(`value="${id}"`)&&html.includes(name),id);
 assert.doesNotMatch(html,/Current theme: dark\/brass|Future themes use/);
});

test('theme preference validates before application and only reads its own versioned key',async()=>{
 const {ThemeController,THEME_STORAGE_KEY}=await import('../src/zer0/theme');
 const calls:string[]=[];const values=new Map([['zeroos-local-v5','private zeroOS preference'],[THEME_STORAGE_KEY,JSON.stringify({version:1,mode:'light',appearance:'teal'})]]);
 const storage={getItem(key:string){calls.push(key);return values.get(key)??null;},setItem(key:string,value:string){values.set(key,value);}};
 const first=new ThemeController({storage});assert.equal(first.getSnapshot().preference.appearance,'teal');assert.equal(first.getSnapshot().preference.mode,'light');
 first.select({version:1,mode:'dark',appearance:'grok'});
 assert.deepEqual(JSON.parse(values.get(THEME_STORAGE_KEY)!),{version:1,mode:'dark',appearance:'grok'});
 assert.deepEqual(new ThemeController({storage}).getSnapshot().preference,{version:1,mode:'dark',appearance:'grok'});
 assert.deepEqual(calls,[THEME_STORAGE_KEY,THEME_STORAGE_KEY]);assert.equal(values.get('zeroos-local-v5'),'private zeroOS preference');
 for(const invalid of [null,'not json',{version:2,mode:'dark',appearance:'steel'},{version:1,mode:'auto',appearance:'teal'},{version:1,mode:'light',appearance:'brass'},{version:1,mode:'light',appearance:'steel',command:'start'}]){
  const broken={getItem(){return typeof invalid==='string'?invalid:JSON.stringify(invalid);},setItem(){}};
  assert.deepEqual(new ThemeController({storage:broken}).getSnapshot().preference,{version:1,mode:'dark',appearance:'steel'});
 }
});
test('all actual appearances and both modes apply immediately, without changing layout state',async()=>{
 const {ThemeController}=await import('../src/zer0/theme');
 const vars=new Map<string,string>();const root={dataset:{} as Record<string,string>,style:{setProperty(k:string,v:string){vars.set(k,v);}}};
 const controller=new ThemeController({root});let notices=0;const unsubscribe=controller.subscribe(()=>notices++);
 for(const appearance of APPEARANCES)for(const mode of ['dark','light'] as const){
  controller.select({version:1,mode,appearance:appearance.id});
  assert.equal(root.dataset.theme,mode);assert.equal(root.dataset.zer0Appearance,appearance.id);
  assert.equal(vars.get('--appearance-accent'),appearance.dark.accent);assert.equal(vars.get('--appearance-light-accent'),appearance.light.accent);
  assert.equal(vars.size,22);assert.equal(controller.getSnapshot().preference.appearance,appearance.id);
 }
 assert.ok(notices>=21);unsubscribe();
 const before=controller.getSnapshot();controller.select({version:1,mode:'invalid',appearance:'steel'});assert.equal(controller.getSnapshot(),before);
});
test('native bootstrap overrides browser only for a validated theme and failed persistence preserves the selected presentation',async()=>{
 const {ThemeController}=await import('../src/zer0/theme');let reads=0;
 const storage={getItem(){reads++;return JSON.stringify({version:1,mode:'dark',appearance:'green'});},setItem(){throw new Error('storage denied');}};
 const controller=new ThemeController({storage,nativePreference:{version:1,mode:'light',appearance:'ember'},saveNative:async()=>{throw new Error('native refused');}});
 assert.equal(reads,0);assert.equal(controller.getSnapshot().preference.appearance,'ember');
 controller.select({version:1,mode:'dark',appearance:'fog'});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(controller.getSnapshot().preference.appearance,'fog');assert.equal(controller.getSnapshot().saveState,'session');
 const browser=new ThemeController({storage,nativePreference:{version:1,mode:'bad',appearance:'ember'}});assert.equal(reads,1);assert.equal(browser.getSnapshot().preference.appearance,'green');
});
test('rapid native selections persist the latest choice and stale responses never replace it',async()=>{
 const {ThemeController}=await import('../src/zer0/theme');const saved:unknown[]=[];
 const controller=new ThemeController({saveNative:async(pref)=>{saved.push(pref);return pref;}});
 controller.select({version:1,mode:'dark',appearance:'deep'});controller.select({version:1,mode:'light',appearance:'boreal'});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(saved,[{version:1,mode:'light',appearance:'boreal'}]);assert.equal(controller.getSnapshot().preference.appearance,'boreal');assert.equal(controller.getSnapshot().saveState,'ready');
});
