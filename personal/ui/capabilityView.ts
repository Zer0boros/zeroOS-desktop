import {FEATURE_KEYS,parseManagementContext,type ManagementContext,type PersonFeatures} from '../../shared/contracts/personalManagement';
import {isRegisteredPrincipal,type RegisteredPrincipal} from '../../shared/contracts/registeredPrincipals';
import {PERSONAL_SESSION_POLICY} from '../../shared/contracts/personalSession';
/**
 * PRODUCT-05D (Helper2): capability presentation for the Personal (phone) client.
 *
 * Source of truth: only the verified `GET /context` reply. RB3 M3 (patches 0007/0008, api-contract.md Helper1
 * section): besides {principal,label,sessionId,repliesAvailable,management?} it carries, for the signed-in person only,
 * `features: Record<FeatureKey,boolean>`, `canPower` and `powerAvailable` (server remote-power flag AND canPower).
 * A missing or malformed `features` means the server defaults (Chat and Projects on, the rest off); a missing
 * `canPower` or `powerAvailable` means false, and powerAvailable is never true without canPower. No role or capability
 * list is inferred from anything else. The list shows only what this person can use on this phone: no planned,
 * unavailable or "later" rows. Personal tools require a current signed grant.
 * No URL, storage, label, model output or unknown reply field can reveal or enable anything here.
 *
 * Pure module: no network, no storage, no globals. Rendering takes the document and root element as parameters.
 */

/** Minimal element surface used by these views. A real `HTMLElement` satisfies it. */
export interface ViewElement {
 textContent: string | null;
 hidden: boolean;
 className: string;
 setAttribute(name: string, value: string): void;
 append(...nodes: ViewElement[]): void;
 replaceChildren(...nodes: ViewElement[]): void;
 addEventListener(type: 'click', listener: () => void): void;
}
/** Minimal document surface used by these views. A real `Document` satisfies it. */
export interface ViewDocument {
 createElement(tagName: string): ViewElement;
}

/** The exact, verified `/context` projection. Nothing else from the reply is kept. */
export type VerifiedContext = {
 principal: RegisteredPrincipal;
 label: string;
 /** Own server-owned account name, presentation only; absent on older servers. */
 displayName?: string;
 sessionId: string;
 repliesAvailable: boolean;
 /** RB3 delta3 (d): true only when the server's Super flag (SUPER_FLAG) is exactly true for this person. */
 super?:boolean;
 /** Kept only for a Super (it carries the server's grant revision and actions); never a reason to show Super. */
 management?:ManagementContext;
 /** RB3 M3 (0007): this person's feature switches. Absent = the server defaults. */
 features?:Readonly<Record<FeatureKey,boolean>>;
 /** Effective feature availability reported by this server for this session. Older servers omit it. */
 availableFeatures?:Readonly<PersonFeatures>;
 toolGrantRevision?:number;
 /** RB3 M3 (0007): stored per-person permission. Absent = false. */
 canPower?:boolean;
 /** RB3 M3 (0008): server flag AND canPower; false in RB3 (the flag is off). Absent = false. */
 powerAvailable?:boolean;
 /** Owner ruling 6 (CONTRACT-canInvite-v2 (a)): true only when `capabilities.invite` is exactly true. Never inferred from Super. */
 invite?:boolean;
};
export type FeatureKey=keyof PersonFeatures;
export const PHONE_FEATURE_KEYS:readonly FeatureKey[]=FEATURE_KEYS;
export const PHONE_DEFAULT_FEATURES:Readonly<PersonFeatures>=Object.freeze({chat:true,projects:true,library:false,memory:false,imagine:false,biovault:false});
/** A key is on only when the reply says exactly `true`; a key that is absent or not a boolean keeps its default. */
export function parseFeatures(raw:unknown):Readonly<Record<FeatureKey,boolean>>{
 const out={...PHONE_DEFAULT_FEATURES};
 if(raw&&typeof raw==='object'&&!Array.isArray(raw))for(const k of PHONE_FEATURE_KEYS){const v=(raw as Record<string,unknown>)[k];if(typeof v==='boolean')out[k]=v;}
 return Object.freeze(out);
}
export const featuresOf=(context:VerifiedContext|null):Readonly<Record<FeatureKey,boolean>>=>context?.features??PHONE_DEFAULT_FEATURES;
export function personalToolAvailable(context:VerifiedContext|null, tool:'library'|'memory'|'biovault'|'imagine'){
 return context?.toolGrantRevision!==undefined && context.availableFeatures?.[tool]===true && featuresOf(context)[tool];
}
export const powerAvailableOf=(context:VerifiedContext|null):boolean=>context?.powerAvailable===true&&context.canPower===true;
export type ContextParse =
 | { ok: true; context: VerifiedContext; ignoredFields: string[] }
 | { ok: false; reason: 'not-an-object' | 'unknown-principal' | 'bad-label' | 'bad-session' | 'bad-replies-flag' };

