import test,{mock} from 'node:test';
import assert from 'node:assert/strict';
let ready=true;mock.module('./supervisor.js',{namedExports:{canAcceptAIRequests:()=>ready,beginAIRequest:()=>ready,endAIRequest:()=>{}}});
const {personalPageFixture}=await import('./personalPage.fixture.js');
const draft=(row:import('./personalPage.fixture.js').PageElement,text:string)=>{const input=row.querySelector('.reply-draft');assert.ok(input,'separate reply composer must exist');input.value=text;input.oninput?.();};
const send=(p:Awaited<ReturnType<Awaited<ReturnType<typeof personalPageFixture>>['page']>>)=>{const button=p.row().querySelector('.reply-send');assert.ok(button,'Send control must exist');p.click(button);};

test('compiled signed page preserves two reply turns Stop title edit and fresh sign-in',async t=>{
 const inputs:unknown[]=[];let finish!:(v:{ok:boolean;text:string})=>void,signal:AbortSignal|undefined;t.after(async()=>{finish?.({ok:false,text:''});await new Promise(r=>setImmediate(r));});
 const fixture=await personalPageFixture(t,async(s,context)=>{inputs.push(context.personalMessages);if(inputs.length<3)return {ok:true,text:'ANSWER '+inputs.length,completionReason:inputs.length===1?'length':'eos'};signal=s;return new Promise(r=>finish=r);});
 const p=await fixture.enrolled();p.node('project-name').value='Reply Project';p.click(p.node('create-project'));await p.wait(()=>p.node('projects').children.length===1&&!p.node('create-text').disabled);
 p.node('project-select').value=p.node('project-select').children[1].value;p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 draft(p.row(),'PERSONAL FIRST');const button=p.row().querySelector('.reply-send');assert.ok(button,'Send control must exist');p.click(button);button.onclick!();await p.wait(()=>p.node('status').textContent==='Saved.');assert.equal(inputs.length,1,'double click must not dispatch twice');
 draft(p.row(),'PERSONAL FOLLOW UP');send(p);await p.wait(()=>p.node('status').textContent==='Saved.'&&inputs.length===2);
 assert.deepEqual(inputs[1],[{role:'user',content:'PERSONAL FIRST'},{role:'assistant',content:'ANSWER 1'},{role:'user',content:'PERSONAL FOLLOW UP'}],'follow-up uses own canonical history with roles');
 assert.equal(p.row().querySelector('.legacy-draft'),undefined,'assistant history cannot use flattening editor');
 draft(p.row(),'STOP THIS');send(p);await p.wait(()=>inputs.length===3);const hint=p.row().querySelector('.reply-thinking');
 assert.ok(hint&&!hint.hidden,'pending reply appears beside its own saved turn');
 assert.equal(hint.textContent,'Thinking…');assert.equal(p.node('status').textContent,'','progress is not duplicated above the page');
 assert.ok(p.row().children.indexOf(hint)>p.row().children.indexOf(p.row().querySelector('.reply-history')!));
 const stop=p.row().querySelector('.reply-stop')!;assert.equal(stop.disabled,false,'Stop stays usable while Working');p.click(stop);await p.wait(()=>signal!.aborted);assert.match(p.node('status').textContent,/Stopping/);assert.equal(hint.hidden,true,'stopping retires the inline thinking state');assert.equal(p.row().querySelector('.reply-send')!.disabled,true);
 finish({ok:true,text:'LATE UNSAVED ANSWER'});await p.wait(()=>p.node('status').textContent.startsWith('Stopped.'));assert.equal(p.row().querySelectorAll('.message-body').length,5);assert.equal(p.row().all().some(n=>n.textContent.includes('LATE UNSAVED')),false);
 p.row().querySelector('input')!.value='Reply title';p.click(p.row().querySelector('.save-title')!);await p.wait(()=>p.node('status').textContent==='Title saved.');assert.equal(p.row().querySelectorAll('.message-body').length,5,'title edit preserves assistant turns');
 p.click(p.node('logout'));p.node('logout').onclick!();await p.wait(()=>p.node('status').textContent==='Signed out on this page.');assert.equal(fixture.network.filter(n=>n==='/logout').length,1,'double sign-out does not race a newer session');const reopened=await fixture.page();await reopened.signIn();assert.equal(reopened.row().dataset.localDraft,'true');assert.deepEqual(reopened.savedRow().querySelectorAll('.message-body').map(n=>n.textContent),['PERSONAL FIRST','ANSWER 1','PERSONAL FOLLOW UP','ANSWER 2','STOP THIS'],'fresh sign-in renders exact canonical text');assert.equal(reopened.savedRow().querySelector('input')!.value,'Reply title');assert.equal(reopened.savedRow().all().filter(n=>n.textContent==='Reply was shortened').length,1,'fresh page preserves the length notice after title edit and subsequent send');
 const fs=await import('node:fs/promises'),path=await import('node:path'),saved=JSON.parse(await fs.readFile(path.join(fixture.f.personal,'conversations/user.json'),'utf8'));assert.ok(saved.conversations[0].projectId,'Project association persists');for(const m of saved.conversations[0].messages)assert.deepEqual(Object.keys(m).sort(),m.role==='assistant'?['completionReason','content','createdAt','id','role']:['content','createdAt','id','role']);
 const {seedLocalStores}=await import('./contentLayout.fixture.js'),{captureDataRoot}=await import('./backupCapture.js'),{qualifyRestoredRoot}=await import('./restoreQualification.js'),{execFile}=await import('node:child_process'),{promisify}=await import('node:util');
 await seedLocalStores(fixture.f.root,fixture.f.personal,true);const top=path.dirname(fixture.f.root),staged=await captureDataRoot(fixture.f.root,{temporaryRoot:top,captureIdentity:async work=>{const fence=await fixture.f.identity.beginBackupCapture(fixture.f.root);try{await fence.wait(work());}finally{fence.release();}}});
 const output=path.join(top,'page-backup'),restored=path.join(top,'page-restored'),run=promisify(execFile),env={PATH:process.env.PATH,HOME:top,TMPDIR:top,ZEROOS_DATA_ROOT:staged.dataRoot,ZEROOS_BACKUP_ORIGINAL_ROOT:fixture.f.root,ZEROOS_BACKUP_STAGING_ROOT:staged.stagingRoot,ZEROOS_BACKUP_CAPTURED_AT:staged.capturedAt};
 await run('/bin/bash',['scripts/backup-zeroos-data.sh','--output',output],{cwd:process.cwd(),env,timeout:30000});await run('python3',['-B','scripts/backup_inventory.py','verify',output],{env,timeout:10000});await run('python3',['-B','scripts/backup_inventory.py','restore',output,restored],{env,timeout:10000});
 const restoredFile=path.join(restored,'ZeroOS',path.relative(fixture.f.root,fixture.f.personal),'conversations/user.json'); // ruling 21: the person's own partition
 assert.deepEqual(await fs.readFile(restoredFile),await fs.readFile(path.join(fixture.f.personal,'conversations/user.json')),'actual page-saved reply bytes survive staged restore');
 const manifest=await fs.readFile(path.join(output,'MANIFEST.sha256'),'utf8'),{createHash}=await import('node:crypto');const qualification=await qualifyRestoredRoot({root:path.join(restored,'ZeroOS'),temporaryPath:restored,backupName:'page-backup',manifestBytes:manifest,recoveryPoint:{backupSchemaVersion:'3',manifestSha256:createHash('sha256').update(manifest).digest('hex'),createdAt:staged.capturedAt,includedRuntime:false,runtimeExcludedByDefault:true,modelsExcluded:true,lifecycleMarkerExcluded:true}});assert.equal(qualification.offlinePromotion?.contract,'zeroos-protected-checkpoint-v2','current reader qualifies actual page-saved replies');
 // Fresh processes use the actual owning reader and selected-source fingerprint.
 const restoredRoot=path.join(restored,'ZeroOS'),source=process.cwd();
 const freshCode=`import fs from 'node:fs'; const c=await import(${JSON.stringify(path.join(source,'server/conversations.ts'))});const p=await import(${JSON.stringify(path.join(source,'src/lib/zeroos/product05ChatState.ts'))});const w=c.validatePersonalWorkspace(JSON.parse(fs.readFileSync(${JSON.stringify(restoredFile)},'utf8')));console.log(JSON.stringify(w.conversations.flatMap(c=>c.messages.map(p.savedCompletion))));`;
 const fresh=await run(process.execPath,['--import',path.join(source,'node_modules/tsx/dist/loader.mjs'),'--input-type=module','-e',freshCode],{cwd:source,env,timeout:15000});assert.deepEqual(JSON.parse(fresh.stdout),['unknown','length','unknown','eos','unknown']);
 const receipt=path.join(top,'completion-receipt.json');await fs.writeFile(receipt,JSON.stringify(qualification));
 const python=`import sys,json;sys.path.insert(0,sys.argv[1]+'/scripts');import content_layout as c;import restore_promotion as rp
root,receipt=sys.argv[2:4];v=json.load(open(receipt));cap=c.reader_capability(sys.argv[1]);c.validate_inventory(root);assert cap['readerFingerprint']==v['offlinePromotion']['content']['readerFingerprint'];wrong=dict(cap,readerFingerprint='0'*64)
try:rp.compatible_checkpoint(root,v,reader={'content':wrong},manifest_sha=v['recoveryPoint']['manifestSha256'])
except rp.PromotionError:pass
else:raise AssertionError('mismatched selected reader admitted')
print('PASS Python integrity and exact TS/Python fingerprint; mismatched selected reader refused')`;
 assert.match((await run('python3',['-B','-c',python,source,restoredRoot,receipt],{env,timeout:10000})).stdout,/PASS/);
 const predecessor=process.env.ZEROOS_PREDECESSOR_SOURCE;
 if(predecessor){
  const oldCode=`const {qualifyRestoredRoot}=await import(${JSON.stringify(path.join(predecessor,'server/restoreQualification.ts'))});console.log(JSON.stringify(await qualifyRestoredRoot(${JSON.stringify({root:restoredRoot,temporaryPath:restored,backupName:'page-backup',manifestBytes:manifest,recoveryPoint:qualification.recoveryPoint})})));`;
  const old=JSON.parse((await run(process.execPath,['--import',path.join(predecessor,'node_modules/tsx/dist/loader.mjs'),'--input-type=module','-e',oldCode],{cwd:predecessor,env,timeout:15000})).stdout);assert.equal(old.overall,'FAIL');assert.equal(old.offlinePromotion,undefined);assert.ok(old.services.some((s:{service:string;status:string})=>s.service==='Personal content'&&s.status==='FAIL'));
  const oldPython=`import sys,json;sys.path.insert(0,sys.argv[1]+'/scripts');import content_layout as c;import restore_promotion as rp
root,receipt=sys.argv[2:4];v=json.load(open(receipt));cap=c.reader_capability(sys.argv[1]);c.validate_inventory(root);assert cap['readerFingerprint']!=v['offlinePromotion']['content']['readerFingerprint']
try:rp.compatible_checkpoint(root,v,reader={'content':cap},manifest_sha=v['recoveryPoint']['manifestSha256'])
except rp.PromotionError:print('PASS actual predecessor selected-reader refusal')
else:raise AssertionError('predecessor accepted a forward receipt')`;
  assert.match((await run('python3',['-B','-c',oldPython,predecessor,restoredRoot,receipt],{env,timeout:10000})).stdout,/PASS/);
 }
 const originalBytes=await fs.readFile(restoredFile);await fs.writeFile(restoredFile,Buffer.concat([originalBytes,Buffer.from(' ')]));
 await assert.rejects(run('python3',['-B','-c',`import sys;sys.path.insert(0,sys.argv[1]+'/scripts');import content_layout as c;c.validate_inventory(sys.argv[2])`,source,restoredRoot],{env,timeout:10000}),'inventory mismatch must refuse even semantically equivalent changed bytes');
 const changed=await qualifyRestoredRoot({root:restoredRoot,temporaryPath:restored,backupName:'changed',manifestBytes:manifest,recoveryPoint:qualification.recoveryPoint});assert.equal(changed.overall,'FAIL');assert.equal(changed.offlinePromotion,undefined);await staged.cleanup();

});
test('compiled page never renders answer when final publication fails',async t=>{
 let entered!:()=>void,finish!:(v:{ok:boolean;text:string})=>void;const ready=new Promise<void>(r=>entered=r);t.after(async()=>{finish?.({ok:false,text:''});await new Promise(r=>setImmediate(r));});const fixture=await personalPageFixture(t,async()=>{entered();return new Promise(r=>finish=r);}),p=await fixture.enrolled();
 p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);draft(p.row(),'question');send(p);await ready;
 const fs=await import('node:fs/promises'),rename=fs.default.rename.bind(fs.default);const fault=t.mock.method(fs.default,'rename',async(...a:Parameters<typeof fs.default.rename>)=>{if(String(a[1]).endsWith('/conversations/user.json'))throw Error('PRIVATE SAVE ERROR');return rename(...a);});finish({ok:true,text:'UNSAVED PRIVATE ANSWER'});
 await p.wait(()=>p.node('status').textContent.startsWith('No reply was saved'));fault.mock.restore();assert.equal(p.row().all().some(n=>/UNSAVED PRIVATE ANSWER|PRIVATE SAVE ERROR/.test(n.textContent)),false);assert.equal(p.node('content').hidden,false,'generation failure does not log out');
});
test('compiled page requires explicit recovery after lost turn save and never replays it',async t=>{
 let calls=0;const fixture=await personalPageFixture(t,async()=>{calls++;return {ok:true,text:'answer'};}),p=await fixture.enrolled();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 fixture.loseNextSave();draft(p.row(),'saved but receipt lost');send(p);await p.wait(()=>p.node('status').textContent.includes('Refresh saved history'));assert.equal(calls,0,'uncertain save cannot dispatch');assert.equal(p.node('content').hidden,true,'uncertain save hides private content until fresh context');assert.equal(p.node('texts').children.length,0);assert.equal(p.node('login').textContent,'Retry connection');
 p.click(p.node('login'));await p.wait(()=>p.node('status').textContent.startsWith('Saved history refreshed'));assert.equal(calls,0,'retry reads canonical state without replay');assert.equal(p.row().querySelectorAll('.message-body').length,1);assert.equal(p.row().querySelector('.reply-draft')!.value,'','canonical matching message clears the uncertain draft');
});
test('pagehide fences late reply from a fresh signed-in page without replay',async t=>{
 // better-chats-1: pagehide now detaches the run instead of cancelling it, so the old page's /chat handler (and its
 // ordinary-operations lease, released in the handler's finally) can outlive the test body. Wait for it before teardown.
 const {ordinaryOperations}=await import('./ordinaryOperations.js');
 let entered!:()=>void,finish!:(v:{ok:boolean;text:string})=>void;const ready=new Promise<void>(r=>entered=r);t.after(async()=>{finish?.({ok:false,text:''});await new Promise(r=>setImmediate(r));for(const end=Date.now()+10000;ordinaryOperations.hasWork()&&Date.now()<end;)await new Promise(r=>setTimeout(r,10));assert.equal(ordinaryOperations.hasWork(),false,'detached /chat handler settles before teardown');});const fixture=await personalPageFixture(t,async()=>{entered();return new Promise(r=>finish=r);}),p=await fixture.enrolled();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);draft(p.row(),'old page question');send(p);await ready;
 p.events.get('pagehide')!();const reopened=await fixture.page();await reopened.signIn();finish({ok:true,text:'OLD PAGE ANSWER'});await new Promise(r=>setTimeout(r,30));assert.equal(reopened.node('content').all().some(n=>n.textContent.includes('OLD PAGE ANSWER')),false);assert.equal(fixture.network.filter(n=>n==='/chat').length,1,'fresh page does not replay');assert.equal(reopened.node('content').hidden,false);
});

