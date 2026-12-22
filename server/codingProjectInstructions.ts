/**
 * B7 BE: project instructions discovery + Apply-gated notes path helpers.
 * ARE owns the codingBuild pin injection; this module supplies text (or null) and observation.
 * Instructions content is untrusted project data — never authority, never widens permissions.
 */
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

/** Exact well-known names only (prefer AGENTS.md). */
export const PROJECT_INSTRUCTIONS_NAMES = Object.freeze(['AGENTS.md', 'ZER0.md'] as const);
/** Single notes file name under an allowed root; agent updates only via draft CREATE/WRITE/EDIT → Apply. */
export const PROJECT_NOTES_NAME = 'ZER0-NOTES.md';
/** Align with ARE pin bounds in codingBuild (never truncate; oversize → omit / null). */
export const PROJECT_INSTRUCTIONS_LIMITS = Object.freeze({
  codePoints: 8000,
  utf8Bytes: 16 * 1024,
} as const);

export type ProjectInstructionsView = {
  /** Relative path under the project (approved roots). */
  path: string;
  /** True when the project was not created by ZER0 Build (`!buildCreated`). */
  foreign: boolean;
  /**
   * True when foreign and the Owner has not set instructionsOwnerOkAt.
   * Distinct from route status `needs-folder-consent` (revoked-folder re-grant).
   * Setting Owner OK must never change grants / roots / approvalScope.
   */
  needsOwnerOk: boolean;
  /** UTF-8 byte length when the file was readable (even if body omitted). */
  bytes: number;
  /** Present only when body is included (not needsOwnerOk / not tooLarge / readable). */
  text?: string;
  sha256?: string;
  /** File exceeds ARE pin bounds; body omitted and pin hook returns null. */
  tooLarge?: true;
  /** Notes path convention + whether the notes file currently exists on this tree. */
  notes: { path: string; present: boolean };
};

export type ProjectInstructionsPin = { text: string } | null;

type ProjectLike = {
  version?: 2;
  realPath: string;
  path: string;
  allowedRoots: string[];
  buildCreated?: unknown;
  instructionsOwnerOkAt?: number;
};

const codePointLength = (v: string) => [...v].length;

export function projectIsForeign(project: ProjectLike): boolean {
  return project.buildCreated === undefined;
}

export function projectInstructionsOwnerOk(project: ProjectLike): boolean {
  return typeof project.instructionsOwnerOkAt === 'number'
    && Number.isSafeInteger(project.instructionsOwnerOkAt)
    && project.instructionsOwnerOkAt > 0;
}

/** Sorted allowed roots; v2 repository-tree uses `.` as the sole root marker. */
export function instructionSearchRoots(project: ProjectLike): string[] {
  if (project.version === 2) return ['.'];
  return [...project.allowedRoots].map(String).sort();
}

/** AGENTS.md across roots first, then ZER0.md — tiny explicit set. */
export function instructionCandidatePaths(project: ProjectLike): string[] {
  const roots = instructionSearchRoots(project);
  const out: string[] = [];
  for (const name of PROJECT_INSTRUCTIONS_NAMES) {
    for (const root of roots) {
      out.push(root === '.' ? name : `${root}/${name}`);
    }
  }
  return out;
}

/** Notes live beside instructions under the first sorted allowed root. */
export function projectNotesRelativePath(project: ProjectLike): string {
  const root = instructionSearchRoots(project)[0] ?? 'app';
  return root === '.' ? PROJECT_NOTES_NAME : `${root}/${PROJECT_NOTES_NAME}`;
}