const SESSION_ID = /^s_[A-Za-z0-9_-]{12}$/;
/** The fields `/context` sends (server/privateListener.ts:71, plus features/canPower from 0007 and powerAvailable from 0008). */
export const CONTEXT_FIELDS = ['principal', 'label', 'displayName', 'sessionId', 'repliesAvailable','management','features','availableFeatures','toolGrantRevision','canPower','powerAvailable'] as const;
/**
 * RB3 delta3 (d), A 00:01: Super is per person and covers all of that person's devices. The phone shows Super ONLY when the
 * server's Super flag in `/context` is exactly true; never from the principal, the device or the management projection.
 * RB3 delta4 (1): the flag is `capabilities.super` on GET /context and GET /context?activity=user (`capabilities: { super: boolean }`),
 * the name agreed with Helper1 for rb3-r3 (pending that landing). Missing or not a boolean counts as false.
 */
export type SuperFlagPath = readonly [string, ...string[]];
export const SUPER_FLAG: SuperFlagPath = Object.freeze(['capabilities', 'super'] as const);
/** True only when every step of `path` is a plain object and the last value is exactly `true`. */
function flagAt(raw: Record<string, unknown>, path: SuperFlagPath): boolean {
 let value: unknown = raw;
 for (const key of path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  value = (value as Record<string, unknown>)[key];
 }
 return value === true;
}

/**
 * Validate the `data` member of a `GET /context` reply. Unknown fields (for example a `role` or a stray
 * top-level `super`) have no server contract, so they are ignored and never grant anything. `capabilities` is read
 * only for `capabilities.super` (exactly true; anything else, an array included, grants nothing).
 * Only field names are reported in `ignoredFields`, never values.
 */
export function parseContext(data: unknown, superFlag: string | SuperFlagPath = SUPER_FLAG): ContextParse {
 const path: SuperFlagPath = typeof superFlag === 'string' ? [superFlag] : superFlag;
 if (!data || typeof data !== 'object' || Array.isArray(data)) return { ok: false, reason: 'not-an-object' };
 const raw = data as Record<string, unknown>;
 if (!isRegisteredPrincipal(raw.principal)) return { ok: false, reason: 'unknown-principal' };
 if (typeof raw.label !== 'string' || raw.label.length < 1 || raw.label.length > 200) return { ok: false, reason: 'bad-label' };
 if (typeof raw.sessionId !== 'string' || !SESSION_ID.test(raw.sessionId)) return { ok: false, reason: 'bad-session' };
 if (typeof raw.repliesAvailable !== 'boolean') return { ok: false, reason: 'bad-replies-flag' };
 // Owner ruling 6: the Invite flag sits next to the Super flag (`capabilities.invite`; `invite` when re-parsing a verified context).
 const invitePath: SuperFlagPath = [...path.slice(0, -1), 'invite'] as unknown as SuperFlagPath;
 const ignoredFields = Object.keys(raw).filter(key => !(CONTEXT_FIELDS as readonly string[]).includes(key)&&key!==path[0]&&key!==invitePath[0]).sort();
 const available=raw.availableFeatures as Partial<PersonFeatures>|undefined;
 const availableFeatures=available&&typeof available==='object'&&!Array.isArray(available)&&FEATURE_KEYS.every(k=>typeof available[k]==='boolean')
  ?Object.freeze(Object.fromEntries(FEATURE_KEYS.map(k=>[k,available[k]])) as PersonFeatures):undefined;
 const isSuper = flagAt(raw, path), management = isSuper ? parseManagementContext(raw.management) : null, invite = flagAt(raw, invitePath);
 return { ok: true, context: { principal: raw.principal, label: raw.label,...(typeof raw.displayName==='string'&&raw.displayName.trim().length>0&&raw.displayName.length<=200?{displayName:raw.displayName}:{}), sessionId: raw.sessionId, repliesAvailable: raw.repliesAvailable,...(isSuper?{super:true}:{}),...(invite?{invite:true}:{}),...(management?{management}:{}),
  features: parseFeatures(raw.features), ...(typeof raw.toolGrantRevision==='number'&&Number.isSafeInteger(raw.toolGrantRevision)&&raw.toolGrantRevision>=0?{toolGrantRevision:raw.toolGrantRevision}:{}), ...(availableFeatures?{availableFeatures}:{}), canPower: raw.canPower === true, powerAvailable: raw.powerAvailable === true && raw.canPower === true }, ignoredFields };
}

