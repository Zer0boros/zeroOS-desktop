import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {readFileSync} from 'node:fs';
import * as hold from '../src/components/zeroos/users-access/HoldReview';
import {UsersAccessWorkspace} from '../src/components/zeroos/users-access/UsersAccessWorkspace';
import type {AccessOperation,AccessPerson} from '../src/lib/zeroos/usersAccess';
import type {DirectoryResult} from '../src/lib/zeroos/usersAccessApi';
type Node=React.ReactElement<Record<string,unknown>>;
const nodes=(tree:React.ReactNode):Node[]=>Array.isArray(tree)?tree.flatMap(nodes):React.isValidElement<Record<string,unknown>>(tree)?[tree,...nodes(tree.props.children as React.ReactNode)]:[];
const api=hold as unknown as {MacAccessHoldReview:React.ComponentType;macAccessHoldView:(directory:DirectoryResult|null,review:(operation:AccessOperation)=>void)=>React.ReactNode};
const person=(patch:Partial<AccessPerson>={}):AccessPerson=>({id:'studio',displayName:'Mac admin',template:'User',lifecycle:'active',hold:{kind:'recovery',reason:'Previous session did not close.'},passkeys:0,grants:{chat:'off',library:'off',memory:'off',research:'off',health:'off',images:'off'},revision:7,...patch});
const ready=(people:AccessPerson[]):DirectoryResult=>({status:'ready',people,holdNotice:null});
const source=(file:string)=>readFileSync(new URL('../'+file,import.meta.url),'utf8');
test('held shell workspace mounts dedicated Mac access review outside People',()=>{
 assert.ok(api.MacAccessHoldReview,'Mac hold recovery must be reachable from the actual held workspace');
 const tree=UsersAccessWorkspace();assert.equal(nodes(tree).filter(n=>n.type===api.MacAccessHoldReview).length,1);
});
test('only current held studio exposes the exact existing review operation',()=>{
 assert.equal(typeof api.macAccessHoldView,'function','Mac access review must consume the existing directory');
 const calls:AccessOperation[]=[];const tree=api.macAccessHoldView(ready([person(),person({id:'person_'+'a'.repeat(32)})]),op=>calls.push(op));
 const buttons=nodes(tree).filter(n=>n.type==='button');assert.equal(buttons.length,1);assert.deepEqual(calls,[],'render sends no review or mutation');
 const html=renderToStaticMarkup(React.createElement(React.Fragment,null,tree));assert.match(html,/Review Mac access/);assert.match(html,/Previous session did not close/);assert.doesNotMatch(html,/data-ua-person=/);
 (buttons[0].props.onClick as ()=>void)();assert.deepEqual(calls,[{kind:'review-hold',targetId:'studio',expectedRevision:7}]);
});
for(const [name,directory] of [
 ['loading',null],['failed directory',{status:'unavailable',reason:'Directory unavailable.'}],['healthy',ready([person({hold:null})])],['missing',ready([])],['registered held only',ready([person({id:'person_'+'a'.repeat(32)})])],['terminal',ready([person({lifecycle:'retired'})])],
] as const)test(name+' never exposes a Mac review mutation',()=>{
 assert.equal(typeof api.macAccessHoldView,'function');let calls=0;
 const tree=api.macAccessHoldView(directory,()=>calls++);assert.equal(nodes(tree).filter(n=>n.type==='button').length,0);assert.equal(calls,0);
});
test('host review reuses dialog and leaves content recovery to fresh trusted entry',()=>{
 const s=source('src/components/zeroos/users-access/HoldReview.tsx');
 assert.match(s,/MacAccessHoldReview/);assert.match(s,/Open zeroOS/);assert.match(s,/AccessOperationDialog/);
 assert.doesNotMatch(s,/adapter\.(?:commit|review)\(/,'only the existing explicit dialog owns review and commit');
 for(const file of ['personal/main.ts','src/lib/zeroos/personalUsersAccessView.ts','src/zer0/design/shellNav.ts'])assert.doesNotMatch(source(file),/MacAccessHoldReview|Review Mac access/);
});
test('lifecycle recovery instructions follow actual native authorization without invented Apply step',()=>{
 const s=source('src/components/zeroos/system/Recovery.tsx');assert.doesNotMatch(s,/Apply lifecycle recovery|Fingerprint approval alone does not start recovery/);
 assert.match(s,/Follow the prompts/);
});

test('actual directory hook cancels replaced/unmounted reads and performs no review or commit',async()=>{
 const {default:ts}=await import('typescript'),{default:vm}=await import('node:vm');
 const s=source('src/components/zeroos/users-access/HoldReview.tsx');
 const hook=s.slice(s.indexOf('function useHoldDirectory()'),s.indexOf('/** Mac access is outside'));
 assert.ok(hook.includes('adapter.loadDirectory'));
 const calls:{signal:AbortSignal;resolve:(v:DirectoryResult)=>void;reject:(error:Error)=>void}[]=[],updates:(DirectoryResult|null)[]=[];
 let cleanup=()=>{},mutations=0;
 const adapter={loadDirectory:(signal:AbortSignal)=>new Promise<DirectoryResult>((resolve,reject)=>calls.push({signal,resolve,reject})),review:()=>mutations++,commit:()=>mutations++};
 const load=vm.runInNewContext(ts.transpile(hook,{target:ts.ScriptTarget.ES2022})+';useHoldDirectory',{
  AbortController,useUsersAccessAdapter:()=>adapter,useRef:()=>({current:null}),useState:()=>[null,(v:DirectoryResult|null)=>updates.push(v)],useCallback:(fn:unknown)=>fn,useEffect:(fn:()=>()=>void)=>{cleanup=fn();},
 }) as ()=>{reload:()=>void};
 const view=load();assert.equal(calls.length,1);view.reload();assert.equal(calls[0].signal.aborted,true);assert.equal(calls.length,2);
 calls[0].resolve(ready([person()]));await Promise.resolve();assert.equal(updates.filter(x=>x?.status==='ready').length,0,'stale hold cannot reopen a control');
 calls[1].resolve({status:'unavailable',reason:'Denied'});await Promise.resolve();assert.equal(updates.at(-1)?.status,'unavailable');
 view.reload();const count=updates.length;cleanup();calls[2].reject(Error('late transport failure'));await Promise.resolve();assert.equal(updates.length,count,'unmount suppresses late errors');assert.equal(mutations,0);
});

test('actual Mac component waits for confirmed outcome and never changes content/session state',async()=>{
 const {default:ts}=await import('typescript'),{default:vm}=await import('node:vm');
 const s=source('src/components/zeroos/users-access/HoldReview.tsx');
 const component=s.slice(s.indexOf('export function MacAccessHoldReview()'),s.indexOf('export function HoldReview(')).replace('export function','function');
 const changes:unknown[][]=[[],[]];let state=0,reloads=0;
 const dialog=()=>null;
 const render=vm.runInNewContext(ts.transpile(component,{target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.React})+';MacAccessHoldReview',{
  React,useHoldDirectory:()=>({directory:ready([person()]),reload:()=>reloads++}),useState:(initial:unknown)=>{const index=state++;return[initial,(value:unknown)=>changes[index].push(value)];},
  macAccessHoldView:api.macAccessHoldView,AccessOperationDialog:dialog,
 }) as ()=>React.ReactNode;
 const tree=render(),d=nodes(tree).find(n=>n.type===dialog)!;assert.ok(d);assert.equal(reloads,0);assert.deepEqual(changes,[[],[]]);
 for(const status of ['refused','unavailable','unknown']){(d.props.onSettled as (v:unknown)=>void)({status,reason:'Not confirmed'});assert.deepEqual(changes,[[],[]]);assert.equal(reloads,0);}
 (d.props.onSettled as (v:unknown)=>void)({status:'confirmed',readBack:'Released'});assert.deepEqual(changes,[[],[true]]);assert.equal(reloads,1);
 (d.props.onClose as ()=>void)();assert.deepEqual(changes,[[null],[true]]);assert.equal(reloads,2,'completion only refreshes directory, never content admission');
});
