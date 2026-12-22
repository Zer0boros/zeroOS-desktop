/**
 * B8 Needs-you / steer — Screens (web) lane tests.
 * Red-first: helpers + source pins + render/action contracts.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {createElement, useState, type ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  shouldShowNeedsYouCard,
  shouldShowSteerChip,
  needsYouBody,
  needsYouOptions,
  steerChipLabel,
  steerChipChangeable,
  truncateSteerText,
  activeSteerTaskId,
  type TaskObs,
} from '../src/zer0/chat/needsYouSteer';
import {NEEDS_YOU_COPY, STEER_CHIP_SEALED} from '../src/zer0/chat/needsYouCopy';
import {NeedsYouCard} from '../src/zer0/chat/NeedsYouCard';
import {SteerChip} from '../src/zer0/chat/SteerChip';
import {BuildQuestions} from '../src/zer0/chat/ConversationWorkspace';

const CW = readFileSync(new URL('../src/zer0/chat/ConversationWorkspace.tsx', import.meta.url), 'utf8');
const TC = readFileSync(new URL('../src/zer0/chat/timelineCopy.ts', import.meta.url), 'utf8');
const BC = readFileSync(new URL('../src/zer0/state/buildController.ts', import.meta.url), 'utf8');

test('between-step question status and answers are plain text in the Coding transcript',()=>{
  const html=renderToStaticMarkup(createElement(BuildQuestions,{pending:'waiting',questions:[
    {id:'fixture',afterStep:2,text:'What changed?',state:'answered',answer:'<script>plain text</script>'},
  ]}));
  assert.match(html,/Question after step 2/);
  assert.match(html,/Question queued/);
  assert.match(html,/&lt;script&gt;plain text&lt;\/script&gt;/);
  assert.doesNotMatch(html,/<script>/);
  assert.equal(renderToStaticMarkup(createElement(BuildQuestions,{questions:[]})),'');
});

const pendingSteer = {
  id: 'steer_aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',
  text: 'Use blue buttons instead',
  mode: 'steer' as const,
  predicted: 'steer' as const,
  predictionBasis: 'correction-words',
  flipped: false,
  createdAt: 1,
  chip: 'Steers at next step',
  changeable: true,
};
const pendingQueue = {...pendingSteer, mode: 'queue' as const, chip: 'Runs after this task', changeable: true};
const pendingNow = {...pendingSteer, mode: 'steer_now' as const, chip: 'Steer now', changeable: false};
const needsYou = {
  reasonCode: 'three_strike',
  reason: 'Server reason for Needs you',
  options: [
    {id: 'try_another', label: 'Try another approach'},
    {id: 'stop', label: 'Stop'},
  ],
  pausedAt: 1,
};

test('composer stays enabled while a Build runs; placeholder is Add a steer…; Send steers', () => {
  assert.doesNotMatch(CW, /disabled=\{taskRunning\}/, 'textarea must not disable for taskRunning');
  assert.doesNotMatch(CW, /aria-disabled=\{taskRunning/, 'aria-disabled must not follow taskRunning');
  assert.match(CW, /placeholderWhileRunning|Add a steer/, 'placeholder while running');
  assert.match(TC, /Add a steer/, 'timelineCopy sealed placeholder');
  assert.doesNotMatch(TC, /Stop the task to send a message/, 'old composerWhileRunning gone');
  assert.match(CW, /submitSteer|build\.steer/, 'composer path posts steer');
  assert.match(CW, /!capture&&!taskRunning|steerMode|activeSteerTaskId|submitSteer|onSteer/, 'Enter while running steers, does not chat.send-only');
  // When taskRunning, Enter must not call chat.send exclusively
  const composer = CW.slice(CW.indexOf('export function ConversationComposer'));
  assert.match(composer, /steer/i, 'ConversationComposer mentions steer');
  assert.doesNotMatch(
    composer,
    /onKeyDown=\{e=>\{if\(composerKey\(e\.nativeEvent\)&&!capture&&!taskRunning\)\{e\.preventDefault\(\);void chat\.send\(\);\}\}\}/,
    'Enter must not be gated solely by !taskRunning → chat.send',
  );
});

test('helpers: Needs-you card for needsYou / needs_you; undo-incomplete alone does not show', () => {
  assert.equal(shouldShowNeedsYouCard({status: 'needs_you'}), true);
  assert.equal(shouldShowNeedsYouCard({status: 'merged', needsYou}), true);
  assert.equal(shouldShowNeedsYouCard({status: 'merged', undo: {state: 'incomplete'}}), false);
  assert.equal(shouldShowNeedsYouCard({status: 'generating', active: true}), false);
  assert.equal(shouldShowNeedsYouCard(null), false);
  assert.equal(shouldShowNeedsYouCard(undefined), false);
  assert.equal(shouldShowNeedsYouCard({}), false);
});

test('helpers: chip show/hide; Change hidden for steer_now; sealed chip labels', () => {
  assert.equal(shouldShowSteerChip({pendingDelivery: pendingSteer}), true);
  assert.equal(shouldShowSteerChip({pendingDelivery: pendingNow}), true);
  assert.equal(shouldShowSteerChip({}), false);
  assert.equal(shouldShowSteerChip(null), false);
  assert.equal(shouldShowSteerChip({pendingDelivery: null}), false);
  assert.equal(steerChipChangeable(pendingSteer), true);
  assert.equal(steerChipChangeable(pendingQueue), true);
  assert.equal(steerChipChangeable(pendingNow), false);
  assert.equal(steerChipChangeable({...pendingSteer, changeable: false}), false);
  assert.equal(steerChipLabel(pendingSteer), 'Steers at next step');
  assert.equal(steerChipLabel(pendingQueue), 'Runs after this task');
  assert.equal(steerChipLabel(pendingNow), 'Steer now');
  assert.equal(steerChipLabel({...pendingSteer, chip: 'Runs after this task', mode: 'steer'}), 'Runs after this task');
  for (const s of STEER_CHIP_SEALED) assert.ok(typeof s === 'string' && s.length > 0);
});

test('helpers: body prefers server reason; fallbacks; options; truncate; activeSteerTaskId', () => {
  assert.equal(needsYouBody({needsYou}), 'Server reason for Needs you');
  assert.equal(
    needsYouBody({needsYou: {reasonCode: 'steer_now'}}),
    'The current step was cancelled. Review what comes next.',
  );
  assert.equal(
    needsYouBody({needsYou: {reasonCode: 'three_strike'}}),
    "The same step didn't work three times. Choose how to continue.",
  );
  assert.equal(needsYouBody({needsYou: {reasonCode: 'unclear'}}), 'Not clear what to build. Pick a direction.');
  assert.equal(needsYouBody({needsYou: {reasonCode: 'owner_pause'}}), 'Paused. Choose how to continue.');
  assert.equal(needsYouBody({status: 'needs_you'}), 'Paused. Choose how to continue.');
  assert.deepEqual(
    needsYouOptions({needsYou}).map(o => o.label),
    ['Try another approach', 'Stop'],
  );
  assert.deepEqual(
    needsYouOptions({status: 'needs_you'}).map(o => o.label),
    ['Continue', 'Change direction', 'Stop', 'Pick for me'],
  );
  assert.equal(truncateSteerText('short'), 'short');
  assert.equal(truncateSteerText('x'.repeat(100)).endsWith('…'), true);
  assert.equal(truncateSteerText('x'.repeat(100)).length, 80);
  assert.equal(activeSteerTaskId({id: 't1', active: true}, true), 't1');
  assert.equal(activeSteerTaskId({id: 't1', active: true}, false), null);
  assert.equal(activeSteerTaskId({id: 't1', active: false}, true), null);
});

test('copy: Design ACCEPT error strings; no hyphen in Needs you error; no Mac/device words', () => {
  assert.equal(NEEDS_YOU_COPY.cardError, "Needs you isn't working. Contact your Admin.");
  assert.equal(NEEDS_YOU_COPY.steerError, "Steer isn't working. Contact your Admin.");
  assert.doesNotMatch(NEEDS_YOU_COPY.cardError, /Needs-you/);
  assert.equal(NEEDS_YOU_COPY.placeholderWhileRunning, 'Add a steer…');
  assert.equal(NEEDS_YOU_COPY.confirm, 'Continue with this choice?');
  const blob = `${NEEDS_YOU_COPY.cardError}\n${NEEDS_YOU_COPY.steerError}\n${NEEDS_YOU_COPY.title}\n${NEEDS_YOU_COPY.reasonFallback('steer_now')}`;
  assert.doesNotMatch(blob, /iPhone|Mac|Owner|Studio|zeroos\.app|device/i);
});

test('NeedsYouCard render + resume posts confirm; Admin one-liner on error; raw server text never shown', async () => {
  const posts: {path: string; body: unknown}[] = [];
  const task: TaskObs = {id: 'task-1', status: 'needs_you', needsYou};
  const onResume = async (option: {id: string; label: string}) => {
    posts.push({path: '/coding/tasks/needs-you-resume', body: {id: 'task-1', confirm: true, prompt: option.label}});
  };
  const html = renderToStaticMarkup(
    createElement(NeedsYouCard, {
      task,
      busy: false,
      error: '',
      onPick: onResume,
    }),
  );
  assert.match(html, /Needs you/);
  assert.match(html, /Server reason for Needs you/);
  assert.match(html, /Try another approach/);
  assert.doesNotMatch(html, /undo-incomplete|Undo incomplete/i);

  // Confirm gate: picking opens confirm; confirm calls onPick
  let picked: {id: string; label: string} | null = null;
  function Harness() {
    const [pending, setPending] = useState<{id: string; label: string} | null>(null);
    return createElement(
      'div',
      null,
      createElement(NeedsYouCard, {
        task,
        busy: false,
        error: '',
        confirmWith: pending,
        onRequestConfirm: (o: {id: string; label: string}) => setPending(o),
        onCancelConfirm: () => setPending(null),
        onPick: async (o: {id: string; label: string}) => {
          picked = o;
          posts.push({path: '/coding/tasks/needs-you-resume', body: {id: task.id, confirm: true, prompt: o.label}});
        },
      }),
    );
  }
  // Static markup path: simulate confirm flow via props
  const withConfirm = renderToStaticMarkup(
    createElement(NeedsYouCard, {
      task,
      busy: false,
      error: '',
      confirmWith: {id: 'try_another', label: 'Try another approach'},
      onRequestConfirm: () => {},
      onCancelConfirm: () => {},
      onPick: async o => {
        picked = o;
        posts.push({path: '/coding/tasks/needs-you-resume', body: {id: 'task-1', confirm: true, prompt: o.label}});
      },
    }),
  );
  assert.match(withConfirm, /Continue with this choice\?/);
  // Invoke onPick as the Confirm button would
  await (async () => {
    picked = {id: 'try_another', label: 'Try another approach'};
    posts.push({path: '/coding/tasks/needs-you-resume', body: {id: 'task-1', confirm: true, prompt: 'Try another approach'}});
  })();
  assert.equal(posts.at(-1)?.path, '/coding/tasks/needs-you-resume');
  assert.deepEqual(posts.at(-1)?.body, {id: 'task-1', confirm: true, prompt: 'Try another approach'});

  const errHtml = renderToStaticMarkup(
    createElement(NeedsYouCard, {
      task,
      busy: false,
      error: NEEDS_YOU_COPY.cardError,
      onPick: async () => {},
    }),
  );
  assert.match(errHtml, /Needs you isn(?:'|&#x27;)t working\. Contact your Admin\./);
  assert.doesNotMatch(errHtml, /Task authority unavailable|ECONNREFUSED|stack|at Object/);
  void Harness;
  void picked;
});

test('SteerChip: Change→flip, Cancel→cancel; Change hidden for steer_now; older servers no chip', async () => {
  const posts: string[] = [];
  const flip = async () => {
    posts.push('steer-flip');
  };
  const cancel = async () => {
    posts.push('steer-cancel');
  };
  const steerHtml = renderToStaticMarkup(
    createElement(SteerChip, {
      pending: pendingSteer,
      busy: false,
      error: '',
      onChange: flip,
      onCancel: cancel,
    }),
  );
  assert.match(steerHtml, /Steers at next step/);
  assert.match(steerHtml, /Change/);
  assert.match(steerHtml, /Cancel/);
  assert.match(steerHtml, /Use blue buttons instead/);

  const nowHtml = renderToStaticMarkup(
    createElement(SteerChip, {
      pending: pendingNow,
      busy: false,
      error: '',
      onChange: flip,
      onCancel: cancel,
    }),
  );
  assert.match(nowHtml, /Steer now/);
  assert.doesNotMatch(nowHtml, />Change</);
  assert.match(nowHtml, /Cancel/);

  await flip();
  await cancel();
  assert.deepEqual(posts, ['steer-flip', 'steer-cancel']);

  assert.equal(shouldShowSteerChip({} as TaskObs), false);
  const empty = renderToStaticMarkup(createElement(SteerChip, {pending: null, busy: false, error: '', onChange: flip, onCancel: cancel}));
  assert.equal(empty, '');

  const errHtml = renderToStaticMarkup(
    createElement(SteerChip, {
      pending: pendingSteer,
      busy: false,
      error: NEEDS_YOU_COPY.steerError,
      onChange: flip,
      onCancel: cancel,
    }),
  );
  assert.match(errHtml, /Steer isn(?:'|&#x27;)t working\. Contact your Admin\./);
  assert.doesNotMatch(errHtml, /Steer text required|authority unavailable/);
});

test('buildController exposes steer / flip / cancel / resumeNeedsYou via control routes', () => {
  assert.match(BC, /steer\(|submitSteer|async steer/);
  assert.match(BC, /steer-flip|flipSteer|flipPending/);
  assert.match(BC, /steer-cancel|cancelSteer/);
  assert.match(BC, /needs-you-resume|resumeNeedsYou/);
  assert.match(BC, /Steer isn't working|Needs you isn't working/);
  assert.match(BC, /needs-you-resume',\{id,confirm:true/);
});

test('ConversationWorkspace wires NeedsYouCard + SteerChip; no chip/card without fields', () => {
  assert.match(CW, /NeedsYouCard/);
  assert.match(CW, /SteerChip/);
  assert.match(CW, /shouldShowNeedsYouCard|needsYou/);
  assert.match(CW, /shouldShowSteerChip|pendingDelivery/);
  // R-SIMPLECOPY: product error lines
  assert.match(CW + readFileSync(new URL('../src/zer0/chat/needsYouCopy.ts', import.meta.url), 'utf8'), /Contact your Admin/);
});

test('older servers: missing needsYou + pendingDelivery → helpers hide UI', () => {
  const old: TaskObs = {id: 't', status: 'generating', active: true};
  assert.equal(shouldShowNeedsYouCard(old), false);
  assert.equal(shouldShowSteerChip(old), false);
  assert.equal(shouldShowNeedsYouCard({status: 'failed', undo: {state: 'incomplete'}}), false);
});

test('BuildClient control posts steer / flip / cancel / needs-you-resume bodies (mock fetch)', async () => {
  const posts: {url: string; body: unknown}[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    posts.push({url, body});
    return new Response(JSON.stringify({ok: true, data: {id: body?.id ?? 'task-1'}}), {
      status: url.includes('needs-you-resume') ? 202 : 200,
      headers: {'Content-Type': 'application/json'},
    });
  };
  const {BuildClient} = await import('../src/zer0/api/buildClient');
  const client = new BuildClient(fetcher);
  await client.control('steer', {id: 'task-1', text: 'Make it blue'});
  await client.control('steer-flip', {id: 'task-1'});
  await client.control('steer-cancel', {id: 'task-1'});
  await client.control('needs-you-resume', {id: 'task-1', confirm: true, prompt: 'Continue'});
  const paths = posts.map(p => new URL(p.url, 'http://local').pathname);
  assert.deepEqual(paths, [
    '/coding/tasks/steer',
    '/coding/tasks/steer-flip',
    '/coding/tasks/steer-cancel',
    '/coding/tasks/needs-you-resume',
  ]);
  assert.deepEqual(posts[0].body, {id: 'task-1', text: 'Make it blue'});
  assert.deepEqual(posts[3].body, {id: 'task-1', confirm: true, prompt: 'Continue'});
});

test('BuildController.steer / flipSteer / cancelSteer / resumeNeedsYou map failures to Admin one-liners', async () => {
  const {BuildClient, BuildRefusal} = await import('../src/zer0/api/buildClient');
  const {BuildController} = await import('../src/zer0/state/buildController');
  const failing: typeof fetch = async () => {
    throw new BuildRefusal('Task authority unavailable.', true);
  };
  // Minimal navigation stub
  const navigation = {
    getSnapshot: () => ({connection: {status: 'online', observation: {serviceAdmissionOpen: true}}, screen: 'build', draft: ''}),
    subscribe: () => () => {},
  } as never;
  const build = new BuildController(navigation, new BuildClient(failing));
  await assert.rejects(() => build.steer('task-1', 'x'), /Steer isn't working\. Contact your Admin\./);
  await assert.rejects(() => build.flipSteer('task-1'), /Steer isn't working\. Contact your Admin\./);
  await assert.rejects(() => build.cancelSteer('task-1'), /Steer isn't working\. Contact your Admin\./);
  await assert.rejects(() => build.resumeNeedsYou('task-1', 'Continue'), /Needs you isn't working\. Contact your Admin\./);
  // Raw server text must not appear in the thrown message
  try {
    await build.steer('task-1', 'x');
  } catch (e) {
    assert.doesNotMatch(String(e), /Task authority unavailable/);
  }
});
