import { randomUUID } from "node:crypto";
import { withAssetReferenceMutation, type AssetReferenceLease } from "./assetReferenceMutation.js";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { IMAGE_PROMPT_MAX_CODE_UNITS, validatedImagePrompt } from "./imagePrompt.js";

export type GeneratedAsset = {
  id: string;
  createdAt: string;
  prompt: string;
  filename: string;
  sha256: string;
  width: number | null;
  height: number | null;
  source: "image-generation";
};

export type AssetDeleteResult = {
  id: string;
  cleanupPending: boolean;
  message?: string;
};

export type PendingAssetCleanup = {
  id: string;
  committedAt: string;
  status: "pending" | "manual-review-required";
  message: string;
};

export type PendingAssetDelete = {
  state?: "deletion_pending";
  source?: "image-generation";
  createdAt?: string;
  id: string;
  filename: string;
  sha256: string;
  committedAt: string;
};

export type HistoricalAsset = Omit<PendingAssetDelete, "state"> & { state: "deleted"; deletedAt: string };
export type AssetStore = { schemaVersion: 1 | 2; assets: GeneratedAsset[]; pendingDeletes?: PendingAssetDelete[]; history?: HistoricalAsset[] };
type Store = AssetStore;

export function historicalAssetIds(store: AssetStore): string[] {
  return [...(store.pendingDeletes ?? []), ...(store.history ?? [])].map(item => item.id);
}

const empty = (): Store => ({ schemaVersion: 1, assets: [], pendingDeletes: [] });
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max || /[\x00-\x1f]/.test(value)) {
    throw new Error(`Invalid asset ${name}.`);
  }
  return value.trim();
}

function assetPrompt(value: unknown): string {
  const prompt = validatedImagePrompt(value);
  if (prompt === null) throw new Error("Invalid asset prompt.");
  return prompt;
}

function persistedAssetPrompt(value: unknown): string {
  const current = validatedImagePrompt(value);
  if (current !== null) return current;
  // Schema v1 predates X06: it rejected C0 controls but allowed DEL/C1.
  // Keep those exact legacy strings readable without admitting them anew.
  if (typeof value === "string"
    && value.length <= IMAGE_PROMPT_MAX_CODE_UNITS
    && Boolean(value.trim())
    && !/[\x00-\x1f]/.test(value)) {
    return value;
  }
  throw new Error("Invalid asset prompt.");
}

function relativeFilename(value: unknown): string {
  const filename = text(value, "filename", 240).replaceAll("\\", "/");
  if (path.posix.isAbsolute(filename) || filename.startsWith("../") || filename.includes("/../") || filename === ".." || !filename.startsWith("generated/")) {
    throw new Error("Asset filename must be inside assets/generated.");
  }
  return path.posix.normalize(filename);
}

function dimension(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 4096) throw new Error("Invalid asset dimensions.");
  return Number(value);
}

