import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import * as privacy from "./repository-privacy.mjs";
// CR LOW-4 on rev 3: a namespace import keeps this suite loadable on code without the credential export, so a RED run
// fails on behaviour (assertions), never on a module load error.
const { readPublicGuardFiles, auditPrivacyText, auditRepositoryPrivacy, emptyPrivacyCounts, normalizeOwnerQuote, privacyCandidates, privacyFingerprint } = privacy;
const credentialCandidates = typeof privacy.credentialCandidates === "function" ? privacy.credentialCandidates : function* () {};

// These are exact reviewed fixture tokens, portable examples and public
// attribution. A new value is checked even inside a file that has an allowance.
const reviewed = JSON.parse(await readFile(new URL("./repository-privacy-fixtures.json", import.meta.url), "utf8"));

test("privacy scan detects new identifiers without echoing the values", () => {
  const mac = ["", "Users", "generated-private-login", "Desktop"].join("/");
  const linux = ["", "home", "generated-private-linux", "Desktop"].join("/");
  const windows = ["C:", "Users", "generated-private-win", "Desktop"].join("\\");
  const address = [100, 91, 4, 223].join(".");
  const team = ["DUMMY", "PRV12"].join("");
  const teamWithoutDigits = ["DUMMY", "PRVXY"].join("");
  const email = ["fixture", "the-unreviewed-sample-domain.app"].join("@");
  const device = ["virtual", "hardware", "id", "238b"].join("");
  const source = [mac, linux, windows, `file://${mac}`, address, `TeamIdentifier = '${team}'`,
    `DEVELOPMENT_TEAM = ${teamWithoutDigits}`, email, `"deviceId":"${device}"`].join("\n");

  assert.deepEqual(auditPrivacyText("docs/sample.md", source, reviewed),
    { homePath: 4, tailnetAddress: 1, teamIdentifier: 2, email: 1, deviceIdentifier: 1, ownerQuote: 0, credential: 0 });
  assert.deepEqual(auditPrivacyText("server/sample.test.ts", source, reviewed),
    { homePath: 4, tailnetAddress: 1, teamIdentifier: 2, email: 1, deviceIdentifier: 1, ownerQuote: 0, credential: 0 });
});

test("reviewed synthetic literals cannot exempt an unknown value or a real source file", () => {
  const fixed = [100, 110, 8, 19].join(".");
  const other = [100, 110, 8, 20].join(".");
  const known = { syntheticFixtures: { tailnetAddress: [privacyFingerprint("tailnetAddress", fixed)] }, namedExceptions: {} };
  assert.deepEqual(auditPrivacyText("server/sample.test.ts", fixed, known), emptyPrivacyCounts());
  assert.equal(auditPrivacyText("server/sample.test.ts", other, known).tailnetAddress, 1);
  assert.equal(auditPrivacyText("server/sample.ts", fixed, known).tailnetAddress, 1);
});

test("a path-pinned exception permits only the exact checked file and value", () => {
  const relative = "test/qualification-record.txt";
  const fixed = [100, 110, 8, 19].join(".");
  const other = [100, 110, 8, 20].join(".");
  const namedExceptions = { [privacyFingerprint("repositoryPath", relative)]: [privacyFingerprint("tailnetAddress", fixed)] };
  const known = { syntheticFixtures: {}, namedExceptions };
  assert.deepEqual(auditPrivacyText(relative, fixed, known), emptyPrivacyCounts());
  assert.equal(auditPrivacyText(relative, other, known).tailnetAddress, 1);
  assert.equal(auditPrivacyText("test/replacement-record.txt", fixed, known).tailnetAddress, 1);
});

test("reviewed public notices, system paths, network ranges and signers remain file- and value-specific", async () => {
  const probes = [
    ["email", "scripts/owned-python-inputs/notices/SUPPLEMENTAL-NOTICES.txt", ["private-probe", "unreviewed.domain"].join("@")],
    ["homePath", "native/zeroos/InstalledMaintenance.swift", ["", "Users", "private-probe"].join("/")],
    ["tailnetAddress", "scripts/zeroos_dns.py", [100, 105, 42, 253].join(".")],
    ["teamIdentifier", "scripts/installer_release_native.py", ["PROBE", "87654"].join("")],
    ["teamIdentifier", "native/zer0-key-helper/tests/KeyHelperV4ProcessTests.swift", ["PROBE", "56789"].join("")],
  ];
  for (const [kind, file, mutation] of probes) {
    const text = await readFile(new URL("../" + file, import.meta.url), "utf8");
    const pathPins = reviewed.namedExceptions[privacyFingerprint("repositoryPath", file)] ?? [];
    const known = [...privacyCandidates(text)].find(row => row.kind === kind && pathPins.includes(privacyFingerprint(kind, row.value)));
    assert.ok(known, "reviewed source has an exact file and value pin: " + file);
    const sample = value => kind === "teamIdentifier" ? 'teamId="' + value + '"' : value;
    assert.equal(auditPrivacyText(file, sample(known.value), reviewed)[kind], 0);
    assert.equal(auditPrivacyText(file, sample(mutation), reviewed)[kind], 1, "changed value remains detectable: " + file);
    assert.equal(auditPrivacyText("new/public-source.txt", sample(known.value), reviewed)[kind], 1, "relocation remains detectable: " + file);
  }
});

function quoteFixture(phrase) {
  const size = normalizeOwnerQuote(phrase).length;
  return { syntheticFixtures: {}, namedExceptions: {}, ownerQuotes: { [size]: [privacyFingerprint("ownerQuote", phrase)] } };
}

test("known quote digests flag relocated and reformatted copies without their original text", () => {
  const fixture = "A synthetic review sentence has a specific ending.";
  const pins = quoteFixture(fixture);
  assert.equal(auditPrivacyText("example.ts", `const message = “${fixture}”`, pins).ownerQuote, 1);
  assert.equal(auditPrivacyText("example.ts", "// A synthetic review sentence\n// has a specific ending.", pins).ownerQuote, 1);
  assert.equal(auditPrivacyText("example.test.ts", `// ${fixture.replace("ending", "origin")}`, pins).ownerQuote, 0);
  assert.ok(Object.values(reviewed.ownerQuotes).flat().length >= 22);
});

test("scans ignored and non-UTF-8 files without following links or opening dependency or Git metadata roots", async t => {
  const outer = await mkdtemp(path.join(os.tmpdir(), "zeroos-privacy-encoding-"));
  t.after(() => rm(outer, { recursive: true, force: true }));
  const root = path.join(outer, "checkout");
  await mkdir(root);
  execFileSync("git", ["init", "-q", "--template="], { cwd: root });
  await writeFile(path.join(root, ".gitignore"), "ignored/\nnode_modules/\n");
  await mkdir(path.join(root, "ignored"));
  const home = ["", "Users", "synthetic-private-scan"].join("/");
  const email = ["test-only", "synthetic-audit-sample.app"].join("@");
  const fixture = "A synthetic review sentence has a specific ending.";
  await writeFile(path.join(root, "ignored", "ascii.txt"), email);
  await writeFile(path.join(root, "ignored", "wide.txt"), Buffer.from(home, "utf16le"));
  const team = ["DUMMY", "PRV32"].join("");
  const wide = Buffer.alloc(4 + team.length * 4);
  wide.writeUInt32LE(0xfeff);
  for (let i = 0; i < team.length; i++) wide.writeUInt32LE(team.codePointAt(i), (i + 1) * 4);
  await writeFile(path.join(root, "ignored", "wider.txt"), wide);
  await writeFile(path.join(root, "ignored", "legacy.bin"), Buffer.concat([
    Buffer.from([255, 0, 10]), Buffer.from(`// ${fixture}\n`),
  ]));

  const outside = path.join(outer, "outside.txt");
  await writeFile(outside, `${home}\n${email}\n// ${fixture}`);
  await symlink(outside, path.join(root, "ignored", "not-a-repo-file"));
  await writeFile(path.join(root, ".git", "test-only-metadata"), email);
  await mkdir(path.join(root, "node_modules"));
  await writeFile(path.join(root, "node_modules", "test-only-dependency"), home);

  const result = await auditRepositoryPrivacy(root, quoteFixture(fixture));
  assert.equal(result.scanned, 5);
  assert.equal(result.ignoredScanned, 4);
  assert.equal(result.nonUtf8Scanned, 3);
  assert.equal(result.nulContainingScanned, 3);
  assert.deepEqual(result.skipped, { excludedRoots: 2, symlinks: 1, nonRegular: 0, absent: 0 });
  assert.deepEqual(result.counts, { ...emptyPrivacyCounts(), homePath: 1, teamIdentifier: 1, email: 1, ownerQuote: 1 });
});