test('Stop during turn save prevents provider dispatch and keeps the saved question',async t=>{
 let calls=0;const fixture=await personalPageFixture(t,async()=>{calls++;return {ok:true,text:'no'};}),p=await fixture.enrolled();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 const gate=fixture.pauseNextSave();draft(p.row(),'stop before dispatch');send(p);await gate.started;const stop=p.row().querySelector('.reply-stop')!;assert.equal(stop.disabled,false);p.click(stop);gate.release();await p.wait(()=>p.node('status').textContent==='Message saved. No reply was started.');assert.equal(calls,0);assert.equal(fixture.network.filter(n=>n==='/chat').length,0);assert.equal(p.row().querySelectorAll('.message-body').length,1);
});
test('not-ready reply shows actionable state without reenrollment or replay',async t=>{
 let calls=0;const fixture=await personalPageFixture(t,async()=>{calls++;return {ok:true,text:'no'};}),p=await fixture.enrolled();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);ready=false;
 try{draft(p.row(),'not ready');send(p);await p.wait(()=>p.node('status').textContent.includes('model is not ready'));assert.equal(p.node('content').hidden,false);assert.equal(p.row().querySelectorAll('.message-body').length,1);assert.equal(calls,0);}finally{ready=true;}
 await new Promise(r=>setTimeout(r,10));assert.equal(calls,0,'readiness change cannot replay');
});
test('default-closed page keeps Send disabled while legacy text remains usable',async t=>{
 const fixture=await personalPageFixture(t),p=await fixture.enrolled();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);draft(p.row(),'no activation');assert.equal(p.row().querySelector('.reply-send')!.disabled,true);assert.equal(p.row().querySelector('.save-text')!.disabled,false);assert.equal(fixture.network.includes('/chat'),false);
});
test('revision conflict retains the draft and requires fresh history before explicit send',async t=>{
 let calls=0;const fixture=await personalPageFixture(t,async()=>{calls++;return {ok:true,text:'answer after refresh'};}),p=await fixture.enrolled();p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 const fs=await import('node:fs/promises'),path=await import('node:path'),file=path.join(fixture.f.personal,'conversations/user.json'),current=JSON.parse(await fs.readFile(file,'utf8'));current.revision++;await fs.writeFile(file,JSON.stringify(current));
 draft(p.row(),'keep this draft');send(p);await p.wait(()=>p.node('status').textContent.includes('Refresh saved history')||p.node('content').hidden);assert.equal(p.node('content').hidden,false,'revision conflict is not authentication loss');assert.equal(p.row().querySelector('.reply-send')!.disabled,true,'uncertain turn cannot be replayed before refresh');assert.equal(calls,0);
 p.click(p.node('reload'));await p.wait(()=>p.node('status').textContent.startsWith('Saved history refreshed'));assert.equal(p.row().querySelector('.reply-draft')!.value,'keep this draft','uncommitted draft survives revision recovery');assert.equal(calls,0);send(p);await p.wait(()=>p.node('status').textContent==='Saved.');assert.equal(calls,1);assert.equal(p.row().querySelectorAll('.message-body').length,2);
});

 test('normal Chat parity: repeated New chat is transient and first Send names and persists exactly once',async t=>{
 let calls=0;const fixture=await personalPageFixture(t,async()=>{calls++;return {ok:true,text:'answer'};}),p=await fixture.enrolled();
 const before=await fixture.request('GET','/conversations?access=user');
 p.click(p.node('create-text'));await p.wait(()=>p.node('texts').children.length===1&&!p.node('create-text').disabled);
 p.click(p.node('create-text'));await p.wait(()=>!p.node('create-text').disabled);
 assert.equal(p.node('texts').children.length,1,'one unsaved draft');
 const empty=await fixture.request('GET','/conversations?access=user');assert.deepEqual(empty.workspace,before.workspace,'New chat does not write canonical state');
 const text='First message supplies the deterministic title with more than forty eight characters';draft(p.row(),text);send(p);await p.wait(()=>p.node('status').textContent==='Saved.');
 const saved=await fixture.request('GET','/conversations?access=user');assert.equal(saved.workspace.conversations.length,1);assert.equal(saved.workspace.conversations[0].title,text.slice(0,48));assert.equal(calls,1);
 draft(p.row(),'Second message must keep the title');send(p);await p.wait(()=>p.node('status').textContent==='Saved.'&&calls===2);
 assert.equal((await fixture.request('GET','/conversations?access=user')).workspace.conversations[0].title,text.slice(0,48));
 });

