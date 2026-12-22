import { RELEASE_ESBUILD_SHA256, RELEASE_ESBUILD_PACKAGE_SHA256 } from './releaseNodeDigest.ts';
/** Closed Run-9 profile: reviewed offline package bytes, one derived exec literal. */
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { inspectDependencySource } from './codingDependencySnapshot.ts';
export const TSX_CHECK_PROFILE='offline-node24-ts59-tsx4.23.13-esbuild0.28.2/v1';
export const TSX_EXECUTION='tsx4.23.13-esbuild0.28.2/v1';
export const TSX_PACKAGES=Object.freeze([
  {name:'tsx',version:'4.23.13',digest:'9093fcfa1266c63d39d3941721c27fa96d324f493a4fac2639360000147aaa8d'},
  {name:'esbuild',version:'0.28.2',digest:'3ef5fe79bcd26c96a8b3c3c56f2fb2c04609ca44c58e428bf28d74d2f878518b'},
  {name:'@esbuild/darwin-arm64',version:'0.28.2',digest:RELEASE_ESBUILD_PACKAGE_SHA256},
]);
export const ESBUILD_SHA256=RELEASE_ESBUILD_SHA256;
export const privateEsbuild=(dependencies:string)=>path.join(dependencies,'@esbuild/darwin-arm64/bin/esbuild');
export async function verifyTsxPackages(dependencies:string) {
  for(const approved of TSX_PACKAGES) {
    const root=path.join(dependencies,approved.name);
    const pkg=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'));
    const inventory=await inspectDependencySource(root,[root],{excludeNestedNodeModules:true});
    if(pkg.name!==approved.name||pkg.version!==approved.version||inventory.digest!==approved.digest)throw new Error('Unqualified tsx package bytes/modes: '+approved.name);
    // The closed loader packages must not hide an alternative nested resolution.
    if(await fs.lstat(path.join(root,'node_modules')).then(()=>true,()=>false))throw new Error('Unsupported nested loader package');
  }
  const binary=privateEsbuild(dependencies),st=await fs.lstat(binary);
  if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||(st.mode&0o7777)!==0o755||await fs.realpath(binary)!==binary
    ||createHash('sha256').update(await fs.readFile(binary)).digest('hex')!==ESBUILD_SHA256)throw new Error('Unqualified private esbuild executable');
}