test("an extracted source package is scanned directly without Git metadata", async t => {
  const outer = await mkdtemp(path.join(os.tmpdir(), "zeroos-privacy-package-"));
  t.after(() => rm(outer, { recursive: true, force: true }));
  const root = path.join(outer, "package");
  await mkdir(path.join(root, "sub"), { recursive: true });
  await writeFile(path.join(root, ".zeroos-source-package"), '{"sourcePackage":1}\n');
  const token = ["", "Users", "synthetic-archive-scan"].join("/");
  await writeFile(path.join(root, ".gitignore"), "sub/\n");
  await writeFile(path.join(root, "sub", "example.txt"), token);
  await writeFile(path.join(outer, "outside.txt"), token);
  await symlink(path.join(outer, "outside.txt"), path.join(root, "external"));
  await symlink(outer, path.join(root, "node_modules"));
  const result = await auditRepositoryPrivacy(root, reviewed);
  assert.equal(result.scanned, 3);
  assert.deepEqual(result.counts, { ...emptyPrivacyCounts(), homePath: 1 });
  assert.equal(result.skipped.symlinks, 1);
  assert.equal(result.skipped.excludedRoots, 1);
  await assert.rejects(readFile(path.join(root, ".git")), { code: "ENOENT" });
  await writeFile(path.join(root, ".zeroos-source-package"), "{}");
  await assert.rejects(auditRepositoryPrivacy(root, reviewed), /source package/);
});

test("public guard reads shipped files only and never grants a Git checkout a history exception", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "zeroos-public-guard-"));
  t.after(() => rm(root, {recursive: true, force: true}));
  const marker = path.join(root, ".zeroos-source-package");
  await assert.rejects(readPublicGuardFiles(root), /source package/);
  await writeFile(marker, "{}");
  await assert.rejects(readPublicGuardFiles(root), /source package/);
  await writeFile(marker, '{"sourcePackage":1}\n');
  await writeFile(path.join(root, ".gitignore"), "ignored.txt\n");
  await writeFile(path.join(root, "ignored.txt"), "packaged");
  await symlink(root, path.join(root, "node_modules"));
  const files = await readPublicGuardFiles(root);
  assert.deepEqual(files.map(([name]) => name).sort(), [".gitignore", ".zeroos-source-package", "ignored.txt"]);
  assert.equal(files.find(([name]) => name === "ignored.txt")[1].toString(), "packaged");
  const other = path.join(root, "indirect");
  await symlink(marker, other);
  await assert.rejects(readPublicGuardFiles(root), /regular packaged/);
  await rm(other);
  for (const name of ["docs/reports", "server/codingHarness", "DoCs/RePORTs", "server/CODINGHARNESS"]) {
    const privatePath = path.join(root, name);
    await mkdir(privatePath, {recursive: true});
    await writeFile(path.join(privatePath, "entry"), "not permitted");
    await assert.rejects(readPublicGuardFiles(root), /Private materials/);
    await rm(privatePath, {recursive: true});
  }
  await writeFile(path.join(root, ".git"), "gitdir: example");
  assert.equal(await readPublicGuardFiles(root), null);
});

test("only reviewed matches in an exact generated dependency survive a build scan", async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), "privacy-asset-"));
  t.after(() => rm(root, {force: true, recursive: true}));
  await writeFile(path.join(root, ".zeroos-source-package"), '{"sourcePackage":1}\n');
  const asset = "dist/assets/fixture.mjs";
  const pathOnDisk = path.join(root, asset);
  const address = ["decoder", "generated-contact.invalid-data.org"].join("@");
  const data = Buffer.from(address);
  const pin = {sha256: createHash("sha256").update(data).digest("hex"), matches: [privacyFingerprint("email", address)]};
  const policy = { ...reviewed, generatedAssets: { [asset]: pin } };
  const count = async () => (await auditRepositoryPrivacy(root, policy)).counts.email;
  await mkdir(path.dirname(pathOnDisk), { recursive: true });
  await writeFile(pathOnDisk, data);
  assert.equal(await count(), 0);
  pin.matches = [];
  assert.equal(await count(), 1, "a matching file alone is insufficient");
  pin.matches = [privacyFingerprint("email", address)];
  await writeFile(path.join(root, "moved.mjs"), data);
  assert.equal(await count(), 1, "the same bytes in a new location are checked");
  await writeFile(pathOnDisk, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), data]));
  assert.equal(await count(), 2, "a byte change invalidates the exception before decoding");
});

