import {PersonalRequestError,type PersonalClient} from '../../client/personalClient';
import {isPartitionId} from '../../shared/contracts/registeredPrincipals';
import {titleAfterUserMessage} from '../../src/lib/zeroos/chatTitle';
import {PERSONAL_IMAGINE_LIMITS as limits,type PersonalGallery,type PersonalImage,
 type PersonalImagineWorkspace,type PersonalImagineConversation,type PersonalImagineEdit} from '../../shared/contracts/personalImagine';
const invalid=()=>new PersonalRequestError('malformed','Imagine could not confirm the image. Refresh your gallery to try again.');
export function imageInfo(raw:unknown):PersonalImage {
  const value=raw as Partial<PersonalImage>|null;
  if(!value||!isPartitionId(value.id)||typeof value.prompt!=='string'||!value.prompt.trim()||value.prompt.length>20_000||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\p{Cs}]/u.test(value.prompt)||value.width!==limits.width||value.height!==limits.height||
    typeof value.createdAt!=='number'||!Number.isSafeInteger(value.createdAt)||value.createdAt<0||
    typeof value.sizeBytes!=='number'||!Number.isSafeInteger(value.sizeBytes)||value.sizeBytes<33||value.sizeBytes>limits.pngBytes)throw invalid();
  return {id:value.id,prompt:value.prompt,createdAt:value.createdAt,width:value.width,height:value.height,sizeBytes:value.sizeBytes};
}
export function gallery(raw:unknown):PersonalGallery {
  const value=raw as Partial<PersonalGallery>|null;
  if(!value||typeof value.canGenerate!=='boolean'||!Array.isArray(value.images)||value.images.length>limits.images)throw invalid();
  const images=value.images.map(imageInfo);
  if(new Set(images.map(i=>i.id)).size!==images.length)throw invalid();
  return {images,canGenerate:value.canGenerate};
}
export function signedImageBlob(raw:unknown,expected:PersonalImage):Blob {
  const shown=imageInfo(raw), data=raw as {contentBase64?:unknown;mediaType?:unknown};
  if(shown.id!==expected.id||shown.createdAt!==expected.createdAt||shown.prompt!==expected.prompt||shown.sizeBytes!==expected.sizeBytes||
    data.mediaType!=='image/png'||typeof data.contentBase64!=='string'||data.contentBase64.length!==4*Math.ceil(expected.sizeBytes/3))throw invalid();
  let bytes:string;
  try{bytes=atob(data.contentBase64);}catch{throw invalid();}
  if(bytes.length!==expected.sizeBytes||btoa(bytes)!==data.contentBase64)throw invalid();
  const png=Uint8Array.from(bytes,c=>c.charCodeAt(0)),header=new DataView(png.buffer);
  if(header.getUint32(0)!==0x89504e47||header.getUint32(4)!==0x0d0a1a0a||header.getUint32(8)!==13||
    header.getUint32(12)!==0x49484452||header.getUint32(16)!==expected.width||header.getUint32(20)!==expected.height)throw invalid();
  return new Blob([png],{type:'image/png'});
}

