import assert from 'node:assert/strict';import {test} from 'node:test';
import {coding,fixture,fs,path,home,permissions} from './codingBuild.fixture.js';
test('managed dependency capture declares primary bundles and external exclusions without claiming worktree coverage',async()=>{
 const fixtureRoot=await fixture();const state=await coding.getManagedArea();await coding.managedAreaControl({version:1,operationId:'capture-area',expectedPeRevision:state.peRevision,op:'allow',parent:'home'});const area=(await permissions.readManagedArea()).area!;
 const project=await coding.allocateManagedLocation({area,access:'user',conversationId:'capture-chat'},async p=>p);
 const owner=coding as unknown as {describeManagedDependencies?:()=>Promise<any>};assert.equal(typeof owner.describeManagedDependencies,'function');
 const description=await owner.describeManagedDependencies!();assert.equal(description.locations.length,1);assert.equal(description.locations[0].codingProjectId,project.id);assert.equal(description.external.length,1);
 const capture=await import('./managedCapture.js');const staging=await fs.mkdtemp(path.join(home,'capture-'));await fs.cp(fixtureRoot.root,staging,{recursive:true});const manifest=await capture.writeManagedCapture(staging,description);assert.equal(manifest.locations.length,1);assert.equal(manifest.failed.length,0);assert.equal(manifest.excluded.length,0);assert.ok(manifest.bytes>0);await capture.validateManagedCapture(staging);
 const bundle=path.join(staging,manifest.locations[0].bundle.path);await fs.rename(bundle,bundle+'-retained');await assert.rejects(capture.validateManagedCapture(staging),/ENOENT|missing|unavailable/);await fs.symlink(bundle+'-retained',bundle);await assert.rejects(capture.validateManagedCapture(staging),/Unsafe/);await fs.unlink(bundle);await fs.link(bundle+'-retained',bundle);await assert.rejects(capture.validateManagedCapture(staging),/Unsafe/);await fs.unlink(bundle);await fs.rename(bundle+'-retained',bundle);await fs.appendFile(bundle,'tamper');await assert.rejects(capture.validateManagedCapture(staging),/integrity|changed|hash/i);
});
test('captured primary can seed with its original paths absent; source records remain unchanged',async()=>{
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'adopt-area-'));const area=(await coding.managedAreaControl({version:1,operationId:'adopt-area',expectedPeRevision:0,op:'allow',parent:{path:parent}})).area;
 const project=await coding.allocateManagedLocation({area,access:'user',conversationId:'adopt-source'},async p=>p);
 const {captureDataRoot}=await import('./backupCapture.js');const staged=await captureDataRoot(f.root,{temporaryRoot:home});const capture=await import('./managedCapture.js'),manifest=(await capture.validateManagedCapture(staged.dataRoot))!;
 const before=await fs.readFile(path.join(staged.dataRoot,'coding/store.json'));await fs.rename(area.path,area.path+'-absent');
 const seed=await coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,project.id,'adopt-test');assert.equal(seed.seed.source.kind,'capture');assert.ok(seed.files.length);await seed.verify();assert.deepEqual(await fs.readFile(path.join(staged.dataRoot,'coding/store.json')),before);
});
test('capture preserves failed/ready/approved heads, excludes an unrepresentable failed head, and restores without original paths',async()=>{
 const f=await fixture(),{sourceBuild}=await import('./seedScenario.fixture.js');const failed=await sourceBuild('failed','failed'),ready=await sourceBuild('review_ready','ready'),approved=await sourceBuild('approved','approved'),excluded=await sourceBuild('failed','excluded');
 await fs.symlink('/unavailable/never-read',path.join(excluded.task.worktreePath!,'app/unsafe'));
 const {captureDataRoot}=await import('./backupCapture.js'),capture=await import('./managedCapture.js');const staged=await captureDataRoot(f.root,{temporaryRoot:home});const manifest=(await capture.validateManagedCapture(staged.dataRoot))!;
 assert.equal(manifest.locations.length,4);assert.deepEqual(manifest.failed.map(f=>f.taskId),[failed.task.id]);assert.deepEqual(manifest.excluded.map(f=>f.taskId),[excluded.task.id]);assert.equal(staged.managedCoverage?.excluded,1);
 const code=await fs.readFile(path.join(staged.dataRoot,'coding/store.json')),runtime=await fs.readFile(path.join(staged.dataRoot,'agent-sessions/store.json'));
 await fs.rename(failed.area!.path,failed.area!.path+'-absent');await fs.rename(path.dirname(failed.task.worktreePath!),path.dirname(failed.task.worktreePath!)+'-absent');
 for(const source of [failed,ready,approved]){const seed=await coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,source.project.id,'restored-'+source.task.id);assert.ok(seed.files.some(f=>f.path==='app/index.js'));await seed.verify();}
 await assert.rejects(coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,excluded.project.id,'excluded-adopt'),/excluded|unavailable/);
 assert.deepEqual(await fs.readFile(path.join(staged.dataRoot,'coding/store.json')),code);assert.deepEqual(await fs.readFile(path.join(staged.dataRoot,'agent-sessions/store.json')),runtime);
});

