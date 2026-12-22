import {subscribeModelChanges} from '@/lib/zeroos/modelLibraryApi';
import {FirstRunModelOffer} from './models/FirstRunModelOffer';
"use client";
import {ShellCanvas,DesktopSidebar,MainColumn} from './presentation/Shell';
import {ProtectedPresentation} from '../ui/protected-presentation';

import { MAC_CHAT_SETS, showsEveryChatSet } from "@/lib/zeroos/macChatList";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { TooltipProvider } from "@/components/ui/tooltip";
import { toast, Toaster } from "sonner";
import { STOP_STAGES_LIST, useZeroOS } from "@/lib/zeroos/store";
import { DEFAULT_NAV, presentationAccess } from "@/lib/zeroos/nav";
import { getSupervisorStatus, getRuntimeAvailability } from "@/lib/zeroos/lifecycleApi";
import { residencyFromRuntime } from "@/lib/zeroos/runtimeResidency";
import { establishSession } from "@/lib/zeroos/sessionApi";
import { recoverChatRequest, setObservationEnabled } from "@/lib/zeroos/chatRequest";
import { createStartupHydrationCoordinator } from "@/lib/zeroos/startupHydration";
import { conversationDurability } from "@/lib/zeroos/conversationApi";
import { clearNewChatSelection, hasNewChatSelectionForAccess, shouldOpenNewChat } from "@/lib/zeroos/chatNavigation";
import { BootScreen } from "./BootScreen";
import { ShutdownScreen } from "./ShutdownScreen";
import { createSupervisorDeadline, reportSupervisorOutcome, SUPERVISOR_VIEW_START, type SupervisorOutcome, type SupervisorView } from "@/lib/zeroos/supervisorConnection";
import { SupervisorStatusScreen } from "./SupervisorStatusScreen";
import { followStoredTheme } from "@/lib/zeroos/themeSync";
import { LockoutScreen } from "./LockoutScreen";
import { Sidebar } from "./Sidebar";
import { TopBar } from "./TopBar";
import { ConversationSaveNotice } from "./ConversationSaveNotice";
import { ChatPane } from "./ChatPane";
import { ChatSetupReturn } from "./ChatSetupReturn";
import { useLocalMacSeat } from "./RoleSwitcher";
import { applyAppearance } from "@/lib/zeroos/appearance";
import { UsersAccessView } from "./users";
import { BioVaultView } from "./BioVault";
import {
  ActivityView,
  AssetsView,
  FilesView,
  HistoryView,
  KnowledgeView,
  MemoryView,
  ModelsView,
  ProjectsView,
  SettingsView,
} from "./workspace";
import {
  BackupView,
  DiagnosticsView,
  LogsView,
  NetworkView,
  OverviewView,
  PermissionsView,
  PowerView,
  RamPoliceView,
  RecoveryView,
  SecurityView,
  StorageView,
  SystemView,
} from "./admin";

import { studioAccess, studioContentIdentity, studioContentAllowed, revalidateStudioAccess, pauseStudioContent, observeStudioFetch } from '@/lib/zeroos/studioAccess';
import { Button } from '@/components/ui/button';

const STARTUP_CHAT_SESSION_KEY = "zeroos-startup-chat-session";

/** Fix B6: a tab-return access recheck that has not answered by then fails closed. */
const TAB_RETURN_RECHECK_LIMIT_MS = 10_000;
const SYSTEM_STATUS_PAGES = ['system', 'overview', 'ram'];

