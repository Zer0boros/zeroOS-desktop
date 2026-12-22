import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ConversationDurability, type WorkspacePayload } from '../src/lib/zeroos/conversationDurability';
import { OtherViewSaveNotice, SaveNotice } from '../src/components/zeroos/ConversationSaveNotice';
import type { Conversation } from '../src/lib/zeroos/types';

const conversation: Conversation = {
  id: 'chat', title: 'Chat', createdAt: 1, updatedAt: 1,
  messages: [{ id: 'question', role: 'user', content: 'Question', createdAt: 1 }],
};
const workspace = (revision = 0): WorkspacePayload => ({
  schemaVersion: 1, access: 'user', revision, currentId: 'chat',
  conversations: [conversation], savedAt: 1,
});
function storage(initial?: string) {
  const data = new Map<string, string>();
  if (initial) data.set('zeroos-chat-recovery-user', initial);
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function notice(durability: ConversationDurability) {
  return renderToStaticMarkup(createElement(SaveNotice, {
    state: durability.get('user'), onExport: () => {}, onLoad: () => {}, onDiscard: () => {},
  }));
}

test('ordinary initial loading is silent before canonical adoption', () => {
  const durability = new ConversationDurability(async () => workspace(1), storage());
  assert.equal(durability.get('user').status, 'loading');
  assert.equal(notice(durability), '');
});

test('normal saving, including the temporary candidate creation frame, is silent', async () => {
  const reply = deferred<WorkspacePayload>();
  const durability = new ConversationDurability(async () => reply.promise, storage());
  assert.equal(durability.accept('user', workspace(), 0), true);
  let candidateFrame = '';
  let sawCandidateFrame = false;
  const unsubscribe = durability.subscribe(() => {
    const state = durability.get('user');
    if (state.candidate && state.status === 'saved' && state.pending === 0) {
      sawCandidateFrame = true;
      candidateFrame = notice(durability);
    }
  });
  const saving = durability.save('user', [conversation], 'chat');
  assert.ok(durability.get('user').candidate);
  assert.equal(durability.get('user').status, 'saving');
  assert.equal(durability.get('user').pending, 1);
  assert.equal(sawCandidateFrame, true);
  assert.equal(candidateFrame, '');
  assert.equal(notice(durability), '');
  reply.resolve(workspace(1));
  await saving;
  unsubscribe();
  assert.equal(durability.get('user').status, 'saved');
  assert.equal(notice(durability), '');
});

test('an active request alone does not make ordinary persistence a warning', async () => {
  const reply = deferred<WorkspacePayload>();
  const durability = new ConversationDurability(async () => reply.promise, storage());
  durability.accept('user', workspace(), 0);
  const endRequest = durability.attachGeneration('user');
  assert.equal(durability.get('user').activeRequests, 1);
  assert.equal(notice(durability), '');
  const saving = durability.save('user', [conversation], 'chat');
  assert.equal(notice(durability), '');
  assert.equal(renderToStaticMarkup(createElement(OtherViewSaveNotice, {
    access: 'user', state: durability.get('user'), onOpen: () => {},
  })), '');
  reply.resolve(workspace(1));
  await saving;
  endRequest();
  assert.equal(notice(durability), '');
});

test('failed save and conflict keep recovery controls, including active-request safety', async () => {
  for (const error of [new Error('Save unavailable'), Object.assign(new Error('Revision conflict'), { status: 409 })]) {
    const durability = new ConversationDurability(async () => { throw error; }, storage());
    durability.accept('user', workspace(), 0);
    await durability.save('user', [conversation], 'chat');
    const html = notice(durability);
    assert.match(html, new RegExp(error.message));
    assert.match(html, /Export local copy/);
    assert.match(html, /Load server version/);
    const endRequest = durability.attachGeneration('user');
    assert.match(notice(durability), /Wait for the outstanding chat response/);
    endRequest();
  }
});

test('retained recovery stays visible with its existing controls', () => {
  const prior = JSON.stringify({ candidate: null, recovery: {
    conversations: [conversation], currentId: 'chat', baseRevision: 0,
  } });
  const durability = new ConversationDurability(async () => workspace(1), storage(prior));
  assert.match(notice(durability), /previous recovery copy/i);
  assert.match(notice(durability), /Export local copy/);
  assert.match(notice(durability), /Discard recovery copy/);
});

test('saving becomes a notice only after an authoritative failed response', async () => {
  const reply = deferred<WorkspacePayload>();
  const durability = new ConversationDurability(async () => reply.promise, storage());
  durability.accept('user', workspace(), 0);
  const saving = durability.save('user', [conversation], 'chat');
  assert.equal(notice(durability), '');
  reply.reject(new Error('Persistence failed'));
  await saving;
  assert.equal(durability.get('user').status, 'error');
  assert.match(notice(durability), /Persistence failed/);
  assert.match(notice(durability), /Export local copy/);
});