/** The same remote-only policy enforced by Identity; absolute expiry is explicitly interim. */
export const SERVER_SESSION_POLICY = Object.freeze({ idleMinutes: PERSONAL_SESSION_POLICY.idleMs/60_000, absoluteHours: PERSONAL_SESSION_POLICY.absoluteMs/3_600_000 });
export const SESSION_POLICY_COPY = `Personal sessions end after ${SERVER_SESSION_POLICY.idleMinutes} minutes without activity. The interim absolute limit is ${SERVER_SESSION_POLICY.absoluteHours} hours after sign-in.`;

export type CapabilityStatus = 'available' | 'unavailable';
export type CapabilityId = 'chat-replies' | 'saved-conversations' | 'projects' | 'library' | 'memory' | 'biovault' | 'imagine' | 'management' | 'power';
export type CapabilityEntry = {
 id: CapabilityId;
 group: 'features' | 'admin';
 label: string;
 status: CapabilityStatus;
 statusText: string;
 detail: string;
 /** Where the status comes from (a verified reply field or a source fact). Shown in 05-ACCESS.md, not in the UI. */
 source: string;
};

const STATUS_TEXT: Record<CapabilityStatus, string> = {
 available: 'On',
 unavailable: 'Off for now',
};

/**
 * Capability list for a verified session. `null` (not signed in / unverified) yields an empty list:
 * no feature is shown before the server confirms the session. Only switched-on features with a phone screen are listed
 * (Chat → Chat replies + Saved conversations, Projects → Projects). Library, Memory, Imagine and BioVault
 * require their effective availability, stored grant and current tool-grant revision. Users & Access requires
 * the verified management projection. Power controls also require powerAvailable to be true.
 */
export function deriveCapabilities(context: VerifiedContext | null): CapabilityEntry[] {
 if (!context) return [];
 const entry = (id: CapabilityId, group: CapabilityEntry['group'], label: string, status: CapabilityStatus, detail: string, source: string): CapabilityEntry =>
  ({ id, group, label, status, statusText: STATUS_TEXT[status], detail, source });
 const f = featuresOf(context);
 return [
  ...(f.chat ? [
   entry('chat-replies', 'features', 'Chat replies', context.repliesAvailable ? 'available' : 'unavailable',
    context.repliesAvailable ? 'Replies use the local model on this Mac.' : 'Replies are switched off on this Mac for now. Your chats and Projects are still here.',
    '/context repliesAvailable (server/privateListener.ts:71) and features.chat (0007)'),
   entry('saved-conversations', 'features', 'Saved conversations', 'available', 'Read and save your own conversations.', 'features.chat; GET /conversations?access=user, POST /conversations/save'),
  ] : []),
  ...(f.projects ? [entry('projects', 'features', 'Projects', 'available', 'Create and rename your Projects.', 'features.projects; GET /projects, POST /projects/create, PATCH /projects/:id')] : []),
  ...(personalToolAvailable(context,'library') ? [entry('library', 'features', 'Library', 'available', 'Upload and download your own files.', 'verified /context availableFeatures.library and features.library')] : []),
  ...(personalToolAvailable(context,'memory') ? [entry('memory', 'features', 'Memory', 'available', 'Write and organize your own notes.', 'verified /context availableFeatures.memory and features.memory')] : []),
  ...(personalToolAvailable(context,'imagine') ? [entry('imagine', 'features', 'Imagine', 'available', 'Open your own images.', 'verified /context availableFeatures.imagine and features.imagine')] : []),
  ...(personalToolAvailable(context,'biovault') ? [entry('biovault', 'features', 'BioVault', 'available', 'Keep your own height and weight measurements.', 'verified /context availableFeatures.biovault and features.biovault')] : []),
  ...(context.super === true && context.management ? [entry('management', 'admin', 'Users & Access', 'available', context.invite === true ? 'Invite people and manage their access. Private content is not included.' : 'Manage people’s access. Private content is not included.', 'verified /context management projection')] : []),
  ...(powerAvailableOf(context) ? [entry('power', 'admin', 'Restart zeroOS and Safety Shutdown', 'available', 'Restart zeroOS or use Safety Shutdown on this Mac.', '/context powerAvailable (0008) = REMOTE_POWER_ROUTES AND canPower')] : []),
 ];
}

