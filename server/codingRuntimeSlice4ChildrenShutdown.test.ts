import assert from 'node:assert/strict';
import { execFile as realExecFile, type ChildProcess } from 'node:child_process';
import * as childProcess from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { test, mock } from 'node:test';

// Use the same verified developer tools directory as the real worktree operation.
const {verifiedCodingGit}=await import('./codingDeveloperTools.js');
const gitExecutable=await verifiedCodingGit();
const actualExec = promisify(realExecFile);
let mode: 'git' | 'node', heldChild: ChildProcess | undefined, releaseClose: (() => void) | undefined;
let closeEntered!: () => void, intercepted = 0;
const redirected = Object.assign(() => { throw new Error('Expected fixed promisified invocation'); }, {
  [promisify.custom]: (file: string, args: string[], options: object) => {
    const pending = actualExec(file, args, options);
    const selected = mode === 'git' && file === gitExecutable && args.includes('worktree') && args.includes('add')
      || mode === 'node' && file === process.execPath && args[0] === '--check';
    if (selected) {
      intercepted++; heldChild = pending.child;
      const emit = pending.child.emit.bind(pending.child);
      pending.child.emit = (event: string | symbol, ...values: unknown[]) => {
        if (event !== 'close') return emit(event, ...values);
        releaseClose = () => { releaseClose = undefined; pending.child.emit = emit; emit(event, ...values); };
        closeEntered(); return true;
      };
    }
    return pending;
  },
});
mock.module('node:child_process', { namedExports: { ...childProcess, execFile: redirected } });
const { coding, controls, fixture, supervisor, sessions, runtimeState, marker, fs, path } = await import('./codingRuntimeLifecycle.fixture.js');
const { localMlxProvider } = await import('./modelProvider.js');

for (const childKind of ['git', 'node'] as const) {
  test(`F17/F23 actual Supervisor retains exact real ${childKind} invocation until its close is observed`, async t => {
    const f = await fixture(); mode = childKind; const countBefore = intercepted;
    const closed = new Promise<void>(r => { closeEntered = r; });
    if (childKind === 'node') {
      const chat = localMlxProvider.chat.bind(localMlxProvider);
      t.mock.method(localMlxProvider, 'chat', async (...args: Parameters<typeof localMlxProvider.chat>) => {
        const value = await chat(...args);
        return { ...value, text: value.text.replaceAll('new.txt', 'new.js').replace('+synthetic candidate', '+export const candidate = true;') };
      });
    }
    const unrelated = realExecFile(process.execPath, ['-e', "process.stdout.write('ready');setInterval(()=>{},1000)"]);
    const unrelatedReady = once(unrelated.stdout!, 'data');
    const task = await coding.submitCodingRuntimeTask({ projectId: f.project.id, prompt: `Synthetic exact ${childKind} close` });
    try {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([Promise.all([closed, unrelatedReady]),new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>reject(new Error('Did not observe '+childKind+' closing')),30000);
        })]);
      } finally { clearTimeout(timer); }
      assert.ok(heldChild); assert.ok(releaseClose);
      const owner = await sessions.openCodingAgentSessions(f.root), state = await runtimeState(f.root), before = await marker();
      const signal = owner.executionSignal(state.id), fenced = new Promise<void>(r => signal.addEventListener('abort', () => r(), { once: true }));
      supervisor.stop(); await fenced; await new Promise<void>(r => setImmediate(r));
      assert.equal(supervisor.status().lifecycle, 'stopping'); assert.equal(supervisor.status().shutdownCompletedAt, null);
      assert.equal(await marker(), before); assert.equal((await coding.listStatus()).activeTaskId, task.id);
      assert.equal((await runtimeState(f.root)).calls[0].outcome, 'attempted');
      assert.equal((await coding.listStatus()).tasks.find(s => s.id === task.id)!.status, childKind === 'git' ? 'preparing' : 'testing');
      process.kill(unrelated.pid!, 0); assert.equal(unrelated.killed, false);
      releaseClose!(); await supervisor.waitForCurrentTransition();
      assert.equal(supervisor.status().lifecycle, 'off', supervisor.status().message);
      const settled = (await coding.listStatus()).tasks.find(s => s.id === task.id)!;
      assert.equal(settled.status, 'cancelled'); assert.equal(settled.binding, undefined);
      const history = await runtimeState(f.root); assert.equal(history.lifecycle, 'interrupted'); assert.equal(history.calls[0].outcome, 'unknown');
      assert.equal(history.terminalResult, null); assert.equal(history.events.some(e => e.kind === 'COMPLETED' || e.kind === 'SESSION_COMPLETED'), false);
      assert.equal(intercepted - countBefore, 1); await assert.rejects(fs.stat(path.join(f.repo, childKind === 'git' ? 'src/new.txt' : 'src/new.js')), { code: 'ENOENT' });
      process.kill(unrelated.pid!, 0); assert.equal(unrelated.killed, false);
      assert.ok(controls.worktreeAdds > 0);
    } finally {
      releaseClose?.();
      const unrelatedClosed = once(unrelated, 'close'); unrelated.kill('SIGTERM'); await unrelatedClosed;
      await supervisor.waitForCurrentTransition();
    }
  });
}