const chatId = (value: unknown): value is string => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(value);
const stamp = (value: unknown): value is number => Number.isSafeInteger(value) && value as number >= 0;
export function imagineWorkspace(raw: unknown): PersonalImagineWorkspace {
  const value = (raw as {
    workspace?: PersonalImagineWorkspace;
  } | null)?.workspace;
  if (!value || value.schemaVersion !== 9 || value.access !== 'user' || !stamp(value.revision) || !stamp(value.savedAt) || typeof value.currentId !== 'string' || !Array.isArray(value.conversations)) throw invalid();
  const ids = new Set<string>();
  const conversations = value.conversations.map(row => {
    if (!row || !chatId(row.id) || ids.has(row.id) || row.personalKind !== 'imagine' || typeof row.title !== 'string' || row.title.length > 200 || !stamp(row.createdAt) || !stamp(row.updatedAt) || !['active', 'archived', 'deleted'].includes(row.state ?? 'active') || row.pinned !== undefined && typeof row.pinned !== 'boolean' || !Array.isArray(row.messages)) throw invalid();
    ids.add(row.id);
    const messageIds = new Set<string>();
    const messages = row.messages.map(message => {
      if (!message || !chatId(message.id) || messageIds.has(message.id) || !['user', 'assistant'].includes(message.role) || typeof message.content !== 'string' || message.content.length > 100000 || !stamp(message.createdAt) || (message.role === 'assistant' ? !isPartitionId(message.personalImageId) : message.personalImageId !== undefined)) throw invalid();
      messageIds.add(message.id);
      return {
        id: message.id,
        role: message.role,
        content: message.content,
        createdAt: message.createdAt,
        ...(message.personalImageId ? {
          personalImageId: message.personalImageId
        } : {})
      };
    });
    if (row.purgeAfter !== undefined && !stamp(row.purgeAfter)) throw invalid();
    return {
      id: row.id,
      title: row.title,
      personalKind: 'imagine' as const,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      state: row.state,
      pinned: row.pinned,
      purgeAfter: row.purgeAfter,
      messages
    };
  });
  return {
    schemaVersion: 9,
    access: 'user',
    revision: value.revision,
    savedAt: value.savedAt,
    currentId: value.currentId,
    conversations
  };
}
type Transport = Pick<PersonalClient, 'read' | 'write'>;
/** View-owned validated bytes only; no URL ownership, persistence or authority. */
export class ImagePreviewBytes {
  private entries = new Map<string,Blob>();
  private pending = new Map<string,Promise<Blob|null>>();
  private queue: Array<{run:()=>void;discard:()=>void}> = [];
  private bytes = 0;
  private active = 0;
  private generation = 0;
  private closed = false;
  constructor(private admitted:()=>boolean) {}
  get(key:string) {
    if(this.closed || !this.admitted())return undefined;
    const blob=this.entries.get(key);
    if(blob){this.entries.delete(key);this.entries.set(key,blob);}
    return blob;
  }
  clear() {
    this.generation++;this.entries.clear();this.bytes=0;this.pending.clear();
    for(const job of this.queue.splice(0))job.discard();
  }
  close(){this.closed=true;this.clear();}
  private pump(){while(this.active<2&&this.queue.length)this.queue.shift()!.run();}
  load(key:string,read:()=>Promise<Blob>):Promise<Blob|null> {
    if(this.closed||!this.admitted())return Promise.resolve(null);
    const cached=this.get(key);if(cached)return Promise.resolve(cached);
    const existing=this.pending.get(key);if(existing)return existing;
    const generation=this.generation;
    const current=()=>!this.closed&&generation===this.generation&&this.admitted();
    let resolve!:(value:Blob|null)=>void,reject!:(error:unknown)=>void;
    const promise=new Promise<Blob|null>((yes,no)=>{resolve=yes;reject=no;});
    this.pending.set(key,promise);
    this.queue.push({discard:()=>resolve(null),run:()=>{
      if(!current()){if(this.pending.get(key)===promise)this.pending.delete(key);resolve(null);return;}
      this.active++;
      void Promise.resolve().then(()=>current()?read():null).then(blob=>{
        if(!blob||!current()){resolve(null);return;}
        if(blob.size<=16*1024*1024){
          while(this.entries.size>=16||this.bytes+blob.size>16*1024*1024){const oldest=this.entries.keys().next().value!;this.bytes-=this.entries.get(oldest)!.size;this.entries.delete(oldest);}
          this.entries.set(key,blob);this.bytes+=blob.size;
        }
        resolve(blob);
      },error=>{if(current())reject(error);else resolve(null);}).finally(()=>{
        this.active--;if(this.pending.get(key)===promise)this.pending.delete(key);this.pump();
      });
    }});
    this.pump();return promise;
  }
}
export const previewImageIdentity=(image:PersonalImage)=>JSON.stringify([image.id,image.prompt,image.createdAt,image.width,image.height,image.sizeBytes]);
export type ImagineSnapshot = {
  workspace: PersonalImagineWorkspace | null;
  gallery: PersonalGallery | null;
  selected: string | null;
  selectionVersion: number;
  draft: string;
  busy: boolean;
  generating: boolean;
  status: string;
  images: Readonly<Record<string, string>>;
};
export type ImagineTransient = {
  selected: string | null;
  newDraft: {id: string; createdAt: number};
  drafts: [string, string][];
};
/** One captured grant owns this state, every request, and every temporary image URL. */
export class ImagineConversationController {
  private state: ImagineSnapshot = {
    workspace: null,
    gallery: null,
    selected: null,
    selectionVersion: 0,
    draft: '',
    busy: false,
    generating: false,
    status: '',
    images: {}
  };
  private listeners = new Set<() => void>();
  private closed = false;
  private operation = 0;
  private imageEpoch = 0;
  private imageIdentities = new Map<string,string>();
  private visible = false;
  private previewBytes = new ImagePreviewBytes(()=>this.current()&&this.visible);
  private abort: AbortController | null = null;
  private draftId: string = crypto.randomUUID();
  private draftCreatedAt = Date.now();
  private drafts = new Map<string, string>();
  private carry: ImagineTransient | null = null;
  private submittingDraft: string | null = null;
  private pending: {
    requestId: string;
    conversationId: string;
    userMessageId: string;
  } | null = null;
  constructor(
    private client: Transport,
    private admitted: () => boolean,
    private onError: (error: unknown) => void,
    private synchronizeChat?: () => Promise<void>,
    private selectionChanged?: (id:string|null) => void
  ) {}
  snapshot = () => this.state;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private current = () => !this.closed && this.admitted();
  allowsActions = () => this.current() && this.visible;
  imageSource = (id:string) => this.allowsActions() ? this.state.images[id] : undefined;
  private update(patch: Partial<ImagineSnapshot>) {
    if (!this.current()) return;
    this.state = {
      ...this.state,
      ...patch
    };
    for (const listener of this.listeners) listener();
  }
  /** UI-only continuity. No request, cached image, authority or canonical row crosses scopes. */
  transient(): ImagineTransient {
    return {
      selected: this.state.selected,
      newDraft: {id: this.draftId, createdAt: this.draftCreatedAt},
      drafts: [...this.drafts].filter(([id]) => id !== this.submittingDraft)
    };
  }
  retainTransient(value: ImagineTransient) {
    if (this.current() && !this.state.workspace) this.carry = value;
  }
  private retireImages() {
    this.imageEpoch++;
    for (const url of Object.values(this.state.images)) URL.revokeObjectURL(url);
    this.imageIdentities.clear();
    this.state = {
      ...this.state,
      images: {}
    };
  }
  private imageIdentity(id:string,workspace=this.state.workspace,images=this.state.gallery,selected=this.state.selected) {
    const row=workspace?.conversations.find(row=>row.id===selected),item=images?.images.find(image=>image.id===id);
    const references=row?.messages.filter(message=>message.personalImageId===id).map(message=>message.id);
    return item&&references?.length ? JSON.stringify([row!.id,references,item.id,item.prompt,item.createdAt,item.width,item.height,item.sizeBytes]) : undefined;
  }
  /** URLs stay within this captured scope, and only unchanged references and validated metadata survive. */
  private retainImages(workspace=this.state.workspace,images=this.state.gallery,selected=this.state.selected) {
    this.imageEpoch++;
    const retained:Record<string,string>={};
    for(const [id,url] of Object.entries(this.state.images)) {
      const identity=this.imageIdentity(id,workspace,images,selected);
      if(identity&&identity===this.imageIdentities.get(id))retained[id]=url;
      else {URL.revokeObjectURL(url);this.imageIdentities.delete(id);}
    }
    this.state={...this.state,images:retained};
  }
  dispose() {
    this.closed = true;
    this.previewBytes.close();
    this.operation++;
    this.abort?.abort();
    this.retireImages();
    this.drafts.clear();
    this.carry = null;
    this.submittingDraft = null;
    this.pending = null;
    this.state = {
      workspace: null,
      gallery: null,
      selected: null,
      selectionVersion: 0,
      draft: '',
      busy: false,
      generating: false,
      status: '',
      images: {}
    };
    this.listeners.clear();
  }
  async run(work: (current: () => boolean) => Promise<void>) {
    if (!this.current() || this.state.busy) return;
    const operation = ++this.operation;
    const current = () => operation === this.operation && this.current();
    this.update({
      busy: true,
      status: ''
    });
    try {
      await work(current);
    } catch (error) {
      if (current()) {
        const expected = error instanceof PersonalRequestError && ['operation', 'cancelled'].includes(error.kind);
        if (!expected) {
          this.previewBytes.clear();
          this.retireImages();
          this.drafts.clear();
          this.carry = null;
          this.update({
            workspace: null,
            gallery: null,
            draft: ''
          });
        }
        this.update({
          status: error instanceof Error ? error.message : 'Imagine is unavailable. Refresh to try again.'
        });
        if (!(error instanceof PersonalRequestError && error.kind === 'cancelled')) this.onError(error);
      }
    } finally {
      this.submittingDraft = null;
      if (current()) this.update({
        busy: false
      });
    }
  }
  private async readWorkspace(current: () => boolean) {
    const [raw, images] = await Promise.all([this.client.read('/imagine/conversations'), this.client.read('/imagine')]);
    if (!current()) return;
    const workspace = imagineWorkspace(raw),
      nextGallery = gallery(images);
    this.previewBytes.clear();
    let selected = this.state.selected && workspace.conversations.some(row => row.id === this.state.selected) ? this.state.selected : null;
    const carry = this.carry;
    this.carry = null;
    if (carry) {
      const rows = new Map(workspace.conversations.map(row => [row.id, row]));
      if (!rows.has(carry.newDraft.id)) {
        this.draftId = carry.newDraft.id;
        this.draftCreatedAt = carry.newDraft.createdAt;
      }
      this.drafts = new Map(carry.drafts.filter(([id]) =>
        id === this.draftId || rows.has(id) && (rows.get(id)!.state ?? 'active') === 'active'));
      selected = carry.selected && rows.has(carry.selected) ? carry.selected : null;
      if (carry.selected && !selected) this.drafts.delete(this.draftId);
    }
    if (selected && workspace.conversations.find(row => row.id === selected)?.state === 'deleted') selected = null;
    const dropped = !carry && this.state.selected !== null && selected === null;
    if (dropped) {
      this.update({workspace, gallery: nextGallery, selected: this.state.selected});
      this.clearSelection();
      return;
    }
    this.retainImages(workspace,nextGallery,selected);
    this.update({
      workspace,
      gallery: nextGallery,
      selected,
      ...(carry ? {draft: this.drafts.get(selected ?? this.draftId) ?? '', selectionVersion: this.state.selectionVersion + 1} : {})
    });
  }
  refresh = () => this.run(async current => {
    await this.readWorkspace(current);
    if (current()) await this.loadImages();
  });
  select = (id: string | null) => {
    if (!this.current()) return;
    if (id && !this.state.workspace?.conversations.some(row => row.id === id)) return;
    const same=id!==null&&id===this.state.selected;
    if(same)this.retainImages();else this.retireImages();
    this.update({
      selected: id,
      selectionVersion: this.state.selectionVersion + 1,
      draft: this.drafts.get(id ?? this.draftId) ?? '',
      status: ''
    });
    this.selectionChanged?.(id);
    void this.loadImages();
  };
  newChat = () => {
    if(!this.current())return;
    if(this.drafts.get(this.draftId)){
      this.drafts.delete(this.draftId);
      this.draftId=crypto.randomUUID();this.draftCreatedAt=Date.now();
    }
    this.select(null);
  };
  setDraft = (text: string) => {
    if (!this.current() || this.state.busy) return;
    this.drafts.set(this.state.selected ?? this.draftId, text);
    this.update({
      draft: text
    });
  };
  row = (): PersonalImagineConversation | undefined => this.state.workspace?.conversations.find(row => row.id === this.state.selected);
  setVisible(visible: boolean) {
    if(this.visible===visible)return;
    this.visible = visible;
    if (visible) void this.loadImages();else {
      this.previewBytes.clear();
      this.retireImages();
      this.update({
        images: {}
      });
    }
  }
  async loadImages() {
    if (!this.current() || !this.visible || !this.state.gallery) return;
    const gallery = this.state.gallery;
    const at = ++this.imageEpoch;
    const ids = this.row()?.messages.flatMap(message => message.personalImageId ? [message.personalImageId] : []) ?? [];
    try {
      await Promise.all([...new Set(ids)].map(async id => {
        if (this.state.images[id]) return;
        const item = gallery.images.find(image => image.id === id);
        if (!item) throw invalid();
        const key=previewImageIdentity(item);
        const blob = this.previewBytes.get(key) ?? await this.previewBytes.load(key,async()=>signedImageBlob(await this.client.read('/imagine/'+id),item));
        if (!this.current() || !this.visible || at !== this.imageEpoch) return;
        if(!blob)return;
        const url = URL.createObjectURL(blob);
        this.imageIdentities.set(id,this.imageIdentity(id)!);
        this.update({
          images: {
            ...this.state.images,
            [id]: url
          }
        });
      }));
    } catch (error) {
      if (this.current() && at === this.imageEpoch) {
        this.previewBytes.clear();
        this.retireImages();
        this.drafts.clear();
        this.carry = null;
        this.update({
          workspace: null,
          gallery: null,
          draft: '',
          status: 'The image could not be confirmed. Refresh this conversation.'
        });
        this.onError(error);
      }
    }
  }
  async openLegacyImage(item: PersonalImage) {
    await this.run(async current => {
      this.retireImages();
      const raw = await this.client.read('/imagine/' + item.id);
      if (!current() || !this.visible) return;
      this.update({
        images: {
          [item.id]: URL.createObjectURL(signedImageBlob(raw, item))
        }
      });
    });
  }
  private acceptWorkspace(raw: unknown) {
    const workspace = imagineWorkspace(raw);
    if (this.dropsSelection(workspace, this.state.selected)) {
      this.update({workspace});
      this.clearSelection();
      return;
    }
    this.retainImages(workspace);
    this.update({
      workspace
    });
  }
  /** 69169 C3: a selected chat that is gone or deleted is never kept on screen. */
  private dropsSelection(workspace: PersonalImagineWorkspace, selected: string | null) {
    if (!selected) return false;
    const row = workspace.conversations.find(row => row.id === selected);
    return !row || row.state === 'deleted';
  }
  /** Ends the stale selection with a fresh epoch: its images, status, draft and own pending retry go; other chats stay. */
  private clearSelection() {
    const gone = this.state.selected;
    if (gone === null) return;
    if (this.pending?.conversationId === gone) this.pending = null;
    this.drafts.delete(gone);
    this.retireImages();
    this.update({
      selected: null,
      selectionVersion: this.state.selectionVersion + 1,
      draft: this.drafts.get(this.draftId) ?? '',
      status: ''
    });
    this.selectionChanged?.(null);
  }
  edit = (id: string, edit: PersonalImagineEdit) => this.run(async current => {
    if (!this.state.workspace) return;
    const raw = await this.client.write('/imagine/conversations/save', {
      access: 'user',
      conversationId: id,
      expectedRevision: this.state.workspace.revision,
      edit
    });
    if (current()) {
      this.acceptWorkspace(raw);
      await this.synchronizeChat?.();
      if (current()) await this.loadImages();
    }
  });
  lifecycle = (id: string, action: 'archive' | 'delete' | 'restore') => this.run(async current => {
    if (!this.state.workspace) return;
    const raw = await this.client.write('/imagine/conversations/' + action, {
      access: 'user',
      conversationId: id,
      expectedRevision: this.state.workspace.revision
    });
    if (current()) {
      this.drafts.delete(id);
      this.acceptWorkspace(raw);
      this.update({
        draft: this.drafts.get(this.state.selected ?? this.draftId) ?? ''
      });
      await this.synchronizeChat?.();
      if (current()) await this.loadImages();
    }
  });
  stop = () => {
    if (this.current() && this.abort) this.abort.abort();
  };
  private async generate(current: () => boolean, conversationId: string, userMessageId: string) {
    if (!this.pending || this.pending.conversationId !== conversationId || this.pending.userMessageId !== userMessageId) this.pending = {
      requestId: userMessageId,
      conversationId,
      userMessageId
    };
    const owned = new AbortController(),
      epoch = this.state.selectionVersion;
    /** 69169 C3: a completion or refusal for a chat that is no longer the one on screen never writes its status. */
    const onScreen = () => this.state.selected === conversationId && this.state.selectionVersion === epoch;
    this.abort = owned;
    this.update({
      status: 'Creating image…',
      generating: true
    });
    try {
      const raw = await this.client.write('/imagine/generate', this.pending, 'POST', owned.signal);
      if (!current()) return;
      const item = imageInfo(raw?.image),
        workspace = imagineWorkspace(raw);
      const row = workspace.conversations.find(row => row.id === conversationId);
      if (!row?.messages.some(message => message.role === 'assistant' && message.personalImageId === item.id)) throw invalid();
      this.pending = null;
      this.acceptWorkspace(raw);
      await this.readWorkspace(current);
      if (current()) await this.synchronizeChat?.();
      if (current() && onScreen()) {
        this.update({
          status: 'Image saved.'
        });
        await this.loadImages();
      }
    } catch (error) {
      if (current() && !onScreen() && error instanceof PersonalRequestError && ['operation', 'cancelled'].includes(error.kind)) {
        if (this.pending?.conversationId === conversationId) this.pending = null;
        return;
      }
      throw error;
    } finally {
      if (this.abort === owned) {
        this.abort = null;
        this.update({
          generating: false
        });
      }
    }
  }
  retry = () => this.run(async current => {
    const row = this.row(),
      last = row?.messages.at(-1);
    if (!row || last?.role !== 'user' || !this.state.gallery?.canGenerate || (row.state ?? 'active') !== 'active') return;
    await this.generate(current, row.id, last.id);
  });
  send = () => this.run(async current => {
    const text = this.state.draft.trim(),
      workspace = this.state.workspace,
      row = this.row();
    if (!text || text.length > 20000 || !workspace || !this.state.gallery?.canGenerate || row && ((row.state ?? 'active') !== 'active' || row.messages.at(-1)?.role === 'user')) return;
    const selectionVersion = this.state.selectionVersion;
    const selected = this.state.selected;
    const id = row?.id ?? this.draftId,
      messageId = crypto.randomUUID();
    this.submittingDraft = id;
    const raw = await this.client.write('/imagine/conversations/save', {
      access: 'user',
      conversationId: id,
      expectedRevision: workspace.revision,
      edit: {
        kind: 'append',
        messageId,
        text,
        title: titleAfterUserMessage(row?.title ?? '', row?.messages.length ?? 0, text),
        ...(!row ? {
          draft: {
            createdAt: this.draftCreatedAt,
            projectId: null
          }
        } : {})
      }
    });
    if (!current()) return;
    const saved = imagineWorkspace(raw).conversations.find(saved => saved.id === id);
    if (!saved?.messages.some(message => message.id === messageId && message.role === 'user' && message.content === text)) throw invalid();
    this.acceptWorkspace(raw);
    this.drafts.delete(id);
    this.submittingDraft = null;
    if (!row) {
      this.draftId = crypto.randomUUID();
      this.draftCreatedAt = Date.now();
    }
    if (selectionVersion === this.state.selectionVersion && selected === this.state.selected) {
      this.update({
        selected: id,
        draft: ''
      });
      this.selectionChanged?.(id);
    } else {
      this.update({
        draft: this.drafts.get(this.state.selected ?? this.draftId) ?? ''
      });
    }
    await this.synchronizeChat?.();
    if (current()) await this.generate(current, id, messageId);
  });
}