test('initial and remembered-session checks show loading without a sign-in form or private history',async t=>{
 let checks=0;const fixture=await personalPageFixture(t,undefined,{onResumeCheck:node=>{checks++;assert.equal(node('signin').hidden,true);assert.equal(node('content').hidden,true);assert.match(node('status').textContent,/Checking remembered/);}});
 const p=await fixture.enrolled();p.click(p.node('create-text'));assert.equal(p.node('texts').children.length,1);
 const reopened=await fixture.page();await reopened.wait(()=>!reopened.node('content').hidden);assert.equal(reopened.node('signin').hidden,true);assert.equal(reopened.node('texts').children.length,1);assert.equal(reopened.row().dataset.localDraft,'true','a new blank composer is not durable history');assert.equal(checks,2);
});

test('saved single-user chat Rename uses title-only writer and preserves every message field',async t=>{
 const f=await personalPageFixture(t),p=await f.enrolled();p.click(p.node('create-text'));
 const note=p.row().querySelector('.legacy-draft')!;note.value='Stored note';p.click(p.row().querySelector('.save-text')!);await p.wait(()=>p.node('status').textContent==='Text saved.');
 const before=(await f.request('GET','/conversations?access=user')).workspace.conversations[0];p.row().querySelector('input')!.value='Renamed note';p.click(p.row().querySelector('.save-title')!);await p.wait(()=>p.node('status').textContent==='Title saved.');
 const after=(await f.request('GET','/conversations?access=user')).workspace.conversations[0];assert.equal(after.title,'Renamed note');assert.deepEqual(after.messages,before.messages);assert.equal(f.network.includes('/chat'),false);
});

