// Install order (69120, lead AAB 12:24 CET): on an installed Identity release that is NOT selected yet (the U28 fresh setup,
// before any workspace exists), importing config.ts and the modules the setup loads must not resolve the configuration;
// first USE still refuses with "no ~/.zeroos default" and nothing is ever created under ~/.zeroos.
// The release is a COPY of server/ and shared/ (not a link), so qualification.ts sees the copied identity-build.json exactly
// as in the package; the earlier fresh-setup tests linked server/ and so never saw the marker.
import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {existsSync} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const repo=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const top=await fs.mkdtemp(path.join(os.tmpdir(),'install-order-config-'));
after(async()=>{await fs.rm(top,{recursive:true,force:true});});
const release=path.join(top,'release'),home=path.join(top,'home');
await fs.mkdir(home,{mode:0o700});
for(const name of ['server','shared'])await fs.cp(path.join(repo,name),path.join(release,name),{recursive:true,filter:s=>!s.includes(`${path.sep}node_modules`)});
await fs.symlink(path.join(repo,'node_modules'),path.join(release,'node_modules'));
for(const name of ['package.json','tsconfig.json'])if(existsSync(path.join(repo,name)))await fs.copyFile(path.join(repo,name),path.join(release,name));
const policy={schema:1,mode:'production-required',scope:'production',account:'synthetic',uid:process.getuid(),home,namespace:null,workspace:'zeroos-qualification'};
await fs.writeFile(path.join(release,'identity-build.json'),JSON.stringify(policy));

function run(source){
  try{return {ok:true,out:execFileSync(process.execPath,['--import','tsx','--input-type=module','--eval',source],{cwd:release,encoding:'utf8',stdio:['ignore','pipe','pipe'],env:{...process.env,HOME:home,TMPDIR:process.env.TMPDIR??os.tmpdir()}})};}
  catch(error){return {ok:false,out:String(error.stdout)+String(error.stderr)};}
}
const UNBOUND=/Installed Identity release is not selected; no ~\/\.zeroos default is permitted\./;

test('the setup path modules load on an unselected installed Identity release (no load-time configuration)',()=>{
  const r=run(`await import('./server/config.ts');await import('./server/semanticExecution.ts');await import('./server/dataRoot.ts');
await import('./server/identity.ts');await import('./server/contentLayout.ts');await import('./server/runtimePreflight.ts');console.log('LOADED');`);
  assert.ok(r.ok,r.out);assert.match(r.out,/LOADED/);
  assert.equal(existsSync(path.join(home,'.zeroos')),false);
});

for(const [name,call] of [['configFilePath','(await import("./server/config.ts")).configFilePath()'],
  ['readConfig','await (await import("./server/config.ts")).readConfig()'],
  ['writeConfig','await (await import("./server/config.ts")).writeConfig({})'],
  ['semanticApprovalPath','(await import("./server/semanticExecution.ts")).semanticApprovalPath()']]){
  test(`first use (${name}) still refuses: no ~/.zeroos default`,()=>{
    const r=run(`${call};console.log('RESOLVED');`);
    assert.equal(r.ok,false,r.out);assert.match(r.out,UNBOUND);assert.doesNotMatch(r.out,/RESOLVED/);
    assert.equal(existsSync(path.join(home,'.zeroos')),false,'never creates ~/.zeroos');
  });
}

test('a refused first use is not memoized: it refuses again (never falls back on a second call)',()=>{
  const r=run(`const c=await import('./server/config.ts');let n=0;for(let i=0;i<2;i++){try{c.configFilePath();}catch(e){if(/no ~\\/\\.zeroos default/.test(e.message))n++;}}console.log('REFUSED '+n);`);
  assert.ok(r.ok,r.out);assert.match(r.out,/REFUSED 2/);
});
