// C10 D2 pin: the retired product word must not appear as visible prose in product code.
// Identifiers, wire/persisted values ('<lowercase>' account ids, LEGACY_PROJECT_IDS, *_ID constants,
// module paths) and comments are exempt (Kitty D2.6): the pin matches only the capitalised
// word standing as prose (next to a space, or opening a string/JSX text).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';

const W=['Stu','dio'].join('');
const PROSE=new RegExp(`(\\b${W}\\s|\\s${W}\\b|[>'"\`]${W}\\b)`);
const files=(dir:string):string[]=>readdirSync(dir).flatMap(name=>{const p=join(dir,name);return statSync(p).isDirectory()?files(p):/\.(ts|tsx)$/.test(name)&&!/\.test\.tsx?$/.test(name)?[p]:[];});
/** Blanks block comments (keeping line numbers) and // line comments (not URL schemes). */
const code=(text:string)=>text.replace(/\/\*[\s\S]*?\*\//g,m=>m.replace(/[^\n]/g,' ')).split('\n').map(line=>line.replace(/(^|[^:])\/\/.*$/,'$1'));

test('D2: no retired product word as visible prose in product code (src, personal, server; tests and comments excluded)',()=>{
 const hits=['src','personal','server'].flatMap(files).flatMap(file=>code(readFileSync(file,'utf8')).map((line,i)=>PROSE.test(line)?`${file}:${i+1}`:'').filter(Boolean));
 assert.deepEqual(hits,[]);
});

test('D2: reworded visible strings and server messages are in place',()=>{
 const access=`src/lib/zeroos/${W.toLowerCase()}Access.ts`;
 const expected:[string,string][]=[
  ['src/zer0/ZER0Shell.tsx','<h1>Content paused</h1>'],
  ['src/zer0/ZER0Shell.tsx',"'Revalidating content…'"],
  ['src/zer0/ZER0Shell.tsx',"'Content view closed.'"],
  [access,"'Sign-in has ended or is absent."],
  [access,"'Content is held or ended."],
  [access,"'Content access check'"],
  [access,"'Content is paused; review access on this Mac.'"],
  [access,"'Content access ended. Rechecking access on this Mac…'"],
  [access,"'Content access changed; response discarded.'"],
  ['src/lib/zeroos/store/conversationSlice.ts',"'Content access changed; reload discarded.'"],
  ['server/identity.ts',"displayName: 'Local Admin', lifecycle: 'active'"],
  ['server/identity.ts',"'local-admin': 'Local Admin', "+W.toLowerCase()+": 'Local Admin'"],
  ['server/identity.ts',"'Local Admin cannot be blocked, retired or rejected. Sign out its sessions instead.'"],
  ['server/identityAdmission.ts',"'Local Admin authority is required.'"],
  ['server/identityAdmission.ts',"'Content is unavailable or held. Review the hold on this computer.'"],
  ['server/conversations.ts',"'The data root does not match the admitted content scope.'"],
  ['server/routes/conversations.ts',"'Scoped content cannot enter legacy host content.'"],
  ['server/routes/projects.ts',"'The data root changed.'"],
  ['server/localIdentitySetup.ts',"'First setup requires an existing complete zeroOS data root.'"],
  ['server/localIdentitySetup.ts',"'The data root layout is not a real local layout.'"],
  ['src/zer0/api/connection.ts',"qualification pending — this computer'"],
  ['src/zer0/context/SettingsDrawer.tsx','<ModelStatusDetails {...props}/>'],
  ['src/zer0/context/ModelStatusMenu.tsx',"'ZER0 Coding qualification pending — this computer'"],
  ['src/lib/zeroos/dataRoot.ts','"When the external SSD is attached"'],
 ];
 for(const [file,text] of expected)assert.ok(readFileSync(file,'utf8').includes(text),`${file}: ${text}`);
});
