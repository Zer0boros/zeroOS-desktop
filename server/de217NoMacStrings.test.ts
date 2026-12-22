import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PurgeClock } from "./purgeClock.js";
import { createStorageTelemetry } from "./storageTelemetry.js";
import { ejectVolume, listVolumes } from "./volumes.js";
import { createBackupRoute } from "./routes/backup.js";
import { resolveEjectPlan } from "./volumeSafety.js";

/** DE 217 Mac/device copy sweep: no "this Mac", no "macOS" outside OS-version/permission naming, internal codes kept. */
const noMac = (text: string, label: string) => {
  assert.doesNotMatch(text, /\bthis Mac\b/, label + ': says "this Mac"');
  assert.doesNotMatch(text, /\bmacOS\b/, label + ": says macOS");
  assert.doesNotMatch(text, /\bMac\b/, label + ": says Mac");
};
const chr36 = () => String.fromCharCode(36) + "{";
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const permit = async () => Object.freeze({ consume() {} });
async function tmpRoot(prefix: string) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  await fs.mkdir(path.join(root, "projects"), { recursive: true });
  return root;
}
const sourceOf = (rel: string) => fs.readFile(path.join(process.cwd(), rel), "utf8");
const lineOf = (src: string, n: number) => src.split("\n")[n - 1] ?? "";

