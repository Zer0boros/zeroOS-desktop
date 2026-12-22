import assert from 'node:assert/strict';
import {after, test} from 'node:test';
import {renameSync, mkdirSync, writeFileSync} from 'node:fs';
import type {ChatRequestSnapshot} from '../shared/contracts/chatRequest.js';
import type {RouteContext} from './routes/types.js';
import {coding, fixture, fs, git, home, path, permissions, proposalCalls, proposalReplies, responses} from './codingBuild.fixture.js';
import {CONTENT_UI_ORIGIN, TRUSTED_UI_ORIGIN} from './requestGuard.js';

const {asksForPreviousVersion,needsVersionClarification} = await import('./conversationPreviousVersion.js');
const conversations = await import('./conversations.js');
const {handle} = await import('./routes/conversations.js');
const {withConversationSection} = await import('./conversationSection.js');
const workspace = () => withConversationSection('zer0', async () => (await conversations.loadWorkspace('user')).workspace);
let sequence = 0;
after(async () => { await coding.prepareForShutdown(); await fs.rm(home, {recursive: true, force: true}); });

async function say(chatId: string, content: string, origin = CONTENT_UI_ORIGIN, admitted = true, withFile = false) {
  const before = await workspace();
  const rows = structuredClone(before.conversations);
  const id = 'version-message-' + ++sequence;
  rows.find(chat => chat.id === chatId)!.messages.push({role:'user', id, content, createdAt:Date.now(),
    ...(withFile ? {attachments:[{id:'data',name:'note.md',kind:'file' as const,dataUrl:'data:text/markdown;base64,IyBOb3Rl'}]} : {}),
  });
  const saved = await withConversationSection('zer0', () => conversations.saveWorkspace('user', rows, chatId, before.revision));
  const input = {version:2, access:'user', conversationId:chatId, userMessageId:id, requestId:'request-' + id, expectedRevision:saved.revision};
  let answer:ChatRequestSnapshot | undefined;
  const handled = await withConversationSection('zer0', () => handle({
    req:{method:'POST', headers:{origin}}, res:{}, url:new URL('http://fixture/conversations/route?experience=zer0'),
    readJson:async () => input, checkUploadAdmission:admitted ? () => {} : undefined,
    sendJson:(_res:unknown, status:number, body:{request?:ChatRequestSnapshot}) => {
      assert.equal(status, 200, JSON.stringify(body)); answer = body.request;
    },
  } as unknown as RouteContext));
  assert.ok(handled && answer);
  return answer;
}

async function createChat(label:string) {
  return withConversationSection('zer0', async () => (await conversations.createConversation({
    version:1, operationId:label, access:'user', expectedRevision:(await workspace()).revision,
    experience:'zer0', projectId:null
  })).conversationId);
}

test('only an explicit human instruction to change this version matches', () => {
  for (const words of ['Go back one version.', 'Please revert your last edit', 'Could you go back to the previous build?']) {
    assert.equal(asksForPreviousVersion(words), true, words);
  }
  for (const words of ['What does “undo your last change” mean?', '"Undo your last change"',
    'Do not undo your last change', 'Undo your last edit and delete the file', 'Create an Undo button',
    'Undo the current project', 'Print: go back one version', 'The assistant said to revert your last edit']) {
    assert.equal(asksForPreviousVersion(words), false, words);
  }
});

async function waitForReview(id:string) {
  const deadline=Date.now()+55_000;
  let state=await coding.listStatus();
  while (Date.now()<deadline && (state.activeTaskId || state.tasks.find(t=>t.id===id)?.status!=='review_ready')) {
    await new Promise(r=>setTimeout(r,40)); state=await coding.listStatus();
  }
  const task=state.tasks.find(t=>t.id===id)!;
  assert.equal(task.status,'review_ready',JSON.stringify(task.error));
  return {state,task};
}

async function createSavedChange(label:string) {
  await fixture();
  const area = await coding.getManagedArea();
  await coding.managedAreaControl({version:1, operationId:'version-fixture-area', expectedPeRevision:area.peRevision,
    op:'allow', parent:{path:await fs.mkdtemp(path.join(home, 'version-parent-'))}});
  const chatId = await createChat(label);
  proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Write the requested file.'}));
  responses.push({action:'PLAN',items:[{text:'Create the text'},{text:'Check the file'},{text:'Finish'}]},
    {action:'CREATE',path:'app/hello.txt',text:'first saved change'},{action:'FINAL',summary:'Created the file.'});
  const admitted = (await say(chatId,'Create app/hello.txt with a greeting')).routeResult;
  assert.equal(admitted?.status,'admitted',JSON.stringify(admitted));
  const id=admitted!.task!.id;
  const {state,task}=await waitForReview(id);
  await coding.reviewTask(id,'approve','',task.binding!.digest);
  const applied=await coding.mergeTask(id,task.binding!.digest);
  assert.ok(applied.savedVersion);
  const project=state.projects.find(p=>p.id===task.projectId)!;
  const hello=path.join(project.realPath,'app/hello.txt');
  const content=await fs.readFile(hello,'utf8');
  assert.equal(content,'first saved change');
  return {chatId, project, hello, content, applied};
}

