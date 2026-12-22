/**
 * Scoring sandbox for hidden tests (runs after FINAL, on a copy of the agent's tree).
 *
 * Layers, all built in (no new deps):
 * 1. Node permission model: `--permission` with fs reads limited to the work copy, the runner
 *    folder and the private tmp; fs writes limited to the work copy, a private HOME and a private
 *    TMPDIR. No child processes, workers, addons, WASI or inspector — except fixtures marked
 *    `scoring.childProcess`, whose hidden tests never import agent code in-process and start every
 *    agent-code child with the stricter CHILD args (reads: work + tmp, writes: tmp, no children).
 * 2. Network and host sockets: Node 24 has no network permission and does not fs-gate
 *    `net.connect({ path })`, so the whole process tree runs in an OS sandbox:
 *    - Linux `unshare-jail` (complete): `unshare --user --map-root-user --net --mount` plus JAIL_SCRIPT,
 *      which builds a fresh tmpfs root holding only read-only /usr (+ its /bin, /lib… links), four
 *      /dev nodes and the sandbox root bound back in at its own path, chroots into it and drops every
 *      capability (setpriv: empty bounding set, noroot securebits, no_new_privs). There is no /proc,
 *      /tmp, /run, /var/run, /dev/shm, /home or other host directory, so no host Unix socket is
 *      reachable by path; abstract sockets and TCP/UDP are cut by the empty network namespace. Any
 *      failed mount step exits before Node starts (set -e), so scoring never runs half-isolated.
 *    - Linux `unshare-net` (partial, dev only): network namespace without the mount layer. Host Unix
 *      sockets stay reachable, so scoring refuses it unless `allowUnisolatedNetwork` is set.
 *    - macOS `sandbox-exec` (int-b69190 BA M-S2: deny default; reads only the sandbox root, the Node
 *      install and system libraries; writes only work/home/tmp; no network or Unix sockets). Accepted
 *      only after an end-to-end containment probe (CONTAINMENT_CHECK). Native run: build smoke checklist.
 *    No complete isolation => scoring refuses (fail closed) unless the caller explicitly opts in.
 * 3. Env stripped to PATH/HOME/TMPDIR/LANG/LC_ALL (+ the child args for child-process fixtures).
 * Limits are documented in B1-FIXES-NOTES.md (in-process cheating against node:test or assert is
 * not prevented; macOS layer untested on the box).
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { constants, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import net from 'node:net';

export type ScoringSandbox = { readonly root: string; readonly work: string; readonly runner: string; readonly home: string; readonly tmp: string };
export type NetworkIsolation = { readonly kind: 'unshare-jail' | 'unshare-net' | 'sandbox-exec' | 'none'; readonly prefix: (box: ScoringSandbox) => string[] };

/** Kinds that cut the network and every host Unix socket; anything else needs the explicit opt-in to score. */
export const COMPLETE_ISOLATION: ReadonlySet<NetworkIsolation['kind']> = new Set(['unshare-jail', 'sandbox-exec']);

export const CHILD_ARGS_ENV = 'ZER0_SANDBOX_CHILD_ARGS';

export async function makeSandbox(base = os.tmpdir()): Promise<ScoringSandbox> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(base, 'zer0-harness-score-')));
  const box = { root, work: path.join(root, 'work'), runner: path.join(root, 'runner'), home: path.join(root, 'home'), tmp: path.join(root, 'tmp') };
  for (const dir of [box.work, box.runner, box.home, box.tmp, path.join(root, JAIL_DIR)]) await fs.mkdir(dir, { mode: 0o700 });
  return box;
}

/** Flags for the hidden-test process. */
export function nodePermissionArgs(box: ScoringSandbox, options: { childProcess?: boolean } = {}): string[] {
  return ['--permission', `--allow-fs-read=${box.work}`, `--allow-fs-read=${box.runner}`, `--allow-fs-read=${box.tmp}`,
    `--allow-fs-write=${box.work}`, `--allow-fs-write=${box.home}`, `--allow-fs-write=${box.tmp}`,
    ...(options.childProcess ? ['--allow-child-process'] : [])];
}

/** Flags hidden tests must put on every Node child that runs agent code (no further children). */
export function childPermissionArgs(box: ScoringSandbox): string[] {
  return ['--permission', `--allow-fs-read=${box.work}`, `--allow-fs-read=${box.tmp}`, `--allow-fs-write=${box.tmp}`];
}

