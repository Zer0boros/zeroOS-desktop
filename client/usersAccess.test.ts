import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  effectiveFeatures, filterRoster, flowReducer, isEffective, outcomePresentation, personOperations,
  type AccessPerson, type ExactEffect, type FlowState, type GrantState, type FeatureId,
} from '../src/lib/zeroos/usersAccess';
import { productionUsersAccessAdapter, UNAVAILABLE } from '../src/lib/zeroos/usersAccessApi';
import { SessionList } from '../src/components/zeroos/users-access/PersonalAccessView';
import { UsersAccessWorkspace } from '../src/components/zeroos/users-access/UsersAccessWorkspace';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const grants = (state: GrantState): Record<FeatureId, GrantState> => ({ chat: state, library: state, memory: 'off', research: 'off', health: 'off', images: 'unqualified' });
const person = (patch: Partial<AccessPerson>): AccessPerson => ({
  id: 'p', displayName: 'Pat Example', template: 'User', lifecycle: 'active', hold: null, passkeys: 1, grants: grants('granted'), revision: 1, ...patch,
});
const effect: ExactEffect = { operationId: 'op-1', title: 'Block', target: 'Pat', context: 'Local Admin', revision: 1, will: ['Block'], willNot: ['Delete'], expiresInSeconds: 120 };

test('pending grants and pending accounts are never effective', () => {
  assert.deepEqual(effectiveFeatures(person({ lifecycle: 'pending-confirmation', grants: grants('pending') })), []);
  assert.deepEqual(effectiveFeatures(person({ grants: grants('pending') })), []);
  assert.deepEqual(effectiveFeatures(person({})), ['chat', 'library']);
  assert.equal(isEffective(person({ lifecycle: 'invited' })), false);
});

test('a hold pauses access without changing lifecycle; blocked stays blocked', () => {
  const held = person({ hold: { kind: 'restore', reason: 'Restored snapshot' } });
  assert.equal(held.lifecycle, 'active');
  assert.equal(isEffective(held), false);
  assert.deepEqual(effectiveFeatures(held), []);
  const blockedHeld = person({ lifecycle: 'blocked', hold: { kind: 'recovery', reason: 'Unknown targets' } });
  const ops = personOperations(blockedHeld);
  assert.ok(ops.includes('review-hold') && ops.includes('unblock'), 'hold review and unblock are separate decisions');
  assert.equal(isEffective(blockedHeld), false);
});

test('terminal accounts offer no actions and no reconfirm-to-active', () => {
  assert.deepEqual(personOperations(person({ lifecycle: 'rejected' })), []);
  assert.deepEqual(personOperations(person({ lifecycle: 'retired', hold: { kind: 'restore', reason: 'x' } })), []);
});

test('approval is not offered while a hold is in place; every person follows the same rules', () => {
  assert.ok(!personOperations(person({ lifecycle: 'pending-confirmation', hold: { kind: 'restore', reason: 'x' } })).includes('approve'));
  assert.ok(personOperations(person({ lifecycle: 'pending-confirmation', enrollment: { readBackCode: 'amber-river-42' } })).includes('approve'));
  // RB3 A8 (Rulings 1, 4, 16): no Owner template and no protected Owner row; Super gets the same operations as User.
  assert.deepEqual(personOperations(person({ template: 'Super' })), personOperations(person({ template: 'User' })));
  assert.deepEqual(personOperations(person({ template: 'Super', lifecycle: 'blocked', hold: { kind: 'restore', reason: 'x' } })), ['review-hold', 'unblock', 'retire']);
});

test('roster search and filters', () => {
  const people = [person({ id: 'a', displayName: 'Ada' }), person({ id: 'b', displayName: 'Ben', lifecycle: 'blocked' }), person({ id: 'c', displayName: 'Cy', hold: { kind: 'restore', reason: 'x' } }), person({ id: 'd', displayName: 'Di', lifecycle: 'retired' })];
  assert.deepEqual(filterRoster(people, 'be', 'all').map((p) => p.id), ['b']);
  assert.deepEqual(filterRoster(people, '', 'attention').map((p) => p.id), ['c']);
  assert.deepEqual(filterRoster(people, '', 'active').map((p) => p.id), ['a']);
  assert.deepEqual(filterRoster(people, '', 'terminal').map((p) => p.id), ['d']);
});

