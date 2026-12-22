import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import * as dataRoot from "./dataRoot.js";

async function fixture() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-data-root-move-")));
  const source = path.join(root, "source");
  const destination = path.join(root, "destination");
  const created = await dataRoot.create(source);
  assert.equal(created.ok, true);
  await fs.writeFile(path.join(source, "conversations", "turn.json"), "{\"ok\":true}\n", "utf8");
  return { root, source, destination };
}

test("data-root move requires the Supervisor OFF state", async () => {
  const paths = await fixture();
  try {
    const result = await dataRoot.move(paths.source, paths.destination, {
      lifecycle: "ready",
      configuredRoot: paths.source,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "MOVE_LIFECYCLE_UNSAFE");
    assert.equal((await fs.stat(paths.source)).isDirectory(), true);
    assert.equal(await fs.stat(paths.destination).then(() => true, () => false), false);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("data-root move copies, validates, switches config, and retains the old root", async () => {
  const paths = await fixture();
  let switchedTo = "";
  try {
    const result = await dataRoot.move(paths.source, paths.destination, {
      lifecycle: "off",
      configuredRoot: paths.source,
      configWriter: async (next) => {
        switchedTo = next;
        assert.equal((await fs.stat(paths.source)).isDirectory(), true);
        assert.equal((await fs.stat(path.join(paths.destination, "conversations", "turn.json"))).isFile(), true);
      },
    });
    assert.equal(result.ok, true);
    assert.equal(switchedTo, paths.destination);
    assert.equal(await fs.stat(paths.source).then(() => true, () => false), true);
    assert.equal((await fs.stat(path.join(paths.destination, "conversations", "turn.json"))).isFile(), true);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("data-root move rejects a source that is not the configured root", async () => {
  const paths = await fixture();
  try {
    const result = await dataRoot.move(paths.source, paths.destination, {
      lifecycle: "off",
      configuredRoot: path.join(paths.root, "another-root"),
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "MOVE_SOURCE_NOT_CONFIGURED");
    assert.equal((await fs.stat(paths.source)).isDirectory(), true);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("data-root move rejects nested source and destination paths before copying", async () => {
  const paths = await fixture();
  const nested = path.join(paths.source, "nested-destination");
  try {
    const result = await dataRoot.move(paths.source, nested, {
      lifecycle: "off",
      configuredRoot: paths.source,
      copySource: async () => { throw new Error("copy should not run"); },
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, "MOVE_PATH_NESTED");
    assert.equal((await fs.stat(paths.source)).isDirectory(), true);
    assert.equal(await fs.stat(nested).then(() => true, () => false), false);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("data-root move leaves source authoritative when destination is unsafe or config switching fails", async () => {
  const paths = await fixture();
  const occupied = path.join(paths.root, "occupied");
  try {
    await fs.mkdir(occupied, { recursive: true });
    await fs.writeFile(path.join(occupied, "keep.txt"), "keep\n", "utf8");
    const unsafe = await dataRoot.move(paths.source, occupied, { lifecycle: "off", configuredRoot: paths.source });
    assert.equal(unsafe.ok, false);
    if (!unsafe.ok) assert.equal(unsafe.error.code, "MOVE_DEST_NOT_EMPTY");
    assert.equal((await fs.stat(path.join(paths.source, "conversations", "turn.json"))).isFile(), true);

    const failed = await dataRoot.move(paths.source, paths.destination, {
      lifecycle: "off",
      configuredRoot: paths.source,
      configWriter: async () => { throw new Error("config fixture failure"); },
    });
    assert.equal(failed.ok, false);
    if (!failed.ok) assert.equal(failed.error.code, "MOVE_CONFIG_FAILED");
    assert.equal((await fs.stat(path.join(paths.source, "conversations", "turn.json"))).isFile(), true);
    assert.equal(await fs.stat(paths.destination).then(() => true, () => false), true);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("copy and destination-validation failures never remove the source", async () => {
  const paths = await fixture();
  const validationDestination = path.join(paths.root, "validation-destination");
  try {
    const copyFailed = await dataRoot.move(paths.source, paths.destination, {
      lifecycle: "off",
      configuredRoot: paths.source,
      copySource: async () => { throw new Error("copy fixture failure"); },
    });
    assert.equal(copyFailed.ok, false);
    if (!copyFailed.ok) assert.equal(copyFailed.error.code, "MOVE_COPY_FAILED");
    assert.equal((await fs.stat(path.join(paths.source, "conversations", "turn.json"))).isFile(), true);

    const validationFailed = await dataRoot.move(paths.source, validationDestination, {
      lifecycle: "off",
      configuredRoot: paths.source,
      copySource: async () => undefined,
    });
    assert.equal(validationFailed.ok, false);
    if (!validationFailed.ok) assert.equal(validationFailed.error.code, "MOVE_COPY_FAILED");
    assert.equal((await fs.stat(path.join(paths.source, "conversations", "turn.json"))).isFile(), true);
    const partial = await dataRoot.status(validationDestination);
    assert.equal(partial.ok, true);
    if (partial.ok) assert.equal(partial.data.relocationState, "incomplete");
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("an incomplete relocation remains blocked while a validated unpublished copy can be adopted", async () => {
  const paths = await fixture();
  const validated = path.join(paths.root, "validated-destination");
  try {
    await fs.writeFile(path.join(paths.source, "memory", "memories.json"), '{"schemaVersion":1,"memories":[],"savedAt":1}\n');
    const failed = await dataRoot.move(paths.source, paths.destination, {
      lifecycle: "off",
      configuredRoot: paths.source,
      copySource: async (source, destination) => {
        await fs.cp(source, destination, { recursive: true });
        await fs.unlink(path.join(destination, "memory", "memories.json"));
      },
    });
    assert.equal(failed.ok, false);
    const state = await dataRoot.status(paths.destination);
    assert.equal(state.ok, true);
    if (state.ok) assert.equal(state.data.relocationState, "incomplete");
    for (const action of [dataRoot.adopt, dataRoot.repair]) {
      const blocked = await action(paths.destination);
      assert.equal(blocked.ok, false);
      if (!blocked.ok) assert.equal(blocked.error.code, "RELOCATION_INCOMPLETE");
    }

    const unpublished = await dataRoot.move(paths.source, validated, {
      lifecycle: "off",
      configuredRoot: paths.source,
      configWriter: async () => { throw new Error("synthetic publication failure"); },
    });
    assert.equal(unpublished.ok, false);
    const complete = await dataRoot.status(validated);
    assert.equal(complete.ok, true);
    if (complete.ok) assert.equal(complete.data.relocationState, undefined);
    assert.equal((await dataRoot.adopt(validated)).ok, true);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("post-publication reporting failure keeps the new authority and both copies", async () => {
  const paths = await fixture();
  let switchedTo = "";
  try {
    const result = await dataRoot.move(paths.source, paths.destination, {
      lifecycle: "off",
      configuredRoot: paths.source,
      configWriter: async (next) => { switchedTo = next; },
      reportDestination: async () => { throw new Error("synthetic reporting failure"); },
    });
    assert.equal(result.ok, true);
    if (result.ok) assert.match(result.data.relocation?.warning ?? "", /reporting failure/);
    assert.equal(switchedTo, paths.destination);
    assert.equal((await fs.stat(path.join(paths.source, "conversations", "turn.json"))).isFile(), true);
    assert.equal((await fs.stat(path.join(paths.destination, "conversations", "turn.json"))).isFile(), true);
  } finally {
    await fs.rm(paths.root, { recursive: true, force: true });
  }
});

test("concurrent data-root moves are rejected while the first move is in progress", async () => {
  const first = await fixture();
  const secondDestination = path.join(first.root, "second-destination");
  let releaseConfig!: () => void;
  let configStarted = false;
  const waiting = new Promise<void>((resolve) => { releaseConfig = resolve; });
  try {
    const firstMove = dataRoot.move(first.source, first.destination, {
      lifecycle: "off",
      configuredRoot: first.source,
      configWriter: async () => {
        configStarted = true;
        await waiting;
      },
    });
    while (!configStarted) await new Promise((resolve) => setImmediate(resolve));
    const conflict = await dataRoot.move(first.source, secondDestination, { lifecycle: "off", configuredRoot: first.source });
    assert.equal(conflict.ok, false);
    if (!conflict.ok) assert.equal(conflict.error.code, "MOVE_CONFLICT");
    releaseConfig();
    const completed = await firstMove;
    assert.equal(completed.ok, true);
  } finally {
    await fs.rm(first.root, { recursive: true, force: true });
  }
});
