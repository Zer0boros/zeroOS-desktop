// RB3 phone (Q6 follow-up): the Supervisor status label for the lifecycle audit is the file this process writes, under the
// SELECTED configuration directory. On a bound schema-3 install that is <home>/<identity.workspace>/.zeroos, never "~/.zeroos".
// Synthetic copy of server/ + shared/ in a temp release with an injected selection; os.homedir() is mocked to a temp home.
import test,{mock} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import os from 'node:os';import {pathToFileURL} from 'node:url';
import {WORKSPACE} from './personalAccess.fixture.js';

test('status label: the bound workspace audit file, never ~/.zeroos; unbound development unchanged',async t=>{
 const top=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'audit-label-')));t.after(()=>fs.rm(top,{recursive:true,force:true}));
 const release=path.join(top,'release'),home=path.join(top,'home');await fs.mkdir(home);
 for(const dir of ['server','shared'])await fs.cp(new URL('../'+dir,import.meta.url),path.join(release,dir),{recursive:true});
 await fs.symlink(await fs.realpath(new URL('../node_modules',import.meta.url)),path.join(release,'node_modules'));await fs.writeFile(path.join(release,'package.json'),'{}');
 const workspace=path.join(home,WORKSPACE);
 const selected={mode:'production-required',scope:'production',workspace:WORKSPACE,home,root:path.join(workspace,'data'),workspaceParent:workspace,configurationDirectory:path.join(workspace,'.zeroos')};
 mock.module('node:child_process',{namedExports:{execFileSync:()=>JSON.stringify(selected)}});mock.method(os,'homedir',()=>home);t.after(()=>mock.restoreAll());
 await fs.writeFile(path.join(release,'identity-build.json'),'{}');
 const m=await import(pathToFileURL(path.join(release,'server/identitySelection.ts')).href);m.selectRequiredIdentity();
 const audit=await import(pathToFileURL(path.join(release,'server/lifecycleAudit.ts')).href);
 assert.equal(audit.lifecycleAuditPath(),path.join(workspace,'.zeroos','lifecycle-audit.log'));
 assert.ok(!audit.lifecycleAuditPath().startsWith(path.join(home,'.zeroos')+path.sep),'never the canonical directory');
 await assert.rejects(fs.lstat(path.join(home,'.zeroos')),'nothing is created in ~/.zeroos by computing the label');
 // The Supervisor status uses the derived path; the fixed "~/.zeroos/lifecycle-audit.log" label is gone (R20 guard).
 const supervisor=await fs.readFile(new URL('./supervisor.ts',import.meta.url),'utf8');
 assert.match(supervisor,/lifecycleAuditPath: lifecycleAuditPath\(\)/);assert.doesNotMatch(supervisor,/"~\/\.zeroos\/lifecycle-audit\.log"/);
});