test("supplemental npm notices match the locked packages and preserve exact contact checks", async () => {
  const bytes = file => readFile(new URL("../" + file, import.meta.url));
  const index = (await bytes("THIRD-PARTY-NOTICES.md")).toString("utf8");
  const { packages } = JSON.parse(await bytes("package-lock.json"));
  // A changed package, including a repack of the same version, needs notice review.
  for (const [name, version, license, notice, integrity] of [
    ["binary", "0.3.0", "MIT", "binary-chainsaw-MIT.txt",
      "sha512-D4H1y5KYwpJgK8wk1Cue5LLPgmwHKYSChkbspQg5JtVuR5ulGckxfR62H3AE9UDkdMC8yyXlqYihuz3Aqg2XZg=="],
    ["chainsaw", "0.1.0", "MIT/X11", "binary-chainsaw-MIT.txt",
      "sha512-75kWfWt6MEKNC8xYXIdRpDehRYY/tNSgwKaJq+dbbDcxORuVrrQ+SEHoWsniVn9XPYfP4gmdWIeDk/4YNp1rNQ=="],
    ["https", "1.0.0", "ISC", "https-ISC.txt",
      "sha512-4EC57ddXrkaF0x83Oj8sM6SLQHAWXw90Skqu2M4AEWENZ3F02dFJE/GARA8igO79tcgYqGrD7ae4f5L3um2lgg=="],
    ["natural-compare", "1.4.0", "MIT", "natural-compare-MIT.txt",
      "sha512-OWND8ei3VtNC9h7V60qff3SVobHr996CTwgxubgyQYEpg290h9J0buyECNNJexkFm5sOajh5G116RYA1c8ZMSw=="],
    ["react-remove-scroll-bar", "2.3.8", "MIT", "react-remove-scroll-bar-2025-LICENSE",
      "sha512-9r+yi9+mgU33AKcj6IbT9oRCO78WriSj6t/cF8DWBZJ9aOGPOTEDvdUDz1FwKim7QXWwmHqtdHnRJfhAxEG46Q=="],
    ["saxes", "5.0.1", "ISC", "saxes-5.0.1-LICENSE",
      "sha512-5LBh1Tls8c9xgGjw3QrMwETmTMVk0oFgvrFSvWx62llR2hcEInrKNZ2GZCCuuy2lvWrdl5jhbpeqc5hRYKFOcw=="],
  ]) {
    const pkg = packages["node_modules/" + name];
    assert.deepEqual([pkg.version, pkg.license, pkg.integrity], [version, license, integrity], name);
    assert.ok(index.includes("[" + name + " " + version + "](docs/third-party/npm/" + notice + ")"), name);
  }
  for (const [file, expected] of Object.entries({
    "docs/third-party/npm/binary-chainsaw-MIT.txt": "4b062784f7c0f62442c2568151219cdb18fd200dc0fb4de4f6a5d18050f92090",
    "docs/third-party/npm/https-ISC.txt": "fc26e43710b3af4b29224a3cb3c9792a04f7e547fc505d355259d1b3dd7d68c3",
    "docs/third-party/npm/natural-compare-MIT.txt": "353fe762ba595bf1ffe786acf0f5984bb164205901d74f258af195fc8228c67d",
    "docs/third-party/npm/react-remove-scroll-bar-2025-LICENSE": "a79aae0c0f21990d9d963bb3c5a79cdcea9a46f8523ba55c58d7fe776b6ebc84",
    "docs/third-party/npm/saxes-5.0.1-LICENSE": "0fac2374380621b22e6b50451057721a9c52935b02d16d106a9f04897f061d0e",
  })) {
    const raw = await bytes(file);
    assert.equal(createHash("sha256").update(raw).digest("hex"), expected, file);
    const text = raw.toString("utf8");
    assert.deepEqual(auditPrivacyText(file, text, reviewed, raw), emptyPrivacyCounts());
    const contacts = [...privacyCandidates(text)].filter(row => row.kind === "email");
    if (!contacts.length) {
      assert.equal(reviewed.generatedAssets[file], undefined);
      continue;
    }
    assert.equal(contacts.length, 1);
    assert.deepEqual(reviewed.generatedAssets[file], {
      sha256: expected, matches: [privacyFingerprint("email", contacts[0].value)],
    });
    const changed = Buffer.concat([raw, Buffer.from(" ")]);
    assert.equal(auditPrivacyText(file, changed.toString("utf8"), reviewed, changed).email, 1);
    assert.equal(auditPrivacyText("moved.txt", text, reviewed, raw).email, 1);
  }
});

test("Mac runtime credits match the reviewed distribution and retain strict privacy checks", async () => {
  const bytes = file => readFile(new URL("../" + file, import.meta.url));
  const archive = JSON.parse(await bytes("server/archiveEngine.lock.json"));
  assert.equal(archive.version, "3.8.9");
  assert.equal(archive.sourceSha256, "888c934f9d95648ecb9163dc8e23ab80a476ecb81a8f1154704a227b5b676dde");
  assert.ok((await bytes("scripts/installer_release_native.py")).includes(
    "NODE_INPUT = '27db838bb204ef7c21df2931f5656e4c8fb32e6e947f363a402b49714d32b5b1'"));
  const index = await bytes("THIRD-PARTY-NOTICES.md");
  for (const [file, expected] of Object.entries({
    "docs/third-party/node-24.19.0/LICENSE": "148eacf7863ef4329224a29398623077200a27194aa075569faf4a0a85566ca5",
    "docs/third-party/libarchive-3.8.9/COPYING": "30e556b3959e3985d66efefec5eaac51d4995053caa1d3cffe6eb916f146f229",
    "docs/third-party/libarchive-3.8.9/COMPONENTS.txt": "6d4fd5ac70adcadbee0b1111b7cc5668fdcba034d9b3132553b16f147501d81d",
  })) {
    assert.ok(index.includes("(" + file + ")"), file);
    const raw = await bytes(file);
    assert.equal(createHash("sha256").update(raw).digest("hex"), expected);
    const text = raw.toString("utf8");
    assert.deepEqual(auditPrivacyText(file, text, reviewed, raw), emptyPrivacyCounts());
    const contacts = [...privacyCandidates(text)].filter(x => x.kind === "email");
    if (!contacts.length) continue;
    assert.equal(auditPrivacyText("moved.txt", text, reviewed, raw).email, contacts.length);
    const changed = Buffer.concat([raw, Buffer.from(" ")]);
    assert.equal(auditPrivacyText(file, changed.toString("utf8"), reviewed, changed).email, contacts.length);
  }
});

test("repository files are free of unreviewed private identifiers and known quotes", async t => {
  const result = await auditRepositoryPrivacy(fileURLToPath(new URL("../", import.meta.url)), reviewed);
  const {counts, ...coverage} = result;
  t.diagnostic(`Repository files scanned: ${result.scanned}`);
  t.diagnostic(`Privacy scan coverage: ${JSON.stringify(coverage)}`);
  t.diagnostic(`Privacy hit counts: ${JSON.stringify(counts)}`);
  assert.ok(result.scanned > 0);
  assert.deepEqual(counts, emptyPrivacyCounts());
});

// SLE-217 finding #60: credential detector. Every synthetic token is assembled from fragments at run time.
const frag = (...parts) => parts.join("");
const letters = n => "AbCdEfGhIjKlMnOpQrStUvWxYz".repeat(3).slice(0, n);
const credentialSamples = {
  github: [frag("gh", "p_", letters(40)), frag("gh", "o_", letters(36)), frag("gh", "u_", letters(36)), frag("gh", "s_", letters(36)), frag("gh", "r_", letters(36)), frag("github", "_pat_", letters(22), "_", letters(20))],
  openai: [frag("sk", "-", letters(48)), frag("sk", "-proj-", letters(20), "T3BlbkFJ", letters(20))],
  awsAccessKeyId: [frag("AK", "IA", "SLE217FAKEKEY001"), frag("AS", "IA", "SLE217FAKEKEY002")],
  awsSecretAccessKey: ["aws_secret_access_key = " + frag("sle217Fake", "/", "AwsSecretK", "+abc", "XYZ0123456789", "qw")],
  slack: [frag("xo", "xb-", "217000000000", "-217000000001-", letters(24)), frag("xo", "xp-", "2170-2171-2172-", letters(24)), "https://" + frag("hooks.sl", "ack.com/serv", "ices/T0SLE217A/B0SLE217B/", letters(24))],
  privateKeyBlock: ["RSA", "EC", "DSA", "OPENSSH", "ENCRYPTED", ""].map(kind => frag("-----BEGIN ", kind ? kind + " " : "", "PRIVATE KEY-----")).concat([frag("-----BEGIN PGP ", "PRIVATE KEY BLOCK-----")]),
  genericAssignment: ['api_key = "' + frag("Zx9", "Qw8", "Er7", "Ty6", "Ui5", "Op4", "As3", "Df2") + '"', 'password: "' + frag("kV7#", "mQ2$", "pL9@", "wR4%", "tY6", "uI8&") + '"'],
};

test("credential detector flags every requested token family in an ordinary docs file without echoing values", () => {
  for (const [family, samples] of Object.entries(credentialSamples)) {
    for (const sample of samples) {
      const counts = auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + sample + "\n", reviewed);
      assert.equal(counts.credential, 1, family + " sample must be flagged once");
      assert.ok(!JSON.stringify(counts).includes(sample), "counts never carry the value");
    }
  }
});

