import { RELEASE_NODE_SHA256 } from './releaseNodeDigest.ts';
/** Internal, trusted-caller-only adapter. No PE grants, route or canonical store.
 * The caller owns prepared private inputs and binds them before execution.
 * A profile ID is attribution, never permission supplied by model/test code. */
import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { TSX_CHECK_PROFILE, TSX_EXECUTION, privateEsbuild, verifyTsxPackages } from './codingTsxProfile.ts';

export const CHECK_LIMITS = Object.freeze({ wallMs: 90_000, outputBytes: 1_048_576,
  fileBytes: 67_108_864, generatedBytes: 268_435_456, processes: 32, graceMs: 2000, drainMs: 2000 });
export type CheckLimits = {[K in keyof typeof CHECK_LIMITS]:number};
export type CheckJob = { version: 1; jobId: string; profileId: string; draftDigest: string;
  jobRoot: string; candidate: string; dependencies: string; runtime: string;
  scratch: string; output: string; control: string; executable: string; helper: string;
  argv: string[]; execution?: typeof TSX_EXECUTION; limits?: Partial<CheckLimits> };
export type SealedCheckJob = Omit<CheckJob, 'limits'> & { limits: CheckLimits;
  inputs: {candidate: string; dependencies: string; runtime: string; executable: string; helper: string; sandbox: string; watchdog: string; adapter: string; hostExecutable: string; releaseDigest: string; tsxProfile: string; esbuild: string|null};
  environment: Record<string,string>; profileSha256: string; jobSha256: string };
export type ProcessIdentity = {pid: number; ppid: number; group: number; status: number; sec: number; usec: number};
export type CheckReceipt = { version: 1; binding: {jobId: string; profileId: string; draftDigest: string; jobSha256?: string};
  status: 'passed'|'failed'|'cancelled'|'timed_out'|'limit_exceeded'|'unavailable'|'unknown';
  settlement: 'not_started'|'confirmed_foreground'|'unknown'; reason: string;
  command: {executable: string; argv: string[]}; environment: Record<string,string>; platform: {os: string; release: string; arch: string; hostNode: string};
  profileSha256: string; profile: string; inputs: SealedCheckJob['inputs'] | null; inputsUnchanged: boolean;
  startedAt: number; finishedAt: number; durationMs: number; exitCode: number|null; exitSignal: string|null;
  stdout: {text: string; bytes: number; sha256: string; retainedBytes: number; omittedBytes: number};
  stderr: {text: string; bytes: number; sha256: string; retainedBytes: number; omittedBytes: number};
  observed: ProcessIdentity[]; signals: {pid: number; sec: number; usec: number; signal: number}[];
  cleanup: {monitoringLost: boolean; rootExitObserved: boolean;
    helperAttempts: {pid: number; sec: number; usec: number; signal: number; outcome: 'completed'|'identity_mismatch'|'unavailable'}[];
    rootHandleAttempts: {signal: number; accepted: boolean; error?: string}[];
    knownUnresolved: ProcessIdentity[]};
  peakProcesses: number; peakGeneratedBytes: number; custodyObservation?: {successfulSamples:number;emptySamples:number;retainedIdentities:number;overflowSample:{members:number;unretained:number;sha256:string}|null}; limitations: readonly string[] };
