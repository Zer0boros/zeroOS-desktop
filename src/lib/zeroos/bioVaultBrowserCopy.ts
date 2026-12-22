// REVIEW2 L5: browser copies of BioVault data are removed once the Supervisor
// holds them, and at sign-out. A copy that still holds anything the Supervisor
// read-back does not cover is retained, never deleted.
export const BIOVAULT_BROWSER_KEY = "zeroos-biovault-v012";
export const BIOVAULT_LEGACY_KEY = "zeroos-biovault-legacy-v012";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;
export type SupervisorReadBack = {
  body: { heightCm: number | null; weightKg: number | null };
  documents: { id: string; title: string; originalName: string }[];
  measurements: { id: string }[];
};
export type CopyOutcome = "absent" | "removed" | "retained";

let lastReadBack: SupervisorReadBack | null = null;

function state(raw: string | null): Record<string, unknown> | null | undefined {
  if (raw === null) return undefined;
  try {
    const payload = JSON.parse(raw);
    return payload && typeof payload === "object" && payload.state && typeof payload.state === "object" ? payload.state : null;
  } catch { return null; }
}

// REVIEW2 R1: when in doubt, keep. A copy is covered only when every value in it is positively held elsewhere:
// Supervisor-owned data by id in the Supervisor read-back, browser-only entries by an identical entry in the
// current browser copy. Apple Health data, unknown fields and malformed entries are never covered by default.
const KNOWN_FIELDS = new Set(["body", "files", "appleImport", "measurements", "medications", "notes", "labs"]);
const BODY_FIELDS = new Set(["heightCm", "weightKg", "heightUnit"]);
type Entry = Record<string, unknown> & { id: string };

