// Fix 4 (owner requirement): opening Image after Chat must start a complete new chat for creating images
// instead of moving the existing chat. Uses the real store's setNav and newConversation.
import assert from 'node:assert/strict';
import test,{before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);

const values = new Map<string, string>();
const storage = { getItem: (key: string) => values.get(key) ?? null,
  setItem: (key: string, value: string) => { values.set(key, value); },
  removeItem: (key: string) => { values.delete(key); } };
Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: storage, sessionStorage: storage, addEventListener: () => {}, removeEventListener: () => {},
} });
const { useZeroOS } = await import('../src/lib/zeroos/store/index.ts');
type C = ReturnType<typeof useZeroOS.getState>['conversations'][number];
const talk = { id: 'c-talk', title: 'Talk', createdAt: 1, updatedAt: 1, experience: 'zeroos',
  messages: [{ id: 'm1', role: 'user', content: 'hello', createdAt: 1 }] } as unknown as C;
const blank = { id: 'c-blank', title: '', createdAt: 2, updatedAt: 2, experience: 'zeroos', messages: [] } as unknown as C;

test('Imagine from a chat with messages opens a new empty image chat; the chat is kept', () => {
  useZeroOS.setState({ nav: 'chat', capability: 'auto', access: 'user', conversations: [talk], currentId: talk.id, reasoningChats: {} });
  useZeroOS.getState().setNav('imagine');
  const s = useZeroOS.getState();
  assert.equal(s.nav, 'imagine');
  assert.notEqual(s.currentId, talk.id, 'Imagine does not take over the open chat');
  const opened = s.conversations.find(c => c.id === s.currentId)!;
  assert.ok(opened, 'a new chat is selected');
  assert.equal(opened.messages.length, 0);
  assert.deepEqual(s.conversations.find(c => c.id === talk.id)?.messages.map(m => m.id), ['m1'], 'the chat keeps its messages');
});

test('Imagine from an already-empty chat reuses it (no pile of blank chats)', () => {
  useZeroOS.setState({ nav: 'chat', capability: 'auto', access: 'user', conversations: [blank, talk], currentId: blank.id, reasoningChats: {} });
  useZeroOS.getState().setNav('imagine');
  const s = useZeroOS.getState();
  assert.equal(s.currentId, blank.id);
  assert.equal(s.conversations.length, 2);
});

test('Imagine entry after unsent text or attachments opens an empty view-local composer',()=>{
 for(const draft of [{text:'Unsent text',files:[]},{text:'',files:[{id:'synthetic-file',name:'File.txt'}]}]){
  useZeroOS.setState({nav:'chat',capability:'auto',access:'user',conversations:[blank,talk],currentId:blank.id,composerDraftIdentity:'disabled',composerDrafts:{[JSON.stringify(['user',blank.id])]:draft as never}});
  useZeroOS.getState().setNav('imagine');const s=useZeroOS.getState();assert.notEqual(s.currentId,blank.id);assert.equal(s.nav,'imagine');assert.equal(s.composerDrafts[JSON.stringify(['user',s.currentId])],undefined);
  const id=s.currentId;useZeroOS.getState().setNav('imagine');assert.equal(useZeroOS.getState().currentId,id,'empty repeated entry reuses its composer');
 }
});

test('re-selecting Imagine while already in Imagine starts a blank image chat', () => {
  useZeroOS.setState({ nav: 'imagine', capability: 'auto', access: 'user', conversations: [talk], currentId: talk.id, reasoningChats: {} });
  useZeroOS.getState().setNav('imagine');
  assert.notEqual(useZeroOS.getState().currentId, talk.id);
  assert.equal(useZeroOS.getState().conversations.find(row => row.id === talk.id)?.messages.length, 1);
});

test('Imagine navigation from a saved image chat starts blank without changing that history', () => {
  const pic = { ...talk, id: 'c-pic', messages: [...talk.messages, { id: 'm2', role: 'assistant', content: '', createdAt: 2, assetId: 'a1' }] } as unknown as C;
  useZeroOS.setState({ nav: 'chat', capability: 'auto', access: 'user', conversations: [pic], currentId: pic.id, reasoningChats: {} });
  useZeroOS.getState().setNav('imagine');
  assert.notEqual(useZeroOS.getState().currentId, pic.id);
});


const imageChat = (extra: Partial<C> = {}): C => ({ ...talk, id: 'c-image',
  messages: [{ id: 'q-image', role: 'user', content: 'a blue dragon', createdAt: 1 },
    { id: 'a-image', role: 'assistant', content: 'The image is ready.', createdAt: 2,
      capability: 'image', assetId: 'asset_img_synthetic' }], ...extra });
function select(rows: C[], id: string, access: 'user' | 'advanced' | 'admin' = 'user') {
  useZeroOS.setState({ access, nav: 'chat', capability: 'auto', conversations: rows,
    currentId: talk.id, reasoningChats: { [talk.id]: true },
    workspaces: { ...useZeroOS.getState().workspaces, [access]: { conversations: rows, currentId: talk.id } } });
  useZeroOS.getState().selectConversation(id);
  return useZeroOS.getState();
}

