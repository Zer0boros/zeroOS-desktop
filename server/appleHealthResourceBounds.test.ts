import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test, { type TestContext } from "node:test";
import { promisify } from "node:util";

import { createAppleHealthService, parseAppleHealthStream } from "./appleHealth.js";
import type { AppleHealthImportLimits } from "./appleHealthResources.js";

const execute = promisify(execFile);
const record = (kg: number, day = 11) => `<Record type="HKQuantityTypeIdentifierBodyMass" sourceName="Synthetic" unit="kg" value="${kg}" startDate="2026-09-${day} 10:00:00 +0200"/>`;
const xml = (...records: string[]) => `<HealthData>${records.join("")}</HealthData>`;

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "x04-2-health-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = path.join(root, "initial.xml");
  await fs.writeFile(source, xml(record(80)));
  const initial = createAppleHealthService(async () => root);
  const previous = (await initial.importFile(source, "export.xml")).data;
  const pointer = await fs.readFile(path.join(root, "biovault", "health-current.json"));
  return { root, source, previous, pointer };
}

async function zip(root: string, name: string, entries: Record<string, string>) {
  const input = path.join(root, `${name}-input`);
  await fs.mkdir(input);
  for (const [relative, bytes] of Object.entries(entries)) {
    const file = path.join(input, relative);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, bytes);
  }
  const archive = path.join(root, `${name}.zip`);
  await execute("/usr/bin/zip", ["-q", archive, ...Object.keys(entries)], { cwd: input });
  return archive;
}

async function rejectsWithoutPublication(
  fixtureValue: Awaited<ReturnType<typeof fixture>>,
  file: string,
  limits: Partial<AppleHealthImportLimits>,
  expected: RegExp,
) {
  const service = createAppleHealthService(async () => fixtureValue.root, { limits });
  await assert.rejects(service.importFile(file, path.basename(file)), expected);
  assert.deepEqual(await createAppleHealthService(async () => fixtureValue.root).status(), fixtureValue.previous);
  assert.deepEqual(await fs.readFile(path.join(fixtureValue.root, "biovault", "health-current.json")), fixtureValue.pointer);
  assert.deepEqual(await fs.readdir(path.join(fixtureValue.root, "biovault", ".health-staging")), []);
}

test("small XML and ZIP succeed, including exact expanded-byte and record-tag bounds", async (t) => {
  const f = await fixture(t);
  const exactXml = xml(record(81), record(82, 12));
  await fs.writeFile(f.source, exactXml);
  const exact = await createAppleHealthService(async () => f.root, {
    limits: { expandedXmlBytes: Buffer.byteLength(exactXml), parsedTags: 2 },
  }).importFile(f.source, "export.xml");
  assert.equal(exact.data.daily.length, 2);
  assert.equal(exact.weightObservations.length, 2);

  const archive = await zip(f.root, "valid", { "export.xml": xml(record(83)) });
  const zipped = await createAppleHealthService(async () => f.root).importFile(archive, "export.zip");
  assert.equal(zipped.data.daily[0].weightKg, 83);
});

test("expanded XML one byte over, record one tag over, and retained growth over preserve authority", async (t) => {
  const f = await fixture(t);
  const two = xml(record(90), record(91, 12));
  await fs.writeFile(f.source, two);
  await rejectsWithoutPublication(f, f.source, { expandedXmlBytes: Buffer.byteLength(two) - 1 }, /expanded XML/);
  await rejectsWithoutPublication(f, f.source, { parsedTags: 1 }, /too many record tags/);
  await rejectsWithoutPublication(f, f.source, { retainedObjects: 4 }, /too many parsed objects/);
});

test("tiny compressed archive cannot expand past XML or ZIP listing/entry bounds", async (t) => {
  const f = await fixture(t);
  const expanded = `<HealthData>${" ".repeat(8_000)}${record(90)}</HealthData>`;
  const archive = await zip(f.root, "expanded", {
    "export.xml": expanded,
    "one.txt": "1",
    "two.txt": "2",
  });
  assert.ok((await fs.stat(archive)).size < Buffer.byteLength(expanded));
  await rejectsWithoutPublication(f, archive, { expandedXmlBytes: 1_000 }, /expanded XML/);
  await rejectsWithoutPublication(f, archive, { zipEntries: 2 }, /too many entries/);
  await rejectsWithoutPublication(f, archive, { zipListingBytes: 8 }, /listing exceeds/);
});

test("ECG count, per-file bytes, and aggregate bytes reject before partial publication", async (t) => {
  const f = await fixture(t);
  const ecgOne = "Recorded Date,2026-09-11T10:00:00Z\nClassification,Sinus Rhythm\n1,2\n";
  const ecgTwo = "Recorded Date,2026-09-12T10:00:00Z\nClassification,Sinus Rhythm\n3,4\n";
  const archive = await zip(f.root, "ecgs", {
    "export.xml": xml(record(90)),
    "electrocardiograms/ecg_one.csv": ecgOne,
    "electrocardiograms/ecg_two.csv": ecgTwo,
  });
  await rejectsWithoutPublication(f, archive, { ecgFiles: 1 }, /too many ECG files/);
  await rejectsWithoutPublication(f, archive, { ecgFileBytes: Buffer.byteLength(ecgOne) - 1 }, /ECG extraction/);
  await rejectsWithoutPublication(f, archive, {
    ecgFileBytes: 1_000,
    ecgTotalBytes: Buffer.byteLength(ecgOne) + Buffer.byteLength(ecgTwo) - 1,
  }, /ECG extraction/);

  const exact = await createAppleHealthService(async () => f.root, {
    limits: { ecgFiles: 2, ecgFileBytes: Buffer.byteLength(ecgOne), ecgTotalBytes: Buffer.byteLength(ecgOne) + Buffer.byteLength(ecgTwo) },
  }).importFile(archive, "export.zip");
  assert.equal(exact.data.ecgFiles.length, 2);
});

test("malformed and truncated XML/ZIP fail without changing the current pointer", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(f.source, `<HealthData>${record(90)}`);
  await rejectsWithoutPublication(f, f.source, {}, /malformed or truncated/);
  const truncatedXmlZip = await zip(f.root, "truncated-xml", { "export.xml": `<HealthData>${record(91)}` });
  await rejectsWithoutPublication(f, truncatedXmlZip, {}, /malformed or truncated/);
  const invalidZip = path.join(f.root, "invalid.zip");
  await fs.writeFile(invalidZip, "PK\u0003\u0004truncated");
  await rejectsWithoutPublication(f, invalidZip, {}, /unzip failed/);
});

test("standalone parser applies the same exact byte/tag limits", async () => {
  const payload = xml(record(80));
  const exact = await parseAppleHealthStream((async function* () { yield payload; })(), {
    limits: { expandedXmlBytes: Buffer.byteLength(payload), parsedTags: 1 },
  });
  assert.equal(exact.recordCount, 1);
  await assert.rejects(parseAppleHealthStream((async function* () { yield payload; })(), {
    limits: { expandedXmlBytes: Buffer.byteLength(payload) - 1 },
  }), /expanded XML/);
});
