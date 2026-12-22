// Personal graph pins. ec5cc30 completed the reviewed extraction of shared zeroOS presentation.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const builder='scripts/build-personal.mjs';
const run=promisify(execFile);
const sources=[
  'client/personalClient.ts',
  'personal/main.ts',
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
  'personal/ui/personalRecovery.tsx',
  'personal/ui/personalSystem.tsx',
  'personal/ui/phoneLayout.ts',
  'personal/ui/phoneShell.ts',
  'personal/ui/sharedKnowledge.ts',
  'personal/ui/sharedPresentation.tsx',
  'personal/ui/systemMonitor.ts',
  'personal/ui/usePersonalTool.ts',
  'shared/contracts/associatedDomains.ts',
  'shared/contracts/clientDevice.ts',
  'shared/contracts/enrollmentStatus.ts',
  'shared/contracts/identityProof.ts',
  'shared/contracts/personalBioVault.ts',
  'shared/contracts/personalEnrollment.ts',
  'shared/contracts/personalImagine.ts',
  'shared/contracts/personalLibrary.ts',
  'shared/contracts/personalManagement.ts',
  'shared/contracts/personalMemory.ts',
  'shared/contracts/personalReply.ts',
  'shared/contracts/personalSession.ts',
  'shared/contracts/personalToolRoute.ts',
  'shared/contracts/privateConnection.ts',
  'shared/contracts/promptFilterFeedback.ts',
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
  'src/lib/utils.ts',
  'src/lib/zeroos/appearance.ts',
  'src/lib/zeroos/chatListPresentation.ts',
  'src/lib/zeroos/chatTitle.ts',
  'src/lib/zeroos/libraryPresentation.ts',
  'src/lib/zeroos/personalUsersAccessApi.ts',
  'src/lib/zeroos/personalUsersAccessView.ts',
  'src/lib/zeroos/product05ChatState.ts',
  'src/lib/zeroos/recoveryPresentation.ts',
  'src/lib/zeroos/usersAccessIcons.ts',
  'src/zer0/design/shellNav.ts',
];
const packages=[
  '@babel/runtime',
  '@floating-ui/core',
  '@floating-ui/dom',
  '@floating-ui/react-dom',
  '@floating-ui/utils',
  '@radix-ui/primitive',
  '@radix-ui/react-arrow',
  '@radix-ui/react-collection',
  '@radix-ui/react-compose-refs',
  '@radix-ui/react-context',
  '@radix-ui/react-dialog',
  '@radix-ui/react-direction',
  '@radix-ui/react-dismissable-layer',
  '@radix-ui/react-dropdown-menu',
  '@radix-ui/react-focus-guards',
  '@radix-ui/react-focus-scope',
  '@radix-ui/react-id',
  '@radix-ui/react-menu',
  '@radix-ui/react-popper',
  '@radix-ui/react-portal',
  '@radix-ui/react-presence',
  '@radix-ui/react-primitive',
  '@radix-ui/react-roving-focus',
  '@radix-ui/react-slot',
  '@radix-ui/react-use-callback-ref',
  '@radix-ui/react-use-controllable-state',
  '@radix-ui/react-use-effect-event',
  '@radix-ui/react-use-is-hydrated',
  '@radix-ui/react-use-layout-effect',
  '@radix-ui/react-use-size',
  'aria-hidden',
  'class-variance-authority',
  'clsx',
  'd3-array',
  'd3-color',
  'd3-format',
  'd3-interpolate',
  'd3-path',
  'd3-scale',
  'd3-shape',
  'd3-time',
  'd3-time-format',
  'decimal.js-light',
  'detect-node-es',
  'dom-helpers',
  'eventemitter3',
  'fast-equals',
  'get-nonce',
  'internmap',
  'lodash',
  'lucide-react',
  'prop-types',
  'react',
  'react-dom',
  'react-is',
  'react-remove-scroll',
  'react-remove-scroll-bar',
  'react-smooth',
  'react-style-singleton',
  'react-transition-group',
  'recharts',
  'recharts-scale',
  'scheduler',
  'tailwind-merge',
  'tiny-invariant',
  'tslib',
  'use-callback-ref',
  'use-sidecar',
  'victory-vendor',

];
const cssImports={
 'personal/shared.css':['../src/styles.css'],
 'src/styles.css':['tailwindcss','./theme/room-tokens.css','./components/zeroos/users-access/usersAccess.css'],
 'src/theme/room-tokens.css':[], 'src/components/zeroos/users-access/usersAccess.css':[],
};
const read=f=>fs.readFile(path.join(root,f),'utf8');
async function temp(t){const d=await fs.mkdtemp(path.join(os.tmpdir(),'personal-graph-'));t.after(()=>fs.rm(d,{recursive:true,force:true}));return d;}
function literalSet(text,name){
 const matches=[...text.matchAll(new RegExp('\\bconst\\s+'+name+'\\s*=\\s*new Set\\(\\[([^\\]]*)\\]\\)','g'))];
 assert.equal(matches.length,1,'one explicit '+name+' set');
 assert.equal([...text.matchAll(new RegExp('\\b'+name+'\\b','g'))].length,2,name+' is only declared and checked');
 assert.equal([...text.matchAll(new RegExp('\\b'+name+'\\.has\\(','g'))].length,1,name+' is used only for membership');
 const entries=matches[0][1].split(',').map(e=>e.trim()).filter(Boolean);
 for(const e of entries)assert.match(e,/^'[\w@./-]+'$/,'plain literal input');
 return entries.map(e=>e.slice(1,-1)).sort();
}
test('Personal pins the reviewed source files, packages and transitive stylesheet imports',async()=>{
 const script=await read(builder);
 assert.deepEqual(literalSet(script,'allowed'),sources);
 assert.deepEqual(literalSet(script,'packages'),packages);
 assert.match(script,/input:path\.join\(root,'personal\/shared\.css'\)/);
 for(const [file,wanted] of Object.entries(cssImports)){
  const css=(await read(file)).replace(/\/\*[\s\S]*?\*\//g,'');
  // Only these literal imports. Forbid alternate file/network/plugin inputs in first-party styles.
  assert.deepEqual([...css.matchAll(/@import\b([^;]+);/gi)].map(m=>m[1].trim()),wanted.map(p=>JSON.stringify(p)),file);
  assert.doesNotMatch(css,/@(?:source|reference|config|plugin|namespace)\b|url\s*\(/i,file);
 }
});
test('real Personal build emits only the reviewed browser graph, local assets and shared styling',async t=>{
 const out=await temp(t);await run(process.execPath,[path.join(root,builder),out],{cwd:root});
 assert.deepEqual((await fs.readdir(out)).sort(),['index.html','metafile.json','personal.css','personal.js']);
 const {inputs}=JSON.parse(await fs.readFile(path.join(out,'metafile.json'),'utf8'));
 assert.deepEqual(Object.keys(inputs).filter(p=>!p.startsWith('node_modules/')).sort(),sources);
 const used=new Set();
 for(const [file,meta] of Object.entries(inputs)){
  for(const m of file.matchAll(/(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)/g))used.add(m[1]);
  assert.ok(meta.imports.every(i=>!i.external),file);
 }
 assert.deepEqual([...used].sort(),packages);
 const css=await fs.readFile(path.join(out,'personal.css'),'utf8');
 for(const marker of ['.zero-shell','[data-users-access]','width:272px','[hidden]'])assert.ok(css.includes(marker),marker);
 assert.doesNotMatch(css,/@import\b|url\s*\(/i,'one self-contained stylesheet');
});
test('actual Personal builder refuses unknown source and packages including nested dependencies',async t=>{
 const stage=await temp(t);
 const nested='node_modules/react/node_modules';
 const middle=nested+'/middle-probe/node_modules/react-dom';
 const accepted=nested+'/@radix-ui/react-slot';
 const refused=nested+'/@probe/unknown';
 for(const d of ['scripts','personal','node_modules/unknown-probe',middle,accepted,refused])await fs.mkdir(path.join(stage,d),{recursive:true});
 for(const pkg of ['esbuild','vite','@tailwindcss'])await fs.symlink(path.join(root,'node_modules',pkg),path.join(stage,'node_modules',pkg));
 for(const entry of [builder,'scripts/offline-build-preload.mjs','scripts/offline-tooling.mjs']){
  await fs.copyFile(path.join(root,entry),path.join(stage,entry));
 }
 async function put(file,body){await fs.writeFile(path.join(stage,file),body);}
 const probe=()=>run(process.execPath,[path.join(stage,builder),path.join(stage,'out')],{cwd:stage});
 await put('personal/index.html','<!doctype html>');await put('personal/shared.css','body{display:block}');
 await put('unauthorized.ts','globalThis.unknownInput = true;');
 for(const d of [middle,accepted,refused,'node_modules/unknown-probe'])await put(d+'/index.js','globalThis.graphFixture = true;');
 for(const [entry,via,unexpected] of [
  ['../unauthorized','','unauthorized.ts'],
  ['unknown-probe','','node_modules/unknown-probe'],
  ['react','@probe/unknown',refused],
  ['react','./node_modules/middle-probe/node_modules/react-dom',middle],
 ]){
  await put('personal/main.ts',`import '${entry}';`);
  if(via)await put('node_modules/react/index.js',`import '${via}';`);
  await assert.rejects(probe(),error=>error.code===1&&error.stderr.includes('Unexpected Personal browser dependency')&&error.stderr.includes(unexpected),unexpected);
 }
 // An approved scoped package nested under an approved parent still builds.
 await put('node_modules/react/index.js',"import '@radix-ui/react-slot';");
 await probe();
 const meta=JSON.parse(await fs.readFile(path.join(stage,'out/metafile.json'),'utf8'));
 assert.ok(meta.inputs[accepted+'/index.js']);
});
