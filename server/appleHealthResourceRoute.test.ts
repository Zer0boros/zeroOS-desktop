import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test, { mock } from "node:test";
import { promisify } from "node:util";

import { createAppleHealthService, type HealthGenerationHooks } from "./appleHealth.js";
import type { AppleHealthChild } from "./appleHealthResources.js";

const execute = promisify(execFile);
const root = await fs.mkdtemp(path.join(os.tmpdir(), "x04-2-route-"));
const record = (kg: number, day = 11) => `<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic" unit="kg" value="${kg}" startDate="2026-09-${day} 10:00:00 +0200"/>`;
const xml = (...records: string[]) => `<HealthData>${records.join("")}</HealthData>`;
const initialFile = path.join(root, "initial.xml");
await fs.writeFile(initialFile, xml(record(80)));
const initial = createAppleHealthService(async () => root);
const previous = (await initial.importFile(initialFile, "export.xml")).data;
const previousPointer = await fs.readFile(path.join(root, "biovault", "health-current.json"));

async function zip(name: string, entries: Record<string, string>) {
  const input = path.join(root, `${name}-input`);
  await fs.mkdir(input);
  for (const [relative, bytes] of Object.entries(entries)) {
    const file = path.join(input, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
  }
  const archive = path.join(root, `${name}.zip`);
  await execute("/usr/bin/zip", ["-q", archive, ...Object.keys(entries)], { cwd: input });
  return fs.readFile(archive);
}

class StalledChild extends EventEmitter implements AppleHealthChild {
  stdout = new PassThrough();
  stderr = new PassThrough();
  pid = 5252;
  exitCode: number | null = null;
  kill(signal: NodeJS.Signals = "SIGTERM") {
    this.exitCode = signal === "SIGKILL" ? 137 : 143;
    this.stdout.end();
    this.stderr.end();
    queueMicrotask(() => this.emit("close", this.exitCode, signal));
    return true;
  }
}

let options: HealthGenerationHooks = {};
const health = {
  status: () => createAppleHealthService(async () => root).status(),
  ecgFile: (name: string) => createAppleHealthService(async () => root).ecgFile(name),
  importFile: (file: string, fileName: string, check?: () => void) => createAppleHealthService(async () => root, options).importFile(file, fileName, check),
  flush: () => createAppleHealthService(async () => root).flush(),
};
let weightWrites = 0;
let heightWrites = 0;
let propagationFailure = false;
const vault = {
  recordAppleWeights: async () => { if(propagationFailure)throw Error("synthetic weight failure");weightWrites += 1; },
  saveBody: async () => { heightWrites += 1; },
  status: async () => ({ body: { heightCm: null, weightKg: 80 }, bmi: null, measurements: [], documents: [], updatedAt: null }),
};
mock.module(new URL("./appleHealth.ts", import.meta.url).href, { namedExports: { appleHealth: health } });
mock.module(new URL("./biovault.ts", import.meta.url).href, { namedExports: { bioVault: vault } });
mock.module(new URL("./supervisor.ts", import.meta.url).href, { namedExports: { canAcceptAIRequests: () => true } });
mock.module(new URL("./modelProvider.ts", import.meta.url).href, { namedExports: { localMlxProvider: {} } });
const { handle } = await import("./routes/biovault.js");

async function upload(bytes: Buffer | string, fileName: string, checkUploadAdmission?: () => void) {
  let status = 0;
  await handle({
    checkUploadAdmission,
    req: { method: "POST", headers: {} } as IncomingMessage,
    res: {} as ServerResponse,
    url: new URL(`http://synthetic/biovault/apple-health?filename=${fileName}`),
    sessionSecret: "synthetic",
    readJson: async () => ({}),
    streamUpload: async (_request, file) => { await fs.writeFile(file, bytes); return Buffer.byteLength(bytes); },
    sendJson: (_response, code) => { status = code; },
  });
  return status;
}

test("every X04.2 resource rejection stays before R16 publication and BioVault propagation", async () => {
  const twoRecords = xml(record(90), record(91, 12));
  const ecg = "Recorded Date,2026-09-11T10:00:00Z\nClassification,Sinus Rhythm\n1,2\n";
  const entriesZip = await zip("entries", { "export.xml": xml(record(90)), "a.txt": "a", "b.txt": "b" });
  const ecgZip = await zip("ecg", {
    "export.xml": xml(record(90)),
    "electrocardiograms/ecg_one.csv": ecg,
    "electrocardiograms/ecg_two.csv": ecg,
  });
  const cases: Array<{ name: string; bytes: Buffer | string; fileName: string; hooks: HealthGenerationHooks; error: RegExp }> = [
    { name: "expanded XML", bytes: twoRecords, fileName: "export.xml", hooks: { limits: { expandedXmlBytes: Buffer.byteLength(twoRecords) - 1 } }, error: /expanded XML/ },
    { name: "XML tag bytes", bytes: `<HealthData><Record ${"x".repeat(256)}`, fileName: "export.xml", hooks: { limits: { xmlTagBytes: 64 } }, error: /XML tag exceeds its byte limit/ },
    { name: "parsed tags", bytes: twoRecords, fileName: "export.xml", hooks: { limits: { parsedTags: 1 } }, error: /too many record tags/ },
    { name: "retained objects", bytes: twoRecords, fileName: "export.xml", hooks: { limits: { retainedObjects: 4 } }, error: /too many parsed objects/ },
    { name: "ZIP entries", bytes: entriesZip, fileName: "export.zip", hooks: { limits: { zipEntries: 2 } }, error: /too many entries/ },
    { name: "ZIP listing bytes", bytes: entriesZip, fileName: "export.zip", hooks: { limits: { zipListingBytes: 8 } }, error: /listing exceeds/ },
    { name: "ECG count", bytes: ecgZip, fileName: "export.zip", hooks: { limits: { ecgFiles: 1 } }, error: /too many ECG files/ },
    { name: "ECG file bytes", bytes: ecgZip, fileName: "export.zip", hooks: { limits: { ecgFileBytes: Buffer.byteLength(ecg) - 1 } }, error: /ECG extraction/ },
    { name: "ECG aggregate bytes", bytes: ecgZip, fileName: "export.zip", hooks: { limits: { ecgFileBytes: 1_000, ecgTotalBytes: Buffer.byteLength(ecg) * 2 - 1 } }, error: /ECG extraction/ },
    { name: "total deadline", bytes: Buffer.from("PK\u0003\u0004"), fileName: "export.zip", hooks: { limits: { importMs: 10, terminateGraceMs: 5, killGraceMs: 5 }, spawnUnzip: () => new StalledChild() }, error: /time limit/ },
  ];

  for (const item of cases) {
    options = item.hooks;
    await assert.rejects(upload(item.bytes, item.fileName), item.error, item.name);
    assert.deepEqual(await health.status(), previous, item.name);
    assert.deepEqual(await fs.readFile(path.join(root, "biovault", "health-current.json")), previousPointer, item.name);
    assert.deepEqual(await fs.readdir(path.join(root, "biovault", ".health-staging")), [], item.name);
    assert.equal(weightWrites, 0, item.name);
    assert.equal(heightWrites, 0, item.name);
  }

  options = {};
  assert.equal(await upload(xml(record(92)), "export.xml"), 200);
  assert.equal(weightWrites, 1);
  assert.equal(heightWrites, 0);
});

test("Run61 route carries admission loss through parsing to publication", async () => {
 const pointer=await fs.readFile(path.join(root,"biovault","health-current.json"));
 const writes=[weightWrites,heightWrites];let live=true;
 options={stage:async stage=>{if(stage==='pointer-synced')live=false;}};
 await assert.rejects(upload(xml(record(99)),"export.xml",()=>{if(!live)throw Error('admission ended');}),/admission ended/);
 assert.deepEqual(await fs.readFile(path.join(root,"biovault","health-current.json")),pointer);
 assert.deepEqual([weightWrites,heightWrites],writes);
 options={};
});

test("Run69 reports confirmed Health publication separately from unconfirmed BioVault propagation", async () => {
 options={};propagationFailure=true;
 try {
  await assert.rejects(upload(xml(record(98)),"export.xml"),/Health import saved.*weight.*unconfirmed/i);
  assert.notDeepEqual(await fs.readFile(path.join(root,"biovault","health-current.json")),previousPointer);
 } finally {propagationFailure=false;}
});

test.after(async () => {
  options = {};
  await fs.rm(root, { recursive: true, force: true });
});
