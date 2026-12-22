import assert from "node:assert/strict";
import test, { mock } from "node:test";

type Lifecycle = "stopping" | "off" | "recovery";
type Status = { lifecycle: Lifecycle; shutdownCompletedAt: string | null; message: string };

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((next) => { resolve = next; });
  return { promise, resolve };
}

let current: Status;
let transition = deferred();
let events: string[] = [];

mock.module(new URL("./supervisor.ts", import.meta.url).href, {
  exports: {
    stop: () => {
      events.push("stop");
      return current;
    },
    status: () => {
      events.push("status");
      return current;
    },
    waitForCurrentTransition: async () => {
      events.push("wait");
      await transition.promise;
    },
    start: () => current,
    restart: async () => current,
    recover: () => current,
    legacyBootstrapStatus: () => ({}),
  },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("./lifecycleAudit.ts", import.meta.url).href, {
  exports: { lifecycleAudit: { list: async () => [] } },
} as unknown as Parameters<typeof mock.module>[1]);
mock.module(new URL("./systemLogs.ts", import.meta.url).href, {
  exports: { systemLogs: { list: async () => [] } },
} as unknown as Parameters<typeof mock.module>[1]);

// Only exercise the ordinary Stop route. Loading the live provider graph here
// would bind real model workers and unrelated maintenance to a mock Supervisor.
const unused = () => { throw Error('Unexpected non-Stop call in shutdown handoff test'); };
for (const [module, exports] of [
  ['omlx/runtime', {codingOmlxEngine: unused, refreshCodingOmlxEngine: unused}],
  ['purgeMaintenance', {purgeMaintenanceFault: unused}],
  ['purgeClock', {purgeClock: {}}],
  ['chatRequests', {beginConfirmedChatShutdown: unused}],
] as const) mock.module(new URL(`./${module}.ts`, import.meta.url).href, {namedExports: exports});

const { handleTransitions } = await import("./routes/lifecycle.ts");

function context(sendJson: (_res: unknown, status: number, body: unknown) => void, query = "?wait=terminal") {
  return {
    req: { method: "POST" },
    res: {},
    url: new URL(`http://127.0.0.1:8787/lifecycle/stop${query}`),
    sendJson,
  } as never;
}

async function turn() {
  await new Promise((resolve) => setImmediate(resolve));
}

test("stop handoff responds only with confirmed Supervisor OFF", async () => {
  current = { lifecycle: "stopping", shutdownCompletedAt: null, message: "Stopping zeroOS" };
  transition = deferred();
  events = [];
  let response: { status: number; body: Status } | undefined;

  const pending = handleTransitions(context((_res, status, body) => {
    events.push("send");
    response = { status, body: body as Status };
  }));
  await turn();

  assert.deepEqual(events, ["stop", "wait"], "the accepted request stays open across the Supervisor transition");
  assert.equal(response, undefined, "STOPPING is not returned as shutdown completion");

  current = {
    lifecycle: "off",
    shutdownCompletedAt: "2026-09-19T12:00:00.000Z",
    message: "zeroOS is off · clean shutdown recorded",
  };
  transition.resolve();
  assert.equal(await pending, true);
  assert.deepEqual(response, { status: 202, body: current });
  assert.deepEqual(events, ["stop", "wait", "status", "send"]);
});

test("stop handoff returns a failed shutdown as recovery rather than OFF", async () => {
  current = { lifecycle: "stopping", shutdownCompletedAt: null, message: "Stopping zeroOS" };
  transition = deferred();
  events = [];
  let response: { status: number; body: Status } | undefined;

  const pending = handleTransitions(context((_res, status, body) => {
    response = { status, body: body as Status };
  }));
  await turn();
  current = {
    lifecycle: "recovery",
    shutdownCompletedAt: null,
    message: "Shutdown incomplete: synthetic blocked child",
  };
  transition.resolve();
  await pending;

  assert.deepEqual(response, { status: 202, body: current });
});

test("ordinary stop remains an immediate accepted response for launcher and control callers", async () => {
  current = { lifecycle: "stopping", shutdownCompletedAt: null, message: "Stopping zeroOS" };
  transition = deferred();
  events = [];
  let response: { status: number; body: Status } | undefined;

  assert.equal(await handleTransitions(context((_res, status, body) => {
    events.push("send");
    response = { status, body: body as Status };
  }, "")), true);

  assert.deepEqual(events, ["stop", "send"]);
  assert.deepEqual(response, { status: 202, body: current });
});
