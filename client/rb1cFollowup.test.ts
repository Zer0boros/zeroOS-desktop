/** rb1c (A): Delegated help panel removed from Access rules, neutral second-person copy, no dead management branch. */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {UsersAccessWorkspace} from '../src/components/zeroos/users-access/UsersAccessWorkspace';
import {productionUsersAccessAdapter} from '../src/lib/zeroos/usersAccessApi';

const src=(p:string)=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const WORKSPACE='src/components/zeroos/users-access/UsersAccessWorkspace.tsx';

/** RB3 (mockup A-v2): the Access rules tab is removed; render the whole page instead (SSR; effects do not run). */
function rulesPage():string{return renderToStaticMarkup(React.createElement(()=>UsersAccessWorkspace({localSession:'unavailable'})));}

test('rb1c Access rules has no Delegated help panel (no delegations, Revoke, Lifetime row or delegation notice)',()=>{
 const page=rulesPage();
 assert.doesNotMatch(page,/Roles, without shortcuts|Access rules/,'RB3: the Access rules tab is gone');
 for(const gone of [/Emergency block only/,/bounded permission/,/Further delegation/,/Lifetime/,/Loading delegations/,/Delegation unavailable/,/No delegations/,/Revoke/,/not set here/i,/Delegation is not implemented/])
  assert.doesNotMatch(page,gone,String(gone));
 const w=src(WORKSPACE)+src('src/components/zeroos/users-access/UsersAccessBoard.tsx');
 assert.doesNotMatch(w,/loadDelegations|revoke-delegation|delegationPresentation|DelegationsResult/,'no delegation wiring left in the workspace');
});

test('rb1c Access rules copy is neutral second person (no Owner)',()=>{
 const page=rulesPage();
 assert.doesNotMatch(page,/Owner/,'no Owner in Users & Access copy');
 assert.doesNotMatch(src(WORKSPACE),/Owner/,'no Owner anywhere in the workspace source');
});

test('rb1c the dead management branch is gone from UsersAccessWorkspace; the delegation API stays',()=>{
 const w=src(WORKSPACE);
 assert.doesNotMatch(w,/management|ManagementContext|PersonalUsersAccessApi|UsersAccessPanel/,'no management prop, types or panel import');
 assert.match(w,/export function UsersAccessWorkspace\(_props:\{localSession\?:LocalSessionStatus\}=\{\}\)/,'RB3: callers may still pass localSession');
 assert.equal(typeof productionUsersAccessAdapter.loadDelegations,'function','API left as is');
 assert.match(src('src/lib/zeroos/usersAccessApi.ts'),/loadDelegations/);
});
