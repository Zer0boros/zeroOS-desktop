"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, Code2, GitBranch, Loader2, Plus, RefreshCw, Shield, Square, Trash2, X } from "lucide-react";
import { toast } from "sonner";
import { useZeroOS } from "@/lib/zeroos/store";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  cancelCodingTask,
  browseCodingProject,
  createCodingTask,
  defaultCodingProject,
  discardCodingTask,
  getCodingStatus,
  getCodingProjectTree,
  mergeCodingTask,
  registerCodingProject,
  projectDraftFromInspection,
  groupCodingTasks,
  reviewCodingTask,
  selectStableCodingTaskId,
  type CodingProject,
  type CodingStatus,
  type CodingTask,
  type CodingTreeEntry,
} from "@/lib/zeroos/codingApi";
import { cn } from "@/lib/utils";
import { Meta, PageHeader, Panel } from "./primitives";

const ACTIVE = new Set(["queued", "preparing", "generating", "applying", "testing"]);
type FileTreeState = {
  projectId: string;
  scope: string | null;
  entries: Record<string, CodingTreeEntry[]>;
  expanded: string[];
  loading: string | null;
  error: string;
  stale: boolean;
};

function taskTone(task: CodingTask): "default" | "ready" | "warn" | "fail" {
  if (["review_ready", "approved", "merged"].includes(task.status)) return "ready";
  if (["failed", "rejected"].includes(task.status)) return "fail";
  if (ACTIVE.has(task.status)) return "warn";
  return "default";
}

function statusLabel(status: CodingTask["status"]) {
  return status.replaceAll("_", " ");
}

type CodingConfirmation = { kind: "discard" | "approve" | "reject" | "apply"; id: string; digest?: string; access: string; invoker: HTMLButtonElement };

