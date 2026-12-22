import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';

const NativeDate = Date;
let clockMs = NativeDate.parse('2026-09-19T12:34:56.789Z');
class ControlledDate extends NativeDate {
  constructor(value?: string | number | Date) { super(value === undefined ? clockMs : value); }
  static now() { return clockMs; }
}
globalThis.Date = ControlledDate as DateConstructor;
process.env.TZ = 'Europe/Brussels';
const isolatedHome = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-s04-s05-implementation-'));
process.env.HOME = isolatedHome;

const actualKnowledge = await import('./knowledge.js');
type RetrievalCall = { query: unknown; limit: number; scope: { projectId?: string } };
const retrievalCalls: RetrievalCall[] = [];
mock.module(new URL('./knowledge.ts', import.meta.url).href, { namedExports: {
  ...actualKnowledge,
  retrieve: async (query: unknown, limit: number, scope: { projectId?: string }) => {
    retrievalCalls.push({ query, limit, scope: structuredClone(scope) });
    return actualKnowledge.retrieve(query, limit, scope);
  },
}});

let providerCalls: Array<{ mode: string; messages: Array<{ role: string; content: string }> }> = [];
let providerGate: Promise<void> | undefined;
let releaseProvider: (() => void) | undefined;
let countOverride: number | undefined;
let contextWindowTokens = 100_000;
mock.module(new URL('./modelProvider.ts', import.meta.url).href, { namedExports: {
  localMlxProvider: {
    status: () => ({ loaded: true, state: 'ready', reasoningAvailable: true, model: 'synthetic', runtime: 'synthetic', contextWindowTokens }),
    countTokens: async (messages: Array<{ role: string; content: string }>) => ({
      promptTokens: countOverride ?? Math.ceil(messages.reduce((total, message) => total + message.content.length, 0) / 100),
    }),
    chat: async (messages: Array<{ role: string; content: string }>, _max: number, mode: string) => {
      providerCalls.push({ mode, messages: structuredClone(messages) });
      await providerGate;
      return { ok: true, text: 'synthetic reply', model: 'synthetic', runtime: 'synthetic' };
    },
  },
}});
mock.module(new URL('./supervisor.ts', import.meta.url).href, { namedExports: {
  canAcceptAIRequests: () => true,
  beginAIRequest: () => true,
  endAIRequest: () => undefined,
  status: () => ({ lifecycle: 'ready' }),
}});
mock.module(new URL('./continuity.ts', import.meta.url).href, { namedExports: { recordModelSeen: async () => undefined } });
mock.module(new URL('./assets.ts', import.meta.url).href, { namedExports: { assets: {} } });

const projectRows = [{ id: 'project-a', name: 'Project A', state: 'active' }, { id: 'zeroos-project', name: 'zeroOS', state: 'active' }];
let projectGate: Promise<void> | undefined;
let projectEntered: (() => void) | undefined;
let projectReadsBeforeGate = 0;
const currentProjects = await import('./projects.js');
mock.module(new URL('./projects.ts', import.meta.url).href, { namedExports: {
  ...currentProjects,
  conversationProjectRecords: async () => structuredClone(projectRows),
  PROJECT_RECOVERY_MS: 30 * 24 * 60 * 60 * 1000, ProjectStateConflict: class extends Error {},
  projects: {
    list: async () => {
      // Admission lists Projects once. Serving reads conversationProjectRecords directly.
      // Hold the later context lookup, after the admission-time clock is frozen.
      if (projectGate && projectReadsBeforeGate-- <= 0) {
        projectEntered?.();
        await projectGate;
      }
      return { path: '/synthetic/projects.json', exists: true, projects: structuredClone(projectRows) };
    },
  },
}});

const conversations = await import('./conversations.js');
const { handle, generate } = await import('./routes/aiRuntime.js');
const requests = await import('./chatRequests.js');

