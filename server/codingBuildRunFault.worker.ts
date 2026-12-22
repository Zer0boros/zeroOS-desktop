/** Crash-injection worker: SIGKILLs itself right after a durable custody
 * record (or shortly after project execution starts for `during`). */
const [stage, file] = process.argv.slice(2);
const { run, journal, worktree } = await import('./codingBuildRun.fixture.js');
const script = "require('fs').writeFileSync(require('path').join(process.env.HOME,'executed'),'x');setTimeout(()=>{},10000);\n";
const tree = await worktree({ 's.js': script });
const j = journal(file);
run.buildRunTestHooks.afterRecord = record => {
  if (stage === 'during' && record.state === 'running') setTimeout(() => process.kill(process.pid, 'SIGKILL'), 2000);
  else if (record.state === stage) process.kill(process.pid, 'SIGKILL');
};
const tools = await run.resolveBuildRunTools();
if (!tools) throw new Error('RUN tools unavailable in fault worker');
await run.executeBuildRun({ taskId: 'task_fault', worktree: tree, roots: ['src'], argv: ['src/s.js'], tools,
  signal: new AbortController().signal, record: j.record });
console.log('UNEXPECTED_COMPLETION');

export {};
