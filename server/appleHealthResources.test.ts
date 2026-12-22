import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import test from "node:test";

import { parseAppleHealthStream } from "./appleHealth.js";
import {
  APPLE_HEALTH_IMPORT_LIMITS,
  AppleHealthImportBudget,
  listAppleHealthZipEntries,
  parseAppleHealthZipXml,
  resolveAppleHealthLimits,
  type AppleHealthChild,
  type AppleHealthChildDiagnostic,
} from "./appleHealthResources.js";

type Behavior = {
  stdout?: Buffer | string;
  stderr?: Buffer | string;
  exitCode?: number;
  stall?: boolean;
  holdOpen?: boolean;
  ignoreTerm?: boolean;
};

class FakeChild extends EventEmitter implements AppleHealthChild {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 4242;
  exitCode: number | null = null;
  readonly kills: NodeJS.Signals[] = [];

  constructor(private readonly behavior: Behavior) {
    super();
    queueMicrotask(() => {
      if (behavior.stall) return;
      if (behavior.holdOpen) {
        if (behavior.stdout !== undefined) this.stdout.write(behavior.stdout);
        if (behavior.stderr !== undefined) this.stderr.write(behavior.stderr);
        return;
      }
      if (behavior.stdout !== undefined) this.stdout.end(behavior.stdout);
      else this.stdout.end();
      if (behavior.stderr !== undefined) this.stderr.end(behavior.stderr);
      else this.stderr.end();
      this.close(behavior.exitCode ?? 0);
    });
  }

  private close(code: number) {
    if (this.exitCode !== null) return;
    this.exitCode = code;
    this.stdout.end();
    this.stderr.end();
    this.emit("close", code, null);
  }

  kill(signal: NodeJS.Signals = "SIGTERM") {
    this.kills.push(signal);
    if (signal === "SIGTERM" && this.behavior.ignoreTerm) return true;
    queueMicrotask(() => this.close(signal === "SIGKILL" ? 137 : 143));
    return true;
  }
}

function setup(behavior: Behavior, overrides: Parameters<typeof resolveAppleHealthLimits>[0] = {}) {
  const child = new FakeChild(behavior);
  const diagnostics: AppleHealthChildDiagnostic[] = [];
  const limits = resolveAppleHealthLimits({
    importMs: 30,
    terminateGraceMs: 5,
    killGraceMs: 5,
    zipEntries: 3,
    zipListingBytes: 64,
    stderrBytes: 8,
    ...overrides,
  });
  return {
    child,
    diagnostics,
    budget: new AppleHealthImportBudget(limits),
    options: { spawnUnzip: () => child, childDiagnostic: (diagnostic: AppleHealthChildDiagnostic) => diagnostics.push(diagnostic) },
  };
}

test("fixed production limits are finite positive integers", () => {
  for (const value of Object.values(APPLE_HEALTH_IMPORT_LIMITS)) {
    assert.equal(Number.isSafeInteger(value) && value > 0, true);
  }
  assert.equal(Object.isFrozen(APPLE_HEALTH_IMPORT_LIMITS), true);
});

test("zip entry count succeeds exactly at the bound and rejects one entry above", async () => {
  const exact = setup({ stdout: "a\nb\nc\n" });
  assert.deepEqual(await listAppleHealthZipEntries("synthetic.zip", exact.budget, exact.options), ["a", "b", "c"]);
  assert.equal(exact.diagnostics[0].settled, true);

  const over = setup({ stdout: "a\nb\nc\nd\n" });
  await assert.rejects(listAppleHealthZipEntries("synthetic.zip", over.budget, over.options), /too many entries/);
  assert.equal(over.diagnostics.at(-1)?.settled, true);
});

test("stderr flood is continuously drained while retained diagnostic bytes stay bounded", async () => {
  const fixture = setup({ stdout: "export.xml\n", stderr: "x".repeat(64 * 1024) });
  assert.deepEqual(await listAppleHealthZipEntries("synthetic.zip", fixture.budget, fixture.options), ["export.xml"]);
  assert.deepEqual(fixture.diagnostics[0], {
    args: ["-Z1", "synthetic.zip"],
    retainedStderrBytes: 8,
    discardedStderrBytes: 65_528,
    terminationSignals: [],
    settled: true,
  });
});

test("stalled child reaches the total deadline, receives termination, and settles", async () => {
  const fixture = setup({ stall: true }, { importMs: 10 });
  await assert.rejects(listAppleHealthZipEntries("synthetic.zip", fixture.budget, fixture.options), /time limit/);
  assert.deepEqual(fixture.child.kills, ["SIGTERM"]);
  assert.equal(fixture.diagnostics.at(-1)?.settled, true);
});

test("expanded XML rejection terminates and confirms a still-running producer", async () => {
  const payload = `<HealthData>${" ".repeat(100)}<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic" unit="kg" value="80" startDate="2026-09-11"/></HealthData>`;
  const fixture = setup({ stdout: payload, holdOpen: true }, { expandedXmlBytes: 32 });
  await assert.rejects(parseAppleHealthZipXml("synthetic.zip", "export.xml", fixture.budget,
    (stdout) => parseAppleHealthStream(stdout, { budget: fixture.budget }), fixture.options), /expanded XML/);
  assert.deepEqual(fixture.child.kills, ["SIGTERM"]);
  assert.equal(fixture.diagnostics.at(-1)?.settled, true);
});

test("unterminated XML tag rejection retires and confirms a ZIP producer", async () => {
  const payload = `<HealthData><Record ${"x".repeat(256)}`;
  const fixture = setup({ stdout: payload, holdOpen: true }, { xmlTagBytes: 64, expandedXmlBytes: 1_024 });
  await assert.rejects(parseAppleHealthZipXml("synthetic.zip", "export.xml", fixture.budget,
    (stdout) => parseAppleHealthStream(stdout, { budget: fixture.budget }), fixture.options), /XML tag exceeds its byte limit/);
  assert.deepEqual(fixture.child.kills, ["SIGTERM"]);
  assert.equal(fixture.diagnostics.at(-1)?.settled, true);
});

test("child that ignores initial termination is escalated to SIGKILL and settles", async () => {
  const fixture = setup({ stall: true, ignoreTerm: true }, { importMs: 10 });
  await assert.rejects(listAppleHealthZipEntries("synthetic.zip", fixture.budget, fixture.options), /time limit/);
  assert.deepEqual(fixture.child.kills, ["SIGTERM", "SIGKILL"]);
  assert.equal(fixture.diagnostics.at(-1)?.settled, true);
});

test("malformed zip listing failure settles without exposing child stderr", async () => {
  const fixture = setup({ stderr: "private archive diagnostic", exitCode: 9 });
  await assert.rejects(listAppleHealthZipEntries("synthetic.zip", fixture.budget, fixture.options), /Apple Health unzip failed with exit 9\./);
  assert.equal(fixture.diagnostics.at(-1)?.retainedStderrBytes, 8);
  assert.equal(fixture.diagnostics.at(-1)?.settled, true);
});
