import { qualificationConfigurationDirectory } from './qualification.js';
import fs from "node:fs/promises";
import sync, {constants, type BigIntStats} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { sanitizeAuditMessage } from "./auditMessage.js";

export type SessionMarkerState = "running" | "clean";

export type SessionMarker = {
  schemaVersion: 1;
  state: SessionMarkerState;
  sessionId: string;
  updatedAt: string;
  startedAt?: string;
  cleanShutdownAt?: string;
  pid?: number;
  note?: string;
};

export type PreviousSessionStatus =
  | { kind: "first_run"; requiresRecovery: false; message: string }
  | { kind: "clean"; requiresRecovery: false; marker: SessionMarker; message: string }
  | { kind: "dirty"; requiresRecovery: true; marker: SessionMarker; message: string }
  | { kind: "invalid"; requiresRecovery: true; message: string };

// Read-only staged qualification imports owning parsers without selecting live
// Identity. Resolve guarded paths only when this owner actually accesses them.
function statePaths() {
  const directory = qualificationConfigurationDirectory();
  return { directory, session: path.join(directory, "last-session.json"), recovery: path.join(directory, "recovery.log") };
}

let currentSessionId = "";
let currentStartedAt = "";

/** RB3 #1: the dirty marker is this very process's own session (for example the OFF management
 * session taken before Start), not an abnormal previous session. Any other dirty marker is foreign. */
export function ownsCurrentMarker(previous: PreviousSessionStatus): boolean {
  return previous.kind === "dirty" && currentSessionId !== "" && previous.marker.sessionId === currentSessionId && previous.marker.pid === process.pid;
}

/** Current-process dirty ownership only; never treats a previous-session marker as approved recovery. */
export function hasUnsealedCurrentSession(): boolean { return currentSessionId !== ""; }

// Serialize marker identity changes and atomic promotions, including concurrent
// OFF requests. Supervisor drains ordinary ownership before any clean seal.
let markerChain: Promise<unknown> = Promise.resolve();
function serializeMarker<T>(operation: () => Promise<T>): Promise<T> {
  const next = markerChain.then(operation, operation);
  markerChain = next.then(() => undefined, () => undefined);
  return next;
}
export function markSessionRunning(note?: string): Promise<SessionMarker> {
  return serializeMarker(() => markSessionRunningOwned(note));
}
/** Supervisor-controlled pre-publication dirty boundary for recovery controls,
 * which deliberately do not take an ordinary OFF lease. Parent durability must
 * precede Coding IO, so an OFF sync failure cannot inherit a clean seal. */
export function markRecoveryPublicationRunning():Promise<SessionMarker> {
 return serializeMarker(async()=>{
  const paths=statePaths();
  const previous=await inspectPreviousSession();
  if(previous.kind==='invalid')throw new Error('Lifecycle recovery requires valid marker evidence before publication.');
  // Explicit incident recovery may write while a prior session still requires
  // full recovery. Preserve that evidence; do not acquire ordinary seal authority.
  const marker=previous.kind==='dirty'&&!currentSessionId
   ? previous.marker
   : await markSessionRunningOwned('Mac admin recovery publication admitted; full integrity validation is required.');
  const file=await fs.open(paths.session,'r');try{await file.sync();}finally{await file.close();}
  const directory=await fs.open(paths.directory,'r');try{await directory.sync();}finally{await directory.close();}return marker;
 });
}
/** Bind a failed runtime preflight to the exact workspace and predecessor. Start itself
 * never opens a session here. Only the subsequent ordinary Stop may acquire it. */
