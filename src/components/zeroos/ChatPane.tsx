import { ChatDataCard } from './ChatDataCard';
import { chatDataCardText, parseChatDataCardMessage } from '../../../shared/contracts/chatDataCard';
import { GeneratedDocumentCard } from './GeneratedDocumentCard';
import { DocumentWorkbench, type DocumentWorkbenchSource } from './DocumentWorkbench';
import { documentFilenameExtension } from '../../../shared/contracts/chatAttachments';
import {GeneratedImageDialog,GENERATED_IMAGE_EXPANDED_CLASS} from './presentation/GeneratedImage';
import { useChatTailScroll, TAIL_SLACK_PX } from './presentation/useChatTailScroll';
import {ResearchDisclosure} from './ResearchDisclosure';
"use client";
import {ChatPaneFrame,ChatLayout,ChatContent,ChatEmpty,ChatTranscript,ChatMessageFrame,ChatMessageBody,ComposerSlot} from './presentation/Chat';

import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type UIEvent } from "react";
import { flushSync } from "react-dom";
import { Check, ImageIcon, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { currentConversation, useZeroOS } from "@/lib/zeroos/store";
import type { Attachment, ImageDimensions } from "@/lib/zeroos/types";
import { getAssetStates, type AssetIdentityState } from "@/lib/zeroos/assetsApi";
import { conversationDurability } from "../../lib/zeroos/conversationApi";
import { prepareChatRequest, cancelChatRequest, chatRequestView, dispatchChatScroll } from "../../lib/zeroos/chatRequest";
import { PRODUCT05_COPY, canStop, composerStatus, endedEarlyLine, initialProduct05ChatState, shouldFollowTail, savedCompletion, showShortenedNotice, stopVisible, visibleText } from "../../lib/zeroos/product05ChatState";
import { Composer } from "./Composer";
import { useChatCompletion } from "./useChatCompletion";
import { useChatReducedMotion } from "./useChatReducedMotion";
import type { ChatRequestOrigin } from "../../../shared/contracts/chatRequest";
import { AttachmentFileCard } from "./AttachmentFileCard";
import { MarkdownMessage } from "./MarkdownMessage";
import { AssistantMessageControls } from "./AssistantMessageControls";
import { GeneratedImagePreview } from "./GeneratedImagePreview";
import { AccessAllowedAgain, ProtectedImage } from "./ProtectedResource";
import { SourceDisclosure } from "./SourceDisclosure";
import { LiveReply } from './LiveReply';
import { usePacedText } from './presentation/usePacedText';
import { liveReplyScroll, liveReplyTarget } from '../../lib/zeroos/liveTypingPacer';
import { EndedEarlyNotice } from './EndedEarlyNotice';
import { OwnerStopControl, ownedStopOrigin } from './OwnerStopControl';
import { selectTranscriptMessages, shouldFocusTranscript } from "./transcriptSelectAll";
import { explainChatRun, UNAVAILABLE } from '../../lib/zeroos/runExplanation';


const WELCOME_PROMPTS: Array<(name: string) => string> = [
  (name: string) => name ? `Hi ${name}, what's on your mind?` : "Hi, what's on your mind?",
  () => "Where should we start?",
  () => "Any new ideas to explore?",
];

export function ChatPane({chatModelSetup}: {chatModelSetup?: 'choose' | 'ask-admin'} = {}) {
  const access = useZeroOS(s => s.access);
  const durability = useSyncExternalStore(conversationDurability.subscribe, () => conversationDurability.get(access));
  const conv = useZeroOS(currentConversation);
  const projectState = useZeroOS(s => conv?.projectId ? s.projects.find(project => project.id === conv.projectId)?.state : undefined);
  const archivedProject = Boolean(conv?.projectId && projectState === "archived");
  const deletedProject = Boolean(conv?.projectId && (projectState === "deleted" || projectState === undefined));
  const archivedConversation = conv?.state === "archived";
  const deletedConversation = conv?.state === "deleted";
  const contentBlocked = conv?.experience === 'zer0' || durability.revision === null || durability.restored || durability.resolving || archivedProject || deletedProject || archivedConversation || deletedConversation;
  const displayName = useZeroOS((s) => s.settings.displayName);
  const visibleRequest = () => chatRequestView.forConversation?.(access, conv?.id ?? "") ?? chatRequestView.get();
  const request = useSyncExternalStore(chatRequestView.subscribe, visibleRequest);
  const ownsVisibleChat = request.active?.access === access && request.active.conversationId === conv?.id;
  const sending = Boolean(ownsVisibleChat);
  // PRODUCT-05C: feedback, Stop and scroll intent come from the shared chat-state selectors.
  const chat05 = request.chat05 ?? initialProduct05ChatState;
  const scope05 = { access, conversationId: conv?.id };
  const status05 = composerStatus(chat05, scope05);
  function runExplanation() {
    if (contentBlocked || request.previewStale || chat05.connectionLost) return UNAVAILABLE;
    const origin = request.active;
    if (ownsVisibleChat && origin && (!chat05.origin || chat05.origin.id !== origin.id ||
        chat05.origin.access !== access || chat05.origin.conversationId !== conv?.id ||
        chat05.origin.userMessageId !== origin.userMessageId)) return UNAVAILABLE;
    const phase = chat05.phase === 'waiting' ? 'waiting' : chat05.phase === 'working' ? 'running'
      : chat05.phase === 'stopping' ? 'stopping' : chat05.phase === 'stop_unconfirmed' ? 'unconfirmed' : 'admitting';
    return explainChatRun(conv ?? undefined, access, ownsVisibleChat && origin ? {origin, phase, waitingReason: chat05.waitingReason} : undefined);
  }
  const followTail = shouldFollowTail(chat05);
  // Stop is shown only once the server accepted the request, and only while the cancel route can take it.
  const stopOrigin = request.stopAvailable && stopVisible(chat05, scope05) ? ownedStopOrigin(chat05.origin, access, conv?.id) : null;
  const [admittedOrigin, setAdmittedOrigin] = useState<ChatRequestOrigin | null>(null);
  const completion = useChatCompletion({ terminal: request.terminal ?? null, access, conversationId: conv?.id ?? "",
    activeOrigin: request.active, admittedOrigin });
  const stopControl = stopOrigin ? <OwnerStopControl stopping={!canStop(chat05, scope05)} onStop={() => void cancelChatRequest(stopOrigin)} /> : null;
  const contextMetrics = request.context?.origin.access === access && request.context.origin.conversationId === conv?.id
    ? request.context.metrics : null;
  const activeTask = useZeroOS((s) => s.activeTask);
  const tickActiveTask = useZeroOS((s) => s.tickActiveTask);
  const cancelTask = useZeroOS((s) => s.cancelTask);
  const continueConversation = useZeroOS((s) => s.continueConversation);
  const bottom = useRef<HTMLDivElement>(null);
  const scrollIdentity = `${access}\0${conv?.id ?? ""}`;
  const messageCount = conv?.messages.length;
  const taskProgress = activeTask?.progress;
  const transcriptRef = useRef<HTMLDivElement>(null);
  const sourceOpenBeforeSelection = useRef<{ conversationId: string; open: boolean[] } | null>(null);
  const [expandedImage, setExpandedImage] = useState<{ src: string; alt: string; refused?: boolean } | null>(null);
  const [transcriptSelectionMode, setTranscriptSelectionMode] = useState(false);
  const [workbench, setWorkbench] = useState<{ access: typeof access; source: DocumentWorkbenchSource }>();
  const [assetObservation, setAssetObservation] = useState<{ key: string; states: Record<string, AssetIdentityState | "unavailable"> }>({ key: "", states: {} });
  const assetIdsKey = (conv?.messages ?? []).map(message => message.assetId).filter(Boolean).join(",");
  const assetObservationKey = `${access}\0${conv?.id ?? ""}\0${assetIdsKey}`;
  const [welcomeIndex, setWelcomeIndex] = useState(() => Math.floor(Math.random() * WELCOME_PROMPTS.length));
  const [contextNoticeDismissed, setContextNoticeDismissed] = useState(false);
  const [firstMessageIdentity, setFirstMessageIdentity] = useState<string | null>(null);
  const reducedMotion = useChatReducedMotion();
  useEffect(() => {
    if (firstMessageIdentity && (reducedMotion || firstMessageIdentity !== scrollIdentity)) setFirstMessageIdentity(null);
    if (admittedOrigin && `${admittedOrigin.access}\0${admittedOrigin.conversationId}` !== scrollIdentity) setAdmittedOrigin(null);
  }, [firstMessageIdentity, admittedOrigin, scrollIdentity, reducedMotion]);
  // Pace the visible request's reply unless the reader has requested less motion.
  const liveTarget = liveReplyTarget(request.preview, ownsVisibleChat);
  const liveText = usePacedText(liveTarget, request.cancelling, reducedMotion ? 0 : undefined, request.active?.id);
  useChatTailScroll(bottom, scrollIdentity, messageCount, sending, taskProgress, followTail, reducedMotion);
  useEffect(() => {
    const behavior = liveReplyScroll(liveText.length, followTail);
    if (behavior) bottom.current?.scrollIntoView({ behavior });
  }, [liveText.length, followTail]);

  useEffect(() => {
    setWelcomeIndex(Math.floor(Math.random() * WELCOME_PROMPTS.length));
    setContextNoticeDismissed(false);
  }, [access, conv?.id]);

  useEffect(() => {
    let current = true;
    const ids = [...new Set(assetIdsKey.split(",").filter(Boolean))];
    setAssetObservation({ key: assetObservationKey, states: {} });
    if (ids.length) void getAssetStates(ids)
      .then(states => { if (current) setAssetObservation({ key: assetObservationKey, states }); })
      .catch(() => { if (current) setAssetObservation({ key: assetObservationKey,
        states: Object.fromEntries(ids.map(id => [id, "unavailable" as const])) }); });
    return () => { current = false; };
  }, [assetIdsKey, assetObservationKey]);

  useEffect(() => {
    if (!activeTask) return;
    const id = window.setInterval(tickActiveTask, 700);
    return () => window.clearInterval(id);
  }, [activeTask, tickActiveTask]);


  const sendPreparation = useRef<AbortController | null>(null);
  useEffect(() => () => { sendPreparation.current?.abort(); }, []);
  async function onSend(text: string, files: Attachment[], size?: ImageDimensions) {
    const visible = useZeroOS.getState();
    if (visible.access !== access || visible.currentId !== (conv?.id ?? "")) return false;
    if (archivedProject || deletedProject || archivedConversation || deletedConversation) return false;
    const controller = new AbortController(); sendPreparation.current = controller;
    const request = await prepareChatRequest(text, files, controller.signal, size);
    if (sendPreparation.current === controller) sendPreparation.current = null;
    if (!request) return false;
    void request.done;
    if (controller.signal.aborted) return true;
    // Sending is an explicit request to see the new turn.
    dispatchChatScroll(true);
    setAdmittedOrigin(request.origin);
    if (emptyWorkspace && !reducedMotion) setFirstMessageIdentity(`${request.origin.access}\0${request.origin.conversationId}`);
    return true;
  }

  const empty = !conv || conv.messages.length === 0;
  const emptyWorkspace = empty && !activeTask && !sending && !contentBlocked
    && !durability.hydrationRequired && durability.status === "saved";
  const welcomeName = displayName.trim();
  const welcomePrompt = WELCOME_PROMPTS[welcomeIndex](welcomeName);
  const contextWarning = contextMetrics && (contextMetrics.pressure === "high" || contextMetrics.pressure === "critical")
    ? contextMetrics.pressure === "critical"
      ? "This conversation is near its context limit. Continue here may compact older turns."
      : "This conversation is getting large. Replies may slow down."
    : null;

  async function onContinueInNewChat() {
    if (!requestConversationIdForContinuation) return;
    const ok = await continueConversation(requestConversationIdForContinuation);
    if (ok) setContextNoticeDismissed(true);
  }

  const requestConversationIdForContinuation = conv?.id ?? "";

  function onTranscriptScroll(event: UIEvent<HTMLElement>) {
    // Only the transcript viewport's own scroll is reading position; nested scrollers (code blocks) are not.
    const viewport = event.target as HTMLElement;
    if (!viewport.hasAttribute?.("data-radix-scroll-area-viewport")) return;
    dispatchChatScroll(viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight <= TAIL_SLACK_PX);
  }

  function endTranscriptSelection() {
    if (!transcriptSelectionMode) return;
    window.getSelection()?.removeAllRanges();
    setTranscriptSelectionMode(false);
  }

  useLayoutEffect(() => {
    const saved = sourceOpenBeforeSelection.current;
    if (transcriptSelectionMode || !saved) return;
    sourceOpenBeforeSelection.current = null;
    if (saved.conversationId !== `${access}:${conv?.id ?? ""}`) return;
    transcriptRef.current?.querySelectorAll<HTMLDetailsElement>("details[data-transcript-noncontent]")
      .forEach((details, index) => { details.open = saved.open[index] ?? false; });
  }, [transcriptSelectionMode, access, conv?.id]);

  return (
    <ChatPaneFrame>
      {request.notice && (!request.noticeOrigin || request.noticeOrigin.access === access && request.noticeOrigin.conversationId === conv?.id) ? <p role="status" className="zero-chat-notice mx-auto w-full max-w-3xl px-3 py-2 text-sm text-muted">{request.notice}</p> : null}
      {archivedProject ? <p role="status" className="zero-chat-notice mx-auto w-full max-w-3xl px-3 py-2 text-sm text-muted">This Project is archived. Its chats are read-only until you restore it in Projects.</p> : null}
      {deletedProject ? <p role="status" className="zero-chat-notice mx-auto w-full max-w-3xl px-3 py-2 text-sm text-muted">This Project is in Recently Deleted. Its chats are read-only until recovery.</p> : null}
      {archivedConversation && !archivedProject ? <p role="status" className="zero-chat-notice mx-auto w-full max-w-3xl px-3 py-2 text-sm text-muted">This chat is archived and read-only. Restore it from Archived chats to continue.</p> : null}
      {deletedConversation ? <p role="status" className="zero-chat-notice mx-auto w-full max-w-3xl px-3 py-2 text-sm text-muted">This chat is in Recently Deleted and is read-only. Restore it before continuing.</p> : null}
      <ChatLayout empty={emptyWorkspace}>
      <ChatContent>
      {emptyWorkspace ? (
        <ChatEmpty>{welcomePrompt}</ChatEmpty>
      ) : (
        <>
          {contextWarning && !contextNoticeDismissed && !contentBlocked ? (
            <div className={cn("zero-chat-notice mx-auto mt-3 flex w-[calc(100%-1.5rem)] max-w-3xl flex-wrap items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs", contextMetrics?.pressure === "critical" ? "border-fail/50 bg-fail/10 text-fail" : "border-accent/40 bg-accent/10 text-accent")}>
              <span>{contextWarning}</span>
              <span className="flex gap-2">
                <Button variant="ghost" size="sm" onClick={() => setContextNoticeDismissed(true)}>Continue here</Button>
                <Button variant="secondary" size="sm" onClick={onContinueInNewChat}>Continue in new chat</Button>
              </span>
            </div>
          ) : null}
          <ScrollArea className="min-h-0 flex-1" onScrollCapture={onTranscriptScroll}>
            <ChatTranscript>
          {activeTask ? (
            <div className="mb-6 rounded-xl bg-elevated p-4 shadow-[var(--shadow-border)]">
              <p className="text-[11px] tracking-[0.14em] text-subtle uppercase">Currently working</p>
              <h2 className="mt-1 text-lg font-semibold">Generating image…</h2>
              <div className="mt-4 grid gap-4 md:grid-cols-[180px_1fr]">
                <div className="flex flex-col items-center justify-center rounded-lg bg-panel py-8 text-subtle">
                  <ImageIcon className="mb-2 size-6" />
                  <p className="text-xs">Rendering preview…</p>
                  <Progress value={activeTask.progress} className="mt-3 w-28" />
                  <p className="mt-1 text-xs text-accent">{activeTask.progress}%</p>
                </div>
                <div>
                  <p className="font-medium">{activeTask.title}</p>
                  <p className="mt-1 text-xs text-muted">
                    {activeTask.step} · Kept on this Mac · {activeTask.eta}
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    {activeTask.steps.map((s) => (
                      <span
                        key={s.label}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-md bg-panel px-2.5 py-1.5 text-xs",
                          s.state === "work" && "text-accent",
                          s.state === "done" && "text-ready",
                        )}
                      >
                        {s.state === "done" ? <Check className="size-3" /> : null}
                        {s.label}
                      </span>
                    ))}
                  </div>
                  <div className="mt-3 flex gap-2">
                    <Button variant="secondary" size="sm" onClick={cancelTask}>
                      <X className="size-3.5" />
                      Cancel task
                    </Button>
                    <Button variant="ghost" size="sm">
                      Keep working in background
                    </Button>
                  </div>
                </div>
              </div>
              <p className="mt-4 rounded-md bg-accent/10 px-3 py-2 text-xs text-accent">
                You can keep chatting — I will notify you here when the image is ready.
              </p>
            </div>
          ) : null}

              <div
                ref={transcriptRef}
                role="region"
                aria-label="Conversation transcript"
                tabIndex={0}
                className="rounded-md pb-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                onPointerMoveCapture={endTranscriptSelection}
                onPointerDownCapture={endTranscriptSelection}
                onBlurCapture={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) endTranscriptSelection();
                }}
                onCopyCapture={() => {
                  if (transcriptSelectionMode) window.setTimeout(endTranscriptSelection, 0);
                }}
                onClickCapture={(event) => {
                  if (shouldFocusTranscript(event.target, event.currentTarget)) event.currentTarget.focus({ preventScroll: true });
                }}
                onKeyDown={(event) => {
                  if (transcriptSelectionMode && event.key !== "a" && event.key !== "A" && event.key !== "c" && event.key !== "C") {
                    endTranscriptSelection();
                  }
                  const transcript = event.currentTarget;
                  selectTranscriptMessages(event.nativeEvent, transcript, window.getSelection(), () => document.createRange(), () => {
                    if (!transcriptSelectionMode) {
                      sourceOpenBeforeSelection.current = {
                        conversationId: `${access}:${conv?.id ?? ""}`,
                        open: Array.from(transcript.querySelectorAll<HTMLDetailsElement>("details[data-transcript-noncontent]"))
                          .map(details => details.open),
                      };
                      flushSync(() => setTranscriptSelectionMode(true));
                    }
                  });
                }}
              >
              {conv?.messages.map((m) => {
                const dataCard = m.role === 'assistant' && m.provenanceOrigin === 'server-recorded' ? parseChatDataCardMessage(m.content) : undefined;
                const assetState = m.assetId
                  ? assetObservation.key === assetObservationKey ? assetObservation.states[m.assetId] ?? "checking" : "checking"
                  : undefined;
                return (
                <ChatMessageFrame key={m.id} user={m.role==='user'}>
                  <ChatMessageBody user={m.role==='user'} error={Boolean(m.error)}>
                    {!transcriptSelectionMode && m.role === "assistant" &&
                    (m.capability === "reasoning" || m.capability === "image" || m.capability === "vision") ? (
                      <p data-transcript-noncontent="" className="mb-1.5 text-[10px] font-medium tracking-[0.14em] text-subtle uppercase">
                        {m.capability}
                      </p>
                    ) : null}
                    {!transcriptSelectionMode && m.attachments?.some((attachment) => attachment.kind === "image" && attachment.dataUrl) ? (
                      <div data-transcript-noncontent="" className="mb-2 grid gap-2 sm:grid-cols-2">
                        {m.attachments
                          .filter((attachment) => attachment.kind === "image" && attachment.dataUrl)
                          .map((attachment) => (
                            <button
                              key={attachment.id}
                              type="button"
                              className="zero-chat-image group block cursor-zoom-in rounded-md text-left outline-none focus-visible:ring-2 focus-visible:ring-accent"
                              onClick={() => setExpandedImage({ src: attachment.dataUrl!, alt: attachment.name })}
                              aria-label={`Open ${attachment.name}`}
                            >
                              <img
                                src={attachment.dataUrl}
                                alt={attachment.name}
                                className="zero-chat-image__bitmap max-h-64 w-full rounded-md object-cover outline outline-1 -outline-offset-1 outline-border transition-opacity group-hover:opacity-90"
                              />
                            </button>
                          ))}
                      </div>
                    ) : null}
                    <div data-transcript-message-content>
                      {m.role === "assistant" ? m.research?<ResearchDisclosure research={m.research}/>:dataCard ? (transcriptSelectionMode ? <p className="whitespace-pre-wrap">{chatDataCardText(dataCard)}</p> : <ChatDataCard card={dataCard} />) : <MarkdownMessage content={visibleText(m)} selectionMode={transcriptSelectionMode} /> : <p className="whitespace-pre-wrap">{m.content}</p>}
                      {m.role === "user" && m.attachments?.some(attachment => attachment.kind === "file") ? (
                        <div className="mt-2 flex min-w-0 max-w-full flex-wrap gap-2">
                          {m.attachments.filter(attachment => attachment.kind === "file")
                            .map(attachment => <div key={attachment.id}>
                              <AttachmentFileCard attachment={attachment} />
                              {!contentBlocked && !transcriptSelectionMode && attachment.dataUrl && !attachment.id.startsWith('lib1:') &&
                                ['.docx', '.xlsx', '.pptx', '.md', '.txt'].includes(documentFilenameExtension(attachment.name)) &&
                                <button type="button" className="text-sm underline" onClick={() => setWorkbench({ access, source: {
                                  conversationId: conv.id, messageId: m.id, attachmentId: attachment.id,
                                } })}>Open in Workbench</button>}
                            </div>)}
                        </div>
                      ) : null}
                    </div>
                    {!transcriptSelectionMode && m.role === "assistant" && (savedCompletion(m) === 'length' || (chat05.outcome?.access === access && chat05.outcome.conversationId === conv.id && showShortenedNotice(chat05, m.id))) ? (
                      <p data-transcript-noncontent="" data-reply-shortened="" className="mt-1.5 text-xs text-muted">{PRODUCT05_COPY.shortened}</p>
                    ) : null}
                    {!transcriptSelectionMode && m.generatedDocument ? <>
                      <GeneratedDocumentCard file={m.generatedDocument} access={access} location={{experience:"zeroos",conversationId:conv.id,messageId:m.id}} />
                      {!contentBlocked && m.generatedDocument.format !== 'pdf' && <button type="button" className="text-sm underline" onClick={() => setWorkbench({ access,
                        source: { conversationId: conv.id, messageId: m.id },
                      })}>Open in Workbench</button>}
                    </> : null}
                    {!contentBlocked && !transcriptSelectionMode && workbench?.access === access && workbench.source.conversationId === conv.id &&
                      workbench.source.messageId === m.id && <DocumentWorkbench access={access} source={workbench.source}
                        onClose={() => setWorkbench(undefined)} onSaved={() => void useZeroOS.getState().hydrateConversations(access)} />}
                    {!transcriptSelectionMode ? <EndedEarlyNotice message={m} /> : null}
                    {!transcriptSelectionMode && m.role === "assistant" ? (
                      <SourceDisclosure messageId={m.id} sources={m.sources} recallSources={m.recallSources} provenanceOrigin={m.provenanceOrigin} />
                    ) : null}
                    {!transcriptSelectionMode && (m.imageUrl || m.assetId) ? (
                      <div data-transcript-noncontent="" className="mt-3">
                        <GeneratedImagePreview assetId={m.assetId} imageUrl={m.imageUrl} assetState={assetState}
                          onOpen={src => setExpandedImage({ src, alt: "Generated image" })} />
                      </div>
                    ) : null}
                  </ChatMessageBody>
                  {!transcriptSelectionMode && m.role === "assistant" ? <AssistantMessageControls message={dataCard ? {...m,content:chatDataCardText(dataCard)} : m} assetState={assetState} /> : null}
                </ChatMessageFrame>
              ); })}
              <LiveReply origin={request.active} access={access} conversationId={conv?.id} text={liveText} />
            </div>
              {!empty || activeTask ? <div ref={bottom} /> : null}
            </ChatTranscript>
          </ScrollArea>
        </>
      )}
      </ChatContent>
      <ComposerSlot data-first-message={!reducedMotion && firstMessageIdentity === scrollIdentity}
        onAnimationEnd={event => { if (event.target === event.currentTarget) setFirstMessageIdentity(null); }}>
        {conv?.experience === 'zer0' && <p className="px-4 py-2 text-sm"><strong>ZER0</strong> · Continue this conversation in <a href={`/zer0.html#${new URLSearchParams({access,conversation:conv.id})}`}>Open in ZER0</a>. The alternate composer is unavailable here.</p>}
        {/* Request feedback sits beside the composer's Stop control, outside the transcript scroll. */}
        {status05 ? <p role="status" aria-live="polite" data-chat-request-feedback={status05.kind} data-tone={status05.tone}
          className={cn("mx-auto w-full max-w-3xl px-4 pb-1 text-sm",
            status05.kind === "sending" || status05.kind === "working" || status05.kind === "stopping" ? "thinking-shimmer" : "text-muted",
            status05.tone === "warning" && "text-accent")}>{status05.text}</p> : null}
        <Composer chatModelSetup={contentBlocked ? undefined : chatModelSetup} disabled={contentBlocked} sendingInConversation={sending} onSend={onSend} stopControl={stopControl} working={status05?.kind === "working"} completed={Boolean(completion)}
          runExplanation={runExplanation} runObservationStale={request.previewStale || chat05.connectionLost} runIdentity={ownsVisibleChat ? request.active?.id : conv?.messages.at(-1)?.id} />
      </ComposerSlot>
      </ChatLayout>
      {expandedImage ? (
        <GeneratedImageDialog label={expandedImage.alt} onClose={() => setExpandedImage(null)}>
          {/* Fix B3 (the Owner t1080u): the zoomed image loads through the same protected path as
              its thumbnail. A bare <img> to the local API carries no zeroOS session and was refused. */}
          {/* A refused or failed load shows a short message, never an empty dark box and never the raw URL. */}
          {expandedImage.refused ? (
            <>
              <p role="status" className="rounded-lg bg-black/60 px-4 py-3 text-sm text-white" onMouseDown={(event) => event.stopPropagation()}>
                Image unavailable. Recheck local access and try again.
              </p>
              {/* Fixpack B-1: once access is allowed again the refusal is cleared and the image is re-read. */}
              <AccessAllowedAgain onAllowed={() => setExpandedImage((current) => (current?.refused ? { ...current, refused: false } : current))} />
            </>
          ) : (
            <ProtectedImage
              src={expandedImage.src}
              alt={expandedImage.alt}
              className={GENERATED_IMAGE_EXPANDED_CLASS}
              onMouseDown={(event) => event.stopPropagation()}
              onError={() => {
                const src = expandedImage.src;
                setExpandedImage((current) => (current && current.src === src ? { ...current, refused: true } : current));
              }}
            />
          )}
        </GeneratedImageDialog>
      ) : null}
    </ChatPaneFrame>
  );
}