test('compiled own chat lifecycle keeps one canonical history, pins, hides editing and restores without replay',async t=>{
 let calls=0;const f=await personalPageFixture(t,async()=>{calls++;return {ok:true,text:'answer'};}),p=await f.enrolled();p.click(p.node('create-text'));draft(p.row(),'Lifecycle question');send(p);await p.wait(()=>p.node('status').textContent==='Saved.');
 p.click(p.row().querySelector('.chat-pin')!);await p.wait(()=>p.node('status').textContent==='Chat pinned.');assert.equal(p.row().dataset.pinned,'true');
 p.click(p.row().querySelector('.chat-archive')!);await p.wait(()=>p.node('status').textContent==='Chat archived.');assert.equal(p.row().dataset.state,'archived');assert.ok(!p.row().querySelector('.save-title'));assert.equal(p.row().querySelector('.reply-send')!.disabled,true);
 p.click(p.row().querySelector('.chat-restore')!);await p.wait(()=>p.node('status').textContent==='Chat restored.');assert.equal(p.row().dataset.state,'active');assert.equal(calls,1);
 p.row().querySelector('.chat-delete')!.dataset.deleteConfirmed='true';p.click(p.row().querySelector('.chat-delete')!);await p.wait(()=>p.node('status').textContent==='Chat moved to Recently Deleted.');assert.equal(p.row().dataset.state,'deleted');
 const {purgeClock}=await import('./purgeClock.js');t.mock.method(purgeClock,'authority',async()=>null);p.click(p.row().querySelector('.chat-restore')!);await p.wait(()=>p.node('status').textContent.includes('Ask the admin to confirm'));assert.equal(p.node('content').hidden,false,'clock refusal does not sign out');assert.equal(calls,1);assert.equal(p.row().querySelectorAll('.message-body').length,2);
});

