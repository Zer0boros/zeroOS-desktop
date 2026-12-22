import assert from 'node:assert/strict';import {test} from 'node:test';import fs from 'node:fs/promises';import os from 'node:os';import path from 'node:path';
import {codingGit} from './codingGit.js';import * as candidates from './codingCandidate.js';
test('seed copies full scoped source with exact changed/deleted files, never only the delta',async()=>{
 const root=await fs.mkdtemp(path.join(os.homedir(),'seed-files-'));await fs.mkdir(path.join(root,'app'));await fs.writeFile(path.join(root,'app/base.txt'),'unchanged\n');await fs.writeFile(path.join(root,'app/change.txt'),'before\n');
 const git=async(args:string[])=>(await codingGit(root,args)).stdout.toString().trim();await git(['--git-dir',path.join(root,'.git'),'init','--template=','-b','main']);await git(['add','.']);await git(['-c','user.name=fixture','-c','user.email=fixture@invalid','commit','-m','base']);const head=await git(['rev-parse','HEAD']);await fs.writeFile(path.join(root,'app/change.txt'),'after\n');
 const candidate=await candidates.captureCodingCandidate(root,head);const owner=candidates as unknown as {readCodingSeedFiles:(root:string,base:string,input:typeof candidate,allowed:(p:string)=>boolean)=>Promise<unknown>};assert.equal(typeof owner.readCodingSeedFiles,'function');
 const files=await owner.readCodingSeedFiles(root,head,candidate,p=>p.startsWith('app/'));assert.deepEqual(files,[{path:'app/base.txt',mode:'100644',text:'unchanged\n'},{path:'app/change.txt',mode:'100644',text:'after\n'}]);
});
