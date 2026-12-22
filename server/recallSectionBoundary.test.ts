// Testuser t1091u/t1092u: in ZER0 only the zeroOS Chat section reads his chats; the ZER0 coding section keeps its
// own history. Recall (chat-time injection and the Recall routes) is enforced on the server, both ways.
// Real conversation store, real Recall index and real routes on a disposable HOME; the model is a stub.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { mock, test, after } from 'node:test';
const url = (relative: string) => new URL(relative, import.meta.url).href;
const home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'recall-section-')));
const previous = { home: process.env.HOME, model: process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR };
process.env.HOME = home; delete process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR;
const KNOW_SECRET = 'lanternknow'; // only in a (synthetic) Knowledge snippet
const MEM_SECRET = 'saffronmem';  // only in Testuser's durable Memory
let syntheticCompletion = "synthetic completion";
const calls: { messages: { role: string; content: string }[] }[] = [];
mock.module(url('./modelProvider.ts'), { namedExports: { localMlxProvider: {
  status: () => ({ loaded: true, state: 'ready', model: 'synthetic', runtime: 'mlx-lm', contextWindowTokens: 100000 }),
  load: async () => ({ loaded: true, state: 'ready', model: 'synthetic', runtime: 'mlx-lm', contextWindowTokens: 100000 }),
  countTokens: async (ms: { content: string }[]) => ({ promptTokens: Math.ceil(ms.reduce((s, m) => s + m.content.length, 0) / 100) }),
  vision: async (ms: {role:string;content:string}[]) => { calls.push({messages:structuredClone(ms)}); return {ok:true,text:'synthetic vision',model:'synthetic',runtime:'mlx-vlm'}; },
  chat: async (ms: { role: string; content: string }[]) => { await afterModel?.(); calls.push({ messages: structuredClone(ms) }); return { ok: true, text: syntheticCompletion, model: 'synthetic', runtime: 'mlx-lm' }; },
} } });
mock.module(url('./supervisor.ts'), { namedExports: { canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({ lifecycle: 'ready', recovery: { state: 'idle' }, runtime: { state: 'ready', loaded: true } }) } });
mock.module(url('./continuity.ts'), { namedExports: { recordModelSeen: async () => {} } });
mock.module(url('./knowledge.ts'), { namedExports: { resolveExplicitSources: async () => { throw new Error('Unexpected Library resolution'); }, retrieve: async (query: string) => ({ query, sources: [{ id: 'k1', title: 'synthetic' }], context: `SOURCE TYPE: KNOWLEDGE\nThe ${KNOW_SECRET} heliotrope spec.` }) } });
// Delegating Recall double: with `dropSearchFilter` the search ignores allowConversation, so only the
// fetch-time recheck in aiRuntime (recallExperienceRows/Workspaces) stands between sections and the model context.
const actualRecall = await import(url('./conversationRecall.ts') + '?actual');
let afterSearch:undefined|(()=>Promise<void>),afterModel:undefined|(()=>Promise<void>);
let dropSearchFilter = false; const droppedResults: { conversationId: string }[] = [];
mock.module(url('./conversationRecall.ts'), { namedExports: { ...actualRecall,
  search: (access: never, rows: never, query: never, options: Record<string, unknown>) =>
    actualRecall.search(access, rows, query, dropSearchFilter ? { ...options, allowConversation: undefined } as never : options as never)
      .then(async (r: { results: { conversationId: string }[] }) => { await afterSearch?.(); if (dropSearchFilter) droppedResults.push(...r.results); return r; }) } });
const conversations = await import(url('./conversations.ts'));
const recall = await import(url('./conversationRecall.ts'));
const { handle: ai } = await import(url('./routes/aiRuntime.ts'));
const { handle: route } = await import(url('./routes/conversations.ts'));
const { recallExperienceOf, recallExperienceGate, sectionAdmitsPersonalContext } = await import(url('./recallExperience.ts'));
const memory = await import(url('./memory.ts'));
after(async () => { await conversations.flushConversationWrites(); await recall.flushRecallWrites(); process.env.HOME = previous.home; if (previous.model !== undefined) process.env.ZEROOS_RECALL_EMBEDDING_MODEL_DIR = previous.model; await fs.rm(home, { recursive: true, force: true }); });