test('selective Review restores only the approved selection and still permits read-only inspection after failed Apply',async()=>{
 const f=await fixture(),{sourceBuild}=await import('./seedScenario.fixture.js');
 const selected='app/index.js',excluded='app/draft-only.txt';
 const source=await sourceBuild('review_ready','selective-capture',true,{[excluded]:'excluded\n'});
 const approved=await coding.reviewTask(source.task.id,'approve','',source.task.binding!.digest,true,[selected]);
 const {captureDataRoot}=await import('./backupCapture.js'),capture=await import('./managedCapture.js');
 const staged=await captureDataRoot(f.root,{temporaryRoot:home});
 const manifest=await capture.validateManagedCapture(staged.dataRoot);
 assert.ok(manifest);
 const restored=await coding.prepareCapturedCodingSeed(staged.dataRoot,manifest.captureId,source.project.id,'restored-selected');
 assert.ok(restored.files.some(file=>file.path===selected));
 assert.ok(!restored.files.some(file=>file.path===excluded));
 await restored.verify();

 const ownerFile=path.join(source.project.realPath,'app/owner.txt');
 await fs.writeFile(ownerFile,'local edit\n');
 await assert.rejects(coding.mergeTask(source.task.id,approved.binding!.digest),/repository must be completely clean/);
 await fs.unlink(ownerFile);
 const before=await fs.readFile(path.join(f.root,'coding/store.json'));
 const page=await coding.getCodingBuildCandidatePage(source.task.id);
 assert.match(page.text,/app\/index\.js/);
 assert.doesNotMatch(page.text,/app\/draft-only\.txt/);
 await assert.rejects(coding.getCodingBuildResult(source.task.id),/partial Apply/);
 await assert.rejects(coding.mergeTask(source.task.id,approved.binding!.digest),/current human approval/);
 assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json')),before);
});

test('settled failed head without a diff lists unsupported retained bytes as an exclusion',async()=>{
 const f=await fixture(),{sourceBuild}=await import('./seedScenario.fixture.js');
 const {controls}=await import('./codingBuild.fixture.js');let inserted=false;
 controls.hold=async()=>{if(inserted)return;inserted=true;const status=await coding.listStatus(),active=status.tasks.find(t=>t.status==='generating');assert.ok(active?.worktreePath);await fs.symlink('/unavailable/no-read',path.join(active.worktreePath,'app/unsupported'));};
 const failed=await sourceBuild('failed','no-diff');controls.hold=undefined;assert.equal(failed.task.diff,undefined);
 const description=await coding.describeManagedDependencies();assert.equal(description.failed.length,0);assert.deepEqual(description.excluded.map(x=>x.taskId),[failed.task.id]);
 const {captureDataRoot}=await import('./backupCapture.js');const staged=await captureDataRoot(f.root,{temporaryRoot:home});assert.equal(staged.managedCoverage?.excluded,1);
});
test('failed candidate drift after dependency description refuses capture',async()=>{
 const f=await fixture(),{sourceBuild}=await import('./seedScenario.fixture.js'),failed=await sourceBuild('failed','drift');
 const description=await coding.describeManagedDependencies(),staging=await fs.mkdtemp(path.join(home,'drift-capture-'));await fs.cp(f.root,staging,{recursive:true});
 await fs.writeFile(path.join(failed.task.worktreePath!,'app/index.js'),'const different = 2;\n');
 await assert.rejects((await import('./managedCapture.js')).writeManagedCapture(staging,description),/changed|differs/);
});

