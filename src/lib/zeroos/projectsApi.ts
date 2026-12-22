import type { ProjectArchiveReview, ProjectChatKey } from "../../../shared/contracts/projectArchive";
export type { ProjectArchiveReview, ProjectChatKey };
import type { Project } from "./types";

const API = "http://127.0.0.1:8787";

type ProjectsPayload = {
  path: string;
  exists: boolean;
  projects: Project[];
};

async function json<T>(response: Response): Promise<T> {
  const body = (await response.json()) as { ok?: boolean; data?: T; error?: string | { message?: string } };
  if (!response.ok || body.ok === false || body.data === undefined) {
    const message = typeof body.error === "string" ? body.error : body.error?.message ?? `Projects request failed (${response.status})`;
    throw new Error(message);
  }
  return body.data;
}

export async function listProjects(): Promise<ProjectsPayload> {
  return json<ProjectsPayload>(await fetch(`${API}/projects`, { cache: "no-store", credentials: "include" }));
}

export async function createProject(input: Partial<Pick<Project, "id" | "name" | "note" | "updatedAt" | "chats" | "files" | "memory" | "agents" | "tasks">> & Pick<Project, "name">): Promise<Project> {
  return json<Project>(await fetch(`${API}/projects/create`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  }));
}

export async function updateProject(id: string, patch: Partial<Pick<Project, "name" | "note">>): Promise<Project> {
  return json<Project>(await fetch(`${API}/projects/${encodeURIComponent(id)}`, {
    method: "PATCH",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  }));
}

export async function reviewProjectArchive(id: string): Promise<ProjectArchiveReview> {
  return json<ProjectArchiveReview>(await fetch(`${API}/projects/${encodeURIComponent(id)}/archive-review`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
  }));
}

export async function archiveProject(id: string, review: { token: string; selected: ProjectChatKey[] }): Promise<Project> {
  return json<Project>(await fetch(`${API}/projects/${encodeURIComponent(id)}/archive`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(review),
  }));
}

export async function restoreProject(id: string): Promise<Project> {
  return json<Project>(await fetch(`${API}/projects/${encodeURIComponent(id)}/restore`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  }));
}

export async function reviewProjectDelete(id: string): Promise<ProjectArchiveReview> {
  return json<ProjectArchiveReview>(await fetch(`${API}/projects/${encodeURIComponent(id)}/delete-review`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
  }));
}

export async function reviewDeletedProjectRestore(id: string): Promise<ProjectArchiveReview> {
  return json<ProjectArchiveReview>(await fetch(`${API}/projects/${encodeURIComponent(id)}/restore-deleted-review`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({}),
  }));
}

export async function restoreDeletedProject(id: string, token: string, selected: ProjectChatKey[]): Promise<Project> {
  return json<Project>(await fetch(`${API}/projects/${encodeURIComponent(id)}/restore-deleted`, {
    method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token, selected }),
  }));
}

export async function deleteProject(id: string, token: string, selected: ProjectChatKey[]): Promise<Project> {
  return json<Project>(await fetch(`${API}/projects/delete`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, token, selected, confirm: true }),
  }));
}
