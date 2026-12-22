// PRODUCT-05 Round 2: actual call-site render contracts, synthetic state, no effects/IO.
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { head, activityTab } from '../src/components/zeroos/users-access/UsersAccessBoard';
import { macAccessHoldView } from '../src/components/zeroos/users-access/HoldReview';
import { UsersAccessBoardController } from '../src/lib/zeroos/usersAccessBoard';
import { usersAccessClient } from '../src/lib/zeroos/usersAccessClient';
import { SessionList } from '../src/components/zeroos/users-access/PersonalAccessView';
import { AccessOperationDialog } from '../src/components/zeroos/users-access/AccessOperationDialog';
import { Notice } from '../src/components/zeroos/users-access/shared';
import type { AccessPerson, FlowState } from '../src/lib/zeroos/usersAccess';

type El = React.ReactElement<Record<string, unknown>>;
function nodes(value: React.ReactNode): El[] {
 if (Array.isArray(value)) return value.flatMap(nodes);
 if (!React.isValidElement<Record<string, unknown>>(value)) return [];
 return [value, ...nodes(value.props.children as React.ReactNode)];
}
/** Inject only component state; invoke real components and Notice rendering. Effects never start. */
function view<T>(render: () => T, values: unknown[] = [], reducer?: FlowState): T {
 const internals = (React as unknown as { __CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE: { H: unknown } }).__CLIENT_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;
 const previous = internals.H; let cursor = 0;
 internals.H = {
  useState(initial: unknown) { const index = cursor++; return [index < values.length ? values[index] : typeof initial === 'function' ? (initial as () => unknown)() : initial, () => {}]; },
  useReducer: (_fn: unknown, initial: unknown) => [reducer ?? initial, () => {}],
  useRef: (initial: unknown) => ({ current: initial }), useEffect: () => {}, useLayoutEffect: () => {},
  useContext: () => ({}), useMemo: (fn: () => unknown) => fn(), useCallback: (fn: unknown) => fn,
 };
 try { return render(); } finally { internals.H = previous; }
}
function expectNotice(tree: React.ReactNode, title: string, role: 'status' | 'alert' | undefined) {
 const element = nodes(tree).find(n => n.type === Notice && n.props.title === title);
 assert.ok(element, `real Notice call site: ${title}`);
 const rendered = Notice(element.props as Parameters<typeof Notice>[0]);
 assert.equal((rendered.props as { role?: string }).role, role, title);
 const html = renderToStaticMarkup(rendered);
 assert.match(html, /data-access-notice=/);
 if (role) assert.ok(html.includes(`role="${role}"`));
 else assert.doesNotMatch(html, /role="(?:status|alert)"|aria-live=/, title);
 return element;
}
const person = (patch: Partial<AccessPerson> = {}): AccessPerson => ({ id: 'synthetic', displayName: 'Synthetic person', template: 'User', lifecycle: 'active', hold: null, passkeys: 1, revision: 1, grants: { chat: 'granted', library: 'granted', memory: 'off', research: 'off', health: 'off', images: 'unqualified' }, ...patch });
const unavailable = { status: 'unavailable' as const, reason: 'Synthetic asynchronous refusal' };
test('the desktop board announces a waiting request only outside the requests view', () => {
 const board=new UsersAccessBoardController(usersAccessClient,{clock:100,data:{
  serverNow:100,fetchedAt:100,reviewMs:60000,origin:'synthetic',people:[],invites:[],inviteLimit:2,remotePower:'disabled',
  requests:[{id:'r',personId:'synthetic',name:'Example',readBack:'fixture',expiresAt:500,device:null}],
 }});
 const markup=renderToStaticMarkup(head(board.state,board));
 assert.match(markup,/role="status"[^>]*>1 person is waiting to join/);
 assert.doesNotMatch(renderToStaticMarkup(head({...board.state,tab:'requests'},board)),/data-ua-waiting/);
 assert.doesNotMatch(renderToStaticMarkup(head({...board.state,clock:501},board)),/data-ua-waiting/);
});

test('a Mac hold announces the real reason and leaves review under user control',()=>{
 const studio=person({id:'studio',hold:{kind:'recovery',reason:'Previous session did not close.'}});
 const markup=renderToStaticMarkup(macAccessHoldView({status:'ready',people:[studio],holdNotice:{kind:'unknown-targets'}},()=>assert.fail()));
 assert.match(markup,/role="alert"[^>]*>[^<]*Previous session did not close/);
 assert.match(markup,/Review Mac access/);
});

test('a failed Mac hold lookup announces a status',()=>{
 const markup=renderToStaticMarkup(macAccessHoldView(unavailable,()=>assert.fail()));
 assert.match(markup,/role="status"[^>]*>Mac access could not be checked\. Synthetic asynchronous refusal/);
});

test('a failed activity read announces an alert',()=>{
 const board=new UsersAccessBoardController(usersAccessClient,{tab:'activity',activityError:unavailable.reason});
 assert.match(renderToStaticMarkup(activityTab(board.state)),/role="alert"[^>]*>[\s\S]*Synthetic asynchronous refusal/);
});

// rb1b: the legacy local panel (account fetch refusal, person detail, grants, Invite someone) was removed with its call sites.
test('Round2 notices: session fetch refusal announces', () => {
 expectNotice(SessionList({ result: unavailable }), 'Sessions unavailable', 'status');
});

test('Round2 notices: actual user-action results retain the dialog live region', () => {
 for (const outcome of [{ status: 'confirmed' as const, readBack: 'Synthetic confirmed action' }, { status: 'refused' as const, reason: 'Synthetic refusal' }]) {
  const state = { step: 'result', token: 1, outcome } as FlowState;
  const tree = view(() => AccessOperationDialog({ operation: null, onClose() {}, onSettled() {} }), [], state);
  const region = nodes(tree).find(n => n.props['aria-live'] === 'polite'); assert.ok(region);
  expectNotice(region, outcome.status === 'confirmed' ? 'Confirmed by zeroOS' : 'Refused — nothing changed', outcome.status === 'confirmed' ? undefined : 'alert');
 }
});