export const CHECK_LIMITATIONS = Object.freeze([
  'macOS sandbox-exec/custom Seatbelt profiles are deprecated and require qualification on the actual OS/runtime.',
  'Only foreground jobs and accounted-for descendants are supported; arbitrary detached daemons are not proven contained in lifetime.',
  'Filesystem/network restrictions are inherited; root exit and sent signals alone are not settlement proof.',
  'Process count and aggregate generated storage are sampled termination thresholds, not instantaneous kernel quotas or aggregate memory limits.',
  'Unknown settlement cannot PASS; callers must preserve the job and block conflicting work until separately resolved.',
  'No dependency acquisition, general dependency copying, TypeScript profile, public route, PE integration or canonical recovery is implemented.',
]);
export const checkHash = (bytes: string|Buffer) => createHash('sha256').update(bytes).digest('hex');
export async function fileHash(file: string) { return checkHash(await fs.readFile(file)); }
const within = (parent: string, child: string) => child === parent || child.startsWith(parent + path.sep);
async function canonical(file: string, directory: boolean) {
  if (!path.isAbsolute(file) || /[\x00-\x1f\x7f]/.test(file) || path.resolve(file) !== file || await fs.realpath(file) !== file) throw new Error('Noncanonical check path');
  const st = await fs.lstat(file);
  if (st.isSymbolicLink() || (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1)) throw new Error('Unsupported check input');
  return st;
}
export async function fingerprintCheckTree(root: string) {
  await canonical(root, true);
  const hash = createHash('sha256'); let count = 0, total = 0;
  async function visit(dir: string, rel: string) {
    for (const name of (await fs.readdir(dir)).sort()) {
      if (++count > 100_000) throw new Error('Check inventory entry limit');
      const file = path.join(dir, name), key = rel ? `${rel}/${name}` : name;
      const st = await fs.lstat(file);
      if (st.isSymbolicLink() || (!st.isDirectory() && (!st.isFile() || st.nlink !== 1))) throw new Error('Check inputs must be private regular files/directories');
      hash.update(JSON.stringify([key, st.mode & 0o777, st.isDirectory() ? 'dir' : st.size]));
      if (st.isDirectory()) await visit(file, key);
      else {
        if ((total += st.size) > 1024 * 1024 * 1024) throw new Error('Check inventory byte limit');
        const bytes = await fs.readFile(file); const after = await fs.lstat(file);
        if (bytes.length !== st.size || st.ino !== after.ino || st.dev !== after.dev || st.mtimeMs !== after.mtimeMs || st.ctimeMs !== after.ctimeMs) throw new Error('Check input changed during inventory');
        hash.update(bytes);
      }
    }
  }
  await visit(root, ''); return hash.digest('hex');
}
/** Fixed generator: no caller policy fragments, extra read paths or env passthrough. */
export function codingCheckEnvironment(job: CheckJob):Record<string,string> {
  return {PATH:job.runtime,HOME:job.scratch,TMPDIR:job.scratch,LANG:'C',LC_ALL:'C',UV_THREADPOOL_SIZE:'2',
    ...(job.profileId===TSX_CHECK_PROFILE&&job.execution===TSX_EXECUTION?{TSX_DISABLE_CACHE:'1'}:{})};
}
export function codingCheckProfile(job: CheckJob) {
  const executables=[job.executable,...(job.profileId===TSX_CHECK_PROFILE&&job.execution===TSX_EXECUTION?[privateEsbuild(job.dependencies)]:[])];
  const literal = (s: string) => `(literal ${JSON.stringify(s)})`;
  const subpath = (s: string) => `(subpath ${JSON.stringify(s)})`;
  const parents = new Set<string>();
  for (const file of [job.candidate, job.dependencies, job.runtime, job.scratch, job.output]) {
    let p = path.dirname(file); while (!parents.has(p)) { parents.add(p); if (p === '/') break; p = path.dirname(p); }
  }
  return `(version 1)
(deny default)
(allow process-fork)
(allow process-exec ${executables.map(literal).join(' ')})
(allow file-map-executable ${executables.map(literal).join(' ')} ${['/System/Library','/usr/lib','/System/Volumes/Preboot/Cryptexes/OS/System/Library/dyld'].map(subpath).join(' ')})
(allow signal (target same-sandbox))
(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name "kern.osrelease" "kern.ostype" "kern.version" "kern.hostname" "kern.osversion" "kern.osproductversion" "kern.maxfilesperproc" "kern.argmax" "sysctl.name2oid" "machdep.ptrauth_enabled" "vm.malloc_ranges"))
; macOS 27 libignition uses this exact directory as an openat root (dyld-support.sb).
(allow file-read* (literal "/"))
(allow file-read-metadata ${[...parents].map(literal).join(' ')})
(allow file-read* ${[job.candidate,job.dependencies,job.runtime,job.scratch,job.output,'/System/Library','/usr/lib','/System/Volumes/Preboot/Cryptexes/OS/System/Library/dyld'].map(subpath).join(' ')} ${literal('/dev/null')} ${literal('/dev/urandom')} ${literal('/dev/random')})
(allow file-write* ${[job.scratch,job.output].map(subpath).join(' ')} ${literal('/dev/null')})
`;
}
export async function validateCheckJob(job: CheckJob) {
  if (process.platform !== 'darwin') throw new Error('UNAVAILABLE: macOS Seatbelt required');
  if (job.version !== 1 || !/^[a-zA-Z0-9._/-]{1,128}$/.test(job.jobId) || !/^[a-zA-Z0-9._/-]{1,128}$/.test(job.profileId) || !/^[a-f0-9]{64}$/.test(job.draftDigest)) throw new Error('Invalid trusted job binding');
  const root = await canonical(job.jobRoot,true);
  if (root.uid !== process.getuid?.() || (root.mode & 0o077) !== 0) throw new Error('Job root must be private and owned');
  const dirs = [job.candidate,job.dependencies,job.runtime,job.scratch,job.output];
  if (new Set(dirs).size !== dirs.length || dirs.some(d=>path.dirname(d)!==job.jobRoot)) throw new Error('Job paths must be distinct private siblings');
  for (const dir of dirs) await canonical(dir,true);
  const control = await canonical(job.control,true);
  if (control.uid !== root.uid || (control.mode & 0o077) !== 0 || within(job.jobRoot,job.control) || within(job.control,job.jobRoot)) throw new Error('Control path must be private and disjoint');
  await canonical(job.executable,false); await canonical(job.helper,false);
  if (!within(job.runtime,job.executable) || within(job.jobRoot,job.helper)) throw new Error('Executable/helper placement unavailable');
  if (!Array.isArray(job.argv) || job.argv.length > 64 || job.argv.some(a=>typeof a!=='string'||a.includes('\0')||Buffer.byteLength(a)>8192)) throw new Error('Invalid exact argv');
  for (const [key,value] of Object.entries(job.limits ?? {})) {
    if (!(key in CHECK_LIMITS) || !Number.isSafeInteger(value) || value < 1 || value > CHECK_LIMITS[key as keyof CheckLimits]) throw new Error('Unsupported check limit');
  }
  if((job.profileId===TSX_CHECK_PROFILE)!==(job.execution===TSX_EXECUTION)||job.execution!==undefined&&job.execution!==TSX_EXECUTION)throw new Error('Unsupported closed execution profile');
  codingCheckProfile(job);
  if(job.execution===TSX_EXECUTION) {
    if(await fileHash(job.executable)!==RELEASE_NODE_SHA256||process.arch!=='arm64'||os.release()!=='27.0.0'||job.executable!==path.join(job.runtime,'node')
      ||job.argv.length<5||job.argv.slice(0,4).join('\0')!==['--import','tsx','--test','--test-concurrency=1'].join('\0')
      ||job.argv.slice(4).some(f=>!within(job.candidate,f)||!f.endsWith('.test.ts')||path.resolve(f)!==f))throw new Error('Unsupported closed tsx command');
    await verifyTsxPackages(job.dependencies);
  }
  await canonical('/usr/bin/sandbox-exec',false);
}
export async function checkInputIdentities(job: CheckJob) {
  return {candidate: await fingerprintCheckTree(job.candidate), dependencies: await fingerprintCheckTree(job.dependencies),
    runtime: await fingerprintCheckTree(job.runtime), executable: await fileHash(job.executable), helper: await fileHash(job.helper),
    sandbox: await fileHash('/usr/bin/sandbox-exec'), hostExecutable: await fileHash(process.execPath),
    watchdog: await fileHash(fileURLToPath(new URL('./codingCheckWatchdog.ts',import.meta.url))),
    adapter: await fileHash(fileURLToPath(import.meta.url)),
    releaseDigest: await fileHash(fileURLToPath(new URL('./releaseNodeDigest.ts',import.meta.url))),
    tsxProfile: await fileHash(fileURLToPath(new URL('./codingTsxProfile.ts',import.meta.url))),
    esbuild: job.execution===TSX_EXECUTION?await fileHash(privateEsbuild(job.dependencies)):null};
}
export async function sealCodingCheckJob(input: CheckJob): Promise<SealedCheckJob> {
  const job = structuredClone(input); await validateCheckJob(job);
  const body = {...job, environment:codingCheckEnvironment(job), limits: {...CHECK_LIMITS,...job.limits}, inputs: await checkInputIdentities(job), profileSha256:checkHash(codingCheckProfile(job))};
  return {...body, jobSha256:checkHash(JSON.stringify(body))};
}
export function emptyReceipt(job: SealedCheckJob): CheckReceipt {
  const stream = () => ({text:'',bytes:0,sha256:checkHash(''),retainedBytes:0,omittedBytes:0});
  return { version:1, binding:{jobId:job.jobId,profileId:job.profileId,draftDigest:job.draftDigest,jobSha256:job.jobSha256},
    status:'unavailable',settlement:'not_started',reason:'not_started',command:{executable:job.executable,argv:[...job.argv]},environment:codingCheckEnvironment(job),
    platform:{os:process.platform,release:os.release(),arch:os.arch(),hostNode:process.version}, profileSha256:job.profileSha256,
    profile:codingCheckProfile(job),inputs:job.inputs,inputsUnchanged:false,startedAt:Date.now(),finishedAt:Date.now(),durationMs:0,
    exitCode:null,exitSignal:null,stdout:stream(),stderr:stream(),observed:[],signals:[],
    cleanup:{monitoringLost:false,rootExitObserved:false,helperAttempts:[],rootHandleAttempts:[],knownUnresolved:[]},
    peakProcesses:0,peakGeneratedBytes:0,limitations:CHECK_LIMITATIONS };
}
export async function verifySealedJob(job: SealedCheckJob) {
  const {jobSha256,...body} = job;
  if (checkHash(JSON.stringify(body)) !== jobSha256) throw new Error('Sealed job changed');
  await validateCheckJob(job);
  if (JSON.stringify(codingCheckEnvironment(job))!==JSON.stringify(job.environment)||checkHash(codingCheckProfile(job)) !== job.profileSha256 || JSON.stringify(await checkInputIdentities(job)) !== JSON.stringify(job.inputs)) throw new Error('Sealed check inputs changed');
}
export async function runCodingCheck(input: SealedCheckJob, signal?: AbortSignal): Promise<CheckReceipt> {
  const job = structuredClone(input), refusal = emptyReceipt(job);
  try {
    await verifySealedJob(job);
    if (signal?.aborted) return {...refusal,status:'cancelled',reason:'stop_before_start'};
    const jobFile=path.join(job.control,'job.json');
    await fs.writeFile(jobFile,JSON.stringify(job),{flag:'wx',mode:0o600});
    const watchdog=fileURLToPath(new URL('./codingCheckWatchdog.ts',import.meta.url));
    return await new Promise<CheckReceipt>((resolve) => {
      const child=spawn(process.execPath,[watchdog,jobFile],{detached:true,stdio:['pipe','ignore','pipe'],
        env:{PATH:'/usr/bin:/bin',LANG:'C',LC_ALL:'C'}});
      let diagnostic=''; let spawned=false;
      child.once('spawn',()=>{spawned=true;});
      child.stderr.on('data',(b:Buffer)=>{if(diagnostic.length<16384)diagnostic+=b.toString('utf8').slice(0,16384-diagnostic.length);});
      child.stdin.on('error',()=>{});
      const stop=()=>{child.stdin.end('stop\n');};
      signal?.addEventListener('abort',stop,{once:true}); if(signal?.aborted)stop();
      child.once('error',e=>{diagnostic=e.message;});
      child.once('close',async()=>{
        signal?.removeEventListener('abort',stop);
        try {
          const raw=await fs.readFile(path.join(job.control,'receipt.json'),'utf8');
          if(Buffer.byteLength(raw)>128*1024)throw new Error('Oversized watchdog receipt');
          const result=JSON.parse(raw) as CheckReceipt;
          if(result.version!==1 || result.binding.jobSha256!==job.jobSha256 || result.profileSha256!==job.profileSha256)throw new Error('Watchdog receipt binding mismatch');
          resolve(result);
        } catch(e) { resolve({...refusal,status:spawned?'unknown':'unavailable',settlement:spawned?'unknown':'not_started',reason:`watchdog_receipt_unavailable: ${diagnostic || String(e)}`}); }
      });
    });
  } catch(e) {return {...refusal,reason:String(e)};}
}
