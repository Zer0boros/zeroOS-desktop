/**
 * B7 foreign-folder OK sheet (Screens) + BUILD_INSTRUCTIONS_TOO_LARGE Admin mapping.
 * Design ACCEPT strings. Observation: task.projectInstructions.needsOwnerOk + catalog createdByBuild===false.
 * OK → POST /coding/projects/instructions-approve {projectId, confirm:true} only — never folder-allow.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {
  FOREIGN_FOLDER_OK_COPY as C,
  cancelForeignFolderOk,
  confirmForeignFolderOk,
  folderPathOf,
  shouldShowForeignFolderOk,
} from '../src/zer0/build/foreignFolderOk';
import {ForeignFolderOkSheet} from '../src/zer0/build/ForeignFolderOkSheet';
import {BuildWorkspace} from '../src/zer0/build/BuildWorkspace';
import {BuildClient} from '../src/zer0/api/buildClient';
import {BuildController, type BuildState} from '../src/zer0/state/buildController';
import type {NavigationController} from '../src/zer0/state/presentation';
import type {BuildProjectView, BuildTaskView} from '../shared/buildObservation';
import {failureView} from '../src/zer0/gates/failureModel';
import {GATES_COPY as T} from '../src/zer0/gates/gatesCopy';

const PATH = '/synthetic/Projects/imported-app';
const foreignProject: BuildProjectView = {
  id: 'p1',
  name: 'imported-app',
  path: PATH,
  allowedRoots: ['app'],
  approvalScope: 'app',
  createdByBuild: false,
};
const createdProject: BuildProjectView = {...foreignProject, id: 'p-created', name: 'zer0-app', path: '/synthetic/Projects/zer0-app', createdByBuild: true};
const instructions = {path: 'src/AGENTS.md', foreign: true, needsOwnerOk: true as const, bytes: 24, notes: {path: 'src/ZER0-NOTES.md', present: false}};
const foreignTask = {id: 't1', projectId: 'p1', projectInstructions: instructions} as unknown as BuildTaskView;
const createdTask = {id: 't2', projectId: 'p-created', projectInstructions: {...instructions, foreign: false, needsOwnerOk: true}} as unknown as BuildTaskView;

const emptyState = {
  projects: [],
  tasks: [],
  catalogCursor: null,
  projectId: null,
  taskId: null,
  task: null,
  steps: [],
  runs: [],
  revision: null,
  cursor: null,
  loading: false,
  catalogLoading: false,
  catalogLoaded: false,
  catalogError: null,
  stale: false,
  error: null,
  busy: false,
  review: null,
  uncertain: null,
  notice: null,
  draft: '',
  destination: '',
  name: '',
  diff: '',
  diffCursor: null,
  diffLoading: false,
  diffRevision: null,
} as BuildState;

const showingState = (patch: Partial<BuildState> = {}): BuildState => ({
  ...emptyState,
  projects: [foreignProject],
  projectId: 'p1',
  taskId: 't1',
  task: foreignTask,
  ...patch,
});

const stubController = (calls: string[] = []) => new Proxy({
  confirmInstructionsOwnerOk: async () => { calls.push('confirm'); },
  cancelForeignFolderOk: () => { calls.push('cancel'); },
}, {
  get(target, prop) {
    if (prop in target) return (target as Record<string|symbol, unknown>)[prop];
    if (typeof prop === 'string' && prop.startsWith('can')) return () => false;
    return () => undefined;
  },
}) as unknown as BuildController;

const visible = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&#x2019;|&#8217;/g, '\u2019').replace(/&#x27;|&#39;/g, "'").replace(/\s+/g, ' ').trim();

test('B7 Design ACCEPT copy is exact (typographic apostrophes; no Mac/device)', () => {
  assert.equal(C.title, 'Use this folder?');
  assert.equal(C.body, 'ZER0 didn\u2019t create this folder. This uses only the access you already gave. It does not add new access.');
  assert.equal(C.primary, 'Use folder');
  assert.equal(C.secondary, 'Cancel');
  assert.equal(C.error, 'Use folder isn\u2019t working. Contact your Admin.');
  assert.equal(C.afterOk, 'Folder allowed. Send a new message to continue.');
  const blob = `${C.title}${C.body}${C.primary}${C.secondary}${C.error}${C.afterOk}`;
  assert.doesNotMatch(blob, /\bMac\b|\bdevices?\b/i);
  assert.notEqual(C.primary, 'OK');
});

test('B7 sheet shows only for foreign catalog + needsOwnerOk; path is code-only; no Apply / OK primary', () => {
  assert.equal(shouldShowForeignFolderOk({project: foreignProject, task: foreignTask}), true);
  assert.equal(shouldShowForeignFolderOk({project: createdProject, task: createdTask}), false, 'ZER0-created never shows the foreign sheet');
  assert.equal(shouldShowForeignFolderOk({project: createdProject, task: {id: 't2', projectId: 'p-created', projectInstructions: instructions} as unknown as BuildTaskView}), false, 'catalog createdByBuild true wins even if observation says foreign/needsOwnerOk');
  assert.equal(shouldShowForeignFolderOk({project: foreignProject, task: {id: 't', projectId: 'p1'} as BuildTaskView}), false, 'imported without needsOwnerOk stays hidden');
  assert.equal(shouldShowForeignFolderOk({project: foreignProject, task: {id: 't', projectId: 'p1', projectInstructions: {...instructions, needsOwnerOk: false}} as unknown as BuildTaskView}), false);
  assert.equal(shouldShowForeignFolderOk({project: foreignProject, task: {id: 't', projectId: 'p1', projectInstructions: {...instructions, foreign: false}} as unknown as BuildTaskView}), false);
  assert.equal(shouldShowForeignFolderOk({project: foreignProject, task: foreignTask, stampedIds: ['p1']}), false);
  assert.equal(shouldShowForeignFolderOk({project: foreignProject, task: foreignTask, dismissedIds: ['p1']}), false);

  const html = renderToStaticMarkup(<ForeignFolderOkSheet controller={stubController()} state={showingState()}/>);
  const text = visible(html);
  assert.match(html, /data-foreign-folder-ok="true"/);
  assert.equal(html.includes(`aria-label="${C.title}"`), true);
  assert.ok(text.includes(C.title));
  assert.ok(text.includes(C.body));
  assert.ok(text.includes(C.primary));
  assert.ok(text.includes(C.secondary));
  assert.match(html, /<code>\/synthetic\/Projects\/imported-app<\/code>/);
  assert.equal(folderPathOf(foreignProject), PATH);
  assert.doesNotMatch(html, /src\/AGENTS\.md/, 'instructions file path is not the folder path');
  assert.doesNotMatch(html, />OK</);
  assert.doesNotMatch(html, />Apply</);
  assert.doesNotMatch(html, /needs-folder-consent|Allow this folder again|folder-allow/);
});

test('B7 createdByBuild true (or missing observation) does not render the sheet, including in BuildWorkspace', () => {
  const hidden = [
    showingState({projects: [createdProject], projectId: 'p-created', task: createdTask}),
    showingState({task: {id: 't1', projectId: 'p1'} as BuildTaskView}),
    emptyState,
  ];
  for (const state of hidden) {
    assert.equal(renderToStaticMarkup(<ForeignFolderOkSheet controller={stubController()} state={state}/>), '');
  }
  const workspace = renderToStaticMarkup(<BuildWorkspace controller={stubController()} state={showingState({projects: [createdProject], projectId: 'p-created', task: null, taskId: null})}/>);
  assert.match(workspace, /ZER0-created: Apply saves a local version\./);
  assert.doesNotMatch(workspace, /data-foreign-folder-ok/);
  assert.doesNotMatch(workspace, /Use this folder\?/);
  const foreignWorkspace = renderToStaticMarkup(<BuildWorkspace controller={stubController()} state={showingState({task: null, taskId: null, projects: [{...foreignProject, projectInstructions: instructions} as typeof foreignProject]})}/>);
  assert.match(foreignWorkspace, /data-foreign-folder-ok="true"/);
  assert.doesNotMatch(foreignWorkspace, />Apply</);
});

test('B7 Use folder confirms; Cancel clears; error line; no Apply button added', async () => {
  const calls: string[] = [];
  assert.equal(renderToStaticMarkup(<ForeignFolderOkSheet controller={stubController(calls)} state={showingState()}/>).includes('Use folder'), true);

  const ok = await confirmForeignFolderOk({project: foreignProject, task: foreignTask, stamp: async (id) => { calls.push(`stamp:${id}`); }});
  assert.deepEqual(ok, {ok: true, notice: C.afterOk, projectId: 'p1'});
  assert.deepEqual(calls, ['stamp:p1']);

  const fail = await confirmForeignFolderOk({project: foreignProject, task: foreignTask, stamp: async () => { throw new Error('raw server boom'); }});
  assert.deepEqual(fail, {ok: false, error: C.error, projectId: 'p1'});

  const skipped = await confirmForeignFolderOk({project: createdProject, task: createdTask, stamp: async () => { calls.push('should-not-run'); }});
  assert.deepEqual(skipped, {ok: false, skipped: true});

  assert.deepEqual(cancelForeignFolderOk({project: foreignProject, task: foreignTask}), {cleared: true, projectId: 'p1'});
  assert.deepEqual(cancelForeignFolderOk({project: createdProject, task: createdTask}), {cleared: false});

  const errored = renderToStaticMarkup(<ForeignFolderOkSheet controller={stubController()} state={showingState({foreignFolderOkError: C.error})}/>);
  assert.match(errored, /role="alert"/);
  assert.ok(visible(errored).includes(C.error));
  assert.doesNotMatch(errored, />Apply</);
});

test('B7 controller POSTs instructions-approve with confirm:true only; never folder-allow; maps failures to Design error', async () => {
  const posts: {url: string; body: unknown}[] = [];
  let fail = false;
  const fetcher: typeof fetch = async (input, init) => {
    const url = String(input);
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    if ((init?.method ?? 'GET') === 'POST') posts.push({url, body});
    if (url.includes('/coding/projects/instructions-approve')) {
      if (fail) return new Response(JSON.stringify({ok: false, error: {message: 'Instructions approve unavailable.'}}), {status: 409});
      return new Response(JSON.stringify({ok: true, data: {projectId: body.projectId, foreign: true, ownerOk: true, instructionsOwnerOkAt: 1, allowedRoots: ['app'], approvalScope: 'app', grantsUnchanged: true}}), {status: 200});
    }
    if (url.includes('/coding/build/catalog')) {
      return new Response(JSON.stringify({ok: true, data: {version: 1, projects: [foreignProject], tasks: [], nextCursor: null}}), {status: 200});
    }
    if (url.includes('/coding/build/task')) {
      return new Response(JSON.stringify({ok: true, data: {version: 1, id: 't1', revision: 'r1', unchanged: false, reset: true, task: {...foreignTask, projectInstructions: {...instructions, needsOwnerOk: false}}, steps: [], runs: [], nextCursor: null}}), {status: 200});
    }
    return new Response(JSON.stringify({ok: false, error: {message: 'unexpected ' + url}}), {status: 404});
  };
  const nav = {getSnapshot: () => ({connection: {status: 'online', observation: {serviceAdmissionOpen: true}}, screen: 'build'}), subscribe: () => () => {}} as unknown as NavigationController;
  const build = new BuildController(nav, new BuildClient(fetcher), {set: () => 0 as never, clear: () => {}});
  Object.assign(build.getSnapshot(), {projects: [foreignProject], projectId: 'p1', taskId: 't1', task: foreignTask});
  await build.confirmInstructionsOwnerOk();
  const approvePosts = posts.filter(p => p.url.includes('/coding/projects/instructions-approve'));
  assert.equal(approvePosts.length, 1);
  assert.deepEqual(approvePosts[0].body, {projectId: 'p1', confirm: true});
  assert.equal(posts.filter(p => p.url.includes('/instructions-owner-ok')).length, 0, 'retired route must not be posted');
  assert.equal(posts.some(p => p.url.includes('/conversations/coding-project/approval') || p.url.includes('folder-allow') || p.url.includes('needs-folder-consent')), false);
  const snap = build.getSnapshot();
  assert.deepEqual(snap.instructionsOwnerOkIds, ['p1']);
  assert.equal(snap.notice, C.afterOk);
  assert.equal(snap.foreignFolderOkError, null);
  assert.equal(shouldShowForeignFolderOk({project: foreignProject, task: foreignTask, stampedIds: snap.instructionsOwnerOkIds}), false);

  const buildFail = new BuildController(nav, new BuildClient(fetcher), {set: () => 0 as never, clear: () => {}});
  Object.assign(buildFail.getSnapshot(), {projects: [foreignProject], projectId: 'p1', taskId: 't1', task: foreignTask});
  fail = true;
  posts.length = 0;
  await buildFail.confirmInstructionsOwnerOk();
  assert.equal(buildFail.getSnapshot().foreignFolderOkError, C.error);
  assert.equal(buildFail.getSnapshot().notice, null);
  assert.equal(buildFail.getSnapshot().instructionsOwnerOkIds, undefined);
  assert.doesNotMatch(JSON.stringify(buildFail.getSnapshot().foreignFolderOkError), /unavailable|boom|409/);

  const buildCancel = new BuildController(nav, new BuildClient(fetcher), {set: () => 0 as never, clear: () => {}});
  Object.assign(buildCancel.getSnapshot(), {projects: [foreignProject], projectId: 'p1', taskId: 't1', task: foreignTask});
  posts.length = 0;
  buildCancel.cancelForeignFolderOk();
  assert.deepEqual(buildCancel.getSnapshot().foreignFolderOkDismissedIds, ['p1']);
  assert.equal(posts.length, 0, 'Cancel must not POST');
  assert.equal(shouldShowForeignFolderOk({project: foreignProject, task: foreignTask, dismissedIds: buildCancel.getSnapshot().foreignFolderOkDismissedIds}), false);
  buildCancel.dispose();
  build.dispose();
  buildFail.dispose();
});

test('B7 BUILD_INSTRUCTIONS_TOO_LARGE maps to Admin one-liner; repair request uses public text', () => {
  assert.equal(T.reasons.instructions_too_large, 'Project instructions aren\u2019t working. Contact your Admin.');
  const v = failureView({
    id: 't',
    status: 'failed',
    active: false,
    stopReason: 'execution_failed',
    error: {what: 'Coding Agent task failed.', why: 'BUILD_INSTRUCTIONS_TOO_LARGE', change: '', verify: ''},
    candidateRecorded: false,
  } as never, {canContinue: false})!;
  assert.equal(v.reasonKey, 'instructions_too_large');
  assert.equal(v.reason, T.reasons.instructions_too_large);
  assert.doesNotMatch(v.repairPrompt, /BUILD_INSTRUCTIONS_TOO_LARGE/);
  assert.doesNotMatch(v.reason, /BUILD_INSTRUCTIONS_TOO_LARGE/);
  const prefixed = failureView({
    id: 't',
    status: 'failed',
    active: false,
    error: {what: 'Coding Agent task failed.', why: 'BUILD_INSTRUCTIONS_TOO_LARGE: 20000 bytes', change: '', verify: ''},
  } as never, {canContinue: false})!;
  assert.equal(prefixed.reasonKey, 'instructions_too_large');
  assert.doesNotMatch(prefixed.repairPrompt, /BUILD_INSTRUCTIONS_TOO_LARGE: 20000 bytes/);
});

test('B7 foreignFolderOk.css uses only existing tokens (no hex/rgb/hsl)', () => {
  const css = readFileSync(new URL('../src/zer0/build/foreignFolderOk.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b|rgb\(|hsl\(/);
  assert.match(css, /var\(--zer0-secondary\)/);
  assert.match(css, /var\(--zer0-border\)/);
  assert.match(css, /var\(--zer0-surface\)/);
});

test('B7 client uses /coding/projects/instructions-approve; retired /instructions-owner-ok must not appear in product sources', () => {
  const files = [
    new URL('../src/zer0/api/buildClient.ts', import.meta.url),
    new URL('../src/zer0/state/buildController.ts', import.meta.url),
    new URL('../src/zer0/build/foreignFolderOk.ts', import.meta.url),
    new URL('../src/zer0/build/ForeignFolderOkSheet.tsx', import.meta.url),
  ];
  const blob = files.map(u => readFileSync(u, 'utf8')).join('\n');
  assert.match(blob, /\/coding\/projects\/instructions-approve/);
  assert.match(blob, /approveProjectInstructions/);
  assert.doesNotMatch(blob, /instructions-owner-ok/);
  assert.doesNotMatch(blob, /acknowledgeInstructionsOwnerOk/);
});

test('the retained imported project prompts for approval only in Coding', async t => {
  const {conversationFixture} = await import('./fixtures/zer0ConversationFixture');
  const {ConversationWorkspace} = await import('../src/zer0/chat/ConversationWorkspace');
  const f = await conversationFixture();
  t.after(() => f.dispose());
  for (const experience of ['zeroos','zer0'] as const) {
    f.chat.setExperience(experience);
    await f.chat.refresh();
    const snapshot = {...f.build.getSnapshot(),projects:[foreignProject],projectId:foreignProject.id,
      taskId:foreignTask.id,task:foreignTask};
    const html = renderToStaticMarkup(<ConversationWorkspace chat={f.chat} state={f.chat.getSnapshot()}
      build={f.build} buildState={snapshot}/>);
    assert.equal(html.includes('data-foreign-folder-ok="true"'),experience==='zer0');
  }
});