await actualKnowledge.importSource({
  name: 'parking-receipt.txt',
  mediaType: 'text/plain',
  base64: Buffer.from('Parking receipt for Garage B. Entry date: September 17, 2026. Entry time: 18:42. Exit time: 20:11. Total paid: EUR 12.00.').toString('base64'),
});

let sequence = 0;
type Mode = 'chat' | 'reasoning';
type StoredInput = { id: string; role: 'user' | 'assistant'; content: string; createdAt: number };

function setClock(iso: string, timeZone = 'Europe/Brussels') {
  clockMs = NativeDate.parse(iso);
  process.env.TZ = timeZone;
}

async function seed(query: string, options: { projectId?: string; history?: StoredInput[] } = {}) {
  const loaded = await conversations.loadWorkspace('user');
  const id = `s04-s05-c-${++sequence}`;
  const user = { id: `s04-s05-u-${sequence}`, role: 'user' as const, content: query, createdAt: NativeDate.now() + sequence };
  const conversation = {
    id,
    title: id,
    createdAt: NativeDate.now() + sequence,
    updatedAt: NativeDate.now() + sequence,
    ...(options.projectId ? { projectId: options.projectId } : {}),
    messages: [...(options.history ?? []), user],
  };
  await conversations.saveWorkspace('user', [conversation, ...loaded.workspace.conversations], id, loaded.workspace.revision);
  return { conversation, user };
}

function bodyFor(mode: Mode, seeded: Awaited<ReturnType<typeof seed>>, extra: Record<string, unknown> = {}) {
  return {
    requestId: `s04-s05-r-${++sequence}`,
    conversationId: seeded.conversation.id,
    userMessageId: seeded.user.id,
    access: 'user',
    capability: mode === 'reasoning' ? 'reasoning' : 'chat',
    ...(seeded.conversation.projectId ? { projectId: seeded.conversation.projectId } : {}),
    messages: seeded.conversation.messages.map(({ id, role, content }) => ({ id, role, content })),
    ...extra,
  };
}

async function dispatch(mode: Mode, body: Record<string, unknown>) {
  const sent: Array<{ status: number; body: any }> = [];
  await handle({
    req: { method: 'POST' } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL(`http://synthetic/ai-runtime/${mode === 'reasoning' ? 'reason' : 'chat'}`),
    sessionSecret: 'synthetic',
    streamUpload: async () => 0,
    readJson: async () => body,
    sendJson: (_res, status, value) => sent.push({ status, body: value }),
  });
  return sent.at(-1)!;
}

function system(call = providerCalls.at(-1)) {
  assert.ok(call, 'provider call expected');
  return call.messages.find((message) => message.role === 'system')?.content ?? '';
}

function snapshotFrom(text: string) {
  const line = text.split('\n').find((candidate) => candidate.startsWith('{"basis":'));
  assert.ok(line, 'fixed-format clock JSON expected');
  return JSON.parse(line) as Record<string, unknown>;
}

function responseRequest(response: Awaited<ReturnType<typeof dispatch>>) {
  assert.equal(response.status, 200);
  return response.body.request as { status: string; assistant?: any; message?: string };
}

test.beforeEach(() => {
  setClock('2026-09-19T12:34:56.789Z');
  providerCalls = [];
  providerGate = undefined;
  releaseProvider = undefined;
  retrievalCalls.length = 0;
  countOverride = undefined;
  contextWindowTokens = 100_000;
  projectGate = undefined;
  projectEntered = undefined;
  projectReadsBeforeGate = 0;
});

test('clock-only Chat and Reasoning receive one admission snapshot and no current Knowledge bundle', async () => {
  for (const mode of ['chat', 'reasoning'] as const) {
    const seeded = await seed('What is the current time and date?');
    const request = responseRequest(await dispatch(mode, bodyFor(mode, seeded)));
    assert.equal(request.status, 'completed');
    assert.equal(retrievalCalls.length, 0);
    assert.deepEqual(request.assistant?.sources, []);
    assert.equal(request.assistant?.provenanceOrigin, 'server-recorded');
    const input = system();
    assert.match(input, /ADMISSION-TIME CLOCK SNAPSHOT/);
    assert.doesNotMatch(input, /Current local date:/);
    assert.doesNotMatch(input, /Parking receipt for Garage B/);
    assert.deepEqual(snapshotFrom(input), {
      basis: 'server-local',
      observedAtUtc: '2026-09-19T12:34:56.789Z',
      localDate: '2026-09-19',
      localTime: '14:34:56',
      timeZone: 'Europe/Brussels',
      utcOffset: '+02:00',
    });
    providerCalls = [];
  }
});