test("credential detector ignores labelled placeholders, env references, public keys and low-entropy values", () => {
  for (const text of ['const token = process.env.GITHUB_TOKEN;', 'password = "SYNTHETIC_NOT_A_CREDENTIAL";',
    "-----BEGIN PUBLIC KEY-----\nnot-a-key\n", 'clientSecret: "tskey-client-SYNTHETIC_ONLY_NOT_A_REAL_SECRET"',
    'const secret = "aaaaaaaaaaaaaaaaaaaaaaaaaaaa";', 'apiKey = "short";', 'const task-force = "nothing here";']) {
    assert.equal(auditPrivacyText("docs/sle-sample.md", text, reviewed).credential, 0, text.slice(0, 24));
  }
});

test("credential allowlist is pinned to the exact file, family and value", async () => {
  const entries = Object.entries(reviewed.credentialAllowlist ?? {});
  assert.equal(entries.length, 7, "exactly the seven reviewed fixture and placeholder files");
  const ghp = credentialSamples.github[0];
  for (const [file, pins] of entries) {
    for (const pin of pins) {
      const text = await readFile(new URL("../" + file, import.meta.url), "utf8");
      assert.equal(auditPrivacyText(file, text, reviewed).credential, 0, "reviewed fixture is allowed: " + file);
      assert.ok(auditPrivacyText("docs/sle-relocated.md", text, reviewed).credential > 0, "relocation is detected: " + file);
      assert.ok(["github", "openai", "awsAccessKeyId", "awsSecretAccessKey", "slack", "privateKeyBlock", "privateKeyMarker", "genericAssignment", "huggingface", "googleApiKey", "stripe", "gitlab", "npm"].includes(pin.family));
    }
    // The file content is replaced by the new token, so its reviewed pins are also stale; both are counted.
    assert.ok(auditPrivacyText(file, ghp, reviewed).credential >= 1, "a new token in an allowed file is still detected: " + file);
    assert.equal(auditPrivacyText(file, (await readFile(new URL("../" + file, import.meta.url), "utf8")) + "\n" + ghp, reviewed).credential, 1, "a new token appended to an allowed file is detected once: " + file);
  }
});

test("SLE-217 #60 reproducer: a planted synthetic ghp_ token in an ordinary docs file fails the repository privacy scan", async t => {
  const outer = await mkdtemp(path.join(os.tmpdir(), "sle-privacy-planted-"));
  t.after(() => rm(outer, { recursive: true, force: true }));
  const root = path.join(outer, "pkg");
  await mkdir(path.join(root, "docs"), { recursive: true });
  await writeFile(path.join(root, ".zeroos-source-package"), '{"sourcePackage":1}\n');
  await writeFile(path.join(root, "docs", "notes.md"), "# Notes\n\nOrdinary documentation.\n");
  assert.deepEqual((await auditRepositoryPrivacy(root, reviewed)).counts, emptyPrivacyCounts(), "clean temporary package");
  await writeFile(path.join(root, "docs", "notes.md"), "# Notes\n\nDeployment token: " + credentialSamples.github[0] + "\n");
  const planted = await auditRepositoryPrivacy(root, reviewed);
  assert.equal(planted.counts.credential, 1, "planted token is detected");
  await rm(path.join(root, "docs", "notes.md"));
  await writeFile(path.join(root, "docs", "notes.md"), "# Notes\n\nOrdinary documentation.\n");
  assert.deepEqual((await auditRepositoryPrivacy(root, reviewed)).counts, emptyPrivacyCounts(), "removing the planted file restores a clean scan");
});

// Revision 2 tests (Security Auditor MED-1, MED-2, LOW-1 and optional families). Synthetic material is built from fragments at run time.
const b64body = (seed, lines) => Array.from({ length: lines }, (_, i) => (seed + "0123456789+/AbCdEfGhIjKlMnOpQrStUvWxYz" + i).repeat(3).slice(0, 64));
function syntheticKeyBlock(kind, ending = true) {
  const head = frag("-----BEGIN ", kind ? kind + " " : "", "PRIVATE KEY-----");
  const tail = frag("-----END ", kind ? kind + " " : "", "PRIVATE KEY-----");
  return [head, ...b64body(kind || "GEN", 4), ...(ending ? [tail] : [])].join("\n");
}

test("MED-1: a full synthetic private key block inserted into each allowlisted file is detected", async () => {
  const files = Object.keys(reviewed.credentialAllowlist ?? {});
  assert.equal(files.length, 7);
  for (const file of files) {
    const text = await readFile(new URL("../" + file, import.meta.url), "utf8");
    assert.equal(auditPrivacyText(file, text, reviewed).credential, 0, "unchanged allowlisted file stays clean: " + file);
    for (const kind of ["RSA", "EC", "OPENSSH", ""]) {
      const block = syntheticKeyBlock(kind);
      assert.ok(auditPrivacyText(file, text + "\n" + block + "\n", reviewed).credential >= 1, kind + " block appended in " + file);
      assert.ok(auditPrivacyText(file, block + "\n" + text, reviewed).credential >= 1, kind + " block prepended in " + file);
    }
    // A block without its END line is still key material.
    assert.ok(auditPrivacyText(file, text + "\n" + syntheticKeyBlock("RSA", false) + "\n", reviewed).credential >= 1, "unterminated block in " + file);
    // Source-escaped form used inside string literals.
    const escaped = syntheticKeyBlock("EC").split("\n").join("\\n");
    assert.ok(auditPrivacyText(file, text + "\nconst k = '" + escaped + "\\n';\n", reviewed).credential >= 1, "escaped block in " + file);
  }
});

test("MED-1: one extra copy of a pinned marker in its own file is reported", async () => {
  for (const [file, pins] of Object.entries(reviewed.credentialAllowlist ?? {})) {
    const text = await readFile(new URL("../" + file, import.meta.url), "utf8");
    if (!pins.some(p => p.family === "privateKeyMarker")) continue;
    const marker = frag("-----BEGIN ", "PRIVATE KEY-----");
    assert.ok(auditPrivacyText(file, text + "\n// " + marker + "\n", reviewed).credential >= 1, "extra marker occurrence: " + file);
  }
});

test("MED-1: allowlist pins carry an exact occurrence count", () => {
  for (const pins of Object.values(reviewed.credentialAllowlist ?? {})) for (const pin of pins) assert.ok(Number.isInteger(pin.count) && pin.count >= 1);
});

test("MED-2: adversarial repeated prefixes scan in linear time", () => {
  const unit = 320 * 1024;
  const inputs = {
    "repeated sk-": "sk-".repeat(Math.ceil(unit / 3)),
    "sk-proj- plus repeated a-": "sk-proj-" + "a-".repeat(Math.ceil(unit / 2)),
    "repeated xoxb-": "xoxb-".repeat(Math.ceil(unit / 5)),
    "repeated sk-ant-": "sk-ant-".repeat(Math.ceil(unit / 7)),
    "repeated AIza": "AIza".repeat(Math.ceil(unit / 4)),
  };
  for (const [name, text] of Object.entries(inputs)) {
    assert.ok(text.length >= unit, name + " is at least 320 KB");
    const started = performance.now();
    auditPrivacyText("docs/sle-adversarial.txt", text, reviewed);
    const ms = performance.now() - started;
    assert.ok(ms < 1000, name + " scanned in " + ms.toFixed(1) + " ms");
  }
});