// Run44 explicitly amends Run35/R1 §6.5: confirmed initial absence is a named exclusion.
test('amended contract: missing managed primary produces an explicit exclusion and retains source records',async()=>{
 const f=await fixture(),parent=await fs.mkdtemp(path.join(home,'missing-primary-'));const area=(await coding.managedAreaControl({version:1,operationId:'missing-area',expectedPeRevision:0,op:'allow',parent:{path:parent}})).area;
 const project=await coding.allocateManagedLocation({area,access:'user',conversationId:'missing-chat'},async p=>p),before=await fs.readFile(path.join(f.root,'coding/store.json'));await fs.rename(project.realPath,project.realPath+'-absent');const staged=await (await import('./backupCapture.js')).captureDataRoot(f.root,{temporaryRoot:home}),manifest=await (await import('./managedCapture.js')).validateManagedCapture(staged.dataRoot);assert.equal(manifest?.version,2);assert.ok(manifest?.version===2&&manifest.unavailableLocations.some(l=>l.codingProjectId===project.id&&l.path===project.realPath&&l.reason==='missing-location'));assert.deepEqual(await fs.readFile(path.join(f.root,'coding/store.json')),before);
});

async function writePortableRelease(release: string, selected: {
 home: string; root: string; workspaceParent: string; configurationDirectory: string;
}) {
 await fs.mkdir(path.join(release,'.zeroos-runtime'),{recursive:true,mode:0o700});
 await fs.writeFile(path.join(release,'fixture-selection.json'),JSON.stringify({
  ...selected,mode:'production-required',scope:'production',
 }));
 for(const file of ['package.json','package-lock.json'])await fs.copyFile(file,path.join(release,file));
 await fs.writeFile(path.join(release,'fixture-selection.mjs'),[
  "import fs from 'node:fs';import {mock} from 'node:test';",
  "const selection=JSON.parse(fs.readFileSync(new URL('./fixture-selection.json',import.meta.url)));",
  "if(process.env.HOME!==selection.home)throw Error('synthetic selection only');",
  "const requiredIdentity={selection,assertConfigurationFile(file,content){if(fs.readFileSync(file,'utf8')!==content)throw Error('config changed');},assertRoot(root){if(root!==selection.root||fs.realpathSync(root)!==root)throw Error('wrong fixture root');}};",
  "mock.module(new URL('./server/qualificationStartup.ts',import.meta.url).href,{namedExports:{requiredIdentity,qualification:null}});",
 ].join('\n'));
 for(const dir of ['server','shared','scripts']){
  await fs.cp(path.resolve(dir),path.join(release,dir),{recursive:true});
 }
 await fs.symlink(await fs.realpath('node_modules'),path.join(release,'node_modules'));
}

