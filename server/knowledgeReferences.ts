import fs from 'node:fs/promises';
import path from 'node:path';

export function referenceRoot(value: unknown): string {
  if (typeof value !== 'string' || !path.isAbsolute(value) || value.includes('\0')
    || value.includes('\\') || value.split('/').some(part => part === '..' || part === '.')) {
    throw new Error('Knowledge reference root/path is invalid.');
  }
  return path.normalize(value);
}
function within(root: string, file: string) {
  const relative = path.relative(root, file);
  return relative !== '' && relative !== '..' && !relative.startsWith('../') && !path.isAbsolute(relative);
}
type Source = { id: string; sourceType: 'imported' | 'project'; originalPath: string; extractedPath: string };

export type KnowledgeReferenceAvailability = 'required' | 'allow-missing';

async function validateMappedReference(
  mapped: string,
  permitted: string,
  availability: KnowledgeReferenceAvailability,
): Promise<string> {
  let candidate = mapped;
  let missing: NodeJS.ErrnoException | undefined;
  while (true) {
    let real: string;
    try {
      real = await fs.realpath(candidate);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      missing ??= error as NodeJS.ErrnoException;
      try {
        if ((await fs.lstat(candidate)).isSymbolicLink()) {
          throw new Error('Knowledge managed reference contains a dangling link.');
        }
      } catch (lstatError) {
        if ((lstatError as NodeJS.ErrnoException).code !== 'ENOENT') throw lstatError;
      }
      const parent = path.dirname(candidate);
      if (parent === candidate) throw missing;
      candidate = parent;
      continue;
    }
    const remainder = path.relative(candidate, mapped);
    const resolved = remainder ? path.resolve(real, remainder) : real;
    if (!within(permitted, resolved)) throw new Error('Knowledge managed reference link escapes its source location.');
    const stat = await fs.stat(real);
    if (!remainder) {
      if (!stat.isFile()) throw new Error('Knowledge managed reference is not a file.');
      return mapped;
    }
    if (!stat.isDirectory()) throw new Error('Knowledge managed reference ancestor is not a directory.');
    if (availability === 'required') throw missing;
    return mapped;
  }
}

/** Absolute compatibility fields are rebased only against a recorded root (or
 * the current root for an unconverted legacy record). Never infer old ownership. */
export async function resolveKnowledgeReferences<T extends Source>(
  source: T,
  current: string,
  recorded: string,
  availability: KnowledgeReferenceAvailability = 'required',
): Promise<T> {
  if (!/^[A-Za-z0-9_-]+$/.test(source.id)) throw new Error('Knowledge managed source identity is invalid.');
  const origin = path.join(referenceRoot(recorded), 'knowledge', 'sources', source.id);
  const root = referenceRoot(current);
  const realRoot = await fs.realpath(root);
  const permitted = path.join(realRoot, 'knowledge', 'sources', source.id);
  const resolve = async (value: unknown) => {
    const file = referenceRoot(value);
    if (!within(origin, file)) throw new Error('Knowledge managed reference is outside its recorded source location.');
    const mapped = path.join(root, 'knowledge', 'sources', source.id, path.relative(origin, file));
    await validateMappedReference(mapped, permitted, availability);
    // Keep the logical path so contained links do not rewrite provenance.
    return mapped;
  };
  return { ...source,
    originalPath: source.sourceType === 'project' ? source.originalPath : await resolve(source.originalPath),
    extractedPath: await resolve(source.extractedPath),
  };
}

/** Validate a canonical managed write target, including each existing ancestor.
 * Missing plain path components are repairable; dangling or escaping links are not. */
export async function validateKnowledgeRepairTarget(current: string, sourceId: string, file: string): Promise<string> {
  if (!/^[A-Za-z0-9_-]+$/.test(sourceId)) throw new Error('Knowledge managed source identity is invalid.');
  const root = referenceRoot(current);
  const managed = path.join(root, 'knowledge', 'sources', sourceId);
  const target = referenceRoot(file);
  if (!within(managed, target)) throw new Error('Knowledge managed reference is outside its source location.');
  const realRoot = await fs.realpath(root);
  await validateMappedReference(target, path.join(realRoot, 'knowledge', 'sources', sourceId), 'allow-missing');
  return target;
}
