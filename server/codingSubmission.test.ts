import assert from "node:assert/strict";
import test from "node:test";
import { groupCodingTasks, projectDraftFromInspection, selectCodingProject, selectStableCodingTaskId, type CodingProject, type CodingTask } from "../src/lib/zeroos/codingApi.ts";

const project = (id: string): CodingProject => ({
  id,
  name: id,
  path: `/tmp/${id}`,
  realPath: `/tmp/${id}`,
  allowedRoots: ["src"],
  registeredAt: 1,
  baseBranch: "main",
});

test("Coding chat dispatch selects only an explicitly linked approved project", () => {
  const linked = project("linked");
  const other = project("other");
  assert.equal(selectCodingProject([linked, other], "linked")?.id, "linked");
  assert.equal(selectCodingProject([linked]), null);
  assert.equal(selectCodingProject([linked, other]), null);
  assert.equal(selectCodingProject([], "linked"), null);
});

const task = (id: string, status: "review_ready" | "merged" | "discarded" = "review_ready") => ({ id, status });

test("Coding candidate selection follows stable task IDs across refreshes and status changes", () => {
  assert.equal(selectStableCodingTaskId([task("first"), task("second")], null), "first");
  assert.equal(selectStableCodingTaskId([task("first"), task("second")], "second"), "second");
  assert.equal(selectStableCodingTaskId([task("second"), task("first")], "second"), "second");
  assert.equal(selectStableCodingTaskId([task("first"), task("second", "merged")], "second"), "second");
  assert.equal(selectStableCodingTaskId([task("first"), task("second", "discarded")], "second"), "second");
  assert.equal(selectStableCodingTaskId([task("first")], "second"), "first");
  assert.equal(selectStableCodingTaskId([], "second"), null);
});

test("a validated picker result replaces stale approval-form values without approving", () => {
  const draft = projectDraftFromInspection({
    path: "/private/tmp/MyProject",
    realPath: "/private/tmp/MyProject",
    name: "MyProject",
    baseBranch: "main",
    suggestedRoots: ["src"],
  });
  assert.deepEqual(draft, { name: "MyProject", path: "/private/tmp/MyProject", allowedRoots: "src" });
});

const fullTask = (id: string, status: CodingTask["status"]): CodingTask => ({
  id,
  projectId: "project",
  prompt: id,
  targetPaths: [],
  status,
  createdAt: 1,
  updatedAt: 1,
  evidence: [],
});

test("Coding work is grouped into running, needs review, and history without dropping candidates", () => {
  const groups = groupCodingTasks([
    fullTask("queued", "queued"),
    fullTask("ready", "review_ready"),
    fullTask("approved", "approved"),
    fullTask("merged", "merged"),
    fullTask("discarded", "discarded"),
  ]);
  assert.deepEqual(groups.running.map((item) => item.id), ["queued"]);
  assert.deepEqual(groups.needsReview.map((item) => item.id), ["ready", "approved"]);
  assert.deepEqual(groups.history.map((item) => item.id), ["merged", "discarded"]);
});

test("multi-root onboarding never guesses a repository-wide scope", () => {
  const draft = projectDraftFromInspection({
    path: "/private/tmp/MyProject",
    realPath: "/private/tmp/MyProject",
    name: "MyProject",
    baseBranch: "main",
    suggestedRoots: ["src", "server"],
  });
  assert.equal(draft.allowedRoots, "");
  assert.deepEqual(["src", "server"].filter((root) => root.startsWith("/")), []);
});
