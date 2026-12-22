import assert from 'node:assert/strict';
import { test } from 'node:test';
import { conversationFixture } from './fixtures/zer0ConversationFixture';

for (const removal of ['deleted', 'absent'] as const) {
  test(`A conversation ${removal} during refresh cannot send its draft to a new conversation`, async () => {
    const f = await conversationFixture();
    try {
      await f.chat.setExperience('zeroos');
      await f.chat.refresh();
      f.navigation.setDraft('Start a test chat');
      await f.chat.send();
      const selected = f.chat.getSnapshot().selectedId;
      assert.ok(selected);
      f.chat.newChat();
      f.navigation.setDraft('Separate new chat draft');
      await f.chat.select(selected);
      assert.equal(f.chat.getSnapshot().selectedId, selected);
      const attachment = {id:'test', name:'draft.md', kind:'file' as const, dataUrl:'data:text/plain;base64,QQ=='};
      f.navigation.setDraft('Unsent original draft');
      f.chat.setAttachments([attachment]);
      assert.equal(f.chat.canSend(),true);
      const identity=f.chat.attachmentDraftIdentity();
      const workspace = f.workspace();
      const index = workspace.conversations.findIndex(c=>c.id===selected);
      assert.ok(index >= 0);
      if (removal === 'deleted') workspace.conversations[index].state = 'deleted';
      else workspace.conversations.splice(index,1);
      workspace.revision++;
      await f.chat.refresh();
      assert.equal(f.chat.canSend(), false, 'An unavailable conversation must not retarget its composer');
      assert.throws(()=>f.chat.appendSelectedAttachments(identity,[{...attachment,id:'second'}]), /Conversation changed/);
      const count = f.calls.length;
      await f.chat.send();
      assert.equal(f.calls.length, count);
      assert.equal(f.navigation.getSnapshot().draft,'Unsent original draft');
      assert.deepEqual(f.chat.getSnapshot().attachments,[attachment]);
      f.chat.newChat();
      assert.equal(f.navigation.getSnapshot().draft,'Separate new chat draft');
      assert.deepEqual(f.chat.getSnapshot().attachments,[]);
    } finally { f.dispose(); }
  });
}


test('An ID that disappears from Chat and appears in Coding cannot transfer text or files between modes', async () => {
  const f = await conversationFixture();
  try {
    await f.chat.setExperience('zeroos');
    f.navigation.setDraft('Original');
    await f.chat.send();
    const id=f.chat.getSnapshot().selectedId;
    assert.ok(id);
    const workspace=f.workspace();
    const row=workspace.conversations.find(c=>c.id===id)!;
    f.navigation.setDraft('Private Chat draft');
    const attachment={id:'only-chat',name:'note.txt',kind:'file' as const,dataUrl:'data:text/plain;base64,QQ=='};
    f.chat.setAttachments([attachment]);
    row.experience='zer0';
    workspace.revision++;
    await f.chat.refresh();
    assert.equal(f.chat.canSend(),false);
    await f.chat.setExperience('zer0');
    await f.chat.select(id);
    assert.equal(f.chat.getSnapshot().selectedId,id);
    assert.equal(f.navigation.getSnapshot().draft,'');
    assert.deepEqual(f.chat.getSnapshot().attachments,[]);
    row.experience='zeroos';
    workspace.revision++;
    await f.chat.setExperience('zeroos');
    await f.chat.select(id);
    assert.equal(f.chat.getSnapshot().selectedId,id);
    assert.equal(f.navigation.getSnapshot().draft,'Private Chat draft');
    assert.deepEqual(f.chat.getSnapshot().attachments,[attachment]);
  } finally { f.dispose(); }
});

test('If the selection disappears just before Send, it stays possible to start a separate draft without a retry', async () => {
  const f=await conversationFixture();
  try {
    await f.chat.setExperience('zeroos');
    f.navigation.setDraft('Create the conversation');
    await f.chat.send();
    const id=f.chat.getSnapshot().selectedId;
    assert.ok(id);
    f.navigation.setDraft('Keep these words');
    const workspace=f.workspace();
    const row=workspace.conversations.find(c=>c.id===id)!;
    row.state='deleted';
    workspace.revision++;
    const writes=()=>f.calls.filter(c=>c.method==='POST').length;
    const count=writes();
    assert.equal(f.chat.canSend(),true);
    await f.chat.send();
    assert.equal(writes(),count);
    assert.equal(f.navigation.getSnapshot().draft,'Keep these words');
    assert.equal(f.chat.canSend(),false);
    assert.equal(f.chat.canOpenNewChat(),true);
    assert.match(f.chat.getSnapshot().notice??'',/nothing was sent/i);
    f.chat.newChat();
    assert.equal(f.navigation.getSnapshot().draft,'');
    assert.equal(writes(),count);
  } finally { f.dispose(); }
});
