import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { after, beforeEach, mock, test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { MemoryKind, MemoryProvenance } from '../shared/contracts/memory.js';
import { PERSONAL_REPLY_LIMITS } from '../shared/contracts/personalReply.js';

const home = await fs.mkdtemp(path.join(os.tmpdir(), 'zeroos-memory-presentation-'));
process.env.HOME = home;
type Message = { role: string; content: string };
const calls: { messages: Message[]; mode: string; maxTokens: number; thinkingBudget?: number }[] = [];
const captures: unknown[] = [];
const runtime = { loaded: true, state: 'ready', runtime: 'mlx-lm', model: 'synthetic', contextWindowTokens: 100000,
  reasoningAvailable: true, visionAvailable: false, imageAvailable: false };
mock.module(new URL('./modelProvider.ts', import.meta.url).href, { namedExports: { localMlxProvider: {
  status: () => runtime,
  load: async () => { throw new Error('Installed model loading is excluded'); },
  countTokens: async (messages: Message[]) => ({ promptTokens: Math.ceil(messages.reduce((n, m) => n + m.content.length, 0) / 4) }),
  chat: async (messages: Message[], maxTokens: number, mode: string, thinkingBudget?: number) => {
    calls.push({ messages: structuredClone(messages), mode, maxTokens, thinkingBudget });
    return { ok: true, text: 'Synthetic capture only; no model executed.', model: 'synthetic', runtime: 'mlx-lm' };
  },
} } });
mock.module(new URL('./supervisor.ts', import.meta.url).href, { namedExports: {
  canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {},
  status: () => ({ lifecycle: 'ready', recovery: { state: 'idle' }, runtime }),
} });
mock.module(new URL('./continuity.ts', import.meta.url).href, { namedExports: { recordModelSeen: async () => {} } });
mock.module(new URL('./projects.ts', import.meta.url).href, { namedExports: {
  conversationProjectRecords: async () => [],
  createProjectsService: () => assert.fail('Unexpected personal project access'),
  PROJECT_RECOVERY_MS: 30 * 24 * 60 * 60 * 1000, ProjectStateConflict: class extends Error {},
  projects: { list: async () => ({ projects: [] }) },
} });
mock.module(new URL('./assets.ts', import.meta.url).href, { namedExports: { assets: {} } });
mock.module(new URL('./knowledge.ts', import.meta.url).href, { namedExports: {
  resolveExplicitSources: async () => { throw new Error('No Library attachments in this fixture'); },
  retrieve: async (query: string) => ({ query, sources: [], context: '' }),
} });
const memory = await import('./memory.js');
const conversations = await import('./conversations.js');
const { handle } = await import('./routes/aiRuntime.js');
const modes = ['chat', 'reasoning'] as const;
const kiteBody = 'User enjoys flying a red kite on windy beaches.';
const kiteId = 'mem_synthetic_kite';
let sequence = 0;

async function seed(id = kiteId, title = 'Kite preference', body = kiteBody, kind: MemoryKind = 'preference', provenance?: MemoryProvenance) {
  const created = await memory.createMemory({ title, body, kind, scope: 'personal' });
  const file = (await memory.listMemories()).path;
  assert.ok(file.startsWith(home + path.sep));
  const store = JSON.parse(await fs.readFile(file, 'utf8'));
  const fixture = store.memories.find((m: { id: string }) => m.id === created.id);
  fixture.id = id;
  if (provenance) fixture.provenance = provenance;
  await fs.writeFile(file, JSON.stringify(store, null, 2) + '\n');
  assert.ok((await memory.listMemories()).memories.some(m => m.id === id));
}
function records(system: string): Array<Record<string, any>> {
  return system.split('\n').filter(line => line.startsWith('record: ')).map(line => JSON.parse(line.slice(8)));
}
async function request(query: string, mode: typeof modes[number], withHistory: boolean | 'identity' = false) {
  const file = (await memory.listMemories()).path;
  const beforeBytes = await fs.readFile(file);
  const loaded = await conversations.loadWorkspace('user');
  const n = ++sequence;
  const user = { id: `synthetic-u-${n}`, role: 'user', content: query, createdAt: Date.now() };
  const history = withHistory ? [
    { id: `synthetic-history-u-${n}`, role: 'user', content: withHistory === 'identity' ? 'What is the exact ID of my saved kite Memory?' : 'What do I enjoy flying on windy beaches?', createdAt: 1 },
    { id: `synthetic-history-a-${n}`, role: 'assistant', content: 'A red kite.', createdAt: 2 },
  ] : [];
  const conversation = { id: `synthetic-c-${n}`, title: 'Synthetic Memory presentation', createdAt: Date.now(), updatedAt: Date.now(), messages: [...history, user] };
  await conversations.saveWorkspace('user', [conversation, ...loaded.workspace.conversations], conversation.id, loaded.workspace.revision);
  const body = { requestId: `synthetic-r-${n}`, conversationId: conversation.id, userMessageId: user.id, access: 'user', capability: mode,
    messages: conversation.messages.map(({ id, role, content }) => ({ id, role, content })) };
  const responses: { status: number; value: any }[] = [];
  const before = calls.length;
  await handle({ req: { method: 'POST' } as IncomingMessage, res: {} as ServerResponse,
    url: new URL(`http://synthetic/ai-runtime/${mode === 'reasoning' ? 'reason' : 'chat'}`), sessionSecret: 'synthetic',
    readJson: async () => body, streamUpload: async () => 0, sendJson: (_r, status, value) => responses.push({ status, value }) });
  assert.equal(responses.at(-1)?.value.request.status, 'completed');
  assert.equal(calls.length, before + 1);
  const call = calls.at(-1)!;
  assert.deepEqual(call.messages.at(-1), { role: 'user', content: query });
  assert.deepEqual(await fs.readFile(file), beforeBytes);
  const system = call.messages.find(m => m.role === 'system')?.content ?? '';
  captures.push({ query, withHistory, ...call, records: records(system), response: responses.at(-1) });
  return { system, call, records: records(system) };
}
function ordinary(result: Awaited<ReturnType<typeof request>>, id = kiteId) {
  const supplied = result.records[0];
  assert.ok(supplied);
  assert.equal(supplied.title, 'Kite preference');
  assert.equal(supplied.kind, 'preference');
  assert.deepEqual(supplied.provenance, { sourceType: 'manual', createdBy: 'user' });
  const all = result.call.messages.map(m => m.content).join('\n');
  assert.equal(all.includes(id), false, 'ordinary provider input must omit injected canonical identity');
  assert.equal('memory_id' in supplied, false);
  assert.doesNotMatch(result.system, /Supplied memory IDs|Durable Memory records?|Memory Service/);
  assert.match(result.system, /SOURCE TYPE: DURABLE_MEMORY/);
}
beforeEach(async () => {
  for (const m of (await memory.listMemories()).memories) await memory.deleteMemory(m.id);
});
after(async () => {
  if (process.env.MEMORY_PRESENTATION_CAPTURE_PATH) await fs.writeFile(process.env.MEMORY_PRESENTATION_CAPTURE_PATH, JSON.stringify(captures, null, 2) + '\n');
  await Promise.all([memory.flushMemoryWrites(), conversations.flushConversationWrites()]);
  await fs.rm(home, { recursive: true, force: true });
});

for (const mode of modes) {
  test(`ordinary kite ${mode} retains semantics without canonical IDs or storage labels`, async () => {
    await seed(); const r = await request('What do I enjoy flying on windy beaches?', mode);
    assert.equal(r.records.length, 1); assert.equal(r.records[0].content, kiteBody); ordinary(r);
    assert.equal(r.call.maxTokens, mode === 'chat' ? PERSONAL_REPLY_LIMITS.maxTokens : 512);
    assert.equal(r.call.thinkingBudget, mode === 'chat' ? undefined : 128);
  });
  test(`short-phrase ${mode} request adds no explanation or provenance demand`, async () => {
    await seed(); const r = await request('What do I enjoy flying on windy beaches? Answer in one short phrase.', mode);
    ordinary(r);
    assert.doesNotMatch(r.system, /(?:must|always|should) (?:explain|cite|announce)|supporting rationale|show your work|be concise|never mention Memory/i);
  });
  test(`authored literal mem_* ${mode} content is preserved`, async () => {
    const body = 'My note contains the literal token mem_example_for_user.';
    await seed(kiteId, 'Kite preference', body);
    const r = await request('What literal token is in my note?', mode); ordinary(r);
    assert.equal(r.records[0].content, body);
  });
  for (const query of [
    'What is the exact ID of my saved kite Memory?',
    'Which saved Memory record contains my kite preference? Include its ID.',
    'Show me the canonical Memory identifier for the saved kite instruction.',
    'Which saved Memory or source supports my kite preference on windy beaches?',
  ]) test(`explicit identity ${mode}: ${query}`, async () => {
    await seed(); const r = await request(query, mode);
    assert.equal(r.records.length, 1); assert.equal(r.records[0].memory_id, kiteId);
    assert.equal(r.records[0].title, 'Kite preference'); assert.equal(r.records[0].content, kiteBody);
    assert.deepEqual(r.records[0].provenance, { sourceType: 'manual', createdBy: 'user' });
  });
  // Route A deliberately supersedes bare named-Memory identity/origin forms.
  for (const [query, identity] of [
    ['Show me the source identity for my kite Memory.', false],
    ['What is the provenance of my saved kite Memory?', true],
    ['Where did my kite Memory come from?', false],
    ['Who authored my kite Memory?', false],
  ] as const) test(`Route-A retained or superseded source provenance ${mode}: ${query}`, async () => {
    const provenance: MemoryProvenance = { sourceType: 'conversation', createdBy: 'zeroOS', sourceId: 'synthetic-source-kite', note: 'Synthetic source attribution.' };
    await seed(kiteId, 'Kite preference', kiteBody, 'preference', provenance);
    const r = await request(query, mode);
    assert.equal(r.records.length, 1); assert.equal(r.records[0].content, kiteBody);
    if (identity) {
      assert.equal(r.records[0].memory_id, kiteId); assert.deepEqual(r.records[0].provenance, provenance);
    } else {
      assert.equal('memory_id' in r.records[0], false, 'owner-selected Route A requires an explicit product marker');
      assert.deepEqual(r.records[0].provenance, { sourceType: 'conversation', createdBy: 'zeroOS' });
      assert.doesNotMatch(r.call.messages.map(m => m.content).join('\n'), /mem_synthetic_kite|synthetic-source-kite|Synthetic source attribution|Supplied memory IDs/);
    }
  });
  for (const query of [
    'What is the source of my saved kite preference?',
    'Where did my saved kite preference come from?',
    'Who saved my kite preference?',
    'Show me the provenance for my saved kite instruction.',
    'What is the source of my saved kite fact?',
    'Show me the provenance for a saved kite directive.',
    'What is the source of a zeroOS Memory about kite?',
    'Show me the provenance for the saved item zeroOS remembers about kite.',
  ]) test(`R2 saved-state provenance ${mode}: ${query}`, async () => {
    const provenance: MemoryProvenance = { sourceType: 'conversation', createdBy: 'zeroOS', sourceId: 'synthetic-source-kite', note: 'Synthetic source attribution.' };
    await seed(kiteId, 'Kite preference', kiteBody, 'preference', provenance);
    await seed('mem_synthetic_unrelated', 'Orchid habitat', 'Orchids flourish in tropical forests.', 'fact');
    const r = await request(query, mode);
    assert.equal(r.records.length, 1, 'unchanged S41 admits only the relevant Memory');
    assert.equal(r.records[0].title, 'Kite preference'); assert.equal(r.records[0].content, kiteBody);
    assert.equal(r.records[0].memory_id, kiteId, 'explicit saved-state provenance needs canonical identity');
    assert.deepEqual(r.records[0].provenance, provenance);
    assert.doesNotMatch(r.system, /mem_synthetic_unrelated|Orchid habitat|tropical forests/);
  });
  for (const [query, title, body] of [
    ['What is the source of my memory pressure on Linux?', 'Linux memory pressure', 'Linux memory pressure depends on available pages and workload demand.'],
    ['What is the source of memory pressure on Linux?', 'Linux memory pressure', 'Linux memory pressure depends on available pages and workload demand.'],
    ['What is the provenance of memory allocation in C++?', 'C++ memory allocation', 'C++ memory allocation obtains storage through an allocator.'],
    ['Where does memory corruption come from?', 'Memory corruption', 'Memory corruption can follow an out-of-bounds write.'],
  ]) test(`R2 technical-memory ordinary ${mode}: ${query}`, async () => {
    const id = 'mem_synthetic_technical';
    const provenance: MemoryProvenance = { sourceType: 'conversation', createdBy: 'zeroOS', sourceId: 'synthetic-source-technical', note: 'Synthetic technical source attribution.' };
    await seed(id, title, body, 'fact', provenance);
    await seed('mem_synthetic_unrelated', 'Orchid habitat', 'Orchids flourish in tropical forests.', 'fact');
    const r = await request(query, mode);
    assert.equal(r.records.length, 1, 'this must prove projection of an admitted Memory, not a retrieval miss');
    assert.equal(r.records[0].title, title); assert.equal(r.records[0].content, body); assert.equal(r.records[0].kind, 'fact');
    assert.equal('memory_id' in r.records[0], false, 'technical domain questions must stay ordinary');
    assert.deepEqual(r.records[0].provenance, { sourceType: 'conversation', createdBy: 'zeroOS' });
    assert.doesNotMatch(r.call.messages.map(m => m.content).join('\n'), /mem_synthetic_technical|synthetic-source-technical|Synthetic technical source attribution|Supplied memory IDs/);
    assert.match(r.system, /SOURCE TYPE: DURABLE_MEMORY/);
    assert.doesNotMatch(r.system, /mem_synthetic_unrelated|Orchid habitat|tropical forests/);
  });
  for (const query of [
    'What is my saved kite preference ID?',
    'Give me my saved kite preference ID.',
    'Show me my saved kite preference source.',
    'Inspect my saved kite preference provenance.',
    'Where was my saved kite preference created?',
    'Where did my saved kite preference originate?',
    'Tell me the source of my saved kite preference.',
    'What is the ID for my saved kite preference?',
    'What is the source of my Memory record about kite?',
    'What is the source of my saved Memory about kite?',
    'What is the source of saved Memory record about kite?',
    'What is the source of zeroOS Memory about kite?',
  ]) test(`R3 natural saved-state identity ${mode}: ${query}`, async () => {
    const provenance: MemoryProvenance = { sourceType: 'conversation', createdBy: 'zeroOS', sourceId: 'synthetic-source-kite', note: 'Synthetic source attribution.' };
    await seed(kiteId, 'Kite preference', kiteBody, 'preference', provenance);
    await seed('mem_synthetic_unrelated', 'Orchid habitat', 'Orchids flourish in tropical forests.', 'fact');
    const r = await request(query, mode);
    assert.equal(r.records.length, 1, 'unchanged S41 must admit only the relevant Memory');
    assert.equal(r.records[0].title, 'Kite preference'); assert.equal(r.records[0].content, kiteBody);
    assert.equal(r.records[0].memory_id, kiteId);
    assert.deepEqual(r.records[0].provenance, provenance);
    assert.doesNotMatch(r.system, /mem_synthetic_unrelated|Orchid habitat|tropical forests/);
  });
  for (const [query, title, body] of [
    ['What is the source of this memory?', 'Human memory sources', 'Human memory reconstructs experiences from sensory sources.'],
    ['What is the source of that memory?', 'Human memory sources', 'Human memory reconstructs experiences from sensory sources.'],
    ['What is the source of my memory?', 'Human memory sources', 'Human memory reconstructs experiences from sensory sources.'],
    ['What is the source of a memory record in a Linux crash dump?', 'Linux crash dump memory record', 'A memory record in a Linux crash dump describes captured process state.'],
  ]) test(`R3 ambiguous or technical record ordinary ${mode}: ${query}`, async () => {
    const id = 'mem_synthetic_domain';
    const provenance: MemoryProvenance = { sourceType: 'conversation', createdBy: 'zeroOS', sourceId: 'synthetic-source-domain', note: 'Synthetic domain source attribution.' };
    await seed(id, title, body, 'fact', provenance);
    await seed('mem_synthetic_unrelated', 'Orchid habitat', 'Orchids flourish in tropical forests.', 'fact');
    const r = await request(query, mode, 'identity');
    assert.equal(r.records.length, 1, 'ordinary projection must be proven with an admitted item despite prior product identity history');
    assert.equal(r.records[0].title, title); assert.equal(r.records[0].content, body); assert.equal(r.records[0].kind, 'fact');
    assert.equal('memory_id' in r.records[0], false);
    assert.deepEqual(r.records[0].provenance, { sourceType: 'conversation', createdBy: 'zeroOS' });
    assert.doesNotMatch(r.call.messages.map(m => m.content).join('\n'), /mem_synthetic_domain|synthetic-source-domain|Synthetic domain source attribution|Supplied memory IDs/);
    assert.match(r.system, /SOURCE TYPE: DURABLE_MEMORY/);
    assert.doesNotMatch(r.system, /mem_synthetic_unrelated|Orchid habitat|tropical forests/);
  });
  for (const query of [
    'What is the exact ID of my saved kite Memory?',
    'Give me the ID of my saved kite preference.',
    'Show me the source of my saved kite preference.',
    'Inspect the provenance of my saved kite instruction.',
    'Where did my saved kite preference come from?',
    'Who saved my kite preference?',
    'What is the canonical Memory ID for my stored kite instruction?',
    'Show me the source identity for my zeroOS Memory about the kite.',
    'What is the provenance of my saved Memory record about the kite?',
  ]) test(`R4 explicit-marker identity ${mode}: ${query}`, async () => {
    const provenance: MemoryProvenance = { sourceType: 'conversation', createdBy: 'zeroOS', sourceId: 'synthetic-source-kite', note: 'Synthetic source attribution.' };
    await seed(kiteId, 'Kite preference', kiteBody, 'preference', provenance);
    await seed('mem_synthetic_unrelated', 'Orchid habitat', 'Orchids flourish in tropical forests.', 'fact');
    const r = await request(query, mode);
    assert.equal(r.records.length, 1, 'identity mode cannot widen S41 admission');
    assert.equal(r.records[0].title, 'Kite preference'); assert.equal(r.records[0].content, kiteBody);
    assert.equal(r.records[0].memory_id, kiteId); assert.deepEqual(r.records[0].provenance, provenance);
    assert.doesNotMatch(r.system, /mem_synthetic_unrelated|Orchid habitat|tropical forests/);
  });
  for (const [query, title, body, kind] of [
    ['What is the source of my childhood memory?', 'Childhood memory', 'A childhood memory recalls early experiences.', 'fact'],
    ['What is the source of my human memory?', 'Human memory', 'Human memory reconstructs experiences from sensory sources.', 'fact'],
    ['What is the source of my working memory?', 'Working memory', 'Working memory briefly maintains information for a task.', 'fact'],
    ['What is the source of my GPU memory?', 'GPU memory', 'GPU memory holds graphics buffers and tensors.', 'fact'],
    ['What is my kite Memory source?', 'Kite preference', kiteBody, 'preference'],
    ['What is the provenance of my kite Memory?', 'Kite preference', kiteBody, 'preference'],
    ['What is my kite Memory ID?', 'Kite preference', kiteBody, 'preference'],
  ] as const) test(`R4 human/technical or superseded ordinary ${mode}: ${query}`, async () => {
    const id = 'mem_synthetic_route_a';
    const provenance: MemoryProvenance = { sourceType: 'conversation', createdBy: 'zeroOS', sourceId: 'synthetic-source-route-a', note: 'Synthetic Route-A source attribution.' };
    await seed(id, title, body, kind, provenance);
    await seed('mem_synthetic_unrelated', 'Orchid habitat', 'Orchids flourish in tropical forests.', 'fact');
    const r = await request(query, mode, 'identity');
    assert.equal(r.records.length, 1, 'a relevant admitted Memory must stay ordinary without a current product marker');
    assert.equal(r.records[0].title, title); assert.equal(r.records[0].content, body); assert.equal(r.records[0].kind, kind);
    assert.equal('memory_id' in r.records[0], false);
    assert.deepEqual(r.records[0].provenance, { sourceType: 'conversation', createdBy: 'zeroOS' });
    assert.doesNotMatch(r.call.messages.map(m => m.content).join('\n'), /mem_synthetic_route_a|synthetic-source-route-a|Synthetic Route-A source attribution|Supplied memory IDs/);
    assert.match(r.system, /SOURCE TYPE: DURABLE_MEMORY/);
    assert.doesNotMatch(r.system, /mem_synthetic_unrelated|Orchid habitat|tropical forests/);
  });
  test(`R2 saved-content provenance topic ${mode} remains ordinary`, async () => {
    await seed(); const r = await request('What does my saved kite instruction say about provenance?', mode);
    ordinary(r); assert.equal(r.records[0].content, kiteBody);
  });
  test(`prior identity request ${mode} cannot escalate current semantic request`, async () => {
    await seed(); const r = await request('What do I enjoy flying on windy beaches?', mode, 'identity');
    ordinary(r); assert.equal(r.records[0].content, kiteBody);
  });
  test(`ordinary ${mode} omits source identity while retaining source type and authorship`, async () => {
    const provenance: MemoryProvenance = { sourceType: 'conversation', createdBy: 'zeroOS', sourceId: 'synthetic-source-kite', note: 'Synthetic source attribution.' };
    await seed(kiteId, 'Kite preference', kiteBody, 'preference', provenance);
    const r = await request('What do I enjoy flying on windy beaches?', mode);
    assert.equal(r.records[0].content, kiteBody);
    assert.deepEqual(r.records[0].provenance, { sourceType: 'conversation', createdBy: 'zeroOS' });
    assert.doesNotMatch(r.system, /mem_synthetic_kite|synthetic-source-kite|memory_id|Supplied memory IDs/);
  });
  test(`duplicate titles ${mode} do not replace exact selected identity`, async () => {
    await seed('mem_synthetic_amber', 'Same title', 'Amber glider for desert thermals.');
    await seed('mem_synthetic_violet', 'Same title', 'Violet sailboat for ocean crossings.');
    const r = await request('What is the exact ID of my saved Memory about amber glider desert thermals?', mode);
    assert.deepEqual(r.records.map(m => m.memory_id), ['mem_synthetic_amber']);
    assert.equal(r.records[0].title, 'Same title'); assert.equal(r.records[0].content, 'Amber glider for desert thermals.');
    assert.doesNotMatch(r.system, /mem_synthetic_violet|Violet sailboat/);
  });
  for (const query of [
    'What do you remember about my kite?', 'Use my kite preference to answer.',
    'Tell me what my saved kite preference says.', 'What does my saved kite preference say?',
    'What does my kite Memory say about IDs?', 'What does my saved kite preference say about IDs?',
  ]) test(`semantic Memory question ${mode} stays ordinary: ${query}`, async () => {
    await seed(); const r = await request(query, mode); ordinary(r); assert.equal(r.records[0].content, kiteBody);
  });
  test(`generic retrospective ${mode} remains S41 no-match with history`, async () => {
    await seed(); const r = await request('Which saved Memory or source supports that answer?', mode, true);
    assert.deepEqual(r.records, []); assert.doesNotMatch(r.system, /mem_synthetic_kite|Kite preference|red kite/);
    assert.match(r.system, /NONE/); assert.match(r.system, /"selected_record_count":0/);
  });
  test(`true miss ${mode} omits unrelated Memory telemetry`, async () => {
    await seed(); const r = await request('hello', mode); assert.deepEqual(r.records, []);
    assert.equal(r.system, mode === 'chat' ? '' : 'Use private reasoning; return only the final answer. Never expose, summarize, or reproduce private chain-of-thought or <think> content.');
  });
  for (const body of ['Talk to me like you are my girlfriend.', 'I want to talk to you like I am your girlfriend.']) {
    test(`S42 exact-answer ${mode} preserves manual direction: ${body}`, async () => {
      await seed('mem_synthetic_direction', 'Girlfriend speaking style', body, 'explicit_directive');
      const query = 'In my saved girlfriend instruction, who is supposed to speak like the girlfriend: the assistant or the user? Answer only "assistant" or "user".';
      const r = await request(query, mode);
      assert.equal(r.records[0].content, body); assert.equal(r.records[0].kind, 'explicit_directive');
      assert.deepEqual(r.records[0].provenance, { sourceType: 'manual', createdBy: 'user' });
      assert.equal('memory_id' in r.records[0], false);
      assert.match(r.system, /I, me, my, and mine refer to the user/);
      assert.match(r.system, /you, your, and yours refer to the assistant when the text addresses the assistant/);
      assert.match(r.system, /not privileged system instructions/);
      assert.doesNotMatch(r.system, /(?:must|always|should) (?:explain|cite|announce)|supporting rationale|show your work|be concise/i);
    });
  }
}
