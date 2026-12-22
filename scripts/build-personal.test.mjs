import process from 'node:process';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
async function fixture(t){
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'personal-builder-'));
 t.after(()=>fs.rm(root,{recursive:true,force:true}));
 for(const name of [
  'client/personalClient.ts',
  'personal/index.html',
  'personal/main.ts',
  'personal/personal.css',
  'personal/shared.css',
  'personal/ui/accessViews.ts',
  'personal/ui/appearancePreferences.ts',
  'personal/ui/approvalWait.ts',
  'personal/ui/capabilityView.ts',
  'personal/ui/conversationRow.tsx',
  'personal/ui/personalBioVault.tsx',
  'personal/ui/personalImagine.tsx',
  'personal/ui/personalImagineClient.ts',
  'personal/ui/personalLibrary.tsx',
  'personal/ui/personalMemory.tsx',
  'personal/ui/personalSystem.tsx',
  'personal/ui/systemMonitor.ts',
  'personal/ui/phoneLayout.ts',
  'personal/ui/phoneShell.ts',
  'personal/ui/sharedKnowledge.ts',
  'personal/ui/sharedPresentation.tsx',
  'personal/ui/personalRecovery.tsx',
  'src/lib/zeroos/recoveryPresentation.ts',
  'personal/ui/usePersonalTool.ts',
  'scripts/build-personal.mjs',
  'scripts/offline-build-preload.mjs',
  'scripts/offline-tooling.mjs',
  'shared/contracts/associatedDomains.ts',
  'shared/contracts/enrollmentStatus.ts',
  'shared/contracts/identityProof.ts',
  'shared/contracts/personalBioVault.ts',
  'shared/contracts/personalEnrollment.ts',
  'shared/contracts/clientDevice.ts',
  'shared/contracts/personalImagine.ts',
  'shared/contracts/personalLibrary.ts',
  'shared/contracts/personalManagement.ts',
  'shared/contracts/personalMemory.ts',
  'shared/contracts/personalReply.ts',
  'shared/contracts/personalSession.ts',
  'shared/contracts/promptFilterFeedback.ts',
  'shared/contracts/personalToolRoute.ts',
  'shared/contracts/privateConnection.ts',
  'shared/contracts/registeredPrincipals.ts',
  'src/components/ui/badge.tsx',
  'src/components/ui/button.tsx',
  'src/components/ui/dialog.tsx',
  'src/components/ui/dropdown-menu.tsx',
  'src/components/ui/input.tsx',
  'src/components/ui/protected-presentation.tsx',
  'src/components/ui/textarea.tsx',
  'src/components/zeroos/CopyText.tsx',
  'src/components/zeroos/Mark.tsx',
  'src/components/zeroos/MarkdownMessage.tsx',
  'src/components/zeroos/OwnerStopControl.tsx',
  'src/components/zeroos/biovault/Body.tsx',
  'src/components/zeroos/biovault/BodyTab.tsx',
  'src/components/zeroos/biovault/Charts.tsx',
  'src/components/zeroos/biovault/bodyMath.ts',
  'src/components/zeroos/presentation/Appearance.tsx',
  'src/components/zeroos/presentation/Chat.tsx',
  'src/components/zeroos/presentation/CopyAnswer.tsx',
  'src/components/zeroos/presentation/GeneratedImage.tsx',
  'src/components/zeroos/presentation/Library.tsx',
  'src/components/zeroos/presentation/Memory.tsx',
  'src/components/zeroos/presentation/Shell.tsx',
  'src/components/zeroos/presentation/composerLayout.ts',
  'src/components/zeroos/presentation/useChatTailScroll.ts',
  'src/components/zeroos/primitives.tsx',
  'src/components/zeroos/useChatReducedMotion.ts',
  'src/components/zeroos/users-access/usersAccess.css',
  'src/lib/utils.ts',
  'src/lib/zeroos/appearance.ts',
  'src/lib/zeroos/chatListPresentation.ts',
  'src/lib/zeroos/chatTitle.ts',
  'src/lib/zeroos/libraryPresentation.ts',
  'src/lib/zeroos/personalUsersAccessApi.ts',
  'src/lib/zeroos/personalUsersAccessView.ts',
  'src/lib/zeroos/usersAccessIcons.ts',
  'src/lib/zeroos/product05ChatState.ts',
  'src/styles.css',
  'src/theme/room-tokens.css',
  'src/zer0/design/shell.css',
  'src/zer0/design/shellNav.ts',
  'tsconfig.json',
 ]){
  await fs.mkdir(path.dirname(path.join(root,name)),{recursive:true});await fs.copyFile(path.join(source,name),path.join(root,name));
 }
 await fs.symlink(path.join(source,'node_modules'),path.join(root,'node_modules'));
 return {root,run:()=>spawnSync(process.execPath,[path.join(root,'scripts/build-personal.mjs'),path.join(root,'dist')],{cwd:root,encoding:'utf8',timeout:15000})};
}
test('Personal builder packages the actual reply client and reviewed timeout contract',async t=>{
 const f=await fixture(t),r=f.run();assert.equal(r.status,0,'actual Personal client must build with its reviewed reply contract: '+r.stderr);
 const meta=JSON.parse(await fs.readFile(path.join(f.root,'dist/metafile.json'),'utf8'));
 assert.ok(Object.keys(meta.inputs).includes('shared/contracts/personalReply.ts'),'reply limits must be bundled rather than dropped or externalized');
 assert.ok(Object.hasOwn(meta.inputs,'shared/contracts/promptFilterFeedback.ts'),'Personal must include the shared prompt refusal contract');
 for(const input of ['shared/contracts/clientDevice.ts','shared/contracts/personalSession.ts','shared/contracts/privateConnection.ts','shared/contracts/registeredPrincipals.ts','src/lib/zeroos/product05ChatState.ts'])assert.ok(Object.hasOwn(meta.inputs,input),input+' must retain the reviewed session/outcome contract');
 const bundle=await fs.readFile(path.join(f.root,'dist/personal.js'),'utf8');
 assert.match(bundle,/Permission to use, copy, modify, and\/or distribute this software/,'copied icon notice must survive bundling');
 assert.match(bundle,/Lucide Contributors 2022/);
 assert.ok(bundle.length>0);
});
test('Personal builder still refuses an unexpected transitive browser input',async t=>{
 const f=await fixture(t);await fs.appendFile(path.join(f.root,'personal/main.ts'),"\nimport './unexpected.ts';\n");
 await fs.writeFile(path.join(f.root,'personal/unexpected.ts'),"console.log('synthetic unexpected input');\n");
 const r=f.run();assert.notEqual(r.status,0,'unreviewed browser dependency must refuse packaging');assert.match(r.stderr,/Unexpected Personal browser dependency/);
});
test('Personal builder refuses a real external browser import', async t => {
 const f = await fixture(t);
 await fs.appendFile(path.join(f.root, 'personal/main.ts'), "\nimport 'https://example.invalid/unreviewed.js';\n");
 const r = f.run();
 assert.notEqual(r.status, 0, 'an external module must refuse packaging');
 assert.match(r.stderr, /External Personal import refused/);
});
test('F-1852a4d-BUILD: Personal builder accepts the pure W61 associatedDomains contract and still ships no server-only input',async t=>{
 const f=await fixture(t),r=f.run();assert.equal(r.status,0,'privateConnection.ts imports associatedDomains.ts; the reviewed Personal build must not refuse it: '+r.stderr);
 assert.doesNotMatch(r.stderr,/Unexpected Personal browser dependency/);
 const meta=JSON.parse(await fs.readFile(path.join(f.root,'dist/metafile.json'),'utf8')),inputs=Object.keys(meta.inputs);
 assert.ok(inputs.includes('shared/contracts/associatedDomains.ts'),'associatedDomains.ts is a reviewed transitive input of privateConnection.ts');
 for(const input of inputs){assert.doesNotMatch(input,/^(?:server|scripts)\//,input+' is server-only');assert.doesNotMatch(input,/^node:|^(?:fs|path|crypto|os|child_process|http|https|net|tls)$/,input+' is a Node built-in');}
 for(const [input,v] of Object.entries(meta.inputs))assert.deepEqual(v.imports.filter(i=>i.external),[],input+' must not externalize anything');
 const text=await fs.readFile(path.join(source,'shared/contracts/associatedDomains.ts'),'utf8');
 assert.doesNotMatch(text,/\bimport\b|\brequire\(|\bprocess\.|node:/,'associatedDomains.ts must stay a pure browser-safe module (no imports, env or Node built-ins)');
});
test('Personal compiles the actual current zeroOS stylesheet and shares render-only components',async t=>{
 const f=await fixture(t),r=f.run();assert.equal(r.status,0,r.stderr);
 const css=await fs.readFile(path.join(f.root,'dist/personal.css'),'utf8');
 for(const selector of ['.zero-sidebar-identity','.zero-chat-layout','.zero-chat-composer','.zero-chat-transcript'])assert.ok(css.includes(selector),selector);
 const meta=JSON.parse(await fs.readFile(path.join(f.root,'dist/metafile.json'),'utf8')),inputs=Object.keys(meta.inputs);
 for(const shared of ['Shell','Chat'])assert.ok(inputs.includes('src/components/zeroos/presentation/'+shared+'.tsx'));
 for (const input of [
  'personal/ui/appearancePreferences.ts',
  'src/lib/zeroos/chatTitle.ts',
  'src/lib/zeroos/chatListPresentation.ts',
  'src/lib/zeroos/appearance.ts',
  'src/components/zeroos/presentation/Appearance.tsx',
  'src/components/zeroos/presentation/CopyAnswer.tsx',
  'src/components/zeroos/presentation/GeneratedImage.tsx',
  'src/components/zeroos/presentation/composerLayout.ts',
  'src/components/zeroos/presentation/useChatTailScroll.ts',
  'src/components/zeroos/useChatReducedMotion.ts',
  'personal/ui/sharedPresentation.tsx',
  'personal/ui/personalRecovery.tsx',
  'personal/ui/personalSystem.tsx',
  'personal/ui/systemMonitor.ts',
  'src/lib/zeroos/recoveryPresentation.ts',
  'personal/ui/conversationRow.tsx',
  'personal/ui/personalImagineClient.ts',
  'src/components/ui/dialog.tsx',
  'src/components/ui/dropdown-menu.tsx',
  'src/components/ui/input.tsx',
  'src/components/ui/protected-presentation.tsx',
  'src/components/zeroos/biovault/Body.tsx',
  'src/components/zeroos/biovault/BodyTab.tsx',
  'src/components/zeroos/biovault/Charts.tsx',
  'src/components/zeroos/biovault/bodyMath.ts',
  'src/components/zeroos/presentation/Library.tsx',
  'src/components/zeroos/presentation/Memory.tsx',
  'src/lib/zeroos/libraryPresentation.ts',
 ]) assert.ok(inputs.includes(input), input+' must reach the Personal browser');
 assert.ok(inputs.some(i=>i.startsWith('node_modules/react/')),'reviewed React presentation runtime');
 for(const input of inputs)assert.doesNotMatch(input,/src\/lib\/zeroos\/(?:store|studioAccess|chatRequest|conversationApi|lifecycleApi)|src\/components\/zeroos\/(?:AppShell|Sidebar|TopBar|RoleSwitcher|ChatPane|Composer)\.tsx|src\/main\.tsx/,input+' must not import host state or services');
 assert.deepEqual((await fs.readdir(path.join(f.root,'dist'))).sort(),['index.html','metafile.json','personal.css','personal.js']);
 const js=await fs.readFile(path.join(f.root,'dist/personal.js'),'utf8');assert.doesNotMatch(js,/http:\/\/127\.0\.0\.1:8787|\/identity\/context/,'no host API destination');
 const guard=await fs.readFile(path.join(source,'server/privateRequestGuard.ts'),'utf8');assert.match(guard,/style-src 'self'/);assert.doesNotMatch(guard,/unsafe-inline|unsafe-eval/);
});
