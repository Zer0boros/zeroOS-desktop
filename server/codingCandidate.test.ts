import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, mock } from "node:test";
import { createHash } from "node:crypto";

let unsupportedModePath: string | undefined;
let duringStat: ((file: string) => Promise<void>) | undefined;
mock.module("node:fs/promises", { namedExports: { access: fs.access, realpath: fs.realpath, stat: fs.stat }, defaultExport: { ...fs, lstat: async (file: string) => {
  await duringStat?.(file);
  const stat = await fs.lstat(file);
  if (file === unsupportedModePath) stat.mode |= 0o4000;
  return stat;
} } });
const { captureCodingCandidate: capture, inspectCodingCandidate: inspect, confirmCodingCandidate: confirm, materializeCodingBase: materialize, readCodingWebsiteSnapshot, CANDIDATE_LIMITS } = await import("./codingCandidate.js");
const exec = promisify(execFile);
const allowed = (name: string) => name.startsWith("src/");
async function fixture(run: (root: string, base: string, git:(args:string[])=>Promise<{stdout:string}>) => Promise<void>) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "candidate-unit-")));
  const git = (args: string[]) => exec("/usr/bin/git", ["-C", root,
    "-c", "user.name=zeroOS validation fixture", "-c", "user.email=validation@zeroos.invalid", ...args]);
  try {
    await fs.mkdir(path.join(root, "src"));
    await fs.writeFile(path.join(root, "src/edit.txt"), "original\n");
    await fs.writeFile(path.join(root, "src/delete.txt"), "to delete\n");
    await fs.writeFile(path.join(root, ".gitignore"), "src/ignored.txt\n");
    await git(["init", "-b", "main"]); await git(["add", "."]); await git(["commit", "-m", "fixture"]);
    const base = (await git(["rev-parse", "HEAD"])).stdout.trim();
    await run(root, base, git);
  } finally { duringStat = undefined; unsupportedModePath = undefined; await fs.rm(root, { recursive: true, force: true }); }
}

test("website inventory overlays verified changes on immutable assets within only the entry folder", () => fixture(async (root, _base, git) => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
  await fs.mkdir(path.join(root, "app/media"), {recursive:true});
  await fs.writeFile(path.join(root, "app/media/tile.png"), png);
  await fs.writeFile(path.join(root, "app/retired.css"), "body { color: red }");
  await fs.writeFile(path.join(root, "app/notes.txt"), "not an asset");
  await fs.writeFile(path.join(root, "src/above.js"), "outside output");
  await git(["add","."]); await git(["commit","-m","website base"]);
  const base=(await git(["rev-parse","HEAD"])).stdout.trim();
  await fs.unlink(path.join(root,"app/retired.css"));
  await fs.writeFile(path.join(root,"app/index.html"),'<title>Test</title><img src="media/tile.png">');
  await fs.writeFile(path.join(root,"app/new.css"),"body { color: teal }");
  const candidate=await capture(root,base);
  await fs.writeFile(path.join(root,"app/media/tile.png"),"changed working copy");
  const copy=await readCodingWebsiteSnapshot(root,base,candidate,"app/index.html",()=>true,async()=>{});
  assert.deepEqual(copy.files.map(file=>file.path),["index.html","media/tile.png","new.css"]);
  assert.deepEqual(copy.files[1].bytes,png);
  assert.equal(copy.files[1].sha256,createHash("sha256").update(png).digest("hex"));
}));

test("website inventory rejects a committed output symlink", () => fixture(async (root, _base, git) => {
  await fs.mkdir(path.join(root,"app"));
  await fs.symlink("../src/edit.txt",path.join(root,"app/image.png"));
  await git(["add","."]); await git(["commit","-m","website symlink"]);
  const base=(await git(["rev-parse","HEAD"])).stdout.trim();
  const candidate={fingerprint:"",review:"",entries:[{path:"app/index.html",before:null,after:{mode:"100644" as const,text:"<p>Hello</p>"}}]};
  await assert.rejects(readCodingWebsiteSnapshot(root,base,candidate,"app/index.html",()=>true,async()=>{}),/symlink/);
}));

test("website inventory rejects over-limit and ambiguous asset sets", () => fixture(async (root, base) => {
  const entry=(name:string)=>({path:"app/"+name,before:null,after:{mode:"100644" as const,text:"<p>Hello</p>"}});
  const withFiles=(entries:ReturnType<typeof entry>[])=>({fingerprint:"",review:"",entries:[entry("index.html"),...entries]});
  const read=(entries:ReturnType<typeof entry>[])=>readCodingWebsiteSnapshot(root,base,withFiles(entries),"app/index.html",()=>true,async()=>{});
  await assert.rejects(read(Array.from({length:64},(_,index)=>entry(index+".js"))),/too many assets/);
  await assert.rejects(read([entry("style/A.css"),entry("Style/B.css")]),/conflicting file paths/);
  await assert.rejects(read([entry("../above.css")]),/unsupported file path/);
  const quotedKey='{"api_key":"synthetic-dummy-value"}';
  await assert.rejects(read([{...entry("config.json"),after:{mode:"100644",text:quotedKey}}]),/content is unavailable/);
}));

