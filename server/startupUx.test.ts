import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";

const root = path.resolve(process.cwd());

async function source(file: string): Promise<string> {
  return fs.readFile(path.join(root, file), "utf8");
}

test("launcher bounds owned API and UI readiness before browser handoff", async () => {
  const launcher = await source("scripts/launcher.py");
  const readinessStart = launcher.indexOf("readiness_started = time.monotonic()");
  const apiWait = launcher.indexOf("api_deadline = readiness_started + STARTUP_TIMEOUT");
  const uiWait = launcher.indexOf("ui_deadline = readiness_started + STARTUP_TIMEOUT");
  const browserHandoff = launcher.indexOf("open_browser(runtime, enabled=browser_handoff)");
  assert.ok(launcher.indexOf("('api',") >= 0 && launcher.indexOf("('api',") < launcher.indexOf("('ui',"));
  assert.ok(readinessStart >= 0 && readinessStart < apiWait && apiWait < uiWait && uiWait < browserHandoff);
  const gate = launcher.slice(uiWait, browserHandoff);
  assert.match(gate, /api_deadline,[\s\S]*?'api_endpoint_available',[\s\S]*?return False[\s\S]*?ui_deadline,[\s\S]*?'ui_endpoint_available',[\s\S]*?return False/);
  assert.match(launcher, /health\.get\('service'\) == 'zeroos-supervisor-api'/);
  assert.match(launcher, /health\.get\('launcherSessionValid'\) is True/);
  assert.equal(launcher.includes("subprocess.run(['open', 'http://127.0.0.1:8080']"), false);
  assert.match(launcher, /'api_endpoint_available'/);
  assert.match(launcher, /cleanup_confirmed = cleanup_owned_processes\(children,[\s\S]*?startup\.cleanup_result = cleanup_confirmed\s+if not cleanup_confirmed:/);
  assert.match(launcher, /mark\(runtime, 'ready_gate_passed'\)/);
  assert.match(launcher, /browser_open_returned/);
  assert.match(launcher, /launcher_lock_acquire_begin/);
  assert.match(launcher, /port_checks_end/);
  assert.match(launcher, /startup-entry\.mjs/);
  assert.match(launcher, /ZEROOS_STARTUP_TRACE_PATH/);
  assert.match(launcher, /process_spawn_begin/);
});

test("child startup instrumentation covers API and Vite boundaries", async () => {
  const entry = await source("scripts/startup-entry.mjs");
  const trace = await source("scripts/startupTrace.mjs");
  const server = await source("server/index.ts");
  const vite = await source("vite.config.ts");

  assert.match(entry, /node_entry/);
  assert.match(entry, /tsx_loader_ready/);
  assert.match(entry, /application_import_begin/);
  assert.match(entry, /vite_cli_import_begin/);
  assert.match(trace, /ZEROOS_STARTUP_TRACE_PATH/);
  assert.match(server, /application_module_body/);
  assert.match(server, /server_composition_ready/);
  assert.match(server, /listen_begin/);
  assert.match(vite, /vite_config_resolved/);
  assert.match(vite, /vite_dev_server_listening/);
});

test("AppShell exposes a starting state while Supervisor readiness is pending", async () => {
  const appShell = await source("src/components/zeroos/AppShell.tsx");
  const pending = await source("src/components/zeroos/SupervisorStatusScreen.tsx");
  assert.match(pending, /Connecting to the local Supervisor/);
  assert.doesNotMatch(pending, /zeroOS STARTING/, "checking the Supervisor is not evidence of a service start");
  assert.match(appShell, /connectionRetries < 120/);
  assert.match(appShell, /!supervisorChecked \|\| supervisorReconnecting \|\| supervisorError/);
});

test("Supervisor readiness is not blocked by optional storage telemetry", async () => {
  const supervisor = await source("server/supervisor.ts");
  const ready = supervisor.indexOf('lifecycle = "ready"');
  const telemetry = supervisor.indexOf("void storageTelemetry.start()");
  assert.ok(ready >= 0);
  assert.ok(telemetry > ready);
  assert.equal(supervisor.includes("await storageTelemetry.start().catch"), false);
  assert.match(supervisor, /storage_telemetry_unavailable/);
});

test("control-plane and session availability are timestamped independently", async () => {
  const server = await source("server/index.ts");
  assert.match(server, /control_plane_listening/);
  assert.match(server, /session_bootstrap_available/);
  assert.ok(server.indexOf("session_bootstrap_available") < server.indexOf("server.listen"));
});

test("MLX startup resolves the configured model locally and runs offline", async () => {
  const runtime = await source("server/mlxRuntime.ts");
  const offline = await source("server/mlxNetworkIsolation.ts");
  const worker = await source("server/mlxRuntimeWorker.py");

  assert.match(runtime, /mlxNetworkIsolatedCommand\(dependencies\.python,/);
  assert.match(runtime, /\.\.\.MLX_OFFLINE_ENV/);
  assert.match(offline, /HF_HUB_OFFLINE: "1"/);
  assert.match(offline, /TRANSFORMERS_OFFLINE: "1"/);
  assert.match(runtime, /mlx_worker_spawn_begin/);
  assert.match(runtime, /mlx_worker_spawn_returned/);
  assert.doesNotMatch(worker, /\bsnapshot_download\s*\(/);
  const load = worker.slice(worker.indexOf("def load_model(req):"), worker.indexOf("def supports_thinking"));
  let previous = -1;
  for (const step of [
    "authority.require(req, 'load')", "if model is not None:", "model_loader_closure(descriptor)",
    "view = closure.__enter__()", "load(str(view.path), tokenizer_config={'trust_remote_code': False}, lazy=False)",
    "view.recheck()", "model, tokenizer = candidate, candidate_tokenizer",
  ]) {
    const current = load.indexOf(step);
    assert.ok(current > previous, step);
    previous = current;
  }
});

test("MLX worker load is one-shot and startup stages are observable", async () => {
  const runtime = await source("server/mlxRuntime.ts");
  const worker = await source("server/mlxRuntimeWorker.py");
  const supervisor = await source("server/supervisor.ts");

  assert.match(runtime, /if \(child\) return;/);
  assert.match(worker, /if model is not None:/);
  assert.match(worker, /load_request_already_ready/);
  assert.match(worker, /provider_import_begin/);
  assert.match(worker, /python_entry_begin/);
  assert.match(worker, /python_stdlib_ready/);
  assert.match(worker, /worker_bootstrap_imports_begin/);
  assert.match(worker, /worker_bootstrap_imports_end/);
  assert.match(worker, /health_request_received/);
  assert.match(worker, /mlx_core_import_begin/);
  assert.match(worker, /mlx_core_import_end/);
  assert.match(worker, /health_response_ready/);
  assert.match(worker, /elapsed_ms/);
  assert.match(worker, /wall_epoch_ms/);
  assert.match(worker, /time\.time_ns\(\)/);
  assert.match(worker, /subimport_begin/);
  assert.match(worker, /subimport_end/);
  assert.match(worker, /subimport_tracing_ready/);
  assert.match(worker, /stage_seconds/);
  assert.match(worker, /process_elapsed_seconds/);
  assert.match(worker, /mlx_load_begin/);
  assert.match(worker, /mlx_load_end/);
  assert.match(worker, /worker_ready/);
  assert.match(supervisor, /stage_begin/);
  assert.match(supervisor, /stage_end/);
  assert.match(supervisor, /recovery_stage_begin/);
  assert.match(supervisor, /recovery_stage_end/);
});

test("worker bootstrap timing labels have distinct meanings", async () => {
  const worker = await source("server/mlxRuntimeWorker.py");

  assert.match(
    worker,
    /worker_bootstrap_imports_end[\s\S]*stage_seconds=round\(time\.perf_counter\(\) - _BOOTSTRAP_IMPORTS_MONOTONIC/,
  );
  assert.match(
    worker,
    /worker_bootstrap_imports_end[\s\S]*process_elapsed_seconds=round\(time\.perf_counter\(\) - _PROCESS_MONOTONIC/,
  );
  assert.doesNotMatch(worker, /worker_bootstrap_imports_end[\s\S]*\n\s*seconds=/);
});