const CHAT_SECRET = 'marmalade';   // only in Testuser's zeroOS chat
const CODE_SECRET = 'quokkaparser'; // only in the ZER0 coding chat
let at = Date.parse('2026-10-01T10:00:00Z');
async function push(id: string, content: string) {
  const w = (await conversations.loadWorkspace('user')).workspace, rows = structuredClone(w.conversations);
  rows.find((c: { id: string }) => c.id === id)!.messages.push({ id: id + '-m' + (++at), role: 'user', content, createdAt: at });
  await conversations.saveWorkspace('user', rows, id, w.revision);
}
async function zeroosChat(id: string, content?: string) {
  const w = (await conversations.loadWorkspace('user')).workspace;
  await conversations.saveWorkspace('user', [...w.conversations, { id, title: id, createdAt: at, updatedAt: at, messages: [] }], id, w.revision);
  if (content) await push(id, content);return id;
}
async function codingChat(key: string, content?: string) {
  const w = (await conversations.loadWorkspace('user')).workspace;
  const { conversationId } = await conversations.createConversation({ version: 1, operationId: key, access: 'user', expectedRevision: w.revision, experience: 'zer0', projectId: null });
  if (content) await push(conversationId, content);return conversationId as string;
}
async function post(handler: typeof route, pathname: string, body: Record<string, unknown>) {
  const sent: { status: number; data: any }[] = [];
  await handler({ req: { method: 'POST' }, res: {}, url: new URL('http://synthetic' + pathname), sessionSecret: 'synthetic', streamUpload: async () => 0,
    readJson: async () => body, sendJson: (_r: unknown, status: number, data: unknown) => sent.push({ status, data }) } as never);
  return sent.at(-1)!;
}
let askN = 0;
async function ask(conversationId: string, content: string, extra: Record<string, unknown> = {}) {
  await push(conversationId, content);
  const row = (await conversations.loadWorkspace('user')).workspace.conversations.find((c: { id: string }) => c.id === conversationId)!;
  const mid = row.messages.at(-1)!.id, before = calls.length;
  const r = await post(ai, '/ai-runtime/chat', { requestId: 'section-r-' + (++askN), conversationId, userMessageId: mid, access: 'user', capability: 'chat', ...extra,
    messages: row.messages.map((m: { id: string; role: string; content: string }) => ({ id: m.id, role: m.role, content: m.content })) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const system = calls.length > before ? calls.at(-1)!.messages.filter(m => m.role === 'system').map(m => m.content).join('\n') : '';
  return { system, text: JSON.stringify(r.data), called: calls.length > before, user: calls.at(-1)?.messages.filter(m => m.role !== 'system').map(m => m.content) ?? [] };
}

let zeroosAsker = '', codingAsker = '', codingHistory = '', chatHistory = '';
test.before(async () => {
  chatHistory = await zeroosChat('testuser-chat', `Personal note: the ${CHAT_SECRET} heliotrope budget is private.`);
  codingHistory = await codingChat('coding-history', `Build note: the ${CODE_SECRET} heliotrope module uses a tokenizer.`);
  zeroosAsker = await zeroosChat('testuser-asker');
  codingAsker = await codingChat('coding-asker');
  await post(route, '/conversations/recall/rebuild', { access: 'user' });
  await memory.createMemory({ title: 'Heliotrope preference', body: `Testuser keeps the ${MEM_SECRET} heliotrope rule.`, kind: 'preference', scope: 'personal' });
  await memory.flushMemoryWrites();
});

test('section of a chat: ZER0 coding chats are zer0; zeroOS and untagged Legacy chats are zeroOS Chat', () => {
  const rows = [{ id: 'a', experience: 'zer0' as const }, { id: 'b', experience: 'zeroos' as const }, { id: 'c' }];
  assert.equal(recallExperienceOf(rows, 'a'), 'zer0');
  assert.equal(recallExperienceOf(rows, 'b'), 'zeroos');
  assert.equal(recallExperienceOf(rows, 'c'), 'zeroos');
  assert.equal(recallExperienceOf(rows, 'missing'), null, 'a missing asking chat is refused, never zeroOS');
  for (const forged of ['', 42, null, {}, ['a']]) assert.equal(recallExperienceOf(rows, forged), null, JSON.stringify(forged));
  assert.equal(recallExperienceOf(rows, undefined), 'zeroos', 'no asking chat at all is the zeroOS web app');
  assert.deepEqual(['a', 'b', 'c'].map(id => recallExperienceGate(null, [{ access: 'user', conversations: rows }])('user', id)), [false, false, false]);
  assert.equal(sectionAdmitsPersonalContext(null), false);
  const gate = recallExperienceGate('zer0', [{ access: 'user', conversations: rows }]);
  assert.deepEqual(['a', 'b', 'c', 'missing'].map(id => gate('user', id)), [true, false, false, false]);
  assert.equal(gate('admin', 'a'), false, 'a row is allowed only in the set that owns it');
  assert.deepEqual((['zer0', 'zeroos'] as const).map(sectionAdmitsPersonalContext), [false, true]);
});

test('ZER0 coding chats get no Memory or Knowledge, and their Recall returns only ZER0 coding chats (Owner t1095)', async () => {
  for (const extra of [{}, { recall: true, recallScope: 'all' }]) {
    const r = await ask(codingAsker, 'What did we decide about heliotrope?', extra);
    assert.ok(r.called, 'the coding reply reached the model ' + JSON.stringify(extra));
    assert.ok(r.user.length > 0 && r.user.every(c => c === 'What did we decide about heliotrope?' || c === 'synthetic completion'), 'the model saw only this coding chat\'s own messages: ' + JSON.stringify(r.user));
    for (const secret of [CHAT_SECRET, MEM_SECRET, KNOW_SECRET])
      assert.doesNotMatch(r.system + r.text, new RegExp(secret), `${secret} reached a ZER0 coding reply ${JSON.stringify(extra)}`);
    assert.doesNotMatch(r.system, /^record: |Active Memory items supplied|^SOURCE TYPE: KNOWLEDGE$/m, 'no Memory or Knowledge block in ZER0 coding');
    assert.match(r.system, new RegExp(CODE_SECRET), 'ZER0 coding Recall must still read ZER0 coding history');
    assert.doesNotMatch(r.text, new RegExp(chatHistory), 'zeroOS chat identity reached a ZER0 coding reply');
    const ids = (JSON.parse(r.text).request?.result?.recall ?? JSON.parse(r.text).recall)?.results?.map((x: { conversationId: string }) => x.conversationId);
    if (ids) assert.deepEqual([...new Set(ids)], [codingHistory], 'ZER0 Recall results are ZER0 coding chats only');
  }
});

test('zeroOS Chat still gets Memory, Knowledge and its own Recall', async () => {
  const r = await ask(zeroosAsker, 'What did we decide about heliotrope?');
  assert.match(r.system, new RegExp(MEM_SECRET), 'zeroOS Chat must still get durable Memory: ' + r.text.slice(0, 400));
  assert.match(r.system, new RegExp(KNOW_SECRET), 'zeroOS Chat must still get Knowledge');
  assert.match(r.system, new RegExp(CHAT_SECRET), 'zeroOS Chat must still get Recall of its own chats');
});

test('zeroOS Chat Recall never injects ZER0 coding history, and still recalls Testuser\'s chats', async () => {
  const r = await ask(zeroosAsker, 'What did we decide about heliotrope?');
  assert.doesNotMatch(r.system + r.text, new RegExp(CODE_SECRET), 'ZER0 coding text reached a zeroOS Chat reply');
  assert.doesNotMatch(r.text, new RegExp(codingHistory), 'ZER0 coding identity reached a zeroOS Chat reply');
  assert.match(r.system, new RegExp(CHAT_SECRET), 'zeroOS Chat Recall must still read zeroOS chats');
});

test('Recall search route keeps each section to its own chats (scope all and project-free)', async () => {
  for (const [body, secret, other] of [
    [{ access: 'user', query: 'heliotrope', scope: 'all' }, CHAT_SECRET, CODE_SECRET],
    [{ access: 'user', query: 'heliotrope', scope: 'all', conversationId: zeroosAsker }, CHAT_SECRET, CODE_SECRET],
    [{ access: 'user', query: 'heliotrope', scope: 'all', conversationId: codingAsker }, CODE_SECRET, CHAT_SECRET],
  ] as const) {
    const r = await post(route, '/conversations/recall/search', body);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const text = JSON.stringify(r.data.data.results);
    assert.doesNotMatch(text, new RegExp(other), JSON.stringify(body));
    assert.match(text, new RegExp(secret), JSON.stringify(body));
  }
});

test('Recall fetch route never returns a ZER0 coding passage', async () => {
  const row = (await conversations.loadWorkspace('user')).workspace.conversations.find((c: { id: string }) => c.id === codingHistory)!;
  const r = await post(route, '/conversations/recall/fetch', { access: 'user', conversationId: codingHistory, messageIds: row.messages.map((m: { id: string }) => m.id) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.data.passages, []);
  const chat = (await conversations.loadWorkspace('user')).workspace.conversations.find((c: { id: string }) => c.id === chatHistory)!;
  const ok = await post(route, '/conversations/recall/fetch', { access: 'user', conversationId: chatHistory, messageIds: chat.messages.map((m: { id: string }) => m.id) });
  assert.match(JSON.stringify(ok.data.data.passages), new RegExp(CHAT_SECRET));
});

test('the boundary narrows results only: the derived Recall index still holds both sections', async () => {
  const status = await recall.status('user');
  assert.ok(status.indexedConversations >= 2, JSON.stringify(status));
  await recall.flushRecallWrites();
  const index = JSON.stringify(recall.parseRecallIndex(JSON.parse(await fs.readFile(path.join(home, 'ZeroOS', 'conversations', 'recall-index-user.json'), 'utf8'))));
  assert.match(index, new RegExp(CHAT_SECRET)); assert.match(index, new RegExp(CODE_SECRET));
});

test('N1: Recall search refuses a missing, malformed or cross-set asking chat instead of defaulting to zeroOS', async () => {
  for (const conversationId of ['no-such-chat', '', 42, null])
    assert.equal((await post(route, '/conversations/recall/search', { access: 'user', query: 'heliotrope', scope: 'all', conversationId })).status, 400, JSON.stringify(conversationId));
  for (const id of [codingAsker, zeroosAsker]) // real chats, but asked from another access set
    assert.equal((await post(route, '/conversations/recall/search', { access: 'advanced', query: 'heliotrope', scope: 'all', conversationId: id })).status, 400, id);
});

test('a forged request "experience" is never trusted: the section comes only from the stored chat', async () => {
  for (const [conversationId, secret, other] of [[codingAsker, CODE_SECRET, CHAT_SECRET], [zeroosAsker, CHAT_SECRET, CODE_SECRET]] as const) {
    for (const experience of ['zeroos', 'zer0']) {
      const r = await post(route, '/conversations/recall/search', { access: 'user', query: 'heliotrope', scope: 'all', conversationId, experience });
      const text = JSON.stringify(r.data.data.results);
      assert.doesNotMatch(text, new RegExp(other), `${conversationId} forged ${experience}`); assert.match(text, new RegExp(secret));
    }
  }
  const coding = await ask(codingAsker, 'What did we decide about heliotrope?', { experience: 'zeroos', section: 'zeroos' });
  for (const secret of [CHAT_SECRET, MEM_SECRET, KNOW_SECRET]) assert.doesNotMatch(coding.system + coding.text, new RegExp(secret), 'forged zeroos on a ZER0 chat: ' + secret);
  const chat = await ask(zeroosAsker, 'What did we decide about heliotrope?', { experience: 'zer0', section: 'zer0' });
  assert.match(chat.system, new RegExp(MEM_SECRET)); assert.doesNotMatch(chat.system + chat.text, new RegExp(CODE_SECRET), 'forged zer0 on a zeroOS chat');
  // A save cannot relabel a stored chat or mint a ZER0 one.
  const w = (await conversations.loadWorkspace('user')).workspace;
  const relabel = w.conversations.map((c: { id: string; experience?: string }) => c.id === codingAsker ? { ...c, experience: 'zeroos' } : c);
  await assert.rejects(conversations.saveWorkspace('user', relabel, codingAsker, w.revision));
  await assert.rejects(conversations.saveWorkspace('user', [...w.conversations, { id: 'minted', title: 'x', createdAt: at, updatedAt: at, messages: [], experience: 'zer0' }], 'minted', w.revision));
  const after = (await conversations.loadWorkspace('user')).workspace.conversations;
  assert.equal(after.find((c: { id: string }) => c.id === codingAsker)?.experience, 'zer0'); assert.ok(!after.some((c: { id: string }) => c.id === 'minted'));
});

test('a chat turn for an unknown asking chat never reaches the model, so it gets no Memory, Knowledge or Recall', async () => {
  const before = calls.length;
  const r = await post(ai, '/ai-runtime/chat', { requestId: 'section-forged-1', conversationId: 'no-such-chat', userMessageId: 'u1', access: 'user', capability: 'chat',
    messages: [{ id: 'u1', role: 'user', content: 'What did we decide about heliotrope?' }] });
  assert.equal(calls.length, before, 'refused before the model: ' + JSON.stringify(r.data));
  assert.notEqual(r.data.request?.status, 'completed');
  const system = calls.length > before ? calls.at(-1)!.messages.filter(m => m.role === 'system').map(m => m.content).join('\n') : '';
  for (const secret of [CHAT_SECRET, CODE_SECRET, MEM_SECRET, KNOW_SECRET]) assert.doesNotMatch(system + JSON.stringify(r.data), new RegExp(secret), secret);
});

test('the fetch-time recheck alone still keeps sections apart (search-time filter dropped)', async (t) => {
  dropSearchFilter = true; t.after(() => { dropSearchFilter = false; });
  const coding = await ask(codingAsker, 'What did we decide about heliotrope?');
  assert.doesNotMatch(coding.system + coding.text, new RegExp(CHAT_SECRET), 'zeroOS chat passed the fetch-time recheck into ZER0 model context');
  assert.match(coding.system, new RegExp(CODE_SECRET));
  const chat = await ask(zeroosAsker, 'What did we decide about heliotrope?');
  assert.doesNotMatch(chat.system + chat.text, new RegExp(CODE_SECRET), 'ZER0 chat passed the fetch-time recheck into zeroOS model context');
  assert.match(chat.system, new RegExp(CHAT_SECRET));
  // Control: with the search-time filter dropped the search really does surface the other section.
  const surfaced = new Set(droppedResults.map(r => r.conversationId));
  assert.ok(surfaced.has(chatHistory) && surfaced.has(codingHistory), JSON.stringify([...surfaced]));
});

test('ordinary messages automatically retrieve bounded same-section history without explicit Recall wording',async()=>{
 const r=await ask(zeroosAsker,'heliotrope budget');assert.match(r.system,new RegExp(CHAT_SECRET));assert.doesNotMatch(r.system+r.text,new RegExp(CODE_SECRET));
});
test('a source deleted during inference cannot be published as reply evidence or answer text',async t=>{
 const history=await zeroosChat('later-delete','marzipanrevoke unique synthetic historical fact');
 afterModel=async()=>{afterModel=undefined;const w=(await conversations.loadWorkspace('user')).workspace;await conversations.transitionConversation('user',history,'deleted',w.revision);};t.after(()=>{afterModel=undefined;});
 await push(zeroosAsker,'marzipanrevoke unique');const row=(await conversations.loadWorkspace('user')).workspace.conversations.find((c:any)=>c.id===zeroosAsker)!;
 const result=await post(ai,'/ai-runtime/chat',{requestId:'revocation-publication',conversationId:zeroosAsker,userMessageId:row.messages.at(-1)!.id,access:'user',capability:'chat',messages:row.messages.map((m:any)=>({id:m.id,role:m.role,content:m.content}))});
 assert.notEqual(result.data.request?.status,'completed');assert.doesNotMatch(JSON.stringify(result.data),/synthetic completion|marzipanrevoke unique/);
});

test('direct Coding Vision uses canonical images without ambient Memory or Knowledge',async()=>{
 const id=await codingChat('vision-isolation');const w=(await conversations.loadWorkspace('user')).workspace;const image={id:'image',name:'synthetic.png',kind:'image',dataUrl:'data:image/png;base64,iVBORw0KGgo='};const row=w.conversations.find((c:any)=>c.id===id)!;row.messages.push({id:'vision-u',role:'user',content:'heliotrope image',createdAt:++at,attachments:[image]});await conversations.saveWorkspace('user',w.conversations,id,w.revision);const before=calls.length;
 const result=await post(ai,'/ai-runtime/vision',{requestId:'vision-isolation',conversationId:id,userMessageId:'vision-u',access:'user',capability:'vision',experience:'zeroos',messages:[{id:'vision-u',role:'user',content:'heliotrope image'}],images:[image]});
 assert.equal(calls.length,before+1,JSON.stringify(result));assert.doesNotMatch(JSON.stringify(calls.at(-1))+JSON.stringify(result),new RegExp(MEM_SECRET+'|'+KNOW_SECRET));
});
test('direct Coding Chat refuses selected Knowledge even when its reference is canonically saved',async()=>{
 const id=await codingChat('library-isolation');const w=(await conversations.loadWorkspace('user')).workspace;const attachment={id:'lib1:synthetic:'+('a'.repeat(64)),name:'synthetic.txt',kind:'file' as const};const row=w.conversations.find((c:any)=>c.id===id)!;row.messages.push({id:'library-u',role:'user',content:'Read attached document',createdAt:++at,attachments:[attachment]});await conversations.saveWorkspace('user',w.conversations,id,w.revision);
 const {selectionDescriptor}=await import('./chatAttachmentValidation.js');const before=calls.length;const result=await post(ai,'/ai-runtime/chat',{requestId:'library-isolation',conversationId:id,userMessageId:'library-u',access:'user',capability:'chat',experience:'zeroos',messages:[{id:'library-u',role:'user',content:'Read attached document'}],attachmentSelection:selectionDescriptor({messageId:'library-u',current:true,attachments:[attachment]})});
 assert.equal(calls.length,before,JSON.stringify(result));assert.notEqual(result.data.request?.status,'completed');assert.match(JSON.stringify(result),/Coding.*Knowledge/);
});
test('indexed titles and excerpts are replaced by current canonical metadata after retrieval',async t=>{
 const id=await zeroosChat('metadata-before','staleorchid budget oldexcerptcanary');
 afterSearch=async()=>{afterSearch=undefined;const w=(await conversations.loadWorkspace('user')).workspace;const row=w.conversations.find((c:any)=>c.id===id)!;row.title='current canonical title';row.messages[0].content='staleorchid budget currentexcerptcanary';await conversations.saveWorkspace('user',w.conversations,zeroosAsker,w.revision);};t.after(()=>{afterSearch=undefined;});
 const result=await ask(zeroosAsker,'staleorchid budget');assert.doesNotMatch(result.system+result.text,/oldexcerptcanary/);assert.match(result.system+result.text,/currentexcerptcanary/);assert.match(result.text,/current canonical title/);
});

for(const fault of ['malformed','missing'])test(`failed ${fault} fresh canonical read cannot emit or persist stale Recall metadata`,async()=>{
 const admin=await conversations.loadWorkspace('admin'),r={id:'admin-recall-review',title:'review-stale-title',experience:'zer0',createdAt:1,updatedAt:1,messages:[{id:'admin-message',role:'user',content:'revieworchid budget stalemetadataCANARY',createdAt:1}]};
 const ap=await conversations.workspacePath('admin');await fs.mkdir(path.dirname(ap),{recursive:true});await fs.writeFile(ap,JSON.stringify({...admin.workspace,schemaVersion:5,conversations:[r],currentId:r.id}));
 const file=await conversations.workspacePath('admin'),original=await fs.readFile(file,'utf8');
 afterSearch=async()=>{afterSearch=undefined;if(fault==='missing')await fs.unlink(file);else await fs.writeFile(file,'{malformed synthetic source');};
 try{const result=await ask(codingAsker,'revieworchid budget');const saved=(await conversations.loadWorkspace('user')).workspace.conversations.find((c:{id:string})=>c.id===codingAsker)!.messages.at(-1)!;assert.equal(saved.role,'assistant');assert.doesNotMatch(JSON.stringify(saved),/stalemetadataCANARY|review-stale-title/,'canonical assistant metadata');assert.doesNotMatch(result.text+result.system,/stalemetadataCANARY|review-stale-title/,'response and model prompt');}finally{afterSearch=undefined;await fs.writeFile(file,original);}
});

test('ordinary no-hit omits miss instructions, explicit history still answers deterministically in each section',async()=>{
 for(const [id,word] of [[zeroosAsker,'freshsilverqzx'],[codingAsker,'fresholdenqzx']]){
  const ordinary=await ask(id,word);
  assert.equal(ordinary.called,true);assert.doesNotMatch(ordinary.system,/No matching historical conversation evidence/);
  const explicit=await ask(id,'What did I say about '+word+'unknown?');
  assert.equal(explicit.called,false,explicit.text);
  assert.ok(explicit.text.includes(actualRecall.RECALL_MISS_RESPONSE),explicit.text);
 }
});
test('an unavailable history lookup retains its uncertainty, without using stale passage text',async t=>{
 afterSearch=async()=>{throw Error('synthetic loss of history source');};t.after(()=>{afterSearch=undefined;});
 const answer=await ask(zeroosAsker,'What did I say about heliotrope?');
 assert.equal(answer.called,true);assert.ok(answer.system.includes(actualRecall.RECALL_UNAVAILABLE_CONTEXT));assert.doesNotMatch(answer.system,new RegExp(CHAT_SECRET+'|'+CODE_SECRET));
});

test('Both desktop sections preserve complete general answers and multi-part replies in their own context',async t=>{
  t.after(()=>{syntheticCompletion='synthetic completion';});
  for (const [create,key,own,other] of [
    [zeroosChat,'orchid-web','Ferry 12 and Bus 7','Ferry 84 and Bus 68'],
    [codingChat,'orchid-code','Ferry 84 and Bus 68','Ferry 12 and Bus 7'],
  ] as const) {
    const a=await create(key+'-general');
    syntheticCompletion='Paris is the capital of France. The Seine passes through the city.';
    const general=await ask(a,'No Recall: What is the capital of France?');
    assert.ok(general.called && general.text.includes(syntheticCompletion));
    assert.doesNotMatch(general.system,/HISTORICAL CONVERSATION EVIDENCE|OPTIONAL BACKGROUND|marmalade|quokkaparser|Ferry 12|Ferry 84/);
    await create(key+'-fact','Orchid North travel survey: '+own+'.');
    const b=await create(key+'-ask');
    syntheticCompletion=own+'. Compare both figures before extrapolating from the survey.';
    const combined=await ask(b,'Recall the Orchid North travel survey from my previous chats. How many preferred Ferry and Bus? Explain what the difference tells us.');
    assert.ok(combined.called && combined.text.includes(syntheticCompletion),key+" "+combined.text);
    assert.ok(combined.system.includes(own));
    assert.ok(!combined.system.includes(other));
  }
});