export async function preparePreflightStop() {
  if (currentSessionId) return undefined;
  const { readConfig } = await import('./config.js');
  const { rootIdentity } = await import('./lifecycleStoreIO.js');
  const root = (await readConfig()).dataRoot;
  const identity = await rootIdentity(root);
  const owner = statePaths();
  const directory = await rootIdentity(owner.directory);
  function stamp(stat: BigIntStats) {
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 64n * 1024n) throw Error('Lifecycle marker custody changed.');
    return `${stat.dev}/${stat.ino}/${stat.ctimeNs}/${stat.size}`;
  }
  async function snapshot() {
    const handle = await fs.open(owner.session, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
    if (!handle) return null;
    try {
      const stat = await handle.stat({bigint: true});
      const identity = stamp(stat);
      const bytes = Buffer.alloc(Number(stat.size));
      let offset = 0;
      while (offset < bytes.length) {
        const {bytesRead} = await handle.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw Error('Lifecycle marker changed during inspection.');
        offset += bytesRead;
      }
      if (stamp(await handle.stat({bigint: true})) !== identity || stamp(await fs.lstat(owner.session, {bigint: true})) !== identity) {
        throw Error('Lifecycle marker changed during inspection.');
      }
      const marker: unknown = JSON.parse(bytes.toString('utf8'));
      if (!isMarker(marker)) throw Error('Previous session requires recovery.');
      return {identity, marker};
    } finally { await handle.close(); }
  }
  const observed = await snapshot();
  if (observed && observed.marker.state !== 'clean') throw Error('Previous session requires recovery.');
  async function checkRoot() {
    if ((await readConfig()).dataRoot !== root || statePaths().session !== owner.session ||
        JSON.stringify(await rootIdentity(root)) !== JSON.stringify(identity) ||
        JSON.stringify(await rootIdentity(owner.directory)) !== JSON.stringify(directory)) {
      throw Error('Workspace changed after runtime preflight.');
    }
  }
  // Launcher locks exclude other cooperative writers. Keep the final custody check
  // and rename in one JS turn so a queued local operation cannot interleave them.
  function beforeRename(expectedMarker: string | undefined) {
    for (const [location, expected] of [[root, identity], [owner.directory, directory]] as const) {
      const stat = sync.lstatSync(location);
      if (!stat.isDirectory() || stat.dev !== expected.dev || stat.ino !== expected.ino || sync.realpathSync(location) !== expected.path) {
        throw Error('Workspace changed after runtime preflight.');
      }
    }
    const entry = sync.lstatSync(owner.session, {bigint: true, throwIfNoEntry: false});
    if ((entry && stamp(entry)) !== expectedMarker) throw Error('Preflight shutdown marker changed.');
  }
  async function checkPredecessor() {
    await checkRoot();
    if (currentSessionId || (await snapshot())?.identity !== observed?.identity) throw Error('Lifecycle marker changed after runtime preflight.');
  }
  let acquired: string | undefined;
  let acquiredFile: string | undefined;
  async function checkOwnership() {
    await checkRoot();
    if (!acquired || acquired !== currentSessionId) throw Error('Preflight shutdown lost its session.');
    const now = await snapshot();
    if (!now || now.identity !== acquiredFile || now.marker.state !== 'running' || now.marker.pid !== process.pid || now.marker.sessionId !== acquired) {
      throw Error('Preflight shutdown marker changed.');
    }
  }
  return {
    acquire: () => serializeMarker(async () => {
      if (acquired) return checkOwnership();
      await checkPredecessor();
      const marker = await markSessionRunningOwned('Stopping after runtime preflight failed.', checkPredecessor, () => beforeRename(observed?.identity));
      acquired = marker.sessionId;
      const now = await snapshot();
      if (JSON.stringify(now?.marker) !== JSON.stringify(marker)) throw Error('Preflight shutdown marker changed.');
      acquiredFile = now?.identity;
    }),
    seal: () => serializeMarker(() => markCleanShutdownOwned(undefined, {root, check: checkOwnership, beforeRename: () => beforeRename(acquiredFile)})),
  };
}

export function markCleanShutdown(note?: string): Promise<SessionMarker> {
  return serializeMarker(() => markCleanShutdownOwned(note));
}
/** Supervisor-only prospective configuration settlement. The selected reader must
 * still be current when prepared. This never authorizes an ordinary retired read. */
export async function prepareConfigurationShutdownSeal() {
 const root=(await (await import('./config.js')).readConfig()).dataRoot;
 const {rootIdentity}=await import('./lifecycleStoreIO.js');
 const identity=await rootIdentity(root),session=currentSessionId,paths=statePaths();
 assertCurrentMarker(await inspectPreviousSession());
 const bytes=await fs.readFile(paths.session,'utf8'),stat=await fs.lstat(paths.session);
 if(!stat.isFile()||stat.isSymbolicLink()||stat.nlink!==1)throw Error('Lifecycle marker custody changed.');
 let used=false;
 return (published:()=>void):Promise<SessionMarker>=>{
  if(used)return Promise.reject(Error('Configuration settlement already consumed.'));used=true;
  const custody=async()=>{
   if(currentSessionId!==session||statePaths().session!==paths.session||JSON.stringify(await rootIdentity(root))!==JSON.stringify(identity))throw Error('Configuration settlement root or session changed.');
   const now=await fs.lstat(paths.session);
   if(!now.isFile()||now.isSymbolicLink()||now.nlink!==1||now.dev!==stat.dev||now.ino!==stat.ino||await fs.readFile(paths.session,'utf8')!==bytes)throw Error('Configuration settlement marker changed.');
   assertCurrentMarker(await inspectPreviousSession());
  };
  const check=async()=>{published();await custody();await assertNoPendingExpiryForSeal(root);await custody();published();};
  return serializeMarker(()=>markCleanShutdownOwned('Supervisor settled OFF management across prospective configuration publication',{root,check}));
 };
}

