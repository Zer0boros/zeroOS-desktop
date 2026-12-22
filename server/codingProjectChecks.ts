import { RELEASE_NODE_SHA256 } from './releaseNodeDigest.js';
/** Internal §6.4/Q2 adapter. Trusted callers provide exact approved read inputs.
 * No permission grants, package acquisition, shell scripts or automatic cleanup. */
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { assertCodingPrimaryClean, captureCodingCandidate, confirmCodingCandidate, codingCandidateContentDigest, codingRepositoryIdentity, inspectCodingCandidate, type CodingCandidate } from './codingCandidate.ts';
import { runCodingGit as codingGit } from './codingGit.ts';
import { COMPATIBILITY_TOOLS, packageAt, parseApprovedConfig, validateLockedGraph, type ConfigSelection, type SelectedPackage } from './codingProjectCompatibility.ts';
import { checkHash, fileHash, fingerprintCheckTree, sealCodingCheckJob, verifySealedJob, runCodingCheck, type CheckReceipt, type CheckLimits, type SealedCheckJob } from './codingCheckRunner.ts';
import { inspectDependencySource, copyApprovedDependencies, copyCleanCheckSource, verifyDependencyApprovals, preparationCheckpoint, type DependencyInventory, type DependencyApproval } from './codingDependencySnapshot.ts';

import { TSX_CHECK_PROFILE, TSX_EXECUTION, TSX_PACKAGES, verifyTsxPackages } from './codingTsxProfile.ts';
export const PROJECT_CHECK_PROFILE='offline-node24-ts59/v1';
export const PROJECT_CHECK_PROFILE_DARWIN_27_2 = 'offline-node24-ts59-darwin27.2/v1';
const projectProfileReleases = new Map([
  [PROJECT_CHECK_PROFILE, '27.0.0'],
  [TSX_CHECK_PROFILE, '27.0.0'],
  [PROJECT_CHECK_PROFILE_DARWIN_27_2, '27.2.0'],
]);
const QUALIFIED_TYPESCRIPT_DIGEST='91cb6b57a28f6a706a26415962ca1428959496202e6c459924b3bfb1bf5ba466';
const QUALIFIED_NODE_SHA256=RELEASE_NODE_SHA256;
const QUALIFIED_SEMVER_SHA256='d89ed53251e85463bf4300ae9a3e258dc75eb73eb2820d524bd05f4451bed3d4';
export type ProjectCheckRequest={version:1;jobId:string;profileId:string;
  primary:{root:string;base:string;repository:Awaited<ReturnType<typeof codingRepositoryIdentity>>};
  draft:{root:string;base:string;worktreesRoot:string;taskId:string;expectedDigest:string;repository:Awaited<ReturnType<typeof codingRepositoryIdentity>>;identity:DependencyInventory;manifestSha256:string;lockSha256:string};
  installation:{root:string;manifestSha256:string;lockSha256:string;sources:DependencyApproval[];packages:{name:string;root:string;location?:string}[]};
  runtime:{source:string;sha256:string;version:string};compiler:{root:string;identity:DependencyInventory;version:string};
  helper:{path:string;sha256:string};workParent:string;platform:{os:string;arch:string;release:string};
  effects:{read:'private-inputs';write:'scratch-output';network:boolean;extraExecutables:string[]};
  testArgv:string[];typescript:{config:string;traceResolution?:boolean};limits?:{[K in keyof CheckLimits]?:number}};
type StaticResult={status:'passed'|'failed'|'unavailable'|'cancelled';reason:string;binding?:string};
export type PreparedProjectChecks={version:1;request:ProjectCheckRequest;artifactRoot:string;
  captured:CodingCandidate;configSelection:ConfigSelection;compatibilityModuleSha256:string;semverSha256:string;typescriptParserSha256:string;copiedInventory:string;installationInventory:string;compilerInventory:string;candidateInventory:string;moduleSha256:string;snapshotModuleSha256:string;
  jobs:{typescript:SealedCheckJob;tests:SealedCheckJob};binding:string};
