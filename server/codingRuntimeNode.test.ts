import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import { execFile as realExecFile, execFileSync, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';

const actualExec = promisify(realExecFile);
let entered!: () => void, observedClose!: () => void, observedRejection!: () => void;
const nodeReady = new Promise<void>(resolve => { entered = resolve; });
const closeHeld = new Promise<void>(resolve => { observedClose = resolve; });
const invocationRejected = new Promise<void>(resolve => { observedRejection = resolve; });
let ownedChild: ChildProcess | undefined, releaseClose: (() => void) | undefined;
let nodeCalls = 0;

// Replace only the fixed Node syntax child. Real Git calls run unchanged, and
// the exact Node child retains real execFile/AbortSignal/process-close behavior.
const redirected = Object.assign(() => { throw new Error('Expected promisified Coding child invocation'); }, {
  [promisify.custom]: (file: string, args: string[], options: object = {}) => {
    if (file !== process.execPath || args[0] !== '--check') return actualExec(file, args, options);
    assert.equal(args.length, 2); assert.ok(args[1].endsWith('/src/new.js'));
    nodeCalls++;
    const pending = actualExec(process.execPath, ['-e', "process.on('SIGTERM',()=>process.exit(0));process.stdout.write('ready');setInterval(()=>{},1000)"], options);
    const child = pending.child; ownedChild = child;
    const emit: (event: string | symbol, ...values: unknown[]) => boolean = child.emit.bind(child);
    child.emit = (event: string | symbol, ...values: unknown[]) => {
      if (event !== 'close') return emit(event, ...values);
      // Observe this exact real close, but withhold its notification from both
      // execFile and Coding until the test releases the execution observer.
      releaseClose = () => { releaseClose = undefined; child.emit = emit; emit(event, ...values); };
      observedClose(); return true;
    };
    child.stdout!.once('data', () => entered());
    void pending.catch(() => observedRejection());
    return pending;
  },
});
mock.module('node:child_process', { namedExports: { execFile: redirected, execFileSync, spawn } });
const { coding, controls, fixture, sessions, runtimeState, fs, path } = await import('./codingRuntime.fixture.js');

test('Coding and Runtime Stop retain the cancelled Node validation child until exact close observation', async t => {
  const f = await fixture();
  let authorityLost = false, tsconfigReadsAfterFence = 0;
  const lstat = fs.lstat.bind(fs);
  t.mock.method(fs, 'lstat', async (...args: Parameters<typeof fs.lstat>) => {
    if (authorityLost && String(args[0]).endsWith('/tsconfig.json')) tsconfigReadsAfterFence++;
    return lstat(...args);
  });
  const unrelated = realExecFile(process.execPath, ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"]);
  const unrelatedReady = once(unrelated.stdout!, 'data');
  let taskSettled = false, runtimeDrained = false, codingDrained = false;
  const pending = coding.createCodingRuntimeTask({ projectId: f.project.id, prompt: 'Hold exact synthetic Node syntax child' }).then(task => { taskSettled = true; return task; });
  let stopping: Promise<unknown> | undefined, shutdown: Promise<unknown> | undefined;
  try {
    await Promise.all([nodeReady, unrelatedReady]);
    assert.ok(ownedChild);
    const owner = await sessions.openCodingAgentSessions(f.root), state = await runtimeState(f.root);
    authorityLost = true;
    stopping = owner.stop({ sessionId: state.id, incarnation: state.incarnation }).then(value => { runtimeDrained = true; return value; });
    shutdown = coding.prepareForShutdown().then(value => { codingDrained = true; return value; });
    await Promise.all([closeHeld, invocationRejected]);
    await owner.flush(); await coding.flushCodingWrites();
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(ownedChild.killed, true);
    assert.equal(taskSettled, false); assert.equal(runtimeDrained, false); assert.equal(codingDrained, false);
    process.kill(unrelated.pid!, 0); assert.equal(unrelated.killed, false);
    const during = await runtimeState(f.root);
    assert.equal(during.lifecycle, 'cancelling'); assert.equal(during.calls[0].outcome, 'attempted');
    assert.equal(during.events.some(event => event.kind === 'COMPLETED'), false);
    const before = JSON.parse(await fs.readFile(path.join(f.root, 'coding/store.json'), 'utf8')).tasks[0];
    assert.notEqual(before.status, 'review_ready');
    releaseClose!();
    const task = await pending; await Promise.all([stopping, shutdown]);
    assert.equal(nodeCalls, 1); assert.equal(controls.providerCalls, 1);
    assert.notEqual(task.status, 'review_ready');
    assert.equal(tsconfigReadsAfterFence, 0, 'Node settlement must not admit a new tsconfig read after the fence');
    const settled = await runtimeState(f.root);
    assert.equal(settled.lifecycle, 'cancelled'); assert.equal(settled.calls[0].outcome, 'unknown');
    assert.equal(settled.terminalResult, null); assert.equal(settled.events.some(event => event.kind === 'COMPLETED'), false);
    process.kill(unrelated.pid!, 0); assert.equal(unrelated.killed, false);
  } finally {
    releaseClose?.();
    const unrelatedClosed = new Promise<void>(resolve => unrelated.once('close', () => resolve()));
    unrelated.kill('SIGTERM'); await unrelatedClosed;
    if (ownedChild && !ownedChild.killed) ownedChild.kill('SIGTERM');
    await Promise.allSettled([pending, ...(stopping ? [stopping] : []), ...(shutdown ? [shutdown] : [])]);
  }
});