function validate(store: Store): Store {
  if (!store || (store.schemaVersion !== 1 && store.schemaVersion !== 2) || !Array.isArray(store.assets)) throw new Error("Asset metadata store is invalid. Restore a verified backup; the file has not been replaced.");
  const ids = new Set<string>();
  const filenames = new Set<string>();
  for (const asset of store.assets) {
    if (!/^asset_img_[a-z0-9]+$/.test(asset.id) || ids.has(asset.id) || !/^[a-f0-9]{64}$/.test(asset.sha256) || !Number.isFinite(Date.parse(asset.createdAt))) throw new Error("Asset metadata is invalid.");
    persistedAssetPrompt(asset.prompt);
    filenames.add(relativeFilename(asset.filename));
    dimension(asset.width);
    dimension(asset.height);
    if (asset.source !== "image-generation") throw new Error("Asset source is invalid.");
    ids.add(asset.id);
  }
  const pendingDeletes = store.pendingDeletes === undefined ? [] : store.pendingDeletes;
  if (!Array.isArray(pendingDeletes)) throw new Error("Asset deletion metadata is invalid.");
  const pendingIds = new Set<string>();
  const pendingFilenames = new Set<string>();
  for (const item of pendingDeletes) {
    const filename = relativeFilename(item.filename);
    if (!/^asset_img_[a-z0-9]+$/.test(item.id)
      || pendingIds.has(item.id)
      || pendingFilenames.has(filename)
      || ids.has(item.id)
      || filenames.has(filename)
      || !/^[a-f0-9]{64}$/.test(item.sha256)
      || !Number.isFinite(Date.parse(item.committedAt))) {
      throw new Error("Asset deletion metadata is invalid.");
    }
    pendingIds.add(item.id);
    pendingFilenames.add(filename);
  }
  const history = store.history ?? [];
  if (!Array.isArray(history) || (store.schemaVersion === 1 && history.length)) throw new Error("Invalid Asset history schema.");
  const allowed = new Set(["id", "filename", "sha256", "committedAt", "state", "source", "createdAt", "deletedAt"]);
  for (const item of [...pendingDeletes, ...history]) {
    if (Object.keys(item).some(key => !allowed.has(key))) throw new Error("Asset history contains unsupported owner data.");
    if (item.source !== undefined && item.source !== "image-generation") throw new Error("Invalid historical Asset source.");
    if (item.createdAt !== undefined && !Number.isFinite(Date.parse(item.createdAt))) throw new Error("Invalid historical Asset creation time.");
  }
  for (const item of pendingDeletes) {
    if (item.state !== undefined && item.state !== "deletion_pending") throw new Error("Invalid pending Asset state.");
  }
  for (const item of history) {
    const filename = relativeFilename(item.filename);
    if (item.state !== "deleted" || !/^asset_img_[a-z0-9]+$/.test(item.id)
      || ids.has(item.id) || pendingIds.has(item.id) || filenames.has(filename) || pendingFilenames.has(filename)
      || !/^[a-f0-9]{64}$/.test(item.sha256) || !Number.isFinite(Date.parse(item.committedAt))
      || !Number.isFinite(Date.parse(item.deletedAt))) throw new Error("Invalid deleted Asset identity.");
    ids.add(item.id); filenames.add(filename);
  }
  return { ...store, pendingDeletes, history };
}

