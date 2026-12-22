import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFile} from 'node:fs/promises';
/**
 * zer0a-gates (Owner, 17 Nov): per-area managed automatic saving is removed, client and server.
 * 'Approve for me' is client-only and uses the same approve + merge gates as Review; there is one apply path.
 */
const {coding,fixture,fs,path,git}=await import('./codingBuild.fixture.js');
const {legacyConsent,chat,turn,script}=await import('./managedAutoSave.fixture.js');
const permissions=await import('./permissions.js');

test('(a) a folder with an OLD stored auto-save consent now waits for Review; only approve then merge applies it',async()=>{
 const f=await fixture();const consent=await legacyConsent('old-consent');
 const id=await chat('old-consent-chat');const {project,issued}=await turn(id,'old-consent');script('<p>draft</p>\n');
 const before=await git(project.realPath,'rev-parse','HEAD');
 // The old record still loads (no crash on old stored data) and is never consulted.
 const stored=JSON.parse(await fs.readFile(path.join(f.root,'permissions/store.json'),'utf8'));
 assert.ok(stored.autoSaveConsents.some((c:{id:string;revokedAt:number|null})=>c.id===consent.id&&c.revokedAt===null));
 assert.equal((await permissions.status()).policy.merge,'human-approved-only');
 const task=await coding.submitConversationCodingTask(issued.reservation,false);
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));
 assert.notEqual(task.build?.version,4,'no managed save intent');assert.equal(task.savedVersion??null,null);
 assert.equal(await git(project.realPath,'rev-parse','HEAD'),before,'nothing applied without Review');
 // Merge without the human approval gate is refused.
 await assert.rejects(coding.mergeTask(task.id,task.binding!.digest),/approv/i);
 assert.equal(await git(project.realPath,'rev-parse','HEAD'),before);
 const approved=await coding.reviewTask(task.id,'approve','',task.binding!.digest);
 const merged=await coding.mergeTask(task.id,approved.binding!.digest);
 assert.equal(merged.status,'merged',JSON.stringify(merged.error));assert.notEqual(await git(project.realPath,'rev-parse','HEAD'),before);
});

