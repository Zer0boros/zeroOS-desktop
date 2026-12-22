/** Existing directory-only Finder dispatch, shared by Project and Coding owners. */
import {lstatSync,realpathSync,statSync} from 'node:fs';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {codingRepositoryIdentity} from './codingCandidate.js';
type CodingRepositoryIdentity=Awaited<ReturnType<typeof codingRepositoryIdentity>>;
const open=promisify(execFile);
export async function dispatchCodingDirectoryReveal(repository:CodingRepositoryIdentity,guard:()=>void){
 const directory=lstatSync(repository.path),metadata=statSync(repository.commonPath);
 if(!directory.isDirectory()||directory.isSymbolicLink()||directory.dev!==repository.device||directory.ino!==repository.inode||realpathSync(repository.path)!==repository.path
  ||realpathSync(repository.commonPath)!==repository.commonPath||metadata.dev!==repository.commonDevice||metadata.ino!==repository.commonInode)throw Error('Directory identity changed before Reveal.');
 guard();
 // No asynchronous gap between the final owning fences and fixed dispatch.
 await open('/usr/bin/open',['-R','--',repository.path],{timeout:5000,maxBuffer:8192});
 return {revealed:true as const};
}