/** Actions a caller might try directly. Each maps to the capability that would have to be available. */
export type DirectAction =
 | 'chat.send' | 'conversations.save' | 'projects.write'
 | 'library.upload' | 'memory.read' | 'vision.attach' | 'image.generate' | 'dictation.start'
 | 'voice.start' | 'health.upload'
 | 'management.people' | 'management.requests' | 'management.grant-super'
 | 'power.restart' | 'power.shutdown';
/** `null` = never a phone action (no capability can allow it). */
const ACTION_CAPABILITY: Record<DirectAction, CapabilityId | null> = {
 'chat.send': 'chat-replies', 'conversations.save': 'saved-conversations', 'projects.write': 'projects',
 'library.upload': 'library', 'memory.read': 'memory', 'vision.attach': null, 'image.generate': null, 'dictation.start': null,
 'voice.start': null, 'health.upload': null,
 'management.people': 'management', 'management.requests': 'management', 'management.grant-super': null,
 'power.restart': 'power', 'power.shutdown': 'power',
};
export type ActionDecision = { allowed: true } | { allowed: false; status: Exclude<CapabilityStatus, 'available'> | 'not-offered' | 'signed-out'; message: string };

/** Decide a direct action from the capability list alone. Unknown or absent capability = not allowed. */
export function decideAction(action: DirectAction, capabilities: readonly CapabilityEntry[]): ActionDecision {
 if (capabilities.length === 0) return { allowed: false, status: 'signed-out', message: 'Sign in to continue.' };
 const id = Object.hasOwn(ACTION_CAPABILITY, action) ? ACTION_CAPABILITY[action] : null;
 const entry = id ? capabilities.find(c => c.id === id) : undefined;
 if (!entry) return { allowed: false, status: 'not-offered', message: 'This action is not offered here.' };
 if (entry.status === 'available') return { allowed: true };
 return { allowed: false, status: entry.status, message: entry.detail };
}

/**
 * Run `perform` only when the action is available. Otherwise `perform` is never called (no request is made)
 * and the unavailable decision is returned for display.
 */
export async function guardAction<T>(action: DirectAction, capabilities: readonly CapabilityEntry[], perform: () => Promise<T>): Promise<{ ran: true; value: T } | { ran: false; decision: Exclude<ActionDecision, { allowed: true }> }> {
 const decision = decideAction(action, capabilities);
 if (!decision.allowed) return { ran: false, decision };
 return { ran: true, value: await perform() };
}

/**
 * Future, independently available power status (contract §5). Type only: no endpoint, helper or second account
 * exists at aab9c7ff. A future implementation must be backed by a real authorized backend/helper.
 */
export type PowerObservation = {
 state: 'running' | 'stopping' | 'stopped' | 'recovery-required';
 /** true only when the reply came from an authorized, verified status source. */
 authoritative: boolean;
};
export interface PowerStatusSource {
 read(signal?: AbortSignal): Promise<PowerObservation>;
}

const GROUP_TITLE: Record<CapabilityEntry['group'], string> = {
 features: 'On for you',
 admin: 'This Mac',
};

/**
 * Render the capability panel into `root` (replacing its children). Every row is something this person can use
 * (Chat replies can show "Off for now" when the Mac has replies switched off). The panel has no controls and no
 * listeners: Restart zeroOS and Safety Shutdown are separate controls in personal/ui/phoneShell.ts, shown only with powerAvailable.
 */
export function renderCapabilities(doc: ViewDocument, root: ViewElement, capabilities: readonly CapabilityEntry[]): void {
 const make = (tag: string, className: string, text?: string) => { const node = doc.createElement(tag); node.className = className; if (text !== undefined) node.textContent = text; return node; };
 root.setAttribute('data-capabilities', capabilities.length ? 'verified' : 'none');
 if (!capabilities.length) { root.replaceChildren(); root.hidden = true; return; }
 root.hidden = false;
 const sections: ViewElement[] = [];
 for (const group of ['features', 'admin'] as const) {
  const rows = capabilities.filter(c => c.group === group);
  if (!rows.length) continue;
  const section = make('section', 'capability-group'), heading = make('h3', 'capability-group-title', GROUP_TITLE[group]), list = make('ul', 'capability-list');
  section.setAttribute('data-group', group);
  for (const c of rows) {
   const item = make('li', 'capability capability-' + c.status), name = make('strong', 'capability-name', c.label), state = make('span', 'capability-status', c.statusText), detail = make('p', 'capability-detail', c.detail);
   item.setAttribute('data-capability', c.id);item.setAttribute('data-status', c.status);
   item.append(name, state, detail);
   list.append(item);
  }
  section.append(heading, list);sections.push(section);
 }
 root.replaceChildren(...sections);
}
