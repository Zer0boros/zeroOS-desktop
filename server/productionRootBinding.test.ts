// RB3 phone B1 (audit AUDIT-RB3-PHONE-PROD-P1-4e6e914; the lead's call, AppArchitect): schema-3 production takes its data location
// from the profile (identity.workspace, PROFILE-SCHEMA3-FROZEN v2) through the binding, NEVER the canonical ~/.zeroos; an
// installed Identity/Personal release never runs unbound. Synthetic copy of server/ + shared/ in a temp release; the Python output
// is injected (the real selector is covered by scripts/personal-access.test.py ProductionRootBindingTests). Never the real home.
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {pathToFileURL} from 'node:url';
import {RequiredRootBinding,productionWorkspace} from './identitySelection.js';
import {loadPersonalAccess} from './personalPreview.js';
import {publishedAccess,WORKSPACE} from './personalAccess.fixture.js';

test('process selection: an installed Identity/access release refuses to run unbound; production binds only its profile workspace, never ~/.zeroos',async t=>{
 const top=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'production-root-')));t.after(()=>fs.rm(top,{recursive:true,force:true}));
 const release=path.join(top,'release'),home=path.join(top,'home');await fs.mkdir(home);
 for(const dir of ['server','shared'])await fs.cp(new URL('../'+dir,import.meta.url),path.join(release,dir),{recursive:true});
 await fs.symlink(await fs.realpath(new URL('../node_modules',import.meta.url)),path.join(release,'node_modules'));await fs.writeFile(path.join(release,'package.json'),'{}');
 let selected:Record<string,unknown>={mode:'legacy-disabled'};
 mock.module('node:child_process',{namedExports:{execFileSync:()=>JSON.stringify(selected)}});t.after(()=>mock.restoreAll());
 const m=await import(pathToFileURL(path.join(release,'server/identitySelection.ts')).href);
 const q=await import(pathToFileURL(path.join(release,'server/qualification.ts')).href);
 // Canonical sentinel: an unbound or mis-bound process must refuse before any path to it is produced.
 await fs.mkdir(path.join(home,'.zeroos'));await fs.writeFile(path.join(home,'.zeroos/config.json'),'canonical sentinel, never read');
 for(const marker of ['personal-access.json','identity-build.json']){
  await fs.writeFile(path.join(release,marker),'{}');
  for(const s of [{mode:'legacy-disabled'},{mode:'qualification',root:path.join(home,'zeroos-qualification/data')}]){
   selected=s;assert.throws(()=>m.selectRequiredIdentity(),/requires its production Identity binding/,`${marker}: ${s.mode} is not a binding`);
   assert.throws(()=>q.qualificationConfigurationDirectory(home),/not selected; no ~\/\.zeroos default/,`${marker}: unbound process never yields ~/.zeroos`);
  }
  const workspace=path.join(home,WORKSPACE);
  selected={mode:'production-required',scope:'production',workspace:WORKSPACE,home,root:path.join(home,'data'),workspaceParent:home,configurationDirectory:path.join(home,'.zeroos')};
  assert.throws(()=>m.selectRequiredIdentity(),/must not bind the canonical configuration/);
  selected={mode:'production-required',scope:'production',home,root:path.join(workspace,'data'),workspaceParent:workspace,configurationDirectory:path.join(workspace,'.zeroos')};
  assert.throws(()=>m.selectRequiredIdentity(),/workspace binding is missing or invalid/,'a production result without the profile workspace refuses');
  for(const w of ['.zeroos','../x','zeroos-p2-preview-x','',7])assert.throws(()=>m.selectRequiredIdentity.call(null,selected={...selected,workspace:w}),/workspace binding is missing or invalid/,String(w));
  selected={mode:'production-required',scope:'production',workspace:'other',home,root:path.join(workspace,'data'),workspaceParent:workspace,configurationDirectory:path.join(workspace,'.zeroos')};
  assert.throws(()=>m.selectRequiredIdentity(),/workspace binding differs/,'the selection must be the profile workspace');
  selected={mode:'production-required',scope:'production',workspace:WORKSPACE,home,root:path.join(workspace,'data'),workspaceParent:workspace,configurationDirectory:path.join(workspace,'.zeroos')};
  const b=m.selectRequiredIdentity();assert.equal(b.selection.configurationDirectory,path.join(workspace,'.zeroos'));
  assert.equal(q.qualificationConfigurationDirectory(home),path.join(workspace,'.zeroos'),'bound process: the profile workspace');
  await fs.unlink(path.join(release,marker));selected={mode:'legacy-disabled'};
 }
 await fs.writeFile(path.join(release,'backend-release.json'),'{}');assert.equal(m.selectRequiredIdentity(),null,'schema-2 / legacy without Identity markers is unchanged');
 assert.equal(q.qualificationConfigurationDirectory(home),path.join(home,'.zeroos'),'unpackaged development (no markers) is unchanged');
 assert.equal(await fs.readFile(path.join(home,'.zeroos/config.json'),'utf8'),'canonical sentinel, never read');
});

test('installed loader: only the profile-bound workspace; ~/.zeroos config, a home workspace, another workspace or a root outside refuse',async t=>{
 const p=await publishedAccess(t);assert.ok(loadPersonalAccess(p.binding,p.release));
 const s=p.binding.selection;assert.equal(productionWorkspace(s),path.join(s.home,WORKSPACE));
 for(const [what,bad] of [['home workspace',{workspaceParent:s.home}],['canonical config',{configurationDirectory:path.join(s.home,'.zeroos')}],['root outside',{root:path.join(s.home,'data')}],['no workspace',{workspace:undefined}],['other workspace',{workspace:'elsewhere'}]] as const)
  assert.throws(()=>loadPersonalAccess(new RequiredRootBinding({...s,...bad}),p.release),/namespace differs|binding changed|configuration path changed/,what);
});

test('R23 guard, development route: the Recall approval is read beside the BOUND config.json',async()=>{
 // 205 S6 (gate docs/architecture-gates/2026-12-07-205-recall-e5.md D2/D3): a mapped release carries its built-in Recall
 // model and reads no approval file; this guard covers the development and qualification route only, where U28 setup writes ~/zeroos-qualification/.zeroos/semantic-recall-approval.json (scripts/qualification-setup.mjs SHOWN_APPROVAL);
 // the server reads the approval next to configFilePath(), which follows the binding's configurationDirectory (B1 above).
 const exec=await fs.readFile(new URL('./semanticExecution.ts',import.meta.url),'utf8');
 assert.match(exec,/return path\.join\(path\.dirname\(configFilePath\(\)\), "semantic-recall-approval\.json"\);/);
 const setup=await fs.readFile(new URL('../scripts/qualification-setup.mjs',import.meta.url),'utf8');
 assert.match(setup,/const SHOWN_APPROVAL='~\/zeroos-qualification\/\.zeroos\/'\+APPROVAL;/);
 assert.equal(path.join('/h',WORKSPACE,'.zeroos'),'/h/zeroos-qualification/.zeroos','the device-round profile workspace is the U28 root');
});