test("legacy root entry copies only the verified HTML rather than treating the repository as site output", () => fixture(async (root, base) => {
  await fs.writeFile(path.join(root,"index.html"),"<title>Legacy</title>");
  await fs.writeFile(path.join(root,"src/private-config.json"),'{"service":"test"}');
  const candidate=await capture(root,base);
  const snapshot=await readCodingWebsiteSnapshot(root,base,candidate,"index.html",()=>true,async()=>{});
  assert.deepEqual(snapshot.files.map(file=>file.path),["index.html"]);
}));

test("new-only and ignored additions are scanned and rendered from the same frozen capture", () => fixture(async (root, base) => {
  await fs.writeFile(path.join(root, "src/new.txt"), "new full text\nlast line");
  await fs.writeFile(path.join(root, "src/ignored.txt"), "ignored, still candidate\n");
  const candidate = await capture(root, base);
  const inspectedPaths: string[] = [];
  const result = inspect(candidate, name => { inspectedPaths.push(name); return allowed(name); });
  assert.equal(result.candidate, candidate);
  assert.ok(Object.isFrozen(candidate) && Object.isFrozen(candidate.entries) && Object.isFrozen(candidate.entries[0].after));
  assert.deepEqual(inspectedPaths, candidate.entries.map(entry => entry.path));
  assert.equal(result.secretFree, true);
  for (const entry of candidate.entries) {
    assert.equal(entry.before, null);
    for (const line of entry.after!.text.trimEnd().split("\n")) assert.ok(result.candidate.review.includes(`+${line}\n`));
  }
  assert.match(candidate.review, /No newline at end of file/);
  await confirm(root, base, candidate);
}));

test("synthetic secret in untracked file cannot receive passing scan", () => fixture(async (root, base) => {
  const marker = "AKIA" + "B".repeat(16);
  await fs.writeFile(path.join(root, "src/new.txt"), marker);
  const candidate = await capture(root, base);
  assert.equal(inspect(candidate, allowed).secretFree, false);
  assert.ok(candidate.review.includes(marker));
}));

test("mixed staged addition, unstaged edit and deletion preserve complete before/after bytes", () => fixture(async (root, base) => {
  await fs.writeFile(path.join(root, "src/new.txt"), "added\n");
  await exec("/usr/bin/git", ["-C", root, "add", "src/new.txt"]);
  await fs.writeFile(path.join(root, "src/edit.txt"), "changed\n");
  await fs.unlink(path.join(root, "src/delete.txt"));
  const candidate = await capture(root, base);
  assert.deepEqual(candidate.entries.map(entry => entry.path), ["src/delete.txt", "src/edit.txt", "src/new.txt"]);
  assert.equal(candidate.entries[0].after, null);
  assert.equal(candidate.entries[1].before?.text, "original\n");
  assert.equal(candidate.entries[1].after?.text, "changed\n");
  assert.match(candidate.review, /-to delete\n/);
  assert.match(candidate.review, /\+added\n/);
}));

test("rename retains both paths and executable mode changes are visible", () => fixture(async (root, base) => {
  await fs.rename(path.join(root, "src/edit.txt"), path.join(root, "src/renamed.txt"));
  await fs.chmod(path.join(root, "src/delete.txt"), 0o755);
  const candidate = await capture(root, base);
  assert.deepEqual(candidate.entries.map(entry => entry.path), ["src/delete.txt", "src/edit.txt", "src/renamed.txt"]);
  assert.match(candidate.review, /old mode 100644\nnew mode 100755/);
  assert.equal(candidate.entries[1].before?.text, candidate.entries[2].after?.text);
  assert.equal(candidate.entries[1].after, null);
  assert.equal(candidate.entries[2].before, null);
}));

test("paths outside approved roots fail even when Git ignores the new file", () => fixture(async (root, base) => {
  await fs.writeFile(path.join(root, "outside.txt"), "safe text");
  const candidate = await capture(root, base);
  assert.throws(() => inspect(candidate, allowed), /unapproved/);
}));

test("symlink and special modes fail closed without reading a target", () => fixture(async (root, base) => {
  await fs.symlink("/nonexistent-synthetic-outside-target", path.join(root, "src/link"));
  await assert.rejects(capture(root, base), /symlink/);
  await fs.unlink(path.join(root, "src/link"));
  // Simulate a special mode explicitly: some disposable mounts strip setuid bits.
  unsupportedModePath = path.join(root, "src/edit.txt");
  await assert.rejects(capture(root, base), /unsupported file mode/);
}));