test('only a confirmed server read-back is presented as done', () => {
  assert.equal(outcomePresentation({ status: 'confirmed', readBack: 'Read back: blocked' }).done, true);
  for (const outcome of [
    { status: 'failed', reason: 'x' }, { status: 'unknown', reason: 'x' }, { status: 'refused', reason: 'x' }, { status: 'unavailable', reason: 'x' },
  ] as const) {
    const shown = outcomePresentation(outcome);
    assert.equal(shown.done, false, outcome.status);
    assert.doesNotMatch(shown.title, /confirmed by|saved|approved|done/i);
  }
});

test('stale review and commit results are discarded', () => {
  let state: FlowState = { step: 'idle', token: 0 };
  state = flowReducer(state, { type: 'open', operation: { kind: 'block', targetId: 'p' } });
  const first = state.token;
  state = flowReducer(state, { type: 'open', operation: { kind: 'unblock', targetId: 'q' } });
  assert.equal(flowReducer(state, { type: 'reviewed', token: first, result: { status: 'ready', effect } }), state, 'old review ignored');
  state = flowReducer(state, { type: 'reviewed', token: state.token, result: { status: 'ready', effect } });
  assert.equal(state.step, 'confirm');
  state = flowReducer(state, { type: 'confirm' });
  const committing = state;
  const closed = flowReducer(state, { type: 'close' });
  assert.equal(closed.step, 'idle');
  assert.equal(flowReducer(closed, { type: 'committed', token: committing.token, outcome: { status: 'confirmed', readBack: 'x' } }), closed, 'late commit ignored after close');
  assert.equal(flowReducer(committing, { type: 'committed', token: committing.token, outcome: { status: 'failed', reason: 'x' } }).step, 'result');
});

test('confirm is impossible without a server-produced exact effect', () => {
  let state: FlowState = flowReducer({ step: 'idle', token: 0 }, { type: 'open', operation: { kind: 'invite' } });
  assert.equal(flowReducer(state, { type: 'confirm' }), state);
  state = flowReducer(state, { type: 'reviewed', token: state.token, result: { status: 'unavailable', reason: 'No backend' } });
  assert.equal(state.step, 'review-unavailable');
  assert.equal(flowReducer(state, { type: 'confirm' }), state);
});

// The production adapter's requests and wording are proven against the real (disabled)
// Identity route in client/identityAdapter.test.ts.
test('production adapter is frozen and has no mobile sign-in boundary', () => {
  assert.equal(productionUsersAccessAdapter.kind, 'production');
  assert.ok(Object.isFrozen(productionUsersAccessAdapter));
  assert.ok(!('signInState' in productionUsersAccessAdapter) && !('startPasskeySignIn' in productionUsersAccessAdapter), 'no mobile sign-in boundary in desktop source');
});

test('Users & Access opens on the people interface; Technical details is hidden (rb1b)', async () => {
  const { UsersAccessView, OwnAccessView } = await import('../src/components/zeroos/users');
  const page = renderToStaticMarkup(createElement(UsersAccessView));
  const people = page.indexOf('Loading people…');
  assert.ok(people > 0, 'people roster renders');
  assert.doesNotMatch(page, /Current identity|Administration boundary|Current principal|Technical details|Permission Engine/, 'rb1b (A): no legacy or technical-details panel');
  assert.doesNotMatch(page, /Remote &amp; sensitive access/, 'RB3 (mockup A-v2): the remote access summary panel is gone');
  const settings = renderToStaticMarkup(createElement(OwnAccessView));
  assert.match(settings, /Access status/);
  assert.match(settings, /Current principal/);
  assert.doesNotMatch(settings, /Manage additional users|Not implemented/);
});