test('reopening a completed image chat restores Imagine in its existing access and keeps every message', () => {
  for (const access of ['user', 'advanced', 'admin'] as const) {
    const rows = [talk, imageChat()];
    const before = JSON.stringify(rows);
    const state = select(rows, 'c-image', access);
    assert.equal(state.nav, 'imagine');
    assert.equal(state.capability, 'auto');
    assert.equal(state.access, access);
    assert.equal(state.currentId, 'c-image');
    assert.equal(state.workspaces[access].currentId, 'c-image');
    assert.equal(JSON.stringify(state.conversations), before);
  }
});

test('explicit Chat after image reopening remains Chat and ordinary chats retain their Reasoning choice', () => {
  select([talk, imageChat()], 'c-image');
  useZeroOS.getState().setCapability('auto');
  assert.equal(useZeroOS.getState().nav, 'chat');
  assert.equal(useZeroOS.getState().currentId, 'c-image');
  useZeroOS.getState().selectConversation(talk.id);
  assert.equal(useZeroOS.getState().nav, 'chat');
  assert.equal(useZeroOS.getState().capability, 'reasoning');
});

test('image-only histories keep Imagine while pending; mixed and ambiguous legacy histories stay Chat', () => {
  const valid = imageChat();
  const rows: Array<[string, C, 'chat' | 'imagine']> = [
    ['legacy absent experience', { ...valid, experience: undefined }, 'imagine'],
    ['system tail', { ...valid, messages: [...valid.messages, { id: 'sys', role: 'system', content: 'system context', createdAt: 3 }] }, 'imagine'],
    ['ordinary follow-up', { ...valid, messages: [...valid.messages,
      { id: 'q-text', role: 'user', content: 'now make it bigger', createdAt: 3 },
      { id: 'a-text', role: 'assistant', content: 'I cannot modify images.', createdAt: 4 }] }, 'chat'],
    ['unfinished follow-up', { ...valid, messages: [...valid.messages,
      { id: 'q-pending', role: 'user', content: 'now make it bigger', createdAt: 3 }] }, 'imagine'],
    ['first explicit pending image', { ...valid, messages: [{...valid.messages[0], capability:'image'}] }, 'imagine'],
    ['first explicit failed image', { ...valid, messages: [{...valid.messages[0], capability:'image'}, {...valid.messages[1], error:'failed'}] }, 'imagine'],
    ['mixed ordinary then image', { ...valid, messages: [{id:'a-text',role:'assistant',content:'Hello',createdAt:0,capability:'auto'}, ...valid.messages] }, 'chat'],
    ['failed image', { ...valid, messages: [valid.messages[0], { ...valid.messages[1], error: 'failed' }] }, 'chat'],
    ['inline image only', { ...valid, messages: [valid.messages[0], { ...valid.messages[1], assetId: undefined, imageUrl: 'data:image/png;base64,AAAA' }] }, 'chat'],
    ['missing image capability', { ...valid, messages: [valid.messages[0], { ...valid.messages[1], capability: undefined }] }, 'chat'],
  ];
  for (const [label, row, expected] of rows) assert.equal(select([talk, row], row.id).nav, expected, label);
});

test('an explicit missing browser selection never adopts the shared canonical currentId', async () => {
  Object.defineProperty(globalThis, 'localStorage', {configurable:true,value:storage});
  const {rememberConversationSelection,recalledConversationSelection} = await import('../src/lib/zeroos/conversationApi.ts');
  rememberConversationSelection('user','missing');
  assert.equal(recalledConversationSelection('user',{schemaVersion:5,access:'user',revision:1,savedAt:1,currentId:talk.id,conversations:[talk]},'zeroos'),'');
  values.clear();
});

test('restored browser selection retains Imagine without inventing a conversation kind', async () => {
  const { persistOptions } = await import('../src/lib/zeroos/store/persistence.ts');
  const selected = select([talk, imageChat()], 'c-image');
  const saved = JSON.parse(JSON.stringify(persistOptions.partialize!(selected)));
  const restored = persistOptions.merge!(saved, { ...selected, nav: 'chat', currentId: '', conversations: [] });
  assert.equal(restored.nav, 'imagine');
  // Canonical chat rows are loaded separately; reopening the same saved ID derives its image intent.
  const reloaded = JSON.parse(JSON.stringify([talk, imageChat()])) as C[];
  useZeroOS.setState({ ...restored, conversations: reloaded });
  useZeroOS.getState().selectConversation('c-image');
  assert.equal(useZeroOS.getState().nav, 'imagine');
  assert.equal(useZeroOS.getState().currentId, 'c-image');
  assert.deepEqual(useZeroOS.getState().conversations, reloaded);
});

test('Studio image reopening cannot select a ZER0 Coding conversation', () => {
  const row = imageChat({ experience: 'zer0' });
  const state = select([talk, row], row.id);
  assert.equal(state.currentId, talk.id);
  assert.equal(state.nav, 'chat');
});