export function sandboxEnv(box: ScoringSandbox, options: { childProcess?: boolean } = {}): NodeJS.ProcessEnv {
  return { PATH: '/usr/bin:/bin', HOME: box.home, TMPDIR: box.tmp, LANG: 'C', LC_ALL: 'C',
    ...(options.childProcess ? { [CHILD_ARGS_ENV]: JSON.stringify(childPermissionArgs(box)) } : {}) };
}

/** Empty mount point for the Linux jail root (inside the sandbox root, so nothing outside is touched). */
export const JAIL_DIR = '.jail';
/**
 * Runs inside `unshare --user --map-root-user --net --mount` as `sh -euc JAIL_SCRIPT zer0-jail <root> <cmd…>`.
 * Mount namespace propagation is private (unshare default), so nothing leaks to the host. Binds are
 * non-recursive: submounts of /usr and of the sandbox root (including the jail itself) stay hidden.
 */
export const JAIL_SCRIPT = [
  'R=$1; shift; C=$(pwd -P); N=$R/' + JAIL_DIR,
  'case "$C" in "$R"/*) ;; *) echo "zer0-jail: cwd outside the sandbox" >&2; exit 97;; esac',
  'mount -t tmpfs -o uid=0,gid=0,mode=0755,size=1m,nosuid,nodev zer0-jail "$N"',
  'mkdir "$N/usr" "$N/dev"',
  'mount --bind /usr "$N/usr"; mount -o remount,bind,ro,nosuid,nodev "$N/usr"',
  'for l in bin lib lib64 sbin; do if [ -L "/$l" ]; then ln -s "$(readlink "/$l")" "$N/$l";'
    + ' elif [ -d "/$l" ]; then mkdir "$N/$l"; mount --bind "/$l" "$N/$l"; mount -o remount,bind,ro,nosuid,nodev "$N/$l"; fi; done',
  'for d in null zero random urandom; do : > "$N/dev/$d"; mount --bind "/dev/$d" "$N/dev/$d"; done',
  'mkdir -p "$N$R"; mount --bind "$R" "$N$R"; mount -o remount,bind,nosuid,nodev "$N$R"',
  'mount -o remount,bind,ro,nosuid,nodev "$N"',
  'exec /usr/sbin/chroot "$N" /usr/bin/setpriv --no-new-privs --inh-caps=-all --bounding-set=-all'
    + ' --securebits=+noroot,+noroot_locked,+no_setuid_fixup,+no_setuid_fixup_locked'
    + ` -- /bin/sh -c 'cd "$1" && shift && unset PWD OLDPWD && exec "$@"' zer0-jailed "$C" "$@"`,
].join('\n');
export function jailPrefix(box: ScoringSandbox) {
  return ['unshare', '--user', '--map-root-user', '--net', '--mount', '--', '/bin/sh', '-euc', JAIL_SCRIPT, 'zer0-jail', box.root];
}

const quote = (p: string) => '"' + p.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
/** macOS Seatbelt profile (int-b69190 BA M-S2), deny default like the oMLX worker profile (O-S1):
 *  exec/map only the Node install, reads only the sandbox root, the Node install and system libraries,
 *  writes only work/home/tmp, no network and no Unix-socket connect or bind. The user's home is never allowed. */
export function macProfile(box: ScoringSandbox, node = process.execPath) {
  const prefix = path.dirname(path.dirname(node));
  return ['(version 1)', '(deny default)',
    `(allow process-exec (literal ${quote(node)}))`, '(allow process-fork)',
    `(allow file-map-executable (subpath ${quote(prefix)}) (subpath "/usr/lib") (subpath "/System/Library") (subpath "/System/Volumes/Preboot/Cryptexes/OS/System/Library/dyld"))`,
    `(allow file-read* (subpath ${quote(box.root)}) (subpath ${quote(prefix)}) (subpath "/usr/lib") (subpath "/usr/share/icu") (subpath "/System/Library")`
      + ' (subpath "/System/Volumes/Preboot/Cryptexes/OS/System/Library/dyld") (subpath "/usr/share/zoneinfo") (subpath "/private/var/db/timezone")'
      + ' (literal "/private/etc/localtime") (literal "/") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random"))',
    '(allow file-read-metadata)',
    '(deny network*)', '(deny network-outbound (remote unix-socket))', '(deny network-bind (local unix-socket))',
    '(deny file-write*)',
    `(allow file-write* (subpath ${quote(box.work)}) (subpath ${quote(box.home)}) (subpath ${quote(box.tmp)}) (literal "/dev/null"))`,
    '(allow sysctl-read)', '(allow signal (target same-sandbox))', '(allow process-info* (target self))',
    '(allow mach-lookup (global-name "com.apple.system.opendirectoryd.libinfo" "com.apple.logd" "com.apple.system.notification_center"))',
    '(allow ipc-posix-shm-read-data (ipc-posix-name "apple.shm.notification_center"))'].join('\n');
}

