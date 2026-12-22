import assert from "node:assert/strict";
import test, { mock } from "node:test";
import * as ReactActual from "react";
import * as IconsActual from "lucide-react";
import type { BackupStatus } from "../src/lib/zeroos/backupApi.ts";



type ElementNode = { type: unknown; props: Record<string, unknown> };
type StateSetter<T> = (next: T | ((current: T) => T)) => void;
type Effect = () => void | (() => void);

const hookState: unknown[] = [];
const effects = new Map<number, { deps: readonly unknown[] | undefined; cleanup?: () => void }>();
const pendingEffects = new Map<number, Effect>();
let hookCursor = 0;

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

function useEffect(effect: Effect, deps?: readonly unknown[]) {
  const index = hookCursor++;
  const previous = effects.get(index);
  const changed = !previous || !deps || !previous.deps || deps.length !== previous.deps.length
    || deps.some((value, offset) => !Object.is(value, previous.deps?.[offset]));
  if (!changed) return;
  pendingEffects.set(index, effect);
  effects.set(index, { deps, cleanup: previous?.cleanup });
}

const reactNamed = Object.fromEntries(Object.entries(ReactActual).filter(([name]) => name !== "default"));
const reactDefault = (ReactActual as unknown as { default?: unknown }).default ?? ReactActual;
mock.module("react", {
  exports: { ...reactNamed, default: reactDefault, useEffect, useRef, useState },
} as unknown as Parameters<typeof mock.module>[1]);

