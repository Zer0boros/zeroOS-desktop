// Disposable setup composition. Only packaged Python account provisioning is
// substituted; real dataRoot/Identity/store/capture/backup owners execute.
// This is not actual-account or native qualification. Scripts are opt-in below.
import {mock} from 'node:test';
import fs from 'node:fs/promises';
import {mkdirSync} from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import * as childProcess from 'node:child_process';
const top=await fs.mkdtemp(path.join(os.tmpdir(),'qualification-root-'));
const home=path.join(top,'home'),root=path.join(home,'zeroos-qualification/data');
process.env.HOME=home;process.env.TMPDIR=path.join(top,'tmp');
process.env.XDG_CACHE_HOME=path.join(top,'cache');
await fs.mkdir(process.env.TMPDIR,{recursive:true});
await fs.mkdir(path.join(home,'.zeroos'),{recursive:true});
await fs.writeFile(path.join(home,'.zeroos/config.json'),JSON.stringify({dataRoot:root,layoutVersion:1}));
let finished=false;
mock.module('node:child_process',{namedExports:{...childProcess,execFileSync:(_program,args)=>{
 const action=args.at(-1);
 if(action==='prepare'){
  mkdirSync(root,{recursive:true});
  return JSON.stringify(root);
 }
 if(action==='finish'){finished=true;return '{}';}
 throw new Error('Unexpected account provisioning call');
}}});
// The account database home is the disposable HOME (setup refuses HOME != pw_dir).
const osWrap={...os,userInfo:(...a)=>({...os.userInfo(...a),homedir:process.env.HOME})};
mock.module('node:os',{defaultExport:osWrap,namedExports:osWrap});
const setup=await import('./qualification-setup.mjs');
void setup;
mock.restoreAll();
export {top,home,root,finished};