for (const mode of ['chat', 'reasoning'] as const) {
  test(`meaningful unsupported-script task after a clock question keeps Knowledge eligible in ${mode}`, async () => {
    const query = 'What is the current time and date? 请总结停车收据。';
    const before = retrievalCalls.length;
    const seeded = await seed(query);
    const request = responseRequest(await dispatch(mode, bodyFor(mode, seeded)));
    assert.equal(request.status, 'completed');
    assert.equal(retrievalCalls.length, before + 1);
    assert.ok(request.assistant?.sources?.length > 0);
    assert.ok(providerCalls.at(-1)?.messages.some((message) => message.role === 'user' && message.content === query));
    assert.match(system(), /Parking receipt for Garage B/);
  });
}

test('unsupported meaningful text before a known clock form and unsupported-only requests keep Knowledge eligible', async () => {
  for (const [query, expectsSource] of [
    ['请总结停车收据。 What is the current time and date?', true],
    ['请总结停车收据。', false],
  ] as const) {
    const before = retrievalCalls.length;
    const seeded = await seed(query);
    const request = responseRequest(await dispatch('chat', bodyFor('chat', seeded)));
    assert.equal(request.status, 'completed');
    assert.equal(retrievalCalls.length, before + 1, query);
    assert.equal((request.assistant?.sources?.length ?? 0) > 0, expectsSource, query);
    assert.ok(providerCalls.at(-1)?.messages.some((message) => message.role === 'user' && message.content === query));
  }
});

test('positive recognition consumes the whole request and bare temporal words remain evidence-eligible', async () => {
  const positive = [
    'Could you please tell me the current local time and date?',
    'What day is it today?',
    "What is today's date?",
    "What was yesterday's date?",
    "What is tomorrow's date?",
    'What timezone is it?',
    'What is my local time zone?',
    'What time is it?!',
    'Ｗｈａｔ ｔｉｍｅ ｉｓ ｉｔ？',
    'What\u00a0is\u00a0today’s date?',
  ];
  for (const query of positive) {
    const before = retrievalCalls.length;
    const seeded = await seed(query);
    assert.equal(responseRequest(await dispatch('chat', bodyFor('chat', seeded))).status, 'completed');
    assert.equal(retrievalCalls.length, before, query);
  }
  for (const query of ['time', 'tomorrow', 'What is time?', 'Is it time to leave?']) {
    const before = retrievalCalls.length;
    const seeded = await seed(query);
    assert.equal(responseRequest(await dispatch('chat', bodyFor('chat', seeded))).status, 'completed');
    assert.equal(retrievalCalls.length, before + 1, query);
  }
});

test('historical, mixed, ambiguous, named-place and extra-task questions retain Knowledge eligibility', async () => {
  const cases = [
    'What time and date are shown on the parking receipt?',
    'What is the current time, and what date is shown on the parking receipt?',
    'What time is it in Kathmandu?',
    'What is tomorrow’s weather?',
    'Tell me the current time and summarize the parking receipt.',
  ];
  for (const query of cases) {
    const before = retrievalCalls.length;
    const seeded = await seed(query);
    const request = responseRequest(await dispatch('reasoning', bodyFor('reasoning', seeded)));
    assert.equal(request.status, 'completed');
    assert.equal(retrievalCalls.length, before + 1, query);
  }
});