async function stoppedPortableRoundTrip(root:string, mode?: 'publish' | 'move'){
 const privateHome=path.dirname(root);
 assert.ok(privateHome===home||privateHome.startsWith(home+path.sep),'Portable fixture must use a disposable home');
 const fixtureHome=await fs.mkdtemp(path.join(privateHome,'portable-managed-home-'));
 const release=path.join(fixtureHome,'release');
 // Export requires configuration and release disjoint from the selected archive.
 const selectedConfig=path.join(privateHome,'.zeroos');
 const exportFolder=path.join(path.dirname(privateHome),'portable-exports-'+path.basename(fixtureHome));
 for(const dir of [selectedConfig,exportFolder]) await fs.mkdir(dir,{recursive:true,mode:0o700});
 await fs.writeFile(path.join(selectedConfig,'config.json'),JSON.stringify({dataRoot:root,layoutVersion:2}),{mode:0o600});
 await fs.writeFile(path.join(selectedConfig,'last-session.json'),'{"schemaVersion":1,"state":"clean"}',{mode:0o600});
 await writePortableRelease(release,{home:privateHome,root,workspaceParent:privateHome,configurationDirectory:selectedConfig});
 const options: string[] = mode ? [mode] : [];
 let resultRoot = path.join(privateHome,'authenticated','Data');
 if (mode === 'publish') resultRoot = path.join(privateHome,'published-restore');
 if (mode === 'move') {
  const consumerHome = await fs.mkdtemp(path.join(home,'destination-mac-'));
  const workspaceParent = path.join(consumerHome,'Workspace');
  const consumerRoot = path.join(workspaceParent,'data');
  const configurationDirectory = path.join(workspaceParent,'.zeroos');
  const consumerRelease = path.join(consumerHome,'reader');
  const {initializeIdentityStore} = await import('./identity.js');
  await fs.mkdir(consumerRoot,{recursive:true,mode:0o700});
  await fs.mkdir(configurationDirectory,{mode:0o700});
  await fs.writeFile(path.join(consumerRoot,'.zeroos-root'),'',{mode:0o600});
  await fs.writeFile(path.join(consumerRoot,'.zeroos-root.json'),JSON.stringify({
   product:'zeroOS',layoutVersion:1,createdAt:new Date().toISOString(),
  }),{mode:0o600});
  await initializeIdentityStore(path.join(consumerRoot,'identity'));
  await writePortableRelease(consumerRelease,{home:consumerHome,root:consumerRoot,workspaceParent,configurationDirectory});
  options.push(consumerRelease);
  resultRoot = path.join(workspaceParent,'moved-data');
 }
 const {execFile}=await import('node:child_process'),{promisify}=await import('node:util');
 const result=await promisify(execFile)('/usr/bin/python3',['-E','-s','-B','scripts/portable-managed-export.fixture.py',
  release,privateHome,process.execPath,...options],{env:{HOME:privateHome,TMPDIR:privateHome,PATH:'/usr/bin:/bin'},timeout:90000});
 assert.match(result.stdout,/Authenticated managed Portable Export/);
 assert.match(result.stdout,/Refused managed Portable Restore cleaned verified stages/);
 if(mode === 'publish'){
  assert.match(result.stdout,/Approved Portable Restore published to a separate disposable folder; original and archive preserved/);
 }
 if(mode === 'move'){
  assert.match(result.stdout,/Fresh destination adopted the source Identity; wrong code, unrelated existing Identity and missing trust clearance refused/);
 }
 return resultRoot;
}

test('stopped Portable Export authenticates managed Git, failed candidate, protected Identity and fresh inventory',async t=>{
 const f=await fixture();
 const {sourceBuild}=await import('./seedScenario.fixture.js');
 const failed=await sourceBuild('failed','portable-managed');
 const {fullFixture}=await import('./contentLayout.fixture.js');
 const layout=await fullFixture(t);
 layout.ticket.release();
 assert.equal(await layout.runtime.close({timeoutMs:2000}),'clean');
 const retain=new Set(['coding','permissions','agent-sessions','conversations']);
 for(const name of await fs.readdir(layout.root)){
  if(!retain.has(name))await fs.cp(path.join(layout.root,name),path.join(f.root,name),{recursive:true});
 }
 await fs.copyFile(path.join(layout.root,'conversations/admin.json'),path.join(f.root,'conversations/admin.json'));
 await fs.writeFile(path.join(f.root,'CONTENT-INVENTORY.json'),'stale prior fixture inventory');
 const sourceEvidence=await fs.readFile(path.join(f.root,'identity/restore-promotion.json'));
 const restored=await stoppedPortableRoundTrip(f.root);
 const manifest=await (await import('./managedCapture.js')).validateManagedCapture(restored);
 assert.ok(manifest?.locations.some(item=>item.codingProjectId===failed.project.id));
 assert.deepEqual(manifest?.failed.map(item=>item.taskId),[failed.task.id]);
 assert.notDeepEqual(await fs.readFile(path.join(restored,'identity/restore-promotion.json')),sourceEvidence);
 assert.deepEqual(await fs.readFile(path.join(f.root,'identity/restore-promotion.json')),sourceEvidence);
 const {validateContentInventory,readContentLayout}=await import('./contentLayout.js');
 await validateContentInventory(readContentLayout(restored,2));
});


