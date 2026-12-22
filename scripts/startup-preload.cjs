/* global process, module, require, Buffer */
/* eslint-disable @typescript-eslint/no-require-imports */
// Synchronous --require runs before --import loaders. No application imports.
const fs = require('node:fs');
const stages = new Set([
  'js_preload', 'node_entry', 'tsx_loader_ready', 'application_import_begin',
  'application_import_end', 'application_module_body', 'server_composition_begin',
  'server_composition_ready', 'listen_begin', 'control_plane_listening',
  'session_bootstrap_available', 'vite_cli_import_begin', 'vite_cli_import_end',
  'vite_config_resolved', 'vite_configure_server', 'vite_dev_server_listening', 'child_exit',
]);
// Retrieve the singleton before reading capability variables: initialization clears them.
const progressKey = Symbol.for('zeroos.startupProgress.writer.v1');
if (!globalThis[progressKey]) {
  const prefix = 'ZEROOS_STARTUP_PROGRESS_';
  const config = Object.fromEntries(['FD', 'ATTEMPT', 'BINDING', 'ROLE'].map(k => [k, process.env[prefix + k]]));
  for (const key of Object.keys(process.env)) if (key.startsWith(prefix)) delete process.env[key];
  const order = config.ROLE === 'api'
    ? ['js_preload', 'node_entry', 'tsx_loader_ready', 'application_import_begin',
      'application_module_body', 'server_composition_begin', 'server_composition_ready',
      'listen_begin', 'control_plane_listening']
    : config.ROLE === 'ui'
      ? ['js_preload', 'node_entry', 'vite_cli_import_begin', 'vite_config_resolved',
        'vite_configure_server', 'vite_dev_server_listening'] : [];
  let fd = null;
  let ordinal = 0;
  const close = () => {
    if (fd !== null) {
      const closing = fd;
      fd = null;
      try { fs.closeSync(closing); } catch { /* Already unavailable; never retry. */ }
    }
  };
  try {
    if (/^[0-9]{1,10}$/.test(config.FD ?? '') && Number(config.FD) >= 3
      && /^attempt-[a-zA-Z0-9_-]{1,80}$/.test(config.ATTEMPT ?? '')
      && /^[a-zA-Z0-9_-]{43}$/.test(config.BINDING ?? '') && order.length
      && fs.fstatSync(Number(config.FD)).isFIFO()) fd = Number(config.FD);
  } catch { /* Invalid capability stays disabled. */ }
  const emit = event => {
    if (fd === null || event !== order[ordinal]) return;
    try {
      const data = Buffer.from(JSON.stringify({
        v: 1, attempt: config.ATTEMPT, binding: config.BINDING, role: config.ROLE,
        pid: process.pid, parent_pid: process.ppid, sequence: ordinal, event,
        clock_domain: `node.hrtime:${process.pid}`, monotonic_ns: process.hrtime.bigint().toString(),
      }) + '\n', 'ascii');
      // The launcher supplies an O_NONBLOCK pipe and verifies its PIPE_BUF >= 512.
      // EAGAIN, a broken reader or a partial write disables this finite writer.
      if (data.length > 512 || fs.writeSync(fd, data) !== data.length) { close(); return; }
      ordinal += 1;
      if (ordinal === order.length) close();
    } catch { close(); }
  };
  Object.defineProperty(globalThis, progressKey, { value: emit });
  if (fd !== null) process.once('exit', close);
}
const progressMark = globalThis[progressKey];
const target = process.env.ZEROOS_STARTUP_TRACE_PATH;
const attempt = process.env.ZEROOS_STARTUP_ATTEMPT;
const role = process.env.ZEROOS_STARTUP_ROLE;
const enabled = process.env.ZEROOS_STARTUP_CAPTURE === '1'
  && typeof attempt === 'string' && /^attempt-[a-zA-Z0-9_-]{1,80}$/.test(attempt)
  && (role === 'api' || role === 'ui') && typeof target === 'string';
// Vite's default config bundle can evaluate these bytes outside require.cache.
// Keep ownership in the process realm, not in any one module evaluation.
const registryKey = Symbol.for('zeroos.startupTrace.writers.v1');
const identity = JSON.stringify([attempt, role, process.pid]);
const existing = enabled ? globalThis[registryKey]?.get(identity) : undefined;
if (existing) {
  module.exports = existing;
} else {
const origin = process.hrtime.bigint();
let sequence = 0;
let disabled = false;

function startupMark(event, exitCode) {
  progressMark(event);
  if (!enabled || disabled || !stages.has(event)) return;
  try {
    const now = process.hrtime.bigint();
    const limited = sequence >= 2047;
    const row = {
      schema: 1, attempt, role, pid: process.pid, parent_pid: process.ppid,
      event: limited ? 'trace_limit' : event, sequence,
      wall_epoch_ms: Date.now(), clock_domain: `node.hrtime:${process.pid}`,
      monotonic_ns: now.toString(), elapsed_ms: Number(now - origin) / 1e6,
    };
    if (event === 'js_preload') row.runtime_version = process.version;
    if (event === 'child_exit' && Number.isInteger(exitCode)) row.exit_code = exitCode;
    const data = JSON.stringify(row) + '\n';
    const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | fs.constants.O_NOFOLLOW, 0o600);
    try {
      if (fs.fstatSync(fd).size + Buffer.byteLength(data) > 1024 * 1024) throw Error('capture limit');
      if (fs.writeSync(fd, data) !== Buffer.byteLength(data)) throw Error('partial capture write');
    } finally {
      fs.closeSync(fd);
    }
    sequence += 1;
    disabled = limited;
  } catch {
    disabled = true;
    // Missing terminal markers mean incomplete evidence, never a successful capture.
    try { fs.writeSync(2, 'Startup capture incomplete: child trace unavailable.\n'); } catch { /* diagnostics only */ }
  }
}
module.exports = { startupMark };
if (enabled) {
  if (!globalThis[registryKey]) Object.defineProperty(globalThis, registryKey, { value: new Map() });
  // Publish before the first write: a failed writer must stay disabled even
  // when another bundled helper is evaluated after the destination recovers.
  globalThis[registryKey].set(identity, module.exports);
  process.once('exit', code => startupMark('child_exit', code));
}
// Progress is independent of diagnostic capture and its write failures.
startupMark('js_preload');
}