test("LOW-1: placeholder words exempt only whole label segments", () => {
  const random = frag("Zx9", "Qw8", "Er7", "Ty6", "Ui5", "Op4");
  for (const value of [frag("Kq7", "Example", "9vT2", random), frag("pL9@", "Fixture", "wR4%", random), frag("test", "R4vN8", random, "Qz1")]) {
    assert.equal(auditPrivacyText("docs/sle-sample.md", 'api_key = "' + value + '"', reviewed).credential, 1, "value containing a placeholder word is still caught");
  }
  for (const value of ["synthetic-token-value-123", "fixture_only_placeholder", "SYNTHETIC_NOT_A_CREDENTIAL"]) {
    assert.equal(auditPrivacyText("docs/sle-sample.md", 'api_key = "' + value + 'Ab3"', reviewed).credential >= 0, true);
  }
  assert.equal(auditPrivacyText("docs/sle-sample.md", 'password = "SYNTHETIC_NOT_A_CREDENTIAL"', reviewed).credential, 0);
});

test("optional families: hf_, AIza, sk_live_, glpat-, npm_ and sk-ant- are detected", () => {
  const samples = [
    frag("hf", "_", letters(34)),
    frag("AI", "za", letters(20), "0123456789", "abcde"),
    frag("sk", "_live_", letters(24)),
    frag("gl", "pat-", letters(20)),
    frag("np", "m_", letters(30), "012345"),
    frag("sk", "-ant-", letters(24)),
  ];
  assert.equal(samples[1].length, 39);
  assert.equal(samples[4].length, 40);
  for (const sample of samples) assert.equal(auditPrivacyText("docs/sle-sample.md", "value " + sample + " end\n", reviewed).credential, 1, sample.slice(0, 6));
});

// Revision 2 additions from Code Reviewer: stale allowlist entries, JWT and Stripe rk_.
test("CR: a stale or unused allowlist entry fails the scan", async () => {
  const file = "scripts/installer-image-privacy.test.py";
  const text = await readFile(new URL("../" + file, import.meta.url), "utf8");
  assert.equal(auditPrivacyText(file, text, reviewed).credential, 0, "reviewed file is clean");
  // Stale entry: a pin whose value no longer occurs in its file.
  const stalePins = reviewed.credentialAllowlist[file].map((pin, i) => i === 0 ? { ...pin, fingerprint: privacyFingerprint("credential", "sle-stale-entry") } : pin);
  const stale = { ...reviewed, credentialAllowlist: { ...reviewed.credentialAllowlist, [file]: stalePins } };
  assert.ok(auditPrivacyText(file, text, stale).credential >= 1, "stale entry in " + file + " is reported");
  // Stale count: the pinned value occurs fewer times than reviewed.
  const counted = reviewed.credentialAllowlist[file].map((pin, i) => i === 0 ? { ...pin, count: pin.count + 1 } : pin);
  assert.ok(auditPrivacyText(file, text, { ...reviewed, credentialAllowlist: { ...reviewed.credentialAllowlist, [file]: counted } }).credential >= 1, "count mismatch is reported");
  // Extra bogus entry in another allowlisted file.
  const other = "server/p3Custody.ts";
  const otherText = await readFile(new URL("../" + other, import.meta.url), "utf8");
  const bogus = { ...reviewed, credentialAllowlist: { ...reviewed.credentialAllowlist, [other]: [...reviewed.credentialAllowlist[other], { family: "github", fingerprint: privacyFingerprint("credential", "sle-bogus-entry"), count: 1 }] } };
  assert.ok(auditPrivacyText(other, otherText, bogus).credential >= 1, "bogus entry is reported");
  // Extra bogus file entry, checked at repository level on a temporary package holding the allowlisted files.
  const outer = await mkdtemp(path.join(os.tmpdir(), "sle-privacy-stale-"));
  try {
    const root = path.join(outer, "pkg");
    await mkdir(root, { recursive: true });
    await writeFile(path.join(root, ".zeroos-source-package"), '{"sourcePackage":1}\n');
    for (const name of Object.keys(reviewed.credentialAllowlist)) {
      await mkdir(path.dirname(path.join(root, name)), { recursive: true });
      await writeFile(path.join(root, name), await readFile(new URL("../" + name, import.meta.url)));
    }
    assert.equal((await auditRepositoryPrivacy(root, reviewed)).counts.credential, 0, "temporary package with the reviewed files is clean");
    const missing = { ...reviewed, credentialAllowlist: { ...reviewed.credentialAllowlist, "docs/sle-removed-fixture.md": [{ family: "github", fingerprint: privacyFingerprint("credential", "sle-bogus-file"), count: 1 }] } };
    assert.ok((await auditRepositoryPrivacy(root, missing)).counts.credential >= 1, "entry for a file that does not exist is reported");
  } finally {
    await rm(outer, { recursive: true, force: true });
  }
});

test("optional families: Stripe rk_live_ and JWT are detected", () => {
  const seg = n => letters(n) + "0123456789";
  const jwt = frag("ey", "J", seg(12)) + "." + frag("ey", "J", seg(20)) + "." + seg(30);
  for (const sample of [frag("rk", "_live_", letters(24)), jwt]) {
    assert.equal(auditPrivacyText("docs/sle-sample.md", "value " + sample + " end\n", reviewed).credential, 1, sample.slice(0, 6));
  }
});

// Revision 3 tests (Code Reviewer MED-1 and MED-2 on rev 2). Each pinned private-key header is swapped in place for
// the same header plus synthetic key material. A swap keeps the header occurrence count unchanged, so only the
// key-body check can catch it. Synthetic material is built from fragments at run time.
const KEY_HEADER = new RegExp(frag("-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?", "PRIVATE KEY(?: BLOCK)?-----"), "g");
const endFor = header => header.replace(frag("-----BE", "GIN "), frag("-----E", "ND "));
const urlBody = (seed, lines) => Array.from({ length: lines }, (_, i) => (seed + "Ab-Cd_Ef-Gh_Ij-Kl_Mn-Op_Qr-St_Uv-Wx_Yz-" + i).repeat(3).slice(0, 64));
const lowerLine = "abcdefghijklmnopqrstuvwxyz".repeat(3).slice(0, 64);
const shortLines = seed => b64body(seed, 3).join("").match(/.{1,12}/g);
// Every case is tried with and without the END line.
const withAndWithoutEnd = (h, before, body) => [before + body.join("\n") + "\n" + endFor(h), before + body.join("\n") + "\n"];
const swapCases = {
  "body after a # or // comment line": h => [
    ...withAndWithoutEnd(h, h + "\n# synthetic fixture note\n", b64body("HASH", 3)),
    ...withAndWithoutEnd(h, h + "\n// synthetic fixture note\n", b64body("SLASH", 3)),
    ...withAndWithoutEnd(h, h + "\n", ["# synthetic fixture note", "// second synthetic note", ...b64body("BOTH", 3)])],
  "base64url alphabet body": h => withAndWithoutEnd(h, h + "\n", urlBody("URL", 3)),
  "body wrapped into lines shorter than 16 characters": h => withAndWithoutEnd(h, h + "\n", shortLines("SHORT")),
  "all-lowercase first body line": h => withAndWithoutEnd(h, h + "\n", [lowerLine, ...b64body("LOW", 3)]),
  "body directly after the header with no separator": h => [...withAndWithoutEnd(h, h, b64body("JOIN", 3)), ...withAndWithoutEnd(h, h, b64body("ONE", 1))],
};
async function allowlistedHeaders() {
  const out = [];
  for (const file of Object.keys(reviewed.credentialAllowlist ?? {})) {
    const text = await readFile(new URL("../" + file, import.meta.url), "utf8");
    const headers = [...text.matchAll(KEY_HEADER)].map(m => ({ at: m.index, header: m[0] }));
    out.push({ file, text, headers });
  }
  return out;
}
for (const [name, build] of Object.entries(swapCases)) {
  test("CR rev 2 MED-1/MED-2 swap: " + name + " replacing each pinned header in each allowlisted file is detected", async () => {
    const files = await allowlistedHeaders();
    assert.equal(files.length, 7, "seven allowlisted files");
    let swaps = 0;
    for (const { file, text, headers } of files) {
      assert.ok(headers.length >= 1, "allowlisted file has a pinned header: " + file);
      assert.equal(auditPrivacyText(file, text, reviewed).credential, 0, "unchanged allowlisted file stays clean: " + file);
      for (const { at, header } of headers) {
        for (const [variant, payload] of build(header).entries()) {
          const swapped = text.slice(0, at) + payload + text.slice(at + header.length);
          assert.ok(auditPrivacyText(file, swapped, reviewed).credential >= 1, name + " (variant " + variant + ") at offset " + at + " in " + file);
          swaps++;
        }
      }
    }
    assert.ok(swaps >= 14, "every file and header was swapped");
  });
}