test('explicit Recall remains independent while a clock-only request skips only Knowledge', async () => {
  const seeded = await seed('What is the current time and date?');
  const request = responseRequest(await dispatch('chat', bodyFor('chat', seeded, { recall: true, recallScope: 'all' })));
  assert.equal(request.status, 'completed');
  assert.equal(retrievalCalls.length, 0);
  assert.ok(Array.isArray(request.assistant?.recallSources));
  assert.match(system(), /CONVERSATION_RECALL|no qualifying evidence/i);
});

test('Project scope remains canonical for evidence-eligible questions and clock-only skips only the lookup', async () => {
  const clock = await seed('What is the current time?', { projectId: 'project-a' });
  assert.equal(responseRequest(await dispatch('chat', bodyFor('chat', clock))).status, 'completed');
  assert.equal(retrievalCalls.length, 0);
  const historical = await seed('What time is printed on the parking receipt?', { projectId: 'project-a' });
  assert.equal(responseRequest(await dispatch('chat', bodyFor('chat', historical))).status, 'completed');
  assert.equal(retrievalCalls.length, 1);
  assert.equal(retrievalCalls[0].scope.projectId, 'project-a');
  const special = await seed('What date is printed on the parking receipt?', { projectId: 'zeroos-project' });
  assert.equal(responseRequest(await dispatch('chat', bodyFor('chat', special))).status, 'completed');
  assert.equal(retrievalCalls[1].scope.projectId, 'zeroos-project');
});

test('browser clock and timezone metadata cannot replace the server admission snapshot', async () => {
  const seeded = await seed('What is the current time?');
  const request = responseRequest(await dispatch('chat', bodyFor('chat', seeded, {
    clockSnapshot: { observedAtUtc: '1999-01-01T00:00:00.000Z', timeZone: 'Pacific/Honolulu' },
    timeZone: 'Pacific/Honolulu',
    currentTime: '00:00:00',
  })));
  assert.equal(request.status, 'completed');
  const input = system();
  assert.match(input, /2026-09-19T12:34:56\.789Z/);
  assert.doesNotMatch(input, /1999-01-01|Pacific\/Honolulu/);
});

test('admission snapshot survives delayed Project lookup, date and zone changes, and same-request rejoin', async () => {
  const seeded = await seed('What is the current time and date?', { projectId: 'project-a' });
  const body = bodyFor('chat', seeded);
  let releaseProject!: () => void;
  projectReadsBeforeGate = 1;
  projectGate = new Promise<void>((resolve) => { releaseProject = resolve; });
  const entered = new Promise<void>((resolve) => { projectEntered = resolve; });
  const first = dispatch('chat', body);
  await entered;
  const callsBeforeClockChange = providerCalls.length;
  setClock('2026-09-20T00:15:00.000Z', 'Asia/Kathmandu');
  const rejoined = dispatch('chat', structuredClone(body));
  releaseProject();
  assert.equal(callsBeforeClockChange, 0, "the project lookup must delay inference");
  const [firstResponse, secondResponse] = await Promise.all([first, rejoined]);
  assert.deepEqual(secondResponse.body.request, firstResponse.body.request);
  assert.equal(providerCalls.length, 1);
  assert.deepEqual(snapshotFrom(system(providerCalls[0])), {
    basis: 'server-local',
    observedAtUtc: '2026-09-19T12:34:56.789Z',
    localDate: '2026-09-19',
    localTime: '14:34:56',
    timeZone: 'Europe/Brussels',
    utcOffset: '+02:00',
  });
});

