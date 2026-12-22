import { ProductClient, ProductClientError, productFailure } from '../api/productClient';
import type { CheckDetail, CheckRow, CheckStream, EvidenceDetail, EvidenceRow, ProductPage, WriteDetail, WriteRow } from '../api/productTypes';
import { selectedWorkspace, type NavigationController, type PageView } from './presentation';
export type RecordKind = 'evidence' | 'writes' | 'checks';
export type RecordValue = EvidenceDetail | WriteDetail | CheckDetail;
export interface RetainedDetail { kind: RecordKind; id: string; value: RecordValue | null; loading: boolean; stale: boolean; error: ProductClientError | null }
export interface RetainedState {
  executionId: string | null; evidence: PageView<EvidenceRow>; writes: PageView<WriteRow>; checks: PageView<CheckRow>;
  detail: RetainedDetail | null; selectedEvidence: EvidenceRow[]; expanded: RecordKind | null;
}
const empty = <T>(): PageView<T> => ({items:[],nextCursor:null,loaded:false,loading:false,stale:false,error:null});
const initial = (executionId: string | null): RetainedState => ({executionId,evidence:empty(),writes:empty(),checks:empty(),detail:null,selectedEvidence:[],expanded:null});
const sha = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
const id = (s: unknown, prefix: string) => typeof s === 'string' && new RegExp(`^${prefix}_[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`).test(s);
const number = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const texts = (a: unknown) => Array.isArray(a) && a.length <= 64 && a.every(s => typeof s === 'string' && s.length <= 16384);
const string = (s: unknown) => typeof s === 'string';
function evidenceValid(r: EvidenceRow) {
  const c=r?.coverage;
  return !!r && id(r.id,'ev') && id(r.turnId,'wu') && string(r.relativePath) && sha(r.sourceSha256) && number(r.sourceBytes) && ['text','html','pdf','docx'].includes(r.extractionKind) && sha(r.extractionSha256) && !!c && ['byte-range','text-lines','pdf-pages','docx-paragraphs','directory-page'].includes(c.kind) && number(c.start) && number(c.end) && c.start<=c.end && (c.total===null || number(c.total) && c.total>=c.end) && typeof c.complete==='boolean' && texts(r.limitations) && number(r.createdAt) && r.createdAt<=8640000000000000;
}
function writeValid(r: WriteRow) {
  return !!r && id(r.id,'ww') && id(r.turnId,'wu') && string(r.callId) && string(r.operation) && string(r.relativePath) && string(r.historicalState) && string(r.result) && typeof r.helperSettled==='boolean' && typeof r.notStarted==='boolean' && (r.beforeSha256===null || sha(r.beforeSha256)) && sha(r.proposedAfterSha256) && (r.observedAfterSha256===null || sha(r.observedAfterSha256)) && (r.recoveryDisposition===null || string(r.recoveryDisposition)) && typeof r.comparisonAvailable==='boolean';
}
function checkValid(r: CheckRow, executionId: string) {
  const result = (r: unknown) => r===null || ['PASS','FAIL','CANCELLED','NOT_STARTED','UNAVAILABLE','UNKNOWN'].includes(String(r));
  return !!r && id(r.jobId,'cj') && r.executionId===executionId && id(r.turnId,'wu') && (r.callId===null || string(r.callId)) && string(r.profileId) && ['typecheck','tests'].includes(r.checkKind) && string(r.historicalState) && result(r.originalResult) && result(r.effectiveResult) && ['unknown','pending','terminal'].includes(r.progress) && (r.recovery===null || !!r.recovery && string(r.recovery.phase) && string(r.recovery.outcome) && string(r.recovery.cleanup)) && typeof r.checkBlocked==='boolean' && r.freshness==='unverified' && r.runnable===false;
}
function detailValid(kind: RecordKind, value: RecordValue, executionId: string) {
  if (kind==='evidence') {
    const v=value as EvidenceDetail,c=v?.content;
    return evidenceValid(v) && sha(v.contentSha256) && !!c && (c.kind==='text' && typeof c.text==='string' && new TextEncoder().encode(c.text).length<=16384 && c.entries===null || c.kind==='directory' && c.text===null && Array.isArray(c.entries) && c.entries.length<=200 && c.entries.every(e=>e && typeof e.name==='string' && ['file','directory','unsupported-symlink','unsupported'].includes(e.kind)));
  }
  if (kind==='writes') { const v=value as WriteDetail; return writeValid(v) && !!v.comparison && v.comparison.kind==='before-after' && typeof v.comparison.complete==='boolean'; }
  const v=value as CheckDetail,o=v?.output;
  const at = (n: unknown) => n===null || number(n) && n<=8640000000000000;
  const stream = (s: CheckStream) => !!s && typeof s.text==='string' && new TextEncoder().encode(JSON.stringify(s.text)).length<=16384 && number(s.bytes) && number(s.retainedBytes) && number(s.omittedBytes) && sha(s.sha256) && typeof s.redacted==='boolean';
  return checkValid(v,executionId) && (o===null || !!o && (o.exitCode===null || typeof o.exitCode==='number') && (o.exitSignal===null || string(o.exitSignal)) && at(o.startedAt) && at(o.finishedAt) && at(o.durationMs) && string(o.reasonCode) && stream(o.stdout) && stream(o.stderr) && texts(o.limitations));
}
const rowId = (kind: RecordKind, row: EvidenceRow | WriteRow | CheckRow) => kind==='checks' ? (row as CheckRow).jobId : (row as EvidenceRow | WriteRow).id;
/** Read-only, memory-only views. No caller, filesystem, execution or permission operations. */
export class RetainedController {
  private state = initial(null);
  private listeners = new Set<() => void>();
  private unsubscribe: (()=>void) | null = null;
  private key = '';
  private epoch = 0;
  private attempted = new Set<RecordKind>();
  private versions: Record<RecordKind,number> = {evidence:0,writes:0,checks:0};
  private aborts = new Map<RecordKind,AbortController>();
  private detailAbort: AbortController | null = null;
  private detailVersion = 0;
  constructor(private readonly navigation: NavigationController, private readonly product = new ProductClient()) {}
  getSnapshot = () => this.state;
  subscribe = (listener: ()=>void) => { this.listeners.add(listener); return ()=>{this.listeners.delete(listener);}; };
  private update(patch: Partial<RetainedState>) { this.state={...this.state,...patch};this.listeners.forEach(l=>l()); }
  attach = () => { if(this.unsubscribe)return;this.unsubscribe=this.navigation.subscribe(this.observe);this.observe(); };
  dispose = () => {
    this.unsubscribe?.();this.unsubscribe=null;
    const patch:Partial<RetainedState>={};
    for(const kind of ['evidence','writes','checks'] as const) if(this.state[kind].loading) {this.attempted.delete(kind);Object.assign(patch,{[kind]:{...this.state[kind],loading:false,stale:true}});}
    this.cancel();if(this.state.detail?.loading)patch.detail=null;if(Object.keys(patch).length)this.update(patch);
  };
  private cancel() {this.epoch++;this.aborts.forEach(a=>a.abort());this.aborts.clear();this.detailAbort?.abort();this.detailAbort=null;this.detailVersion++;}
  private canRead() {
    const n=this.navigation.getSnapshot();
    return n.connection.status==='online' && !n.detail.stale && !n.detail.error && !!n.detail.value && n.detail.value.executionId===this.state.executionId && n.selection.executionId===this.state.executionId && n.detail.value.threadId===n.selection.threadId;
  }
  private observe = () => {
    const n=this.navigation.getSnapshot(), project=selectedWorkspace(n);
    const key=JSON.stringify([n.selection.workspaceId,n.selection.threadId,n.selection.executionId,project?.rootBinding]);
    if(key!==this.key) {this.cancel();this.key=key;this.attempted.clear();this.update(initial(n.selection.executionId));}
    if(!this.canRead()) {
      if(this.aborts.size || this.detailAbort) this.cancel();
      const patch:Partial<RetainedState>={};
      for(const kind of ['evidence','writes','checks'] as const) {const p=this.state[kind];if(p.loaded&&!p.stale || p.loading) Object.assign(patch,{[kind]:{...p,loading:false,stale:true}});}
      if(this.state.detail && !this.state.detail.stale)patch.detail={...this.state.detail,loading:false,stale:true};
      if(Object.keys(patch).length)this.update(patch);
    } else {
      for (const kind of ['evidence','writes','checks'] as const) if (!this.attempted.has(kind)) { this.attempted.add(kind); void this.load(kind); }
    }
  };
  async load(kind: RecordKind, more=false): Promise<void> {
    this.attach(); const executionId=this.state.executionId;
    if(!executionId || !this.canRead())return;
    const previous=this.state[kind];
    if(previous.loading || more && (!previous.loaded || previous.stale || !previous.nextCursor))return;
    const epoch=this.epoch,version=++this.versions[kind],abort=new AbortController();this.aborts.set(kind,abort);
    this.update({[kind]:{...previous,loading:true,error:null}});
    try {
      const result:ProductPage<EvidenceRow | WriteRow | CheckRow>=await this.product[kind](executionId,more?previous.nextCursor:null,abort.signal);
      if(epoch!==this.epoch || version!==this.versions[kind])return;
      const valid=(r: EvidenceRow | WriteRow | CheckRow)=>kind==='evidence'?evidenceValid(r as EvidenceRow):kind==='writes'?writeValid(r as WriteRow):checkValid(r as CheckRow,executionId);
      if(result.items.length>25 || !result.items.every(valid))throw new ProductClientError('SOURCE_UNAVAILABLE');
      const items=[...(more?previous.items:[]),...result.items],ids=items.map(r=>rowId(kind,r));
      if(new Set(ids).size!==ids.length || more && result.nextCursor===previous.nextCursor)throw new ProductClientError('SOURCE_UNAVAILABLE');
      // A refreshed chain invalidates details; selected chips survive only exact unchanged provenance.
      const patch:Partial<RetainedState>={[kind]:{items,nextCursor:result.nextCursor,loaded:true,loading:false,stale:false,error:null}};
      if(!more && this.state.detail?.kind===kind) {this.detailAbort?.abort();this.detailVersion++;patch.detail=null;}
      if(kind==='evidence' && !more)patch.selectedEvidence=this.state.selectedEvidence.filter(old=>items.some(r=>rowId(kind,r)===old.id && JSON.stringify(r)===JSON.stringify(old)));
      this.update(patch);
    } catch(error) {
      if(epoch!==this.epoch || version!==this.versions[kind])return;
      const failure=productFailure(error);this.update({[kind]:{...previous,loading:false,stale:true,error:failure},...(this.state.detail?.kind===kind?{detail:{...this.state.detail,loading:false,stale:true}}:{})});
      if(more && ['STALE_VIEW','INVALID_REQUEST'].includes(failure.code)) {this.aborts.delete(kind);await this.load(kind);}
    } finally {if(this.aborts.get(kind)===abort)this.aborts.delete(kind);}
  }
  show = (kind: RecordKind) => {if(this.state.detail && this.state.detail.kind!==kind)this.closeDetail();this.update({expanded:kind});const p=this.state[kind];if(!p.loaded&&!p.loading&&!p.error)void this.load(kind);};
  closeDetail = () => {this.detailAbort?.abort();this.detailAbort=null;this.detailVersion++;this.update({detail:null});};
  close = () => {this.detailAbort?.abort();this.detailAbort=null;this.detailVersion++;this.update({detail:null,expanded:null});};
  async open(kind: RecordKind, id: string) {
    this.attach();const executionId=this.state.executionId,p=this.state[kind];
    if(!executionId || !this.canRead() || p.stale || p.loading || !p.items.some(r=>rowId(kind,r)===id))return;
    this.detailAbort?.abort();const abort=new AbortController(),epoch=this.epoch,version=++this.detailVersion;this.detailAbort=abort;
    this.update({expanded:kind,detail:{kind,id,value:null,loading:true,stale:false,error:null}});
    try {
      const value=kind==='evidence'?await this.product.evidenceDetail(executionId,id,abort.signal):kind==='writes'?await this.product.writeDetail(executionId,id,abort.signal):await this.product.checkDetail(executionId,id,abort.signal);
      if(epoch!==this.epoch || version!==this.detailVersion)return;
      if(rowId(kind,value)!==id || !detailValid(kind,value,executionId))throw new ProductClientError('SOURCE_UNAVAILABLE');
      this.update({detail:{kind,id,value,loading:false,stale:false,error:null}});
    } catch(error) {if(epoch===this.epoch && version===this.detailVersion)this.update({detail:{kind,id,value:null,loading:false,stale:true,error:productFailure(error)}});}
    finally {if(this.detailAbort===abort)this.detailAbort=null;}
  }
  readReason = () => this.canRead() ? null : 'Records unavailable or stale. Reconnect and refresh selected task reads.';
  evidenceReason = () => this.selectionReason();
  canSelectEvidence = (id: string) => this.state.evidence.items.some(r => r.id === id) && !this.state.evidence.stale && !this.state.evidence.loading && !this.selectionReason() && (this.state.selectedEvidence.length < 64 || this.state.selectedEvidence.some(r => r.id === id));
  selectEvidence(id: string): boolean {
    const p=this.state.evidence,row=p.items.find(r=>r.id===id);
    if(!row || !this.canRead() || p.stale || p.loading || this.selectionReason())return false;
    if(this.state.selectedEvidence.some(r=>r.id===id))return true;
    if(this.state.selectedEvidence.length>=64)return false;
    this.update({selectedEvidence:[...this.state.selectedEvidence,row]});return true;
  }
  removeEvidence = (id: string) => {this.update({selectedEvidence:this.state.selectedEvidence.filter(r=>r.id!==id)});};
  private selectionReason() {
    const n=this.navigation.getSnapshot(),thread=n.threads.items.find(t=>t.id===n.selection.threadId),p=selectedWorkspace(n);
    return !this.canRead() || n.detail.loading || n.workspaces.stale || n.threads.stale || !thread || thread.lastExecutionId!==this.state.executionId || p?.workState!=='available' || n.detail.value?.scopeBlocked || n.detail.value?.workspaceIsolated ? 'Read fresh evidence on the latest task in this Project/thread before selecting it for Send.' : null;
  }
  evidenceSelection = (): {ids:string[];reason:string|null} => ({ids:this.state.selectedEvidence.map(r=>r.id),reason:this.state.selectedEvidence.length && (this.state.evidence.stale || this.state.evidence.loading || this.state.evidence.error) ? 'Selected evidence is stale or unavailable. Refresh Evidence or remove its chips before Send.' : this.state.selectedEvidence.length ? this.selectionReason() : null});
}