/** The entries of one array field, or null when the field holds anything that is not a well-formed entry. */
function entries(value: unknown): Entry[] | null {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  const out: Entry[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const id = (item as Record<string, unknown>).id;
    if (typeof id !== "string" || id.length === 0) return null;
    out.push(item as Entry);
  }
  return out;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function bodyCovered(body: unknown, readBack: SupervisorReadBack | null) {
  if (body == null) return true;
  if (typeof body !== "object" || Array.isArray(body)) return false;
  const b = body as Record<string, unknown>;
  if (!Object.keys(b).every((field) => BODY_FIELDS.has(field))) return false;
  return (["heightCm", "weightKg"] as const).every((field) => b[field] == null || (readBack !== null && typeof b[field] === "number" && b[field] === readBack.body[field]));
}

/** True only when every piece of data in a browser copy is positively held elsewhere. */
function covered(s: Record<string, unknown>, readBack: SupervisorReadBack | null, current: Record<string, unknown> | null | undefined) {
  if (!Object.keys(s).every((field) => KNOWN_FIELDS.has(field) || s[field] == null)) return false;
  if (s.appleImport != null) return false; // an Apple Health import summary has no Supervisor read-back to prove it
  if (!bodyCovered(s.body, readBack)) return false;
  const supervisorIds = new Set(readBack ? readBack.measurements.map((item) => item.id) : []);
  const documentIds = new Set(readBack ? readBack.documents.map((document) => document.id) : []);
  const files = entries(s.files);
  if (files === null || !files.every((file) => documentIds.has(file.id))) return false; // files match by id only
  const measurements = entries(s.measurements);
  if (measurements === null) return false;
  const currentMeasurements = (current && entries(current.measurements)) || [];
  for (const item of measurements) {
    if (supervisorIds.has(item.id)) continue; // held by the Supervisor, Apple Health or manual, by id
    if (item.source === "apple_health") return false; // Apple Health data only the Supervisor can vouch for
    if (!currentMeasurements.some((other) => other.id === item.id && same(other, item))) return false;
  }
  for (const field of ["medications", "notes", "labs"] as const) {
    const own = entries(s[field]);
    if (own === null) return false;
    const vouch = (current && entries(current[field])) || [];
    if (!own.every((item) => vouch.some((other) => other.id === item.id && same(other, item)))) return false;
  }
  return true;
}

/** After a successful Supervisor hydrate: drop the legacy copy once the read-back matches it. */
export function retireLegacyBrowserCopy(store: Store, readBack: SupervisorReadBack): CopyOutcome {
  lastReadBack = readBack;
  const legacy = state(store.getItem(BIOVAULT_LEGACY_KEY));
  if (legacy === undefined) return "absent";
  if (legacy === null || !covered(legacy, readBack, state(store.getItem(BIOVAULT_BROWSER_KEY)))) return "retained";
  store.removeItem(BIOVAULT_LEGACY_KEY);
  return "removed";
}

/** At a confirmed sign-out: remove both browser copies unless one holds data only this browser has. */
export function clearBioVaultBrowserCopies(store: Store): { current: CopyOutcome; legacy: CopyOutcome } {
  const current = state(store.getItem(BIOVAULT_BROWSER_KEY));
  const legacy = state(store.getItem(BIOVAULT_LEGACY_KEY));
  const outcome = (key: string, s: Record<string, unknown> | null | undefined, other: Record<string, unknown> | null | undefined): CopyOutcome => {
    if (s === undefined) return "absent";
    if (s === null || !covered(s, lastReadBack, other)) return "retained";
    store.removeItem(key);
    return "removed";
  };
  // The legacy copy is judged first, while the current copy can still vouch for its entries.
  const legacyOutcome = outcome(BIOVAULT_LEGACY_KEY, legacy, current);
  return { legacy: legacyOutcome, current: outcome(BIOVAULT_BROWSER_KEY, current, null) };
}

/** Sign-out entry point: the page's own origin storage, so callers never touch browser storage themselves. */
export function clearBioVaultBrowserCopiesAtSignOut() {
  return typeof globalThis.localStorage === "undefined" ? null : clearBioVaultBrowserCopies(globalThis.localStorage);
}

/** Test seam only. */
export function resetBioVaultReadBackForTests() { lastReadBack = null; }

const ARCHIVE_EXTRA_PREFIX = `${BIOVAULT_LEGACY_KEY}-extra-`;
/** Exported for tests only. */
export function bioVaultArchiveDigest(text: string) { return digest(text); }
function digest(text: string) { let h = 5381; for (let i = 0; i < text.length; i++) h = ((h * 33) ^ text.charCodeAt(i)) >>> 0; return h.toString(36) + "-" + text.length.toString(36); }

/** Archive a pre-Supervisor payload before its Supervisor-owned fields are dropped. When the legacy key already
 *  holds a different payload, the new one goes to its own extra key, which nothing here ever removes. */
export function archivePreSupervisorPayload(store: Store, raw: string): string {
  const existing = store.getItem(BIOVAULT_LEGACY_KEY);
  if (existing === null) { store.setItem(BIOVAULT_LEGACY_KEY, raw); return BIOVAULT_LEGACY_KEY; }
  if (existing === raw) return BIOVAULT_LEGACY_KEY;
  // REVIEW2 N9: a digest collision never overwrites a different archive; the next free suffix is used.
  const base = ARCHIVE_EXTRA_PREFIX + digest(raw);
  for (let n = 0; n < 1000; n++) {
    const key = n === 0 ? base : `${base}-${n}`;
    const held = store.getItem(key);
    if (held === raw) return key;
    if (held === null) { store.setItem(key, raw); return key; }
  }
  throw new Error("No free BioVault archive key; nothing was overwritten.");
}

/** A pre-Supervisor browser payload: it still carries fields only the Supervisor now owns. */
export function holdsSupervisorOwnedFields(raw: string): boolean {
  const s = state(raw);
  return !!s && ("body" in s || "files" in s || "appleImport" in s || (Array.isArray(s.measurements) && s.measurements.some((item: unknown) => !!item && typeof item === "object" && (item as Record<string, unknown>).source === "apple_health")));
}
