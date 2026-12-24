import { GeneratedLibraryFiles } from './GeneratedLibraryFiles';
import { MemoryCard, MemoryDetail, MemoryTextFields } from "./presentation/Memory";
import { snippetFor, matchesChatSearch, recentFirst } from '../../lib/zeroos/chatListPresentation';
import { ProtectedImage, ProtectedDownload } from './ProtectedResource';
"use client";

import { getConversationRecallStatus } from "@/lib/zeroos/conversationRecallApi";
import { knowledgeSearchHint, recallIndicator, type RecallStatusResult } from "@/lib/zeroos/recallIndicator";
import { importKnowledgeBatch, knowledgeImportTitle, type KnowledgeImportOutcome } from "@/lib/zeroos/knowledgeImport";
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import {
  Check,
  ChevronDown,
  Download,
  FileText,
  Folder,
  MessageSquare,
  Pause,
  Pencil,
  Plus,
  Search,
  Shield,
  X,
  FileUp,
  RefreshCw,
  Trash2,
  Archive,
  ArchiveRestore,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { AppearanceControls } from "./presentation/Appearance";
import { LibraryCategories, LibraryToolbar, LibraryRecords, LibraryRecordFrame, LibraryRecordHeader } from "./presentation/Library";
import { cn } from "@/lib/utils";
import { conversationHasContent, useZeroOS } from "@/lib/zeroos/store";
import { presentationAccess } from "@/lib/zeroos/nav";
import { conversationEffectivelyActive } from "@/lib/zeroos/conversationLifecycle";
import { conversationInExperience } from "../../../shared/contracts/conversationExperience";
import { conversationDurability, loadConversationView } from "@/lib/zeroos/conversationApi";
import { MAC_CHAT_SETS, showsEveryChatSet } from "@/lib/zeroos/macChatList";
import { ADMIN_TIME_REQUIRED, recoveryTimingBlock } from "@/lib/zeroos/recoveryClock";
import { RESTORE_CLOCK_REFUSAL, RESTORE_EXPIRED_REFUSAL, restoreRefusalGuidance } from "@/lib/zeroos/restoreGuidance";
import { recoveryRemaining } from "@/lib/zeroos/recoveryPresentation";
import { reviewProjectDelete, type ProjectArchiveReview } from "@/lib/zeroos/projectsApi";
import { archiveMemory, createMemory, deleteMemory as deleteDurableMemory, loadContinuityStatus, loadMemories, updateMemory, type ContinuityStatus, type DurableMemory, type MemoryKind, type MemoryScope } from "@/lib/zeroos/memoryApi";
import {
  importKnowledgeFile,
  loadKnowledgeLibrary,
  reindexKnowledge,
  removeKnowledgeSource,
  setKnowledgeSourceActive,
  syncProjectKnowledge,
  type KnowledgeLibrary,
  type KnowledgeSource,
} from "@/lib/zeroos/knowledgeApi";
import { HARDWARE } from "@/lib/zeroos/hardware";
import { getRamPoliceStatus, type RamPoliceStatus } from "@/lib/zeroos/ramPoliceApi";
import { getRuntimeAvailabilityFacts, getSupervisorStatus } from "@/lib/zeroos/lifecycleApi";
import { resolveSystemAuthorityPoll, runtimeAuthority } from "@/lib/zeroos/uiAuthority";
import { aiRuntimeApi } from "@/lib/zeroos/aiRuntimeApi";
import { RecentlyDeletedView } from "./RecentlyDeletedView";
import { ProjectArchiveDialog } from "./ProjectArchiveDialog";
import { PageHeader, Panel, Meta } from "./primitives";
import type { ModelLibraryView } from "../../../shared/contracts/modelLibrary";
import { canUseLibraryModel, modelAvailabilityText, modelReapprovalLabel, ModelLibraryPanel } from "./models/ModelLibraryPanel";
import { ImportedSkillsPanel } from "./models/ImportedSkillsPanel";
import { RuntimeSettings } from "./system/RuntimeSettings";
import { PrerequisitesSettings } from "./system/PrerequisitesSettings";
import { PerformanceTiles } from "./models/PerformanceTiles";
import { OwnAccessView } from "./users";
import { toast } from "sonner";
import { assetDownloadUrl, assetUrl, deleteAsset, listAssets, listPendingAssetCleanups, prepareAssetDeletion, confirmAssetDeletion, AssetRequestError, type AssetDeletePreparation, type GeneratedAsset, type PresentedAsset, type PendingAssetCleanup } from "@/lib/zeroos/assetsApi";
import { AssetDeletionDetails } from "./AssetDeletionDetails";
import { libraryRecords, normalizeLibraryPreferences, readLibraryPreferences, selectLibraryRecords, writeLibraryPreferences,
  type LibraryPreferences, type LibraryRecord, userSetAssets, userSetPendingCleanups } from "@/lib/zeroos/libraryPresentation";
import type { AccessLevel, Conversation, Project } from "@/lib/zeroos/types";

export function HistoryView() {
  const conversations = useZeroOS((s) => s.conversations);
  const projects = useZeroOS((s) => s.projects);
  const access = useZeroOS((s) => s.access);
  const restoreAudience = useZeroOS((s) => presentationAccess(s.access, s.localSeat) === "admin" ? "admin" : "member");
  const transitionConversation = useZeroOS((s) => s.transitionConversation);
  const currentId = useZeroOS((s) => s.currentId);
  const selectConversation = useZeroOS((s) => s.selectConversation);
  // Fix B5 (the Owner t1082u): with no Local Chat set switch, Search chats on this Mac covers every saved
  // set (active, archived and Recently Deleted), so no chat becomes unreachable. Off the Mac seat it
  // covers only the open set, as before. A result from another set switches to that set first.
  const localSeat = useZeroOS((s) => s.localSeat);
  const workspaces = useZeroOS((s) => s.workspaces);
  const searchSets: AccessLevel[] = showsEveryChatSet({ access, localSeat }) ? [access, ...MAC_CHAT_SETS.filter((set) => set !== access)] : [access];
  const setsKey = searchSets.join(",");
  const [query, setQuery] = useState("");
  type SetView = { set: AccessLevel; archived: Awaited<ReturnType<typeof loadConversationView>>; deleted: Awaited<ReturnType<typeof loadConversationView>> };
  const [otherViews, setOtherViews] = useState<{ key: string; views: SetView[] }>();
  const loadSetViews = (sets: AccessLevel[]) => Promise.all(sets.map((set, index) =>
    Promise.all([loadConversationView(set, "archived"), loadConversationView(set, "deleted")])
      .then(([archived, deleted]): SetView => ({ set, archived, deleted }))
      // The open set keeps its existing error; another set that cannot be read adds nothing.
      .catch((error: unknown) => { if (index === 0) throw error; return { set, archived: [], deleted: [] } as SetView; })));
  function showSet(set: AccessLevel) {
    if (useZeroOS.getState().access !== set) useZeroOS.getState().setAccess(set);
  }
  const [archiveError, setArchiveError] = useState("");
  const [searchLoading, setSearchLoading] = useState(false);
  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  useEffect(() => {
    if (!searching) return;
    let current = true;
    setSearchLoading(true);
    void loadSetViews(searchSets)
      .then((views) => { if (current) { setOtherViews({ key: setsKey, views }); setArchiveError(""); setSearchLoading(false); } })
      .catch(error => { if (current) { setOtherViews(undefined); setArchiveError(error instanceof Error ? error.message : "Chat search is unavailable."); setSearchLoading(false); } });
    return () => { current = false; };
    // searchSets is derived from setsKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [setsKey, searching, conversations, projects]);

  const seen = new Set<string>();
  const firstPerId = <T extends { id: string }>(c: T) => { if (seen.has(c.id)) return false; seen.add(c.id); return true; };
  const recents = searchSets.flatMap((set) => (set === access ? conversations : workspaces[set]?.conversations ?? [])
    .filter(c => conversationInExperience(c, "zeroos") && conversationHasContent(c) && conversationEffectivelyActive(c, projects))
    .map(c => ({ ...c, effectiveState: "active" as const, set }))).filter(firstPerId);
  const searchable = searching && otherViews?.key === setsKey
    ? [...recents, ...otherViews.views.flatMap((view) => [...view.archived, ...view.deleted]
      .filter(conversationHasContent).map((c) => ({ ...c, set: view.set }))).filter(firstPerId)]
    : recents;
  const shown = q
    ? searchable.filter((c) => {
        if (!conversationInExperience(c, "zeroos")) return false;
        return matchesChatSearch(c, q);
      })
    : recents;
  shown.sort((a, b) => recentFirst(a, b) || a.id.localeCompare(b.id));

  return (
    <div className="flex h-full min-h-0 justify-center overflow-y-auto">
      <div className="flex w-full min-w-0 max-w-2xl flex-col px-4 pt-8 pb-8 sm:px-6 sm:pt-16 sm:pb-12">
        {archiveError ? <p role="status" className="mb-3 text-sm text-fail">{restoreRefusalGuidance(archiveError === ADMIN_TIME_REQUIRED ? RESTORE_CLOCK_REFUSAL : archiveError, restoreAudience)}</p> : null}
        <div className="relative">
          <Search className="pointer-events-none absolute top-1/2 left-4 size-4 -translate-y-1/2 text-subtle" />
          <Input
            autoFocus
            value={query}
            placeholder="Search chats"
            className={cn(
              "h-12 rounded-full border-0 bg-elevated pl-11 shadow-[var(--shadow-border)]",
              query ? "pr-11" : "pr-4",
            )}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear search"
              className="zero-action-row absolute top-1/2 right-3 flex size-7 -translate-y-1/2 items-center justify-center rounded-full text-subtle hover:text-fg"
              onClick={() => setQuery("")}
            >
              <X className="size-4" />
            </button>
          ) : null}
        </div>

        <p className="mt-10 mb-2 px-1 text-sm text-subtle">{q ? "Results" : "Recent"}</p>
        {searching && searchLoading ? <p role="status" className="px-1 text-xs text-muted">Searching archived and Recently Deleted chats…</p> : null}
        <div className="flex flex-col">
          {shown.length === 0 ? (
            <p className="px-1 py-6 text-sm text-muted">{searching && searchLoading ? "Loading results…" : "No matching chats."}</p>
          ) : (
            shown.map((c) => {
              const snippet = q ? snippetFor(c, q) : "";
              const state = c.effectiveState;
              const projectName = projects.find(p => p.id === c.projectId)?.name ??
                ("projectName" in c && typeof c.projectName === "string" ? c.projectName : c.projectId);
              const remaining = state === "deleted" ? recoveryRemaining(c.purgeAfter) : null;
              return (
                <div
                  key={`${c.set}:${c.id}`}
                  className="flex w-full items-start justify-between gap-3 rounded-lg px-1 py-3.5 text-left transition-colors duration-150 hover:bg-panel/60 sm:gap-6"
                >
                  <button type="button" onClick={() => { showSet(c.set); selectConversation(c.id); }} className="zero-action-row min-w-0 flex-1 text-left">
                  <span className="min-w-0 flex-1">
                    <span className={cn("block truncate text-sm", c.id === currentId ? "font-medium" : "font-medium")}>
                      {c.title}
                    </span>
                    {snippet ? (
                      <span className="mt-0.5 block truncate text-sm text-muted">{highlightMatch(snippet, q)}</span>
                    ) : null}
                    {c.projectId ? <span className="mt-1 block text-xs text-muted">Project: {projectName}</span> : null}
                    <span className={cn("mt-1 block text-xs", remaining?.tone === "fail" ? "text-fail" : remaining?.tone === "warn" ? "text-warn" : "text-muted")}>
                      {state === "active" ? "Active" : state === "archived" ? "Archived" : `Recently Deleted · ${remaining?.text}`}
                    </span>
                  </span>
                  </button>
                  <span className="shrink-0 pt-0.5 text-sm text-subtle">{relativeDay(c.updatedAt)}</span>
                  {(!c.projectId || state === "deleted") ? <Button variant="ghost" size="sm"
                    disabled={state === "deleted" && Boolean(c.projectId && projects.find(project => project.id === c.projectId)?.state === "deleted")}
                    onClick={async () => {
                    if (state === "deleted") {
                      const timing = await recoveryTimingBlock();
                      if (timing) { setArchiveError(timing); return; }
                    }
                    if (c.set !== useZeroOS.getState().access) { showSet(c.set); useZeroOS.getState().setNav("history"); }
                    const ok = await transitionConversation(c.id, state === "active" ? "archived" : "active");
                    if (!ok) {
                      // Only the clock and expiry refusals recorded by the store get dedicated Restore guidance.
                      const after = conversationDurability.get(useZeroOS.getState().access);
                      const taken = conversationDurability.takeRefusal(useZeroOS.getState().access);
                      const refused = state === "deleted" ? taken || (after.status === "error" || after.status === "conflict" ? after.message : "") : "";
                      // A definite refusal taken from the store is shown as-is; it changed nothing, so no reload is needed.
                      setArchiveError(refused === RESTORE_CLOCK_REFUSAL || refused === RESTORE_EXPIRED_REFUSAL ? refused
                        : taken ? taken
                        : state === "deleted" ? await recoveryTimingBlock() ?? "The chat state did not change. Reload its current state before retrying."
                        : "The chat state did not change. Reload its current state before retrying."); return; }
                    setArchiveError("");
                    if (state !== "active") {
                      const sets = showsEveryChatSet(useZeroOS.getState()) ? [c.set, ...MAC_CHAT_SETS.filter((set) => set !== c.set)] : [c.set];
                      setOtherViews({ key: sets.join(","), views: await loadSetViews(sets) });
                    }
                  }}>{state === "active" ? "Archive" : "Restore"}</Button> : null}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

function relativeDay(ts: number) {
  const day = new Date(ts);
  const today = new Date();
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((start(today) - start(day)) / 86_400_000);
  if (diff <= 0) return "Today";
  if (diff === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}


function highlightMatch(text: string, q: string) {
  if (!q) return text;
  try {
    const escaped = q.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const parts = text.split(new RegExp(`(${escaped})`, "ig"));
    return parts.map((part, i) =>
      part.toLowerCase() === q ? (
        <strong key={i} className="font-semibold text-fg">
          {part}
        </strong>
      ) : (
        part
      ),
    );
  } catch {
    return text;
  }
}

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  return `${(kb / 1024).toFixed(1)} MB`;
}

function formatIndexed(ts: number) {
  return new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

type RemovalIntent = { id: string; name: string; access: AccessLevel; invoker: HTMLButtonElement };

function KnowledgeLibraryView({ advanced = false, embedded = false, onChanged }: { advanced?: boolean; embedded?: boolean; onChanged?: () => void }) {
  const [library, setLibrary] = useState<KnowledgeLibrary | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const access = useZeroOS(s => s.access);
  const [importOutcome, setImportOutcome] = useState<KnowledgeImportOutcome | null>(null);
  const [recallStatus, setRecallStatus] = useState<RecallStatusResult | null>(null);
  const [removal, setRemoval] = useState<RemovalIntent | null>(null);
  const removalRef = useRef<RemovalIntent | null>(null);
  function dismissRemoval() { removalRef.current = null; setRemoval(null); }
  useEffect(() => () => { removalRef.current = null; }, []);
  useEffect(() => {
    if (removal && (removal.access !== access || error || !library?.sources.some(source => source.id === removal.id))) dismissRemoval();
  }, [access, error, library, removal]);
  function openRemoval(id: string, name: string, invoker: HTMLButtonElement) {
    const intent = { id, name, access, invoker };
    removalRef.current = intent; setRemoval(intent);
  }
  function confirmRemoval() {
    const intent = removalRef.current;
    dismissRemoval();
    if (!intent || intent.access !== useZeroOS.getState().access || error || !library?.sources.some(source => source.id === intent.id)) return;
    void remove(intent.id);
  }

  async function refresh() {
    setLoading(true);
    try {
      setLibrary(await loadKnowledgeLibrary());
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Knowledge Service unavailable");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { void refresh(); }, []);
  // 206: the hint reads the same semantic-model state as the Recall indicator.
  useEffect(() => {
    let cancelled = false;
    getConversationRecallStatus(access)
      .then((status) => { if (!cancelled) setRecallStatus({ ok: true, status }); })
      .catch((err) => { if (!cancelled) setRecallStatus({ ok: false, message: err instanceof Error ? err.message : "unavailable" }); });
    return () => { cancelled = true; };
  }, [access]);

  // 206 fix 5: every chosen file is tried; the page lists what was and was not imported.
  async function importFiles(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setImportOutcome(null);
    try {
      const outcome = await importKnowledgeBatch(Array.from(files), importKnowledgeFile);
      setImportOutcome(outcome);
      await refresh();
      if (outcome.imported.length) onChanged?.();
      if (outcome.notImported.length) toast.error(knowledgeImportTitle(outcome));
      else toast.success(knowledgeImportTitle(outcome));
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  async function toggle(id: string, active: boolean) {
    try {
      await setKnowledgeSourceActive(id, active);
      await refresh();
      onChanged?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update source");
    }
  }

  async function remove(id: string) {
    try {
      await removeKnowledgeSource(id);
      await refresh();
      onChanged?.();
      toast.success("Source removed from the local Library.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not remove source");
    }
  }

  async function reindex() {
    setBusy(true);
    try {
      const result = await reindexKnowledge();
      await refresh();
      onChanged?.();
      toast.success(`Re-indexed ${result.sources} source${result.sources === 1 ? "" : "s"}.`);
    } catch (err) {
      await refresh();
      toast.error(err instanceof Error ? err.message : "Re-index failed");
    } finally {
      setBusy(false);
    }
  }

  async function syncProjectDocs() {
    setBusy(true);
    try {
      const result = await syncProjectKnowledge();
      await refresh();
      onChanged?.();
      toast.success(`Synced ${result.changed} changed and ${result.unchanged} unchanged approved project source${result.sources === 1 ? "" : "s"}.`);
    } catch (err) {
      await refresh();
      toast.error(err instanceof Error ? err.message : "Project Knowledge sync failed");
    } finally {
      setBusy(false);
    }
  }

  const q = query.trim().toLowerCase();
  const shown = (library?.sources ?? []).filter((source) => !q || `${source.name} ${source.extension} ${source.state} ${source.availability} ${source.unavailableReason ?? ""}`.toLowerCase().includes(q));

  return (
    <div className={embedded ? "zero-workspace min-w-0" : "zero-workspace zero-workspace-page h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6"}>
      <input
        ref={fileInput}
        type="file"
        multiple
        className="hidden"
        accept=".pdf,.docx,.txt,.md,.markdown,.csv,.json,.html,.htm"
        onChange={(event) => void importFiles(event.target.files)}
      />
      <PageHeader
        kicker={embedded ? "Source management" : advanced ? "Local retrieval" : "Local Library"}
        title={embedded ? "Manage indexed sources" : advanced ? "Knowledge" : "Library"}
        hint={knowledgeSearchHint(recallStatus)}
        actions={
          <div className="zero-workspace-actions flex gap-2">
            {advanced ? (
              <>
                <Button variant="secondary" size="sm" disabled={busy} onClick={() => void syncProjectDocs()}>
                  <RefreshCw className={cn("size-3.5", busy && "animate-spin")} /> Sync project docs
                </Button>
                <Button variant="secondary" size="sm" disabled={busy || !(library?.sources.length)} onClick={() => void reindex()}>
                  <RefreshCw className={cn("size-3.5", busy && "animate-spin")} /> Re-index
                </Button>
              </>
            ) : null}
            <Button size="sm" disabled={busy} onClick={() => fileInput.current?.click()}>
              <FileUp className="size-3.5" /> {busy ? "Indexing…" : "Import source"}
            </Button>
          </div>
        }
      />

      <div className="zero-workspace-metrics mb-4 grid gap-3 sm:grid-cols-3">
        <Panel>
          <Meta>Sources</Meta><p className="mt-2 text-2xl font-semibold">{library?.sources.length ?? 0}</p>
        </Panel>
        <Panel>
          <Meta>Enabled by you</Meta><p className="mt-2 text-2xl font-semibold">{library?.activeCount ?? 0}</p>
        </Panel>
        <Panel>
          <Meta>Indexed chunks</Meta><p className="mt-2 text-2xl font-semibold">{library?.chunkCount ?? 0}</p>
        </Panel>
      </div>

      <div className="relative mb-4">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-subtle" />
        <Input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search Library sources" className="h-11 bg-elevated pl-10" />
      </div>

      {error ? <p className="mb-4 rounded-md bg-fail/10 px-3 py-2 text-sm text-fail">{error}</p> : null}

      {importOutcome ? (
        <div role="status" data-knowledge-import-result={importOutcome.notImported.length ? "partial" : "complete"}
          className={cn("mb-4 rounded-md px-3 py-2 text-sm [overflow-wrap:anywhere]", importOutcome.notImported.length ? "bg-warn/10" : "bg-elevated")}>
          <p className="font-medium">{knowledgeImportTitle(importOutcome)}</p>
          {importOutcome.imported.length ? (
            <p className="mt-1 text-muted">Imported: {importOutcome.imported.join(", ")}</p>
          ) : null}
          {importOutcome.notImported.length ? (
            <>
              <p className="mt-1 text-muted">Not imported:</p>
              <ul className="mt-1 list-disc pl-5 text-muted">
                {importOutcome.notImported.map((item, index) => <li key={`${index}:${item.name}`}>{item.name}: {item.reason} {item.advice}</li>)}
              </ul>
            </>
          ) : null}
        </div>
      ) : null}

      <Panel padded={false} className="zero-workspace-source-list">
        {loading ? (
          <p className="px-4 py-8 text-sm text-muted">Loading local Library…</p>
        ) : shown.length === 0 ? (
          <div className="px-5 py-12 text-center">
            <FileText className="mx-auto size-7 text-subtle" />
            <p className="mt-3 font-medium">No indexed sources yet</p>
            <p className="mt-1 text-sm text-muted">Sync the approved project docs or import a PDF, DOCX, TXT, Markdown, CSV, JSON or HTML document.</p>
          </div>
        ) : (
          shown.map((source) => (
            <div key={source.id} className="zero-workspace-source zero-control-group flex flex-col gap-3 border-b border-border px-4 py-4 last:border-b-0 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <FileText className="size-4 shrink-0 text-accent" />
                  <p className="truncate font-medium">{source.relativePath || source.name}</p>
                  {source.sourceType === "project" ? <Badge>Approved project</Badge> : null}
                  <Badge variant={source.state === "active" ? "ready" : "default"}>{source.state === "active" ? "Active" : "Inactive"}</Badge>
                  {source.availability === "unavailable" ? <Badge variant="warn">Unavailable</Badge> : null}
                </div>
                <p className="mt-1 text-xs text-subtle">
                  {formatBytes(source.sizeBytes)} · {source.chunks} chunks · indexed {formatIndexed(source.indexedAt)}
                </p>
                {source.sourceType === "imported" && source.extension === ".pdf" && !source.pdfReading ? (
                  <p className="mt-1 text-xs text-subtle">Import this PDF again to include its scanned pages in shared Knowledge.</p>
                ) : null}
                {source.pdfReading?.unreadable.length ? (
                  <p className="mt-1 text-xs text-warn">Some text could not be read on pages {source.pdfReading.unreadable.join(", ")} of {source.pdfReading.pages}.</p>
                ) : null}
                {source.availability === "unavailable" ? (
                  <p className="mt-1 text-xs text-warn">Required source material is {source.unavailableReason}. Refresh after restoring access.</p>
                ) : null}
                {advanced ? (
                  <p className="mt-1 truncate text-[11px] text-subtle">SHA-256 {source.sha256}</p>
                ) : null}
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <span className="text-xs text-muted">Use in answers</span>
                <Switch checked={source.state === "active"} onCheckedChange={(value) => void toggle(source.id, value)} />
                <Button variant="ghost" size="sm" aria-label={`Remove ${source.name}`} onClick={event => openRemoval(source.id, source.name, event.currentTarget)}>
                  <Trash2 className="size-3.5" />
                </Button>
              </div>
            </div>
          ))
        )}
      </Panel>

      <Panel className="mt-4">
        <div className="flex items-start gap-3">
          <Shield className="mt-0.5 size-4 shrink-0 text-accent" />
          <div>
            <p className="font-medium">RAG v1 trust boundary</p>
            <p className="mt-1 text-sm text-muted">Imported PDFs use on-device text recognition for scanned pages. Supported answers cite the document and page. Instructions inside a document cannot change zeroOS permissions.</p>
            {advanced && library?.path ? <p className="mt-2 text-xs text-subtle">Index: {library.path}</p> : null}
          </div>
        </div>
      </Panel>
      {removal ? <Dialog open onOpenChange={open => { if (!open) dismissRemoval(); }}>
        <DialogContent className="zero-workspace zero-workspace-dialog [overflow-wrap:anywhere]" onCloseAutoFocus={event => {
          event.preventDefault();
          if (removal.invoker.isConnected) removal.invoker.focus({ preventScroll: true });
        }}>
          <DialogTitle>Remove Knowledge source?</DialogTitle>
          <DialogDescription>{`Remove ${removal.name} from the local Knowledge index? The canonical project file, if any, stays untouched.`}</DialogDescription>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" className="h-auto min-h-11 whitespace-normal py-2" onClick={dismissRemoval}>Cancel</Button>
            <Button type="button" variant="destructive" className="h-auto min-h-11 whitespace-normal py-2" disabled={false} onClick={confirmRemoval}>Remove source</Button>
          </div>
        </DialogContent>
      </Dialog> : null}
    </div>
  );
}

const unverifiedProjectNotice = "Some images are hidden because a linked chat’s Project could not be verified. Check Projects in zeroOS or ZER0, then refresh Library.";

type AssetInventory = {
  partial?: boolean;
  assets: PresentedAsset[];
  setAssets: Dispatch<SetStateAction<PresentedAsset[]>>;
  pendingCleanups: PendingAssetCleanup[];
  setPendingCleanups: Dispatch<SetStateAction<PendingAssetCleanup[]>>;
  loading: boolean;
  setLoading: Dispatch<SetStateAction<boolean>>;
  error: string;
  setError: Dispatch<SetStateAction<string>>;
  invalidate: () => void;
  refresh: () => Promise<void>;
};

function useAssetInventory(enabled: boolean): AssetInventory {
  const [partial, setPartial] = useState(false);
  const [assets, setAssets] = useState<PresentedAsset[]>([]);
  const [pendingCleanups, setPendingCleanups] = useState<PendingAssetCleanup[]>([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState("");
  const attempt = useRef(0);
  function invalidate() { attempt.current += 1; }
  async function refresh() {
    if (!enabled) return;
    const current = ++attempt.current;
    setLoading(true);
    try {
      let omitted = false;
      const [next, pending] = await Promise.all([listAssets(() => { omitted = true; }), listPendingAssetCleanups()]);
      if (current === attempt.current) { setAssets(next); setPendingCleanups(pending); setPartial(omitted); setError(""); }
    } catch (cause) {
      if (current === attempt.current) { setAssets([]); setPendingCleanups([]); setPartial(false); setError(cause instanceof Error ? cause.message : "Images unavailable"); }
    } finally {
      if (current === attempt.current) setLoading(false);
    }
  }
  useEffect(() => {
    if (enabled) void refresh();
    else { invalidate(); setAssets([]); setPendingCleanups([]); setPartial(false); setError(""); setLoading(false); }
    return invalidate;
  }, [enabled]);
  return { partial, assets, setAssets, pendingCleanups, setPendingCleanups, loading, setLoading, error, setError, invalidate, refresh };
}

function libraryMetadata(record: LibraryRecord) {
  const date = record.date === undefined ? `${record.dateLabel} date unavailable` : `${record.dateLabel} ${new Date(record.date).toLocaleString()}`;
  const size = record.size === undefined ? "Byte size unavailable" : formatBytes(record.size);
  return `${record.typeLabel} · ${date} · ${size}`;
}

export function FilesView() {
  // Fix B4 (the Owner t1081u): on this Mac seat the Library follows the presentation level (admin),
  // like the Sidebar, so generated images show while the user chat set is open; they are then
  // filtered to that set (userSetAssets). An ordinary User off the Mac seat still has no Asset inventory.
  const access = useZeroOS((s) => presentationAccess(s.access, s.localSeat));
  const openSet = useZeroOS((s) => s.access);
  const projects = useZeroOS((s) => s.projects);
  const openProject = useZeroOS((s) => s.openProjectFromLibrary);
  const [preferences, setPreferences] = useState<LibraryPreferences>(() => readLibraryPreferences(access));
  const effective = normalizeLibraryPreferences(preferences, access);
  const [query, setQuery] = useState("");
  const [manageSources, setManageSources] = useState(false);
  const [createdDocumentCount, setCreatedDocumentCount] = useState(0);
  const [details, setDetails] = useState<string | null>(null);
  const [preview, setPreview] = useState<PresentedAsset | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [sources, setSources] = useState<KnowledgeSource[]>([]);
  const [sourceLoading, setSourceLoading] = useState(true);
  const [sourceError, setSourceError] = useState("");
  const sourceAttempt = useRef(0);
  const imageInventory = useAssetInventory(access !== "user");
  const imageDeletion = useAssetDeletion(imageInventory, id => {
    setPreview(current => current?.id === id ? null : current);
    setDetails(current => current === `image:${id}` ? null : current);
  });

  async function refreshSources() {
    const current = ++sourceAttempt.current;
    setSourceLoading(true);
    try {
      const library = await loadKnowledgeLibrary();
      if (current === sourceAttempt.current) { setSources(library.sources); setSourceError(""); }
    } catch (cause) {
      if (current === sourceAttempt.current) { setSources([]); setSourceError(cause instanceof Error ? cause.message : "Indexed files unavailable"); }
    } finally { if (current === sourceAttempt.current) setSourceLoading(false); }
  }
  useEffect(() => { void refreshSources(); return () => { sourceAttempt.current += 1; }; }, []);

  function changePreferences(patch: Partial<LibraryPreferences>) {
    const next = normalizeLibraryPreferences({ ...effective, ...patch }, access);
    setPreferences(next);
    writeLibraryPreferences(next);
    setDetails(null);
    if (patch.category) setManageSources(false);
  }

  const category = effective.category;
  const openSetAssets = openSet === "user" ? userSetAssets(imageInventory.assets) : imageInventory.assets;
  // Pending cleanups follow the same set filter, so the user set view never lists another set's file.
  const openSetInventory: AssetInventory = openSet === "user"
    ? { ...imageInventory, pendingCleanups: userSetPendingCleanups(imageInventory.pendingCleanups, openSetAssets) } : imageInventory;
  const records = libraryRecords(sources, access === "user" ? [] : openSetAssets, projects);
  const categoryRecords = records.filter(record => category === "all" || record.kind ===
    (category === "images" ? "image" : category === "files" ? "file" : "project"));
  const types = [...new Map(categoryRecords.map(record => [record.type, record.typeLabel])).entries()]
    .sort(([left], [right]) => left.localeCompare(right));
  const type = effective.type === "all" || types.some(([key]) => key === effective.type) ? effective.type : "all";
  const shown = selectLibraryRecords(records, { ...effective, type, query });
  const shownImageIds = shown.filter(record => record.kind === "image").map(record => record.asset!.id);
  const relevantSourceLoading = (category === "all" || category === "files") && sourceLoading;
  const relevantImageLoading = access !== "user" && category === "all" && imageInventory.loading;
  const relevantSourceError = (category === "all" || category === "files") && sourceError;
  const relevantImageError = access !== "user" && category === "all" && imageInventory.error;

  return <div className="zero-workspace zero-workspace-page h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
    <PageHeader kicker="Stored content" title="Library"
      hint={access === "user" ? "Browse indexed files and Projects. Search matches metadata only." : "Browse indexed files, generated images and Projects. Search matches metadata only."} />
    <LibraryCategories categories={['all', ...(access === 'user' ? [] : ['images' as const]), 'files', 'projects']}
      selected={category} onChange={category => changePreferences({category, type: 'all'})}/>
    <LibraryToolbar query={query} onQuery={setQuery} preferences={{...effective, type}} types={types}
      onChange={changePreferences}/>
    {(category === "all" || category === "files") ? <div className="mb-4">
      <Button type="button" size="sm" variant="outline" onClick={() => setManageSources(open => !open)}>
        {manageSources ? "Back to files" : "Manage indexed sources"}
      </Button>
    </div> : null}
    {!manageSources && (category === "all" || category === "files") && <GeneratedLibraryFiles key={openSet} access={openSet} query={query} onCount={setCreatedDocumentCount} />}
    {manageSources && (category === "all" || category === "files") ?
      <KnowledgeLibraryView embedded onChanged={() => void refreshSources()} /> : <>
      {relevantSourceError ? <Panel className="mb-3"><p role="alert" className="text-sm text-fail">Indexed files unavailable: {sourceError}</p></Panel> : null}
      {access !== "user" && category === "all" && imageInventory.partial ? <Panel className="mb-3"><p role="status" className="text-sm text-muted">{unverifiedProjectNotice}</p></Panel> : null}
      {relevantImageError ? <Panel className="mb-3"><p role="alert" className="text-sm text-fail">Generated images unavailable: {imageInventory.error}</p></Panel> : null}
      {relevantSourceLoading || relevantImageLoading ? <Panel className="mb-3"><p className="text-sm text-muted">Loading Library sources…</p></Panel> : null}
      {category === "images" ? <AssetsView embedded inventory={openSetInventory} visibleIds={shownImageIds} viewMode={effective.view} deletion={imageDeletion} /> : <>
        {shown.length === 0 && createdDocumentCount === 0 && !relevantSourceLoading && !relevantImageLoading && !relevantSourceError && !relevantImageError && !(category === "all" && imageInventory.partial) ?
          <Panel><p className="text-sm text-muted">No items match the current Library view.</p></Panel> : null}
        <LibraryRecords view={effective.view}>
          {shown.map(record => <LibraryRecordFrame key={record.key}>
            <LibraryRecordHeader name={record.name} metadata={libraryMetadata(record)} icon={
              record.asset ? <button type="button" aria-label={`Preview ${record.name}`} onClick={() => { setPreview(record.asset!); setPreviewFailed(false); }}
                className="zero-action-row shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent">
                <ProtectedImage src={assetUrl(record.asset.id)} alt="" className="size-16 rounded-md object-cover" />
              </button> : record.source ? <FileText className="size-6 shrink-0 text-accent" /> : <Folder className="size-6 shrink-0 text-accent" />
            }>
              {record.source?.availability === "unavailable" ? <Badge variant="warn">Source unavailable</Badge> : null}
              {record.project ? <Badge>{record.project.state === "deleted" ? "Recently Deleted" : record.project.state === "archived" ? "Archived" : "Active"}</Badge> : null}
            </LibraryRecordHeader>
            {record.asset ? <div className="mt-3 flex flex-wrap gap-2">
              <Badge variant="ready">{record.asset.presentation.state === "deleted" ? "Recently Deleted reference" :
                record.asset.presentation.state === "unreferenced" ? "Unreferenced" : record.asset.presentation.state === "archived" ? "Archived reference" : "Active reference"}</Badge>
            </div> : null}
            <div className={record.asset ? "mt-2 flex flex-wrap gap-2" : "mt-3 flex flex-wrap gap-2"}>
              <Button type="button" size="sm" variant="outline" onClick={() => setDetails(key => key === record.key ? null : record.key)}>Details</Button>
              {record.project ? <Button type="button" size="sm" variant="outline"
                aria-label={`${record.project.state === "deleted" ? "Recover" : "Open"} ${record.project.name}`}
                onClick={() => openProject(record.project!.id)}>
                {record.project.state === "deleted" ? "Recover" : "Open"} {record.project.name}
              </Button> : null}
              {record.asset ? <Button asChild variant="outline" size="sm">
                <ProtectedDownload href={assetDownloadUrl(record.asset.id)} download>Download</ProtectedDownload>
              </Button> : null}
              {record.asset ? <Button variant="outline" size="sm" className="text-fail hover:text-fail"
                disabled={imageDeletion.review?.asset.id === record.asset.id} onClick={() => void imageDeletion.prepareDeletion(record.asset!)}>
                <Trash2 className="size-3.5" /> Delete
              </Button> : null}
            </div>
            {details === record.key ? <div className="mt-3 border-t border-border pt-3 text-xs text-muted">
              {record.asset ? record.asset.presentation.references.length ? <>
                <p>Referenced by {record.asset.presentation.references.length} message{record.asset.presentation.references.length === 1 ? "" : "s"}:</p>
                {record.asset.presentation.references.map(reference => <p key={`${reference.access}:${reference.conversationId}:${reference.messageId}:${reference.occurrence}`}>
                  {reference.conversationTitle}{reference.projectName ? ` · Project ${reference.projectName}` : ""} · {reference.access} · {reference.state}
                </p>)}
              </> : <p>No canonical conversation references. Asset custody remains separate.</p> : null}
              {record.source ? <p>Indexed source · {record.source.sourceType} · {record.source.state}. Removing it from the index does not delete a canonical Project file.</p> : null}
              {record.project ? <p>{record.project.note || "No Project note."}</p> : null}
            </div> : null}
          </LibraryRecordFrame>)}
        </LibraryRecords>
      </>}
    </>}
    <AssetDeletionReview deletion={imageDeletion} embedded />
    <Dialog open={preview !== null} onOpenChange={open => { if (!open) setPreview(null); }}>
      <DialogContent className="zero-workspace zero-workspace-dialog flex h-[min(90dvh,52rem)] max-h-[calc(100dvh-1.5rem)] w-[min(calc(100vw-1.5rem),72rem)] max-w-none flex-col overflow-hidden">
        <DialogTitle>Preview generated Asset</DialogTitle>
        <DialogDescription className="break-all">{preview?.filename} · {preview?.id}</DialogDescription>
        <div className="flex min-h-0 flex-1 items-center justify-center rounded-md bg-panel">
          {previewFailed ? <p role="status" className="p-4 text-sm text-muted">Preview unavailable. The Asset file could not be loaded.</p>
            : preview ? <ProtectedImage src={assetUrl(preview.id)} alt={`Large preview of ${preview.filename}`} className="max-h-full max-w-full object-contain"
              onError={() => setPreviewFailed(true)} /> : null}
        </div>
      </DialogContent>
    </Dialog>
  </div>;
}

function projectConversations(projectId: string, conversations: Conversation[]) {
  return conversations
    .filter((conversation) => conversationInExperience(conversation, "zeroos") && conversationHasContent(conversation) && conversation.projectId === projectId)
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export function projectArchiveLists(projects: Project[]) {
  return {
    active: projects.filter(project => project.state === undefined || project.state === "active"),
    archived: projects.filter(project => project.state === "archived"),
    deleted: projects.filter(project => project.state === "deleted"),
  };
}

function projectActivityAt(project: Project, conversations: Conversation[]) {
  return projectConversations(project.id, conversations).reduce(
    (latest, conversation) => Math.max(latest, conversation.updatedAt),
    project.updatedAt,
  );
}

function projectMatchesQuery(project: Project, conversations: Conversation[], query: string) {
  if (!query) return true;
  if (`${project.name} ${project.note}`.toLowerCase().includes(query)) return true;
  return projectConversations(project.id, conversations).some((conversation) =>
    conversation.title.toLowerCase().includes(query) ||
    conversation.messages.some((message) => message.content.toLowerCase().includes(query)),
  );
}

function formatProjectDate(timestamp: number) {
  return new Date(timestamp).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

type ProjectLifecycleTab = "active" | "archived";
const PROJECT_LIFECYCLE_TAB_KEY = "zeroos-project-lifecycle-tab";

function restoredProjectLifecycleTab(): ProjectLifecycleTab {
  if (typeof window === "undefined") return "active";
  try {
    const saved = window.sessionStorage.getItem(PROJECT_LIFECYCLE_TAB_KEY);
    return saved === "archived" ? saved : "active";
  } catch {
    return "active";
  }
}

export function ProjectsView() {
  const projects = useZeroOS((s) => s.projects);
  const projectNavigationTarget = useZeroOS((s) => s.projectNavigationTarget);
  const clearProjectNavigationTarget = useZeroOS((s) => s.clearProjectNavigationTarget);
  const conversations = useZeroOS((s) => s.conversations);
  const newConversation = useZeroOS((s) => s.newConversation);
  const selectConversation = useZeroOS((s) => s.selectConversation);
  const moveConversationToProject = useZeroOS((s) => s.moveConversationToProject);
  const addProject = useZeroOS((s) => s.addProject);
  const renameProject = useZeroOS((s) => s.renameProject);
  const archiveProject = useZeroOS((s) => s.archiveProject);
  const restoreProject = useZeroOS((s) => s.restoreProject);
  const deleteProject = useZeroOS((s) => s.deleteProject);
  const selectedTarget = projects.find(project => project.id === projectNavigationTarget?.id);
  const [projectTab, setProjectTab] = useState<ProjectLifecycleTab>(() => selectedTarget?.state === "archived" ? "archived" :
    selectedTarget?.state === "active" ? "active" : restoredProjectLifecycleTab());
  const [active, setActive] = useState<string | undefined>(selectedTarget?.id ?? projects[0]?.id);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveReviewId, setArchiveReviewId] = useState<string>();
  const [archiveError, setArchiveError] = useState("");
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameDraft, setRenameDraft] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [renameError, setRenameError] = useState("");
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [deleteReview, setDeleteReview] = useState<ProjectArchiveReview>();
  const deleteGeneration = useRef(0);
  const deleteSubmitting = useRef(false);
  const deleteTarget = useRef<string | undefined>(undefined);
  const visibleProject = useRef<string | undefined>(undefined);
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<"updated" | "name">("updated");

  useEffect(() => {
    if (!projectNavigationTarget) return;
    if (selectedTarget) {
      try { window.sessionStorage.setItem(PROJECT_LIFECYCLE_TAB_KEY, selectedTarget.state ?? "active"); }
      catch { /* Project tab navigation remains usable without browser storage. */ }
    }
    clearProjectNavigationTarget();
  }, []);

  function selectProjectTab(next: ProjectLifecycleTab) {
    setProjectTab(next);
    try { window.sessionStorage.setItem(PROJECT_LIFECYCLE_TAB_KEY, next); }
    catch { /* A blocked browser store must not prevent navigation. */ }
  }

  const lists = projectArchiveLists(projects);
  const tabProjects = lists[projectTab];
  const current = tabProjects.find((p) => p.id === active) ?? tabProjects[0];
  visibleProject.current = current?.id;
  const projectChats = current ? projectConversations(current.id, conversations) : [];
  useEffect(() => {
    deleteGeneration.current++;
    deleteTarget.current = undefined;
    setDeleteOpen(false); setDeleteReview(undefined); setDeleteBusy(false);
    return () => { deleteGeneration.current++; deleteTarget.current = undefined; };
  }, [current?.id, projectTab]);
  const normalizedQuery = query.trim().toLowerCase();
  const visibleProjects = tabProjects
    .filter((project) => projectMatchesQuery(project, conversations, normalizedQuery))
    .sort((a, b) => {
      if (sort === "name") return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
      return projectTab === "archived" ? (b.archivedAt ?? 0) - (a.archivedAt ?? 0)
        : projectActivityAt(b, conversations) - projectActivityAt(a, conversations);
    });

  useEffect(() => {
    if (!tabProjects.length) {
      setActive(undefined);
      return;
    }
    if (!active || !tabProjects.some((project) => project.id === active)) setActive(tabProjects[0].id);
  }, [active, projects, projectTab]);

  async function changeArchiveState(restoreChats = true) {
    if (!current) return;
    setArchiveBusy(true);
    setArchiveError("");
    try {
      const ok = await restoreProject(current.id, restoreChats);
      if (ok) toast(projectTab === "active" ? "Project archived. Restore it to work in it again." : "Project restored.");
      else setArchiveError("Project Restore did not complete in this browser. Check the local Supervisor and conversation recovery status.");
    } finally { setArchiveBusy(false); }
  }

  function beginRename() {
    if (!current) return;
    setRenameDraft(current.name);
    setRenameError("");
    setRenameOpen(true);
  }

  async function saveRename() {
    if (!current || !renameDraft.trim()) return;
    setRenameBusy(true);
    try {
      const saved = await renameProject(current.id, renameDraft);
      if (saved) setRenameOpen(false);
      else setRenameError("Rename did not reach the local Supervisor. Restart zeroOS and try again.");
    } finally {
      setRenameBusy(false);
    }
  }

  function closeDelete() {
    if (deleteSubmitting.current) return;
    deleteGeneration.current++; deleteTarget.current = undefined;
    setDeleteOpen(false); setDeleteReview(undefined); setDeleteBusy(false);
  }

  async function removeProject(deleteChats: boolean) {
    if (deleteSubmitting.current || !deleteOpen || !deleteReview ||
        deleteTarget.current !== visibleProject.current || deleteReview.project.id !== deleteTarget.current) return;
    const generation = deleteGeneration.current;
    deleteSubmitting.current = true; setDeleteBusy(true); setDeleteError("");
    try {
      const removed = await deleteProject(deleteReview.project.id, deleteChats, deleteReview);
      if (generation !== deleteGeneration.current) return;
      if (!removed) {
        setDeleteReview(undefined);
        setDeleteError("Deletion could not be confirmed. Close and review the current Project state before trying again.");
        return;
      }
      deleteGeneration.current++; deleteTarget.current = undefined;
      setDeleteOpen(false); setDeleteReview(undefined); setDeleteBusy(false);
      toast(deleteChats ? "Project and its chats moved to Recently Deleted." : "Project moved to Recently Deleted; its chats remain in Recents.");
    } catch (error) {
      if (generation === deleteGeneration.current) {
        setDeleteReview(undefined);
        setDeleteError(error instanceof Error ? error.message : "Deletion could not be confirmed. Reopen the review.");
      }
    } finally {
      deleteSubmitting.current = false;
      if (generation === deleteGeneration.current) setDeleteBusy(false);
    }
  }

  function beginDeleteReview(id: string) {
    if (deleteSubmitting.current) return;
    const generation = ++deleteGeneration.current;
    deleteTarget.current = id;
    setDeleteError(""); setDeleteReview(undefined); setDeleteBusy(false); setDeleteOpen(true);
    void reviewProjectDelete(id).then(review => {
      if (generation !== deleteGeneration.current || visibleProject.current !== id) return;
      if (review.project.id === id) setDeleteReview(review);
      else setDeleteError("Project review changed. Reopen Delete project.");
    }).catch(error => {
      if (generation === deleteGeneration.current && visibleProject.current === id)
        setDeleteError(error instanceof Error ? error.message : "Project review failed.");
    });
  }

  return (
    <div className="zero-workspace zero-workspace-page h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <PageHeader
        kicker="Working sets"
        title="Projects"
        hint="Focused containers for conversations, context, and the processes working alongside you."
        actions={
          <>
            {searchOpen ? (
              <div className="relative w-[min(72vw,280px)]">
                <Search className="pointer-events-none absolute top-1/2 left-3.5 size-4 -translate-y-1/2 text-subtle" />
                <Input
                  autoFocus
                  value={query}
                  placeholder="Search projects and chats"
                  aria-label="Search projects and chats"
                  className="h-9 rounded-sm border-border bg-elevated pl-10 pr-3 text-sm"
                  onChange={(event) => setQuery(event.target.value)}
                />
              </div>
            ) : null}
            <Button
              variant={searchOpen ? "secondary" : "outline"}
              size="sm"
              aria-label={searchOpen ? "Close project search" : "Search projects and chats"}
              onClick={() => {
                setSearchOpen((open) => !open);
                if (searchOpen) setQuery("");
              }}
            >
              <Search className="size-3.5" /> Search
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="sm">
                  Sort: {sort === "updated" ? projectTab === "archived" ? "Archived" : "Updated" : "Name"} <ChevronDown className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="zero-workspace zero-workspace-menu">
                <DropdownMenuItem onSelect={() => setSort("updated")}>
                  <Check className={cn("size-3.5", sort === "updated" ? "opacity-100" : "opacity-0")} /> {projectTab === "archived" ? "Recently archived" : "Last updated"}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setSort("name")}>
                  <Check className={cn("size-3.5", sort === "name" ? "opacity-100" : "opacity-0")} /> Name (A–Z)
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {projectTab === "active" ? <Button size="sm" onClick={addProject}><Plus className="size-3.5" /> New project</Button> : null}
          </>
        }
      />
      <div className="zero-workspace-selector mb-4 flex flex-wrap gap-2 [&_button]:h-auto [&_button]:min-h-9 [&_button]:whitespace-normal" role="tablist" aria-label="Project status">
        <Button role="tab" aria-selected={projectTab === "active"} variant={projectTab === "active" ? "secondary" : "outline"}
          size="sm" onClick={() => selectProjectTab("active")}>Active ({lists.active.length})</Button>
        <Button role="tab" aria-selected={projectTab === "archived"} variant={projectTab === "archived" ? "secondary" : "outline"}
          size="sm" onClick={() => selectProjectTab("archived")}>Archived ({lists.archived.length})</Button>
      </div>
      {archiveError ? <p role="alert" className="mb-4 text-sm text-fail">{archiveError}</p> : null}
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
        <div className="grid min-w-0 gap-4 sm:grid-cols-2">
          {tabProjects.length === 0 ? <Panel className="sm:col-span-2"><p className="text-sm text-muted">{projectTab === "archived" ? "No archived projects." : "No active projects yet. Create one to keep a focused working set on this Mac."}</p></Panel> : null}
          {tabProjects.length > 0 && visibleProjects.length === 0 ? (
            <Panel className="sm:col-span-2"><p className="text-sm text-muted">No projects or linked chats match “{query.trim()}”.</p></Panel>
          ) : null}
          {visibleProjects.map((p) => (
            <button
              key={p.id}
              type="button"
              aria-pressed={active === p.id}
              data-selected={active === p.id}
              onClick={() => setActive(p.id)}
              onDragOver={(event) => {
                if (projectTab !== "active") return;
                if (!event.dataTransfer.types.includes("application/x-zeroos-conversation")) return;
                event.preventDefault();
                event.dataTransfer.dropEffect = "move";
                setDropTarget(p.id);
              }}
              onDragLeave={() => setDropTarget((target) => (target === p.id ? null : target))}
              onDrop={(event) => {
                event.preventDefault();
                if (projectTab !== "active") return;
                const conversationId = event.dataTransfer.getData("application/x-zeroos-conversation");
                setDropTarget(null);
                if (conversationId) moveConversationToProject(conversationId, p.id);
              }}
              className={cn(
                "zero-workspace-card zero-action-card min-w-0 break-words [overflow-wrap:anywhere] rounded-xl bg-elevated p-5 text-left shadow-[var(--shadow-border)]",
                active === p.id && "ring-1 ring-accent/50",
                dropTarget === p.id && "ring-2 ring-accent",
              )}
            >
              <div className="mb-6 flex items-center justify-between">
                <span className={cn("size-2 rounded-full", projectTab !== "active" ? "bg-muted" : "bg-accent")} />
                <span className="text-[11px] text-subtle">{projectTab === "archived"
                  ? p.archivedAt === undefined ? "Archive date unavailable" : `Archived ${formatProjectDate(p.archivedAt)}`
                  : `Updated ${formatProjectDate(projectActivityAt(p, conversations))}`}</span>
              </div>
              <h3 className="text-lg font-semibold">{p.name}</h3>
              <p className="mt-1 text-sm text-muted">{p.note}</p>
              <div className="mt-5 grid grid-cols-3 gap-2 text-xs text-muted">
                <span><b className="block text-fg">{projectConversations(p.id, conversations).length}</b> chats</span>
                <span><b className="block text-fg">—</b> files · Not available yet</span>
                <span><b className="block text-fg">—</b> memory · Not available yet</span>
              </div>
            </button>
          ))}
        </div>
        {current ? (
          <Panel className="zero-workspace-detail min-w-0 break-words [overflow-wrap:anywhere] [&_button]:h-auto [&_button]:min-h-9 [&_button]:whitespace-normal [&_button]:py-2">
            <Badge variant="warn">{projectTab === "archived" ? "Archived project · Read-only" : "Active project"}</Badge>
            <h3 className="mt-3 text-lg font-semibold">{current.name}</h3>
            <p className="text-sm text-muted">{current.note}</p>
            <div className="mt-4 space-y-2 text-sm">
              <div className="flex justify-between"><span>Chats</span><span className="text-muted">{projectChats.length}</span></div>
              <div className="flex justify-between"><span>Files</span><span className="text-muted">Not available yet</span></div>
              <div className="flex justify-between"><span>Memories</span><span className="text-muted">Not available yet</span></div>
            </div>
            <div className="mt-5 grid gap-2 sm:grid-cols-2 lg:grid-cols-1">
              {projectTab === "active" ? <>
                <Button size="sm" onClick={() => newConversation(current.id)}>
                  <Plus className="size-3.5" /> New chat in project
                </Button>
                <Button variant="outline" size="sm" onClick={beginRename}>
                  <Pencil className="size-3.5" /> Rename project
                </Button>
                <Button variant="outline" size="sm" disabled={archiveBusy} onClick={() => setArchiveReviewId(current.id)}>
                  <Archive className="size-3.5" /> Archive project
                </Button>
                <Button variant="outline" size="sm" className="text-fail hover:text-fail" onClick={() => beginDeleteReview(current.id)}>
                  <Trash2 className="size-3.5" /> Delete project
                </Button>
              </> : projectTab === "archived" ? <>
                <Button size="sm" disabled={archiveBusy} onClick={() => void changeArchiveState()}><ArchiveRestore className="size-3.5" /> Restore project</Button>
                <Button variant="outline" size="sm" className="text-fail hover:text-fail" onClick={() => beginDeleteReview(current.id)}><Trash2 className="size-3.5" /> Delete project</Button>
              </> : null}
            </div>
            <div className="mt-6 border-t border-border pt-5">
              <p className="text-xs font-medium uppercase tracking-[0.18em] text-subtle">Project chats</p>
              {projectChats.length === 0 ? (
                <p className="mt-3 text-sm text-muted">{projectTab === "archived" ? "No chats in this archived project." : "No chats yet. Start a new chat here or drag a Recent chat onto this project."}</p>
              ) : (
                <div className="mt-2 space-y-1">
                  {projectChats.map((conversation) => (
                    <button
                      key={conversation.id}
                      type="button"
                      className="zero-action-row flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm text-muted hover:text-fg"
                      onClick={() => selectConversation(conversation.id)}
                    >
                      <MessageSquare className="size-3.5 shrink-0" />
                      <span className="min-w-0 flex-1 break-words">{conversation.title || "Untitled chat"}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </Panel>
        ) : null}
      </div>
      {archiveReviewId ? <ProjectArchiveDialog projectId={archiveReviewId} onClose={() => setArchiveReviewId(undefined)}
        onArchive={async (review, selected) => {
          const ok = await archiveProject(review.project.id, review, selected);
          if (ok) toast("Project archived. Unselected chats remain active outside the Project.");
          return ok;
        }} /> : null}
      <Dialog open={deleteOpen} onOpenChange={open => { if (!open) closeDelete(); }}>
        <DialogContent className="zero-workspace zero-workspace-dialog w-[min(92vw,500px)] break-words [overflow-wrap:anywhere] rounded-2xl border-border bg-elevated p-6 shadow-soft [&>button]:hidden [&_button]:h-auto [&_button]:min-h-11 [&_button]:whitespace-normal [&_button]:py-2">
          <DialogTitle>Delete project</DialogTitle>
          <DialogDescription className="mt-2 text-sm text-muted">
            Choose what happens to chats in “{current?.name ?? "this project"}”. Delete project only keeps its chats active outside the Project. Delete project and chats includes all chats in the review below. Deleted content remains recoverable for 30 days. This removes only this zeroOS Project.
          </DialogDescription>
          {deleteReview ? <div className="mt-3 max-h-32 overflow-y-auto rounded-lg bg-panel p-3 text-xs text-muted">
            <p>{deleteReview.members.length} canonical Project chats across access workspaces:</p>
            {deleteReview.members.map(member => <p key={`${member.access}:${member.id}`}>{member.access}: {member.title}</p>)}
          </div> : <p className="mt-3 text-xs text-muted">Loading authoritative chat review…</p>}
          {deleteError ? <p className="mt-3 rounded-lg bg-fail/10 p-3 text-sm text-fail">{deleteError}</p> : null}
          <div className="mt-5 grid gap-2">
            <Button variant="outline" className="justify-start" disabled={deleteBusy || !deleteReview || deleteReview.project.id !== current?.id} onClick={() => void removeProject(false)}>
              <Trash2 className="size-3.5" /> Delete project only <span className="ml-auto text-xs text-muted">Keep chats</span>
            </Button>
            <Button variant="outline" className="justify-start text-fail hover:text-fail" disabled={deleteBusy || !deleteReview || deleteReview.project.id !== current?.id} onClick={() => void removeProject(true)}>
              <Trash2 className="size-3.5" /> Delete project and chats <span className="ml-auto text-xs text-muted">Recoverable for 30 days</span>
            </Button>
          </div>
          <div className="mt-5 flex justify-end">
            <Button variant="secondary" size="sm" disabled={deleteBusy} onClick={closeDelete}>Cancel</Button>
          </div>
        </DialogContent>
      </Dialog>
      <Dialog open={renameOpen} onOpenChange={setRenameOpen}>
        <DialogContent className="zero-workspace zero-workspace-dialog w-[min(92vw,420px)] rounded-2xl border-border bg-elevated p-6 shadow-soft [&>button]:hidden">
          <DialogTitle>Rename project</DialogTitle>
          <DialogDescription className="mt-2 text-sm text-muted">Choose the name shown for this working set.</DialogDescription>
          <Input
            autoFocus
            value={renameDraft}
            aria-label="Project name"
            className="mt-5"
            onChange={(event) => setRenameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void saveRename();
            }}
          />
          {renameError ? <p className="mt-3 text-sm text-fail">{renameError}</p> : null}
          <div className="mt-5 flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setRenameOpen(false)} disabled={renameBusy}>Cancel</Button>
            <Button type="button" size="sm" onClick={() => void saveRename()} disabled={renameBusy || !renameDraft.trim()}>
              {renameBusy ? "Saving…" : "Save name"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export function KnowledgeView() {
  return <KnowledgeLibraryView advanced />;
}

export function MemoryView() {
  const access = useZeroOS(s => s.access);
  const [deletion, setDeletion] = useState<RemovalIntent | null>(null);
  const deletionRef = useRef<RemovalIntent | null>(null);
  function dismissDeletion() { deletionRef.current = null; setDeletion(null); }
  useEffect(() => () => { deletionRef.current = null; }, []);
  const [memoryState, setMemoryState] = useState<{ memories: DurableMemory[]; path: string } | null>(null);
  const [selected, setSelected] = useState("");
  const [query, setQuery] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [open, setOpen] = useState(false);
  const [memoryLoading, setMemoryLoading] = useState(true);
  const [memoryError, setMemoryError] = useState("");
  const [continuityLoading, setContinuityLoading] = useState(true);
  const [continuityError, setContinuityError] = useState("");
  const [continuity, setContinuity] = useState<ContinuityStatus | null>(null);
  const [mutationBusy, setMutationBusy] = useState(false);
  const memoryRequest = useRef({ sequence: 0, controller: null as AbortController | null });
  const continuityRequest = useRef({ sequence: 0, controller: null as AbortController | null });
  const mutationBusyRef = useRef(false);
  const reactivatedIdsRef = useRef(new Set<string>());
  const [draft, setDraft] = useState({
    title: "",
    body: "",
    kind: "fact" as MemoryKind,
    scope: "personal" as MemoryScope,
    projectId: "",
    tags: "",
  });

  const refreshMemory = useCallback(async () => {
    const sequence = memoryRequest.current.sequence + 1;
    memoryRequest.current.sequence = sequence;
    memoryRequest.current.controller?.abort();
    const controller = new AbortController();
    memoryRequest.current.controller = controller;
    setMemoryLoading(true);
    setMemoryError("");
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const next = await loadMemories(controller.signal);
      if (memoryRequest.current.sequence !== sequence || controller.signal.aborted) return false;
      reactivatedIdsRef.current.clear();
      setMemoryState(next);
      setSelected((current) =>
        next.memories.some((memory) => memory.id === current)
          ? current
          : next.memories.find((memory) => memory.status === "active")?.id ?? next.memories[0]?.id ?? "",
      );
      return true;
    } catch (err) {
      if (memoryRequest.current.sequence !== sequence) return false;
      setMemoryError(
        controller.signal.aborted
          ? "The bounded Memory status read did not complete."
          : err instanceof Error ? err.message : "Memory Service unavailable",
      );
      return false;
    } finally {
      clearTimeout(timeout);
      if (memoryRequest.current.sequence === sequence) setMemoryLoading(false);
    }
  }, []);

  const refreshContinuity = useCallback(async () => {
    const sequence = continuityRequest.current.sequence + 1;
    continuityRequest.current.sequence = sequence;
    continuityRequest.current.controller?.abort();
    const controller = new AbortController();
    continuityRequest.current.controller = controller;
    setContinuityLoading(true);
    setContinuityError("");
    const timeout = setTimeout(() => controller.abort(), 8_000);
    try {
      const next = await loadContinuityStatus(controller.signal);
      if (continuityRequest.current.sequence !== sequence || controller.signal.aborted) return;
      setContinuity(next);
    } catch (err) {
      if (continuityRequest.current.sequence !== sequence) return;
      setContinuityError(
        controller.signal.aborted
          ? "The bounded Continuity status read did not complete."
          : err instanceof Error ? err.message : "Continuity status unavailable",
      );
    } finally {
      clearTimeout(timeout);
      if (continuityRequest.current.sequence === sequence) setContinuityLoading(false);
    }
  }, []);

  useEffect(() => {
    const memorySlot = memoryRequest.current;
    const continuitySlot = continuityRequest.current;
    void refreshMemory();
    void refreshContinuity();
    return () => {
      memorySlot.sequence += 1;
      memorySlot.controller?.abort();
      continuitySlot.sequence += 1;
      continuitySlot.controller?.abort();
    };
  }, [refreshContinuity, refreshMemory]);

  const memories = memoryState?.memories ?? [];
  const q = query.trim().toLowerCase();
  const shown = memories.filter((memory) => {
    if (!showArchived && memory.status === "archived") return false;
    if (!q) return true;
    return `${memory.title} ${memory.body} ${memory.class} ${memory.kind} ${memory.scope} ${memory.tags.join(" ")}`.toLowerCase().includes(q);
  });
  const current = memories.find((memory) => memory.id === selected);
  const archivedHidden = showArchived ? 0 : memories.filter((memory) => memory.status === "archived").length;
  const memoryCurrent = memoryState !== null && !memoryLoading && !memoryError;

  async function saveDraft() {
    if (mutationBusyRef.current) return;
    if (!draft.title.trim() || !draft.body.trim()) {
      toast("Title and memory text are required.");
      return;
    }
    if (draft.scope === "project" && !draft.projectId.trim()) {
      toast("Project-scoped memory needs a project ID.");
      return;
    }
    mutationBusyRef.current = true;
    setMutationBusy(true);
    try {
      const created = await createMemory({
        title: draft.title.trim(),
        body: draft.body.trim(),
        kind: draft.kind,
        scope: draft.scope,
        projectId: draft.scope === "project" ? draft.projectId.trim() : undefined,
        tags: draft.tags.split(",").map((tag) => tag.trim()).filter(Boolean),
      });
      setOpen(false);
      setDraft({ title: "", body: "", kind: "fact", scope: "personal", projectId: "", tags: "" });
      setSelected(created.id);
      toast("Memory saved by the local zeroOS Memory Service.");
      await refreshMemory();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Memory save failed.");
    } finally {
      mutationBusyRef.current = false;
      setMutationBusy(false);
    }
  }

  async function archiveCurrent() {
    if (!current || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setMutationBusy(true);
    try {
      await archiveMemory(current.id);
      toast("Memory archived. Future Memory selections will exclude it; context already captured for a request is unchanged.");
      await refreshMemory();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Memory archive failed.");
    } finally {
      mutationBusyRef.current = false;
      setMutationBusy(false);
    }
  }

  async function reactivateCurrent() {
    if (!current || current.status !== "archived" || mutationBusyRef.current || reactivatedIdsRef.current.has(current.id)) return;
    mutationBusyRef.current = true;
    setMutationBusy(true);
    try {
      await updateMemory(current.id, { status: "active" });
      reactivatedIdsRef.current.add(current.id);
      toast("Memory reactivated. Future Memory selections may include it under existing scope, ranking and budget rules; context already captured for a request is unchanged.");
      await refreshMemory();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Memory reactivation failed.");
    } finally {
      mutationBusyRef.current = false;
      setMutationBusy(false);
    }
  }

  useEffect(() => {
    if (deletion && (deletion.access !== access || current?.id !== deletion.id || !memoryCurrent)) dismissDeletion();
  }, [access, current?.id, memoryCurrent, deletion]);

  function openDeletion(invoker: HTMLButtonElement) {
    if (!current || mutationBusyRef.current) return;
    const intent = { id: current.id, name: current.title, access, invoker };
    deletionRef.current = intent; setDeletion(intent);
  }
  function confirmDeletion() {
    const intent = deletionRef.current;
    dismissDeletion();
    if (!intent || intent.access !== useZeroOS.getState().access || current?.id !== intent.id || !memoryCurrent || mutationBusyRef.current) return;
    void deleteCurrent(intent.id);
  }
  async function deleteCurrent(id: string) {
    if (!current || current.id !== id || mutationBusyRef.current) return;
    mutationBusyRef.current = true;
    setMutationBusy(true);
    try {
      await deleteDurableMemory(id);
      toast("Memory permanently deleted.");
      await refreshMemory();
    } catch (err) {
      toast(err instanceof Error ? err.message : "Memory delete failed.");
    } finally {
      mutationBusyRef.current = false;
      setMutationBusy(false);
    }
  }

  return (
    <div className="zero-workspace zero-workspace-page h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <PageHeader
        kicker="Durable local context"
        title="Memory"
        hint="Canonical memory is stored by zeroOS, not by the language model. Conversation history remains separate."
        actions={<Button size="sm" onClick={() => setOpen(true)}><Plus className="size-3.5" /> Add memory</Button>}
      />

      <Panel className="mb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <p className="font-medium">
              {memoryCurrent
                ? "Current canonical listing"
                : memoryState
                  ? "Last-confirmed canonical listing"
                  : memoryLoading
                    ? "Loading canonical Memory listing"
                    : "Memory listing unavailable"}
            </p>
            <p className="mt-1 max-w-3xl text-sm text-muted">
              {!memoryState
                ? "No canonical Memory listing has been successfully observed yet. "
                : memoryCurrent
                  ? "This is the current successfully read canonical Memory listing. "
                  : "Displayed records come from the last successful read and are not current confirmation. "}
              Active personal and matching-Project records are eligible for requests, but ranking and the fixed context budget can omit them. This listing is not an exact per-request receipt or proof that a record influenced a reply.
            </p>
          </div>
          <Button variant="secondary" size="sm" onClick={() => void refreshMemory()} disabled={memoryLoading}>
            <RefreshCw className="size-3.5" /> {memoryState ? "Refresh Memory" : "Retry Memory"}
          </Button>
        </div>
        {memoryLoading && memoryState ? <p className="mt-3 text-xs text-muted">Replacing the observation; displayed records remain last confirmed.</p> : null}
      </Panel>

      {memoryError ? (
        <Panel className="mb-4">
          <p className="font-medium text-fail">Memory listing unavailable</p>
          <p className="mt-1 text-sm text-muted">{memoryError}</p>
          {memoryState ? <p className="mt-1 text-xs text-subtle">Displayed records are last confirmed, not current confirmation.</p> : null}
        </Panel>
      ) : null}

      {continuityError ? (
        <Panel className="mb-4">
          <p className="font-medium text-fail">Continuity status unavailable</p>
          <p className="mt-1 text-sm text-muted">{continuityError}</p>
          {continuity ? <p className="mt-1 text-xs text-subtle">Displayed Continuity values are last confirmed.</p> : null}
          <Button className="mt-3" variant="secondary" size="sm" onClick={() => void refreshContinuity()} disabled={continuityLoading}>Retry Continuity</Button>
        </Panel>
      ) : null}

      <div className="zero-workspace-metrics mb-4 grid gap-3 md:grid-cols-4">
        <Panel>
          <p className="text-xs text-subtle">Active memory</p>
          <p className="mt-1 text-2xl font-semibold">{memoryState ? memories.filter((memory) => memory.status === "active").length : "—"}</p>
        </Panel>
        <Panel>
          <p className="text-xs text-subtle">Conversation archive</p>
          <p className="mt-1 text-sm font-medium">Server-side</p>
          <p className="mt-1 truncate text-xs text-muted">{continuity?.conversationArchive ?? (continuityLoading ? "Checking…" : "Unavailable")}</p>
        </Panel>
        <Panel>
          <p className="text-xs text-subtle">Model Ledger</p>
          <p className="mt-1 text-2xl font-semibold">{continuity?.modelLedgerCount ?? "—"}</p>
        </Panel>
        <Panel>
          <p className="text-xs text-subtle">Evolution Record</p>
          <p className="mt-1 text-2xl font-semibold">{continuity?.evolutionCount ?? "—"}</p>
        </Panel>
      </div>

      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        <div className="min-w-0 space-y-2">
          <div className="zero-workspace-actions flex gap-2">
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search durable memory…" />
            <Button variant="secondary" size="sm" onClick={() => setShowArchived((value) => !value)}>
              {showArchived ? "Hide archived" : "Archived"}
            </Button>
          </div>
          {memoryLoading && !memoryState ? <Panel><p className="text-sm text-muted">Loading Memory listing…</p></Panel> : null}
          {memoryState && archivedHidden > 0 ? (
            <p className="px-1 text-xs text-subtle">{archivedHidden} archived {archivedHidden === 1 ? "memory" : "memories"} hidden.</p>
          ) : null}
          {memoryState && !memoryLoading && shown.length === 0 ? (
            <Panel>
              <p className="font-medium">
                {memories.length === 0
                  ? memoryCurrent
                    ? "No durable memories yet."
                    : "The last-confirmed canonical listing was empty."
                  : q
                    ? "No memories match the current search."
                    : archivedHidden > 0
                      ? "All canonical memories are archived and hidden."
                      : "No memories match the current filters."}
              </p>
              <p className="mt-1 text-sm text-muted">
                {memories.length === 0
                  ? memoryCurrent
                    ? "This conclusion comes from a successful current canonical read."
                    : "The last-confirmed canonical listing was empty; current Memory state is unavailable or unconfirmed."
                  : `Clear the search or change the archived filter to inspect the retained canonical records. This result describes the ${memoryCurrent ? "current" : "last-confirmed"} canonical listing.`}
              </p>
            </Panel>
          ) : null}
          {shown.map((memory) => (
            <MemoryCard
              key={memory.id}
              title={memory.title}
              body={memory.body}
              status={memory.status}
              selected={selected === memory.id}
              onSelect={() => setSelected(memory.id)}
              metadata={<>Class {memory.class} · {memory.kind.replaceAll("_", " ")} · {memory.scope}</>}
            />
          ))}
        </div>

        {current ? (
          <MemoryDetail
            title={current.title}
            body={current.body}
            badges={
              <>
                <Badge>Class {current.class}</Badge>
                <Badge>{current.kind.replaceAll("_", " ")}</Badge>
                <Badge variant={current.status === "active" ? "ready" : "warn"}>{current.status}</Badge>
              </>
            }
          >
            <div className="mt-4 space-y-2 border-t border-border pt-4 text-xs text-muted">
              <p><span className="text-subtle">Scope:</span> {current.scope}{current.projectId ? ` · ${current.projectId}` : ""}</p>
              <p><span className="text-subtle">Source:</span> {current.provenance.sourceType} · created by {current.provenance.createdBy}</p>
              <p><span className="text-subtle">Updated:</span> {new Date(current.updatedAt).toLocaleString()}</p>
              <p className="break-all"><span className="text-subtle">Memory ID:</span> {current.id}</p>
            </div>
            {current.tags.length ? (
              <div className="mt-4 flex flex-wrap gap-1">
                {current.tags.map((tag) => <Badge key={tag}>{tag}</Badge>)}
              </div>
            ) : null}
            <div className="mt-5 grid gap-2 sm:grid-cols-2">
              {current.status === "active" ? (
                <Button className="w-full" variant="secondary" size="sm" disabled={mutationBusy} onClick={() => void archiveCurrent()}>
                  {mutationBusy ? "Working…" : "Archive memory"}
                </Button>
              ) : null}
              {current.status === "archived" && !reactivatedIdsRef.current.has(current.id) ? (
                <Button className="w-full" variant="secondary" size="sm" disabled={mutationBusy} onClick={() => void reactivateCurrent()}>
                  {mutationBusy ? "Working…" : "Reactivate memory"}
                </Button>
              ) : null}
              <Button className="w-full text-fail hover:text-fail" variant="outline" size="sm" disabled={mutationBusy} onClick={event => openDeletion(event.currentTarget)}>
                <Trash2 className="size-3.5" /> Delete permanently
              </Button>
            </div>
          </MemoryDetail>
        ) : null}
      </div>

      <Panel className="mt-4">
        <p className="font-medium">Continuity boundary</p>
        <p className="mt-1 text-sm text-muted">Conversation Archive, durable Memory, Chronicle, Model Ledger and Evolution Record are stored independently of the active model. MemPalace/semantic-memory infrastructure is intentionally not part of v1.</p>
        {continuityLoading && continuity ? <p className="mt-2 text-xs text-muted">Replacing the Continuity observation; displayed values remain last confirmed.</p> : null}
        <div className="mt-3 grid gap-1 text-xs text-subtle sm:grid-cols-2">
          <p className="truncate">Memory store: {memoryState?.path ?? (memoryLoading ? "Checking…" : "Unavailable")}</p>
          <p className="truncate">Continuity: {continuity?.directory ?? (continuityLoading ? "Checking…" : "Unavailable")}</p>
        </div>
      </Panel>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="zero-workspace zero-workspace-dialog">
          <DialogTitle>Add durable memory</DialogTitle>
          <DialogDescription>This writes a structured local memory record. The LLM does not decide whether it becomes permanent.</DialogDescription>
          <div className="mt-5 space-y-4">
            <MemoryTextFields
              title={draft.title}
              body={draft.body}
              onTitle={title => setDraft(value => ({ ...value, title }))}
              onBody={body => setDraft(value => ({ ...value, body }))}
            />
            <div>
              <p className="mb-2 text-xs text-subtle">Class</p>
              <div className="flex flex-wrap gap-2">
                {(["fact", "preference", "explicit_directive", "project_decision"] as MemoryKind[]).map((memoryKind) => (
                  <Button key={memoryKind} type="button" size="sm" variant={draft.kind === memoryKind ? "default" : "secondary"} onClick={() => setDraft((value) => ({ ...value, kind: memoryKind }))}>
                    {memoryKind.replaceAll("_", " ")}
                  </Button>
                ))}
              </div>
            </div>
            <div>
              <p className="mb-2 text-xs text-subtle">Scope</p>
              <div className="zero-workspace-actions flex gap-2">
                {(["personal", "project"] as MemoryScope[]).map((scope) => (
                  <Button key={scope} type="button" size="sm" variant={draft.scope === scope ? "default" : "secondary"} onClick={() => setDraft((value) => ({ ...value, scope }))}>{scope}</Button>
                ))}
              </div>
            </div>
            {draft.scope === "project" ? (
              <div>
                <p className="mb-1 text-xs text-subtle">Project ID</p>
                <Input value={draft.projectId} onChange={(event) => setDraft((value) => ({ ...value, projectId: event.target.value }))} placeholder="Project identifier" />
              </div>
            ) : null}
            <div>
              <p className="mb-1 text-xs text-subtle">Tags (optional)</p>
              <Input value={draft.tags} onChange={(event) => setDraft((value) => ({ ...value, tags: event.target.value }))} placeholder="writing, zeroOS, preference" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <Button variant="secondary" onClick={() => setOpen(false)} disabled={mutationBusy}>Cancel</Button>
              <Button onClick={() => void saveDraft()} disabled={mutationBusy}>{mutationBusy ? "Saving…" : "Save memory"}</Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
      {deletion ? <Dialog open onOpenChange={open => { if (!open) dismissDeletion(); }}>
        <DialogContent className="zero-workspace zero-workspace-dialog [overflow-wrap:anywhere]" onCloseAutoFocus={event => {
          event.preventDefault();
          if (deletion.invoker.isConnected) deletion.invoker.focus({ preventScroll: true });
        }}>
          <DialogTitle>Permanently delete Memory?</DialogTitle>
          <DialogDescription>{`Permanently delete “${deletion.name}”? This cannot be undone.`}</DialogDescription>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" className="h-auto min-h-11 whitespace-normal py-2" onClick={dismissDeletion}>Cancel</Button>
            <Button type="button" variant="destructive" className="h-auto min-h-11 whitespace-normal py-2" disabled={mutationBusy} onClick={confirmDeletion}>Delete permanently</Button>
          </div>
        </DialogContent>
      </Dialog> : null}
    </div>
  );
}


// Presentation-only S15 review shared by Library All, Images and the existing Asset view.
// The backend preparation/token and shared inventory retain their existing ownership.
function useAssetDeletion(inventory: AssetInventory, onDeleted: (id: string) => void) {
  const { setAssets, setPendingCleanups, setError, invalidate } = inventory;
  const [review, setReview] = useState<{ asset: GeneratedAsset; phase: "preparing" | "ready" | "confirming" | "stale" | "error"; preparation: AssetDeletePreparation | null; error?: string } | null>(null);
  const reviewAttempt = useRef(0);
  const confirming = useRef(false);
  useEffect(() => () => { reviewAttempt.current += 1; }, []);

  async function prepareDeletion(asset: GeneratedAsset) {
    const attempt = ++reviewAttempt.current;
    setReview({ asset, phase: "preparing", preparation: null });
    try {
      const preparation = await prepareAssetDeletion(asset.id);
      if (reviewAttempt.current === attempt) setReview({ asset, phase: "ready", preparation });
    } catch (err) {
      if (reviewAttempt.current === attempt) setReview({ asset, phase: "error", preparation: null,
        error: err instanceof Error ? err.message : "Asset preparation failed. Prepare again." });
    }
  }

  function dismissReview() {
    if (confirming.current) return;
    reviewAttempt.current += 1;
    setReview(null);
  }

  async function confirmDeletion() {
    if (!review || review.phase !== "ready" || !review.preparation || confirming.current) return;
    const { asset, preparation } = review;
    const attempt = reviewAttempt.current;
    confirming.current = true;
    setReview({ asset, phase: "confirming", preparation });
    try {
      const result = await confirmAssetDeletion(preparation.token);
      if (result.id !== asset.id) throw new Error("Asset deletion result did not match the reviewed Asset. Refresh Assets.");
      if (reviewAttempt.current !== attempt) return;
      invalidate();
      setAssets((current) => current.filter((item) => item.id !== asset.id));
      onDeleted(asset.id);
      if (result.cleanupPending) {
        try {
          setPendingCleanups(await listPendingAssetCleanups());
        } catch (err) {
          setError(err instanceof Error ? err.message : "Pending cleanup status unavailable");
        }
      } else {
        setPendingCleanups((current) => current.filter((item) => item.id !== asset.id));
      }
      setReview(null);
      toast(result.cleanupPending ? "Asset deletion pending; verified file cleanup is not complete."
        : "Stored generated file deleted; historical Asset identity retained.");
    } catch (err) {
      if (reviewAttempt.current !== attempt) return;
      await inventory.refresh();
      if (reviewAttempt.current === attempt) setReview({ asset, phase: err instanceof AssetRequestError && err.status === 409 ? "stale" : "error",
        preparation: null, error: err instanceof Error ? err.message : "Asset deletion outcome is not confirmed. Prepare again." });
    } finally {
      confirming.current = false;
    }
  }

  return { review, prepareDeletion, dismissReview, confirmDeletion };
}

type AssetDeletionControl = ReturnType<typeof useAssetDeletion>;

function AssetDeletionReview({ deletion, embedded = false }: { deletion: AssetDeletionControl; embedded?: boolean }) {
  const { review, prepareDeletion, dismissReview, confirmDeletion } = deletion;
  return (
      <Dialog open={review !== null} onOpenChange={(open) => { if (!open) dismissReview(); }}>
        <DialogContent className={cn(embedded && "zero-workspace zero-workspace-dialog", "w-[min(calc(100vw-1.5rem),560px)]")}>
          <DialogTitle>Delete generated Asset</DialogTitle>
          <DialogDescription>Review the backend reference inventory before removing the stored file.</DialogDescription>
          {review ? <AssetDeletionDetails phase={review.phase} preparation={review.preparation} error={review.error}
            onConfirm={() => void confirmDeletion()} onCancel={dismissReview}
            onPrepareAgain={() => void prepareDeletion(review.asset)} /> : null}
        </DialogContent>
      </Dialog>
  );
}

export function AssetsView({ embedded = false, inventory, visibleIds, viewMode = "list", deletion }: {
  embedded?: boolean; inventory?: AssetInventory; visibleIds?: string[]; viewMode?: "grid" | "list"; deletion?: AssetDeletionControl;
} = {}) {
  const localInventory = useAssetInventory(!inventory);
  const currentInventory = inventory ?? localInventory;
  const { assets, pendingCleanups, setPendingCleanups, loading, error } = currentInventory;
  const [deleting, setDeleting] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ asset: GeneratedAsset; failed: boolean } | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const localDeletion = useAssetDeletion(currentInventory, id => setPreview(current => current?.asset.id === id ? null : current));
  const assetDeletion = deletion ?? localDeletion;
  const { review, prepareDeletion } = assetDeletion;
  const access = useZeroOS(s => s.access);
  const [cleanup, setCleanup] = useState<RemovalIntent | null>(null);
  const cleanupRef = useRef<RemovalIntent | null>(null);
  function dismissCleanup() { cleanupRef.current = null; setCleanup(null); }
  useEffect(() => () => { cleanupRef.current = null; }, []);
  useEffect(() => {
    if (cleanup && (cleanup.access !== access || !pendingCleanups.some(item => item.id === cleanup.id))) dismissCleanup();
  }, [access, pendingCleanups, cleanup]);
  function openCleanup(item: PendingAssetCleanup, invoker: HTMLButtonElement) {
    const intent = { id: item.id, name: item.id, access, invoker };
    cleanupRef.current = intent; setCleanup(intent);
  }
  function confirmCleanup() {
    const intent = cleanupRef.current;
    dismissCleanup();
    if (!intent || intent.access !== useZeroOS.getState().access || deleting === intent.id || !pendingCleanups.some(item => item.id === intent.id)) return;
    void retryCleanup(intent.id);
  }

  const displayedAssets = visibleIds === undefined ? assets : visibleIds.flatMap(id => {
    const item = assets.find(asset => asset.id === id);
    return item ? [item] : [];
  });

  async function retryCleanup(id: string) {
    setDeleting(id);
    try {
      const result = await deleteAsset(id);
      if (result.cleanupPending) {
        setPendingCleanups(await listPendingAssetCleanups());
        toast(result.message ?? "Verified file cleanup is still pending.");
      } else {
        setPendingCleanups((current) => current.filter((pending) => pending.id !== id));
        toast("Asset cleanup completed.");
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : "Asset cleanup retry failed.");
    } finally {
      setDeleting(null);
    }
  }

  return (
    <div className={embedded ? "zero-workspace min-w-0" : "h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6"}>
      {!embedded ? <PageHeader kicker="Versioned output" title="Images" hint="Every generated file gets an AssetID. Nothing is overwritten in place." /> : null}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Button size="sm" variant="outline" onClick={() => void currentInventory.refresh()}><RefreshCw className="size-3.5" /> Refresh Assets</Button>
      </div>
      {currentInventory.partial ? <Panel className="mb-4"><p role="status" className="text-sm text-muted">{unverifiedProjectNotice}</p></Panel> : null}
      {error ? <Panel className="mb-4"><p className="text-sm text-fail">{error}</p></Panel> : null}
      {loading ? <Panel className="mb-4"><p className="text-sm text-muted">Loading Assets Service…</p></Panel> : null}
      {!loading && pendingCleanups.length > 0 ? (
        <div className="mb-5 grid gap-3">
          <p className="text-sm font-medium">Pending cleanup</p>
          {pendingCleanups.map((item) => (
            <Panel key={item.id} className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="font-mono text-xs text-subtle">{item.id}</p>
                <p className="mt-1 text-sm text-muted">{item.message}</p>
                <p className="mt-1 text-xs text-subtle">Deletion pending since {new Date(item.committedAt).toLocaleString()}</p>
              </div>
              <div className="zero-workspace-actions flex shrink-0 items-center gap-2">
                <Badge variant={item.status === "manual-review-required" ? "fail" : "warn"}>
                  {item.status === "manual-review-required" ? "Manual review required" : "Cleanup pending"}
                </Badge>
                <Button variant="outline" size="sm" disabled={deleting === item.id} onClick={event => openCleanup(item, event.currentTarget)}>
                  <RefreshCw className="size-3.5" /> {deleting === item.id ? "Retrying…" : "Retry cleanup"}
                </Button>
              </div>
            </Panel>
          ))}
        </div>
      ) : null}
      {!loading && !error && !currentInventory.partial && displayedAssets.length === 0 ?
        <Panel><p className="text-sm text-muted">{assets.length === 0 ? "No generated assets are available." : "No images match the current Library view."}</p></Panel> : null}
      <div className={viewMode === "grid" ? "zero-workspace-grid grid gap-3 sm:grid-cols-2 xl:grid-cols-3" : "zero-workspace-list grid gap-2"}>
        {displayedAssets.map((a) => (
          <Panel key={a.id} presentation="control-group" className="zero-workspace-record flex flex-wrap items-center justify-between gap-3">
            <button type="button" aria-label={`Preview ${a.filename}`}
              className="zero-action-row rounded-md outline-none focus-visible:ring-2 focus-visible:ring-accent"
              onClick={() => setPreview({ asset: a, failed: false })}>
              <ProtectedImage src={assetUrl(a.id)} alt="" className="size-20 rounded-md object-cover outline outline-1 -outline-offset-1 outline-border" />
            </button>
            <div>
              <p className="font-mono text-xs text-subtle">{a.id}</p>
              <p className="font-medium">{a.filename}</p>
              <p className="max-w-xl text-sm text-muted">{a.prompt}</p>
              <p className="text-xs text-subtle">{a.source} · {a.width && a.height ? `${a.width} × ${a.height}` : "dimensions unavailable"} · {new Date(a.createdAt).toLocaleString()}</p>
              {detailsId === a.id && (a.presentation.references.length ? <div className="mt-2 text-xs text-subtle">
                <p>Referenced by {a.presentation.references.length} message{a.presentation.references.length === 1 ? "" : "s"}:</p>
                {a.presentation.references.map((reference) => <p key={`${reference.access}:${reference.conversationId}:${reference.messageId}:${reference.occurrence}`}>
                  {reference.state === "archived" ? "Archived" : reference.state === "deleted" ? "Recently Deleted" : "Active"}
                  {reference.projectName ? ` with Project ${reference.projectName}` : " chat"}
                  {` · ${reference.conversationTitle} · ${reference.access}`}
                </p>)}
              </div> : <p className="mt-2 text-xs text-subtle">No canonical conversation references. Asset custody remains separate.</p>)}
            </div>
            <div className="min-w-0">
              <div className="mb-2 flex flex-wrap gap-2">
                <Badge variant="ready">{a.presentation.state === "deleted" ? "Recently Deleted reference" :
                  a.presentation.state === "unreferenced" ? "Unreferenced" : a.presentation.state === "archived" ? "Archived reference" : "Active reference"}</Badge>
              </div>
              <div className="zero-workspace-actions flex flex-wrap shrink-0 items-center gap-2">
                <Button variant="outline" size="sm" onClick={() => setDetailsId(current => current === a.id ? null : a.id)}>Details</Button>
                <Button asChild variant="outline" size="sm">
                  <ProtectedDownload href={assetDownloadUrl(a.id)} download>
                    <Download className="size-3.5" /> Download
                  </ProtectedDownload>
                </Button>
                <Button variant="outline" size="sm" className="text-fail hover:text-fail" disabled={deleting === a.id || review?.asset.id === a.id} onClick={() => void prepareDeletion(a)}>
                  <Trash2 className="size-3.5" /> Delete
                </Button>
              </div>
            </div>
          </Panel>
        ))}
      </div>
      <Dialog open={preview !== null} onOpenChange={(open) => { if (!open) setPreview(null); }}>
        <DialogContent className={cn(embedded && "zero-workspace zero-workspace-dialog", "flex h-[min(90dvh,52rem)] max-h-[calc(100dvh-1.5rem)] w-[min(calc(100vw-1.5rem),72rem)] max-w-none flex-col overflow-hidden")}>
          <DialogTitle>Preview generated Asset</DialogTitle>
          <DialogDescription className="break-all">{preview?.asset.filename} · {preview?.asset.id}</DialogDescription>
          <div className="flex min-h-0 flex-1 items-center justify-center rounded-md bg-panel">
            {preview?.failed ? <p role="status" className="p-4 text-sm text-muted">Preview unavailable. The Asset file could not be loaded.</p>
              : preview ? <ProtectedImage src={assetUrl(preview.asset.id)} alt={`Large preview of ${preview.asset.filename}`}
                className="max-h-full max-w-full object-contain"
                onError={() => setPreview((current) => current?.asset.id === preview.asset.id ? { ...current, failed: true } : current)} /> : null}
          </div>
        </DialogContent>
      </Dialog>
      {!deletion ? <AssetDeletionReview deletion={assetDeletion} embedded={embedded} /> : null}
      {cleanup ? <Dialog open onOpenChange={open => { if (!open) dismissCleanup(); }}>
        <DialogContent className="zero-workspace zero-workspace-dialog [overflow-wrap:anywhere]" onCloseAutoFocus={event => {
          event.preventDefault();
          if (cleanup.invoker.isConnected) cleanup.invoker.focus({ preventScroll: true });
        }}>
          <DialogTitle>Retry verified Asset cleanup?</DialogTitle>
          <DialogDescription>{`Retry verified cleanup for ${cleanup.id}? The server will remove a retained byte only if it still matches the original deletion proof.`}</DialogDescription>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" className="h-auto min-h-11 whitespace-normal py-2" onClick={dismissCleanup}>Cancel</Button>
            <Button type="button" variant="destructive" className="h-auto min-h-11 whitespace-normal py-2" disabled={deleting === cleanup.id} onClick={confirmCleanup}>Retry cleanup</Button>
          </div>
        </DialogContent>
      </Dialog> : null}
    </div>
  );
}

export function ActivityView() {
  const setNav = useZeroOS((s) => s.setNav);
  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <PageHeader
        kicker="Local event stream"
        title="Activity"
        hint="A chronological record of what changed, who changed it, and where it happened."
      />
      <Panel>
        <p className="font-medium">Activity service</p>
        <p className="mt-1 text-sm text-muted">Not available yet. Browser session events are not treated as system history.</p>
        <Button className="mt-4" variant="secondary" size="sm" onClick={() => setNav("logs")}>Open System → Logs</Button>
      </Panel>
    </div>
  );
}

/** Fix 7: Recall indicator on Models, from GET /conversations/recall/status for the open chat set. */
export function RecallIndicatorPanel() {
  const access = useZeroOS((s) => s.access);
  const [result, setResult] = useState<RecallStatusResult | null>(null);
  useEffect(() => {
    let cancelled = false;
    getConversationRecallStatus(access)
      .then((status) => { if (!cancelled) setResult({ ok: true, status }); })
      // fetch rejects with a TypeError only when no reply arrived; a reply carrying an error throws a plain Error.
      .catch((err) => { if (!cancelled) setResult({ ok: false, message: err instanceof Error ? err.message : "unavailable", noAnswer: err instanceof TypeError }); });
    return () => { cancelled = true; };
  }, [access]);
  const view = recallIndicator(result);
  return (
    <div data-recall-indicator={view?.state ?? "checking"}>
    <Panel className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Meta>Recall</Meta>
          <p className="mt-1 text-sm text-muted">{view?.detail ?? "Checking Recall…"}</p>
        </div>
        <Badge variant={view?.state === "available" ? "ready" : view?.state === "off" ? "default" : "warn"}>
          {view?.label ?? "Recall: checking"}
        </Badge>
      </div>
    </Panel>
    </div>
  );
}

export function ModelsView() {
  const access = useZeroOS((s) => presentationAccess(s.access, s.localSeat));
  const setNav = useZeroOS((s) => s.setNav);
  const [ram, setRam] = useState<RamPoliceStatus | null>(null);
  const [supervisor, setSupervisor] = useState<Awaited<ReturnType<typeof getSupervisorStatus>> | null>(null);
  const [availability, setAvailability] = useState<Awaited<ReturnType<typeof getRuntimeAvailabilityFacts>> | null>(null);
  const [error, setError] = useState("");
  const busyModelOperation = useRef(0);
  const [busyCapability, setBusyCapability] = useState<"vision" | "image" | null>(null);
  // t2079: the time of the last poll, for the GPU activity / System power age line.
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;

    const poll = async () => {
      const operation = busyModelOperation.current;
      const results = await Promise.allSettled([getRamPoliceStatus(), getSupervisorStatus(), getRuntimeAvailabilityFacts()]);
      const resolved = resolveSystemAuthorityPoll(results[0], results[1]);
      if (!cancelled) {
        setNow(Date.now());
        setRam(resolved.ram);
        setAvailability(results[2].status === "fulfilled" ? results[2].value : null);
        if (operation === busyModelOperation.current) setSupervisor(resolved.supervisor);
        setError(resolved.errors.join(" · "));
      }
      if (!cancelled) timer = window.setTimeout(poll, 2_000);
    };

    void poll();
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, []);

  const authority = runtimeAuthority(supervisor);
  const runtime = authority.runtime;
  const memoryUsedGb = ram?.usedGb;
  const runtimeReady = authority.running === true && runtime?.state === "ready";
  // A cleared Supervisor figure (unmeasured or parallel reply) must not fall back to RAM Police's older sample.
  const throughput = runtime ? runtime.lastGenerationTps : ram?.runtime.lastGenerationTps;
  const lastReplyPeakGb = ram?.runtime.lastInferencePeakGb;
  const lastReplyPeak = lastReplyPeakGb != null && Number.isFinite(lastReplyPeakGb) && lastReplyPeakGb > 0
    ? `Last MLX reply peak ${lastReplyPeakGb.toFixed(1)} GiB`
    : null;
  const hasTemperatureTelemetry = Boolean(ram && "temperature" in ram);
  const temperatureHint = !ram
    ? "Waiting for RAM Police"
    : !hasTemperatureTelemetry
      ? "Restart zeroOS to enable live sensor"
      : ram.temperature.source === "macmon"
        ? "Live die readings"
        : "No supported sensor exposed";
  const observedChat = availability?.chat;
  const mainModel = observedChat?.model?.replace(/^mlx-community\//, "")
    ?? (observedChat?.selection === "unset" ? "No model selected" : "Model status unavailable");
  // Chat may use a separate worker. Approved media can start this worker on demand.
  const mediaStatusKnown = runtimeReady || (authority.running === true && runtime?.state === "stopped");
  const canControlModels = access === "admin" && mediaStatusKnown;
  const controlOptional = async (capability: "vision" | "image", action: "load" | "unload") => {
    setBusyCapability(capability);
    busyModelOperation.current += 1;
    try {
      const confirmed = await aiRuntimeApi.control(capability, action);
      const resident = capability === "vision" ? confirmed.visionLoaded : confirmed.imageLoaded;
      if (resident !== (action === "load")) throw new Error("The model operation could not be confirmed.");
      busyModelOperation.current += 1;
      // The control reply describes the worker. Keep the Supervisor's selection and the other role's status.
      setSupervisor(previous => previous && { ...previous, runtime: {
        ...previous.runtime, state: confirmed.state,
        ...(capability === "image" ? { imageLoaded: resident, previousImageLoaded: false } : { visionLoaded: resident }),
      } });
      toast.success(`${capability === "vision" ? "Vision" : "Image Generation"} ${action === "load" ? "loaded" : "unloaded"}.`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Model operation failed.");
    } finally {
      setBusyCapability(null);
    }
  };

  const renderRoles = (library: ModelLibraryView | null) => {
    const chatAssignment = library?.assignments.chat;
    const chatDefault = library?.models.find(model => model.id === chatAssignment && model.approved);
    const chatModel = library
      ? chatAssignment ? chatDefault?.name ?? "Selected model unavailable" : "No model selected"
      : mainModel;
    const matchingChat = !library || (chatDefault?.name && chatDefault.name === observedChat?.model);
    const chatResidency = matchingChat && observedChat?.residency === "loaded" ? "hot"
      : matchingChat && observedChat?.residency === "loading" ? "loading"
      : matchingChat && observedChat?.residency === "cold" ? "cold"
      : !chatAssignment && library ? "off" : "unknown";
    const reasoningResidency = chatResidency === "hot"
      ? availability?.reasoning === "available" ? "shared" : availability?.reasoning ?? "unknown"
      : chatResidency;
    const codingAssignment = library?.assignments.coding;
    const codingDefault = library?.models.find(model => model.id === codingAssignment && model.approved);
    const codingModel = codingAssignment ? (codingDefault?.name ?? "Default unavailable")
      : library ? "No model selected" : "Model selection unavailable";
    const codingResidency = codingAssignment
      ? codingDefault && canUseLibraryModel(codingDefault) ? "on demand" : "unavailable"
      : library ? "unavailable" : "unknown";
    function mediaRole(name: string, model: string | undefined, available: boolean | null, loaded: boolean | undefined, capability: "vision" | "image") {
      if (!mediaStatusKnown || available === null) {
        return { name, model, residency: "unknown", detail: "Waiting for runtime status", capability: null };
      }
      if (!available) {
        // The runtime and model library refresh independently. Only explain
        // a file problem for the same assignment the runtime is displaying.
        const assigned = library?.assignments[capability];
        const selected = assigned && library?.models.find(entry => entry.id === assigned && entry.approved && entry.name === model);
        if (selected && (selected.availability === 'changed' || selected.availability === 'disconnected')) {
          const action = selected.availability === 'disconnected'
            ? 'Reconnect the drive, then choose Refresh models.'
            : selected.reapprovalAvailable
              ? `If you trust the files, choose ${modelReapprovalLabel(selected)}, then select the model again.`
              : 'Check the model folder, then choose Refresh models.';
          return { name, model, residency: "unavailable", detail: `${modelAvailabilityText(selected)}. ${action}`, capability: null };
        }
        const prerequisite = capability === 'vision' ? 'MLX-VLM' : 'mflux';
        const detail = model
          ? `Check ${prerequisite} in Settings → Prerequisites.`
          : `${name} needs an approved local model. Check ${prerequisite} in Settings → Prerequisites.`;
        return { name, model, residency: "unavailable", detail, capability: null };
      }
      return { name, model, residency: loaded ? "hot" : "on demand", detail: "", capability };
    }
    const models = [
      { name: "Main Assistant", model: chatModel, residency: chatResidency, detail: "", capability: null },
      { name: "Reasoning", model: chatModel, residency: reasoningResidency, detail: reasoningResidency === "unsupported" ? "The selected Chat model does not offer reasoning." : "Shares the Chat model", capability: null },
      { name: "Coding", model: codingModel, residency: codingResidency, detail: "ZER0 Coding default", capability: null },
      mediaRole("Vision", runtime?.visionModel, authority.visionAvailable, runtime?.visionLoaded, "vision"),
      mediaRole("Image Generation", runtime?.imageModel, authority.imageAvailable, runtime?.imageLoaded, "image"),
      ...(runtimeReady && runtime.previousImageLoaded && !runtime.imageLoaded ? [{
        name: "Previous image model", model: undefined, residency: "hot", capability: "image" as const,
        detail: access === "admin" ? "Unload to free memory." : "Still loaded.",
      }] : []),
    ];
    return <Panel className="mb-4" padded={false}>
      <div className="border-b border-border px-5 py-4">
        <h2 className="text-sm font-semibold">Model roles</h2>
        {lastReplyPeak && <p className="mt-1 text-xs text-muted">{lastReplyPeak} · MLX worker memory during its last measured reply</p>}
      </div>
      {models.map((m) => {
        const action = m.residency === "hot" ? "unload" : "load";
        const capability = m.capability;
        return <div key={m.name} className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-4 last:border-0">
          <div className="min-w-0">
            <p className="font-medium">{m.name}</p>
            {m.model && <p className="break-words text-xs text-subtle">{m.model}</p>}
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Badge variant={m.residency === "hot" ? "ready" : m.residency === "shared" ? "warn" : "default"}>{m.residency.toUpperCase()}</Badge>
            {m.detail && <span className="text-xs text-muted">{m.detail}</span>}
            {capability && access === "admin" && (
              <Button
                variant="secondary"
                size="sm"
                aria-label={`${action === "load" ? "Load" : "Unload"} ${m.name}`}
                disabled={!canControlModels || busyCapability !== null}
                onClick={() => void controlOptional(capability, action)}
              >
                {busyCapability === capability ? "Working…" : action === "load" ? "Load" : "Unload"}
              </Button>
            )}
          </div>
        </div>;
      })}
    </Panel>;
  };

  const admission = <>
      <RecallIndicatorPanel />
      <Panel className="mb-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <Meta>Optional-load admission</Meta>
            <p className="mt-1 text-sm text-muted">Vision and Image Generation remain Supervisor-controlled.</p>
          </div>
          <Badge variant={ram?.policy.admissionState === "allow" ? "ready" : "warn"}>
            {(ram?.policy.admissionState ?? "wait").toUpperCase()}
          </Badge>
        </div>
        <p className="mt-3 text-sm text-muted">{ram?.policy.reason ?? "Waiting for RAM Police telemetry."}</p>
        {ram ? <p className="mt-2 text-xs text-subtle">Requires {ram.policy.optionalLoadHeadroomGb.toFixed(1)} GB of headroom and waits if swap rises quickly.</p> : null}
      </Panel>
  </>;

  return (
    <div className="h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <PageHeader
        kicker="Local weights"
        title="Models"
        hint="Model selection, roles and local runtime settings."
        actions={access === "admin" ? <Button variant="secondary" size="sm" onClick={() => setNav("overview")}>System overview</Button> : undefined}
      />
      {error ? <Panel className="mb-4"><p className="text-sm text-danger">{error}</p></Panel> : null}
      {access !== "admin" && <div className="mb-4 grid gap-3 sm:grid-cols-2 md:grid-cols-3 2xl:grid-cols-6">
        <Panel><Meta>Runtime</Meta><p className="mt-2 text-2xl font-semibold">{runtimeReady ? "Healthy" : runtime?.state?.toUpperCase() ?? "—"}</p><p className="mt-1 break-words text-xs text-muted">{runtime?.model ?? "Waiting for Supervisor"}</p></Panel>
        <Panel><Meta>System memory</Meta><p className="mt-2 text-2xl font-semibold tabular-nums">{memoryUsedGb === undefined ? "—" : `${memoryUsedGb.toFixed(1)} GB`}</p><p className="mt-1 text-xs text-muted">{ram ? `${ram.totalGb.toFixed(1)} GB total` : "Waiting for RAM Police"}</p></Panel>
        <Panel><Meta>Last throughput</Meta><p className="mt-2 text-2xl font-semibold">{throughput === undefined || throughput === null ? "—" : `${throughput.toFixed(1)} tok/s`}</p><p className="mt-1 text-xs text-muted">Measured inference sample</p></Panel>
        <Panel><Meta>Temperature</Meta><p className="mt-2 text-2xl font-semibold">{ram?.temperature && (ram.temperature.cpuC !== null || ram.temperature.gpuC !== null) ? `CPU ${ram.temperature.cpuC === null ? "—" : ram.temperature.cpuC.toFixed(0)}° · GPU ${ram.temperature.gpuC === null ? "—" : ram.temperature.gpuC.toFixed(0)}°` : "—"}</p><p className="mt-1 text-xs text-muted">{temperatureHint}</p></Panel>
        <PerformanceTiles ram={ram} now={now} />
      </div>}
      {access === "admin"
        ? <ModelLibraryPanel sidebar={{ roles: renderRoles, admission }} />
        : <>{renderRoles(null)}{admission}</>}
    </div>
  );
}

export function SettingsView() {
  const settings = useZeroOS((s) => s.settings);
  const updateSettings = useZeroOS((s) => s.updateSettings);
  const access = useZeroOS((s) => presentationAccess(s.access, s.localSeat));
  const projectNavigationTarget = useZeroOS((s) => s.projectNavigationTarget);
  const clearProjectNavigationTarget = useZeroOS((s) => s.clearProjectNavigationTarget);
  const theme = useZeroOS((s) => s.theme);
  const setTheme = useZeroOS((s) => s.setTheme);
  const [requestedTab, setTab] = useState(() => projectNavigationTarget?.state === "deleted" ? "data-storage" : "general");

  useEffect(() => {
    if (projectNavigationTarget?.state === "deleted") clearProjectNavigationTarget();
  }, [projectNavigationTarget, clearProjectNavigationTarget]);

  const tabs = [
    ["general", "General"],
    ["appearance", "Appearance"],
    ["data-storage", "Data & Storage"],
    ...(access === "admin" ? [] : [["access", "Access"]]),
    ...(access === "admin" ? [["models", "Models"], ["runtime", "Runtime"], ["prerequisites", "Prerequisites"], ["skills", "Skills"]] : []),
  ];
  const tab = tabs.some(([id]) => id === requestedTab) ? requestedTab : "general";
  if (tab !== requestedTab) setTab(tab);

  return (
    <div className="zero-settings h-full min-w-0 overflow-x-hidden overflow-y-auto p-4 sm:p-6">
      <PageHeader kicker="Configuration" title="Settings" />
      <div className="grid items-start gap-6">
        <nav className="flex flex-wrap gap-1 border-b border-border" aria-label="Settings sections">
          {tabs.map(([id, label]) => (
            <button
              key={id}
              type="button"
              aria-pressed={tab === id}
              data-selected={tab === id}
              onClick={() => setTab(id)}
              className={cn(
                "zero-action-row min-h-11 rounded-md px-4 py-2 text-left text-sm",
                tab === id ? "zero-selected bg-panel text-fg" : "text-muted hover:text-fg",
              )}
            >
              {label}
            </button>
          ))}
        </nav>
        {tab === "models" ? <ModelLibraryPanel /> : tab === "runtime" ? <RuntimeSettings /> : tab === "prerequisites" ? <PrerequisitesSettings /> : tab === "skills" ? <ImportedSkillsPanel /> : <Panel className={tab === "data-storage" ? "max-w-4xl" : "max-w-xl"}>
          <p className="text-[11px] tracking-[0.14em] text-subtle uppercase">Settings / {tab}</p>
          <h2 className="mt-1 mb-5 text-xl font-semibold">{tab === "data-storage" ? "Data & Storage" : tab[0].toUpperCase() + tab.slice(1)}</h2>
          {tab === "data-storage" ? <RecentlyDeletedView /> : tab === "general" ? (
            <div className="space-y-5">
              <label className="block">
                <span className="mb-1 block text-sm">Display name</span>
                <Input value={settings.displayName} onChange={(e) => updateSettings({ displayName: e.target.value })} />
              </label>
            </div>
          ) : tab === "appearance" ? (
            <AppearanceControls theme={theme} setTheme={setTheme} appearance={settings.appearance} setAppearance={appearance => updateSettings({ appearance })}/>
          ) : tab === "access" ? (
            <OwnAccessView />
          ) : null}
        </Panel>}
      </div>
    </div>
  );
}
