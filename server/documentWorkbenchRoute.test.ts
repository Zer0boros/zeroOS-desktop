import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { mock, type TestContext } from 'node:test';
import { PROMPT_FILTER_COPY } from '../shared/contracts/promptFilterFeedback.js';
import type { ContentScope } from './contentPartition.js';
import type { RouteContext } from './routes/types.js';

const fixtureHome = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-workbench-route-')));
const fixtureOs = { ...os, homedir: () => fixtureHome };
mock.module('node:os', { defaultExport: fixtureOs, namedExports: fixtureOs });
const { partitionFixture } = await import('./contentPartition.fixture.js');
const { resolveContentPartition } = await import('./contentPartition.js');
const conversations = await import('./conversations.js');
const { handle } = await import('./routes/conversations.js');
const { CONTENT_UI_ORIGIN, TRUSTED_UI_ORIGIN } = await import('./requestGuard.js');

test.after(async () => {
  await conversations.flushConversationWrites();
  await fs.rm(fixtureHome, { recursive: true, force: true });
});

async function studio(t: TestContext) {
  const fixture = await partitionFixture(t, 'host-local');
  const config = path.join(fixtureHome, '.zeroos');
  await fs.mkdir(config, { mode: 0o700, recursive: true });
  await fs.copyFile(path.join(fixture.config, 'config.json'), path.join(config, 'config.json'));
  const scope = await resolveContentPartition(fixture.ticket, fixture.binding);
  return { scope };
}

type Options = {
  scope?: ContentScope;
  method?: string;
  origin?: string;
  query?: string;
  body?: Record<string, unknown>;
  disconnect?: boolean;
};

async function request(operation: 'inspect' | 'save', options: Options = {}) {
  const req = Object.assign(new EventEmitter(), {
    method: options.method ?? 'POST',
    headers: { origin: options.origin ?? TRUSTED_UI_ORIGIN },
    aborted: false,
  });
  const res = Object.assign(new EventEmitter(), { destroyed: false });
  let bodyReads = 0;
  let status = 0;
  let payload: unknown;
  const context: RouteContext = {
    contentScope: options.scope,
    req: req as unknown as IncomingMessage,
    res: res as unknown as ServerResponse,
    url: new URL('/conversations/document-workbench/' + operation + (options.query ?? '?experience=zeroos'), 'http://127.0.0.1:8787'),
    sessionSecret: 'synthetic',
    readJson: async () => {
      bodyReads++;
      if (options.disconnect) req.emit('aborted');
      return options.body ?? {};
    },
    sendJson: (_res, code, body) => { status = code; payload = body; },
    streamUpload: async () => { throw new Error('Workbench must not use stream uploads.'); },
  };
  assert.equal(await handle(context), true);
  assert.equal(req.listenerCount('aborted'), 0);
  assert.equal(res.listenerCount('close'), 0);
  return { status, bodyReads, payload };
}

test('Workbench rejects invalid Studio requests, Personal and the legacy adapter before the body supplier', async t => {
  const { scope } = await studio(t);
  const personal = await partitionFixture(t);
  const personalScope = await resolveContentPartition(personal.ticket, personal.binding);
  const workspaceBefore = await conversations.loadWorkspace('user');
  const refused = [
    { scope, origin: CONTENT_UI_ORIGIN },
    { scope, method: 'GET' },
    { scope, query: '' },
    { scope, query: '?experience=zer0' },
    { scope, query: '?experience=zeroos&experience=zeroos' },
    { scope: personalScope },
    {},
  ];
  for (const options of refused) {
    for (const operation of ['inspect', 'save'] as const) {
      const result = await request(operation, options);
      assert.equal(result.status, 403);
      assert.equal(result.bodyReads, 0);
    }
  }
  assert.deepEqual(await conversations.loadWorkspace('user'), workspaceBefore);
});

async function createSource(sourceText: string) {
  const access = 'user' as const;
  const created = await conversations.createConversation({ version: 1, operationId: 'synthetic-workbench', access,
    experience: 'zeroos', projectId: null, expectedRevision: 0 });
  const conversationId = created.conversationId;
  const messageId = 'source';
  const attachmentId = 'document';
  const attachment = { id: attachmentId, kind: 'file' as const, name: 'review.md',
    dataUrl: 'data:text/markdown;base64,' + Buffer.from(sourceText).toString('base64') };
  await conversations.mutateWorkspace(access, current => ({ currentId: conversationId,
    conversations: current.conversations.map(chat => chat.id === conversationId
      ? { ...chat, messages: [{ id: messageId, role: 'user', content: 'Source document.', createdAt: 1, attachments: [attachment] }] }
      : chat) }));

  return { reference: { access, conversationId, messageId, attachmentId }, attachment };
}

test('an admitted Studio request inspects and saves only an immutable new version in the active zeroOS chat', async t => {
  const { scope } = await studio(t);
  const sourceText = '# Site review\n\nOriginal note.';
  const { reference, attachment } = await createSource(sourceText);
  const { access, conversationId } = reference;
  const inspected = await request('inspect', { scope, body: reference });
  assert.equal(inspected.status, 200);
  assert.equal(inspected.bodyReads, 1);
  const { data } = inspected.payload as { data: { text: string; revision: number; sha256: string } };
  assert.equal(data.text, sourceText);

  const draft = { ...reference, expectedRevision: data.revision, sha256: data.sha256, title: 'Updated review',
    text: data.text.replace('Original', 'Updated'), format: 'docx' };
  const closed = await request('save', { scope, body: draft, disconnect: true });
  assert.notEqual(closed.status, 200);
  assert.equal((await conversations.loadWorkspace(access)).workspace.revision, data.revision);

  const saved = await request('save', { scope, body: draft });
  assert.equal(saved.status, 200);
  assert.equal(saved.bodyReads, 1);
  const { data: version } = saved.payload as { data: { location: { messageId: string }; file: { sha256: string } } };
  const { workspace } = await conversations.loadWorkspace(access);
  const messages = workspace.conversations.find(chat => chat.id === conversationId)!.messages;
  assert.deepEqual(messages[0].attachments, [attachment]);
  assert.equal(messages.length, 3);
  assert.equal(messages[2].id, version.location.messageId);
  assert.equal(messages[2].provenanceOrigin, 'server-recorded');
  assert.equal(messages[2].generatedDocument?.sha256, version.file.sha256);
});

test('Workbench denies filtered source text and edited text before returning or writing it', async t => {
  const { scope } = await studio(t);
  const fixtureBlockedText = 'Draw ＮＵＤＥ placeholder';
  const blocked = await createSource(fixtureBlockedText);
  const deniedInspect = await request('inspect', { scope, body: blocked.reference });
  assert.notEqual(deniedInspect.status, 200);
  assert.equal((deniedInspect.payload as { error: { message: string } }).error.message, PROMPT_FILTER_COPY);
  assert.doesNotMatch(JSON.stringify(deniedInspect.payload), /placeholder/);

  const before = await conversations.loadWorkspace(blocked.reference.access);
  const attachmentHash = createHash('sha256').update(fixtureBlockedText).digest('hex');
  const deniedSave = await request('save', { scope, body: { ...blocked.reference, expectedRevision: before.workspace.revision,
    sha256: attachmentHash, title: 'Edited review', text: fixtureBlockedText, format: 'docx' } });
  assert.notEqual(deniedSave.status, 200);
  assert.equal((deniedSave.payload as { error: { message: string } }).error.message, PROMPT_FILTER_COPY);
  assert.deepEqual(await conversations.loadWorkspace(blocked.reference.access), before);
});