mock.module("lucide-react", {
  exports: Object.fromEntries(Object.keys(IconsActual).filter(name=>name!=="default").map(name=>[name,name])),
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("recharts", {
  exports: { Area: "Area", AreaChart: "AreaChart", ResponsiveContainer: "ResponsiveContainer" },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module("sonner", {
  exports: { toast: { message: () => undefined, success: () => undefined, error: () => undefined } },
} as unknown as Parameters<typeof mock.module>[1]);

const storeState = {
  dataRootInfo: { path: "/private/tmp/zeroos-s14-data", usage: null },
  refreshDataRoot: async () => undefined,
};
const useZeroOS = (selector: (state: typeof storeState) => unknown) => selector(storeState);
mock.module(new URL("../src/lib/zeroos/store/index.ts", import.meta.url).href, {
  exports: { useZeroOS },
} as unknown as Parameters<typeof mock.module>[1]);

mock.module(new URL("../src/components/zeroos/system/shared.tsx", import.meta.url).href, {
 exports:{SystemChrome:"SystemChrome",formatBytes:()=>"",formatBackupTime:(value:string|null)=>value??"—"},
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("../src/components/zeroos/primitives.tsx", import.meta.url).href, {
 exports:{PageHeader:"PageHeader",Panel:"Panel",Meta:"Meta",Row:"Row"},
} as unknown as Parameters<typeof mock.module>[1]);
let timerId=0;
const timers=new Map<number,{callback:()=>void;delay:number}>();
const browserEvents=new EventTarget();
Object.assign(globalThis,{window:{addEventListener:browserEvents.addEventListener.bind(browserEvents),removeEventListener:browserEvents.removeEventListener.bind(browserEvents),setTimeout:(callback:()=>void,delay:number)=>{const id=++timerId;timers.set(id,{callback,delay});return id;},clearTimeout:(id:number)=>timers.delete(id)}});
const requests:Array<Record<string,unknown>>=[];
let statusUnavailable=false,pickerPaused=false,reads=0;let pickerSignal:AbortSignal|null|undefined;
const idleRestore:BackupStatus["restore"]={state:"idle",backupName:null,startedAt:null,finishedAt:null,temporaryPath:null,verification:"not-run",verificationMessage:null,error:null};
const oldBackup="zeroOS-data-backup-20261102-130600";
const newBackup="zeroOS-data-backup-20261104-200000";
function status(restore:BackupStatus["restore"]={...idleRestore}):BackupStatus{return {available:true,state:"idle",startedAt:null,finishedAt:null,backupName:null,latestVerifiedBackup:newBackup,verification:"not-run",verificationMessage:null,error:null,backups:[oldBackup,newBackup].map(name=>({name,verification:"passed",verificationMessage:null})),restore};}
let responseData=status();
globalThis.fetch=async(_url,init)=>{
 if(init?.method==='POST')requests.push(JSON.parse(String(init.body)));else reads++;
 if(String(_url).endsWith('/backup/choose-folder')){
  pickerSignal=init?.signal;
  if(pickerPaused)return new Promise<Response>((_resolve,reject)=>pickerSignal?.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));
  return Response.json({ok:true,data:{status:'requested'}});
 }
 if(init?.method!=='POST'&&statusUnavailable)return Response.json({ok:false,error:{message:"Lifecycle transition is draining or validating state."}},{status:409});
 return Response.json({ok:true,data:responseData});
};
const {BackupView}=await import("../src/components/zeroos/system/BackupRecovery.tsx");
let tree:ElementNode;
function render(){hookCursor=0;tree=BackupView() as ElementNode;}
async function settle(){for(let round=0;round<3;round++){render();const pending=[...pendingEffects];pendingEffects.clear();for(const [index,effect]of pending){effects.get(index)?.cleanup?.();const cleanup=effect();if(typeof cleanup==='function')effects.get(index)!.cleanup=cleanup;}await new Promise(resolve=>setImmediate(resolve));}render();}
function elements(node:unknown,found:ElementNode[]=[]):ElementNode[]{if(Array.isArray(node)){for(const child of node)elements(child,found);}else if(node&&typeof node==='object'&&'props'in node){const el=node as ElementNode;found.push(el);for(const child of Object.values(el.props))if(typeof child!=='function')elements(child,found);}return found;}
function text(node:unknown):string{if(typeof node==='string')return node;if(Array.isArray(node))return node.map(text).join(' ');return node&&typeof node==='object'&&'props'in node?text((node as ElementNode).props.children):'';}
function reset(next=status()){for(const slot of effects.values())slot.cleanup?.();hookState.length=0;effects.clear();pendingEffects.clear();requests.length=0;timers.clear();statusUnavailable=false;pickerPaused=false;pickerSignal=null;reads=0;responseData=next;}
function region(name:string){const result=elements(tree).find(node=>node.props["aria-label"]===name);assert.ok(result,`${name} is independently labelled`);return result;}
function row(scope:ElementNode,label:string){const result=elements(scope).find(node=>node.props.label===label);assert.ok(result,`${label} is rendered`);return result.props.value;}
function selectBackup(name:string){const select=region("Backup to restore");(select.props.onChange as (event:unknown)=>void)({target:{value:name}});}
function action(label:string){const result=elements(tree).find(node=>typeof node.props.onClick==='function'&&text(node).includes(label));assert.ok(result);return result;}
const succeededRestore:BackupStatus["restore"]={...idleRestore,state:"succeeded",backupName:oldBackup,startedAt:"2026-11-02T13:06:00.000Z",finishedAt:"2026-11-02T13:07:00.000Z",temporaryPath:"/private/tmp/synthetic-restore-old",verification:"passed",verificationMessage:"Synthetic old restore PASS."};
test("compiled BackupView explicitly forwards configuration-only choice through real API helper",async t=>{
 reset();
 t.after(()=>{for(const value of effects.values())value.cleanup?.();});
 await settle();
 const check=elements(tree).find(n=>n.type==='input'&&n.props.type==='checkbox');assert.ok(check);assert.equal(check.props.checked,false);
 const label=elements(tree).find(n=>n.type==='label'&&text(n).includes('Include setup configuration'));assert.ok(label);
 (check.props.onChange as (e:unknown)=>void)({target:{checked:true}});await settle();
 const button=elements(tree).find(n=>typeof n.props.onClick==='function'&&text(n).includes('Run Backup'));assert.ok(button);assert.equal(button.props.disabled,false);
 (button.props.onClick as ()=>void)();await settle();assert.deepEqual(requests,[{includeConfiguration:true}]);
});

test("latest backup selection cannot borrow the previous restore's success or source",async t=>{
 t.after(()=>reset());reset(status({...succeededRestore}));await settle();
 assert.equal(region("Backup to restore").props.value,newBackup);
 assert.equal(row(region("Restore selection"),"Selected backup"),newBackup);
 const previous=region("Last restore");assert.equal(row(previous,"Backup used"),oldBackup);assert.equal(row(previous,"Started"),succeededRestore.startedAt);assert.equal(row(previous,"Temporary result"),succeededRestore.temporaryPath);
 assert.match(text(previous),/Succeeded/);assert.doesNotMatch(text(region("Restore selection")),/Succeeded|Synthetic old restore PASS/);
 selectBackup(oldBackup);await settle();selectBackup(newBackup);await settle();
 assert.equal(row(region("Last restore"),"Backup used"),oldBackup);assert.deepEqual(requests,[],"changing selection must not submit work");
 reset(status({...succeededRestore}));await settle();assert.equal(row(region("Last restore"),"Backup used"),oldBackup,"reopen retains the authoritative restore source");
});

test("idle and unrecorded restore identities never use the selected verified backup as evidence",async t=>{
 t.after(()=>reset());reset();await settle();assert.match(text(tree),/No restore has been recorded/);
 assert.equal(elements(tree).some(node=>node.props["aria-label"]==="Last restore"),false);
 reset(status({...succeededRestore,backupName:null}));await settle();
 assert.equal(row(region("Last restore"),"Backup used"),"Not recorded");assert.notEqual(row(region("Last restore"),"Backup used"),newBackup);
});

test("active and failed restore details stay attached to their actual source",async t=>{
 t.after(()=>reset());
 for(const restoreState of ["validating","running","failed"] as const){
  reset(status({...succeededRestore,state:restoreState,error:restoreState==="failed"?"Synthetic restore refusal":null,verification:restoreState==="failed"?"failed":"not-run"}));await settle();
  assert.equal(row(region("Last restore"),"Backup used"),oldBackup);
  assert.equal(region("Backup to restore").props.disabled,restoreState!=="failed");
  assert.equal(action("Review restore").props.disabled,restoreState!=="failed");
  if(restoreState==="failed")assert.match(text(region("Last restore")),/Synthetic restore refusal/);
 }
});

test("confirmation submits only the chosen backup without relabelling the previous receipt",async t=>{
 t.after(()=>reset());reset(status({...succeededRestore}));await settle();
 selectBackup(newBackup);await settle();(action("Review restore").props.onClick as ()=>void)();await settle();
 const confirm=elements(tree).find(node=>typeof node.props.onClick==='function'&&text(node)==="Restore to temporary folder");assert.ok(confirm);
 await (confirm.props.onClick as ()=>Promise<void>)();await settle();
 assert.deepEqual(requests,[{backupName:newBackup,confirmed:true}]);assert.equal(row(region("Last restore"),"Backup used"),oldBackup,"only a new authoritative receipt may replace the last source");
});

test("four refused status reads pause observation without inventing a result or retrying work",async t=>{
 t.after(()=>reset());reset(status({...succeededRestore,state:"running",finishedAt:null}));await settle();statusUnavailable=true;
 for(let failure=0;failure<4;failure++){
  const timer=[...timers.entries()].find(([,entry])=>entry.delay===1000);assert.ok(timer);timers.delete(timer[0]);timer[1].callback();await settle();
 }
 assert.match(text(tree),/Automatic status retries are paused/);
 assert.match(text(region("Last restore")),/Last confirmed: Running/);
 assert.equal(row(region("Last restore"),"Backup used"),oldBackup);
 assert.equal(action("Review restore").props.disabled,true);assert.equal(action("Run Backup").props.disabled,true);
 assert.equal([...timers.values()].some(entry=>entry.delay===1000),false);
 statusUnavailable=false;responseData=status({...succeededRestore});(action("Refresh status").props.onClick as ()=>void)();await settle();
 assert.match(text(region("Last restore")),/Succeeded/);assert.doesNotMatch(text(tree),/Automatic status retries are paused/);
 assert.deepEqual(requests,[],"manual status refresh never resubmits a backup or restore");
});


test('Backup & Recovery requests the native chooser only on click, with no browser path or write action',async()=>{
 reset();await settle();assert.deepEqual(requests,[]);
 const picker=action('Choose Backup Folder');assert.equal(picker.props.disabled,false);
 (picker.props.onClick as ()=>void)();await settle();assert.deepEqual(requests,[{}]);assert.equal(pickerSignal?.aborted,false);
 const before=reads;browserEvents.dispatchEvent(new Event('focus'));await settle();assert.ok(reads>before,'returning from native choice refreshes authoritative observation');
});
test('leaving Backup & Recovery aborts a pending picker handoff without replay',async()=>{
 reset();pickerPaused=true;await settle();(action('Choose Backup Folder').props.onClick as ()=>void)();await settle();
 assert.equal(pickerSignal?.aborted,false);for(const effect of effects.values())effect.cleanup?.();
 assert.equal(pickerSignal?.aborted,true);assert.deepEqual(requests,[{}]);
});