test('(b) legacy controls cannot turn old consents into current automatic-save permission',async()=>{
 const routes=await readFile(new URL('./routes/coding.ts',import.meta.url),'utf8');
 assert.doesNotMatch(routes,/managed-autosave/);
 // The only route that reaches mergeTask is the confirmed Merge Gate.
 const merges=routes.split('\n').filter(l=>/codingAgent\.mergeTask\(/.test(l));assert.equal(merges.length,1);
 assert.match(routes,/Merge Gate requires explicit confirmation/);
 const catalog=await permissions.readSessionSaveCatalog();
 assert.equal(catalog.other.length,0);assert.equal(catalog.defaultSetting?.canDisable??false,false);
 assert.match(routes,/\/coding\/scoped-save[^\n]*consents:\[\][^\n]*410/,'scoped-save route closed: no consent reported, POST refused');
 assert.equal('managedAutoSaveControl' in coding,false);assert.equal('getManagedAutoSave' in coding,false);
 assert.equal('setManagedAutoSave' in permissions,false);assert.equal('setScopedSave' in coding,false);
});

test('(c) a Git project with a STORED scoped-save consent waits for Review; only approve then merge applies it',async()=>{
 const {setup,enable,script:scopedScript}=await import('./scopedSave.fixture.js');
 const f=await setup();await enable(f);const head=await git(f.repo,'rev-parse','HEAD');
 assert.ok((await permissions.scopedSaveStatus()).consents.some(c=>c.revokedAt===null),'old consent still loads');
 scopedScript('<p>scoped</p>\n');
 const task=await coding.createCodingBuildTask({projectId:f.project.id,prompt:'Update'});
 assert.equal(task.status,'review_ready',JSON.stringify(task.error));assert.equal(task.build?.version,5);
 assert.equal(task.build?.version===5?task.build.saveIntent:'x',null,'no scoped save intent');assert.equal(task.savedVersion??null,null);
 assert.equal(await git(f.repo,'rev-parse','HEAD'),head);assert.equal(await fs.readFile(path.join(f.repo,'index.html'),'utf8'),'<p>before</p>\n');
 await assert.rejects(coding.mergeTask(task.id,task.binding!.digest),/approv/i);
 const approved=await coding.reviewTask(task.id,'approve','',task.binding!.digest,true);const merged=await coding.mergeTask(task.id,approved.binding!.digest);
 assert.equal(merged.status,'merged',JSON.stringify(merged.error));
});

// ---- CR note: guards for OLD saved records (ported from the deleted managedAutoSave* suites onto legacy fixtures) ----
const {legacyConsent:writeConsent}=await import('./managedAutoSave.fixture.js');
/** Rewrites a finished conversation task into the exact v4 durable form a pre-removal build left behind. */
async function legacyV4(key:string,phase:'applying'|'saved'){
 const f=await fixture();const consent=await writeConsent(key);const id=await chat(key+'-chat');const {project,issued}=await turn(id,key);script('<p>legacy</p>\n');
 const task=await coding.submitConversationCodingTask(issued.reservation,false);assert.equal(task.status,'review_ready');
 const root=(await (await import('./config.js')).readConfig()).dataRoot,file=path.join(root,'coding/store.json'),raw=JSON.parse(await fs.readFile(file,'utf8'));
 const row=raw.tasks.find((t:{id:string})=>t.id===task.id);const hex='a'.repeat(64),now=Date.now();
 const allocationKey=project.buildCreated?.version===2?project.buildCreated.managed!.allocationKey:hex;
 const head=await git(project.realPath,'rev-parse','HEAD'),tree=await git(project.realPath,'rev-parse','HEAD^{tree}');
 row.build={...row.build,version:4,seed:null,saveIntent:{version:1,consent,consentDigest:hex,projectId:project.id,allocationKey,grantDigest:hex,peRevision:1},
  saveAttempt:{version:1,id:'asa_00000000-0000-4000-8000-000000000001',authorization:{kind:'managed-standing-consent',consentId:consent.id,consentDigest:hex,peRevision:1,authorizedAt:now},
   candidateDigest:row.binding.digest,claimedAt:now,finishedAt:phase==='saved'?now:null,phase,effects:'possible',savedVersion:phase==='saved'?{commit:head,parent:head,tree}:null,reason:null,detail:null}};
 if(phase==='applying')row.status='applying';else{row.status='merged';row.savedVersion={commit:head,parent:head,tree};row.mergedAt=now;}
 await fs.writeFile(file,JSON.stringify(raw,null,2)+'\n');
 return {f,file,id:task.id,row};
}
test('legacy guard: a persisted in-progress v4 save is observed as UNKNOWN and never dispatched or rewritten',async()=>{
 const {file,id,row}=await legacyV4('legacy-unknown','applying');const before=await fs.readFile(file,'utf8');
 const page=await coding.getCodingBuildTaskPage(id);assert.equal(page.task?.save?.state,'unknown');
 // CR RQ2: restored from managedAutoSaveFaults.test.ts @d994e46 (exact refusal, discard included).
 await assert.rejects(coding.discardTask(id),/settled with Review interruption/);await assert.rejects(coding.reviewTask(id,'approve','',row.binding.digest),/settled with Review interruption/);await assert.rejects(coding.mergeTask(id,row.binding.digest));
 await coding.getCodingBuildTaskPage(id);assert.equal(await fs.readFile(file,'utf8'),before,'observation never dispatches or rewrites');
});
test('legacy guard: Build observation still refuses v4 records to clients without version 2',async()=>{
 const {id}=await legacyV4('legacy-obs','saved');
 // CR RQ2: restored O1 cases from managedAutoSaveRun60.test.ts @d994e46. A plain v2 record in the same store is the legacy row.
 const plainChat=await chat('legacy-obs-plain'),plain=await turn(plainChat,'legacy-obs-plain');script('<p>plain</p>\n');
 const legacy=await coding.submitConversationCodingTask(plain.issued.reservation,false);assert.equal(legacy.build?.version,2);
 await coding.assertBuildObservationVersion(null,[legacy.id]);
 await coding.assertBuildObservationVersion('2',[id,legacy.id]);
 await assert.rejects(coding.assertBuildObservationVersion(null,[id]),(e:unknown)=>e instanceof coding.CodingControlRefusal&&e.status===409);
 await assert.rejects(coding.assertBuildObservationVersion(null,[legacy.id,id]),(e:unknown)=>e instanceof coding.CodingControlRefusal&&e.status===409&&/out of date/.test(e.message));
 await assert.rejects(coding.assertBuildObservationVersion('4',[legacy.id]),(e:unknown)=>e instanceof coding.CodingControlRefusal&&e.status===400);
});
test('legacy guard: backup dependency description still verifies with an old v4 saved record',async()=>{
 const {row}=await legacyV4('legacy-backup','saved');const deps=await coding.describeManagedDependencies();
 // CR RQ2: restored from managedAutoSave.test.ts @d994e46: the legacy project is still a backup dependency location.
 assert.ok(deps.locations.some(l=>l.codingProjectId===row.projectId));await deps.verify();
});