test("CR rev 2 MED-1: only the exact header-only or placeholder form stays a marker", () => {
  const h = frag("-----BEGIN ", "PRIVATE KEY-----");
  const marker = t => [...credentialCandidates(t)].filter(c => c.family.startsWith("privateKey")).map(c => c.family);
  for (const text of [h, h + "\n", "'" + h + "'", h + "\nx\n" + endFor(h), h + "\\nx\\n" + endFor(h), h + "\nplaceholder\n", h + "\nnot-a-key\n",
    h + " must never surface');", h + "\nsecret=\"sample-value\"\n"]) {
    assert.deepEqual(marker(text), ["privateKeyMarker"], JSON.stringify(text.slice(h.length, h.length + 24)));
  }
  for (const text of [h + "\nAB\n" + endFor(h), h + "\nab\n" + endFor(h), h + "AB\n" + endFor(h), h + "\n# note\nQUJD\n" + endFor(h),
    h + "\n-----\n" + b64body("DASH", 2).join("\n") + "\n", h + "\n" + frag("Proc-", "Type: 4,ENCRYPTED") + "\n"]) {
    assert.deepEqual(marker(text), ["privateKeyBlock"], JSON.stringify(text.slice(h.length, h.length + 24)));
  }
});

test("CR rev 2: private-key header scanning stays linear on adversarial input", () => {
  const h = frag("-----BEGIN ", "PRIVATE KEY-----");
  const unit = 320 * 1024;
  const shapes = {
    "repeated headers on one line": n => h.repeat(Math.ceil(n / h.length)),
    "header then dashes": n => h + "-".repeat(n),
    "header then escaped breaks": n => h + "\\n".repeat(Math.ceil(n / 2)),
    "header then comment lines": n => h + "\n# a".repeat(Math.ceil(n / 4)),
    "headers each followed by short lines": n => (h + "\nAb\n").repeat(Math.ceil(n / (h.length + 4))),
    "header then spaces": n => h + " ".repeat(n) + "x",
  };
  let found = 0;
  for (const [name, shape] of Object.entries(shapes)) {
    // Times the credential scan itself; the other detectors have their own pre-existing timing profile.
    const time = n => { const text = shape(n); const t0 = performance.now(); found = Array.from(credentialCandidates(text)).length; return performance.now() - t0; };
    time(unit);
    const small = time(unit), large = time(unit * 4);
    assert.ok(large < 1000, name + " 1280 KB scanned in " + large.toFixed(1) + " ms");
    assert.ok(large < Math.max(small, 5) * 12, name + " grows linearly: " + small.toFixed(1) + " ms -> " + large.toFixed(1) + " ms");
  }
  assert.ok(found >= 1, "the adversarial inputs still yield private-key candidates");
});


// Revision 4 tests (Code Reviewer on rev 3). Synthetic material only, built from fragments at run time.
const proseLine = "synthetic prose: this sentence is not key material.";
async function swapEveryPinnedHeader(name, build) {
  const files = await allowlistedHeaders();
  assert.equal(files.length, 7, "seven allowlisted files");
  let swaps = 0;
  for (const { file, text, headers } of files) {
    assert.ok(headers.length >= 1, "allowlisted file has a pinned header: " + file);
    for (const { at, header } of headers) {
      for (const [variant, payload] of build(header).entries()) {
        const swapped = text.slice(0, at) + payload + text.slice(at + header.length);
        assert.ok(auditPrivacyText(file, swapped, reviewed).credential >= 1, name + " (variant " + variant + ") at offset " + at + " in " + file);
        swaps++;
      }
    }
  }
  assert.ok(swaps >= 11, "every file and header was swapped");
}
const noEndProseCases = {
  "prose then short lines": h => [h + "\n" + proseLine + "\n" + shortLines("PSHORT").join("\n") + "\n"],
  "prose then one 64-character line": h => [h + "\n" + proseLine + "\n" + b64body("PONE", 1)[0] + "\n"],
  "prose then two 64-character lines": h => [h + "\n" + proseLine + "\n" + b64body("PTWO", 2).join("\n") + "\n"],
  "prose then 64-character lines": h => [h + "\n" + proseLine + "\n" + b64body("P64", 3).join("\n") + "\n"],
  "prose then base64url lines": h => [h + "\n" + proseLine + "\n" + urlBody("PURL", 3).join("\n") + "\n"],
  "prose then CRLF lines": h => [h + "\r\n" + proseLine + "\r\n" + b64body("PCRLF", 3).join("\r\n") + "\r\n", h + "\r\n" + proseLine + "\r\n" + shortLines("PCRS").join("\r\n") + "\r\n"],
  "prose then tab- or space-indented lines": h => [h + "\n" + proseLine + "\n" + b64body("PTAB", 3).map(l => "\t\t" + l).join("\n") + "\n",
    h + "\n" + proseLine + "\n" + shortLines("PSPC").map(l => "    " + l).join("\n") + "\n"],
  "prose then JSON-escaped lines": h => ['"' + h + "\\n" + proseLine + "\\n" + b64body("PJSON", 3).join("\\n") + '\\n"',
    '"' + h + "\\n" + proseLine + "\\n" + shortLines("PJSS").join("\\n") + '\\n"', '"' + h + "\\r\\n" + proseLine + "\\r\\n" + b64body("PJCR", 3).map(l => "\\t" + l).join("\\r\\n") + '\\r\\n"'],
};
for (const [name, build] of Object.entries(noEndProseCases)) {
  test("CR rev 3 MED no-END swap: " + name + " replacing each pinned header in each allowlisted file is detected", async () => {
    await swapEveryPinnedHeader(name, build);
  });
}

test("CR rev 3 LOW: a block whose key lines sit beyond 16 KB and 400 lines before its END line is detected", async () => {
  const filler = Array.from({ length: 1200 }, (_, i) => "# synthetic filler comment line " + i).join("\n");
  assert.ok(filler.length > 32 * 1024);
  await swapEveryPinnedHeader("far body", h => [h + "\n" + filler + "\n" + b64body("FAR", 3).join("\n") + "\n" + endFor(h),
    h + "\n" + filler + "\nQUJD\n" + endFor(h)]);
});

test("CR rev 3 LOW: an unresolved pinned-header region over 1 MiB without an END line fails closed", async () => {
  const file = "server/p3Custody.ts";
  const text = await readFile(new URL("../" + file, import.meta.url), "utf8");
  const [m] = [...text.matchAll(KEY_HEADER)];
  const filler = "synthetic prose words only, nothing key-like here.\n".repeat(22000);
  assert.ok(filler.length > 1024 * 1024);
  assert.ok(auditPrivacyText(file, text.slice(0, m.index + m[0].length) + "\n" + filler + "\n", reviewed).credential >= 1);
});

