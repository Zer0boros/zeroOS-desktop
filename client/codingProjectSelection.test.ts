import assert from "node:assert/strict";
import test from "node:test";

import {
  createCodingTask,
  defaultCodingProject,
  getCodingStatus,
  type CodingProject,
  type CodingStatus,
} from "../src/lib/zeroos/codingApi.ts";

type CodingTaskDraft = { projectId: string; prompt: string; targetPaths: string };

const project = (id: string): CodingProject => ({
  id,
  name: id,
  path: `/private/tmp/${id}`,
  realPath: `/private/tmp/${id}`,
  allowedRoots: ["src"],
  registeredAt: 1,
  baseBranch: "main",
});

const status = (projects: CodingProject[]): CodingStatus => ({
  projects,
  tasks: [],
  activeTaskId: null,
  limits: {
    networkAccess: false,
    arbitraryShell: false,
    automaticMerge: false,
    automaticDeployment: false,
    maxTargetFiles: 8,
  },
});

test("Coding polling defaults once, preserves the visible repository, and submits that repository", async () => {
  const projectA = project("project-a");
  const projectB = project("project-b");
  const nextStatus = status([projectA, projectB]);
  let draft: CodingTaskDraft = { projectId: "", prompt: "Change the selected project", targetPaths: "src/a.ts" };
  const submitted: Array<{ projectId: string; prompt: string; targetPaths: string[] }> = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_input, init) => {
    if (init?.method === "POST") {
      const input = JSON.parse(String(init.body)) as { projectId: string; prompt: string; targetPaths: string[] };
      submitted.push(input);
      return Response.json({ ok: true, data: {
        id: "task-1",
        ...input,
        status: "queued",
        createdAt: 1,
        updatedAt: 1,
        evidence: [],
      } });
    }
    return Response.json({ ok: true, data: nextStatus });
  };

  const successfulPoll = async () => {
    const refreshed = await getCodingStatus();
    draft = defaultCodingProject(draft, refreshed.projects);
  };

  try {
    await successfulPoll();
    assert.equal(draft.projectId, projectA.id, "the first successful load supplies the empty draft default");

    draft = { ...draft, projectId: projectB.id };
    await successfulPoll();
    await successfulPoll();
    assert.equal(draft.projectId, projectB.id, "later successful polls retain the user's current choice");

    await createCodingTask({
      projectId: draft.projectId,
      prompt: draft.prompt,
      targetPaths: draft.targetPaths.split(",").map((item) => item.trim()).filter(Boolean),
    });
    assert.deepEqual(submitted, [{
      projectId: projectB.id,
      prompt: "Change the selected project",
      targetPaths: ["src/a.ts"],
    }]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a newly approved repository remains the intentional selection across later polls", () => {
  const projectA = project("project-a");
  const projectB = project("project-b");
  const projectC = project("project-c");
  let draft: CodingTaskDraft = { projectId: projectB.id, prompt: "Change it", targetPaths: "" };

  // CodingAgentView intentionally selects the project returned by registration.
  draft = { ...draft, projectId: projectC.id };
  draft = defaultCodingProject(draft, [projectA, projectB, projectC]);
  draft = defaultCodingProject(draft, [projectC, projectB, projectA]);

  assert.equal(draft.projectId, projectC.id);
});