test("submodule/index conflict is not normal text candidate", () => fixture(async (root, base) => {
  await exec("/usr/bin/git", ["-C", root, "update-index", "--add", "--cacheinfo", `160000,${base},src/submodule`]);
  await assert.rejects(capture(root, base), /submodule/);
}));

test("binary, invalid UTF8, per-file and total review oversize fail without truncation", () => fixture(async (root, base) => {
  const file = path.join(root, "src/new.txt");
  for (const bytes of [Buffer.from([0, 1]), Buffer.from([0xff]), Buffer.alloc(CANDIDATE_LIMITS.textFileBytes + 1, 97)]) {
    await fs.writeFile(file, bytes);
    await assert.rejects(capture(root, base), /binary|scan limit/);
  }
  await fs.writeFile(file, "a".repeat(140_000));
  await fs.writeFile(path.join(root, "src/other.txt"), "b".repeat(140_000));
  await assert.rejects(capture(root, base), /review exceeds/);
}));

test("empty candidate is not review-ready", () => fixture(async (root, base) => {
  const candidate = await capture(root, base);
  assert.equal(candidate.review, "");
  assert.throws(() => inspect(candidate, allowed), /no candidate changes/);
}));

for (const change of ["inventory", "content", "index"] as const) {
  test(`${change} change during capture fails rather than mixing states`, () => fixture(async (root, base) => {
    await fs.writeFile(path.join(root, "src/new.txt"), "first\n");
    let rootStats = 0;
    duringStat = async file => {
      if (file !== root || ++rootStats !== 2) return;
      duringStat = undefined;
      if (change === "inventory") await fs.writeFile(path.join(root, "src/late.txt"), "late\n");
      if (change === "content") await fs.writeFile(path.join(root, "src/new.txt"), "second\n");
      if (change === "index") await exec("/usr/bin/git", ["-C", root, "add", "src/new.txt"]);
    };
    await assert.rejects(capture(root, base), /changed/);
  }));
}

test("post-validation content changes cannot reach review-ready", () => fixture(async (root, base) => {
  await fs.writeFile(path.join(root, "src/new.txt"), "first\n");
  const candidate = await capture(root, base);
  await fs.writeFile(path.join(root, "src/new.txt"), "second\n");
  await assert.rejects(confirm(root, base, candidate), /changed after validation/);
  assert.ok(candidate.review.includes("+first\n"));
  assert.ok(!candidate.review.includes("second"));
}));

test("divergent staged intermediate bytes cannot be silently omitted", () => fixture(async (root, base) => {
  await fs.writeFile(path.join(root, "src/edit.txt"), "staged intermediate\n");
  await exec("/usr/bin/git", ["-C", root, "add", "src/edit.txt"]);
  await fs.writeFile(path.join(root, "src/edit.txt"), "different final\n");
  await assert.rejects(capture(root, base), /different unreviewed image/);
}));

test("materialization checkpoint cancellation retains its issued file and admits no next file batch", () => fixture(async (root, base) => {
  // Represent the existing owned --no-checkout workspace with an empty index.
  // Git objects/commit are real and the primary fixture's historical blobs remain.
  await fs.rm(path.join(root, "src"), { recursive: true });
  await fs.unlink(path.join(root, ".gitignore"));
  await exec("/usr/bin/git", ["-C", root, "read-tree", "--empty"]);
  const indexBefore = await fs.readFile(path.join(root, ".git/index"));
  const cancellation = new Error("synthetic Runtime fence before next materialization effect");
  let fenced = false;
  await assert.rejects(materialize(root, base, base, async () => {
    // Git tree order puts this root file before src/delete.txt and src/edit.txt.
    // Fence immediately after its write has been issued; never undo that write.
    try {
      if (await fs.readFile(path.join(root, ".gitignore"), "utf8") === "src/ignored.txt\n") {
        fenced = true; throw cancellation;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }), error => error === cancellation);
  assert.equal(fenced, true);
  assert.equal(await fs.readFile(path.join(root, ".gitignore"), "utf8"), "src/ignored.txt\n");
  await assert.rejects(fs.stat(path.join(root, "src")), /ENOENT/);
  assert.deepEqual((await fs.readdir(root)).sort(), [".git", ".gitignore"]);
  assert.deepEqual(await fs.readFile(path.join(root, ".git/index")), indexBefore);
}));

test("materialization refused at its initial checkpoint creates no file or index effects", () => fixture(async (root, base) => {
  await fs.rm(path.join(root, "src"), { recursive: true }); await fs.unlink(path.join(root, ".gitignore"));
  await exec("/usr/bin/git", ["-C", root, "read-tree", "--empty"]);
  const indexBefore = await fs.readFile(path.join(root, ".git/index"));
  const cancellation = new Error("synthetic cancelled before materialization");
  await assert.rejects(materialize(root, base, base, async () => { throw cancellation; }), error => error === cancellation);
  assert.deepEqual(await fs.readdir(root), [".git"]);
  assert.deepEqual(await fs.readFile(path.join(root, ".git/index")), indexBefore);
}));
