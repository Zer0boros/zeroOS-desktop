import {renameSync} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { inspectLegacyBioVault } from './biovaultLegacy.js';
import { readConfig } from './config.js';
import { assertBioVaultImportsSettled, inspectBioVaultImports, createBioVaultImport, stageBioVaultImport, promoteBioVaultImport, publishBioVaultImport, retireBioVaultImport, verifyImportPayload, sameImportDocument, validImportRequestId, syncImportDirectory, custodyError, type ImportIntent } from './biovaultImports.js';
import { selectWeight, type WeightObservation } from '../shared/contracts/weight.js';
import {HealthAdmissionRefusal, HealthSourceError, type HealthAdmissionPermit} from './healthAdmission.js';
import {fileIdentity, readBoundedFile, sameFile} from './healthAdmissionFile.js';

export type Body = { heightCm: number | null; weightKg: number | null };
export type VaultDocument = { id: string; title: string; originalName: string; importedAt: string; source: string; hash: string; bytes: number; importRequestId?: string };
export type ManualBodyMass = { id: string; type: 'weight'; values: { kg: number }; unit: 'kg'; date: string; time?: string; source: 'manual'; origin: 'entered' | 'profile-backfill'; createdAt: number };
export type SaveBodyOptions = { recordMeasurement?: boolean; measurementDate?: string; measurementTime?: string; measurementId?: string; checkAdmission?: () => void };
type Store = { schemaVersion: 1; body: Body; updatedAt: string | null; documents: VaultDocument[]; measurements: ManualBodyMass[]; profileBackfillVersion?: 1; weightObservations?: WeightObservation[]; currentWeight?: WeightObservation | null };
const empty = (): Store => ({ schemaVersion: 1, body: { heightCm: null, weightKg: null }, updatedAt: null, documents: [], measurements: [], profileBackfillVersion: 1 });
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
function quantity(value: unknown, name: string): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > 1000) throw new Error(`Invalid ${name}. Enter a positive number or leave it empty.`);
  return value;
}
function label(value: unknown, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 240 || /[\x00-\x1f]/.test(value)) throw new Error(`Invalid ${name}.`);
  return value.trim();
}
function calendarDate(value: unknown, name: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T12:00:00`))) throw new Error(`Invalid ${name}.`);
  return value;
}
function clockTime(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || !/^\d{2}:\d{2}$/.test(value)) throw new Error(`Invalid ${name}.`);
  const [hours, minutes] = value.split(':').map(Number);
  if (hours > 23 || minutes > 59) throw new Error(`Invalid ${name}.`);
  return value;
}
function measurementId(value: unknown): string {
  if (value === undefined) return `manual_weight_${randomUUID()}`;
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(value)) throw new Error('Invalid measurement ID.');
  return value;
}
function validate(value: Store): Store {
  if (!value || value.schemaVersion !== 1 || !value.body || !Array.isArray(value.documents) || !Array.isArray(value.measurements)) throw new Error('BioVault store is invalid. Restore a verified backup; the file has not been replaced.');
  quantity(value.body.heightCm, 'height'); quantity(value.body.weightKg, 'weight');
  const ids = new Set<string>();
  const requestIds = new Set<string>();
  for (const doc of value.documents) {
    if (!/^[a-f0-9-]{36}$/.test(doc.id) || ids.has(doc.id) || !/^[a-f0-9]{64}$/.test(doc.hash) || !Number.isFinite(Date.parse(doc.importedAt)) || !Number.isInteger(doc.bytes) || doc.bytes <= 0 || doc.bytes > 20 * 1024 * 1024) throw new Error('BioVault document metadata is invalid.');
    label(doc.title, 'title'); label(doc.source, 'source'); label(doc.originalName, 'filename'); ids.add(doc.id);
    if (doc.importRequestId !== undefined) {
      if (!validImportRequestId(doc.importRequestId) || requestIds.has(doc.importRequestId)) throw new Error('Invalid or duplicate document retry identity.');
      requestIds.add(doc.importRequestId);
    }
  }
  for (const measurement of value.measurements) {
    if (typeof measurement.id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(measurement.id) || ids.has(measurement.id) || measurement.type !== 'weight' || measurement.unit !== 'kg' || measurement.source !== 'manual' || !['entered', 'profile-backfill'].includes(measurement.origin) || !/^\d{4}-\d{2}-\d{2}$/.test(measurement.date) || Number.isNaN(Date.parse(`${measurement.date}T12:00:00`)) || !Number.isFinite(measurement.createdAt)) throw new Error('BioVault measurement metadata is invalid.');
    clockTime(measurement.time, 'measurement time');
    quantity(measurement.values?.kg, 'weight');
    ids.add(measurement.id);
  }
  if (value.weightObservations !== undefined) {
    if (!Array.isArray(value.weightObservations)) throw new Error('Weight observations are invalid.');
    const observationIds = new Set<string>();
    for (const observation of value.weightObservations) {
      if (!observation || typeof observation.id !== 'string' || !/^[A-Za-z0-9_-]{1,160}$/.test(observation.id) || observationIds.has(observation.id)
        || !['manual', 'apple_health', 'legacy'].includes(observation.source)
        || !['instant', 'date', 'local-time', 'unknown'].includes(observation.precision)) throw new Error('Weight observation metadata is invalid.');
      if (quantity(observation.kg, 'weight') === null) throw new Error('Weight observation requires a value.');
      if (observation.date !== null) calendarDate(observation.date, 'observation date');
      if (observation.precision !== 'unknown' && observation.date === null) throw new Error('Weight observation requires a date.');
      if (observation.precision === 'instant' && (typeof observation.instant !== 'string' || !/[T ]\d{2}:\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/.test(observation.instant) || !Number.isFinite(Date.parse(observation.instant)))) throw new Error('Weight observation requires an explicit instant.');
      if (observation.precision !== 'instant' && observation.instant !== undefined) throw new Error('Weight observation precision conflicts with its instant.');
      if (observation.precision === 'local-time' && !clockTime(observation.localTime, 'observation time')) throw new Error('Weight observation requires a local time.');
      observationIds.add(observation.id);
    }
    if (value.currentWeight && !value.weightObservations.some(o => JSON.stringify(o) === JSON.stringify(value.currentWeight))) throw new Error('Current weight identity is invalid.');
  }
  return value;
}

/** Read compatibility only; never backfill or write during relocation validation. */
export function parseBioVaultStore(value: unknown) {
  const parsed = value as Partial<Store>;
  if (!parsed || typeof parsed !== 'object') throw new Error('BioVault store is invalid.');
  return validate({ ...parsed, ...(Object.hasOwn(parsed, 'measurements') ? {} : { measurements: [] }) } as Store);
}

// Root injection is used only by isolated tests. Production resolves the configured data root.
export function createBioVaultService(resolveRoot: () => Promise<string>) {
  let queue: Promise<unknown> = Promise.resolve();
  let importFailure: Error | undefined;
  async function directory() {
    const root = path.join(await resolveRoot(), 'biovault');
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    if ((await fs.lstat(root)).isSymbolicLink()) throw new Error('BioVault directory must not be a symbolic link.');
    return root;
  }
  async function read(root: string): Promise<Store> {
    try {
      for (const directory of [path.dirname(root), root]) {
        const entry = await fs.lstat(directory);
        if (!entry.isDirectory() || entry.isSymbolicLink()) throw custodyError('unsafe canonical parent');
      }
      const file = path.join(root, 'vault.json');
      const info = await fs.lstat(file);
      if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1) throw new Error('BioVault store must be a regular file without links.');
      const parsed = JSON.parse(await fs.readFile(file, 'utf8')) as Partial<Store> & { measurements?: unknown };
      // Older vaults predate durable manual measurements; migrate only the absent field.
      const store = parseBioVaultStore(parsed);
      return store;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty();
      throw error;
    }
  }
  async function atomic(file: string, bytes: string | Buffer, checkAdmission?: () => void) {
    checkAdmission?.();
    const temporary = `${file}.${randomUUID()}.tmp`;
    const handle = await fs.open(temporary, 'wx', 0o600);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    if (checkAdmission) {
      try { checkAdmission(); renameSync(temporary, file); }
      catch (error) { await fs.unlink(temporary).catch(() => undefined); throw error; }
    } else await fs.rename(temporary, file);
    const dir = await fs.open(path.dirname(file), 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  }
  function serial<T>(action: () => Promise<T>): Promise<T> {
    const result = queue.then(action); queue = result.catch(() => undefined); return result;
  }
  async function present(root: string) {
    try { await fs.lstat(path.join(root, 'vault.json')); return true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
  }
  async function settled(root: string, store: Store) {
    if (importFailure) throw custodyError(importFailure.message);
    await assertBioVaultImportsSettled(root, store.documents, await present(root));
  }
  async function finishImport(root: string, intent: ImportIntent) {
    await promoteBioVaultImport(root, intent);
    const store = await read(root);
    if (intent.canonicalExisted && !await present(root)) throw custodyError('previous canonical vault is missing');
    const existing = store.documents.find(doc => doc.id === intent.document.id);
    if (existing && !sameImportDocument(existing, intent.document)) throw custodyError('conflicting canonical document');
    if (!existing) store.documents.push(intent.document);
    // Re-publish even an already-visible record to acknowledge durability after an ambiguous sync error.
    try { await publishBioVaultImport(root, intent, JSON.stringify(validate(store), null, 2)); }
    catch (error) {
      // A rename may already have published. Observe authority, but never infer disposal from the exception.
      await read(root);
      throw error;
    }
    const canonical = await read(root);
    if (!sameImportDocument(canonical.documents.find(doc => doc.id === intent.document.id)!, intent.document)) throw custodyError('publication did not retain the exact document');
    await verifyImportPayload(path.join(root, intent.document.id), intent.document);
    const pending = (await inspectBioVaultImports(root, canonical.documents, true)).find(item => item.id === intent.transactionId);
    if (!pending) throw custodyError('import ownership disappeared before retirement');
    await retireBioVaultImport(root, { ...pending, intent });
    return canonical;
  }
  function view(store: Store) {
    // Until a new observation establishes R15 authority, retain the legacy
    // Body value without promoting historical rows or guessing its date.
    const currentWeight: WeightObservation | null = store.currentWeight === undefined
      ? store.body.weightKg === null ? null : {id:'legacy-profile',kg:store.body.weightKg,date:null,precision:'unknown',source:'legacy'}
      : store.currentWeight;
    const body = {...store.body, weightKg:currentWeight?.kg ?? null};
    const {heightCm,weightKg} = body;
    return {...store,body,currentWeight,bmi:heightCm && weightKg ? weightKg / ((heightCm / 100) ** 2) : null,bmiUnit:'kg/m²'};
  }
  function observations(store: Store): WeightObservation[] {
    if (store.weightObservations) return store.weightObservations;
    const known: WeightObservation[] = store.measurements.map(m => ({
      id: m.id, kg: m.values.kg, date: m.origin === 'profile-backfill' ? null : m.date,
      precision: m.origin === 'profile-backfill' ? 'unknown' : m.time ? 'local-time' : 'date',
      ...(m.time && m.origin !== 'profile-backfill' ? {localTime:m.time} : {}), source: 'manual',
    }));
    if (store.body.weightKg !== null) known.push({id:'legacy-profile',kg:store.body.weightKg,date:null,precision:'unknown',source:'legacy'});
    return known;
  }
  function record(store: Store, observation: WeightObservation) {
    store.weightObservations = observations(store);
    const existing = store.weightObservations.find(o => o.id === observation.id);
    if (existing && JSON.stringify(existing) !== JSON.stringify(observation)) throw new Error('Observation ID already exists with different data.');
    if (!existing) store.weightObservations.push(observation);
    store.currentWeight = selectWeight(store.weightObservations) ?? null;
    store.body.weightKg = store.currentWeight?.kg ?? null;
  }
  return {
    legacyInventory() { return serial(async () => inspectLegacyBioVault(await resolveRoot())); },
    async status() { await queue; return view(await read(await directory())); },
    async preflightAnswer(permit: HealthAdmissionPermit) {
      await queue;
      permit.check();
      const root = await directory();
      const file = path.join(root, 'vault.json');
      let identity: ReturnType<typeof fileIdentity> | undefined;
      try { identity = fileIdentity(await fs.lstat(file)); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new HealthSourceError(); }
      const sourceBytes = identity?.size ?? 0;
      if (sourceBytes > permit.policy.vaultBytes) throw new HealthAdmissionRefusal('source');
      permit.account('source', sourceBytes);
      let observedDigest: string | undefined;
      const confirm = async () => {
        permit.check();
        if (!identity) {
          try { await fs.lstat(file); throw new HealthAdmissionRefusal('source_changed'); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error; }
        }
        let current: ReturnType<typeof fileIdentity>;
        try { current = fileIdentity(await fs.lstat(file)); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof HealthSourceError) throw new HealthAdmissionRefusal('source_changed'); throw error; }
        if (!sameFile(current, identity)) throw new HealthAdmissionRefusal('source_changed');
        if (observedDigest) {
          let raw: Awaited<ReturnType<typeof readBoundedFile>>;
          try { raw = await readBoundedFile(file, permit.policy.vaultBytes, identity, () => permit.check()); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT' || error instanceof HealthSourceError) throw new HealthAdmissionRefusal('source_changed'); throw error; }
          if (raw.sha256 !== observedDigest) throw new HealthAdmissionRefusal('source_changed');
        }
      };
      return {
        sourceBytes,
        sourceFiles: {'vault.json': sourceBytes},
        async materialize() {
          permit.check();
          if (!identity) { await confirm(); return {data: view(empty()), identity: 'empty', sourceBytes}; }
          let raw: Awaited<ReturnType<typeof readBoundedFile>>;
          try { raw = await readBoundedFile(file, permit.policy.vaultBytes, identity, () => permit.check()); }
          catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new HealthAdmissionRefusal('source_changed'); throw error; }
          permit.account('materialization', raw.bytes.length);
          let store: Store;
          try { store = parseBioVaultStore(JSON.parse(raw.bytes.toString('utf8'))); }
          catch { throw new HealthSourceError('BioVault store is invalid.'); }
          observedDigest = raw.sha256;
          return {data: view(store), identity: raw.sha256, sourceBytes};
        },
        confirm,
      };
    },
    saveBody(input: Record<string, unknown>, options: SaveBodyOptions = {}) {
      return serial(async () => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid body profile.');
        if (Object.keys(input).some(key => !['heightCm', 'weightKg'].includes(key))) throw new Error('Only height and weight belong in the body profile.');
        const root = await directory(), store = await read(root);
        await settled(root, store);
        store.weightObservations = observations(store);
        const previousWeight = view(store).body.weightKg;
        store.body.weightKg = previousWeight;
        if (options.recordMeasurement === false && 'weightKg' in input && input.weightKg !== previousWeight) throw new Error('Weight changes require a recorded observation.');
        for (const key of ['heightCm', 'weightKg'] as const) if (key in input) store.body[key] = quantity(input[key], key);
        const mutationAt = Date.now();
        const weightChanged = 'weightKg' in input && store.body.weightKg !== previousWeight;
        if ((options.recordMeasurement ?? true) && 'weightKg' in input && store.body.weightKg !== null && (weightChanged || options.recordMeasurement === true)) {
          const date = options.measurementDate === undefined
            ? new Date(mutationAt).toISOString().slice(0, 10)
            : calendarDate(options.measurementDate, 'measurement date');
          const time = clockTime(options.measurementTime, 'measurement time');
          const observedKg = store.body.weightKg;
          const id = measurementId(options.measurementId);
          const existing = store.measurements.find((measurement) => measurement.id === id);
          if (existing) {
            if (existing.date !== date || existing.values.kg !== store.body.weightKg || (existing.time ?? undefined) !== time) throw new Error('Measurement ID already exists with different data.');
            store.body.weightKg = previousWeight;
          } else {
            store.measurements.push({ id, type: 'weight', values: { kg: store.body.weightKg }, unit: 'kg', ...(time ? { time } : {}), date, source: 'manual', origin: 'entered', createdAt: mutationAt });
            record(store, {id,kg:observedKg,date,source:'manual',precision: options.measurementDate === undefined ? 'instant' : time ? 'local-time' : 'date', ...(options.measurementDate === undefined ? {instant:new Date(mutationAt).toISOString()} : time ? {localTime:time} : {})});
          }
        }
        if ('weightKg' in input && input.weightKg === null) store.currentWeight = null;
        store.updatedAt = new Date(mutationAt).toISOString();
        await atomic(path.join(root, 'vault.json'), JSON.stringify(validate(store), null, 2), options.checkAdmission);
        return view(store);
      });
    },
    saveWeight(input: Record<string, unknown>) {
      return serial(async () => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid weight measurement.');
        if (Object.keys(input).some((key) => !['weightKg', 'date', 'time', 'measurementId'].includes(key))) throw new Error('Only weight, date, time, and measurement ID belong in a weight measurement.');
        const weightKg = quantity(input.weightKg, 'weight');
        if (weightKg === null) throw new Error('Weight measurements require a value.');
        const date = calendarDate(input.date, 'measurement date');
        const time = clockTime(input.time, 'measurement time');
        const id = measurementId(input.measurementId);
        const root = await directory(), store = await read(root);
        await settled(root, store);
        store.weightObservations = observations(store);
        const existing = store.measurements.find((measurement) => measurement.id === id);
        if (existing) {
          if (existing.date !== date || existing.values.kg !== weightKg || (existing.time ?? undefined) !== time) throw new Error('Measurement ID already exists with different data.');
          return view(store);
        }
        const mutationAt = Date.now();
        store.measurements.push({ id, type: 'weight', values: { kg: weightKg }, unit: 'kg', ...(time ? { time } : {}), date, source: 'manual', origin: 'entered', createdAt: mutationAt });
        record(store, {id,kg:weightKg,date,source:'manual',precision:time ? 'local-time' : 'date',...(time ? {localTime:time} : {})});
        store.updatedAt = new Date(mutationAt).toISOString();
        await atomic(path.join(root, 'vault.json'), JSON.stringify(validate(store), null, 2));
        return view(store);
      });
    },
    recordAppleWeights(items: WeightObservation[], checkAdmission?: () => void) {
      return serial(async () => {
        const root = await directory(), store = await read(root);
        await settled(root, store);
        for (const item of items) {
          if (item.source !== 'apple_health') throw new Error('Apple Health observation source is invalid.');
          record(store, item);
        }
        await atomic(path.join(root, 'vault.json'), JSON.stringify(validate(store), null, 2), checkAdmission);
        return view(store);
      });
    },
    importDocument(input: Record<string, unknown>) {
      return serial(async () => {
        if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid document.');
        const title = label(input.title, 'title'), originalName = label(input.originalName, 'filename'), source = label(input.source, 'source');
        if (typeof input.base64 !== 'string' || !input.base64 || input.base64.length > 28 * 1024 * 1024 || !/^[A-Za-z0-9+/]*={0,2}$/.test(input.base64) || input.base64.length % 4 !== 0) throw new Error('Invalid document encoding or document exceeds 20 MB.');
        const bytes = Buffer.from(input.base64, 'base64');
        if (bytes.toString('base64') !== input.base64) throw new Error('Invalid document encoding.');
        if (!bytes.length || bytes.length > 20 * 1024 * 1024) throw new Error('Documents must contain 1 byte to 20 MB.');
        if (input.importRequestId !== undefined && !validImportRequestId(input.importRequestId)) throw new Error('Invalid document retry identity.');
        const root = await directory(), store = await read(root);
        const requestId = input.importRequestId as string | undefined;
        const matches = (doc: VaultDocument) => doc.hash === digest(bytes) && doc.bytes === bytes.length && doc.title === title && doc.originalName === originalName && doc.source === source;
        const pending = await inspectBioVaultImports(root, store.documents, await present(root));
        if (pending.length || importFailure) {
          const retry = requestId && pending.find(item => item.intent?.document.importRequestId === requestId);
          if (retry && !matches(retry.intent!.document)) throw custodyError('retry identity conflicts with retained import');
          // Only explicit Supervisor recovery may resume retained custody; retries cannot enqueue another document.
          throw custodyError('pending import requires Supervisor recovery before retry');
        }
        const replay = requestId && store.documents.find(doc => doc.importRequestId === requestId);
        if (replay) {
          if (!matches(replay)) throw new Error('Document retry identity conflicts with the completed import.');
          await verifyImportPayload(path.join(root, replay.id), replay);
          return view(store);
        }
        const doc: VaultDocument = { id: randomUUID(), title, originalName, source, importedAt: new Date().toISOString(), hash: digest(bytes), bytes: bytes.length, ...(requestId ? { importRequestId: requestId } : {}) };
        try {
          const intent = await createBioVaultImport(root, doc, await present(root));
          await stageBioVaultImport(root, intent, bytes);
          return view(await finishImport(root, intent));
        } catch (error) {
          importFailure = error instanceof Error ? error : new Error('Import persistence failed.');
          throw error;
        }
      });
    },
    recoverImports() {
      return serial(async () => {
        const root = path.join(await resolveRoot(), 'biovault');
        try {
          const store = await read(root);
          const pending = await inspectBioVaultImports(root, store.documents, await present(root));
          for (const item of pending) {
            if (item.intent) await finishImport(root, item.intent);
            else await retireBioVaultImport(root, item);
          }
          if (await present(root)) await syncImportDirectory(root);
          const importDirectory = path.join(root, '.document-imports');
          try { await fs.lstat(importDirectory); await syncImportDirectory(importDirectory); }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
          importFailure = undefined;
          await assertBioVaultImportsSettled(root, (await read(root)).documents, await present(root));
          return { recovered: pending.length };
        } catch (error) {
          importFailure = error instanceof Error ? error : new Error('Import recovery failed.');
          throw custodyError(importFailure.message);
        }
      });
    },
    async document(id: string) {
      await queue;
      const root = await directory(), store = await read(root), doc = store.documents.find(d => d.id === id);
      if (!doc) throw new Error('Document not found.');
      const file = path.join(root, doc.id);
      if ((await fs.lstat(file)).isSymbolicLink()) throw new Error('Document must not be a symbolic link.');
      const bytes = await fs.readFile(file);
      if (digest(bytes) !== doc.hash || bytes.length !== doc.bytes) throw new Error('Document integrity check failed. Restore its verified backup.');
      return { doc, bytes };
    },
    async flush() {
      await queue;
      const root = path.join(await resolveRoot(), 'biovault');
      await settled(root, await read(root));
    },
  };
}
export const bioVault = createBioVaultService(async () => (await readConfig()).dataRoot);