test('clarification stays separate from exact commands, examples, explanations and unrelated edits', () => {
  for(const phrase of ['Go back one version.', 'Please undo your last edit.', 'What does undo your last edit mean?',
    'Do not undo your last change', 'Create an Undo button', 'Print: go back one version', '“Undo your last edit”',
    'Change only the heading back to Spruce 212.', 'Revert the last name field to a text input.']) {
    assert.equal(needsVersionClarification(phrase),false,phrase);
  }
});

test('a qualified Undo request cannot silently become a generated edit', {timeout:90_000}, async () => {
  const {chatId,project,hello,content,applied}=await createSavedChange('version-qualified');
  const before=proposalCalls.length;
  for(const phrase of [
    'Please undo only your last edit to index.html. Restore the previous heading and leave the rest of the site exactly as it was.',
    'Undo your last edit to app/hello.txt.',
    'Please undo only your last saved edit to index.html.',
    'Could you revert just the last saved change to my stylesheet?',
    'Revert the last change and change the footer.',
    'Go back one version of just this file.',
    'Go back to the version before your last change, only for index.html.',
    'Please, undo your last edit to index.html.',
    'Go back to before your last change to index.html.',
  ]) {
    assert.equal(asksForPreviousVersion(phrase),false);
    const reply=await say(chatId,phrase);
    assert.match(reply.assistant?.content??'',/no files changed/i,phrase);
    assert.match(reply.assistant?.content??'',/entire last saved change/i);
    assert.match(reply.assistant?.content??'',/Go back one version/);
    assert.equal(proposalCalls.length,before);
    assert.equal(await git(project.realPath,'rev-parse','HEAD'),applied.savedVersion!.commit);
    assert.equal(await fs.readFile(hello,'utf8'),content);
  }
  const attached=await say(chatId,'Go back one version.',CONTENT_UI_ORIGIN,true,true);
  assert.match(attached.assistant?.content??'',/no files changed/i);
  assert.equal(proposalCalls.length,before);
  assert.equal(await git(project.realPath,'rev-parse','HEAD'),applied.savedVersion!.commit);
  assert.equal(await fs.readFile(hello,'utf8'),content);
  const answer=await say(chatId,'Go back one version.');
  assert.match(answer.assistant?.content??'',/back to the version before/i);
  assert.equal(await git(project.realPath,'rev-parse','HEAD^{tree}'),
    await git(project.realPath,'rev-parse',applied.savedVersion!.parent+'^{tree}'));
  assert.equal(proposalCalls.length,before);
});

test('a typed previous-version request resolves only the last saved change in this Coding session', {timeout:90_000}, async () => {
  const {chatId, project, hello, content, applied}=await createSavedChange('version-chat');
  const request='Go back to the version before your last change.';
  const callsBefore=proposalCalls.length;
  const other=await createChat('version-other');
  assert.match((await say(other,request)).assistant?.content??'',/no saved change/i);
  assert.match((await say(chatId,request,TRUSTED_UI_ORIGIN)).assistant?.content??'',/ZER0 Coding/i);
  assert.match((await say(chatId,request,CONTENT_UI_ORIGIN,false)).assistant?.content??'',/ZER0 Coding/i);
  const extra=path.join(project.realPath,'app/my-note.txt');
  await fs.writeFile(extra,'a different edit');
  await fs.writeFile(hello,'an edit to the same file');
  assert.match((await say(chatId,request)).assistant?.content??'',/changed|couldn.t verify/i);
  assert.equal(await fs.readFile(hello,'utf8'),'an edit to the same file');
  assert.equal(await fs.readFile(extra,'utf8'),'a different edit');
  await fs.writeFile(hello,content);
  const completed=await say(chatId,request);
  assert.match(completed.assistant?.content??'',/back to the version before/i);
  assert.equal(await fs.readFile(extra,'utf8'),'a different edit');
  assert.equal(await git(project.realPath,'status','--porcelain'),'?? app/my-note.txt');
  const head=await git(project.realPath,'rev-parse','HEAD');
  assert.notEqual(head,applied.savedVersion!.commit);
  assert.equal(await git(project.realPath,'rev-parse','HEAD^'),applied.savedVersion!.commit);
  assert.equal(await git(project.realPath,'rev-parse','HEAD^{tree}'),await git(project.realPath,'rev-parse',applied.savedVersion!.parent+'^{tree}'));
  await assert.rejects(fs.stat(hello),{code:'ENOENT'});
  assert.match((await say(chatId,'Undo your last change')).assistant?.content??'',/already/i);
  assert.equal(await git(project.realPath,'rev-parse','HEAD'),head);
  await permissions.revokeProject(project.id);
  assert.match((await say(chatId,request)).assistant?.content??'',/access/i);
  assert.equal(await git(project.realPath,'rev-parse','HEAD'),head);
  assert.equal(proposalCalls.length,callsBefore,'No reversal invokes a classifier or asks a model to edit files.');
});