// ---- Run3: connected frontend (sections, personal settings, activity, delegation) ----

test('Users & Access is one workspace: heading, four tabs, People first (RB3, mockup A-v2)', async () => {
  const { UsersAccessView } = await import('../src/components/zeroos/users');
  const page = renderToStaticMarkup(createElement(UsersAccessView));
  const heading = page.indexOf('Users &amp; Access');
  const sections = page.indexOf('role="tablist" aria-label="Users &amp; Access"');
  const people = page.indexOf('Loading people…');
  // rb1: the status strip and the Personal preview tab are gone. RB3: Access rules, Recovery and the remote access panel are gone.
  assert.ok(heading >= 0 && heading < sections && sections < people, 'heading → tabs → People');
  assert.equal(page.includes('data-access-status'), false);
  for (const label of ['People', 'Requests', 'Invites', 'Activity']) assert.match(page, new RegExp(`role="tab"[^>]*>${label}<`), label);
  for (const gone of ['Personal preview', 'Access rules', 'Recovery']) assert.doesNotMatch(page, new RegExp(`role="tab"[^>]*>${gone}<`), gone);
  assert.doesNotMatch(page, /General remote access|Remote &amp; sensitive access/);
  assert.doesNotMatch(page, /aria-label="(Main|Primary) navigation"/, 'no duplicate global navigation');
});

test('a directory hold is a page-level alert, never only inside one section', async () => {
  const { directoryNotices } = await import('../src/lib/zeroos/usersAccess');
  const unknown = directoryNotices([], { kind: 'unknown-targets' });
  assert.equal(unknown[0].tone, 'recovery');
  assert.equal(unknown[0].alert, true);
  assert.match(unknown[0].detail, /no acknowledge-all/i);
  const waiting = directoryNotices([person({ lifecycle: 'pending-confirmation', enrollment: { readBackCode: 'amber-river-42' } })], null);
  assert.equal(waiting.length, 1);
  assert.match(waiting[0].title, /waiting for your confirmation/);
  assert.deepEqual(directoryNotices([person({ lifecycle: 'pending-confirmation', hold: { kind: 'restore', reason: 'x' } })], null), [], 'held enrollment is not counted as awaiting approval');
});

test('approval needs a server read-back code; pending stays inactive without it', () => {
  assert.ok(!personOperations(person({ lifecycle: 'pending-confirmation' })).includes('approve'));
  assert.ok(personOperations(person({ lifecycle: 'pending-confirmation', enrollment: { readBackCode: 'amber-river-42' } })).includes('approve'));
  assert.ok(personOperations(person({ lifecycle: 'pending-confirmation' })).includes('reject'));
});

test('edits never carry across people or revisions', async () => {
  const { permissionDraftKey } = await import('../src/lib/zeroos/usersAccess');
  assert.notEqual(permissionDraftKey(person({ id: 'a' })), permissionDraftKey(person({ id: 'b' })));
  assert.notEqual(permissionDraftKey(person({ revision: 1 })), permissionDraftKey(person({ revision: 2 })));
});

test('access activity never presents failed, unknown or refused as success', async () => {
  const { activityPresentation } = await import('../src/lib/zeroos/usersAccess');
  assert.equal(activityPresentation('confirmed').tone, 'ready');
  for (const result of ['failed', 'unknown', 'refused'] as const) {
    assert.notEqual(activityPresentation(result).tone, 'ready', result);
    assert.doesNotMatch(activityPresentation(result).label, /confirmed|done|saved/i);
  }
});