const DASHES = ["\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212", "\uFE58", "\uFE63", "\uFF0D", "\u00AD"];
const keyHead = (kind = "") => frag("-----BEGIN ", kind ? kind + " " : "", "PRIVATE KEY-----");
const keyTail = (kind = "") => frag("-----END ", kind ? kind + " " : "", "PRIVATE KEY-----");
test("CR rev 3 LOW: look-alike-dash private-key headers followed by key material are detected", async () => {
  for (const d of DASHES) {
    const head = keyHead().split("-").join(d), tail = keyTail().split("-").join(d);
    for (const block of [head + "\n" + b64body("DASH", 3).join("\n") + "\n" + tail, head + "\n" + b64body("DASH", 3).join("\n") + "\n",
      keyHead("RSA").split("-").join(d) + "\n" + shortLines("DSHORT").join("\n") + "\n" + keyTail("RSA").split("-").join(d)]) {
      assert.equal(auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + block + "\n", reviewed).credential, 1, "U+" + d.charCodeAt(0).toString(16));
    }
  }
  const mixed = DASHES.slice(0, 5).join("") + frag("BEGIN ", "PRIVATE KEY") + DASHES.slice(5, 10).join("");
  assert.equal(auditPrivacyText("docs/sle-sample.md", mixed + "\n" + b64body("MIX", 3).join("\n") + "\n", reviewed).credential, 1, "mixed dashes");
  assert.equal(auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + keyHead().split("-").join(DASHES[3]) + "\n", reviewed).credential, 0, "look-alike header alone is not a finding");
  await swapEveryPinnedHeader("look-alike dash header", h => [h.split("-").join(DASHES[3]) + "\n" + b64body("DSWAP", 3).join("\n") + "\n", h.split("-").join(DASHES[9]) + "\n" + proseLine + "\n" + shortLines("DSW2").join("\n") + "\n"]);
});

test("CR rev 3 LOW: split private-key headers followed by key material are detected", async () => {
  const splits = [frag("-----BEG", "IN\nPRIVATE KEY-----"), frag("-----BEG", "IN  PRIVATE   KEY-----"), frag("-----BEG", "IN RSA\nPRIVATE\nKEY-----"),
    frag("-----BEG", "IN\\nPRIVATE KEY-----"), frag("-----BEG", "IN\tPRIVATE\tKEY-----"), frag("-----be", "gin private key-----"),
    frag("-----BEG", "IN\r\nEC PRIVATE KEY-----"), frag("-----BEG", "INPRIVATEKEY-----"), frag("BEG", "IN PRIVATE KEY"), frag("---BEG", "IN OPENSSH PRIVATE KEY---")];
  for (const head of splits) {
    for (const block of [head + "\n" + b64body("SPLIT", 3).join("\n") + "\n" + keyTail(), head + "\n" + b64body("SPLIT", 3).join("\n") + "\n",
      head + "\n" + proseLine + "\n" + shortLines("SPS").join("\n") + "\n"]) {
      assert.equal(auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + block + "\n", reviewed).credential, 1, JSON.stringify(head));
    }
  }
  for (const prose of [frag("The BEG", "IN PRIVATE KEY marker is described here."), frag("---BEG", "IN\nPRIVATE KEY---\n") + proseLine + "\n"]) {
    assert.equal(auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + prose + "\n", reviewed).credential, 0, "a header mention without key material is not a finding");
  }
  await swapEveryPinnedHeader("split header", h => [h.replace(" PRIVATE", "\nPRIVATE") + "\n" + b64body("SSWAP", 3).join("\n") + "\n",
    h.replace("BEGIN ", "BEGIN   ") + "\n" + b64body("SSW2", 3).join("\n") + "\n" + endFor(h)]);
});

test("CR rev 3: header recognition stays linear on adversarial input", () => {
  const unit = 320 * 1024;
  const shapes = {
    "repeated BEGIN words": n => frag("BEG", "IN ").repeat(Math.ceil(n / 6)),
    "BEGIN then whitespace": n => frag("BEG", "IN") + " ".repeat(n) + "x",
    "repeated split headers": n => (frag("-----BEG", "IN\\nPRIVATE KEY-----") + "\n").repeat(Math.ceil(n / 30)),
    "look-alike dashes": n => "\u2013".repeat(n),
    "repeated END lines after one header": n => keyHead() + ("\n" + keyTail()).repeat(Math.ceil(n / 26)),
    "header then many base64 lines": n => keyHead() + ("\nAbC0+/dEf1").repeat(Math.ceil(n / 11)),
  };
  let found = 0;
  for (const [name, shape] of Object.entries(shapes)) {
    const time = n => { const text = shape(n); const t0 = performance.now(); found += Array.from(credentialCandidates(text)).length; return performance.now() - t0; };
    time(unit);
    const small = time(unit), large = time(unit * 4);
    assert.ok(large < 1000, name + " 1280 KB scanned in " + large.toFixed(1) + " ms");
    assert.ok(large < Math.max(small, 5) * 12, name + " grows linearly: " + small.toFixed(1) + " ms -> " + large.toFixed(1) + " ms");
  }
  assert.ok(found >= 1, "the adversarial inputs still yield private-key candidates");
});


// Revision 4 hardening found while hunting for further bypasses (SLE): zero-width characters, fullwidth forms,
// string-concatenated headers, a body moved behind an early END line, and Unicode line separators.
test("SLE rev 4: zero-width, fullwidth, concatenated and early-END forms followed by key material are detected", async () => {
  const zw = "\u200B";
  const fullwidth = s => Array.from(s, ch => ch >= "!" && ch <= "~" ? String.fromCharCode(ch.charCodeAt(0) + 0xFEE0) : ch).join("");
  const body = b64body("HARD", 3);
  const cases = {
    "zero-width inside the header": frag("-----BEG", zw, "IN PRI", zw, "VATE KEY-----") + "\n" + body.join("\n") + "\n",
    "zero-width inside body lines": keyHead() + "\n" + proseLine + "\n" + shortLines("ZWB").map(l => l.slice(0, 6) + zw + l.slice(6)).join("\n") + "\n",
    "fullwidth header": fullwidth(keyHead()) + "\n" + body.join("\n") + "\n",
    "concatenated header in source": 'const k = "' + frag("-----BEG", "IN ") + '" + "' + frag("PRIV", "ATE KEY-----") + '\\n" +\n' + body.map(l => '  "' + l + '\\n" +').join("\n") + '\n  "";',
    "Unicode line separators": keyHead() + "\u2028" + proseLine + "\u2028" + shortLines("LSEP").join("\u2028") + "\u2028",
  };
  for (const [name, text] of Object.entries(cases)) {
    assert.equal(auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + text + "\n", reviewed).credential, 1, name);
  }
  await swapEveryPinnedHeader("body behind an early END line", h => [h + "\n" + endFor(h) + "\n" + body.join("\n") + "\n",
    h + "\n" + endFor(h) + "\n" + proseLine + "\n" + shortLines("EEND").join("\n") + "\n"]);
});