async function settledPortableSource(t:Parameters<typeof import('./contentLayout.fixture.js').fullFixture>[0]){
 const {fullFixture}=await import('./contentLayout.fixture.js');
 const {callerFixture,completeCallerFixture}=await import('./codingCallerFixture.js');
 const {workspaceHash}=await import('./codingWorkspaceForms.js');
 const layout=await fullFixture(t);
 layout.ticket.release();
 assert.equal(await layout.runtime.close({timeoutMs:2000}),'clean');
 const privateHome=await fs.mkdtemp(path.join(home,'portable-caller-home-'));
 const root=path.join(privateHome,'source-data');
 await fs.cp(layout.root,root,{recursive:true});
 const current=callerFixture(root);
 const answer='Completed Coding response: café\n  exact spacing';
 completeCallerFixture(current,answer,workspaceHash(answer));
 const files={
  'coding/store.json':JSON.stringify(current.coding),
  'permissions/store.json':JSON.stringify(current.pe),
  'agent-sessions/store.json':JSON.stringify({schemaVersion:2,revision:current.session.revision,sessions:[current.session]}),
  [current.coding.artifacts[0].relative]:answer,
 };
 for(const [relative,bytes] of Object.entries(files)){
  const file=path.join(root,relative);
  await fs.mkdir(path.dirname(file),{recursive:true});
  await fs.writeFile(file,bytes,{mode:0o600});
 }
 await (await import('./codingCallerFoundation.js')).validateCallerFoundation(root,true);
 return {root,files};
}

test('stopped Portable Export preserves a settled Coding caller and its content byte for byte',async t=>{
 const {root,files}=await settledPortableSource(t);
 const restored=await stoppedPortableRoundTrip(root,'publish');
 for(const relative of Object.keys(files)){
  assert.deepEqual(await fs.readFile(path.join(restored,relative)),await fs.readFile(path.join(root,relative)),relative);
 }
 await (await import('./codingCallerFoundation.js')).validateCallerFoundation(restored,true);
});

test('stopped Portable Move restores settled Coding and private content under a separate fresh selection',async t=>{
 const {root}=await settledPortableSource(t);
 const restored=await stoppedPortableRoundTrip(root,'move');
 const archive=path.join(path.dirname(root),'authenticated','Data');
 const {inspectPersonalStores,readContentLayout,validateContentInventory}=await import('./contentLayout.js');
 await validateContentInventory(readContentLayout(archive,2));
 const personal=await inspectPersonalStores(readContentLayout(restored,2));
 assert.ok(personal?.length);
 const {readIdentityCheckpoint}=await import('./identity.js');
 const initial=await readIdentityCheckpoint(root);
 const moved=await readIdentityCheckpoint(restored);
 assert.ok(initial && moved);
 assert.equal(moved.store.storeId,initial.store.storeId);
 assert.deepEqual(moved.store.accounts.map(account=>account.id),initial.store.accounts.map(account=>account.id));
 assert.ok(moved.evidence.operationId);
 // The authenticated inventory describes the checkpoint before publication. Compare all
 // published bytes with it, allowing the fresh restore receipt and empty models folder.
 const {inventory}=await import('./relocationValidation.js');
 const [archivedObjects,publishedObjects]=await Promise.all([inventory(archive),inventory(restored)]);
 const receipt='identity/restore-promotion.json';
 assert.notDeepEqual(publishedObjects[receipt],archivedObjects[receipt]);
 assert.deepEqual({...publishedObjects},{
  ...archivedObjects,[receipt]:publishedObjects[receipt],models:{type:'directory'},
 });
 await (await import('./codingCallerFoundation.js')).validateCallerFoundation(restored,true);
});