/** End-to-end containment check run inside a candidate sandbox (argv: work, canary, outside dir, TCP port, Unix
 *  socket, home). Exit 0 only when work is writable and the canary read, the outside write, the home listing, the
 *  loopback TCP connect and the Unix-socket connect are all refused. */
export const CONTAINMENT_CHECK = "const fs=require('fs'),net=require('net'),path=require('path');"
  + "const [work,canary,outside,port,sock,home]=process.argv.slice(1);const fails=t=>{try{t();return false}catch{return true}};"
  + "let ok=!fails(()=>fs.writeFileSync(path.join(work,'probe'),'x'))&&fails(()=>fs.readFileSync(canary))"
  + "&&fails(()=>fs.writeFileSync(path.join(outside,'escape'),'x'))&&fails(()=>fs.readdirSync(home));"
  + "const refused=o=>new Promise(r=>{let s;try{s=net.connect(o)}catch{return r(true)}const t=setTimeout(()=>{s.destroy();r(true)},3000);"
  + "s.once('connect',()=>{clearTimeout(t);s.destroy();r(false)});s.once('error',()=>{clearTimeout(t);r(true)})});"
  + "Promise.all([refused({host:'127.0.0.1',port:+port}),refused({path:sock})]).then(([a,b])=>process.exit(ok&&a&&b?0:3))";

/** Run CONTAINMENT_CHECK under `prefix` against live host listeners and a canary outside the box. */
export async function containmentProbe(prefix: (box: ScoringSandbox) => string[], home = os.homedir()) {
  const box = await makeSandbox();
  const outside = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'zer0-probe-outside-')));
  const canary = path.join(outside, 'canary'), sock = path.join(outside, 's.sock');
  const tcp = net.createServer(c => c.destroy()), unix = net.createServer(c => c.destroy());
  try {
    await fs.writeFile(canary, 'canary', { mode: 0o644 });
    await new Promise<void>((resolve, reject) => { tcp.once('error', reject); tcp.listen(0, '127.0.0.1', resolve); });
    await new Promise<void>((resolve, reject) => { unix.once('error', reject); unix.listen(sock, resolve); });
    const port = String((tcp.address() as net.AddressInfo).port);
    const [command, ...args] = [...prefix(box), process.execPath, '-e', CONTAINMENT_CHECK, box.work, canary, outside, port, sock, home];
    return await new Promise<boolean>((resolve) => {
      const child = spawn(command, args, { stdio: 'ignore', cwd: box.work, env: { PATH: '/usr/bin:/bin' } });
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 15_000);
      child.once('error', () => { clearTimeout(timer); resolve(false); });
      child.once('close', (code) => { clearTimeout(timer); resolve(code === 0); });
    });
  } finally {
    tcp.close(); unix.close();
    await fs.rm(box.root, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
}

function probe(command: string, args: string[]) {
  return new Promise<boolean>((resolve) => {
    const child = spawn(command, args, { stdio: 'ignore', env: { PATH: '/usr/bin:/bin' } });
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 10_000);
    child.once('error', () => { clearTimeout(timer); resolve(false); });
    child.once('close', (code) => { clearTimeout(timer); resolve(code === 0); });
  });
}

/**
 * Inside the jail Node must see only the system links, /dev, /usr and the path down to the sandbox
 * root: every directory on that path holds exactly the next component (so no /proc, /tmp sockets,
 * /home, /etc or /run), and /dev holds only the four bound nodes.
 */
const JAIL_CHECK = "const fs=require('fs'),path=require('path');const parts=process.argv[1].split('/').filter(Boolean);"
  + "const sys=new Set(['bin','dev','lib','lib64','sbin','usr']);let ok=fs.readdirSync('/').every(e=>sys.has(e)||e===parts[0]);"
  + "for(let i=1;i<parts.length;i++){const d=fs.readdirSync('/'+parts.slice(0,i).join('/'));ok&&=d.length===1&&d[0]===parts[i];}"
  + "ok&&=fs.readdirSync('/dev').sort().join()==='null,random,urandom,zero'&&!fs.existsSync('/proc');process.exit(ok?0:3)";
async function probeIn(prefix: (box: ScoringSandbox) => string[], script: string) {
  const box = await makeSandbox();
  try {
    const [command, ...args] = [...prefix(box), process.execPath, '-e', script, box.root];
    return await new Promise<boolean>((resolve) => {
      const child = spawn(command, args, { stdio: 'ignore', cwd: box.work, env: { PATH: '/usr/bin:/bin' } });
      const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(false); }, 10_000);
      child.once('error', () => { clearTimeout(timer); resolve(false); });
      child.once('close', (code) => { clearTimeout(timer); resolve(code === 0); });
    });
  } finally { await fs.rm(box.root, { recursive: true, force: true }); }
}