test('go back explains a pending draft when an earlier change was saved', {timeout:150_000}, async () => {
  const {chatId,project,hello,content,applied}=await createSavedChange('version-pending-draft');
  proposalReplies.push(JSON.stringify({version:2,route:'build',reason:'Create the requested file.'}));
  responses.push({action:'PLAN',items:[{text:'Write the note'},{text:'Check it'},{text:'Finish'}]},
    {action:'CREATE',path:'app/note.txt',text:'a draft'},{action:'FINAL',summary:'Created a note.'});
  const next=(await say(chatId,'Create app/note.txt with a short note')).routeResult;
  assert.equal(next?.status,'admitted',JSON.stringify(next));
  await waitForReview(next!.task!.id);
  const callsBefore=proposalCalls.length;
  const answer=await say(chatId,'Go back one change.');
  assert.equal(answer.assistant?.content,'Your latest change is still a draft. You can review it in this chat.');
  assert.equal(proposalCalls.length,callsBefore);
  assert.equal(await git(project.realPath,'rev-parse','HEAD'),applied.savedVersion!.commit);
  assert.equal(await fs.readFile(hello,'utf8'),content);
});

test('revoking an ordinary managed folder at the last check preserves its saved file and commit', {timeout:90_000}, async () => {
  const {chatId, project, hello, content, applied} = await createSavedChange('version-grant-changes');
  let revoke: Promise<unknown> | undefined;
  coding.setUndoFaultForTests(step => {
    if (step === 'checked' && !revoke) revoke = permissions.revokeProject(project.id);
  });
  let answer;
  try {
    answer = await say(chatId, 'Go back one version');
  } finally {
    coding.setUndoFaultForTests(null);
  }
  assert.ok(revoke, 'The managed project grant changed after the last asynchronous permission check.');
  await revoke;
  assert.equal(await fs.readFile(hello, 'utf8'), content);
  assert.equal(await git(project.realPath,'rev-parse','HEAD'), applied.savedVersion!.commit);
  assert.doesNotMatch(answer.assistant?.content ?? '', /files are back/i);
});

test('replacing the managed folder before a version write preserves both folders', {timeout:90_000}, async () => {
  const {chatId, project, hello, content, applied} = await createSavedChange('version-folder-replaced');
  const moved = project.realPath + '-moved';
  let replaced = false;
  coding.setUndoFaultForTests(step => {
    if (step !== 'checked' || replaced) return;
    renameSync(project.realPath, moved);
    mkdirSync(project.realPath);
    writeFileSync(path.join(project.realPath, 'unrelated.txt'), 'keep this');
    replaced = true;
  });
  try {
    const answer = await say(chatId, 'Go back one change');
    assert.doesNotMatch(answer.assistant?.content ?? '', /files are back/i);
  } finally {
    coding.setUndoFaultForTests(null);
  }
  assert.ok(replaced);
  assert.deepEqual(await fs.readdir(project.realPath), ['unrelated.txt']);
  assert.equal(await fs.readFile(path.join(project.realPath, 'unrelated.txt'), 'utf8'), 'keep this');
  assert.equal(await fs.readFile(path.join(moved, path.relative(project.realPath, hello)), 'utf8'), content);
  assert.equal(await git(moved, 'rev-parse','HEAD'), applied.savedVersion!.commit);
});

test('an admission ending before the intent write leaves Coding available', {timeout:90_000}, async () => {
  const {project, hello, content, applied} = await createSavedChange('version-intent-refused');
  let checks = 0;
  await assert.rejects(coding.undoApplyTask(applied.id, applied.binding!.digest, true, () => {
    // Entry, preflight, then the queued writer's last check before admitting any I/O.
    if (++checks === 3) throw new Error('The session ended before the intent write.');
  }));
  assert.equal(checks, 3);
  assert.equal(coding.workspaceRecoveryOwnerFailed(), false);
  assert.equal(await fs.readFile(hello, 'utf8'), content);
  assert.equal(await git(project.realPath, 'rev-parse', 'HEAD'), applied.savedVersion!.commit);
  const saved = await coding.undoApplyTask(applied.id, applied.binding!.digest, true);
  assert.equal(saved.undo?.phase, 'undone');
});
