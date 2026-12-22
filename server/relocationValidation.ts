import { validateCallerAgentSessions } from './agentSessions.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { referenceRoot, resolveKnowledgeReferences } from './knowledgeReferences.js';
import { assertBioVaultImportsSettled } from './biovaultImports.js';

export type CopyEntry = { type: 'directory' } | { type: 'file'; bytes: number; sha256: string };
export type CopyManifest = Record<string, CopyEntry>;
export type InventoryOptions = { ignoreRootEntries?: readonly string[] };

/** Bounded reads; reject links/special objects rather than following or omitting them. */
export async function fileDigest(file: string) {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile()) throw new Error('Relocation requires regular files.');
    const hash = createHash('sha256');
    const buffer = Buffer.alloc(1024 * 1024);
    let bytes = 0;
    for (;;) {
      const read = await handle.read(buffer, 0, buffer.length, null);
      if (!read.bytesRead) break;
      hash.update(buffer.subarray(0, read.bytesRead)); bytes += read.bytesRead;
    }
    const after = await handle.stat();
    if (before.size !== bytes || after.size !== before.size || after.mtimeMs !== before.mtimeMs || after.ctimeMs !== before.ctimeMs) {
      throw new Error('File changed while relocation was reading it.');
    }
    return { type: 'file' as const, bytes, sha256: hash.digest('hex') };
  } finally { await handle.close(); }
}

export async function inventory(root: string, options: InventoryOptions = {}): Promise<CopyManifest> {
  const entries: CopyManifest = Object.create(null) as CopyManifest;
  const ignored = new Set(options.ignoreRootEntries ?? []);
  async function walk(relative: string) {
    const file = path.join(root, relative), stat = await fs.lstat(file);
    if (stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile())) throw new Error(`Unsupported relocation object: ${relative || '.'}. Links and special objects require separate preparation.`);
    if (stat.isFile()) entries[relative] = await fileDigest(file);
    else {
      if (relative) entries[relative] = { type: 'directory' };
      for (const name of (await fs.readdir(file)).sort()) {
        if (!relative && ignored.has(name)) continue;
        await walk(path.join(relative, name));
      }
    }
  }
  await walk(''); return entries;
}

export function compareCopies(expected: CopyManifest, actual: CopyManifest, convertedIndex?: string) {
  const keys = Object.keys(expected).sort();
  if (JSON.stringify(keys) !== JSON.stringify(Object.keys(actual).sort())) throw new Error('Recursive copy coverage differs.');
  for (const key of keys) {
    if (key === 'knowledge/index.json' && convertedIndex) {
      const item = actual[key];
      if (item.type !== 'file' || item.sha256 !== convertedIndex) throw new Error('Knowledge conversion differs from the declared transformation.');
    } else if (JSON.stringify(expected[key]) !== JSON.stringify(actual[key])) throw new Error(`Copied object differs: ${key}.`);
  }
}

/** Independently limit conversion to the two managed path fields and root stamp;
 * preserve all other raw fields, including provenance and extension metadata. */
export async function verifyKnowledgeConversion(before: string, after: string, from: string, to: string) {
  const original = object(JSON.parse(before));
  if (!Array.isArray(original.sources)) throw new Error('Knowledge sources missing.');
  const recorded = Object.hasOwn(original, 'referenceRoot') ? referenceRoot(original.referenceRoot) : from;
  const sources = await Promise.all(original.sources.map(async (value: unknown) => {
    const raw = object(value);
    const mapped = await resolveKnowledgeReferences({ id: raw.id as string, sourceType: raw.sourceType === undefined ? 'imported' : raw.sourceType as 'imported' | 'project', originalPath: raw.originalPath as string, extractedPath: raw.extractedPath as string }, to, recorded);
    return { ...raw, originalPath: mapped.originalPath, extractedPath: mapped.extractedPath };
  }));
  if (!isDeepStrictEqual(JSON.parse(after), { ...original, referenceRoot: to, sources })) throw new Error('Knowledge conversion changed undeclared metadata.');
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a stored record.');
  return value as Record<string, unknown>;
}

