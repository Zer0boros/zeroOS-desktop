import {test,mock} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import {mkdirSync,writeFileSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as childProcess from 'node:child_process';
import {top,root,finished} from './qualification-root.fixture.mjs';
const required=['assets','biovault','coding','continuity','conversations','deployment','knowledge','library','memory','permissions','projects'];
test('fresh qualification setup produces a recognized complete empty root before Identity',async()=>{
 assert.equal(finished,true);
 assert.ok((await fs.stat(path.join(root,'.zeroos-root'))).isFile());
 const metadata=JSON.parse(await fs.readFile(path.join(root,'.zeroos-root.json'),'utf8'));
 assert.equal(metadata.product,'zeroOS');assert.equal(metadata.layoutVersion,1);
 for(const name of required)assert.ok((await fs.stat(path.join(root,name))).isDirectory(),name);
 assert.ok((await fs.stat(path.join(root,'identity/store.json'))).isFile());
});
test('setup refuses nonempty root before Identity or finish and retains existing bytes',async()=>{
 let completed=false;
 // U28: setup now refuses an existing ~/zeroos-qualification before prepare, so
 // this case uses an empty HOME to keep reaching the dataRoot owner's refusal.
 // U28 v3 F7: setup refuses any root other than ~/zeroos-qualification/data right
 // after prepare, so the nonempty root is that expected path.
 const savedHome=process.env.HOME;process.env.HOME=path.join(top,'home-nonempty');
 await fs.mkdir(process.env.HOME);
 const selected=path.join(process.env.HOME,'zeroos-qualification/data');
 mock.module('node:child_process',{namedExports:{...childProcess,execFileSync:(_program,args)=>{
  if(args.at(-1)==='prepare'){mkdirSync(selected,{recursive:true});writeFileSync(path.join(selected,'sentinel'),'retain');return JSON.stringify(selected);}
  if(args.at(-1)==='finish'){completed=true;return '{}';}
  throw new Error('Unexpected account provisioning call');
 }}});
 // U28 v3 F8: the account database home is this disposable HOME.
 const osWrap={...os,userInfo:(...a)=>({...os.userInfo(...a),homedir:process.env.HOME})};
 mock.module('node:os',{defaultExport:osWrap,namedExports:osWrap});
 try {await assert.rejects(import('./qualification-setup.mjs?nonempty'),/not empty|unrelated/i);}
 finally {mock.restoreAll();process.env.HOME=savedHome;}
 assert.equal(completed,false);
 assert.deepEqual(await fs.readdir(selected),['sentinel']);
 assert.equal(await fs.readFile(path.join(selected,'sentinel'),'utf8'),'retain');
});