export function AppShell() {
  useLocalMacSeat();
  const studio = useSyncExternalStore(studioAccess.subscribe, studioAccess.get);
  const [contentReady, setContentReady] = useState(false);
  const hydratedIdentity=useRef<string|null>(null);
  const bootIdentity=useRef<string|null>(null);
  const [accessRetry, setAccessRetry] = useState(0);
  const appearance = useZeroOS((s) => s.settings.appearance);
  const hydrated = useZeroOS((s) => s.hydrated);
  const lifecycle = useZeroOS((s) => s.lifecycle);
  const lifecycleRequest = useZeroOS((s) => s.lifecycleRequest);
  const shutdownIssue = useZeroOS((s) => s.shutdownIssue);
  const nav = useZeroOS((s) => s.nav);
  const access = useZeroOS((s) => s.access);
  const level = useZeroOS((s) => presentationAccess(s.access, s.localSeat));
  const hydratedSet = useRef<typeof access | undefined>(undefined);
  const deferredContentRead = useRef<{identity: string; access: typeof access} | null>(null);
  const acceptedReadOnly = useRef(false);
  const conversationLoad = useSyncExternalStore(conversationDurability.subscribe, () => conversationDurability.get(access));
  const waitingForChatWork = studio.enabled && !contentReady && hydratedSet.current === access &&
    hydratedIdentity.current !== null && hydratedIdentity.current === studioContentIdentity(studio) &&
    (conversationLoad.activeRequests > 0 || conversationLoad.pending > 0);
  // Browser/Supervisor readiness does not establish a canonical chat selection.
  // Exceptional recovery states keep their existing notice and controls visible.
  const chatLoading = conversationLoad.revision === null && conversationLoad.status === "loading"
    && !conversationLoad.restored && !conversationLoad.resolving;
  const theme = useZeroOS((s) => s.theme);
  const [menu, setMenu] = useState(false);
  const [supervisorChecked, setSupervisorChecked] = useState(false);
  const [supervisorError, setSupervisorError] = useState("");
  const [runtimeUnavailable, setRuntimeUnavailable] = useState(false);
  const [supervisorReconnecting, setSupervisorReconnecting] = useState(false);
  const supervisorView: SupervisorView = { checked: supervisorChecked, error: supervisorError, runtimeUnavailable, reconnecting: supervisorReconnecting };
  // nextSupervisorView owns every transition; the ref is its latest result so async callbacks never
  // read a stale render. The four useState slots stay separate (same order as before b04).
  const supervisorViewRef = useRef<SupervisorView>(SUPERVISOR_VIEW_START);
  const reportSupervisor = (outcome: SupervisorOutcome) => reportSupervisorOutcome(supervisorViewRef, outcome, (next) => {
    setSupervisorChecked(next.checked); setSupervisorError(next.error); setRuntimeUnavailable(next.runtimeUnavailable); setSupervisorReconnecting(next.reconnecting);
  });
  const openedStartupChatRef = useRef<string|null>(null);
  // Supervisor-unavailable deadline (monotonic clock). A ref so restarts of the sync effect
  // (for example a studio.generation bump) do not restart the deadline.
  const supervisorDeadlineRef = useRef(createSupervisorDeadline());
  const statusReadGeneration = useRef(0);
  const startupHydrationRef = useRef(createStartupHydrationCoordinator());
  // Fix B6 (the Owner t1084u, t1095s3612): leaving and returning to the tab pauses content and rechecks
  // access (pauseStudioContent, then revalidateStudioAccess on return). That recheck rendered the
  // access-recovery gate, whose body is Users & Access, for a split second. Now, once the page has
  // been shown with verified access, a tab hide/return keeps the current page rendered while the
  // recheck runs: the fetch fence still blocks content requests until the server answers. An answer
  // other than 'allowed' (held, no-session, unavailable, …) shows the existing gate on the very next
  // render. The initial load, a recheck that was not a tab hide/return, and any real access change
  // still block until verified. Nav never changes; admin rights are never cached here.
  // While that recheck is in flight the page is non-interactive (inert, Send disabled) with a subtle
  // "Checking access…" notice. A recheck that has not answered within TAB_RETURN_RECHECK_LIMIT_MS fails
  // closed: the page is blocked behind the existing gate until access is verified again.
  const pageShownRef = useRef(false);
  const resumeRecheckRef = useRef(false);
  const systemReconnectRef = useRef(false);
  const [, setRecheckExpired] = useState(0);
  const [missingChatIdentity, setMissingChatIdentity] = useState<string | null>(null);

  // Switching from ZER0 to a visible browser window need not fire visibilitychange.
  useEffect(() => {
    const onFocus = () => {
      if (pageShownRef.current && document.visibilityState !== 'hidden' && studioContentAllowed())
        void useZeroOS.getState().refreshSelectedConversation();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, []);

  useEffect(() => {
    const restoreFetch = observeStudioFetch(window);
    const pause = () => {
      const phase = studioAccess.get().phase;
      if (phase === 'reconnecting') systemReconnectRef.current = pageShownRef.current;
      else if (phase !== 'allowed') systemReconnectRef.current = false;
      startupHydrationRef.current.cancel(); setObservationEnabled(false); setContentReady(false);
    };
    const unsubscribe = studioAccess.subscribe(pause);
    let recheckDeadline: number | undefined;
    const expireRecheck = () => {
      recheckDeadline = undefined;
      if (!resumeRecheckRef.current || studioAccess.get().phase !== 'checking') return;
      resumeRecheckRef.current = false; pageShownRef.current = false; setRecheckExpired(value => value + 1);
    };
    const resume = () => {
      if (!studioAccess.get().enabled) return;
      // Hiding the tab already pauses (phase 'checking'); the return keeps that routine recheck.
      const phase = studioAccess.get().phase;
      if (pageShownRef.current && (phase === 'allowed' || (phase === 'checking' && resumeRecheckRef.current))) resumeRecheckRef.current = true;
      pauseStudioContent();
      if (document.visibilityState === 'hidden') return;
      void revalidateStudioAccess().catch(() => reportSupervisor({ kind: 'access-revalidation-failed', message: 'The local service could not be reached during access revalidation.' }));
      if (resumeRecheckRef.current) {
        if (recheckDeadline !== undefined) window.clearTimeout(recheckDeadline);
        recheckDeadline = window.setTimeout(expireRecheck, TAB_RETURN_RECHECK_LIMIT_MS);
      }
    };
    document.addEventListener('visibilitychange', resume);
    window.addEventListener('pageshow', resume);
    const timer = window.setInterval(() => {
      if ((studioAccess.get().enabled || !studioContentAllowed()) && document.visibilityState !== 'hidden') {
        const current = useZeroOS.getState();
        const retainPresentationOnTransportLoss = pageShownRef.current &&
          SYSTEM_STATUS_PAGES.includes(current.nav) && ['ready','active'].includes(current.lifecycle);
        void revalidateStudioAccess('all', { retainPresentationOnTransportLoss }).catch(() => {
          pauseStudioContent(); reportSupervisor({ kind: 'access-revalidation-failed', message: 'The local service could not be reached during access revalidation.' });
        });
      }
    }, 2000);
    return () => { if (recheckDeadline !== undefined) window.clearTimeout(recheckDeadline); restoreFetch(); unsubscribe(); clearInterval(timer); document.removeEventListener('visibilitychange', resume); window.removeEventListener('pageshow', resume); };
  }, []);

  useEffect(() => {
    // Boot has no content hydration identity. Retain its existing request owner only
    // after verified presentation, without granting READY content or native authority.
    const bootShown = hydrated && supervisorChecked && !supervisorError && !supervisorReconnecting
      && lifecycleRequest !== 'stop' && (lifecycleRequest === 'start' || lifecycle === 'starting'
        || lifecycle === 'off' && useZeroOS.getState().stopIndex < STOP_STAGES_LIST.length - 1);
    if (studioContentAllowed() && (contentReady || bootShown)) {
      if (bootShown) bootIdentity.current = studioContentIdentity(studio);
      pageShownRef.current = true; resumeRecheckRef.current = false; systemReconnectRef.current = false;
    }
    else if (!studio.enabled || !['checking','allowed','reconnecting'].includes(studio.phase)) {
      bootIdentity.current = null; pageShownRef.current = false; resumeRecheckRef.current = false; systemReconnectRef.current = false;
    }
  }, [contentReady, studio.enabled, studio.phase, studio.sessionId, studio.account, lifecycle, lifecycleRequest, hydrated, supervisorChecked, supervisorError, supervisorReconnecting]);

  useEffect(() => {
    applyAppearance(document.documentElement, appearance);
  }, [appearance]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  // W55: follow a theme another zeroOS tab saved, so this tab never writes its old one back.
  useEffect(() => followStoredTheme(window, useZeroOS), []);

  useEffect(() => {
    if (!hydrated) return;

    const touch = () => useZeroOS.getState().touchReasoningSession();
    const expire = () => useZeroOS.getState().expireReasoningSession();
    const disconnect = () => useZeroOS.getState().clearReasoningSession();

    window.addEventListener("pointerdown", touch, { passive: true });
    window.addEventListener("keydown", touch);
    window.addEventListener("wheel", touch, { passive: true });
    window.addEventListener("offline", disconnect);
    window.addEventListener("pagehide", disconnect);
    document.addEventListener("visibilitychange", expire);

    const timer = window.setInterval(expire, 15_000);
    expire();

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointerdown", touch);
      window.removeEventListener("keydown", touch);
      window.removeEventListener("wheel", touch);
      window.removeEventListener("offline", disconnect);
      window.removeEventListener("pagehide", disconnect);
      document.removeEventListener("visibilitychange", expire);
    };
  }, [hydrated]);

  useEffect(() => {
    if (!hydrated) {
      const unsub = useZeroOS.persist.onFinishHydration(() => {
        useZeroOS.getState().setHydrated();
      });
      if (useZeroOS.persist.hasHydrated()) useZeroOS.getState().setHydrated();
      return unsub;
    }
    return undefined;
  }, [hydrated]);

  useEffect(() => {
    if (!hydrated) return;

    let cancelled = false;
    let connectionRetries = 0;
    let issueReads = 0;
    let modelRead = 0;
    let publishingSupervisorStatus = false;
    const publishSupervisorStatus = (patch: Partial<ReturnType<typeof useZeroOS.getState>>) => {
      publishingSupervisorStatus = true;
      try { useZeroOS.setState(patch); } finally { publishingSupervisorStatus = false; }
    };
    const running = (life: string) => life === 'ready' || life === 'active';
    const refreshModels = async (retry = true) => {
      if (!running(useZeroOS.getState().lifecycle) || !studioContentAllowed()) return;
      const read = ++modelRead, generation = studioAccess.get().generation, identity = studioContentIdentity();
      const current = () => !cancelled && read === modelRead && studioContentAllowed() &&
        studioAccess.get().generation === generation && studioContentIdentity() === identity &&
        running(useZeroOS.getState().lifecycle);
      try {
        const view = await getRuntimeAvailability();
        if (!current() || !running(view.lifecycle)) return;
        setMissingChatIdentity(view.chatSelection === 'unset' ? identity : null);
        useZeroOS.setState({ imageAvailable: view.runtime.imageAvailable ?? null });
      } catch {
        if (!current()) return;
        // A failed read cannot confirm a Chat assignment. Retry the read, never the mutation.
        useZeroOS.setState({ imageAvailable: null });
        if (retry) window.setTimeout(() => { if (current()) void refreshModels(false); }, 2000);
      }
    };
    const watchedGeneration = studioAccess.get().generation;
    const watchedIdentity = studioContentIdentity();
    const stopWatchingModels = subscribeModelChanges(chatCleared => {
      // A successful removal can block Send immediately. Only a current status read can enable it.
      if (chatCleared && !cancelled && studioContentAllowed() && watchedIdentity &&
          watchedGeneration === studioAccess.get().generation && watchedIdentity === studioContentIdentity() &&
          running(useZeroOS.getState().lifecycle)) setMissingChatIdentity(watchedIdentity);
      void refreshModels();
    });
    // A whole Start or Stop can finish while one GET is in flight, leaving the request slot empty again.
    const stopWatching = useZeroOS.subscribe((next, previous) => {
      if (next.lifecycle !== previous.lifecycle || next.lifecycleRequest !== previous.lifecycleRequest ||
          next.shutdownHandoff !== previous.shutdownHandoff || next.shutdownIssue !== previous.shutdownIssue) {
        statusReadGeneration.current++;
        if (next.lifecycle !== previous.lifecycle && !running(next.lifecycle)) modelRead++;
        if (!publishingSupervisorStatus && running(next.lifecycle) && !running(previous.lifecycle)) void refreshModels();
      }
    });

    const sync = async () => {
      // The interval already owns retries during the bounded System reconnect.
      if (studioAccess.get().phase === 'reconnecting') return;
      let ownsStatusRead = () => !cancelled;
      try {
        await establishSession();
        await revalidateStudioAccess();
        if (cancelled) return;
        if (!studioContentAllowed()) {
          supervisorDeadlineRef.current.reached();
          reportSupervisor({ kind: 'content-not-allowed' });
          return;
        }
        const readingIssue = useZeroOS.getState().shutdownIssue;
        const readingGeneration = studioAccess.get().generation;
        let reading = ++statusReadGeneration.current;
        ownsStatusRead = () => !cancelled && reading === statusReadGeneration.current &&
          studioAccess.get().generation === readingGeneration;
        const modelReadAtStatus = ++modelRead;
        const modelsCurrent = () => modelReadAtStatus === modelRead;
        let status;
        if (studioAccess.get().enabled) {
          try { status = await getRuntimeAvailability(); }
          catch {
            if (!ownsStatusRead()) return;
            supervisorDeadlineRef.current.reached();
            reportSupervisor({ kind: 'runtime-status-unavailable' });
            window.setTimeout(() => { if (!cancelled) void sync(); }, 2000); return;
          }
        } else status = await getSupervisorStatus();
        if (!ownsStatusRead()) return;
        // A content summary can prove a return to running or Recovery, but only detailed OFF carries a receipt.
        if (readingIssue && status.lifecycle === 'off' && !('bootStages' in status) && studioAccess.get().admin) {
          try { status = await getSupervisorStatus(); } catch { /* Keep the unconfirmed notice. */ }
          if (!ownsStatusRead()) return;
        }
        const identity = studioContentIdentity();
        // Legacy detail describes the worker. Read both chosen-role facts using the compact model view.
        const needsModelFacts = !('chatSelection' in status) && running(status.lifecycle);
        if (modelsCurrent() && 'chatSelection' in status) {
          setMissingChatIdentity(status.chatSelection === 'unset' ? identity : null);
        } else if (modelsCurrent() && !needsModelFacts) setMissingChatIdentity(null);
        reportSupervisor({ kind: 'status-read' });
        if (readingIssue && (status.lifecycle === 'stopping' || status.lifecycle === 'off' &&
            (!('shutdownCompletedAt' in status) || !status.shutdownCompletedAt))) {
          reportSupervisor({ kind: 'connected' });
          reportSupervisor({ kind: 'content-checked' });
          if (status.lifecycle === 'stopping' && ++issueReads <= 45) {
            window.setTimeout(() => { if (ownsStatusRead()) void sync(); }, 2000);
          }
          return;
        }

        const currentState = useZeroOS.getState();
        const currentNav = currentState.nav;
        const resetReasoning = status.lifecycle === "off" || status.lifecycle === "recovery";
        const sessionCapability = resetReasoning ? "auto" : currentState.capability;
        const runtimeReady = (status.lifecycle === "ready" || status.lifecycle === "active") && status.runtime.state === "ready";
        publishSupervisorStatus({
          lifecycle: status.lifecycle,
          shutdownIssue: undefined,
          // An unrelated status read cannot settle this tab's confirmed shutdown handoff.
          lifecycleRequest: currentState.shutdownHandoff && currentState.lifecycleRequest === 'stop' ? 'stop' : null,
          ...(modelsCurrent() ? { imageAvailable: needsModelFacts ? null : status.runtime.imageAvailable ?? null } : {}),
          capability: sessionCapability,
          reasoningChats: resetReasoning ? {} : currentState.reasoningChats,
          reasoningLastActivityAt: resetReasoning ? 0 : currentState.reasoningLastActivityAt,
          ...('bootStages' in status ? { bootIndex: status.bootIndex, stopIndex: status.stopIndex, recoveryPct: status.recovery.progress } : {}),
          nav:
            status.lifecycle === "recovery" && presentationAccess(access, currentState.localSeat) === "admin"
              ? "recovery"
              : currentNav === "recovery"
                ? DEFAULT_NAV[access]
                : currentNav,
          residency: residencyFromRuntime({
            ...status.runtime,
            loaded: runtimeReady && status.runtime.loaded,
            codingLoaded: runtimeReady && 'codingLoaded' in status.runtime && status.runtime.codingLoaded === true,
            visionLoaded: runtimeReady && status.runtime.visionLoaded === true,
            imageLoaded: runtimeReady && status.runtime.imageLoaded === true,
          }),
        });
        reading = statusReadGeneration.current; // This read may itself have published a lifecycle change.
        if (needsModelFacts && modelsCurrent()) void refreshModels();
        if (readingIssue) toast.error(readingIssue.detail);

        if (cancelled) return;

        // A fresh zeroOS app session starts in an empty chat. History remains
        // durable and available from the sidebar; only the default selection
        // changes so the user never lands in an old conversation accidentally.
        // sessionStorage survives a browser refresh, so refreshing a page does
        // not create another empty chat or move the user away from the current
        // workspace. The marker is cleared once the Supervisor reaches OFF,
        // allowing the next real zeroOS start in this tab to open a fresh chat.
        // The blank entry is admitted after fresh canonical hydration below.
        if (status.lifecycle === "off") {
          openedStartupChatRef.current = null;
          window.sessionStorage.removeItem(STARTUP_CHAT_SESSION_KEY);
          clearNewChatSelection();
        }

        supervisorDeadlineRef.current.reached();
        reportSupervisor({ kind: 'connected' });
        setObservationEnabled(true);
        await recoverChatRequest();
        if (!cancelled && studioContentAllowed()) reportSupervisor({ kind: 'content-checked' });
      } catch (error) {
        if (!ownsStatusRead()) return;
        if (studioAccess.get().enabled && (error as { status?: number })?.status && [401, 403].includes((error as { status: number }).status)) {
          supervisorDeadlineRef.current.reached();
          reportSupervisor({ kind: 'auth-refused' });
          return;
        }
        // Deadline and the connectionRetries < 120 cap live in supervisorConnection.ts.
        const next = supervisorDeadlineRef.current.fail(error, connectionRetries);
        reportSupervisor({ kind: 'connection-failed', failure: next });
        if (next.kind === "retry") {
          connectionRetries += 1;
          window.setTimeout(() => {
            if (!cancelled) void sync();
          }, next.delayMs);
          return;
        }
        useZeroOS.getState().clearReasoningSession();
      }
    };

    void sync();

    return () => {
      cancelled = true;
      stopWatchingModels();
      stopWatching();
    };
  }, [hydrated, access, studio.generation, accessRetry, shutdownIssue]);

  useEffect(() => {
    const identity = studioContentIdentity();
    const deferred = deferredContentRead.current;
    const discarded = deferred !== null && (deferred.identity !== identity || deferred.access !== access);
    if (discarded) deferredContentRead.current = null;
    if (!hydrated || !supervisorChecked || !studioContentAllowed()) return;
    if (waitingForChatWork && identity) {
      // Resume only the previously shown session and chat set, after their outstanding work finishes.
      deferredContentRead.current = {identity, access};
      startupHydrationRef.current.cancel();
      return;
    }
    // An ordinary identity or set change may already have started a separate hydration.
    // It must not import the previous session's chat or Projects when the deferred read is discarded.
    const readOnly = discarded || deferredContentRead.current !== null;
    let cancelled = false;
    let conversationsReady = !studio.enabled;
    const generation = studio.generation;
    const conversations = startupHydrationRef.current.transition(
      lifecycle, `conversations:${access}`,
      async lease => { conversationsReady = await useZeroOS.getState().hydrateConversations(access, lease, readOnly); },
    );
    const projects = startupHydrationRef.current.transition(
      lifecycle, 'projects', lease => useZeroOS.getState().hydrateProjects(lease, readOnly),
    );
    if (conversations || projects) void Promise.all([conversations, projects]).then(() => {
      if (cancelled || generation !== studioAccess.get().generation || !studioContentAllowed() || !conversationsReady) return;
      const chatIdentity=studioContentIdentity();
      if(chatIdentity && openedStartupChatRef.current!==chatIdentity){
        const navigation=window.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming|undefined;
        const browserReload=navigation?.type==='reload',startupIdentity=window.sessionStorage.getItem(STARTUP_CHAT_SESSION_KEY);
        const sameIdentity=startupIdentity===chatIdentity||(chatIdentity==='disabled'&&startupIdentity==='1');
        // Hydration has already restored a valid blank descriptor and its same-tab surface.
        const explicitNewChat=sameIdentity&&browserReload&&hasNewChatSelectionForAccess(access);
        if(!explicitNewChat&&shouldOpenNewChat({explicitNewChat:false,startupSessionStarted:false,browserReload,identity:chatIdentity,startupIdentity})){
          const previousId=useZeroOS.getState().currentId;
          useZeroOS.getState().newConversation();
          // Recovery/pending ownership can refuse navigation. Do not certify a refused attempt.
          if(useZeroOS.getState().currentId===previousId)return;
        }
        openedStartupChatRef.current=chatIdentity;
        window.sessionStorage.setItem(STARTUP_CHAT_SESSION_KEY,chatIdentity);
      }
      acceptedReadOnly.current = readOnly;
      deferredContentRead.current = null;
      hydratedSet.current = access;
      hydratedIdentity.current=chatIdentity;setContentReady(true);
    });
    return () => { cancelled = true; };
  }, [access, hydrated, lifecycle, supervisorChecked, studio.generation, studio.enabled, accessRetry, waitingForChatWork]);

  useEffect(() => () => {
    startupHydrationRef.current.cancel();
  }, []);

  // One chat list on the Mac (macChatList.ts): also load the saved sets that are not open, so
  // their chats appear in Recents. Read-only for the server; it is the same load a set switch does.
  const localSeatForList = useZeroOS((s) => s.localSeat);
  useEffect(() => {
    if (!contentReady || !hydrated || !studioContentAllowed()) return;
    if (!showsEveryChatSet({ access, localSeat: localSeatForList })) return;
    for (const set of MAC_CHAT_SETS) if (set !== access) void useZeroOS.getState().hydrateConversations(set, undefined, acceptedReadOnly.current).catch(() => undefined);
  }, [contentReady, hydrated, access, localSeatForList, studio.generation]);

  if (!hydrated) {
    return <div className="min-h-dvh bg-bg" />;
  }

  if (!supervisorChecked || supervisorReconnecting || supervisorError) {
    return <SupervisorStatusScreen view={supervisorView} />;
  }

  if (shutdownIssue || lifecycleRequest === 'stop' || lifecycle === 'stopping'
    || (lifecycle === 'off' && useZeroOS.getState().stopIndex >= STOP_STAGES_LIST.length - 1)) return <ShutdownScreen />;
  if (!studio.enabled && !studioContentAllowed()) {
    const reopen = studio.sessionEnded && globalThis.window?.location?.origin === 'http://127.0.0.1:8080';
    return (
      <div className="flex min-h-dvh flex-col items-center justify-center gap-3 bg-bg px-6 text-center text-fg">
        <p role="status">{reopen
          ? 'In the zeroOS app on this Mac, choose Open zeroOS to restore access.'
          : 'Waiting for the local zeroOS service and access status…'}</p>
        <button onClick={() => setAccessRetry(value => value + 1)}>Check connection again</button>
      </div>
    );
  }
  // Recovery is an administrative control, not hydrated content. Return only its
  // existing presentation so fresh identity never exposes a stale shell/sidebar.
  const recoveryPresentation = studio.enabled && studio.reachable && studio.phase === 'allowed'
    && studio.admin === true && studio.account === 'studio' && Boolean(studio.sessionId)
    && level === 'admin' && lifecycleRequest === null;
  if (recoveryPresentation && lifecycle === 'startup_failed') {
    return <BootScreen key={studioContentIdentity(studio)} />;
  }
  if (recoveryPresentation && lifecycle === 'recovery') {
    return <TooltipProvider delayDuration={200}>
      <main className="h-dvh overflow-auto bg-bg text-fg"><RecoveryView /></main>
      <Toaster theme={theme === 'light' ? 'light' : 'dark'} position="bottom-right" />
    </TooltipProvider>;
  }
  // Only 'checking' (the recheck in flight) or 'allowed' (re-hydrating after it) keep the page.
  const bootPresentation = lifecycleRequest === 'start' || lifecycle === 'off' || lifecycle === 'starting';
  const sameIdentity=hydratedIdentity.current===studioContentIdentity(studio);
  const sameBootIdentity=bootIdentity.current!==null && bootIdentity.current===studioContentIdentity(studio);
  const routineRecheck = (sameIdentity || bootPresentation && sameBootIdentity) && resumeRecheckRef.current && studio.enabled && (studio.phase === 'checking' || studio.phase === 'allowed');
  const connectionInterrupted = studio.phase === 'reconnecting' && pageShownRef.current;
  const retainingSystem = (connectionInterrupted || systemReconnectRef.current) &&
    sameIdentity && studio.admin === true && SYSTEM_STATUS_PAGES.includes(nav) &&
    ['reconnecting','allowed'].includes(studio.phase);
  const recheckInFlight = (routineRecheck && studio.phase === 'checking') ||
    (retainingSystem && (connectionInterrupted || !contentReady));
  // BootScreen has no protected content; READY-only hydration must not hide Start.
  // Access denial still gates it, and every content-bearing shell keeps identity custody.
  if (studio.enabled && ((!sameIdentity && !bootPresentation) || !routineRecheck && !retainingSystem && (!studioContentAllowed() || (!contentReady && ['ready','active'].includes(lifecycle))))) {
    const retry = () => { pauseStudioContent(); startupHydrationRef.current.cancel(); setAccessRetry(value => value + 1); };
    if (studio.phase === 'allowed') {
      return <main className="grid min-h-dvh place-content-center gap-4 bg-bg px-6 text-fg">
        <div className="zero-entry-feedback text-center">
          <p role="status" className="text-sm text-muted">Refreshing your content</p>
          <Button variant="outline" size="sm" className="mt-3" onClick={retry}>Check access again</Button>
        </div>
        <ConversationSaveNotice />
      </main>;
    }
    const checking = studio.phase === 'checking';
    const held = studio.phase === 'held';
    return <TooltipProvider delayDuration={200}>
      <div className="zero-shell flex h-dvh flex-col bg-bg text-fg">
        <TopBar onMenu={() => undefined} accessRecovery />
        <div className="border-b border-border bg-elevated px-5 py-4" role="status">
          <h1 className="font-semibold">Content paused</h1>
          <p className="mt-1 text-sm text-muted">{studio.message}</p>
          {studio.phase === 'no-session' && <p className="mt-2 text-sm">In the zeroOS launcher on this Mac, choose Open zeroOS to restore access.</p>}
          <div className="mt-3 flex gap-2">
            {held && <Button variant="outline" size="sm" onClick={() => useZeroOS.getState().setNav('users')}>Users & Access</Button>}
            <Button variant="outline" size="sm" onClick={() => useZeroOS.getState().setNav('power')}>Power</Button>
            <Button variant="outline" size="sm" onClick={retry}>Check access again</Button>
          </div>
        </div>
        <main className="min-h-0 flex-1 overflow-auto" aria-busy={checking || undefined}>{checking ? null : nav === 'power' ? <PowerView safetyOnly /> : held ? <UsersAccessView /> : null}</main>
      </div>
      <Toaster theme={theme === 'light' ? 'light' : 'dark'} position="bottom-right" />
    </TooltipProvider>;
  }

  if (lifecycleRequest === "start") {
    return <BootScreen key={studioContentIdentity(studio)} accessChecking={recheckInFlight} />;
  }

  if (lifecycleRequest === "stop") {
    return <ShutdownScreen />;
  }

  if (lifecycle === "off") {
    return useZeroOS.getState().stopIndex >= STOP_STAGES_LIST.length - 1
      ? <ShutdownScreen />
      : <BootScreen key={studioContentIdentity(studio)} accessChecking={recheckInFlight} />;
  }

  if (lifecycle === "starting") {
    return <BootScreen key={studioContentIdentity(studio)} accessChecking={recheckInFlight} />;
  }


  // Off the local Mac seat the lockout has no switch; on the seat administration and
  // Recovery open directly (presentation only; the server still requires its ticket).
  if ((lifecycle === "startup_failed" || lifecycle === "recovery") && level !== "admin") {
    return <LockoutScreen />;
  }

  return (
    <ProtectedPresentation.Provider value={recheckInFlight}><TooltipProvider delayDuration={200}>
      <ShellCanvas>
        <DesktopSidebar inert={recheckInFlight || undefined}>
          <Sidebar />
        </DesktopSidebar>
        <Sheet open={menu} onOpenChange={setMenu}>
          <SheetContent inert={recheckInFlight||undefined} side="left" className="h-dvh max-h-dvh w-[min(88vw,20rem)] min-w-0 p-0 [&>button]:hidden">
            <Sidebar onNavigate={() => setMenu(false)} />
          </SheetContent>
        </Sheet>
        {recheckInFlight ? <p role="status" data-access-rechecking="" className="pointer-events-none fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-full border border-border bg-panel/90 px-3 py-1 text-xs text-muted shadow-sm">{retainingSystem ? 'Reconnecting…' : 'Checking access…'}</p> : null}
        <MainColumn inert={recheckInFlight || undefined}>
          <TopBar onMenu={() => setMenu(true)} />
          {recoveryPresentation && !recheckInFlight && (lifecycle === 'ready' || lifecycle === 'active') &&
            <FirstRunModelOffer key={studioContentIdentity(studio)} />}
          <ConversationSaveNotice />
          {nav === "models" && <ChatSetupReturn />}
          <main className="min-h-0 min-w-0 flex-1 overflow-hidden">
            {(nav === "chat" || nav === "imagine") && (chatLoading ? (
              <div role="status" className="flex h-full items-center justify-center px-6 text-sm text-muted">
                Loading your conversations…
              </div>
            ) : <ChatPane chatModelSetup={missingChatIdentity && missingChatIdentity === studioContentIdentity(studio)
                ? recoveryPresentation ? 'choose' : 'ask-admin' : undefined} />)}
            {nav === "history" && <HistoryView />}
            {nav === "files" && <FilesView />}
            {nav === "projects" && <ProjectsView />}
            {nav === "knowledge" && <KnowledgeView />}
            {nav === "memory" && <MemoryView />}
            {nav === "assets" && <AssetsView />}
            {nav === "biovault" && <BioVaultView />}
            {nav === "activity" && <ActivityView />}
            {nav === "models" && <ModelsView />}
            {nav === "permissions" && <PermissionsView />}
            {nav === "system" && <SystemView />}
            {nav === "overview" && <OverviewView />}
            {nav === "diagnostics" && <DiagnosticsView />}
            {nav === "storage" && <StorageView />}
            {nav === "backup" && <BackupView />}
            {nav === "security" && <SecurityView />}
            {nav === "power" && <PowerView />}
            {nav === "recovery" && <RecoveryView />}
            {nav === "ram" && <RamPoliceView />}
            {nav === "network" && <NetworkView />}
            {nav === "logs" && <LogsView />}
            {nav === "users" && <UsersAccessView />}
            {nav === "settings" && <SettingsView />}
          </main>
        </MainColumn>
      </ShellCanvas>
      <Toaster theme={theme === "light" ? "light" : "dark"} position="bottom-right" />
    </TooltipProvider></ProtectedPresentation.Provider>
  );
}
