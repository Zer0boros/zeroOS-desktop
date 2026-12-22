import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createProjectsService } from "./projects.js";

test("projects survive a service reload in the data root", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-projects-test-"));
  try {
    const service = createProjectsService(async () => root);
    const created = await service.create({ name: "A real project", note: "Kept on disk." });
    assert.match(created.id, /^p_[a-f0-9]+$/);
    await service.flush();

    const restarted = createProjectsService(async () => root);
    const listed = await restarted.list();
    assert.equal(listed.exists, true);
    assert.equal(listed.projects.length, 1);
    assert.deepEqual(listed.projects[0], created);
    assert.match(listed.path, /projects[\\/]index\.json$/);

    const renamed = await restarted.update(created.id, { name: "Renamed project" });
    assert.equal(renamed.name, "Renamed project");
    assert.equal((await restarted.list()).projects[0]?.name, "Renamed project");
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("projects service rejects invalid records and symlinked storage", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-projects-link-test-"));
  try {
    const service = createProjectsService(async () => root);
    await assert.rejects(service.create({ name: "" }), /name/);
    await assert.rejects(service.create({ name: "Project", chats: -1 }), /chats/);

    await fs.rm(path.join(root, "projects"), { recursive: true, force: true });
    await fs.mkdir(path.join(root, "outside"));
    await fs.symlink(path.join(root, "outside"), path.join(root, "projects"));
    await assert.rejects(createProjectsService(async () => root).list(), /symbolic link/);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test("Projects Service exposes no immediate hard-delete operation", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "zeroos-projects-delete-test-"));
  try {
    const service = createProjectsService(async () => root);
    const first = await service.create({ name: "Recoverable project" });
    assert.equal((service as unknown as { remove?: unknown }).remove, undefined);
    assert.deepEqual((await service.list()).projects.map((project) => project.id), [first.id]);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