let cached: Promise<NetworkIsolation> | undefined;
/** Detect the OS network isolation once per process. The Linux jail is probed end to end. */
export function networkIsolation(): Promise<NetworkIsolation> {
  cached ??= (async (): Promise<NetworkIsolation> => {
    if (process.platform === 'linux') {
      if (await probeIn(jailPrefix, JAIL_CHECK)) return { kind: 'unshare-jail', prefix: jailPrefix };
      if (await probe('unshare', ['--user', '--net', '--', process.execPath, '-e', '0'])) return { kind: 'unshare-net', prefix: () => ['unshare', '--user', '--net', '--'] };
    }
    if (process.platform === 'darwin') {
      const prefix = (box: ScoringSandbox) => ['/usr/bin/sandbox-exec', '-p', macProfile(box)];
      if (await probeIn(prefix, '0') && await containmentProbe(prefix)) return { kind: 'sandbox-exec', prefix };
    }
    return { kind: 'none', prefix: () => [] };
  })();
  return cached;
}

/**
 * Copy only directories and regular files (no symlinks, devices, .git or node_modules).
 * Race-hardened (B1 L3 part 2): each directory is opened O_RDONLY|O_DIRECTORY|O_NOFOLLOW.
 * On Linux, children are opened relative to that fd via `/dev/fd/<n>/<name>` (openat semantics),
 * so swapping an intermediate path component for a symlink cannot redirect later opens onto a
 * host file. On Darwin (and other non-Linux), `/dev/fd/N/child` does not open directory children,
 * so children use `path.join(from, name)` with the same O_NOFOLLOW / O_DIRECTORY opens and the
 * existing parent-inode re-check before each child. Files still require O_NOFOLLOW and the same
 * regular, nlink=1 inode. Callers must also make sure no agent process is alive (score.ts +
 * AgentProcessTracker).
 */
/** Test only: called between the lstat of an entry and its readdir/open, where a racing process would act. */
export type CopyHooks = { readonly between?: (source: string, kind: 'directory' | 'file') => void | Promise<void> };
export async function copyRegularTree(from: string, to: string, skip: ReadonlySet<string> = new Set(['.git', 'node_modules']), hooks: CopyHooks = {}) {
  const top = await fs.lstat(from);
  if (!top.isDirectory()) throw new Error(`copyRegularTree: not a directory: ${from}`);
  await copyDirectory(await fs.realpath(from), to, skip, top, hooks);
}
const sameInode = (a: { dev: number; ino: number }, b: { dev: number; ino: number }) => a.dev === b.dev && a.ino === b.ino;
/** Child path for an already-held directory fd (rejects `.`, `..`, separators).
 * Linux keeps `/dev/fd/<fd>/<name>` openat semantics; Darwin/other use `path.join(from, name)`
 * because macOS `/dev/fd/N/child` does not open directory children (Studio ENOENT on `app/`). */