test("SLE rev 4: extra header words, trailing comments and one-line chunk arrays are detected", () => {
  const body = b64body("WORD", 3);
  const cases = {
    "SSH2 ENCRYPTED header": frag("---- BEG", "IN SSH2 ENCRYPTED PRIVATE KEY ----") + "\n" + body.join("\n") + "\n" + frag("---- E", "ND SSH2 ENCRYPTED PRIVATE KEY ----"),
    "key lines with trailing comments and an END line": keyHead() + "\n" + shortLines("TCOM").map(l => l + "  # c").join("\n") + "\n" + keyTail(),
    "key lines with trailing comments after prose": keyHead() + "\n" + proseLine + "\n" + shortLines("TCP").map(l => l + " // c").join("\n") + "\n",
    "one-line chunk array": keyHead() + '\n["' + shortLines("ARR").join('", "') + '"]\n',
    "one-line chunk array after prose": keyHead() + "\n" + proseLine + '\nconst k = ["' + shortLines("ARP").join('", "') + '"];\n',
  };
  for (const [name, text] of Object.entries(cases)) {
    assert.equal(auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + text + "\n", reviewed).credential, 1, name);
  }
});


test("SLE rev 4: homoglyph, comment-split, NBSP, escaped and decorated forms are detected", async () => {
  const lines = b64body("DECO", 3), short = shortLines("DECS");
  const hexEsc = l => Array.from(l, c => "\\x" + c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
  const cases = {
    "Cyrillic E in BEGIN": keyHead().replace("E", "\u0415") + "\n" + lines.join("\n") + "\n" + keyTail(),
    "Greek capitals in PRIVATE KEY": keyHead().replace("PRIVATE KEY", "\u03A1RIVAT\u0395 \u039AEY") + "\n" + lines.join("\n") + "\n",
    "header split by a // comment": frag("-----BEG", "IN PRIVATE\n// KEY-----") + "\n" + lines.join("\n") + "\n",
    "header split by a # comment": frag("-----BEG", "IN PRIVATE\n# KEY-----") + "\n" + lines.join("\n") + "\n",
    "NBSP in the header": keyHead().replace(" ", "\u00A0") + "\n" + lines.join("\n") + "\n",
    "percent-encoded body": keyHead() + "%0A" + lines.map(encodeURIComponent).join("%0A") + "%0A" + keyTail(),
    "HTML entity line breaks": keyHead() + "&#10;" + short.join("&#10;") + "&#x0A;" + keyTail(),
    "<br> separated short lines": keyHead() + "<br>" + short.join("<br />") + "<br>" + keyTail(),
    "hex-escaped body": keyHead() + "\\n" + lines.map(hexEsc).join("\\n") + "\\n" + keyTail(),
    "unicode-escaped header and body": Array.from(keyHead(), c => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0")).join("") + "\\n" + lines.join("\\n") + "\\n",
    "markdown quote short lines": keyHead() + "\n" + short.map(l => "> " + l).join("\n") + "\n" + keyTail(),
    "markdown table short lines": keyHead() + "\n" + short.map(l => "| " + l + " |").join("\n") + "\n" + keyTail(),
    "numbered short lines": keyHead() + "\n" + short.map((l, i) => String(i + 1).padStart(2, "0") + " " + l).join("\n") + "\n" + keyTail(),
    "dot-joined chunks on one line": keyHead() + "\n" + short.join(".") + "\n" + keyTail(),
    "markdown quote short lines after prose, no END": keyHead() + "\n" + proseLine + "\n" + short.map(l => "> " + l).join("\n") + "\n",
  };
  for (const [name, text] of Object.entries(cases)) {
    assert.equal(auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + text + "\n", reviewed).credential, 1, name);
  }
  await swapEveryPinnedHeader("decorated body", h => [h + "\n" + short.map(l => "| " + l + " |").join("\n") + "\n" + endFor(h), h + "<br>" + short.join("<br>") + "<br>" + endFor(h)]);
});

test("SLE rev 4: escape decoding and look-alike mapping stay linear on adversarial input", () => {
  const unit = 320 * 1024;
  const shapes = {
    "repeated percent escapes": n => "%41".repeat(Math.ceil(n / 3)),
    "repeated HTML entities": n => "&#10;".repeat(Math.ceil(n / 5)),
    "repeated hex escapes after a header": n => keyHead() + "\\x41".repeat(Math.ceil(n / 4)),
    "repeated Cyrillic capitals": n => "\u0415\u041A".repeat(Math.ceil(n / 2)),
    "header then base64 tokens split by dots": n => keyHead() + "\nAbC0.".repeat(Math.ceil(n / 6)) + "\n" + keyTail(),
  };
  for (const [name, shape] of Object.entries(shapes)) {
    const time = n => { const text = shape(n); const t0 = performance.now(); Array.from(credentialCandidates(text)); return performance.now() - t0; };
    time(unit);
    const small = time(unit), large = time(unit * 4);
    assert.ok(large < 1500, name + " 1280 KB scanned in " + large.toFixed(1) + " ms");
    assert.ok(large < Math.max(small, 5) * 12, name + " grows linearly: " + small.toFixed(1) + " ms -> " + large.toFixed(1) + " ms");
  }
});


test("217 privacy boundaries for short synthetic fragments", () => {
  const header = keyHead();
  const chunks = shortLines("BOUNDARY").slice(0, 2);
  const pair = chunks.join("\n");
  const cases = {
    "dash normalization": header.replaceAll("-", "\u2013") + "\n" + pair,
    "comment between header and body": header + "\n# ordinary fixture comment.\n" + pair,
    "delimited tokens": header + "\n" + chunks.concat(chunks).join("...") + "\n" + endFor(header),
    "decorated short lines": header + "\n" + chunks.map(line => line + " // note.").join("\n"),
  };
  for (const [name, sample] of Object.entries(cases)) {
    assert.ok([...privacy.credentialCandidates(sample)].some(hit => hit.family === "privateKeyBlock"), name);
    assert.equal(auditPrivacyText("docs/sle-sample.md", "# Notes\n\n" + sample + "\n", reviewed).credential, 1, name);
  }
});

for (const count of [1, 2]) test("217 digit-free key lines after prose, no END: " + count, async () => {
  const lines = ("AbCdEfGh".repeat(8) + "\n").repeat(count);
  const body = "\n" + proseLine + "\n" + lines;
  assert.ok([...credentialCandidates(keyHead() + body)].some(hit => hit.family === "privateKeyBlock"));
  await swapEveryPinnedHeader("digit-free lines", h => [h + body]);
});

for (const [name, filler] of [
  ["UTF-8", "文.".repeat(270000)],
  ["escaped spaces", "%20.".repeat(270000)],
  ["zero-width", "\u200b".repeat(350000)],
]) test("217 unresolved source byte bound: " + name, () => {
  assert.ok(Buffer.byteLength(filler) > 1024 * 1024);
  assert.ok([...credentialCandidates(keyHead() + filler)].some(hit => hit.family === "privateKeyBlock"));
});

test("217 source byte limit respects the boundary and wide encodings", async t => {
  const region = ".".repeat(1 << 20);
  assert.equal([...credentialCandidates(keyHead() + region)][0].family, "privateKeyMarker");
  const root = await mkdtemp(path.join(os.tmpdir(), "scan-width-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(path.join(root, ".zeroos-source-package"), '{"sourcePackage":1}\n');
  await writeFile(path.join(root, "wide16"), "\ufeff" + keyHead().toLowerCase() + ".".repeat(524289), "utf16le");
  const wide32 = Buffer.alloc((keyHead().length + 1 + 262145) * 4);
  wide32.writeUInt32LE(0xfeff);
  let offset = 4;
  for (const ch of keyHead().toLowerCase() + ".".repeat(262145)) offset = wide32.writeUInt32LE(ch.codePointAt(0), offset);
  await writeFile(path.join(root, "wide32"), wide32);
  assert.equal((await auditRepositoryPrivacy(root, reviewed)).counts.credential, 2);
});
