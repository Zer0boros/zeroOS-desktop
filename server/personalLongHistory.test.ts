import test, {mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {ConversationWorkspace, StoredConversation, StoredMessage} from './conversations.js';

mock.module('./supervisor.js', {namedExports: {
  canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {},
}});
const {personalPageFixture} = await import('./personalPage.fixture.js');
const {privateListenerFixture} = await import('./privateListener.fixture.js');

const save = '/conversations/save';
const get = '/conversations?access=user';
const limit = 1024 * 1024;

function history(id: string, pairs: number): StoredConversation {
  const messages: StoredMessage[] = [];
  for (let i = 0; i < pairs; ++i) {
    messages.push({id: id + '-question-' + i, role: 'user', content: 'Question ' + i, createdAt: i + 1});
    messages.push({id: id + '-answer-' + i, role: 'assistant', content: 'Synthetic answer. '.repeat(3000), createdAt: i + 1, completionReason: 'length'});
  }
  return {id, title: id, createdAt: 1, updatedAt: 2, experience: 'zeroos', messages};
}

async function seed(personal: string, rows: StoredConversation[]) {
  const workspace: ConversationWorkspace = {schemaVersion: 7, revision: 8, access: 'user', currentId: rows[0].id, savedAt: 1, conversations: rows};
  const raw = JSON.stringify(workspace);
  assert.ok(Buffer.byteLength(raw) > limit);
  await fs.writeFile(path.join(personal, 'conversations/user.json'),raw);
}

test('compiled Personal browser renames, pins and sends after aggregate history exceeds the request cap', async t => {
  let dispatches = 0;
  const fixture = await personalPageFixture(t, async () => { ++dispatches; return {ok: true, text: 'Synthetic reply.'}; });
  const p = await fixture.enrolled();
  const rows = ['first', 'second', 'third', 'fourth'].map(id => history(id, 6));
  assert.ok(rows.every(row => Buffer.byteLength(JSON.stringify(row)) < limit));
  await seed(fixture.f.personal, rows);
  p.click(p.node('reload'));
  await p.wait(() => !!p.savedRow() && !p.node('create-text').disabled);
  const title = p.savedRow().children[0];
  title.value = 'Renamed';
  p.click(p.savedRow().querySelector('.save-title')!);
  await p.wait(() => fixture.requests.some(r => r.url === save));
  assert.ok(Buffer.byteLength(JSON.stringify(fixture.requests.filter(r => r.url === save).at(-1)!.body)) < 1024, 'A rename must send only the edit.');
  await p.wait(() => p.node('status').textContent === 'Title saved.');
  p.click(p.savedRow().querySelector('.chat-pin')!);
  await p.wait(() => p.node('status').textContent === 'Chat pinned.');
  const draft = p.savedRow().querySelector('.reply-draft')!;
  draft.value = 'Followup'; draft.oninput!(); p.click(p.savedRow().querySelector('.reply-send')!);
  await p.wait(() => p.node('status').textContent === 'Saved.');
  assert.equal(dispatches, 1);
  const loaded = (await fixture.request('GET', get)).workspace as ConversationWorkspace;
  assert.equal(loaded.conversations[0].title, 'Renamed');
  assert.equal(loaded.conversations[0].pinned, true);
  assert.equal(loaded.conversations[0].messages.length, rows[0].messages.length + 2);
  assert.deepEqual(loaded.conversations[0].messages.slice(0,-2), rows[0].messages);
  assert.deepEqual(loaded.conversations.slice(1), rows.slice(1));
  for (const r of fixture.requests.filter(r => r.url === save)) assert.ok(Buffer.byteLength(JSON.stringify(r.body)) < 1024);
});

test('one large conversation supports bounded edits, detects stale revisions and preserves other rows', async t => {
  const f = await privateListenerFixture(t); await f.enroll();
  const large = history('long', 24), short = history('other', 0);
  assert.ok(Buffer.byteLength(JSON.stringify(large)) > limit); await seed(f.personal, [large, short]);
  const request = (body: unknown) => f.request('POST', save, body, {}, true);
  const edit = (expectedRevision: number, conversationId: string, edit: unknown) => request({access: 'user', conversationId, expectedRevision, edit});
  const a = (await f.request('GET',get,{}, {},true)).value.data.workspace as ConversationWorkspace, b = structuredClone(a);
  assert.equal((await request({access:'user',currentId:a.currentId,conversations:a.conversations,expectedRevision:a.revision})).status,403,'unchanged full-body limit');
  const win = await edit(a.revision,'long',{kind:'rename',title:'Chosen once'}); assert.equal(win.status,200);
  const stale = await edit(b.revision,'long',{kind:'append',title:'Chosen once',messageId:'lost',text:'Do not append'});
  assert.equal(stale.status,409); assert.equal(stale.value.error.code,'PERSONAL_REVISION_CHANGED');
  let rev = win.value.data.workspace.revision;
  const append = await edit(rev,'long',{kind:'append',title:'Chosen once',messageId:'fresh',text:'Saved once'}); assert.equal(append.status,200); ++rev;
  assert.equal((await edit(rev,'long',{kind:'append',title:'Chosen once',messageId:'fresh',text:'Duplicate'})).status,403);
  assert.equal((await edit(rev,'long',{kind:'append',title:'Chosen once',messageId:'bad-role',text:'Forged',role:'assistant'})).status,403);
  assert.equal((await edit(rev,'long',{kind:'note',messageId:'unsafe',text:'overwrite',title:'Bad'})).status,403);
  assert.equal((await edit(rev,'missing',{kind:'pin',pinned:true})).status,403);
  for (const action of ['archive','restore']) {
    const result = await f.request('POST','/conversations/'+action,{access:'user',conversationId:'long',expectedRevision:rev},{},true); assert.equal(result.status,200); ++rev;
  }
  const reopened = (await f.request('GET',get,{}, {},true)).value.data.workspace as ConversationWorkspace;
  assert.equal(reopened.revision,rev);
  assert.deepEqual(reopened.conversations[0].messages.slice(0,-1),large.messages); assert.equal(reopened.conversations[0].messages.at(-1)!.id,'fresh');
  assert.deepEqual(reopened.conversations[1],short);
});

test('a stale browser tab cannot overwrite a note or dispatch an unsaved question', async t => {
  let dispatches = 0;
  const fixture = await personalPageFixture(t, async () => { ++dispatches; return {ok:true,text:'Synthetic'}; });
  const first = await fixture.enrolled();
  const note = history('note', 0);
  await seed(fixture.f.personal, [note, history('large', 24)]);
  first.click(first.node('reload')); await first.wait(() => !!first.savedRow() && !first.node('create-text').disabled);
  const second = await fixture.page();
  await second.wait(() => !!second.savedRow() && !second.node('create-text').disabled);
  const editor = first.savedRow().querySelector('.legacy-draft')!;
  editor.value = 'Edited note';
  first.click(first.savedRow().querySelector('.save-text')!);
  await first.wait(() => first.node('status').textContent === 'Text saved.');
  const draft = second.savedRow().querySelector('.reply-draft')!;
  draft.value = 'Unsaved stale question'; draft.oninput!(); second.click(second.savedRow().querySelector('.reply-send')!);
  await second.wait(() => /saved history changed/i.test(second.node('status').textContent));
  assert.equal(dispatches,0,'conflicted append must never dispatch');
  const stored = (await fixture.request('GET',get)).workspace as ConversationWorkspace;
  assert.equal(stored.revision,9); assert.deepEqual(stored.conversations[0].messages.map(m=>m.content),['Edited note']);
  assert.equal(fixture.network.filter(url => url === '/chat').length, 0);
});

test('explicit new drafts, exact input fields and the unchanged legacy reader', async t => {
  const f = await privateListenerFixture(t); await f.enroll();
  const edit = (expectedRevision:number, conversationId:string, edit:unknown) => f.request('POST',save,{access:'user',expectedRevision,conversationId,edit},{},true);
  const draft = {createdAt:1, projectId:null};
  const append = {kind:'append',title:'First',messageId:'a',text:'First',draft};
  assert.equal((await edit(0,'bad',{...append,draft:{...draft,root:f.root}})).status,403);
  assert.equal((await edit(0,'bad',{...append,draft:{...draft,projectId:'missing'}})).status,403);
  assert.equal((await edit(0,'bad',{...append,kind:'note',text:' '})).status,403);
  const first = await edit(0,'fresh',append); assert.equal(first.status,200);
  assert.equal((await edit(1,'fresh',{...append,messageId:'duplicate-new'})).status,403,'create may never adopt an existing row');
  let workspace = first.value.data.workspace as ConversationWorkspace;
  const editNote = await edit(1,'fresh',{kind:'note',title:'Updated',text:'New draft',messageId:'m2'});
  assert.equal(editNote.status,200); workspace = editNote.value.data.workspace;
  assert.equal(workspace.conversations[0].createdAt,1);
  assert.deepEqual(workspace.conversations[0].messages.map(m=>m.id),['m2']);
  const legacy = await f.request('POST',save,{access:'user',expectedRevision:2,currentId:'fresh',conversations:workspace.conversations},{},true);
  assert.equal(legacy.status,200);
  const archived = await f.request('POST','/conversations/archive',{access:'user',conversationId:'fresh',expectedRevision:3},{},true);
  assert.equal(archived.status,200);
  const denied = await edit(4,'fresh',{kind:'rename',title:'blocked'});
  assert.equal(denied.status,409); assert.equal(denied.value.error.code,'PERSONAL_INACTIVE');
  const {validatePersonalWorkspace} = await import('./conversations.js');
  const bytes = await fs.readFile(path.join(f.personal,'conversations/user.json'),'utf8');
  assert.deepEqual(validatePersonalWorkspace(JSON.parse(bytes)),archived.value.data.workspace);
});

test('simultaneous edits serialize by revision and cannot target another registered partition', async t => {
  const {registeredAdmissionFixture} = await import('./registeredAdmission.fixture.js');
  const f = await registeredAdmissionFixture(t), [one,two] = f.accounts.map(account=>f.client(account.id));
  for (const client of [one,two]) { await client.enroll(); await client.login(); }
  const edit = (expectedRevision:number, id:string, kind:Record<string,unknown>) =>
    ({access:'user',expectedRevision,conversationId:id,edit:kind});
  const common = {kind:'append',messageId:'first',text:'Private A',title:'Private A',draft:{createdAt:1,projectId:null}};
  assert.equal((await one.request('POST',save,edit(0,'only-a',common))).status,200);
  assert.equal((await two.request('POST',save,edit(0,'only-a',{kind:'rename',title:'Wrong person'}))).status,403);
  const outcomes = await Promise.all(['Tab one','Tab two'].map(title => one.request('POST',save,edit(1,'only-a',{kind:'rename',title}))));
  assert.deepEqual(outcomes.map(r => r.status).sort(),[200,409]);
  const firstWorkspace = (await one.request('GET',get)).value.data.workspace as ConversationWorkspace;
  assert.equal(firstWorkspace.revision,2);
  assert.deepEqual(firstWorkspace.conversations[0].messages.map(m=>m.content),['Private A']);
  const other = (await two.request('GET',get)).value.data.workspace as ConversationWorkspace;
  assert.equal(other.revision,0); assert.deepEqual(other.conversations,[]);
});

test('compact rename preserves an unrelated archived legacy row with no experience marker',async t=>{
  const f=await privateListenerFixture(t);await f.enroll();
  const active={id:'editable',title:'Editable',createdAt:1,updatedAt:1,messages:[]};
  const archived={id:'historical',title:'Older archive',createdAt:1,updatedAt:1,state:'archived',archivedAt:2,archiveCause:{kind:'individual'},messages:[]};
  const initial={schemaVersion:2,revision:1,access:'user',currentId:'editable',savedAt:1,conversations:[active,archived]};
  const file=path.join(f.personal,'conversations/user.json');await fs.writeFile(file,JSON.stringify(initial));
  const change=await f.request('POST',save,{access:'user',expectedRevision:1,conversationId:'editable',edit:{kind:'rename',title:'Updated'}},{},true);
  assert.equal(change.status,200);
  const after=JSON.parse(await fs.readFile(file,'utf8'));
  assert.equal(after.schemaVersion,2);assert.equal(after.conversations[0].id,active.id);
  assert.deepEqual(after.conversations[1],archived);
  const bad=await f.request('POST',save,{access:'user',expectedRevision:2,conversationId:'created_forbidden',edit:{kind:'note',title:'x',text:'x',messageId:'m',draft:{createdAt:1,projectId:null}}},{},true);
  assert.equal(bad.status,403);
});