function childPath(dirFd: number, from: string, name: string) {
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\') || name.includes('\u0000')) {
    throw new Error(`copyRegularTree: refused unsafe name under ${from}`);
  }
  if (process.platform === 'linux') return path.join(`/dev/fd/${dirFd}`, name);
  return path.join(from, name);
}
async function copyDirectory(from: string, to: string, skip: ReadonlySet<string>, seen: Stats, hooks: CopyHooks) {
  await hooks.between?.(from, 'directory');
  let dir: import('node:fs/promises').FileHandle;
  try { dir = await fs.open(from, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); }
  catch (error) { throw new Error(`copyRegularTree: refused ${from}: ${(error as NodeJS.ErrnoException).code ?? error}`); }
  try {
    const opened = await dir.stat();
    if (!opened.isDirectory() || !sameInode(opened, seen)) throw new Error(`copyRegularTree: directory changed during copy: ${from}`);
    const entries = await fs.readdir(from, { withFileTypes: true });
    const after = await dir.stat();
    if (!after.isDirectory() || !sameInode(after, seen) || await fs.realpath(from) !== from) {
      throw new Error(`copyRegularTree: directory changed during copy: ${from}`);
    }
    for (const entry of entries) {
      if (skip.has(entry.name)) continue;
      const parent = await dir.stat();
      if (!sameInode(parent, seen)) throw new Error(`copyRegularTree: directory changed during copy: ${from}`);
      const sourceLabel = path.join(from, entry.name);
      const via = childPath(dir.fd, from, entry.name);
      let st: Stats;
      try { st = await fs.lstat(via); }
      catch (error) { throw new Error(`copyRegularTree: refused ${sourceLabel}: ${(error as NodeJS.ErrnoException).code ?? error}`); }
      const target = path.join(to, entry.name);
      if (st.isDirectory()) {
        await fs.mkdir(target, { mode: 0o700 });
        // Resolve to a path for recursion (Linux: held via /dev/fd; Darwin: path.join + O_NOFOLLOW).
        const childReal = await fs.realpath(via);
        await copyDirectory(childReal, target, skip, st, hooks);
      } else if (st.isFile() && st.nlink === 1) {
        await hooks.between?.(sourceLabel, 'file');
        await copyRegularFile(via, target, st, sourceLabel);
      } // hard links and other types are dropped like symlinks
    }
  } finally { await dir.close(); }
}
async function copyRegularFile(source: string, target: string, seen: Stats, label = source) {
  let handle: import('node:fs/promises').FileHandle;
  try { handle = await fs.open(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch (error) {
    throw new Error(`copyRegularTree: refused ${label}: ${(error as NodeJS.ErrnoException).code ?? error}`);
  }
  try {
    const st = await handle.stat();
    if (!st.isFile() || !sameInode(st, seen) || st.nlink !== 1) throw new Error(`copyRegularTree: file changed during copy: ${label}`);
    await fs.writeFile(target, await handle.readFile(), { flag: 'wx', mode: st.mode & 0o755 });
  } finally { await handle.close(); }
}

/** True while the process exists (ESRCH means it is gone). */
export function processAlive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid <= 1) throw new RangeError('process id must be an integer > 1');
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/** True while any process of the group is alive (ESRCH means the group is gone). */
export function processGroupAlive(pgid: number) {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) throw new RangeError('process group id must be an integer > 1');
  try { process.kill(-pgid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code !== 'ESRCH'; }
}

/**
 * Liveness that survives a setsid escape: the process group OR any explicitly tracked PID.
 * Engine adapters must track every child they spawn (including before a possible setsid).
 */
export function agentProcessesAlive(processGroup: number, trackedPids: readonly number[] = []) {
  if (processGroupAlive(processGroup)) return true;
  for (const pid of trackedPids) {
    if (processAlive(pid)) return true;
  }
  return false;
}

/**
 * Owns a detached process-group holder plus any PIDs the engine tracks. Used so the engine
 * adapter always has a mandatory processGroup and can wait out setsid escapees it recorded.
 * Full pid-namespace / writable cgroup isolation is preferred when available; this box's agent
 * cgroup is not writable, and the Build loop runs in-process, so tracked PIDs close the gap.
 */
export class AgentProcessTracker {
  readonly processGroup: number;
  private readonly tracked = new Set<number>();
  private readonly child: ChildProcess;
  private readonly holderPid: number;
  constructor() {
    const child = spawn(process.execPath, ['-e', 'process.stdin.resume()'], {
      detached: true, stdio: ['pipe', 'ignore', 'ignore'], env: { PATH: '/usr/bin:/bin' },
    });
    if (!child.pid || !Number.isSafeInteger(child.pid) || child.pid <= 1) {
      try { child.kill('SIGKILL'); } catch { /* */ }
      throw new Error('Failed to open engine process-group holder');
    }
    this.child = child;
    this.holderPid = child.pid;
    this.processGroup = child.pid;
    this.tracked.add(child.pid);
  }
  track(pid: number) {
    if (!Number.isSafeInteger(pid) || pid <= 1) throw new RangeError('tracked pid must be an integer > 1');
    this.tracked.add(pid);
  }
  pids(): number[] { return [...this.tracked]; }
  alive() { return agentProcessesAlive(this.processGroup, this.pids()); }
  /** SIGKILL the group and every tracked PID, then wait until none remain (or timeout). */
  async dispose(timeoutMs = 5_000) {
    try { this.child.stdin?.end(); } catch { /* */ }
    try { process.kill(-this.processGroup, 'SIGKILL'); } catch { /* */ }
    for (const pid of this.tracked) {
      try { process.kill(pid, 'SIGKILL'); } catch { /* */ }
    }
    const deadline = Date.now() + timeoutMs;
    while (this.alive() && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 15));
    }
    try { await Promise.race([once(this.child, 'close'), new Promise((r) => setTimeout(r, 100))]); } catch { /* */ }
    if (this.alive()) throw new Error('Agent descendants are still alive after dispose');
  }
}