async function atomic(file: string, value: string, check?: () => void): Promise<void> {
  const temp = `${file}.tmp-${process.pid}-${Date.now()}-${randomUUID()}`;
  let promoted = false;
  try {
    const handle = await fs.open(temp, "w", 0o600);
    try {
      await handle.writeFile(value, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    const parsed = JSON.parse(await fs.readFile(temp, "utf8")) as Store;
    validate(parsed);
    check?.();
    await fs.rename(temp, file);
    promoted = true;
  } finally {
    if (!promoted) await fs.rm(temp, { force: true }).catch(() => undefined);
  }
}

export function createAssetsService(resolveRoot: () => Promise<string>) {
  let queue: Promise<void> = Promise.resolve();
  let persistenceFailure: Error | undefined;

  async function directory() {
    const root = path.join(await resolveRoot(), "assets");
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    if ((await fs.lstat(root)).isSymbolicLink()) throw new Error("Assets directory must not be a symbolic link.");
    return root;
  }

  async function read(root: string): Promise<Store> {
    try {
      const store = JSON.parse(await fs.readFile(path.join(root, "index.json"), "utf8")) as Store;
      return validate(store);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty();
      throw error;
    }
  }

  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = queue.then(operation);
    // The internal tail represents ordering and always settles. Callers still
    // receive result's rejection; flush uses the explicit unresolved error.
    queue = result.then(() => undefined, () => undefined);
    return result;
  }

  async function persist(file: string, value: string, check?: () => void): Promise<void> {
    let refused = false;
    try {
      await atomic(file, value, check && (() => {
        try { check(); } catch (error) { refused = true; throw error; }
      }));
      persistenceFailure = undefined;
    } catch (error) {
      if (!refused) persistenceFailure = error instanceof Error ? error : new Error("Asset metadata persistence failed.");
      throw error;
    }
  }

  function assetPath(root: string, filename: string) {
    const resolved = path.resolve(root, filename);
    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) throw new Error("Asset filename escapes the assets directory.");
    return resolved;
  }

  async function verifyParent(root: string, file: string): Promise<void> {
    const canonicalRoot = await fs.realpath(root);
    const expected = path.resolve(canonicalRoot, path.relative(root, path.dirname(file)));
    if (await fs.realpath(path.dirname(file)) !== expected) {
      throw Object.assign(new Error("Asset directory is symbolic or outside its verified location."), { code: "ASSET_PATH_MANUAL_REVIEW" });
    }
  }

  async function verifiedFile(root: string, item: { filename: string; sha256: string }): Promise<{ file: string; bytes: Buffer }> {
    const file = assetPath(root, item.filename);
    await verifyParent(root, file);
    let stat;
    try {
      stat = await fs.lstat(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Asset file is unavailable.");
      throw error;
    }
    if (!stat.isFile()) throw new Error("Asset file is unavailable.");
    const bytes = await fs.readFile(file);
    if (digest(bytes) !== item.sha256) throw new Error("Asset integrity check failed.");
    return { file, bytes };
  }

  const pendingResult = (id: string, reason: string): AssetDeleteResult => ({
    id,
    cleanupPending: true,
    message: `Asset removed from the library; verified file cleanup is pending (${reason}).`,
  });

  async function finishPendingDelete(root: string, store: Store, item: PendingAssetDelete): Promise<AssetDeleteResult> {
    const file = assetPath(root, item.filename);
    try {
      await verifyParent(root, file);
      const stat = await fs.lstat(file);
      if (!stat.isFile()) return pendingResult(item.id, "the retained path is not a regular file");
      const bytes = await fs.readFile(file);
      if (digest(bytes) !== item.sha256) return pendingResult(item.id, "the retained byte does not match its deletion proof");
      try {
        await verifyParent(root, file);
        const final = await fs.lstat(file);
        if (!final.isFile() || final.dev !== stat.dev || final.ino !== stat.ino || final.size !== stat.size || final.mtimeMs !== stat.mtimeMs) {
          return pendingResult(item.id, "the retained file changed during verification; manual review is required");
        }
        await fs.unlink(file);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") return pendingResult(item.id, "the verified byte could not be removed");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return pendingResult(item.id, "the retained byte could not be verified");
    }

    const completed = validate({
      ...store,
      schemaVersion: 2,
      history: [{ ...item, state: "deleted", deletedAt: new Date().toISOString() }, ...(store.history ?? [])],
      pendingDeletes: (store.pendingDeletes ?? []).filter((pending) => pending.id !== item.id),
    });
    try {
      await persist(path.join(root, "index.json"), `${JSON.stringify(completed, null, 2)}\n`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "unknown persistence failure";
      throw new Error(`Asset deletion committed, but cleanup finalization failed: ${detail}`);
    }
    return { id: item.id, cleanupPending: false };
  }

  async function sanitizedPendingCleanup(root: string, item: PendingAssetDelete): Promise<PendingAssetCleanup> {
    const base = { id: item.id, committedAt: item.committedAt };
    const file = assetPath(root, item.filename);
    try {
      await verifyParent(root, file);
      const stat = await fs.lstat(file);
      if (!stat.isFile()) {
        return {
          ...base,
          status: "manual-review-required",
          message: "Cleanup needs manual review because the retained item is not a regular file.",
        };
      }
      const bytes = await fs.readFile(file);
      if (digest(bytes) !== item.sha256) {
        return {
          ...base,
          status: "manual-review-required",
          message: "Cleanup needs manual review because the retained content no longer matches the deletion proof.",
        };
      }
      return {
        ...base,
        status: "pending",
        message: "Verified file cleanup is pending. Retry cleanup to remove it.",
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ASSET_PATH_MANUAL_REVIEW") return {
        ...base, status: "manual-review-required", message: "Cleanup requires manual review of the generated file directory.",
      };
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return {
          ...base,
          status: "pending",
          message: "The asset byte is already absent. Retry cleanup to finalize the durable record.",
        };
      }
      return {
        ...base,
        status: "pending",
        message: "Cleanup could not verify the retained byte yet. Retry when storage is available.",
      };
    }
  }

  return {
    assertGeneratedIdentityAvailable(id: string, inputFilename: string): Promise<void> {
      return withAssetReferenceMutation(() => serial(async () => {
        const filename = relativeFilename(inputFilename);
        const store = await read(path.join(await resolveRoot(), "assets"));
        if ([...store.assets, ...(store.pendingDeletes ?? []), ...(store.history ?? [])]
          .some(item => item.id === id || relativeFilename(item.filename) === filename)) {
          throw new Error("Generated Asset identity or filename is reserved.");
        }
      }));
    },
    snapshot(): Promise<Store> {
      return serial(async () => read(path.join(await resolveRoot(), "assets")));
    },
    list(): Promise<GeneratedAsset[]> {
      return serial(async () => {
        const root = await directory();
        const store = await read(root);
        const present: GeneratedAsset[] = [];
        for (const asset of store.assets) {
          try {
            const stat = await fs.lstat(assetPath(root, asset.filename));
            if (stat.isFile()) present.push(asset);
          } catch {
            // A missing or inaccessible generated file is not a real asset.
          }
        }
        return present.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
      });
    },
    file(id: string) {
      return serial(async () => {
        const root = await directory();
        const store = await read(root);
        const asset = store.assets.find((item) => item.id === id);
        if (!asset) throw new Error("Asset not found.");
        const { bytes } = await verifiedFile(root, asset);
        return { asset, bytes };
      });
    },
    pendingCleanups(): Promise<PendingAssetCleanup[]> {
      return serial(async () => {
        const root = await directory();
        const store = await read(root);
        const pending = await Promise.all(
          (store.pendingDeletes ?? []).map((item) => sanitizedPendingCleanup(root, item)),
        );
        return pending.sort((a, b) => Date.parse(b.committedAt) - Date.parse(a.committedAt));
      });
    },
    remove(id: string, lease?: AssetReferenceLease) {
      return withAssetReferenceMutation(() => serial(async () => {
        const root = await directory();
        const store = await read(root);
        const asset = store.assets.find((item) => item.id === id);
        if (!asset) {
          const pending = (store.pendingDeletes ?? []).find((item) => item.id === id);
          if (!pending) {
            if (store.history?.some(item => item.id === id)) return { id, cleanupPending: false };
            throw new Error("Asset not found.");
          }
          return finishPendingDelete(root, store, pending);
        }
        if (store.assets.some((item) => item.id !== asset.id && relativeFilename(item.filename) === relativeFilename(asset.filename))) {
          throw new Error("Asset file is shared by another metadata record and cannot be removed safely.");
        }
        await verifiedFile(root, asset);
        const pending: PendingAssetDelete = {
          state: "deletion_pending",
          source: asset.source,
          createdAt: asset.createdAt,
          id: asset.id,
          filename: asset.filename,
          sha256: asset.sha256,
          committedAt: new Date().toISOString(),
        };
        const committed = validate({
          ...store,
          schemaVersion: 2,
          assets: store.assets.filter((item) => item.id !== id),
          pendingDeletes: [pending, ...(store.pendingDeletes ?? [])],
        });
        await persist(path.join(root, "index.json"), `${JSON.stringify(committed, null, 2)}\n`);
        return finishPendingDelete(root, committed, pending);
      }), lease);
    },
    recordGenerated(input: {
      id: string;
      prompt: string;
      filename: string;
      width?: number | null;
      height?: number | null;
      source?: "image-generation";
    }, check?: () => void) {
      return withAssetReferenceMutation(() => serial(async () => {
        const root = await directory();
        const filename = relativeFilename(input.filename);
        const store = await read(root);
        if ((store.history ?? []).some(item => item.id === input.id || relativeFilename(item.filename) === filename)) {
          throw new Error("Asset identity or filename is reserved by deleted history.");
        }
        if ((store.pendingDeletes ?? []).some((item) => item.id === input.id || relativeFilename(item.filename) === filename)) {
          throw new Error("Asset cleanup is pending for this identity or filename.");
        }
        if (store.assets.some((item) => item.id !== input.id && relativeFilename(item.filename) === filename)) {
          throw new Error("Asset filename already belongs to another asset.");
        }
        const file = assetPath(root, filename);
        await verifyParent(root, file);
        let stat;
        try {
          stat = await fs.lstat(file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new Error("Generated asset file is unavailable.");
          throw error;
        }
        if (!stat.isFile()) throw new Error("Generated asset file is unavailable.");
        const bytes = await fs.readFile(file);
        const asset: GeneratedAsset = {
          id: text(input.id, "id", 80),
          createdAt: new Date().toISOString(),
          prompt: assetPrompt(input.prompt),
          filename,
          sha256: digest(bytes),
          width: dimension(input.width),
          height: dimension(input.height),
          source: input.source ?? "image-generation",
        };
        store.schemaVersion = 2;
        store.assets = [asset, ...store.assets.filter((item) => item.id !== asset.id)];
        await persist(path.join(root, "index.json"), `${JSON.stringify(validate(store), null, 2)}\n`, check);
        return asset;
      }));
    },
    async flush() {
      await queue;
      if (persistenceFailure) throw persistenceFailure;
    },
  };
}

export const assets = createAssetsService(async () => {
  const { readConfig } = await import("./config.js");
  return (await readConfig()).dataRoot;
});

// Noninitializing parser reused by explicit-root relocation validation.
export { validate as parseAssetsStore };
