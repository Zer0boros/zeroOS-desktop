import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Panel, selectionLensPlacement } from '../src/components/zeroos/primitives';
import { Sidebar } from '../src/components/zeroos/Sidebar';
const css = fs.readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8');
test('static Panel does not acquire actionable semantics or action motion', () => {
 const html = renderToStaticMarkup(React.createElement(Panel, { children: 'Read-only status' }));
 assert.match(html, /zero-static-panel/);
 assert.doesNotMatch(html, /zero-action-card|role="button"|tabindex/);
});
test('selected row remains visible when partially scrolled but cannot escape the host', () => {
 const host={top:100,left:20,right:220,bottom:400,width:200,height:300};
 const top={top:90,left:28,right:212,bottom:134,width:184,height:44};
 assert.deepEqual(selectionLensPlacement(host,top,0,240),{x:8,y:230,width:184,height:44});
 assert.equal(selectionLensPlacement(host,{...top,top:10,bottom:54}),null);
 assert.equal(selectionLensPlacement(host,{...top,width:0}),null);
});
test('real Sidebar owns a local footer selection scope separate from its profile', () => {
 const html=renderToStaticMarkup(React.createElement(Sidebar));
 assert.match(html,/zero-sidebar-footer-selection/);
 assert.match(html,/zero-sidebar-lens-scope/);
 assert.match(html,/zero-action-row/);
});
test('theme and interaction have distinct single interpolation owners', () => {
 const r3=css.slice(css.indexOf('/* R3 replaceable presentation'));
 assert.ok(r3.length>100);
 assert.match(r3,/--zero-theme-duration: 900ms/);
 assert.match(r3,/--zero-interaction-duration: 200ms/);
 assert.match(r3,/transition: --zero-day var\(--zero-theme-duration\)/);
 assert.match(r3,/@property --zero-engagement/);
 assert.doesNotMatch(r3,/background-color 900ms|color 900ms|transition: all/);
});
test('shared categories keep group/static motion separate from action-card travel', () => {
 const r3=css.slice(css.indexOf('/* R3 replaceable presentation'));
 assert.match(r3,/\.zero-action-card[^}]*--zero-card-depth/s);
 assert.match(r3,/\.zero-control-group/);
 assert.match(r3,/\.zero-action-row/);
 assert.doesNotMatch(r3,/\.zero-static-panel:hover/);
 assert.match(r3,/pointer-events: none/);
 assert.match(r3,/@media \(prefers-reduced-motion: reduce\)[\s\S]*zero-action-card/);
 assert.match(r3,/@media \(hover: hover\) and \(pointer: fine\)/);
});
test('Sidebar accent belongs to the lens and shares its movement', () => {
 const r3=css.slice(css.indexOf('/* R3 replaceable presentation'));
 assert.match(r3,/\.zero-sidebar-lens-scope > \.zero-selection-lens::before/);
 assert.match(r3,/width: 2px/);
 assert.match(r3,/top: 8px; bottom: 8px/);
 assert.match(r3,/\.zero-nav-row\.zero-selected > svg/);
});

test('retained READY artwork keeps a local SVG gradient without duplicate IDs', async () => {
 const { retainReadyArtwork }=await import('../src/components/zeroos/primitives');
 let id='glyph-1'; let fill='url(#glyph-1)';
 const gradient={get id(){return id;},set id(value:string){id=value;},removeAttribute(){id='';}};
 const slash={getAttribute:()=>fill,setAttribute:(_name:string,value:string)=>{fill=value;}};
 const snapshot={inert:false,classList:{add(){}},setAttribute(){},querySelector:()=>null,
   querySelectorAll:(selector:string)=>selector==='[id]'?[gradient]:selector==='[fill]'?[slash]:[],remove(){}};
 const oldW=Object.getOwnPropertyDescriptor(globalThis,'window');const oldD=Object.getOwnPropertyDescriptor(globalThis,'document');
 Object.defineProperty(globalThis,'window',{configurable:true,value:{matchMedia:()=>({matches:false}),addEventListener(){},removeEventListener(){}}});
 Object.defineProperty(globalThis,'document',{configurable:true,value:{body:{appendChild(){}}}});
 try {
   const cleanup=retainReadyArtwork({dataset:{bootPhase:'starting'},cloneNode:()=>snapshot} as unknown as HTMLElement,true,{lifecycle:'ready',bootStages:[]});
   assert.ok(id && id !== 'glyph-1'); assert.equal(fill,`url(#${id})`); cleanup?.();
 } finally {
   if(oldW) Object.defineProperty(globalThis,'window',oldW);else Reflect.deleteProperty(globalThis,'window');
   if(oldD) Object.defineProperty(globalThis,'document',oldD);else Reflect.deleteProperty(globalThis,'document');
 }
});

test('decorative material layers explicitly inherit the parent engagement value', () => {
 // Registered engagement intentionally does not leak from a group into child controls.
 // Its pseudo-elements must nevertheless follow the owning surface's animated value.
 const r3=css.slice(css.indexOf('/* R3 replaceable presentation'));
 assert.match(r3,/\.zero-action-card::before, \.zero-control-group::before[^}]*--zero-engagement: inherit/s);
 assert.match(r3,/\.zero-control:not\(\.zero-start\)::before[^}]*--zero-engagement: inherit/s);
});

test('card materials preserve rings and ceremony aliases while shadows interpolate only elevation', () => {
 const r3=css.slice(css.indexOf('/* R3 replaceable presentation'));
 assert.match(r3,/:root, \.zero-ceremony\s*\{[^}]*--zero-material-body/s);
 assert.match(r3,/var\(--tw-ring-shadow, 0 0 #0000\)/);
 assert.match(r3,/@property --zero-elevation/);
 assert.doesNotMatch(r3,/transition:[^;]*box-shadow/);
 const row=[...r3.matchAll(/\.zero-action-row, \.zero-nav-row, \.zero-tab, \.zero-appearance-chip\s*\{([^}]+)}/g)].map(match=>match[1]).find(body=>body.includes('background-image'))??'';
 assert.match(row,/background-image:/); assert.doesNotMatch(row,/background-color:/);
});

test('owner orb correction separates replaceable shell, face, specular, edge and halo recipes', () => {
 const material=css.slice(css.indexOf('/* Owner orb material correction'));
 assert.ok(material.length>100);
 for(const token of ['--zero-orb-shell','--zero-orb-face-material','--zero-orb-specular','--zero-orb-rail-width','--zero-orb-glyph-finish','--zero-orb-halo-material']) assert.ok(material.includes(token),token);
 assert.match(material,/\.zero-mark-face::before[^}]*pointer-events: none/s);
 assert.match(material,/\.zero-mark::before[^}]*padding: var\(--zero-orb-rail-width\)/s);
 assert.match(material,/\.zero-ceremony::before[^}]*background: var\(--zero-orb-halo-material\)/s);
 assert.doesNotMatch(material,/animation-duration|--zero-orb-period|width: 720|blur\(\d{2,}/);
 assert.match(material,/\.zero-mark-normal \.zero-glyph[^}]*filter: var\(--zero-orb-glyph-finish\)/s);
});