test('delegation is bounded: only emergency block, only for an effective Super, never active unless the server says so', async () => {
  const { delegationPresentation, canDelegate } = await import('../src/lib/zeroos/usersAccess');
  assert.equal(canDelegate(person({ template: 'Super' })), true);
  assert.equal(canDelegate(person({ template: 'User' })), false);
  assert.equal(canDelegate(person({ template: 'Super', lifecycle: 'blocked' })), false);
  assert.equal(canDelegate(person({ template: 'Super', hold: { kind: 'restore', reason: 'x' } })), false);
  assert.equal(delegationPresentation('active').tone, 'ready');
  for (const state of ['pending', 'expired', 'revoked'] as const) assert.notEqual(delegationPresentation(state).tone, 'ready', state);
});

test('delegation is unavailable without a request', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => { calls += 1; throw new Error('no request expected'); });
  assert.deepEqual(await productionUsersAccessAdapter.loadDelegations(), { status: 'unavailable', reason: UNAVAILABLE.delegation });
  assert.equal(calls, 0);
});

test('Settings → Access is desktop-only: access status and own sessions, no mobile sign-in or Health sync', async () => {
  const { OwnAccessView } = await import('../src/components/zeroos/users');
  const page = renderToStaticMarkup(createElement(OwnAccessView));
  const tabs = [...page.matchAll(/role="tab"[^>]*>([^<]+)</g)].map((match) => match[1]);
  assert.deepEqual(tabs, ['Access', 'Sessions']);
  assert.match(page, /Current principal/);
  assert.doesNotMatch(page, /Manage additional users · Not implemented/);
  assert.doesNotMatch(page, /Sign in with passkey|private sign-in|Health sync|phone or MacBook/i);
});

test('retired mobile views are gone from desktop source and nothing imports them', () => {
  for (const name of ['PersonalSignInView', 'HealthSyncSettings']) {
    assert.equal(existsSync(join(root, `src/components/zeroos/users-access/${name}.tsx`)), false, name);
    for (const file of ['src/components/zeroos/users.tsx', 'src/components/zeroos/users-access/UsersAccessPanel.tsx', 'src/components/zeroos/users-access/UsersAccessWorkspace.tsx', 'scripts/users-access-preview/main.tsx', 'scripts/users-access-preview/fixtures.ts']) {
      assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), new RegExp(name), `${file} imports ${name}`);
    }
  }
});

test('desktop session list is retained and may list a phone session', () => {
  const list = renderToStaticMarkup(createElement(SessionList, {
    result: { status: 'ready', sessions: [{ id: 's1', description: 'iPhone · Safari', audience: 'private-personal', state: 'active', lastActivity: 'Active now' }] },
    onRevoke: () => {},
  }));
  assert.match(list, /iPhone · Safari/);
  assert.match(list, />Revoke</);
  assert.match(renderToStaticMarkup(createElement(SessionList, { result: { status: 'unavailable', reason: UNAVAILABLE.sessions } })), /Sessions unavailable/);
});

test('personal Access lives in Settings for the Personal seats; Admin stays a host context without it', async () => {
  const {SettingsView} = await import('../src/components/zeroos/workspace');
  const {OwnAccessView} = await import('../src/components/zeroos/users');
  const {useZeroOS} = await import('../src/lib/zeroos/store');
  const {harness, elements, words} = await import('./phase2dUiHarness');
  const previous = useZeroOS.getState();
  try {
    for (const access of ['user','advanced','admin'] as const) {
      useZeroOS.setState({access, localSeat:false, projectNavigationTarget:null});
      const view = harness(() => SettingsView());
      try {
        const tab = (label:string) => elements(view.render()).find(n => n.type === 'button' && words(n.props.children) === label);
        const ownsPane = () => elements(view.render()).some(n => n.type === OwnAccessView);
        if (access === 'admin') {
          assert.equal(tab('Access'), undefined);
          assert.ok(tab('Runtime'));assert.equal(tab('Security'), undefined);
          continue;
        }
        const personal = tab('Access');assert.ok(personal, access);
        personal.props.onClick!();assert.ok(ownsPane(), access);
        // The responsive local seat can change without a navigation or component remount.
        useZeroOS.getState().setLocalSeat(true);
        assert.equal(tab('Access'), undefined);assert.ok(tab('Runtime'));assert.equal(tab('Security'), undefined);
        assert.equal(ownsPane(), false, 'the removed Personal pane must also unmount');
        assert.ok(words(view.render()).includes('Display name'), 'General is shown');
        useZeroOS.getState().setLocalSeat(false);
        assert.equal(ownsPane(), false,'returning to Personal does not reopen Access');
        useZeroOS.getState().setLocalSeat(true);
        tab('Runtime')!.props.onClick!();
        useZeroOS.getState().setLocalSeat(false);
        assert.equal(tab('Runtime'), undefined);assert.ok(tab('Access'));
        assert.ok(words(view.render()).includes('Display name'), 'General is shown');
        useZeroOS.getState().setLocalSeat(true);
        assert.ok(words(view.render()).includes('Display name'), 'returning to the Mac does not reopen Runtime');
      } finally { view.restore(); }
    }
  } finally { useZeroOS.setState(previous,true); }
});