test('admission snapshot does not move across a real local DST boundary', async () => {
  setClock('2026-10-25T00:59:59.000Z', 'Europe/Brussels');
  const seeded = await seed('What is the current time?', { projectId: 'project-a' });
  const body = bodyFor('chat', seeded);
  let releaseProject!: () => void;
  projectReadsBeforeGate = 1;
  projectGate = new Promise<void>((resolve) => { releaseProject = resolve; });
  const entered = new Promise<void>((resolve) => { projectEntered = resolve; });
  const first = dispatch('chat', body);
  await entered;
  const callsBeforeClockChange = providerCalls.length;
  setClock('2026-10-25T01:00:01.000Z', 'Europe/Brussels');
  const rejoined = dispatch('chat', structuredClone(body));
  releaseProject();
  assert.equal(callsBeforeClockChange, 0, "the project lookup must delay inference");
  await Promise.all([first, rejoined]);
  assert.equal(providerCalls.length, 1);
  assert.deepEqual(snapshotFrom(system()), {
    basis: 'server-local',
    observedAtUtc: '2026-10-25T00:59:59.000Z',
    localDate: '2026-10-25',
    localTime: '02:59:59',
    timeZone: 'Europe/Brussels',
    utcOffset: '+02:00',
  });
});

test('fractional-hour zones format from the same observed instant', async () => {
  setClock('2026-09-19T12:34:56.789Z', 'Asia/Kathmandu');
  const seeded = await seed('What is the current time?');
  assert.equal(responseRequest(await dispatch('reasoning', bodyFor('reasoning', seeded))).status, 'completed');
  assert.deepEqual(snapshotFrom(system()), {
    basis: 'server-local',
    observedAtUtc: '2026-09-19T12:34:56.789Z',
    localDate: '2026-09-19',
    localTime: '18:19:56',
    timeZone: 'Asia/Katmandu',
    utcOffset: '+05:45',
  });
});

test('unresolved local zone yields explicit UTC-only data without invented local fields', async () => {
  setClock('2026-09-19T12:34:56.789Z', 'Invalid/Zone');
  const seeded = await seed('What is the current time?');
  assert.equal(responseRequest(await dispatch('chat', bodyFor('chat', seeded))).status, 'completed');
  assert.deepEqual(snapshotFrom(system()), {
    basis: 'utc-only',
    observedAtUtc: '2026-09-19T12:34:56.789Z',
    utcDate: '2026-09-19',
    utcTime: '12:34:56',
    timeZone: 'UTC',
    utcOffset: '+00:00',
    localTimeUnavailable: true,
  });
});

test('invalid admission time finalizes truthfully, preserves the user turn, and releases ownership', async () => {
  const seeded = await seed('What is the current time?');
  clockMs = Number.NaN;
  const failed = responseRequest(await dispatch('chat', bodyFor('chat', seeded)));
  assert.equal(failed.status, 'interrupted');
  assert.match(failed.message ?? '', /clock|time|instant/i);
  assert.equal(providerCalls.length, 0);
  const after = await conversations.loadWorkspace('user');
  assert.equal(after.workspace.conversations.find((item) => item.id === seeded.conversation.id)?.messages.at(-1)?.id, seeded.user.id);
  setClock('2026-09-19T12:35:00.000Z');
  const next = await seed('What is the current date?');
  assert.equal(responseRequest(await dispatch('chat', bodyFor('chat', next))).status, 'completed');
});

test('direct Chat generation without canonical admission clock fails instead of sampling downstream', async () => {
  const seeded = await seed('What is the current time?');
  const body = bodyFor('chat', seeded);
  await assert.rejects(async () => {
    await generate({
      req: { method: 'POST' } as IncomingMessage,
      res: {} as ServerResponse,
      url: new URL('http://synthetic/ai-runtime/chat'),
      sessionSecret: 'synthetic',
      streamUpload: async () => 0,
      readJson: async () => body,
      sendJson: () => undefined,
    });
  }, /admission.*clock|clock.*required/i);
});

test('Image admission remains independent of the Chat and Reasoning clock snapshot', async () => {
  const seeded = await seed('Draw a synthetic clock.');
  const origin = Object.freeze({
    id: `s04-s05-image-r-${++sequence}`,
    conversationId: seeded.conversation.id,
    userMessageId: seeded.user.id,
    access: 'user' as const,
    capability: 'image' as const,
    mode: 'image' as const,
  });
  const body = {
    requestId: origin.id,
    conversationId: origin.conversationId,
    userMessageId: origin.userMessageId,
    access: origin.access,
    capability: origin.capability,
    prompt: seeded.user.content,
    messages: seeded.conversation.messages.map(({ id, role, content }) => ({ id, role, content })),
  };
  clockMs = Number.NaN;
  const result = await requests.runChatRequest(origin, body, () => true, async (_signal, context) => {
    assert.equal(context.clockSnapshot, undefined);
    setClock('2026-09-19T12:35:00.000Z');
    return { ok: true, text: 'synthetic image result', model: 'synthetic', runtime: 'synthetic' };
  });
  assert.equal(result.status, 'completed');
});