const CONTINUITY_COMPONENTS = {
  conversationArchive: '../conversations/',
  memoryStore: '../memory/memories.json',
  knowledgeIndex: '../knowledge/index.json',
  codingTasks: '../coding/store.json',
  permissions: '../permissions/store.json',
  deployment: '../deployment/store.json',
  chronicle: 'chronicle.json',
  modelLedger: 'model-ledger.json',
  evolution: 'evolution.json',
  provenance: 'embedded in durable memory records',
} as const;

function validDate(value: unknown) {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

function validateContinuity(name: string, value: unknown) {
  const stored = object(value);
  if (name === 'manifest.json') {
    if (stored.schemaVersion !== 1 || typeof stored.updatedAt !== 'number' || !Number.isFinite(stored.updatedAt)) throw new Error('Invalid Continuity manifest.');
    const components = object(stored.components);
    for (const [key, expected] of Object.entries(CONTINUITY_COMPONENTS)) if (components[key] !== expected) throw new Error('Invalid Continuity manifest.');
    return;
  }
  if (!['chronicle.json', 'model-ledger.json', 'evolution.json'].includes(name)) return;
  if (stored.schemaVersion !== 1 || typeof stored.savedAt !== 'number' || !Number.isFinite(stored.savedAt) || !Array.isArray(stored.entries)) throw new Error('Invalid Continuity entry collection.');
  for (const value of stored.entries) {
    const entry = object(value);
    if (typeof entry.id !== 'string' || !entry.id) throw new Error('Invalid Continuity entry.');
    if (name === 'chronicle.json' && (!validDate(entry.at) || !['system', 'project', 'personal'].includes(String(entry.scope)) || typeof entry.title !== 'string' || typeof entry.detail !== 'string')) throw new Error('Invalid Continuity Chronicle entry.');
    if (name === 'model-ledger.json' && (typeof entry.role !== 'string' || typeof entry.model !== 'string' || typeof entry.runtime !== 'string' || !['development', 'production'].includes(String(entry.environment)) || !validDate(entry.firstSeenAt) || !validDate(entry.lastSeenAt))) throw new Error('Invalid Continuity model-ledger entry.');
    if (name === 'evolution.json' && (!validDate(entry.at) || typeof entry.version !== 'string' || typeof entry.title !== 'string' || typeof entry.detail !== 'string')) throw new Error('Invalid Continuity Evolution entry.');
  }
}

/** Missing optional stores stay absent; existing stores are parsed without calling
 * their ensure/list/migration paths. Reference targets are always required. */
export async function validateDestination(root: string, entries: CopyManifest) {
  await validateCallerAgentSessions(root);
  const json = async (name: string) => JSON.parse(await fs.readFile(path.join(root, name), 'utf8')) as unknown;
  const requireFile = (name: string) => {
    if (entries[name]?.type !== 'file') throw new Error(`Required file is unavailable: ${name}.`);
  };
  const reference = (base: string, name: unknown) => {
    if (typeof name !== 'string' || !name || name.includes('\\') || name.includes('\0') || path.isAbsolute(name) || name.split('/').some(p => !p || p === '.' || p === '..')) throw new Error('Invalid managed relocation reference.');
    const file = path.join(base, name); requireFile(file); return file;
  };
  const checkHash = (file: string, hash: string, bytes?: number) => {
    const item = entries[file];
    if (item?.type !== 'file' || item.sha256 !== hash || (bytes !== undefined && item.bytes !== bytes)) throw new Error(`Referenced bytes failed validation: ${file}.`);
  };
  requireFile('.zeroos-root'); requireFile('.zeroos-root.json');
  const marker = entries['.zeroos-root'];
  if (marker.type !== 'file' || marker.bytes !== 0) throw new Error('Invalid root marker contents.');
  const meta = object(await json('.zeroos-root.json'));
  if (meta.product !== 'zeroOS' || meta.layoutVersion !== 1 || typeof meta.createdAt !== 'string' || !Number.isFinite(Date.parse(meta.createdAt))) throw new Error('Invalid root metadata.');
  const { parseStoredWorkspace,readConversationWorkspaceAt,validateCodingOriginalsAt } = await import('./conversations.js');
  await validateCodingOriginalsAt(root);
  const assetIds = new Set<string>();
  for (const access of ['user', 'advanced', 'admin'] as const) {
    const file = `conversations/${access}.json`;
    if (entries[file]) {
      requireFile(file);
      const primary=parseStoredWorkspace(access,await json(file));
      if(primary.schemaVersion===8){requireFile(`conversations/coding-${access}.json`);requireFile(`conversations/legacy-${access}.json`);checkHash(`conversations/legacy-${access}.json`,primary.codingLegacySha256!);requireFile('projects/coding-index.json');requireFile('projects/legacy-index.json');}
      const workspace=(await readConversationWorkspaceAt(root,access))!;
      for (const conversation of workspace.conversations) for (const message of conversation.messages) if (message.assetId) assetIds.add(message.assetId);
    }
  }
  if (entries['memory/memories.json']) {
    requireFile('memory/memories.json');
    const raw = object(await json('memory/memories.json'));
    if (raw.schemaVersion !== 1 || !Array.isArray(raw.memories)) throw new Error('Invalid Memory envelope; empty-default conversion is not relocation.');
    (await import('./memory.js')).parseMemoryStore(raw);
  }
  if (entries['projects/index.json']) { requireFile('projects/index.json'); (await import('./projects.js')).parseProjectsStore(await json('projects/index.json')); }
  if (entries['assets/index.json']) {
    requireFile('assets/index.json');
    const { parseAssetsStore, historicalAssetIds } = await import('./assets.js');
    const store = parseAssetsStore(await json('assets/index.json') as Parameters<typeof parseAssetsStore>[0]);
    for (const asset of store.assets) checkHash(reference('assets', asset.filename), asset.sha256);
    for (const id of assetIds) if (!store.assets.some(asset => asset.id === id) && !historicalAssetIds(store).includes(id)) throw new Error('Conversation references a missing generated asset.');
  } else if (Object.keys(entries).some(p => p.startsWith('assets/generated/') && entries[p].type === 'file')) throw new Error('Generated files require their asset index.');
  else if (assetIds.size) throw new Error('Conversation assets require their asset index.');
  const vaultPresent = Boolean(entries['biovault/vault.json']);
  const vault = vaultPresent ? (await import('./biovault.js')).parseBioVaultStore(await json('biovault/vault.json')) : undefined;
  if (vault) {
    requireFile('biovault/vault.json');
    for (const doc of vault.documents) checkHash(reference('biovault', doc.id), doc.hash, doc.bytes);
  }
  await assertBioVaultImportsSettled(path.join(root, 'biovault'), vault?.documents ?? [], vaultPresent);
  if (entries['knowledge/index.json']) {
    requireFile('knowledge/index.json');
    const store = await (await import('./knowledge.js')).validateKnowledgeAtRoot(root);
    for (const source of store.sources) if (source.sourceType === 'imported') checkHash(path.relative(root, source.originalPath), source.sha256, source.sizeBytes);
  } else if (Object.keys(entries).some(p => p.startsWith('knowledge/sources/') && entries[p].type === 'file')) throw new Error('Knowledge source files require their index.');
  if (entries['permissions/store.json']) { requireFile('permissions/store.json'); (await import('./permissions.js')).parsePermissionStore(await json('permissions/store.json')); }
  if (entries['deployment/store.json']) { requireFile('deployment/store.json'); (await import('./deploymentGate.js')).parseDeploymentStore(await json('deployment/store.json')); }
  if (entries['coding/store.json']) { requireFile('coding/store.json'); (await import('./codingAgent.js')).parseCodingStore(await json('coding/store.json')); await (await import('./codingWorkspace.js')).validateWorkspaceArtifacts(root); await (await import('./codingCallerFoundation.js')).validateCallerFoundation(root,true); }
  // Derived Recall indexes are optional before first use, but existing JSON must
  // remain readable. They are copied unchanged; no embedding process is started.
  for (const file of Object.keys(entries)) {
    if (/^conversations\/recall-index-(user|advanced|admin)\.json$/.test(file) && file.endsWith('.json')) {
      requireFile(file); (await import('./conversationRecall.js')).parseRecallIndex(await json(file));
    }
    if (/^conversations\/semantic-index-(user|advanced|admin)\.json$/.test(file)) {
      requireFile(file);
      // Semantic vectors are derived data. Incompatible/legacy indexes remain
      // byte-preserved during relocation and are rebuilt from Conversations.
      try { (await import('./semanticRecall.js')).parseSemanticIndex(await json(file)); }
      catch { /* Canonical Conversation validation above remains authoritative. */ }
    }
    if (file.startsWith('continuity/') && file.endsWith('.json')) validateContinuity(path.basename(file), await json(file));
  }
  // Health import stores are read as a coherent set, without status()'s mkdir,
  // absent-file defaults or ECG filtering. Archives and ECG bytes remain exact.
  const health = ['biovault/series/meta.json', 'biovault/series/daily.json', 'biovault/series/workouts.json'];
  if (entries['biovault/health-current.json']) {
    // The selected generation supersedes legacy series, including after a root move.
    await (await import('./appleHealth.js')).validateAppleHealthAtRoot(root);
  } else if (health.some(file => entries[file])) {
    health.forEach(requireFile);
    const info = object(await json(health[0]));
    if (typeof info.id !== 'string' || typeof info.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(info.sha256) || !Array.isArray(info.ecgFiles) || !Array.isArray(info.sources) || !Number.isFinite(info.recordCount)) throw new Error('Invalid Health import metadata.');
    for (const name of health.slice(1)) {
      const rows = await json(name);
      if (!Array.isArray(rows) || rows.some(row => !row || typeof row !== 'object' || Array.isArray(row))) throw new Error('Invalid Health series.');
      for (const value of rows) {
        const row = object(value);
        if (name.endsWith('daily.json')) {
          if (typeof row.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !Array.isArray(row.sources) || row.sources.some(source => typeof source !== 'string')) throw new Error('Invalid Health daily record.');
          for (const [field, metric] of Object.entries(row)) if (!['date', 'sources', 'extras'].includes(field) && (typeof metric !== 'number' || !Number.isFinite(metric))) throw new Error('Invalid Health daily metric.');
          if (row.extras !== undefined) for (const metric of Object.values(object(row.extras))) {
            const extra = object(metric);
            if (typeof extra.unit !== 'string' || ['sum', 'count', 'min', 'max', 'avg'].some(key => typeof extra[key] !== 'number' || !Number.isFinite(extra[key]))) throw new Error('Invalid Health extra metric.');
          }
        } else if (typeof row.start !== 'string' || !Number.isFinite(Date.parse(row.start)) || typeof row.durationMin !== 'number' || !Number.isFinite(row.durationMin) || !['strength', 'cycling', 'swimming', 'other'].includes(String(row.activity)) || typeof row.source !== 'string') throw new Error('Invalid Health workout.');
      }
    }
    for (const value of info.ecgFiles) {
      const file = object(value);
      if (typeof file.sha256 !== 'string' || typeof file.bytes !== 'number') throw new Error('Invalid ECG metadata.');
      checkHash(reference('biovault/files/ecg', file.name), file.sha256, file.bytes);
    }
    const archiveMeta = reference('biovault/imports', `${info.id}/meta.json`);
    object(await json(archiveMeta));
    checkHash(reference(`biovault/imports/${info.id}`, info.fileName), info.sha256);
  }
}