test('unmounting own Access cancels pending status and session reads and discards late answers',async t=>{
  const {OwnAccessView}=await import('../src/components/zeroos/users');
  const {PersonalAccessView}=await import('../src/components/zeroos/users-access/PersonalAccessView');
  const {elements,harness,deferred,settle}=await import('./phase2dUiHarness');
  const pending=deferred<void>(),requests:{url:string;signal:AbortSignal|null}[]=[];
  t.mock.method(globalThis,'fetch',async (input:RequestInfo|URL,init?:RequestInit)=>{
    requests.push({url:String(input),signal:init?.signal??null});
    await pending.promise;return Response.json({ok:true,data:{}});
  });
  // Exercise both actual children with pending reads; the seat test verifies this subtree is removed.
  const status=elements(OwnAccessView()).find(el=>typeof el.type==='function'&&el.type.name==='AccessStatusPanel');
  assert.ok(status);
  const renderStatus=status.type as (props:object)=>ReturnType<typeof OwnAccessView>;
  const children=[()=>renderStatus({}),()=>PersonalAccessView({embedded:true})];
  for (const render of children) {
    const view=harness(render);
    try{view.render();view.flush();view.unmount();}finally{view.restore();}
    const count=view.updates();
    t.after(()=>assert.equal(view.updates(),count,'late fetch cannot update a removed panel'));
  }
  try {
    assert.deepEqual(requests.map(r=>new URL(r.url).pathname).sort(),['/identity/sessions','/permissions/status','/session/status']);
    assert.ok(requests.every(r=>r.signal?.aborted),'every pending read should observe abort on unmount');
  } finally {pending.resolve();await settle();}
});

test('new sign-in never gates the shell or local Chat', () => {
  for (const file of ['src/components/zeroos/AppShell.tsx', 'src/components/zeroos/ChatPane.tsx', 'src/main.tsx']) {
    if (!existsSync(join(root, file))) continue;
    assert.doesNotMatch(readFileSync(join(root, file), 'utf8'), /PersonalSignInView|signInState|startPasskeySignIn/, file);
  }
});

test('RB3 A8: every pending person can be rejected (no Owner carve-out)', () => {
  for (const hold of [null, { kind: 'restore' as const, reason: 'Synthetic restore' }]) {
    const pending = { lifecycle: 'pending-confirmation' as const, hold };
    assert.equal(personOperations(person({ ...pending, template: 'Super' })).includes('reject'), true);
    assert.equal(personOperations(person({ ...pending, template: 'User' })).includes('reject'), true);
  }
});

test('the Mac board offers access administration and keeps private content out of its controls', () => {
  const page = renderToStaticMarkup(createElement(UsersAccessWorkspace));
  assert.match(page, /Users &amp; Access/);
  for (const section of ['People', 'Requests', 'Invites', 'Activity']) assert.ok(page.includes(section), section);
  assert.match(page, /never see their private chats or files/i);
  assert.doesNotMatch(page, /Read another person|Roles, without shortcuts/);
});
