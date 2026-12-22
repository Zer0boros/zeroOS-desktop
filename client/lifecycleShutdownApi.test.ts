import assert from "node:assert/strict";
import test from "node:test";

import { stopSupervisor } from "../src/lib/zeroos/lifecycleApi.ts";

test("browser shutdown requests the terminal Supervisor handoff", async () => {
  const originalFetch = globalThis.fetch;
  let request: { url: string; init?: RequestInit } | undefined;
  globalThis.fetch = async (input, init) => {
    request = { url: String(input), init };
    return Response.json({
      lifecycle: "off",
      shutdownCompletedAt: "2026-09-19T12:00:00.000Z",
      message: "zeroOS is off · clean shutdown recorded",
      bootIndex: -1,
      stopIndex: 6,
      bootStages: [],
      stopStages: [],
      runtime: { state: "stopped", runtime: "mlx-lm", model: "synthetic", loaded: false },
      acceptingAIRequests: false,
      recovery: { state: "idle", reason: "", progress: 0, checks: [], events: [] },
      sessionMarkerPath: "/tmp/session",
      recoveryLogPath: "/tmp/recovery",
      lifecycleAuditPath: "/tmp/audit",
    });
  };

  try {
    const result = await stopSupervisor();
    assert.equal(result.lifecycle, "off");
    assert.equal(request?.url, "http://127.0.0.1:8787/lifecycle/stop?wait=terminal");
    assert.equal(request?.init?.method, "POST");
    assert.equal(request?.init?.credentials, "include");
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('confirmed Chat shutdown carries only the observed request/session identity', async () => {
  const originalFetch = globalThis.fetch;
  let init: RequestInit | undefined;
  globalThis.fetch = async (_input, value) => { init = value; return Response.json({ lifecycle: 'stopping' }); };
  try {
    const identity = { requestId: 'request', sessionId: 'request-session' };
    await stopSupervisor(identity);
    assert.equal(init?.credentials, 'include');
    assert.deepEqual(JSON.parse(String(init?.body)), { chatShutdown: identity });
    await stopSupervisor(null);
    assert.deepEqual(JSON.parse(String(init?.body)), { chatShutdown: null });
  } finally { globalThis.fetch = originalFetch; }
});