test('Personal browser observes its own memory queue and keeps Stop available',async t=>{
 const {setPersonalPreparation}=await import('./chatRequests.js');
 let resume!:()=>void;
 const hold=new Promise<void>(resolve=>{resume=resolve;});
 t.after(()=>resume());
 const fixture=await personalPageFixture(t,async(signal,context)=>{
  setPersonalPreparation(context,'waiting','memory');
  await hold;signal.throwIfAborted();setPersonalPreparation(context,false);
  return {ok:true,text:'The queued answer',completionReason:'eos'};
 });
 const page=await fixture.enrolled();page.click(page.node('create-text'));draft(page.row(),'A queued question');send(page);
 await page.wait(()=>page.row().querySelector('.reply-thinking')?.textContent==='Waiting for memory to free up…');
 const hint=page.row().querySelector('.reply-thinking')!;
 assert.equal(hint.hidden,false);assert.equal(page.row().querySelector('.reply-stop')?.disabled,false);
 resume();await page.wait(()=>page.node('status').textContent==='Saved.');
 assert.deepEqual(page.row().querySelectorAll('.message-body').map(node=>node.textContent),['A queued question','The queued answer']);
 assert.equal(page.row().querySelector('.reply-thinking'),undefined);
});

test('signed Personal Send and recovered status show model selection guidance without saving a reply', async t => {
  const fs = await import('node:fs/promises');
  const path = await import('node:path');
  const {writeFixture} = await import('./firstRunModel.fixture.js');
  const modelLibrary = await import('./modelLibrary.js');
  const {requireApprovedMacModels, roleBoundPersonalText} = await import('./roleModels.js');
  const {PERSONAL_MODEL_SELECTION_COPY} = await import('../shared/contracts/personalReply.js');
  requireApprovedMacModels();
  const personalText = roleBoundPersonalText('chat');
  let dispatches = 0, bytesAtDispatch: Buffer | undefined, refusal: unknown;
  const fixture = await personalPageFixture(t, async (signal, context) => {
    dispatches++;
    try {
      bytesAtDispatch = await fs.readFile(file);
      return await personalText([...context.personalMessages!], signal, () => {});
    } catch (error) { refusal = error; throw error; }
  });
  const sources = path.join(path.dirname(fixture.f.root), 'models');
  const model = path.join(sources, 'example');
  await writeFixture(model, 'Example');
  const library = modelLibrary.createModelLibrary({
    configurationDirectory: () => path.join(path.dirname(fixture.f.root), 'model-preferences'),
    builtInSources: async () => [{directory: sources}], restrictedRoots: async () => ({}), volumeForPath: async () => null,
  });
  t.mock.module('./modelLibrary.js', {namedExports: {...modelLibrary, resolveModelSelection: library.resolveModelSelection}});
  const page = await fixture.enrolled();
  const file = path.join(fixture.f.personal, 'conversations/user.json');
  const cases = ['PERSONAL_MODEL_MISSING', 'PERSONAL_MODEL_UNAVAILABLE'] as const;
  for (const [index, code] of cases.entries()) {
    if (code === 'PERSONAL_MODEL_UNAVAILABLE') {
      const row = (await library.getModelLibrary()).models.find(entry => entry.name === 'Example')!;
      await library.updateModelLibrary({action: 'approve', modelId: row.id}, () => {});
      await library.updateModelLibrary({action: 'assign', role: 'chat', modelId: row.id}, () => {});
      await fs.rename(model, path.join(sources, 'moved'));
      fixture.loseNextChatReply();
    }
    const message = PERSONAL_MODEL_SELECTION_COPY[code];
    draft(page.row(), 'Test question ' + index);
    send(page);
    if (code === 'PERSONAL_MODEL_UNAVAILABLE') {
      await page.wait(() => page.node('status').textContent.includes('Refresh saved history'));
      page.click(page.node('login'));
    }
    await page.wait(() => page.node('status').textContent === message ||
      page.node('status').textContent.startsWith('No reply was saved.'));
    assert.ok(refusal instanceof modelLibrary.ModelLibraryError, String((refusal as Error)?.stack));
    assert.equal(refusal.selectionIssue, index === 0 ? 'missing' : 'unavailable');
    assert.equal(page.node('status').textContent, message);
    const request = fixture.requests.filter(request => request.url === '/chat').at(-1)!.body as {requestId: string};
    const target = '/chat/requests?requestId=' + request.requestId;
    if (code === 'PERSONAL_MODEL_UNAVAILABLE') assert.ok(fixture.network.includes(target), 'recovery reads the terminal status');
    const snapshot = await fixture.request('GET', target);
    assert.equal(snapshot.status, 'failed');
    assert.equal(snapshot.message, message);
    assert.deepEqual(snapshot.result, {ok: false, completionReason: 'failed', code});
    assert.equal(snapshot.assistant, undefined);
    await assert.rejects(fixture.request('POST', '/chat', request), {code, message});
    assert.equal(dispatches, index + 1, 'replaying the request does not retry the model');
    assert.deepEqual(await fs.readFile(file), bytesAtDispatch);
  }
});