export function markRecoveryValidated(note: string): Promise<SessionMarker> {
  return serializeMarker(() => markRecoveryValidatedOwned(note));
}

function isMarker(value: unknown): value is SessionMarker {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return (
    item.schemaVersion === 1 &&
    (item.state === "running" || item.state === "clean") &&
    typeof item.sessionId === "string" &&
    item.sessionId.length > 0 &&
    typeof item.updatedAt === "string" &&
    item.updatedAt.length > 0
  );
}

async function writeAtomic(marker: SessionMarker, beforeCommit?:()=>Promise<void>, beforeRename?: () => void): Promise<void> {
  const paths=statePaths();
  await fs.mkdir(paths.directory, { recursive: true, mode: 0o700 });
  const temp = `${paths.session}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
  const payload = `${JSON.stringify(marker, null, 2)}\n`;

  const handle = await fs.open(temp, "wx", 0o600);
  // SSE #7: every failure before or at the rename removes this call's own temporary (wx: it is ours).
  try {
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }

    // Validate the exact bytes before promotion.
    const parsed = JSON.parse(await fs.readFile(temp, "utf8")) as unknown;
    if (!isMarker(parsed)) throw new Error("Lifecycle marker validation failed before commit.");

    if(beforeCommit)await beforeCommit();
    if (beforeRename) {
      beforeRename();
      sync.renameSync(temp, paths.session);
    } else await fs.rename(temp, paths.session);
  } catch (error) { await fs.unlink(temp).catch(() => undefined); throw error; }
  // SSE #4: the dirty-session boundary is durable only once its directory entry is.
  const directory = await fs.open(paths.directory, "r");
  try { await directory.sync(); } finally { await directory.close(); }
}

// S4 gate (trust rule S4-4): this process's first marker read. Ordinary marker writes (OFF sessions included)
// read the marker first, so this precedes them; the Recovery seal follows Recovery's own read, and Recovery drops
// the integrity cache's trust anyway.
let firstObserved: PreviousSessionStatus | undefined;
export function firstObservedPreviousSession(): PreviousSessionStatus | undefined { return firstObserved; }

export async function inspectPreviousSession(): Promise<PreviousSessionStatus> {
  const status = await readPreviousSession();
  firstObserved ??= status;
  return status;
}

async function readPreviousSession(): Promise<PreviousSessionStatus> {
  const paths=statePaths();
  try {
    const raw = await fs.readFile(paths.session, "utf8");
    const parsed = JSON.parse(raw) as unknown;

    if (!isMarker(parsed)) {
      return {
        kind: "invalid",
        requiresRecovery: true,
        message: "The previous-session marker is malformed.",
      };
    }

    if (parsed.state === "clean") {
      return {
        kind: "clean",
        requiresRecovery: false,
        marker: parsed,
        message: `Previous shutdown was clean · ${parsed.cleanShutdownAt ?? parsed.updatedAt}`,
      };
    }

    return {
      kind: "dirty",
      requiresRecovery: true,
      marker: parsed,
      message: `Previous zeroOS session did not record a clean shutdown · session ${parsed.sessionId}`,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return {
        kind: "first_run",
        requiresRecovery: false,
        message: "No previous-session marker exists yet · treating this as the first integrity-tracked start",
      };
    }

    if (error instanceof SyntaxError) {
      return {
        kind: "invalid",
        requiresRecovery: true,
        message: "The previous-session marker cannot be parsed.",
      };
    }

    throw error;
  }
}

async function markSessionRunningOwned(note = "zeroOS startup passed state-integrity gate", beforeCommit?: () => Promise<void>, beforeRename?: () => void): Promise<SessionMarker> {
  const previous = await inspectPreviousSession();
  if (currentSessionId) {
    assertCurrentMarker(previous);
  } else if (previous.requiresRecovery) {
    throw new Error('Lifecycle recovery required before ordinary session ownership.');
  }
  const sessionId = randomUUID();
  const startedAt = new Date().toISOString();

  const marker: SessionMarker = {
    schemaVersion: 1,
    state: "running",
    sessionId,
    updatedAt: startedAt,
    startedAt,
    pid: process.pid,
    note,
  };

  await writeAtomic(marker, beforeCommit, beforeRename);
  currentSessionId = sessionId;
  currentStartedAt = startedAt;
  return marker;
}

function assertCurrentMarker(previous: PreviousSessionStatus): void {
  if (!currentSessionId || previous.kind !== 'dirty' || previous.marker.sessionId !== currentSessionId) {
    throw new Error('Lifecycle marker ownership changed or is unavailable; recovery required.');
  }
}

async function markCleanShutdownOwned(note = "Supervisor completed GATE → DRAIN → RELEASE → SEAL", settlement?:{root:string;check():Promise<void>;beforeRename?:()=>void}): Promise<SessionMarker> {
  await settlement?.check();
  await assertNoPendingExpiryForSeal(settlement?.root);
  await settlement?.check();
  assertCurrentMarker(await inspectPreviousSession());
  const now = new Date().toISOString();
  const marker: SessionMarker = {
    schemaVersion: 1,
    state: "clean",
    sessionId: currentSessionId,
    updatedAt: now,
    startedAt: currentStartedAt || undefined,
    cleanShutdownAt: now,
    pid: process.pid,
    note,
  };

  await writeAtomic(marker, settlement?.check, settlement?.beforeRename);
  currentSessionId = "";
  currentStartedAt = "";
  return marker;
}

async function markRecoveryValidatedOwned(note: string): Promise<SessionMarker> {
  await assertNoPendingExpiryForSeal();
  const now = new Date().toISOString();
  const marker: SessionMarker = {
    schemaVersion: 1,
    state: "clean",
    sessionId: randomUUID(),
    updatedAt: now,
    cleanShutdownAt: now,
    pid: process.pid,
    note: `Recovery validation: ${note}`,
  };

  await writeAtomic(marker);
  currentSessionId = "";
  currentStartedAt = "";
  return marker;
}


export function createRecoveryLogAppender(resolveStateDir: () => string) {
  return async (message: string): Promise<void> => {
    const stateDir = resolveStateDir();
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    const line = `${new Date().toISOString()} ${sanitizeAuditMessage(message).replace(/\s+/g, " ").trim()}\n`;
    await fs.appendFile(path.join(stateDir, "recovery.log"), line, { encoding: "utf8", mode: 0o600 });
  };
}

export const appendRecoveryLog = createRecoveryLogAppender(() => qualificationConfigurationDirectory());

export function recoveryLogPath(): string {
  return statePaths().recovery;
}

/** In-memory Supervisor session identity; reading it never loads owner state. */
export function activeSessionIdentity(): string { return currentSessionId; }

export function sessionMarkerPath(): string {
  return statePaths().session;
}

/** The marker writer independently refuses to seal an incomplete expiry. Existing
 * pre-V4 marker semantics stay unchanged; startup never resumes deletion. */
async function assertNoPendingExpiryForSeal(selectedRoot?:string) {
 const root=selectedRoot??(await (await import('./config.js')).readConfig()).dataRoot;
 const bytes=await (await import('./lifecycleStoreIO.js')).read(root,'coding/store.json');
 if(bytes===null)return;
 const value=JSON.parse(bytes);
 const store=(await import('./codingAgent.js')).parseCodingStore(value);
 if((store.schemaVersion===4||store.schemaVersion===5)){(await import('./codingWorkspaceExpiryForms.js')).assertNoThreadExpiry(store);if(store.schemaVersion===5){if((await import('./codingAgent.js')).workspaceRecoveryOwnerFailed())throw new Error('OWNER_REOPEN_REQUIRED');(await import('./codingCallerForms.js')).assertCallerQuiescent(store.caller,store as import('./codingWorkspaceForms.js').WorkspaceFields);await (await import('./codingCallerFoundation.js')).validateCallerFoundation(root,true);await (await import('./codingDjobRecovery.js')).validateDjobRecoveryBindings(root,store as import('./codingAgent.js').CodingStore & import('./codingWorkspaceForms.js').WorkspaceFields,true,true);}}
}
