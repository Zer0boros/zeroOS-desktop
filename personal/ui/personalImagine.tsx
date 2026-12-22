import React,{useEffect,useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {MoreHorizontal,RotateCcw,Send} from 'lucide-react';
import {DropdownMenu,DropdownMenuContent,DropdownMenuItem,DropdownMenuTrigger} from '../../src/components/ui/dropdown-menu';
import {Button} from '../../src/components/ui/button';
import {Textarea} from '../../src/components/ui/textarea';
import {MarkdownMessage} from '../../src/components/zeroos/MarkdownMessage';
import {GeneratedImageButton,GeneratedImageDialog,ImageReplyActions,GENERATED_IMAGE_BITMAP_CLASS,GENERATED_IMAGE_EXPANDED_CLASS} from '../../src/components/zeroos/presentation/GeneratedImage';
import {OwnerStopControl} from '../../src/components/zeroos/OwnerStopControl';
import {ChatPaneFrame,ChatLayout,ChatContent,ChatEmpty,ChatTranscript,ChatMessageFrame,ChatMessageBody,
 ComposerSlot,ComposerFrame,ComposerBody,CHAT_INPUT_CLASS} from '../../src/components/zeroos/presentation/Chat';
import {useChatTailScroll,TAIL_SLACK_PX} from '../../src/components/zeroos/presentation/useChatTailScroll';
import {useChatReducedMotion} from '../../src/components/zeroos/useChatReducedMotion';
import {ImagineConversationController,type ImagineTransient} from './personalImagineClient';
import type {PersonalToolProps} from './usePersonalTool';
import {fitFocusedComposer} from './phoneLayout';
import {layoutComposerInput} from '../../src/components/zeroos/presentation/composerLayout';
export {signedImageBlob} from './personalImagineClient';

/** Every scope owns a fresh controller; only an unchanged verified authority can carry unsent text. */
export function useImagineController(props:(PersonalToolProps & {synchronizeChat?:()=>Promise<void>;selectionChanged?:(id:string|null)=>void})|null,scope:string,authority:string) {
 const carry = useRef<{authority:string; transient:ImagineTransient}|null>(null);
 const controller = useMemo(() => props ? new ImagineConversationController(props.client,props.admitted,props.onError,props.synchronizeChat,props.selectionChanged) : null,[scope]);
 useLayoutEffect(() => {
  const retained = carry.current;
  carry.current = null;
  if (!controller || !props) return;
  if (retained?.authority === authority && props.admitted()) controller.retainTransient(retained.transient);
  void controller.refresh();
  return () => {
   carry.current = {authority,transient:controller.transient()};
   controller.dispose();
  };
 },[controller]);
 return controller;
}

export function PersonalImagine({controller}:{controller:ImagineConversationController}) {
  const state = useSyncExternalStore(controller.subscribe,controller.snapshot,controller.snapshot);
  const row = state.workspace?.conversations.find(row => row.id === state.selected);
  const [showGallery,setShowGallery] = useState(false);
  const [legacySelected,setLegacySelected] = useState<string|null>(null);
  const [expandedImage,setExpandedImage] = useState<string|null>(null);
  const [failedImage,setFailedImage] = useState<string|null>(null);
  const [followTail,setFollowTail] = useState(true);
  const input = useRef<HTMLTextAreaElement>(null);
  const [phoneWrapped,setPhoneWrapped] = useState(false);
  const expanded = state.draft.includes('\n') || state.draft.length > 64 || phoneWrapped;
  const bottom = useRef<HTMLDivElement>(null);
  const reducedMotion = useChatReducedMotion();
  const expandedSource = expandedImage ? controller.imageSource(expandedImage) : undefined;

  useLayoutEffect(() => input.current ? fitFocusedComposer(input.current) : undefined,[showGallery]);
  useLayoutEffect(() => {if(input.current)setPhoneWrapped(layoutComposerInput(input.current));},[state.draft,expanded,showGallery]);
  useLayoutEffect(() => {
    const resize=()=>{if(input.current)setPhoneWrapped(layoutComposerInput(input.current));};
    window.addEventListener('resize',resize);
    return()=>window.removeEventListener('resize',resize);
  },[expanded,showGallery]);
  useEffect(() => {
    controller.setVisible(true);
    return () => controller.setVisible(false);
  },[controller]);
  useEffect(() => {
    setFollowTail(true);
    setShowGallery(false);
    setLegacySelected(null);
    setExpandedImage(null);
    setFailedImage(null);
  },[state.selected,state.selectionVersion]);
  // Only an ID is retained by the dialog. Retired grant-scoped URLs can never survive it.
  useEffect(() => {
    if (expandedImage && (!expandedSource || expandedSource === failedImage)) setExpandedImage(null);
  },[expandedImage,expandedSource,failedImage]);
  useChatTailScroll(bottom,state.selected ?? 'new-imagine',row?.messages.length,state.busy,Object.keys(state.images).length,followTail,reducedMotion);

  const referenced = new Set(state.workspace?.conversations.flatMap(row => row.messages.flatMap(message => message.personalImageId ? [message.personalImageId] : [])) ?? []);
  const legacy = state.gallery?.images.filter(image => !referenced.has(image.id)) ?? [];
  const editable = !row || (row.state ?? 'active') === 'active';
  const unanswered = row?.messages.at(-1)?.role === 'user';
  const ready = state.gallery?.canGenerate === true;
  // Retry belongs to this saved turn. Controller feedback is not a saved assistant
  // answer: an operation may finish after the person selects a different chat.
  const retryable = unanswered && !state.busy && editable;
  const feedback = state.status === 'Image saved.' ? '' : state.status;
  const send = () => {
    if (!state.busy && ready && editable && !unanswered && state.draft.trim()) {
      setFollowTail(true);
      void controller.send();
    }
  };
  const preview = (id:string) => {
    const source = state.images[id];
    if (!source || source === failedImage) {
      return (
        <div className="flex h-64 w-64 max-w-full items-center justify-center rounded-md border border-border p-4">
          <p role="status" className="text-xs text-subtle">{source === failedImage ? 'Image preview is unavailable. Refresh to try again.' : 'Loading image…'}</p>
        </div>
      );
    }
    return (
      <GeneratedImageButton onOpen={() => {
        if (controller.imageSource(id) === source) setExpandedImage(id);
      }}>
        <img src={source} alt="Generated image" width={512} height={512} className={GENERATED_IMAGE_BITMAP_CLASS} onError={() => setFailedImage(source)}/>
      </GeneratedImageButton>
    );
  };
  const download = (id:string) => {
    const source = state.images[id];
    return source && source !== failedImage ? (
      <a
        href={source}
        download={`zeroOS-${id}.png`}
        onClick={event => {if (controller.imageSource(id) !== source) event.preventDefault();}}
      >Download image</a>
    ) : undefined;
  };
  const refresh = <Button size="sm" variant="outline" disabled={state.busy} onClick={() => void controller.refresh()}>Refresh</Button>;

  return (
    <ChatPaneFrame>
      {showGallery ? (
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="flex-1 font-medium">Other saved images</h2>
            <Button size="sm" variant="outline" onClick={() => {
              setShowGallery(false);
              setLegacySelected(null);
              setExpandedImage(null);
              controller.setVisible(false);
              controller.setVisible(true);
            }}>Back to Imagine</Button>
            {refresh}
          </div>
          <p className="mt-2 text-sm text-muted">These images are not linked to an image chat in this view. Open them here; they do not provide conversation context.</p>
          {state.status && <p role="status" className="mt-2 text-sm text-muted">{state.status}</p>}
          <ul className="mt-4 space-y-2">
            {legacy.map(image => (
              <li key={image.id} className="rounded-xl border border-border p-3">
                <p className="break-words text-sm">{image.prompt}</p>
                <Button className="mt-2" size="sm" variant="outline" disabled={state.busy} onClick={() => {
                  setLegacySelected(image.id);
                  void controller.openLegacyImage(image);
                }}>Open image</Button>
                {legacySelected === image.id && state.images[image.id] && (
                  <div className="mt-3">
                    {preview(image.id)}
                    <ImageReplyActions message={{role:'assistant',content:''}} allowed={controller.allowsActions} download={download(image.id)}/>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : (
        <ChatLayout empty={!!state.workspace && (!row || row.messages.length === 0)}>
          <ChatContent>
            {!state.workspace ? (
              <div className="space-y-3 p-5">
                <p role="status" className="text-sm text-muted">{state.busy ? 'Loading image chats…' : feedback || 'Image chats could not be opened. Refresh to try again.'}</p>
                {!state.busy && refresh}
              </div>
            ) : !row || row.messages.length === 0 ? (
              <ChatEmpty>Any new ideas to explore?</ChatEmpty>
            ) : (
              <div data-personal-transcript-scroll="" className="min-h-0 flex-1 overflow-y-auto" onScroll={event => {
                const node = event.currentTarget;
                setFollowTail(node.scrollHeight - node.scrollTop - node.clientHeight <= TAIL_SLACK_PX);
              }}>
                <ChatTranscript>
                  <div role="region" aria-label="Imagine conversation transcript" tabIndex={0} className="rounded-md pb-8">
                    {row.messages.map(message => (
                      <ChatMessageFrame key={message.id} user={message.role === 'user'}>
                        <ChatMessageBody user={message.role === 'user'}>
                          {message.role === 'user' ? <p className="whitespace-pre-wrap">{message.content}</p> : (
                            <>
                              <p data-transcript-noncontent="" className="mb-1.5 text-[10px] font-medium tracking-[0.14em] text-subtle uppercase">image</p>
                              {message.content && <div data-transcript-message-content=""><MarkdownMessage content={message.content}/></div>}
                              {message.personalImageId && <div className="mt-3">{preview(message.personalImageId)}</div>}
                            </>
                          )}
                        </ChatMessageBody>
                        {message.role === 'assistant' && (
                          <ImageReplyActions message={message} allowed={controller.allowsActions} download={message.personalImageId ? download(message.personalImageId) : undefined}/>
                        )}
                      </ChatMessageFrame>
                    ))}
                    {retryable && (
                      <ChatMessageFrame user={false}>
                        {!feedback && <ChatMessageBody user={false}><p role="status" aria-live="polite">This request has no confirmed image yet.</p></ChatMessageBody>}
                        <div data-transcript-noncontent="" className="zero-chat-message-controls flex items-center gap-1 pl-1 text-xs text-subtle">
                          <button type="button" className="zero-chat-inline-action inline-flex min-h-7 items-center gap-1.5 rounded-md px-1 hover:bg-elevated hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                            disabled={!ready} onClick={() => void controller.retry()}><RotateCcw className="size-3.5"/>Retry image request</button>
                        </div>
                      </ChatMessageFrame>
                    )}
                    <div ref={bottom}/>
                  </div>
                </ChatTranscript>
              </div>
            )}
          </ChatContent>
          {editable && (
            <ComposerSlot>
              {state.workspace && feedback && <p role="status" aria-live="polite" className={'mx-auto w-full max-w-3xl px-4 pb-1 text-sm ' + (state.generating ? 'thinking-shimmer' : 'text-muted')}>{feedback}</p>}
              <ComposerFrame working={state.busy}>
                <ComposerBody>
                  {!ready && state.gallery && <p className="px-2 py-1 text-xs text-muted">Image generation is unavailable. Ask your Admin to check zeroOS and the image model on the Mac.</p>}
                  <div className={'grid min-h-0 min-w-0 flex-1 grid-cols-[auto_1fr_auto] '+(expanded?'grid-rows-[auto_auto]':'items-center')}>
                    <div className={'flex items-center gap-1.5 col-start-1 '+(expanded?'row-start-2':'row-start-1')}>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button type="button" variant="ghost" size="icon-sm" className="zero-chat-plus shrink-0" aria-label="Imagine options">
                          <MoreHorizontal className="size-4"/>
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        {legacy.length > 0 && <DropdownMenuItem onSelect={() => setShowGallery(true)}>Other saved images</DropdownMenuItem>}
                        <DropdownMenuItem disabled={state.busy} onSelect={() => void controller.refresh()}>Refresh</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                    </div>
                    <Textarea
                      ref={input}
                      autoComplete="off"
                      className={CHAT_INPUT_CLASS + (expanded?' col-span-3 row-start-1 w-full overflow-y-auto':' col-start-2 row-start-1 overflow-hidden')}
                      aria-label="Image message"
                      placeholder="Describe the image you want to create..."
                      rows={1}
                      maxLength={20000}
                      value={state.draft}
                      disabled={state.busy || !state.workspace || !ready || unanswered}
                      onChange={event => controller.setDraft(event.currentTarget.value)}
                      onKeyDown={event => {if (event.key === 'Enter' && !event.shiftKey) {event.preventDefault();send();}}}
                    />
                    <div className={'flex col-start-3 '+(expanded?'row-start-2':'row-start-1')}>
                    {state.generating ? <OwnerStopControl stopping={false} onStop={controller.stop}/> : (
                      <Button type="button" size="icon-sm" className="zero-chat-send-state shrink-0" aria-label="Create image"
                        disabled={state.busy || !ready || !state.workspace || unanswered || !state.draft.trim()} onClick={send}>
                        <Send className="size-4"/>
                      </Button>
                    )}
                    </div>
                  </div>
                </ComposerBody>
              </ComposerFrame>

            </ComposerSlot>
          )}
          {!editable && feedback && <p role="status" aria-live="polite" className="mx-auto w-full max-w-3xl px-4 py-3 text-sm text-muted">{feedback}</p>}
        </ChatLayout>
      )}
      {expandedSource && expandedSource !== failedImage && (
        <GeneratedImageDialog label="Generated image" onClose={() => setExpandedImage(null)}>
          <img
            src={expandedSource}
            alt="Generated image"
            className={GENERATED_IMAGE_EXPANDED_CLASS}
            onMouseDown={event => event.stopPropagation()}
            onError={() => setFailedImage(expandedSource)}
          />
        </GeneratedImageDialog>
      )}
    </ChatPaneFrame>
  );
}