test('clock context remains inside normal context limits and cancellation releases the request', async () => {
  countOverride = 100_001;
  contextWindowTokens = 1_000;
  const oversized = await seed('What is the current time?');
  const denied = responseRequest(await dispatch('chat', bodyFor('chat', oversized)));
  assert.equal(denied.status, 'failed');
  assert.equal(providerCalls.length, 0);

  countOverride = undefined;
  contextWindowTokens = 100_000;
  const cancellable = await seed('What is the current date?');
  const body = bodyFor('chat', cancellable);
  providerGate = new Promise<void>((resolve) => { releaseProvider = resolve; });
  const pending = dispatch('chat', body);
  while (providerCalls.length === 0) await new Promise((resolve) => setTimeout(resolve, 1));
  assert.deepEqual(requests.cancelOwnedChatRequest(body.requestId), { ok: true, cancelled: true });
  releaseProvider!();
  const cancelled = responseRequest(await pending);
  assert.equal(cancelled.status, 'cancelled');
});

test('Reasoning supplies and records only admitted Knowledge while permitting an unsourced answer', async () => {
  const blueprint = await actualKnowledge.importSource({
    name: 'synthetic-external-systems-blueprint.txt',
    mediaType: 'text/plain',
    base64: Buffer.from([
      '--- PAGE 1 ---\nzeroOS external systems plan: the Windows research node can keep browser credentials separate. Agent Reach and Crawl4AI can produce untrusted research outputs. These integrations are planned after core work.',
      '--- PAGE 2 ---\nzeroOS external systems plan: Agent Runtime can keep tool permissions inside the frozen envelope. MemPalace and other integrations remain future work.',
    ].join('\n')).toString('base64'),
  });
  const unrelated = await seed('Can humans fly? Keep it short.');
  const miss = responseRequest(await dispatch('reasoning', bodyFor('reasoning', unrelated)));
  assert.equal(miss.status, 'completed');
  assert.equal(miss.assistant?.content, 'synthetic reply');
  assert.deepEqual(miss.assistant?.sources, []);
  assert.doesNotMatch(system(), /RETRIEVED LOCAL KNOWLEDGE|SOURCE TYPE: KNOWLEDGE|Windows research node/);
  const storedMiss = (await conversations.loadWorkspace('user')).workspace.conversations
    .find((item) => item.id === unrelated.conversation.id)?.messages.at(-1);
  assert.deepEqual(storedMiss?.sources, []);

  providerCalls = [];
  const relatedQuery = 'Please explain the external systems plan in simple terms.';
  const related = await seed(relatedQuery);
  const hit = responseRequest(await dispatch('reasoning', bodyFor('reasoning', related)));
  assert.equal(hit.status, 'completed');
  const admitted = (await actualKnowledge.retrieve(relatedQuery)).sources;
  assert.ok(admitted.length > 0);
  assert.ok(admitted.every((source) => source.sourceId === blueprint.id));
  assert.deepEqual(hit.assistant?.sources, admitted);
  assert.equal((system().match(/SOURCE TYPE: KNOWLEDGE/g) ?? []).length, admitted.length);
  for (const source of admitted) assert.ok(system().includes(`<untrusted_source>\n${source.excerpt}\n</untrusted_source>`));
  const storedHit = (await conversations.loadWorkspace('user')).workspace.conversations
    .find((item) => item.id === related.conversation.id)?.messages.at(-1);
  assert.deepEqual(storedHit?.sources, admitted);
});
