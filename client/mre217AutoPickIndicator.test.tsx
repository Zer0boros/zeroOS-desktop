// MRE 217 reproducer: ZER0 Coding model menu shows when Coding auto-pick is on (Design Reviewer ruling). Synthetic data only.
import assert from 'node:assert/strict';
import test from 'node:test';
import type {CodingModelChoices,ModelEntryView} from '../shared/contracts/modelLibrary';
import {MODEL_DOES_NOT_FIT} from '../shared/contracts/modelLibrary';
import {CodingModelMenu,codingModelStatus} from '../src/zer0/context/CodingModelMenu';
import {elements,harness,settle,words} from './phase2dUiHarness';

const revision='e'.repeat(64);
const coder={id:'coder',folderId:'standard',name:'Coder 14B',architecture:'Qwen',parameters:14_000_000_000,quantizationBits:4,
 contextTokens:8192,sizeBytes:8_000_000_000,memoryBytes:9_000_000_000,availability:'available',fit:'fits',approved:true} as ModelEntryView;
const other={...coder,id:'other',name:'Qwen 9B'};
const tooBig={...coder,id:'huge',name:'Huge 70B',fit:'too-large' as const};
const make=(patch:Partial<CodingModelChoices>&{autoPick?:boolean})=>
 ({models:[coder,other,tooBig],assignment:coder.id,override:null,selectionRevision:revision,...patch}) as CodingModelChoices;

function mount(t: import('node:test').TestContext) {
 const previous=Object.getOwnPropertyDescriptor(globalThis,'document');
 Object.defineProperty(globalThis,'document',{configurable:true,value:new EventTarget()});
 t.after(()=>{ if(previous)Object.defineProperty(globalThis,'document',previous); else Reflect.deleteProperty(globalThis,'document'); });
}
async function menu(t: import('node:test').TestContext, choices:CodingModelChoices, stagedModel?:{id:string;selectionRevision:string}) {
 mount(t);
 const presenter=harness(()=>CodingModelMenu({scope:'qa',enabled:true,busy:false,stagedModel,read:async()=>choices,choose:async()=>choices}));
 presenter.render();presenter.flush();await settle();
 const tree=presenter.render();
 const all=elements(tree);
 const summary=all.find(e=>e.type==='summary')!;
 const defaultRow=all.find(e=>e.type==='button'&&words(e).includes('Use Coding default'))!;
 const result={visible:words(summary.props.children as never).trim(),aria:summary.props['aria-label'],title:summary.props.title,
  defaultPrimary:words(defaultRow).replace(/Use Coding default/,'').trim(),defaultText:words(defaultRow).trim(),text:words(tree).trim()};
 presenter.restore();
 return result;
}

test('auto-pick on with no override shows the Auto label, aria-label, title and default-row subtitle',async t=>{
 const r=await menu(t,make({autoPick:true}));
 assert.equal(r.visible,'Auto · Coder 14B');
 assert.equal(r.aria,'Model · Auto-pick on · Coder 14B');
 assert.equal(r.title,'Auto-pick on · Default: Coder 14B');
 assert.match(r.defaultText,/^Use Coding default Auto-pick on · Coder 14B/);
});

test('auto-pick off leaves the menu unchanged',async t=>{
 for(const patch of [{},{autoPick:false}]){
  const r=await menu(t,make(patch));
  assert.equal(r.visible,'Coder 14B');
  assert.equal(r.aria,'Coding model · Coder 14B');
  assert.equal(r.title,'Coder 14B');
  assert.match(r.defaultText,/^Use Coding default Coder 14B/);
  assert.doesNotMatch(r.text,/Auto/);
 }
});

test('an override for this chat leaves the menu unchanged even when auto-pick is on',async t=>{
 const r=await menu(t,make({autoPick:true,override:other.id}));
 assert.equal(r.visible,'Qwen 9B');
 assert.equal(r.aria,'Coding model · Qwen 9B');
 assert.equal(r.title,'Qwen 9B');
 assert.match(r.defaultText,/^Use Coding default Coder 14B/);
 const staged=await menu(t,make({autoPick:true}),{id:other.id,selectionRevision:revision});
 assert.equal(staged.visible,'Qwen 9B');
 assert.equal(staged.aria,'Coding model · Qwen 9B');
});

test('auto-pick on with no Coding default uses the bare labels',async t=>{
 const r=await menu(t,make({autoPick:true,assignment:null}));
 assert.equal(r.visible,'Auto-pick');
 assert.equal(r.aria,'Model · Auto-pick on');
 assert.equal(r.title,'Auto-pick on');
 assert.match(r.defaultText,/^Use Coding default Auto-pick on$/);
});

test('copy says computer instead of Mac for a model that is too big',()=>{
 assert.equal(codingModelStatus(tooBig as never),'Too big for this computer');
 assert.equal(MODEL_DOES_NOT_FIT,'This model does not fit on this computer. Choose a smaller model in Settings → Models.');
});