test("purgeClock :87 requires confirmation names the computer clock, never Mac", async () => {
  const root = await tmpRoot("de217-c87-");
  try {
    const clock = new PurgeClock(() => ({ wall: 100_000, mono: 1_000, continuous: true }));
    await assert.rejects(() => clock.requireTime(root), (e: unknown) => {
      const m = msgOf(e);
      noMac(m, "requireTime :87");
      assert.equal(m, "Confirm the computer clock in Recently Deleted before deciding recovery expiry.");
      return true;
    });
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("purgeClock :92 review warning and :101 Admin effect details say this computer", async () => {
  const root = await tmpRoot("de217-c92-");
  try {
    const clock = new PurgeClock(() => ({ wall: 200_000, mono: 2_000, continuous: true }));
    const review = await clock.review(root);
    noMac(review.warning, "review.warning");
    assert.match(review.warning, /this computer/);
    let details = "";
    await clock.confirm(root, review.token, async (effect) => { details = effect.details; return permit(); });
    noMac(details, "confirm effect details");
    assert.match(details, /this computer/);
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("purgeClock :112 stale confirmation says this computer", async () => {
  const root = await tmpRoot("de217-c112-");
  try {
    const sample = { wall: 300_000, mono: 3_000, continuous: true };
    const clock = new PurgeClock(() => ({ ...sample }));
    const review = await clock.review(root);
    await assert.rejects(
      () => clock.confirm(root, review.token, async () => { sample.wall += 40_000; sample.mono += 40_000; return permit(); }),
      (e: unknown) => { const m = msgOf(e); noMac(m, "stale confirm"); assert.match(m, /stale/); assert.match(m, /this computer/); return true; },
    );
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("storageTelemetry :315/:544 unsupported platform and :458 read failure", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "de217-st-"));
  try {
    const off = createStorageTelemetry({ platform: "linux", stateFile: path.join(dir, "a.json"), run: async () => "" });
    const s544 = off.status();
    assert.equal(s544.available, false);
    noMac(s544.message ?? "", "status :544");
    assert.match(s544.message ?? "", /this computer/);
    const s315 = await off.refresh();
    noMac(s315.message ?? "", "refresh :315");
    assert.match(s315.message ?? "", /this computer/);
    const failing = createStorageTelemetry({
      platform: "darwin", stateFile: path.join(dir, "b.json"),
      run: async () => { throw new Error("probe failed"); },
      volumeInventory: async () => { throw new Error("inventory failed"); },
    });
    const s458 = await failing.refresh();
    assert.equal(s458.available, false);
    noMac(s458.message ?? "", "refresh :458");
    assert.match(s458.message ?? "", /Supervisor could not read storage telemetry/);
    assert.match(s458.message ?? "", /[Tt]ry again/);
    failing.close(); off.close();
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test("volumes :180/:234/:263 behaviour and :164/:166/:168 eject-failure copy", async () => {
  const off = await listVolumes({ platform: "linux", run: async () => "" });
  assert.equal(off.source, "unavailable");
  noMac(off.message ?? "", "listVolumes :234");
  assert.match(off.message ?? "", /this computer/);
  await assert.rejects(() => ejectVolume("/dev/disk9s1", { platform: "linux", run: async () => "" }),
    (e: unknown) => { noMac(msgOf(e), "eject :180"); assert.match(msgOf(e), /this computer/); return true; });
  const failed = await listVolumes({ platform: "darwin", run: async () => { throw new Error("diskutil failed"); } });
  assert.equal(failed.available, false);
  noMac(failed.message ?? "", "listVolumes :263");
  assert.match(failed.message ?? "", /Supervisor could not read drive information/);
  assert.match(failed.message ?? "", /try again/i);
  // ejectFailure() is private and reachable only through a real diskutil eject error; pin its three Admin lines.
  const src = await sourceOf("server/volumes.ts");
  for (const n of [164, 166, 168]) {
    const line = lineOf(src, n);
    assert.ok(line.trim().length > 0, "line " + n + " present");
    noMac(line, "volumes.ts:" + n);
    assert.match(line, /drive/, "volumes.ts:" + n + " names the drive");
  }
  const l166 = lineOf(src, 166), l168 = lineOf(src, 168);
  assert.ok(l166.includes("Couldn't eject the drive because it's still in use. Quit any app using it, then eject the drive again."), "volumes.ts:166 exact DR copy");
  assert.ok(l168.includes("Couldn't eject the drive safely. Wait a moment, then eject the drive again."), "volumes.ts:168 exact DR copy");
  for (const l of [l166, l168]) assert.ok(!/detail|stderr/.test(l), "no raw OS error suffix in Admin message");
});

test("volumeSafety :71 topology parse failure is Admin text with an action", async () => {
  const run = async (_c: string, args: string[]) => (args[0] === "info" ? "" : "not a diskutil listing");
  await assert.rejects(() => resolveEjectPlan("/dev/disk9s1", "/Volumes/External", run), (e: unknown) => {
    const m = msgOf(e);
    noMac(m, "volumeSafety :71");
    assert.match(m, /nothing was ejected/i);
    assert.match(m, /eject the drive/i);
    return true;
  });
});

test("routes/backup :20/:22 folder chooser and :172 restore confirmation", async () => {
  const handle = createBackupRoute({ lifecycle: () => "ready" as never });
  const call = async (h: typeof handle, pathname: string, body: unknown, picker?: () => Promise<boolean>) => {
    let status = 0; let value: unknown;
    await h({ req: { method: "POST" } as IncomingMessage, res: {} as ServerResponse, url: new URL("http://fixture.invalid" + pathname),
      sessionSecret: "fixture", readJson: async () => body as Record<string, unknown>, sendJson: (_r: unknown, s: number, v: unknown) => { status = s; value = v; },
      streamUpload: async () => 0, ...(picker ? { requestBackupFolderPicker: picker } : {}) } as never);
    return { status, value: value as { code?: string; error?: { message?: string } } };
  };
  const r20 = await call(handle, "/backup/choose-folder", {});
  assert.equal(r20.status, 403);
  noMac(r20.value.error?.message ?? "", "backup :20");
  assert.match(r20.value.error?.message ?? "", /this computer/);
  const r22 = await call(handle, "/backup/choose-folder", {}, async () => false);
  assert.equal(r22.status, 409);
  noMac(r22.value.error?.message ?? "", "backup :22");
  assert.match(r22.value.error?.message ?? "", /this computer/);
  const src = await sourceOf("server/routes/backup.ts");
  const at = src.indexOf('code: "ZEROOS-RESTORE-CONFIRM-001"');
  assert.ok(at > 0, "internal code ZEROOS-RESTORE-CONFIRM-001 kept");
  const l172 = lineOf(src, 172);
  assert.match(l172, /message:/);
  noMac(l172, "backup :172");
  assert.match(l172, /Admin confirmation is required immediately before restore/);
});

test("continuity :191 ram-police evolution detail never says Mac or macOS", async () => {
  const src = await sourceOf("server/continuity.ts");
  const l191 = lineOf(src, 191);
  assert.match(l191, /detail:/);
  noMac(l191, "continuity :191");
  assert.match(l191, /this computer/);
  assert.match(src, /id: "ram-police-v1"/);
});

test("volumes :166/:168 ejectFailure appends no raw diskutil text", async () => {
  const src = await sourceOf("server/volumes.ts");
  const body = src.slice(src.indexOf("function ejectFailure"), src.indexOf("let ejectRun"));
  const returned = body.split("\n").filter((l) => l.includes("return new Error("));
  assert.equal(returned.length, 2, "two Admin eject-failure messages");
  for (const l of returned) {
    assert.ok(!l.includes(chr36()) && !/detail|stderr/.test(l), "ejectFailure messages no longer include raw OS detail");
    assert.ok(!/macOS/.test(l), "ejectFailure no longer says macOS");
  }
});

test("LOW device sweep: volumeSafety :167/:224/:226/:248 and volumes :194/:196/:204/:216 say drive, not device", async () => {
  const checks: [string, number, RegExp][] = [
    ["server/volumeSafety.ts", 167, /unsupported mount point/],
    ["server/volumeSafety.ts", 224, /unavailable device placement/],
    ["server/volumeSafety.ts", 226, /unsupported device/],
    ["server/volumeSafety.ts", 248, /unsupported device topology/],
    ["server/volumes.ts", 194, /affected device/],
    ["server/volumes.ts", 196, /physical device/],
    ["server/volumes.ts", 204, /affected device/],
    ["server/volumes.ts", 216, /physical device/],
  ];
  for (const [file, n, old] of checks) {
    const line = lineOf(await sourceOf(file), n).replace(/^\s*if \(!device\) /, "");
    const label = file + ":" + n;
    assert.doesNotMatch(line, /\bdevices?\b/i, label + ": Admin text still says device");
    assert.doesNotMatch(line, old, label);
    assert.match(line, /\bdrives?\b/i, label + ": should say drive");
    assert.doesNotMatch(line, /Contact your Admin/, label + ": Admin text must not say Contact your Admin");
    assert.match(line, /eject|reconnect|try again|choose|move|do not retry|refresh|wait/i, label + ": should suggest an action");
  }
});