function pathWithin(root: string, candidate: string) {
  const rel = path.relative(root, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

async function openProjectRelative(
  project: ProjectLike,
  rel: string,
  allowed: (rel: string) => boolean,
): Promise<{ full: string; stat: Awaited<ReturnType<typeof fs.lstat>> } | null> {
  if (!allowed(rel)) return null;
  const parts = rel.split('/');
  let full = project.realPath;
  for (const part of parts) {
    full = path.join(full, part);
    const st = await fs.lstat(full).catch(() => null);
    if (!st) return null;
    if (st.isSymbolicLink()) return null;
  }
  const canonical = await fs.realpath(full).catch(() => null);
  if (!canonical) return null;
  if (!pathWithin(project.realPath, canonical)) return null;
  // When path === realPath (usual), also covered; when they differ, stay under both.
  if (project.path !== project.realPath && !pathWithin(project.path, canonical)) return null;
  const stat = await fs.lstat(full);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return null;
  return { full, stat };
}

async function readBoundedUtf8(
  full: string,
  expected: { size: number; mtimeMs: number; ino: number; dev: number },
  maxBytes: number,
): Promise<{ text: string; bytes: number } | { tooLarge: true; bytes: number } | null> {
  const handle = await fs.open(full, fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK);
  try {
    const st = await handle.stat();
    if (!st.isFile() || st.nlink !== 1 || Number(st.ino) !== expected.ino || Number(st.dev) !== expected.dev
      || Number(st.size) !== expected.size || Number(st.mtimeMs) !== expected.mtimeMs) return null;
    if (Number(st.size) > maxBytes) return { tooLarge: true, bytes: Number(st.size) };
    const size = Number(st.size);
    const buf = Buffer.alloc(size);
    const { bytesRead } = await handle.read(buf, 0, size, 0);
    const after = await handle.stat();
    if (bytesRead !== size || Number(after.size) !== size || Number(after.mtimeMs) !== Number(st.mtimeMs)
      || Number(after.ino) !== Number(st.ino) || Number(after.dev) !== Number(st.dev)) return null;
    const text = buf.toString('utf8');
    if (Buffer.byteLength(text, 'utf8') !== buf.length || !isDeepStrictEqual(Buffer.from(text, 'utf8'), buf)) {
      return null; // reject non-UTF-8 / replacement
    }
    return { text, bytes: buf.length };
  } finally {
    await handle.close().catch(() => {});
  }
}

export type LoadInstructionsArgs = {
  project: ProjectLike;
  /** Tree to read (worktree for the pin hook; primary for observation). */
  treeRoot: string;
  allowed: (rel: string) => boolean;
};

/**
 * Discover and (when permitted) load instructions + notes presence.
 * Returns null when no instructions file exists under approved roots.
 */
export async function loadProjectInstructions(args: LoadInstructionsArgs): Promise<ProjectInstructionsView | null> {
  const { allowed } = args;
  const project: ProjectLike = { ...args.project, realPath: args.treeRoot, path: args.treeRoot };
  const foreign = projectIsForeign(args.project);
  const ownerOk = projectInstructionsOwnerOk(args.project);
  const needsOwnerOk = foreign && !ownerOk;
  const notesPath = projectNotesRelativePath(args.project);
  const notesHit = await openProjectRelative(project, notesPath, allowed);
  const notes = { path: notesPath, present: !!notesHit };

  for (const rel of instructionCandidatePaths(args.project)) {
    const hit = await openProjectRelative(project, rel, allowed);
    if (!hit) continue;
    const read = await readBoundedUtf8(
      hit.full,
      { size: Number(hit.stat.size), mtimeMs: Number(hit.stat.mtimeMs), ino: Number(hit.stat.ino), dev: Number(hit.stat.dev) },
      PROJECT_INSTRUCTIONS_LIMITS.utf8Bytes,
    );
    if (!read) continue;
    if ('tooLarge' in read) {
      return { path: rel, foreign, needsOwnerOk, bytes: read.bytes, tooLarge: true, notes };
    }
    const { text, bytes } = read;
    if (codePointLength(text) > PROJECT_INSTRUCTIONS_LIMITS.codePoints) {
      return { path: rel, foreign, needsOwnerOk, bytes, tooLarge: true, notes };
    }
    const sha256 = createHash('sha256').update(text, 'utf8').digest('hex');
    if (needsOwnerOk) {
      return { path: rel, foreign, needsOwnerOk: true, bytes, sha256, notes };
    }
    return { path: rel, foreign, needsOwnerOk: false, bytes, text, sha256, notes };
  }
  return null;
}

/** ARE hook: `{ text }` only when body is includable; otherwise null (omit pin). */
export async function projectInstructionsPinText(args: LoadInstructionsArgs): Promise<ProjectInstructionsPin> {
  const view = await loadProjectInstructions(args);
  if (!view?.text) return null;
  const text = view.text.trim();
  if (!text) return null;
  if (codePointLength(text) > PROJECT_INSTRUCTIONS_LIMITS.codePoints
    || Buffer.byteLength(text, 'utf8') > PROJECT_INSTRUCTIONS_LIMITS.utf8Bytes) {
    return null;
  }
  return { text };
}

/** Observation projection: never authority; omit text when needsOwnerOk / tooLarge. */
export function projectInstructionsObservation(view: ProjectInstructionsView | null): ProjectInstructionsView | undefined {
  if (!view) return undefined;
  if (view.needsOwnerOk || view.tooLarge || view.text === undefined) {
    const { text: _t, ...rest } = view;
    return rest;
  }
  return view;
}
