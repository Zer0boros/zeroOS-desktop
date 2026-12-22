/**
 * B7 one-time OK sheet for a foreign folder (Screens half).
 *
 * Observation (BE tip 5285be91, client-only types — shared/ is not on this
 * Screens base 58df31b7 and must not be merged in):
 *   BuildTaskView.projectInstructions?.needsOwnerOk === true
 *     (= foreign && !instructionsOwnerOkAt)
 *   plus catalog createdByBuild === false (foreign folder).
 *
 * OK posts POST /coding/projects/instructions-approve {projectId, confirm:true}
 * which sets instructionsOwnerOkAt only — never folder-allow, never widens
 * grants / allowedRoots / approvalScope, no new Apply gate.
 */
import {FOREIGN_FOLDER_OK_COPY as C} from './foreignFolderOkCopy';

export {FOREIGN_FOLDER_OK_COPY} from './foreignFolderOkCopy';

function isRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** Observation shape Screens may read when BE has sealed; absent on older servers. */
export type ProjectInstructionsObservation = {
  path?: string;
  foreign?: boolean;
  needsOwnerOk?: boolean;
  bytes?: number;
  text?: string;
  sha256?: string;
  tooLarge?: true;
  notes?: {path?: string; present?: boolean};
};

/** Receipt of POST /coding/projects/instructions-approve (BE R4: same fields, no renames). */
export type InstructionsOwnerOkReceipt = {
  projectId: string;
  foreign: boolean;
  ownerOk: boolean;
  instructionsOwnerOkAt: number | null;
  allowedRoots: string[];
  approvalScope: string | null;
  grantsUnchanged: boolean;
};

export function projectIdOf(source: unknown): string | null {
  return isRecord(source) && typeof source.id === 'string' && source.id ? source.id : null;
}

/** Project folder path for the sheet (not the instructions file path). */
export function folderPathOf(source: unknown): string | null {
  return isRecord(source) && typeof source.path === 'string' && source.path ? source.path : null;
}

export function readProjectInstructions(source: unknown): ProjectInstructionsObservation | null {
  if (!isRecord(source)) return null;
  const pi = source.projectInstructions;
  return isRecord(pi) ? pi as ProjectInstructionsObservation : null;
}

/** True only for the boolean `true` flag — missing / "true" / 1 never qualify. */
export function projectInstructionsNeedsOwnerOk(source: unknown): boolean {
  return readProjectInstructions(source)?.needsOwnerOk === true;
}

export function createdByBuildIsFalse(source: unknown): boolean {
  return isRecord(source) && source.createdByBuild === false;
}

export function createdByBuildIsTrue(source: unknown): boolean {
  return isRecord(source) && source.createdByBuild === true;
}

/**
 * Resolve the project the sheet should consider.
 * Prefer the selected build project; else a linked codingProjectId from the chat.
 */
export function projectForForeignFolderOk<T extends {id: string}>(
  projects: readonly T[],
  projectId: string | null | undefined,
  codingProjectId?: string | null,
): T | undefined {
  const id = projectId || codingProjectId || null;
  if (!id) return undefined;
  return projects.find(p => p.id === id);
}

export function shouldShowForeignFolderOk(input: {
  project: unknown;
  task?: unknown;
  stampedIds?: readonly string[] | null;
  dismissedIds?: readonly string[] | null;
}): boolean {
  const id = projectIdOf(input.project);
  if (!id) return false;
  // ZER0-created projects keep the existing flow — never this sheet.
  if (createdByBuildIsTrue(input.project)) return false;
  if (!createdByBuildIsFalse(input.project)) return false;
  const pi = readProjectInstructions(input.task) ?? readProjectInstructions(input.project);
  if (!pi || pi.needsOwnerOk !== true) return false;
  if (pi.foreign === false) return false;
  if (input.stampedIds?.includes(id) || input.dismissedIds?.includes(id)) return false;
  return true;
}

export type ForeignFolderOkConfirmResult =
  | {ok: true; notice: string; projectId: string}
  | {ok: false; error: string; projectId: string}
  | {ok: false; skipped: true};

/**
 * Stamp instructions consent only. `stamp` should POST the instructions-approve control
 * (or a test double). It must not call folder-allow or change grants.
 */
export async function confirmForeignFolderOk(input: {
  project: unknown;
  task?: unknown;
  stampedIds?: readonly string[] | null;
  dismissedIds?: readonly string[] | null;
  stamp?: (projectId: string) => Promise<void>;
}): Promise<ForeignFolderOkConfirmResult> {
  if (!shouldShowForeignFolderOk(input)) return {ok: false, skipped: true};
  const projectId = projectIdOf(input.project)!;
  try {
    await input.stamp?.(projectId);
    return {ok: true, notice: C.afterOk, projectId};
  } catch {
    return {ok: false, error: C.error, projectId};
  }
}

export function cancelForeignFolderOk(input: {
  project: unknown;
  task?: unknown;
  stampedIds?: readonly string[] | null;
  dismissedIds?: readonly string[] | null;
}): {cleared: true; projectId: string} | {cleared: false} {
  if (!shouldShowForeignFolderOk(input)) return {cleared: false};
  return {cleared: true, projectId: projectIdOf(input.project)!};
}
