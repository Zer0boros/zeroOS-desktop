"use client";
import {ComposerFrame,ComposerBody,CHAT_INPUT_CLASS} from './presentation/Chat';
import {layoutComposerInput} from './presentation/composerLayout';

import { CHAT_DOCUMENT_LIMITS, CHAT_SOURCE_TEXT_EXTENSIONS, documentFilenameExtension, libraryAttachmentId, validateDocumentFile, validateCurrentDocuments } from '../../../shared/contracts/chatAttachments';

import { BookMarked, Brain, Check, ChevronRight, FileUp, ImageIcon, Plus, Send, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { useZeroOS } from "@/lib/zeroos/store";
import { studioAccess, studioContentIdentity } from "@/lib/zeroos/studioAccess";
import type { Attachment, ImageDimensions } from "@/lib/zeroos/types";
import { loadKnowledgeLibrary, type KnowledgeSource } from "@/lib/zeroos/knowledgeApi";
import { createHeldSend, type HeldSendOutcome } from "@/lib/zeroos/heldSend";
import { AttachmentFileCard } from "./AttachmentFileCard";
import { useChatReducedMotion } from "./useChatReducedMotion";
import { asksAboutRun } from '../../lib/zeroos/runExplanation';

import { aiRuntimeApi, type ImagineSizeChoice } from '@/lib/zeroos/aiRuntimeApi';

type ImageSettings = Awaited<ReturnType<typeof aiRuntimeApi.capabilities>>['data']['image'];

const SEND_CUE_DISPLAY_MS = 260;
const EMPTY_DRAFT:{text:string;files:Attachment[]}={text:'',files:[]};


export function Composer({
  disabled,
  chatModelSetup,
  sendingInConversation,
  onSend,
  stopControl,
  working = false,
  completed = false,
  runExplanation,
  runIdentity,
  runObservationStale = false,
}: {
  disabled?: boolean;
  chatModelSetup?: 'choose' | 'ask-admin';
  sendingInConversation?: boolean;
  onSend: (text: string, files: Attachment[], size?: ImageDimensions) => boolean | Promise<boolean>;
  stopControl?: ReactNode;
  working?: boolean;
  completed?: boolean;
  runExplanation?: () => string;
  runIdentity?: string;
  runObservationStale?: boolean;
}) {
  const capability = useZeroOS((s) => s.capability);
  const imagine = useZeroOS((s) => s.nav === "imagine");
  const setCapability = useZeroOS((s) => s.setCapability);
  const setReasoningForCurrentChat = useZeroOS((s) => s.setReasoningForCurrentChat);
  const currentId = useZeroOS((s) => s.currentId);
  const reasoningChats = useZeroOS((s) => s.reasoningChats);
  const sending = useZeroOS((s) => sendingInConversation ?? s.sending);
  const currentSendActive = () => sendingInConversation ?? useZeroOS.getState().sending;
  const access=useZeroOS(s=>s.access),custody=useSyncExternalStore(studioAccess.subscribe,studioAccess.get,studioAccess.get),identity=studioContentIdentity(custody),draftKey=JSON.stringify([access,currentId]);
  const draft=useZeroOS(s=>s.composerDraftIdentity===identity?s.composerDrafts[draftKey]??EMPTY_DRAFT:EMPTY_DRAFT),{text,files}=draft;
  const setDraft=(update:(previous:typeof EMPTY_DRAFT)=>typeof EMPTY_DRAFT)=>{if(!identity||studioContentIdentity()!==identity)return;useZeroOS.setState(state=>{const drafts=state.composerDraftIdentity===identity?state.composerDrafts:{},next=update(drafts[draftKey]??EMPTY_DRAFT);return {composerDraftIdentity:identity,composerDrafts:{...drafts,[draftKey]:next}};});};
  const setText=(value:string)=>setDraft(previous=>({...previous,text:value}));
  const setFiles=(value:Attachment[]|((previous:Attachment[])=>Attachment[]))=>setDraft(previous=>({...previous,files:typeof value==='function'?value(previous.files):value}));
  const [sizeMenuOpen, setSizeMenuOpen] = useState(false);
  const [sizeSettings, setSizeSettings] = useState<ImageSettings | null>(null);
  const [sizeReadFailed, setSizeReadFailed] = useState(false);
  const [sizeChoice, setSizeChoice] = useState<ImagineSizeChoice | null>(null);
  const imageAvailable = useZeroOS(s => s.imageAvailable);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [librarySources, setLibrarySources] = useState<KnowledgeSource[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [libraryError, setLibraryError] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);
  useEffect(() => {
    setSizeChoice(null);
    setSizeMenuOpen(false);
  }, [imagine, identity, draftKey, imageAvailable]);
  useEffect(() => {
    if (!imagine || !sizeMenuOpen) return;
    let current = true;
    setSizeReadFailed(false);
    setSizeSettings(null);
    void aiRuntimeApi.capabilities().then(({data}) => {
      if (!current) return;
      setSizeSettings(data.image);
      setSizeChoice(previous => previous && data.image.available
        ? data.image.sizes.find(s => s.fitsHost && s.width === previous.width && s.height === previous.height) ?? null
        : null);
    }).catch(() => { if (current) setSizeReadFailed(true); });
    return () => { current = false; };
  }, [imagine, sizeMenuOpen, identity, draftKey, imageAvailable]);
  const [sendActivated, setSendActivated] = useState(false);
  const [preparingSend, setPreparingSend] = useState(false);
  const preparingSendRef = useRef(false);
  const reducedMotion = useChatReducedMotion();
  useEffect(() => { if (reducedMotion) setSendActivated(false); }, [reducedMotion]);
  useEffect(() => {
    if (!sendActivated) return;
    // Only retires an already-accepted decorative cue, including when CSS motion is disabled.
    const timer = setTimeout(() => setSendActivated(false), SEND_CUE_DISPLAY_MS);
    return () => clearTimeout(timer);
  }, [sendActivated]);
  const fileRef = useRef<HTMLInputElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const attachRef = useRef<HTMLDivElement>(null);
  const toolMode = !imagine && capability === "image" ? capability : null;
  const needsChatModel = Boolean(chatModelSetup && !imagine && !toolMode && !files.some(file => file.kind === 'image'));
  const reasoningOn = Boolean(currentId && reasoningChats[currentId]);
  const [phoneWrapped, setPhoneWrapped] = useState(false);
  const expanded = files.length > 0 || text.includes("\n") || text.length > 64 || phoneWrapped;

  useEffect(() => {
    if (!libraryOpen) return;
    let cancelled = false;
    setLibraryLoading(true);
    setLibraryError("");
    void loadKnowledgeLibrary()
      .then((library) => {
        if (!cancelled) setLibrarySources(library.sources);
      })
      .catch((error) => {
        if (!cancelled) setLibraryError(error instanceof Error ? error.message : "Library unavailable");
      })
      .finally(() => {
        if (!cancelled) setLibraryLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [libraryOpen]);

  const placeholder =
    imagine || toolMode === "image"
      ? "Describe the image you want to create..."
      : "Ask anything";

  function activateTool(mode: "image") {
    setCapability(mode);
  }

  function exitTool() {
    setCapability(reasoningOn ? "reasoning" : "auto");
  }

  function toggleReasoning() {
    if (toolMode) {
      setReasoningForCurrentChat(!reasoningOn);
      return;
    }
    setCapability(reasoningOn ? "auto" : "reasoning");
  }

  function layout(el: HTMLTextAreaElement | null = inputRef.current) {
    if (!el) return;

    setPhoneWrapped(layoutComposerInput(el, files.length > 0, attachRef.current?.offsetHeight ?? 0));
  }

  useLayoutEffect(() => {
    layout();
  }, [text, files.length, expanded, imagine, toolMode]);

  useLayoutEffect(() => {
    const onResize = () => layout();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [expanded, files.length, imagine, toolMode]);

  const [attachmentNotice, setAttachmentNotice] = useState("");
  const [readingFiles, setReadingFiles] = useState(false);
  const readingRef = useRef(false);
  async function addFiles(list: FileList | null) {
    if (!list || readingRef.current) return;
    readingRef.current = true; setReadingFiles(true); setAttachmentNotice("");
    try {
      const picked = Array.from(list);
      const imageFile = (file: File) => file.type.startsWith('image/')
        && (imagine || !CHAT_SOURCE_TEXT_EXTENSIONS.includes(documentFilenameExtension(file.name)));
      const documentSelection = !imagine && picked.some(file => !imageFile(file));
      if (documentSelection && files.length + picked.length > CHAT_DOCUMENT_LIMITS.count) throw new Error('Select at most four attachments.');
      const next: Attachment[] = [];
      for (const file of (documentSelection ? picked : picked.slice(0, 4))) {
        const kind = imageFile(file) ? 'image' : 'file';
        if (!imagine && kind === 'file') validateDocumentFile(file.name, file.type, file.size);
        const item: Attachment = { id: !imagine && kind === 'file' ? `file_${crypto.randomUUID()}` : `${file.name}_${file.size}`, name: file.name, kind };
        if (kind === 'image' || !imagine) item.dataUrl = (await readFile(file)).replace(/^data:;base64,/, 'data:application/octet-stream;base64,');
        next.push(item);
      }
      setFiles(prev => {
        const combined = [...prev, ...next];
        try { if (!imagine && combined.some(a => a.kind === 'file')) validateCurrentDocuments(combined); }
        catch (error) { setAttachmentNotice(error instanceof Error ? error.message : 'Document selection failed.'); return prev; }
        return combined.slice(0, 4);
      });
    } catch (error) { setAttachmentNotice(error instanceof Error ? error.message : 'Could not read the selected file.'); }
    finally { readingRef.current = false; setReadingFiles(false); }
  }

  function addLibraryItem(source: KnowledgeSource) {
    try {
      const id = imagine ? source.id : libraryAttachmentId(source.id, source.sha256);
      if (files.some(f => f.id === id)) { setLibraryOpen(false); return; }
      if (!imagine && files.length >= CHAT_DOCUMENT_LIMITS.count) throw new Error('Select at most four attachments.');
      setFiles(prev => [...prev, { id, name: source.name, kind: 'file' as const }].slice(0, 4));
      setLibraryOpen(false); setAttachmentNotice("");
    } catch (error) { setAttachmentNotice(error instanceof Error ? error.message : 'Library selection failed.'); }
  }

  // fix-b69188 (5): Send while a reply runs holds this chat's message until the reply ends (heldSend.ts).
  const [heldSend] = useState(() => createHeldSend());
  const heldKey = JSON.stringify([identity, draftKey]);
  const replyScope = JSON.stringify([heldKey, runIdentity, runObservationStale]);
  const [explanation, setExplanation] = useState<{scope: string; text: string} | null>(null);
  useEffect(() => {
    setExplanation(previous => previous?.scope === replyScope ? previous : null);
  }, [replyScope]);
  const held = useSyncExternalStore(heldSend.subscribe, heldSend.held, heldSend.held) === heldKey;
  const latestSend = useRef<() => { running: boolean; key: string; send: () => Promise<HeldSendOutcome> }>(() => ({ running: true, key: '', send: async () => false }));
  latestSend.current = () => ({ running: currentSendActive(), key: heldKey, send: () => send() });
  useEffect(() => { void heldSend.settle(() => latestSend.current()); }, [heldSend, sending, heldKey]);
  useEffect(() => () => heldSend.drop(), [heldSend]);

  function submit() {
    const value = text.trim();
    if (!value && files.length === 0) return;
    if (runExplanation && !imagine && !toolMode && !files.length && asksAboutRun(value, Boolean(sending))) {
      if (disabled || readingRef.current || preparingSendRef.current || !identity || studioContentIdentity() !== identity ||
          (custody.enabled && custody.phase !== 'allowed')) return;
      heldSend.drop();
      setExplanation({scope: replyScope, text: runExplanation()});
      setDraft(() => EMPTY_DRAFT);
      return;
    }
    if (needsChatModel) return;
    setExplanation(null);
    if (sending && !disabled) { heldSend.hold(heldKey); return; }
    void send();
  }
  function send(): Promise<HeldSendOutcome> {
    const { text, files } = useZeroOS.getState().composerDraftIdentity === identity ? useZeroOS.getState().composerDrafts[draftKey] ?? EMPTY_DRAFT : EMPTY_DRAFT;
    const draft = useZeroOS.getState().composerDrafts[draftKey];
    const value = text.trim();
    if (!value && files.length === 0) return Promise.resolve('empty');
    if (disabled || needsChatModel || currentSendActive() || readingRef.current || preparingSendRef.current) return Promise.resolve(false);
    if (studioAccess.get().enabled && studioAccess.get().phase === "checking") return Promise.resolve(false);
    preparingSendRef.current = true;
    let settled!: (accepted: boolean) => void;
    const outcome = new Promise<boolean>(resolve => { settled = resolve; });
    const finish = (accepted: boolean) => {
      preparingSendRef.current = false; setPreparingSend(false);
      settled(accepted);
      if (!accepted || studioContentIdentity() !== identity) return;
      const latest = useZeroOS.getState();
      // Clear only the exact draft submitted, never edits/new attachments or a
      // different conversation's draft created while admission was pending.
      if (latest.composerDraftIdentity !== identity || latest.composerDrafts[draftKey] !== draft) return;
      useZeroOS.setState({ composerDrafts: { ...latest.composerDrafts, [draftKey]: EMPTY_DRAFT } });
      if (latest.access === access && latest.currentId === currentId) setSendActivated(!reducedMotion);
    };
    try {
      const size = imagine && sizeChoice ? {width:sizeChoice.width, height:sizeChoice.height} : undefined;
      const message = value || "See attached.";
      const result = size ? onSend(message, files, size) : onSend(message, files);
      if (typeof result === 'boolean') finish(result);
      else { setPreparingSend(true); void result.then(finish, () => finish(false)); }
    } catch { finish(false); }
    return outcome;
  }

  const plusBtn = (
    <>{/* t1003s3329 (the Owner): the Research action is removed from the chat composer; Send is unchanged. */}<DropdownMenu open={menuOpen} onOpenChange={open => { setMenuOpen(open); if (!open) setSizeMenuOpen(false); }}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="zero-chat-plus shrink-0" disabled={disabled} aria-label="Add">
          <Plus className="size-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="min-w-52" collisionPadding={12}>
        <DropdownMenuItem
          onSelect={() => {
            fileRef.current?.click();
          }}
        >
          <FileUp className="size-4 text-muted" />
          Add document / file
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={(e) => {
            e.preventDefault();
            setMenuOpen(false);
            window.setTimeout(() => setLibraryOpen(true), 60);
          }}
        >
          <BookMarked className="size-4 text-muted" />
          Add from Library
        </DropdownMenuItem>
        {imagine && <DropdownMenuSub open={sizeMenuOpen} onOpenChange={setSizeMenuOpen}>
          <DropdownMenuSubTrigger aria-label="Image settings" className="zero-action-row flex min-h-11 items-center gap-2 rounded-sm px-2.5 py-2 text-sm text-fg outline-none">
            <SlidersHorizontal className="size-4 text-muted" />Image settings<ChevronRight className="ml-auto size-4" />
          </DropdownMenuSubTrigger>
          <DropdownMenuSubContent collisionPadding={8} className="zero-menu z-50 max-h-[var(--radix-dropdown-menu-content-available-height)] max-w-[calc(100vw-1rem)] overflow-y-auto rounded-lg border border-border bg-elevated p-1 shadow-soft">
            {sizeSettings?.available && sizeSettings.defaultSize ? <>
              <div className="px-2.5 py-1 text-xs text-muted">{sizeSettings.modelLabel}</div>
              <DropdownMenuItem onSelect={() => setSizeChoice(null)}>
                Model default · {sizeSettings.defaultSize.width} × {sizeSettings.defaultSize.height}
                {!sizeChoice && <Check className="ml-auto size-4" aria-label="Selected" />}
              </DropdownMenuItem>
              {sizeSettings.sizes.map(size =>
                <DropdownMenuItem key={size.label} aria-label={size.label} disabled={!size.fitsHost} onSelect={() => setSizeChoice(size)}>
                  {size.label}{!size.fitsHost && ' · exceeds this Mac’s memory'}
                  {sizeChoice?.width === size.width && sizeChoice.height === size.height && <Check className="ml-auto size-4" aria-label="Selected" />}
                </DropdownMenuItem>)}
            </> : <div role="status" className="max-w-64 px-3 py-2 text-sm text-muted">
              {sizeReadFailed ? 'Could not read image settings. Reopen to retry.' : sizeSettings ? 'Image Generation needs an available local image model.' : 'Reading image settings…'}
            </div>}
          </DropdownMenuSubContent>
        </DropdownMenuSub>}
        {!imagine ? <>
          <DropdownMenuItem onSelect={() => activateTool("image")}>
            <ImageIcon className="size-4 text-muted" />
            Create image
          </DropdownMenuItem>
        </> : null}
      </DropdownMenuContent>
    </DropdownMenu></>
  );

  const reasoningBtn = (
    <button
      type="button"
      disabled={disabled}
      onClick={toggleReasoning}
      aria-pressed={reasoningOn}
      aria-label="Reasoning"
      title="Reasoning stays on for this chat until you turn it off. It resets after 5 minutes of user inactivity, disconnect, or zeroOS shutdown."
      className="zero-chat-reasoning shrink-0"
    >
      <Brain className="zero-chat-reasoning-brain size-4" />
      <span className="hidden sm:inline">Reasoning</span>
    </button>
  );

  // Fix B6: nothing is sent while access is being rechecked ('checking' is never treated as allowed).
  const accessChecking = studioAccess.get().enabled && studioAccess.get().phase === "checking";
  // fix-b69188 (5): while a reply runs, Stop shows and Send stays usable next to it (pressing it holds the message).
  const sendButton = (
      <Button
        type="button"
        size="icon-sm"
        className="zero-chat-send-state shrink-0"
        data-send-state={held ? "held" : completed ? "complete" : "idle"}
        aria-pressed={sending ? held : undefined}
        disabled={disabled || needsChatModel || (!sending && preparingSend) || readingFiles || accessChecking || (!text.trim() && files.length === 0)}
        onClick={()=>submit()}
        aria-label="Send"
      >
        {completed ? <Check aria-hidden="true" className="zero-chat-completion-glyph size-4" /> : <Send aria-hidden="true" className="zero-chat-send-arrow size-4" />}
      </Button>
    );
  const sendBtn = sending && stopControl ? <>{stopControl}{sendButton}</> : sendButton;

  return (
    <>
    {needsChatModel && <div role="status" className="mx-auto w-full max-w-3xl px-4 pb-2 text-sm text-muted">
      {chatModelSetup === 'choose' ? <>Chat needs a model before you can send.{' '}
        <button type="button" className="underline" onClick={() => useZeroOS.getState().setNav('models', true)}>Choose a Chat model</button></>
        : 'Ask the Mac administrator to choose a Chat model before sending a message.'}
    </div>}
    <ComposerFrame working={working}><ComposerBody>
        {files.length > 0 ? (
          <div ref={attachRef} className="flex max-h-24 min-w-0 shrink-0 flex-wrap gap-2 overflow-y-auto px-2 pt-1.5 pb-1">
            {files.map((f) => f.kind === "file" ? (
              <AttachmentFileCard key={f.id} attachment={f} onRemove={() => setFiles((prev) => prev.filter((x) => x.id !== f.id))} />
            ) : (
              <span key={f.id} className="zero-chat-pending-image inline-flex max-w-full items-center gap-1.5 rounded-sm bg-panel px-2 py-1 text-xs text-muted">
                <span className="max-w-[12rem] truncate sm:max-w-[16rem]">{f.name}</span>
                <button type="button" aria-label={`Remove ${f.name}`} className="zero-chat-inline-action text-subtle hover:text-fg" onClick={() => setFiles((prev) => prev.filter((x) => x.id !== f.id))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        ) : null}

        <div
          className={cn(
            "grid min-h-0 min-w-0 flex-1",
            imagine
              ? expanded ? "grid-cols-[auto_1fr_auto] grid-rows-[auto_auto]" : "grid-cols-[auto_1fr_auto] items-center"
              : expanded ? "grid-cols-[auto_1fr_auto_auto] grid-rows-[auto_auto]" : "grid-cols-[auto_1fr_auto_auto] items-center",
          )}
        >
          <div className={cn("flex items-center gap-1.5", expanded ? "col-start-1 row-start-2" : "col-start-1 row-start-1")}>
            {plusBtn}
            {imagine && sizeChoice && <button type="button" aria-label="Change image size" disabled={disabled}
              className="zero-chat-tool-pill rounded-full bg-accent/15 px-2 text-sm text-accent"
              onClick={() => { setMenuOpen(true); setSizeMenuOpen(true); }}>{sizeChoice.width} × {sizeChoice.height}</button>}
            {toolMode ? (
              <span
                className={cn(
                  "zero-chat-tool-pill inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-sm font-medium",
                  "bg-accent/15 text-accent transition-opacity duration-150",
                )}
              >
                <ImageIcon className="size-4" />
                <span className="hidden sm:inline">Create image</span>
                <span className="sm:hidden">Image</span>
                <button
                  type="button"
                  className="zero-chat-tool-exit ml-0.5 rounded-full p-0.5 text-accent/80 hover:bg-accent/15 hover:text-accent"
                  aria-label="Exit Create image"
                  onClick={exitTool}
                >
                  <X className="size-3.5" />
                </button>
              </span>
            ) : null}
          </div>
          <Textarea
            ref={inputRef}
            value={text}
            disabled={disabled}
            placeholder={placeholder}
            rows={1}
            onChange={(e) => {
              setText(e.target.value);
              layout(e.target);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            className={cn(
              CHAT_INPUT_CLASS,
              expanded
                ? cn(imagine ? "col-span-3" : "col-span-4", "row-start-1 w-full overflow-y-auto")
                : "col-start-2 row-start-1 overflow-hidden",
            )}
          />
          {!imagine ? <div className={cn("flex", expanded ? "col-start-3 row-start-2" : "col-start-3 row-start-1")}>{reasoningBtn}</div> : null}
          <div className={cn("flex", imagine
            ? expanded ? "col-start-3 row-start-2" : "col-start-3 row-start-1"
            : expanded ? "col-start-4 row-start-2" : "col-start-4 row-start-1")}>
            <div className="zero-chat-send-motion" data-activation={sendActivated && !reducedMotion}
              onAnimationEnd={event => { if (event.target === event.currentTarget) setSendActivated(false); }}>
              {sendBtn}
              {sendActivated && !reducedMotion ? <Send aria-hidden="true" className="zero-chat-send-outgoing size-4" /> : null}
            </div>
          </div>
        </div>

        {!disabled && identity && (custody.phase === 'disabled' || custody.phase === 'allowed') && explanation?.scope === replyScope &&
          <p role="status" className="zero-chat-notice px-3 py-2 text-sm">{explanation.text}</p>}
        {attachmentNotice ? <p role="status" className="zero-chat-notice px-3 py-2 text-sm text-muted">{attachmentNotice}</p> : null}
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          multiple
          onChange={(e) => {
            void addFiles(e.target.files);
            e.target.value = "";
          }}
        />
      </ComposerBody></ComposerFrame>

      <Dialog open={libraryOpen} onOpenChange={setLibraryOpen}>
        <DialogContent>
          <DialogTitle>Library</DialogTitle>
          <DialogDescription>Attach an imported, indexed source owned by zeroOS.</DialogDescription>
          <ScrollArea className="zero-chat-library-list mt-4 max-h-72">
            {libraryLoading ? <p className="py-6 text-sm text-muted">Loading indexed sources…</p> : null}
            {libraryError ? <p className="rounded-md bg-fail/10 px-3 py-2 text-sm text-fail">{libraryError}</p> : null}
            {!libraryLoading && !libraryError && librarySources.length === 0 ? <p className="py-6 text-sm text-muted">No indexed sources yet.</p> : null}
            <div className="space-y-1">
              {librarySources.map((source) => (
                <button
                  key={source.id}
                  type="button"
                  disabled={source.availability === "unavailable"}
                  onClick={() => addLibraryItem(source)}
                  className="zero-chat-library-source flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left text-sm hover:bg-panel disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className="truncate">{source.name}</span>
                  <span className="ml-3 shrink-0 text-xs text-subtle">
                    {source.availability === "unavailable" ? "unavailable" : source.state}
                  </span>
                </button>
              ))}
            </div>
          </ScrollArea>
        </DialogContent>
      </Dialog>
    </>
  );
}

function readFile(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the selected file.'));
    reader.onabort = () => reject(new Error('File reading was cancelled.'));
    reader.onload = () => resolve(String(reader.result));
    reader.readAsDataURL(file);
  });
}