export type ProjectPreparation={status:'ready'|'unavailable'|'cancelled';reason:string;artifactRoot?:string;static:StaticResult;prepared?:PreparedProjectChecks};
type CommandResult={status:CheckReceipt['status'];reason:string;binding:string;receipt?:CheckReceipt};
export type ProjectCheckResults={binding:string;artifactRoot:string;static:StaticResult;typescript:CommandResult;tests:CommandResult;retainArtifacts:boolean};
const within=(a:string,b:string)=>a===b||b.startsWith(a+path.sep);
const hashPattern=/^[a-f0-9]{64}$/;
const relative=(value:string)=>!!value&&!path.isAbsolute(value)&&!/[\\\x00-\x20\x7f]/.test(value)&&value.split('/').every(p=>p&&p!=='.'&&p!=='..'&&p!=='.git'&&p!=='node_modules');
const modulePath=fileURLToPath(import.meta.url),snapshotPath=fileURLToPath(new URL('./codingDependencySnapshot.ts',import.meta.url)),compatibilityPath=fileURLToPath(new URL('./codingProjectCompatibility.ts',import.meta.url));
async function canonicalDirectory(root:string) {
  if(!path.isAbsolute(root)||path.resolve(root)!==root||await fs.realpath(root)!==root||!(await fs.lstat(root)).isDirectory())throw new Error('Noncanonical source directory');
}
async function jsonFile(root:string,name:string) {
  const file=path.join(root,name),st=await fs.lstat(file);
  if(!st.isFile()||st.isSymbolicLink()||await fs.realpath(file)!==file||st.size>1024*1024)throw new Error('Unsupported manifest/config input');
  return JSON.parse(await fs.readFile(file,'utf8'));
}
async function validateRequest(input:ProjectCheckRequest,signal?:AbortSignal,expected?:CodingCandidate) {
  preparationCheckpoint(signal);
  const release = projectProfileReleases.get(input.profileId);
  if(input.version!==1||!release||!hashPattern.test(input.draft.expectedDigest)||!input.jobId||input.jobId.length>100)throw new Error('Unsupported trusted project binding');
  const host = {os:process.platform, arch:os.arch(), release:os.release()};
  if (host.os !== 'darwin' || host.arch !== 'arm64' || host.release !== release ||
      JSON.stringify(input.platform) !== JSON.stringify(host))
    throw new Error('Unsupported OS/architecture profile');
  if(input.runtime.version!=='24.19.0'||input.runtime.sha256!==QUALIFIED_NODE_SHA256||input.compiler.version!=='5.9.3')throw new Error('UNAVAILABLE: unqualified runtime/compiler version');
  if(input.effects.read!=='private-inputs'||input.effects.write!=='scratch-output'||input.effects.network!==false||input.effects.extraExecutables.length)throw new Error('Unsupported check effects/executable reach');
  const tsx=input.profileId===TSX_CHECK_PROFILE,offset=tsx?4:2;
  const prefix=tsx?['--import','tsx','--test','--test-concurrency=1']:['--test','--test-concurrency=1'];
  if(input.testArgv.slice(0,offset).join('\0')!==prefix.join('\0')||input.testArgv.length<=offset||input.testArgv.slice(offset).some(f=>!relative(f)||!(tsx?/^.*\.test\.ts$/:/^.*\.test\.(?:mjs|js|cjs)$/).test(f)))throw new Error('Unsupported exact Node test argv');
  if(!relative(input.typescript.config)||!input.typescript.config.endsWith('.json')||(input.typescript.traceResolution!==undefined&&typeof input.typescript.traceResolution!=='boolean'))throw new Error('Unsupported exact compiler config');
  for(const root of [input.primary.root,input.draft.root,input.draft.worktreesRoot,input.installation.root,input.compiler.root,input.workParent])await canonicalDirectory(root);
  const workStat=await fs.stat(input.workParent);
  if(workStat.uid!==process.getuid?.()||(workStat.mode&0o077))throw new Error('Preparation parent must be private and owned');
  const sourceRoots=[input.primary.root,input.draft.root,input.installation.root,input.compiler.root,...input.installation.sources.map(a=>a.root)];
  if(sourceRoots.some(root=>within(root,input.workParent)||within(input.workParent,root))||[input.primary.root,input.draft.root].some(root=>within(root,input.installation.root)||within(input.installation.root,root)))throw new Error('Preparation/source isolation mismatch');
  const checkpoint=()=>{preparationCheckpoint(signal);return Promise.resolve();};
  // Trusted caller supplies the existing Coding task's exact owned path and identities.
  // A familiar prefix alone is insufficient: canonical identities, shared metadata,
  // linked-worktree registration and the task base must all still match.
  const {primary,draft}=input;
  if(!/^task_[a-zA-Z0-9-]+$/.test(draft.taskId)||draft.root!==path.join(draft.worktreesRoot,draft.taskId)
    ||within(primary.root,draft.root)||within(draft.root,primary.root)||primary.base!==draft.base
    ||!(await fs.lstat(path.join(draft.root,'.git'))).isFile()||(await fs.stat(draft.root)).uid!==process.getuid?.())throw new Error('Owned draft worktree/base mismatch');
  for(const selected of [primary,draft])if(JSON.stringify(await codingRepositoryIdentity(selected.root,checkpoint))!==JSON.stringify(selected.repository))throw new Error('Primary/draft repository identity changed');
  for(const key of ['commonPath','commonDevice','commonInode'] as const)if(primary.repository[key]!==draft.repository[key])throw new Error('Draft belongs to a different repository');
  const listed=(await codingGit(primary.root,['worktree','list','--porcelain','-z'],45_000,1024*1024,signal)).stdout.toString('utf8').split('\0\0');
  if(!listed.some(record=>{const fields=record.split('\0');return fields.includes('worktree '+draft.root)&&fields.includes('HEAD '+draft.base);}))throw new Error('Draft is not the registered worktree at the approved base');
  await assertCodingPrimaryClean(primary.root,primary.base,checkpoint);
  const captured=expected??await captureCodingCandidate(draft.root,draft.base,checkpoint);
  if(expected)await confirmCodingCandidate(draft.root,draft.base,expected,checkpoint);
  if(codingCandidateContentDigest(captured)!==draft.expectedDigest)throw new Error('Draft content digest mismatch');
  const candidate=await inspectDependencySource(input.draft.root,[input.draft.root],{signal,excludeGit:true});
  if(candidate.digest!==input.draft.identity.digest||candidate.stabilityDigest!==input.draft.identity.stabilityDigest||input.draft.identity.root!==input.draft.root)throw new Error('Candidate identity changed');
  for(const [root,expected] of [[input.draft.root,input.draft],[input.installation.root,input.installation]] as const) {
    for(const [name,digest] of [['package.json',expected.manifestSha256],['package-lock.json',expected.lockSha256]])if(!hashPattern.test(digest)||await fileHash(path.join(root,name))!==digest)throw new Error('Manifest/lock identity mismatch');
  }
  if(input.draft.manifestSha256!==input.installation.manifestSha256||input.draft.lockSha256!==input.installation.lockSha256)throw new Error('External installation does not match candidate manifest/lock');
  const manifest=await jsonFile(input.draft.root,'package.json'),lock=await jsonFile(input.draft.root,'package-lock.json');
  await verifyDependencyApprovals(input.installation.sources,signal);
  const selected:SelectedPackage[]=[];
  for(const p of input.installation.packages) {
    const location=p.location??`node_modules/${p.name}`;
    if(packageAt(location)!==p.name||!input.installation.sources.some(a=>a.root===p.root&&(a.excludeNestedNodeModules===true||!a.identity.files.some(file=>file.relative==='node_modules'||file.relative.startsWith('node_modules/')))))throw new Error('Unapproved package source/location');
    if(await fs.realpath(path.join(input.installation.root,location))!==p.root)throw new Error('Package differs from selected installation');
    selected.push({name:p.name,location,root:p.root,manifest:await jsonFile(p.root,'package.json')});
  }
  validateLockedGraph(manifest,lock,selected,{os:process.platform,arch:os.arch()});
  if(tsx) {
    for(const p of TSX_PACKAGES)if(!selected.some(s=>s.name===p.name&&s.location==='node_modules/'+p.name))throw new Error('Missing exact approved loader package');
    await verifyTsxPackages(path.join(input.installation.root,'node_modules'));
  }
  const compiler=await jsonFile(input.compiler.root,'package.json');
  if(compiler.name!=='typescript'||compiler.version!==input.compiler.version||input.compiler.identity.digest!==QUALIFIED_TYPESCRIPT_DIGEST)throw new Error('Unqualified compiler package');
  await verifyDependencyApprovals([{root:input.compiler.root,identity:input.compiler.identity}],signal);
  if(await fileHash(COMPATIBILITY_TOOLS.typescript)!==await fileHash(path.join(input.compiler.root,'lib/typescript.js'))||await fileHash(COMPATIBILITY_TOOLS.semver)!==QUALIFIED_SEMVER_SHA256)throw new Error('Unqualified configuration/range parser bytes');
  for(const file of [input.runtime.source,input.helper.path])if(await fs.realpath(file)!==file||!(await fs.lstat(file)).isFile())throw new Error('Noncanonical executable/helper input');
  if(await fileHash(input.runtime.source)!==input.runtime.sha256||await fileHash(input.helper.path)!==input.helper.sha256)throw new Error('Executable/helper identity changed');
  for(const name of [input.typescript.config,...input.testArgv.slice(offset)])if(!(await fs.stat(path.join(input.draft.root,name))).isFile())throw new Error('Missing exact approved entry file');
  preparationCheckpoint(signal);return captured;
}
function staticChecks(captured:CodingCandidate,signal?:AbortSignal) {
  // Empty drafts are valid checks; the legacy nonempty inspector stays unchanged.
  if(!captured.entries.length)return;
  for(const entry of captured.entries) {
    preparationCheckpoint(signal);
    if(!relative(entry.path))throw new Error('Static path check failed');
    const text=entry.after?.text;
    if(text!==undefined&&text.split('\n').some(line=>/[ \t]+$|^ +\t/.test(line)))throw new Error('Static whitespace check failed: '+entry.path);
  }
  // Keep the accepted inspector's before AND after secret semantics, including deletions.
  if(!inspectCodingCandidate(captured,relative).secretFree)throw new Error('Static secret-pattern check failed in captured changes');
}
const unavailable=(reason:string,binding:string):CommandResult=>({status:'unavailable',reason,binding});
export async function prepareProjectChecks(request:ProjectCheckRequest,signal?:AbortSignal):Promise<ProjectPreparation> {
  const input=structuredClone(request);let artifactRoot:string|undefined;let staticFailure=false;
  try {
    const captured=await validateRequest(input,signal);
    artifactRoot=await fs.mkdtemp(path.join(input.workParent,'check-'));await fs.chmod(artifactRoot,0o700);
    const jobRoot=path.join(artifactRoot,'job');await fs.mkdir(jobRoot,{mode:0o700});
    const candidate=path.join(jobRoot,'candidate'),dependencies=path.join(jobRoot,'node_modules'),runtime=path.join(jobRoot,'runtime'),scratch=path.join(jobRoot,'scratch'),output=path.join(jobRoot,'output');
    await copyCleanCheckSource(input.draft.root,candidate,input.draft.identity,signal);
    const copied=await inspectDependencySource(candidate,[candidate],{signal});
    if(copied.digest!==input.draft.identity.digest)throw new Error('Private draft copy differs from verified inventory');
    try {staticChecks(captured,signal);}catch(e){staticFailure=String(e).startsWith('Error: Static ');throw e;}
    const dependencyCopy=await copyApprovedDependencies(input.installation.sources,input.installation.packages,dependencies,signal);
    if(dependencyCopy.files.some(f=>f.kind==='file'&&/\.(?:node|dylib|so)$/.test(f.relative)))throw new Error('UNAVAILABLE: native addon requires separate qualification');
    await fs.mkdir(runtime,{mode:0o700});const executable=path.join(runtime,'node');preparationCheckpoint(signal);
    await fs.copyFile(input.runtime.source,executable);await fs.chmod(executable,0o755);
    const privateCompiler=path.join(runtime,'typescript');await copyCleanCheckSource(input.compiler.root,privateCompiler,input.compiler.identity,signal);
    const compilerCopy=await inspectDependencySource(privateCompiler,[privateCompiler],{signal});
    const configSelection=parseApprovedConfig(candidate,dependencies,privateCompiler,input.typescript.config,copied,dependencyCopy,compilerCopy);
    for(const name of [scratch,output,path.join(artifactRoot,'control-ts'),path.join(artifactRoot,'control-tests')])await fs.mkdir(name,{mode:0o700});
    await validateRequest(input,signal,captured);if(await fileHash(executable)!==input.runtime.sha256)throw new Error('Runtime copy changed');
    const compilerProfile = input.profileId === TSX_CHECK_PROFILE ? PROJECT_CHECK_PROFILE : input.profileId;
    const common={version:1 as const,profileId:compilerProfile,draftDigest:input.draft.expectedDigest,jobRoot,candidate,dependencies,runtime,scratch,output,executable,helper:input.helper.path,limits:input.limits as Partial<CheckLimits>};
    const tsArgv=[path.join(runtime,'typescript/lib/tsc.js'),'--noEmit','--incremental','false','--project',path.join(candidate,input.typescript.config),...(input.typescript.traceResolution?['--traceResolution']:[])];
    const jobs={typescript:await sealCodingCheckJob({...common,jobId:input.jobId+'-ts',control:path.join(artifactRoot,'control-ts'),argv:tsArgv}),tests:await sealCodingCheckJob({...common,profileId:input.profileId,...(input.profileId===TSX_CHECK_PROFILE?{execution:TSX_EXECUTION}:{}),jobId:input.jobId+'-tests',control:path.join(artifactRoot,'control-tests'),argv:input.testArgv.map((v,i)=>i<(input.profileId===TSX_CHECK_PROFILE?4:2)?v:path.join(candidate,v))})};
    const body={version:1 as const,request:input,artifactRoot,captured,configSelection,compatibilityModuleSha256:await fileHash(compatibilityPath),semverSha256:await fileHash(COMPATIBILITY_TOOLS.semver),typescriptParserSha256:await fileHash(COMPATIBILITY_TOOLS.typescript),copiedInventory:copied.digest,installationInventory:dependencyCopy.digest,compilerInventory:await fingerprintCheckTree(path.join(runtime,'typescript')),candidateInventory:jobs.tests.inputs.candidate,moduleSha256:await fileHash(modulePath),snapshotModuleSha256:await fileHash(snapshotPath),jobs};
    preparationCheckpoint(signal);const binding=checkHash(JSON.stringify(body));
    return {status:'ready',reason:'private_inputs_prepared',artifactRoot,static:{status:'passed',reason:'clean_primary_and_captured_draft_verified; changed_after_whitespace_and_before_after_secret_patterns_checked; locked_private_dependency_closure_and_TypeScript_config_selection_verified; syntax_requires_compiler_tests',binding},prepared:{...body,binding}};
  }catch(e){const reason=String(e),status=signal?.aborted?'cancelled':'unavailable';return {status,reason,artifactRoot,static:{status:staticFailure?'failed':status,reason}};}
}
async function verifyPrepared(p:PreparedProjectChecks,signal?:AbortSignal) {
  preparationCheckpoint(signal);const {binding,...body}=p;
  if(checkHash(JSON.stringify(body))!==binding||await fileHash(modulePath)!==p.moduleSha256||await fileHash(snapshotPath)!==p.snapshotModuleSha256||await fileHash(compatibilityPath)!==p.compatibilityModuleSha256||await fileHash(COMPATIBILITY_TOOLS.semver)!==p.semverSha256||await fileHash(COMPATIBILITY_TOOLS.typescript)!==p.typescriptParserSha256)throw new Error('Prepared profile binding changed');
  await validateRequest(p.request,signal,p.captured);await verifySealedJob(p.jobs.typescript);await verifySealedJob(p.jobs.tests);
  const privateCompiler=path.join(p.jobs.typescript.runtime,'typescript');
  const selected=parseApprovedConfig(p.jobs.tests.candidate,p.jobs.tests.dependencies,privateCompiler,p.request.typescript.config,
    await inspectDependencySource(p.jobs.tests.candidate,[p.jobs.tests.candidate],{signal}),
    await inspectDependencySource(p.jobs.tests.dependencies,[p.jobs.tests.dependencies],{signal}),
    await inspectDependencySource(privateCompiler,[privateCompiler],{signal}));
  if(JSON.stringify(selected)!==JSON.stringify(p.configSelection))throw new Error('TypeScript config selection changed after preparation');
  preparationCheckpoint(signal);
}
export async function runPreparedProjectChecks(prepared:PreparedProjectChecks,signal?:AbortSignal):Promise<ProjectCheckResults> {
  const p=structuredClone(prepared),result:ProjectCheckResults={binding:p.binding,artifactRoot:p.artifactRoot,static:{status:'passed',reason:'prepared_binding_verified',binding:p.binding},typescript:unavailable('not_started',p.binding),tests:unavailable('not_started',p.binding),retainArtifacts:false};
  try {
    await verifyPrepared(p,signal);
    for(const kind of ['typescript','tests'] as const) {
      preparationCheckpoint(signal);await verifyPrepared(p,signal);
      const receipt=await runCodingCheck(p.jobs[kind],signal);result[kind]={status:receipt.status,reason:receipt.reason,binding:p.binding,receipt};
      if(receipt.settlement==='unknown'||receipt.status==='unknown'){result.retainArtifacts=true;break;}
      if(['cancelled','timed_out','limit_exceeded','unavailable'].includes(receipt.status))break;
    }
    // Provenance/source changes invalidate acceptance; actual runner receipts stay intact.
    await validateRequest(p.request,signal,p.captured);
  }catch(e) {
    const status=signal?.aborted?'cancelled':'unavailable',reason=String(e);result.static={status,reason,binding:p.binding};
    for(const kind of ['typescript','tests'] as const)if(!result[kind].receipt||!signal?.aborted&&result[kind].receipt!.status!=='unknown')result[kind]={...result[kind],status,reason};
    if(signal?.aborted&&(result.typescript.receipt||result.tests.receipt))result.static={status:'passed',reason:'verified_before_launch; cancellation preserves prior command results',binding:p.binding};
  }
  return result;
}
