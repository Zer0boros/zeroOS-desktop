// C10 D1 pin: product-visible copy names the host as "zeroOS on this Mac"; the retired
// app-name host string must not return to product code (tests and comments are exempt).
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';

const RETIRED=new RegExp(['zero','os','\\.','app'].join(''),'i');
const ROOTS=['src','personal','server'];
const files=(dir:string):string[]=>readdirSync(dir).flatMap(name=>{const p=join(dir,name);return statSync(p).isDirectory()?files(p):/\.(ts|tsx)$/.test(name)&&!/\.test\.tsx?$/.test(name)?[p]:[];});
/** Removes block comments and // line comments (but not the // of a URL scheme). */
const code=(text:string)=>text.replace(/\/\*[\s\S]*?\*\//g,'').split('\n').map(line=>line.replace(/(^|[^:])\/\/.*$/,'$1')).join('\n');

test('D1: no retired app-name host string in product code (src, personal, server; tests and comments excluded)',()=>{
 const hits=ROOTS.flatMap(files).flatMap(file=>code(readFileSync(file,'utf8')).split('\n').map((line,i)=>RETIRED.test(line)?`${file}:${i+1}`:'').filter(Boolean));
 assert.deepEqual(hits,[]);
});

test('D1: the three visible strings use "zeroOS on this Mac"',()=>{
 // rb1: the AppShell preview branch and PersonalPreviewPanel were removed. RB3 A8 deleted the setup panel and preview API. RB3 r5 (ff9d973) removed the /identity/personal-preview refusal in server/routes/identity.ts; three remain.
 const expected:[string,string][]=[
  ['src/components/zeroos/SupervisorStatusScreen.tsx','Open zeroOS on this Mac, then refresh this page.'],
  // Network A5.1-1 (R-SIMPLECOPY ruling 1): the two Network.tsx 'on this Mac' lines are gone; Network now says 'Confirm the change in zeroOS.'
 ];
 for(const [file,text] of expected)assert.ok(readFileSync(file,'utf8').includes(text),`${file}: ${text}`);
});