export function CodingAgentView() {
  const access = useZeroOS(s => s.access);
  const [confirmation, setConfirmation] = useState<CodingConfirmation | null>(null);
  const confirmationRef = useRef<CodingConfirmation | null>(null);
  function dismissConfirmation() { confirmationRef.current = null; setConfirmation(null); }
  useEffect(() => () => { confirmationRef.current = null; }, []);
  const refreshSequence = useRef(0);
  const appliedRefreshSequence = useRef(0);
  const fileTreeSequence = useRef(0);
  const fileTreeAuthority = useRef<{ projectId: string; scope: string } | null>(null);
  const [status, setStatus] = useState<CodingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [projectOpen, setProjectOpen] = useState(false);
  const [taskOpen, setTaskOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [projectDraft, setProjectDraft] = useState({ name: "", path: "", allowedRoots: "" });
  const [projectSuggestions, setProjectSuggestions] = useState<string[]>([]);
  const [projectVerifiedBranch, setProjectVerifiedBranch] = useState("");
  const [projectInspecting, setProjectInspecting] = useState(false);
  const [projectInspectError, setProjectInspectError] = useState("");
  const [taskDraft, setTaskDraft] = useState({ projectId: "", prompt: "", targetPaths: "" });
  const [fileTree, setFileTree] = useState<FileTreeState | null>(null);

  function invalidateFileTree() {
    fileTreeSequence.current++;
    fileTreeAuthority.current = null;
    setFileTree((current) => current ? {
      ...current, scope: null, entries: {}, expanded: [], loading: null, stale: true,
      error: "Project approval or scope changed. Refresh files before starting a task.",
    } : null);
    setTaskDraft((current) => ({ ...current, targetPaths: "" }));
  }

  async function refresh(silent = false) {
    const sequence = ++refreshSequence.current;
    if (!silent) setLoading(true);
    try {
      const next = await getCodingStatus();
      if (sequence < appliedRefreshSequence.current) return;
      appliedRefreshSequence.current = sequence;
      const observedTree = fileTreeAuthority.current;
      if (observedTree && next.projects.find((project) => project.id === observedTree.projectId)?.approvalScope !== observedTree.scope) {
        invalidateFileTree();
      }
      setStatus(next);
      setError("");
      setSelectedTaskId((current) => selectStableCodingTaskId(next.tasks, current));
      setTaskDraft((value) => defaultCodingProject(value, next.projects));
    } catch (err) {
      if (sequence < appliedRefreshSequence.current) return;
      appliedRefreshSequence.current = sequence;
      setError(err instanceof Error ? err.message : "Coding Agent unavailable");
    } finally {
      if (!silent) setLoading(false);
    }
  }

  useEffect(() => {
    const draft = window.sessionStorage.getItem("zeroos-coding-draft");
    if (draft) {
      window.sessionStorage.removeItem("zeroos-coding-draft");
      setTaskDraft((value) => ({ ...value, prompt: draft }));
      setTaskOpen(true);
    }
    void refresh();
    const timer = window.setInterval(() => void refresh(true), 1_200);
    return () => window.clearInterval(timer);
  }, []);

  const selected = useMemo(
    () => status?.tasks.find((task) => task.id === selectedTaskId) ?? null,
    [status, selectedTaskId],
  );
  const confirmationAvailable = useCallback((intent: CodingConfirmation) => {
    return selected?.id === intent.id && selected.binding?.digest === intent.digest
      && (intent.kind === "discard" ? ["review_ready", "approved", "rejected", "merged", "failed", "cancelled"].includes(selected.status)
        : selected.status === (intent.kind === "apply" ? "approved" : "review_ready"));
  }, [selected]);
  useEffect(() => {
    if (confirmation && (confirmation.access !== access || !confirmationAvailable(confirmation))) dismissConfirmation();
  }, [access, confirmationAvailable, confirmation]);
  function openConfirmation(kind: CodingConfirmation["kind"], task: CodingTask, invoker: HTMLButtonElement) {
    const intent = { kind, id: task.id, digest: task.binding?.digest, access, invoker };
    confirmationRef.current = intent; setConfirmation(intent);
  }
  function confirmOperation() {
    const intent = confirmationRef.current;
    dismissConfirmation();
    if (!intent || intent.access !== useZeroOS.getState().access || !confirmationAvailable(intent)) return;
    if (intent.kind === "discard") void discard(intent.id);
    else if (intent.kind === "apply") void merge(intent.id, intent.digest);
    else void review(intent.id, intent.kind, intent.digest);
  }
  const activeTask = status?.activeTaskId ? status.tasks.find((task) => task.id === status.activeTaskId) : null;
  const taskGroups = useMemo(() => groupCodingTasks(status?.tasks ?? []), [status?.tasks]);
  const taskProject = status?.projects.find((project) => project.id === taskDraft.projectId);
  const taskProjectAvailable = Boolean(taskDraft.projectId && taskProject);
  const taskProjectApproved = Boolean(taskProject?.approvalScope);
  const selectedTargets = taskDraft.targetPaths.split(",").map((item) => item.trim()).filter(Boolean);
  const maxTargetFiles = status?.limits.maxTargetFiles ?? 8;

  function changeTaskProject(projectId: string) {
    fileTreeSequence.current++;
    fileTreeAuthority.current = null;
    setFileTree(null);
    setTaskDraft((current) => ({ ...current, projectId, targetPaths: "" }));
  }

  async function browseTaskFiles() {
    if (!taskProjectApproved) return;
    const projectId = taskDraft.projectId;
    const sequence = ++fileTreeSequence.current;
    fileTreeAuthority.current = null;
    setFileTree({ projectId, scope: null, entries: {}, expanded: [], loading: "root", error: "", stale: false });
    try {
      const result = await getCodingProjectTree({ projectId });
      if (sequence !== fileTreeSequence.current) return;
      const statusScope = status?.projects.find((project) => project.id === projectId)?.approvalScope;
      if (result.projectId !== projectId || (statusScope !== undefined && statusScope !== result.scope)) {
        invalidateFileTree();
        return;
      }
      fileTreeAuthority.current = { projectId, scope: result.scope };
      setFileTree({ projectId, scope: result.scope, entries: { "": result.entries }, expanded: [], loading: null, error: "", stale: false });
    } catch (err) {
      if (sequence !== fileTreeSequence.current) return;
      setFileTree({ projectId, scope: null, entries: {}, expanded: [], loading: null, error: err instanceof Error ? err.message : "Could not browse files", stale: false });
    }
  }

  async function toggleDirectory(directory: string) {
    if (!fileTree?.scope || fileTree.loading || fileTree.stale) return;
    if (fileTree.expanded.includes(directory)) {
      setFileTree((current) => current ? { ...current, expanded: current.expanded.filter((item) => item !== directory) } : null);
      return;
    }
    if (fileTree.entries[directory]) {
      setFileTree((current) => current ? { ...current, expanded: [...current.expanded, directory] } : null);
      return;
    }
    const { projectId, scope } = fileTree;
    const sequence = ++fileTreeSequence.current;
    setFileTree((current) => current ? { ...current, loading: directory, error: "" } : null);
    try {
      const result = await getCodingProjectTree({ projectId, directory, expectedScope: scope });
      if (sequence !== fileTreeSequence.current) return;
      if (result.projectId !== projectId || result.scope !== scope || result.directory !== directory) {
        invalidateFileTree();
        return;
      }
      setFileTree((current) => current ? {
        ...current, loading: null, entries: { ...current.entries, [directory]: result.entries },
        expanded: [...current.expanded, directory],
      } : null);
    } catch (err) {
      if (sequence !== fileTreeSequence.current) return;
      const message = err instanceof Error ? err.message : "Could not browse this directory";
      if (/scope|approval|selection|repository identity|approved Coding project/i.test(message)) invalidateFileTree();
      else setFileTree((current) => current ? { ...current, loading: null, error: message } : null);
    }
  }

  function toggleTarget(target: string, checked: boolean) {
    setTaskDraft((current) => {
      const paths = current.targetPaths.split(",").map((item) => item.trim()).filter(Boolean);
      const next = checked ? [...new Set([...paths, target])] : paths.filter((item) => item !== target);
      return next.length > maxTargetFiles ? current : { ...current, targetPaths: next.join(", ") };
    });
  }

  function renderTreeEntries(directory = "", depth = 0): ReactNode {
    return (fileTree?.entries[directory] ?? []).map((entry) => {
      const expanded = fileTree?.expanded.includes(entry.path) ?? false;
      return <div key={entry.path} style={{ paddingLeft: `${depth * 14}px` }}>
        {entry.kind === "directory" ? <>
          <button type="button" className="zero-action-row rounded px-1 py-1 text-left text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-label={`${expanded ? "Collapse" : "Expand"} ${entry.path}`} aria-expanded={expanded} onClick={() => void toggleDirectory(entry.path)} disabled={Boolean(fileTree?.loading)}>{expanded ? "▾" : "▸"} {entry.name}</button>
          {expanded ? renderTreeEntries(entry.path, depth + 1) : null}
        </> : <label className="flex items-center gap-2 rounded px-1 py-1 text-xs hover:bg-elevated"><input type="checkbox" aria-label={`Select ${entry.path}`} checked={selectedTargets.includes(entry.path)} disabled={!selectedTargets.includes(entry.path) && selectedTargets.length >= maxTargetFiles} onChange={(event) => toggleTarget(entry.path, event.target.checked)} />{entry.name}</label>}
      </div>;
    });
  }

  function openProjectApproval() {
    setProjectDraft({ name: "", path: "", allowedRoots: "" });
    setProjectSuggestions([]);
    setProjectVerifiedBranch("");
    setProjectInspectError("");
    setProjectOpen(true);
  }

  async function browseProject() {
    setProjectInspecting(true);
    setProjectInspectError("");
    try {
      const result = await browseCodingProject();
      if (result.cancelled || !result.project) return;
      const { project } = result;
      setProjectDraft(projectDraftFromInspection(project));
      setProjectSuggestions(project.suggestedRoots);
      setProjectVerifiedBranch(project.baseBranch);
    } catch (err) {
      setProjectInspectError(err instanceof Error ? err.message : "Could not inspect the selected project");
    } finally {
      setProjectInspecting(false);
    }
  }

  async function saveProject() {
    setBusy(true);
    try {
      const allowedRoots = projectDraft.allowedRoots.split(",").map((item) => item.trim()).filter(Boolean);
      const project = await registerCodingProject({ ...projectDraft, allowedRoots });
      toast.success(`Approved ${project.name} for task-scoped Coding Agent access.`);
      setProjectOpen(false);
      changeTaskProject(project.id);
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not approve repository");
    } finally {
      setBusy(false);
    }
  }

  async function startTask() {
    if (!taskProjectAvailable) {
      toast.error("The selected repository is unavailable. Refresh the approved repository list or choose an available repository.");
      return;
    }
    if (!taskProjectApproved) {
      toast.error("The selected repository approval or scope is unavailable. Refresh before starting a task.");
      return;
    }
    if (fileTree?.stale || (fileTreeAuthority.current && status?.projects.find((project) => project.id === fileTreeAuthority.current?.projectId)?.approvalScope !== fileTreeAuthority.current.scope)) {
      toast.error("Project approval or scope changed. Refresh files before starting a task.");
      return;
    }
    if (selectedTargets.length > maxTargetFiles) {
      toast.error(`Select at most ${maxTargetFiles} target files.`);
      return;
    }
    setBusy(true);
    try {
      const targetPaths = taskDraft.targetPaths.split(",").map((item) => item.trim()).filter(Boolean);
      const expectedScope = fileTreeAuthority.current?.projectId === taskDraft.projectId ? fileTreeAuthority.current.scope : undefined;
      const task = await createCodingTask({ projectId: taskDraft.projectId, prompt: taskDraft.prompt, targetPaths, ...(expectedScope ? { expectedScope } : {}) });
      setSelectedTaskId(task.id);
      setTaskOpen(false);
      setTaskDraft((value) => ({ ...value, prompt: "", targetPaths: "" }));
      fileTreeSequence.current++;
      fileTreeAuthority.current = null;
      setFileTree(null);
      toast.success("Coding Agent candidate task started in an isolated Git worktree.");
      await refresh(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not start coding task");
    } finally {
      setBusy(false);
    }
  }

  async function cancel(task: CodingTask) {
    try {
      await cancelCodingTask(task.id);
      toast.success("Cancellation requested. Candidate work will remain isolated.");
      await refresh(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not cancel task");
    }
  }

  async function discard(id: string) {
    try {
      await discardCodingTask(id);
      toast.success("Candidate worktree discarded.");
      await refresh(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not discard candidate");
    }
  }

  async function review(id: string, decision: "approve" | "reject", digest?: string) {
    try {
      await reviewCodingTask(id, decision, "", digest);
      toast.success(decision === "approve" ? "Candidate approved for the Merge Gate." : "Candidate rejected.");
      await refresh(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not record review decision");
    }
  }

  async function merge(id: string, digest?: string) {
    try {
      await mergeCodingTask(id, digest);
      toast.success("Candidate applied through the human Merge Gate.");
      await refresh(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not apply candidate");
    }
  }

  const confirmationTitle = confirmation?.kind === "discard" ? "Discard isolated candidate?"
    : confirmation?.kind === "apply" ? "Apply approved candidate?"
    : confirmation?.kind === "approve" ? "Approve candidate?" : "Reject candidate?";
  const confirmationBody = confirmation?.kind === "discard" ? "Discard this isolated candidate worktree and task branch? No primary repository files will be changed."
    : confirmation?.kind === "apply" ? "Apply this approved candidate to the primary repository worktree? The repository must be clean and unchanged since generation."
    : confirmation?.kind === "approve" ? "Approve this candidate for the human Merge Gate?" : "Reject this candidate? It will remain isolated until discarded.";
  const confirmationLabel = confirmation?.kind === "discard" ? "Discard candidate"
    : confirmation?.kind === "apply" ? "Apply to repository" : confirmation?.kind === "approve" ? "Approve for Merge Gate" : "Reject";

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <PageHeader
        kicker="Local development boundary"
        title="Coding Agent"
        hint="Repository-writing work lives here. Review isolated candidates here before the human Merge Gate."
        actions={
          <div className="flex gap-2">
            <Button variant="secondary" size="sm" onClick={() => void refresh()} disabled={loading}>
              <RefreshCw className={cn("size-3.5", loading && "animate-spin")} /> Refresh
            </Button>
            <Button variant="secondary" size="sm" onClick={openProjectApproval}><Shield className="size-3.5" /> Manage repositories</Button>
            <Button size="sm" onClick={() => setTaskOpen(true)} disabled={!status?.projects.length || Boolean(activeTask)}><Plus className="size-3.5" /> New task</Button>
          </div>
        }
      />

      {error ? <Panel className="mb-4 border border-destructive/30"><p className="text-sm text-destructive">{error}</p></Panel> : null}

      <Panel className="mb-4 flex flex-wrap items-center gap-x-4 gap-y-2 py-3 text-sm">
        <span><strong>{status?.projects.length ?? 0}</strong> approved repositories</span>
        <span className="text-muted">{status?.tasks.length ?? 0} candidate tasks</span>
        <span className="text-ready">Network blocked</span>
        <span className="text-ready">Merge human-gated</span>
      </Panel>

      <div className="grid min-w-0 gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(22rem,30rem)]">
        <div className="space-y-5">
          {loading && !status ? (
            <Panel><div className="flex items-center gap-2 text-sm text-muted"><Loader2 className="size-4 animate-spin" /> Loading Coding Agent state…</div></Panel>
          ) : status?.tasks.length ? (
            ([
              ["Running", taskGroups.running],
              ["Needs review", taskGroups.needsReview],
              ["History", taskGroups.history],
            ] as const).map(([title, tasks]) => tasks.length ? (
              <section key={title} className="min-w-0 space-y-2" aria-labelledby={`coding-${title.toLowerCase().replaceAll(" ", "-")}`}>
                {title === "History" ? (
                  <button
                    type="button"
                    className="zero-action-row w-full rounded-md text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                    onClick={() => setHistoryOpen((value) => !value)}
                    aria-expanded={historyOpen}
                    aria-controls="coding-history-list"
                  >
                    <Meta><span id="coding-history">History ({tasks.length})</span></Meta>
                  </button>
                ) : (
                  <Meta><span id={`coding-${title.toLowerCase().replaceAll(" ", "-")}`}>{title}</span></Meta>
                )}
                {title !== "History" || historyOpen ? (
                  <div id={title === "History" ? "coding-history-list" : undefined} className="min-w-0 space-y-2">
                    {tasks.map((task) => {
                      const project = status.projects.find((item) => item.id === task.projectId);
                      return (
                        <button
                          key={task.id}
                          type="button"
                          aria-pressed={selectedTaskId === task.id}
                          data-selected={selectedTaskId === task.id}
                          onClick={() => setSelectedTaskId(task.id)}
                          className={cn("zero-action-card w-full min-w-0 rounded-xl bg-elevated p-4 text-left shadow-[var(--shadow-border)]", selectedTaskId === task.id && "ring-1 ring-accent/40")}
                        >
                          <div className="flex min-w-0 items-start justify-between gap-4">
                            <div className="min-w-0">
                              <p className="break-words font-medium">{task.prompt}</p>
                              <p className="mt-1 break-words text-xs text-muted">{project?.name ?? "Unknown repository"} · {new Date(task.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</p>
                            </div>
                            <Badge variant={taskTone(task)}>{statusLabel(task.status)}</Badge>
                          </div>
                          {task.summary ? <p className="mt-3 break-words text-sm text-muted">{task.summary}</p> : null}
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </section>
            ) : null)
          ) : (
            <Panel>
              <Code2 className="size-5 text-accent" />
              <h3 className="mt-3 font-medium">No Coding Agent tasks yet</h3>
              <p className="mt-1 text-sm text-muted">Use New task for isolated repository work. Review candidates before the human Merge Gate. Primary repository files are never edited directly.</p>
            </Panel>
          )}
        </div>

        <Panel className="min-h-[420px] min-w-0 max-w-full overflow-hidden">
          {selected ? (
            <>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <Meta>Candidate detail</Meta>
                  <h3 className="mt-2 text-lg font-semibold">{statusLabel(selected.status)}</h3>
                </div>
                <Badge variant={taskTone(selected)}>{statusLabel(selected.status)}</Badge>
              </div>
              <p className="mt-3 break-words text-sm">{selected.prompt}</p>
              {selected.branch ? <p className="mt-3 flex min-w-0 items-center gap-2 break-all text-xs text-muted"><GitBranch className="size-3.5 shrink-0" /> {selected.branch}</p> : null}

              {selected.contextFiles?.length ? (
                <div className="mt-5"><Meta>Context read</Meta><p className="mt-2 break-words text-xs text-muted">{selected.contextFiles.join(", ")}</p></div>
              ) : null}
              {selected.changedFiles?.length ? (
                <div className="mt-5"><Meta>Changed files</Meta><p className="mt-2 break-words text-xs text-muted">{selected.changedFiles.join(", ")}</p></div>
              ) : null}

              {selected.evidence.length ? (
                <div className="mt-5 space-y-2">
                  <Meta>Validation evidence</Meta>
                  {selected.evidence.map((item) => (
                    <div key={item.label} className="rounded-lg bg-panel p-3">
                      <div className="flex items-center gap-2 text-sm"><span className={item.ok ? "text-ready" : "text-destructive"}>{item.ok ? <Check className="size-4" /> : <X className="size-4" />}</span>{item.label}</div>
                      <p className="mt-1 text-xs text-muted">{item.detail}</p>
                    </div>
                  ))}
                </div>
              ) : null}

              {selected.error ? (
                <div className="mt-5 rounded-lg border border-destructive/20 bg-panel p-3 text-sm">
                  <p className="font-medium">What</p><p className="text-muted">{selected.error.what}</p>
                  <p className="mt-3 font-medium">Why</p><p className="text-muted">{selected.error.why}</p>
                  <p className="mt-3 font-medium">Change</p><p className="text-muted">{selected.error.change}</p>
                  <p className="mt-3 font-medium">Verify</p><p className="text-muted">{selected.error.verify}</p>
                </div>
              ) : null}

              {selected.diff ? (
                <div className="mt-5">
                  <Meta>Git diff · candidate</Meta>
                  <pre className="mt-2 max-w-full max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-panel p-3 text-[11px] leading-relaxed text-muted">{selected.diff}</pre>
                </div>
              ) : null}

              <div className="mt-5 flex flex-wrap gap-2">
                {ACTIVE.has(selected.status) ? <Button variant="secondary" size="sm" onClick={() => void cancel(selected)}><Square className="size-3.5" /> Cancel task</Button> : null}
                {selected.status === "review_ready" ? <><Button size="sm" onClick={event => openConfirmation("approve", selected, event.currentTarget)}><Check className="size-3.5" /> Approve for Merge Gate</Button><Button variant="secondary" size="sm" onClick={event => openConfirmation("reject", selected, event.currentTarget)}><X className="size-3.5" /> Reject</Button></> : null}
                {selected.status === "approved" ? <Button size="sm" onClick={event => openConfirmation("apply", selected, event.currentTarget)}><GitBranch className="size-3.5" /> Apply to repository</Button> : null}
                {["review_ready", "approved", "rejected", "merged", "failed", "cancelled"].includes(selected.status) ? <Button variant="secondary" size="sm" onClick={event => openConfirmation("discard", selected, event.currentTarget)}><Trash2 className="size-3.5" /> Clean up candidate</Button> : null}
              </div>

              {selected.status === "review_ready" ? (
                <p className="mt-5 rounded-lg bg-accent/10 p-3 text-xs text-muted">Human review is required before a candidate can be applied to the primary repository. Deployment remains unavailable.</p>
              ) : null}
            </>
          ) : (
            <div className="flex h-full min-h-[350px] flex-col items-center justify-center text-center">
              <Shield className="size-7 text-accent" />
              <p className="mt-3 font-medium">Default deny</p>
              <p className="mt-1 max-w-xs text-sm text-muted">No repository is visible to the Coding Agent until you explicitly approve a Git repository and its allowed roots.</p>
            </div>
          )}
        </Panel>
      </div>

      <Dialog open={projectOpen} onOpenChange={setProjectOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogTitle>Approve local Git repository</DialogTitle>
          <DialogDescription>This grants task-scoped read/write access only inside the allowed roots. The primary worktree must be clean and remains protected.</DialogDescription>
          <div className="mt-4 space-y-4">
            <div><p className="mb-1 text-xs text-subtle">Name</p><Input value={projectDraft.name} onChange={(e) => setProjectDraft((v) => ({ ...v, name: e.target.value }))} placeholder="zeroOS" /></div>
            <div>
              <p className="mb-1 text-xs text-subtle">Git repository or subdirectory path</p>
              <div className="flex gap-2">
                <Input className="min-w-0 flex-1" value={projectDraft.path} onChange={(e) => { setProjectVerifiedBranch(""); setProjectSuggestions([]); setProjectDraft((v) => ({ ...v, path: e.target.value })); }} placeholder="/Users/you/Documents/MyProject" />
                <Button type="button" variant="secondary" onClick={() => void browseProject()} disabled={projectInspecting || busy}>{projectInspecting ? <Loader2 className="size-4 animate-spin" /> : null} Browse…</Button>
              </div>
              {projectVerifiedBranch ? <p className="mt-1 text-xs text-ready">Git repository verified · branch {projectVerifiedBranch}</p> : null}
              {projectInspectError ? <p className="mt-2 rounded-lg border border-destructive/30 bg-panel p-2 text-xs text-destructive">{projectInspectError}</p> : null}
            </div>
            <div><p className="mb-1 text-xs text-subtle">Allowed roots · comma separated</p><Input value={projectDraft.allowedRoots} onChange={(e) => setProjectDraft((v) => ({ ...v, allowedRoots: e.target.value }))} placeholder="src, server, tests" /></div>
            {projectSuggestions.length > 1 ? (
              <div className="rounded-lg bg-panel p-3">
                <p className="text-xs text-subtle">Suggested roots · choose the scope to approve</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {projectSuggestions.map((root) => {
                    const selectedRoots = new Set(projectDraft.allowedRoots.split(",").map((item) => item.trim()).filter(Boolean));
                    const checked = selectedRoots.has(root);
                    return (
                      <label key={root} className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-elevated px-2 py-1.5 text-xs">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(event) => setProjectDraft((value) => {
                            const roots = value.allowedRoots.split(",").map((item) => item.trim()).filter(Boolean);
                            const nextRoots = event.target.checked ? [...new Set([...roots, root])] : roots.filter((item) => item !== root);
                            return { ...value, allowedRoots: nextRoots.join(", ") };
                          })}
                        />
                        {root}
                      </label>
                    );
                  })}
                </div>
              </div>
            ) : projectSuggestions.length === 1 ? (
              <p className="rounded-lg bg-panel p-3 text-xs text-muted">Suggested safe source root: <span className="font-medium text-fg">{projectSuggestions[0]}</span>. You can edit the scope before approving.</p>
            ) : projectSuggestions.length === 0 && projectVerifiedBranch ? (
              <p className="rounded-lg bg-panel p-3 text-xs text-muted">No clear safe source root was found. Enter an existing repository directory explicitly; it will be checked again before approval.</p>
            ) : null}
            <p className="rounded-lg bg-panel p-3 text-xs text-muted">Blocked regardless of this form: .git, node_modules, credentials, zeroOS data root, backups, whole home directory, network access, arbitrary shell, automatic merge and deployment.</p>
            <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setProjectOpen(false)}>Cancel</Button><Button onClick={() => void saveProject()} disabled={busy || !projectDraft.path.trim() || !projectDraft.allowedRoots.trim()}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Shield className="size-4" />} Approve repository</Button></div>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={taskOpen} onOpenChange={setTaskOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogTitle>New Coding Agent task</DialogTitle>
          <DialogDescription>A new isolated Git worktree is created from the repository's committed HEAD. No primary-repository files are changed.</DialogDescription>
          <div className="mt-4 space-y-4">
            <div>
              <p className="mb-1 text-xs text-subtle">Approved repository</p>
              <select className="h-10 w-full rounded-md bg-panel px-3 text-sm shadow-[var(--shadow-border)]" value={taskDraft.projectId} onChange={(e) => changeTaskProject(e.target.value)}>
                <option value="">Select repository</option>
                {taskDraft.projectId && !taskProjectAvailable ? <option value={taskDraft.projectId} disabled>Selected repository unavailable</option> : null}
                {status?.projects.map((project: CodingProject) => <option key={project.id} value={project.id}>{project.name} · {project.baseBranch} · {project.path}</option>)}
              </select>
              {taskDraft.projectId && !taskProjectAvailable ? <p className="mt-1 text-xs text-destructive">The selected repository is not in the current approved list. Refresh or choose an available repository before starting.</p> : null}
              {taskProjectAvailable && !taskProjectApproved ? <p className="mt-1 text-xs text-destructive">The selected repository approval or scope is unavailable. Refresh before browsing or starting.</p> : null}
            </div>
            <div>
              <label className="mb-1 block text-xs text-subtle" htmlFor="coding-task-prompt">Task</label>
              <Textarea id="coding-task-prompt" className="min-h-32 rounded-md border border-border bg-elevated px-3 py-3 leading-relaxed shadow-[var(--shadow-border)] hover:border-ring/60 focus-visible:ring-2 focus-visible:ring-ring/60" value={taskDraft.prompt} onChange={(e) => setTaskDraft((v) => ({ ...v, prompt: e.target.value }))} placeholder="Describe the change you want the Coding Agent to make…" />
            </div>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2"><p className="text-xs text-subtle">Target files · optional, comma separated</p><Button type="button" size="sm" variant="secondary" onClick={() => void browseTaskFiles()} disabled={!taskProjectApproved || busy}>Browse files</Button></div>
              <Input value={taskDraft.targetPaths} onChange={(e) => setTaskDraft((v) => ({ ...v, targetPaths: e.target.value }))} placeholder="src/example.ts, tests/example.test.ts" aria-label="Target file paths" />
              <p className="text-[11px] text-muted">{selectedTargets.length} of {maxTargetFiles} target files selected. If left blank, v1 selects a small context set only from the project's approved roots.</p>
              {selectedTargets.length ? <ul className="max-h-20 space-y-0.5 overflow-auto text-[11px] text-muted" aria-label="Selected target files">{selectedTargets.map((target, index) => <li key={`${target}-${index}`} className="break-all">{target}</li>)}</ul> : null}
              {selectedTargets.length > maxTargetFiles ? <p className="text-xs text-destructive">Select at most {maxTargetFiles} target files.</p> : null}
              {fileTree ? <div className="max-h-52 overflow-auto rounded-md border border-border bg-panel p-2" role="region" aria-label="Approved target files">
                {fileTree.loading === "root" ? <p className="text-xs text-muted">Loading approved roots…</p> : null}
                {fileTree.error ? <p className="text-xs text-destructive" role="alert">{fileTree.error}</p> : null}
                {fileTree.scope ? renderTreeEntries() : null}
                {fileTree.loading && fileTree.loading !== "root" ? <p className="text-xs text-muted">Loading directory…</p> : null}
              </div> : null}
            </div>
            <div className="flex justify-end gap-2"><Button variant="secondary" onClick={() => setTaskOpen(false)}>Cancel</Button><Button onClick={() => void startTask()} disabled={busy || !taskProjectApproved || Boolean(fileTree?.stale) || selectedTargets.length > maxTargetFiles || taskDraft.prompt.trim().length < 4}>{busy ? <Loader2 className="size-4 animate-spin" /> : <Code2 className="size-4" />} Start candidate task</Button></div>
          </div>
        </DialogContent>
      </Dialog>
      {confirmation ? <Dialog open onOpenChange={open => { if (!open) dismissConfirmation(); }}>
        <DialogContent className="zero-workspace zero-workspace-dialog [overflow-wrap:anywhere]" onCloseAutoFocus={event => {
          event.preventDefault();
          if (confirmation.invoker.isConnected) confirmation.invoker.focus({ preventScroll: true });
        }}>
          <DialogTitle>{confirmationTitle}</DialogTitle>
          <DialogDescription>{confirmationBody}</DialogDescription>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" className="h-auto min-h-11 whitespace-normal py-2" onClick={dismissConfirmation}>Cancel</Button>
            <Button type="button" variant={confirmation.kind === "discard" ? "destructive" : confirmation.kind === "reject" ? "secondary" : "default"} className="h-auto min-h-11 whitespace-normal py-2" disabled={false} onClick={confirmOperation}>{confirmationLabel}</Button>
          </div>
        </DialogContent>
      </Dialog> : null}
    </div>
  );
}
