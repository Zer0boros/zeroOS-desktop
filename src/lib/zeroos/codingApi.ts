export type CodingProject = {
  id: string;
  name: string;
  path: string;
  realPath: string;
  allowedRoots: string[];
  registeredAt: number;
  baseBranch: string;
  approvalScope?: string | null;
};

export type CodingTreeEntry = { path: string; name: string; kind: "directory" | "file" };
export type CodingTree = { projectId: string; directory: string | null; scope: string; entries: CodingTreeEntry[] };

export type CodingTaskStatus =
  | "queued"
  | "preparing"
  | "generating"
  | "applying"
  | "testing"
  | "review_ready"
  | "approved"
  | "rejected"
  | "merged"
  | "cancelled"
  | "failed"
  | "discarded";

export type CodingEvidence = {
  label: string;
  ok: boolean;
  detail: string;
};

export type CodingTask = {
  id: string;
  projectId: string;
  prompt: string;
  targetPaths: string[];
  status: CodingTaskStatus;
  createdAt: number;
  updatedAt: number;
  binding?: { digest: string };
  baseCommit?: string;
  branch?: string;
  worktreePath?: string;
  contextFiles?: string[];
  changedFiles?: string[];
  summary?: string;
  diff?: string;
  evidence: CodingEvidence[];
  error?: { what: string; why: string; change: string; verify: string };
  review?: { decision: "approved" | "rejected"; note: string; reviewedAt: number; reviewer: string; candidateDigest?: string };
  mergedAt?: number;
  cancelledAt?: number;
};

export type CodingStatus = {
  projects: CodingProject[];
  tasks: CodingTask[];
  activeTaskId: string | null;
  limits: {
    networkAccess: boolean;
    arbitraryShell: boolean;
    automaticMerge: boolean;
    automaticDeployment: boolean;
    maxTargetFiles: number;
  };
};

export type CodingTaskGroups = {
  running: CodingTask[];
  needsReview: CodingTask[];
  history: CodingTask[];
};

const RUNNING_STATUSES = new Set<CodingTaskStatus>(["queued", "preparing", "generating", "applying", "testing"]);

/** Group the authoritative task list without changing task order or selection. */
export function groupCodingTasks(tasks: CodingTask[]): CodingTaskGroups {
  return tasks.reduce<CodingTaskGroups>((groups, task) => {
    if (RUNNING_STATUSES.has(task.status)) groups.running.push(task);
    else if (task.status === "review_ready" || task.status === "approved") groups.needsReview.push(task);
    else groups.history.push(task);
    return groups;
  }, { running: [], needsReview: [], history: [] });
}

/** Keep an explicit candidate selected across authoritative list refreshes. */
export function selectStableCodingTaskId(
  tasks: Array<Pick<CodingTask, "id">>,
  selectedTaskId: string | null,
): string | null {
  if (selectedTaskId && tasks.some((task) => task.id === selectedTaskId)) return selectedTaskId;
  return tasks[0]?.id ?? null;
}

/** Default an empty draft once without replacing an explicit current choice. */
export function defaultCodingProject<T extends { projectId: string }>(
  draft: T,
  projects: Array<Pick<CodingProject, "id">>,
): T {
  if (draft.projectId || !projects.length) return draft;
  return { ...draft, projectId: projects[0].id };
}

export type CodingProjectInspection = {
  path: string;
  realPath: string;
  name: string;
  baseBranch: string;
  suggestedRoots: string[];
};

export function projectDraftFromInspection(project: CodingProjectInspection) {
  return {
    name: project.name,
    path: project.path,
    allowedRoots: project.suggestedRoots.length === 1 ? project.suggestedRoots[0] : "",
  };
}

/** Resolve only an explicit conversation-to-Coding project link. */
export function selectCodingProject(projects: CodingProject[], conversationProjectId?: string): CodingProject | null {
  return conversationProjectId ? projects.find((project) => project.id === conversationProjectId) ?? null : null;
}

const API = "http://127.0.0.1:8787";

async function json<T>(response: Response): Promise<T> {
  const body = (await response.json()) as { ok?: boolean; data?: T; error?: string | { message?: string } };
  if (!response.ok || body.ok === false) {
    const message = typeof body.error === "string" ? body.error : body.error?.message ?? `Request failed (${response.status})`;
    throw new Error(message);
  }
  return body.data as T;
}

export async function getCodingStatus(): Promise<CodingStatus> {
  return json<CodingStatus>(await fetch(`${API}/coding/status`, { cache: "no-store", credentials: "include" }));
}

export async function browseCodingProject(): Promise<{ cancelled: boolean; project?: CodingProjectInspection }> {
  return json<{ cancelled: boolean; project?: CodingProjectInspection }>(await fetch(`${API}/coding/projects/browse`, {
    cache: "no-store",
    credentials: "include",
  }));
}

export async function getCodingProjectTree(input: { projectId: string; directory?: string; expectedScope?: string }): Promise<CodingTree> {
  const query = new URLSearchParams({ projectId: input.projectId });
  if (input.directory !== undefined) query.set("directory", input.directory);
  if (input.expectedScope) query.set("expectedScope", input.expectedScope);
  return json<CodingTree>(await fetch(`${API}/coding/projects/tree?${query}`, { cache: "no-store", credentials: "include" }));
}

export async function registerCodingProject(input: { name: string; path: string; allowedRoots: string[] }): Promise<CodingProject> {
  return json<CodingProject>(await fetch(`${API}/coding/projects/register`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

export async function createCodingTask(input: { projectId: string; prompt: string; targetPaths: string[]; expectedScope?: string }): Promise<CodingTask> {
  return json<CodingTask>(await fetch(`${API}/coding/tasks/create`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

export async function cancelCodingTask(id: string): Promise<CodingTask> {
  return json<CodingTask>(await fetch(`${API}/coding/tasks/cancel`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  }));
}

export async function discardCodingTask(id: string): Promise<CodingTask> {
  return json<CodingTask>(await fetch(`${API}/coding/tasks/discard`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  }));
}

export async function reviewCodingTask(id: string, decision: "approve" | "reject", note = "", candidateDigest?: string): Promise<CodingTask> {
  return json<CodingTask>(await fetch(`${API}/coding/tasks/review`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, decision, note, candidateDigest }),
  }));
}

export async function mergeCodingTask(id: string, candidateDigest?: string): Promise<CodingTask> {
  return json<CodingTask>(await fetch(`${API}/coding/tasks/merge`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, confirm: true, candidateDigest }),
  }));
}
