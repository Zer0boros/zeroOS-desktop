import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {codingGit} from './codingGit.js';
import {assertCodingClean,assertCodingPrimaryClean,captureCodingCandidate,captureCodingPrimary,FINDER_METADATA} from './codingCandidate.js';
import {createBuildProject} from './codingBuildProject.js';
/** Run64 / ZER0-AUTOSAVE-03: only a verified untracked Finder .DS_Store is omitted, only in primary scope. */
function finderBytes(size=6148){const b=Buffer.alloc(size);b.writeUInt32BE(1,0);b.write('Bud1',4,'latin1');b.writeUInt32BE(0x1000,8);b.writeUInt32BE(size-0x1004,12);b.writeUInt32BE(0x1000,16);return b;}
const git=async(root:string,args:string[])=>(await codingGit(root,args)).stdout.toString().trim();
async function project(){const destination=await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(),'finder-scope-')));return createBuildProject({destination,dataRoot:path.join(destination,'data'),name:'p'});}
const binary=/binary or unsupported text/;

test('valid root/nested Finder metadata passes primary checks only; candidate scope stays strict; bytes untouched',async()=>{
 const p=await project(),root=path.join(p.path,'.DS_Store'),nested=path.join(p.path,'app/.DS_Store');
 await fs.writeFile(root,finderBytes());await fs.writeFile(nested,finderBytes(FINDER_METADATA.maxBytes));
 await assertCodingPrimaryClean(p.path,p.initialCommit);
 const primary=await captureCodingPrimary(p.path,p.initialCommit);assert.equal(primary.entries.length,0);assert.equal(primary.review,'');
 // The same folder seen as a candidate worktree (model output) keeps the unchanged strict refusal.
 await assert.rejects(assertCodingClean(p.path,p.initialCommit),binary);await assert.rejects(captureCodingCandidate(p.path,p.initialCommit),binary);
 // Primary candidates still see real changes, never the metadata.
 await fs.writeFile(path.join(p.path,'app/notes.txt'),'hello\n');
 assert.deepEqual((await captureCodingPrimary(p.path,p.initialCommit)).entries.map(e=>e.path),['app/notes.txt']);
 await assert.rejects(assertCodingPrimaryClean(p.path,p.initialCommit),/completely clean/);
 assert.deepEqual(await fs.readFile(root),finderBytes());assert.deepEqual(await fs.readFile(nested),finderBytes(FINDER_METADATA.maxBytes));
 assert.equal(await git(p.path,['rev-parse','HEAD']),p.initialCommit);
});

test('ineligible Finder metadata and other binaries keep refusing with an actionable message',async()=>{
 const cases:[string,(p:string)=>Promise<void>,RegExp][]=[
  ['oversized',async d=>fs.writeFile(path.join(d,'.DS_Store'),finderBytes(FINDER_METADATA.maxBytes+1)),/\.DS_Store is larger than 1 MiB.*does not delete/],
  ['malformed magic',async d=>{const b=finderBytes();b.write('Bud2',4,'latin1');await fs.writeFile(path.join(d,'app/.DS_Store'),b);},/app\/\.DS_Store is not a valid Finder file/],
  ['malformed offsets',async d=>{const b=finderBytes();b.writeUInt32BE(0x1100,16);await fs.writeFile(path.join(d,'.DS_Store'),b);},/not a valid Finder file/],
  ['block outside file',async d=>{const b=finderBytes();b.writeUInt32BE(0x900,12);await fs.writeFile(path.join(d,'.DS_Store'),b);},/not a valid Finder file/],
  ['text impostor',async d=>fs.writeFile(path.join(d,'.DS_Store'),'password = "abcdefgh"\n'),/not a valid Finder file/],
  ['symlink',async d=>{await fs.writeFile(path.join(d,'..','outside'),finderBytes());await fs.symlink(path.join(d,'..','outside'),path.join(d,'.DS_Store'));},/is a symlink/],
  ['hard link',async d=>{await fs.writeFile(path.join(d,'app/.DS_Store'),finderBytes());await fs.link(path.join(d,'app/.DS_Store'),path.join(d,'..','linked'));},/hard-linked/],
  ['other binary',async d=>fs.writeFile(path.join(d,'app/x.bin'),finderBytes()),binary],
  ['metadata directory',async d=>{await fs.mkdir(path.join(d,'.DS_Store'));await fs.writeFile(path.join(d,'.DS_Store/a.txt'),'x\n');},/completely clean/],
 ];
 for(const [name,arrange,expected] of cases){
  const p=await project();await arrange(p.path);
  await assert.rejects(assertCodingPrimaryClean(p.path,p.initialCommit),expected,name);
  if(name==='metadata directory')assert.deepEqual((await captureCodingPrimary(p.path,p.initialCommit)).entries.map(e=>e.path),['.DS_Store/a.txt']);
  else await assert.rejects(captureCodingPrimary(p.path,p.initialCommit),expected,name);
  assert.equal(await git(p.path,['rev-parse','HEAD']),p.initialCommit,name);
 }
});

test('tracked or staged Finder metadata is ordinary repository content, never omitted',async()=>{
 const p=await project(),file=path.join(p.path,'app/.DS_Store');
 await fs.writeFile(file,finderBytes());await git(p.path,['add','--','app/.DS_Store']);
 await assert.rejects(assertCodingPrimaryClean(p.path,p.initialCommit),/binary|index/,'staged');
 await git(p.path,['-c','user.name=t','-c','user.email=t@example.invalid','commit','-q','--no-verify','-m','tracked']);
 const head=await git(p.path,['rev-parse','HEAD']);
 await assertCodingPrimaryClean(p.path,head);// unchanged tracked bytes: clean as before
 const changed=finderBytes();changed[100]=1;await fs.writeFile(file,changed);
 await assert.rejects(assertCodingPrimaryClean(p.path,head),binary,'modified tracked');
});
