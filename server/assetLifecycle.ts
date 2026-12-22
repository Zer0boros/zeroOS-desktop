import { createHash, randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { assets, type createAssetsService, type GeneratedAsset } from "./assets.js";
import { withAssetReferenceMutation } from "./assetReferenceMutation.js";
import { projectForConversation, servingConversationState, type EffectiveConversationState } from "./conversationLifecycle.js";
import type { ConversationWorkspace } from "./conversations.js";
import type { ProjectRecord } from "./projects.js";

/** Returns whether any authoritative conversation still points at an asset. */
export function assetIsReferenced(workspaces: ConversationWorkspace[], assetId: string): boolean {
  return workspaces.some((workspace) =>
    workspace.conversations.some((conversation) =>
      conversation.messages.some((message) => message.assetId === assetId),
    ),
  );
}

/** Called only inside mutateWorkspace's shared boundary; no browser assertion is trusted. */
export async function assertHistoricalAssetReferences(before: ConversationWorkspace, after: ConversationWorkspace) {
  if (!after.conversations.some(c => c.messages.some(m => m.assetId))) return;
  const historical = new Set(historicalIds(await assets.snapshot()));
  for (const conversation of after.conversations) {
    const old = before.conversations.find(c => c.id === conversation.id);
    const available = [...(old?.messages ?? [])];
    for (const message of conversation.messages) {
      if (!message.assetId || !historical.has(message.assetId)) continue;
      const index = available.findIndex(previous => isDeepStrictEqual(previous, message));
      if (index < 0) throw new Error("Cannot introduce or change a reference to a historical pending/deleted Asset.");
      available.splice(index, 1);
    }
  }
}

type Store = ReturnType<typeof createAssetsService>;
const historicalIds = (store: Awaited<ReturnType<Store["snapshot"]>>) => [...(store.pendingDeletes ?? []), ...(store.history ?? [])].map(item => item.id);
type Reference = { access: string; conversationId: string; conversationTitle: string; projectId?: string; messageId: string; occurrence: number; role: string };
export type AssetPresentationReference = Reference & { state: EffectiveConversationState; projectName?: string };
export type PresentedAsset = GeneratedAsset & { presentation: {
  state: EffectiveConversationState | "unreferenced";
  references: AssetPresentationReference[];
} };
const safe = (value: string) => value.replace(/[\x00-\x1f\x7f-\x9f]/g, "").slice(0, 240);
const proof = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const conflict = (message: string) => Object.assign(new Error(message), { status: 409 });

function requireCompleteWorkspaces(workspaces: ConversationWorkspace[]): ConversationWorkspace[] {
  const accesses = new Set(workspaces.map(workspace => workspace.access));
  if (workspaces.length !== 3 || accesses.size !== 3 ||
    !["user", "advanced", "admin"].every(access => accesses.has(access as ConversationWorkspace["access"]))) {
    throw conflict("Canonical Asset reference inventory is incomplete across access workspaces.");
  }
  return workspaces;
}

/** Presentation is derived from complete canonical references; Asset custody is unchanged. */
export function deriveAssetPresentations(input: {
  assets: GeneratedAsset[];
  projects: ProjectRecord[];
  workspaces: ConversationWorkspace[];
}): { data: PresentedAsset[]; withheld: boolean } {
  const workspaces = requireCompleteWorkspaces(input.workspaces);
  const references = new Map(input.assets.map(asset => [asset.id, [] as AssetPresentationReference[]]));
  const withheld = new Set<string>();
  for (const workspace of workspaces) for (const conversation of workspace.conversations) {
    const matches = conversation.messages.flatMap((message, occurrence) =>
      message.assetId && references.has(message.assetId) ? [{ message, occurrence, id: message.assetId }] : []);
    if (!matches.length) continue;
    const state = servingConversationState(conversation, input.projects);
    if (!state) {
      for (const { id } of matches) withheld.add(id);
      continue;
    }
    const project = projectForConversation(conversation, input.projects);
    for (const { message, occurrence, id } of matches) {
      const target = references.get(id)!;
      target.push({ access: workspace.access, conversationId: safe(conversation.id), conversationTitle: safe(conversation.title),
        ...(project ? { projectId: safe(project.id), projectName: safe(project.name) } : {}),
        messageId: safe(message.id), occurrence, role: message.role, state });
    }
  }
  const precedence = { active: 3, archived: 2, deleted: 1, unreferenced: 0 } as const;
  const data = input.assets.filter(asset => !withheld.has(asset.id)).map(asset => {
    const found = references.get(asset.id)!;
    const state = found.reduce<PresentedAsset["presentation"]["state"]>((strongest, reference) =>
      precedence[reference.state] > precedence[strongest] ? reference.state : strongest, "unreferenced");
    return { ...asset, presentation: { state, references: found } };
  });
  return { data, withheld: withheld.size > 0 };
}

/** Tokens are random, short lived, bounded, single-use and contain no owner data.
 * Only proof digests are retained in memory; no inventory is persisted in history. */
export function createAssetDeletionAuthority(deps: {
  assets: Store;
  workspaces: () => Promise<ConversationWorkspace[]>;
  identity: () => Promise<string>;
  now?: () => number;
}) {
  const tokens = new Map<string, { id: string; fingerprint: string; expires: number }>();
  const now = deps.now ?? Date.now;
  async function completeWorkspaces(): Promise<ConversationWorkspace[]> {
    return requireCompleteWorkspaces(await deps.workspaces());
  }
  async function inspect(id: string) {
    const identity = await deps.identity();
    const { asset, bytes } = await deps.assets.file(id);
    const workspaces = await completeWorkspaces();
    const references: Reference[] = [];
    for (const workspace of workspaces) for (const conversation of workspace.conversations) {
      conversation.messages.forEach((message, occurrence) => {
        if (message.assetId === id) references.push({ access: workspace.access, conversationId: safe(conversation.id),
          conversationTitle: safe(conversation.title), ...(conversation.projectId ? { projectId: safe(conversation.projectId) } : {}),
          messageId: safe(message.id), occurrence, role: message.role });
      });
    }
    // Hash exact canonical values, not truncated UI strings. Revisions cover context changes too.
    const fingerprint = proof({ identity, asset, workspaces: workspaces.map(w => ({ access: w.access, revision: w.revision,
      references: w.conversations.map(c => ({ id: c.id, projectId: c.projectId, title: c.title,
        messages: c.messages.map((m, index) => ({ m, index })).filter(({ m }) => m.assetId === id) })) })) });
    if (identity !== await deps.identity()) throw conflict("Asset root/session changed. Prepare again.");
    return { fingerprint, references, asset: { id: asset.id, filename: asset.filename, sha256: asset.sha256,
      source: asset.source, createdAt: asset.createdAt, width: asset.width, height: asset.height, bytes: bytes.length } };
  }
  return {
    prepare(id: string) {
      return withAssetReferenceMutation(async () => {
        for (const [token, row] of tokens) if (row.expires <= now()) tokens.delete(token);
        if (tokens.size >= 128) throw conflict("Too many pending Asset confirmations. Wait for expiry and prepare again.");
        const inventory = await inspect(id);
        const token = randomBytes(32).toString("hex");
        const expiresAt = now() + 5 * 60_000;
        tokens.set(token, { id, fingerprint: inventory.fingerprint, expires: expiresAt });
        return { token, expiresAt, asset: inventory.asset, references: inventory.references,
          message: "Delete the stored generated file and retain historical identity. Inline conversation payloads, downloaded copies and old backups may remain." };
      });
    },
    confirm(token: string) {
      return withAssetReferenceMutation(async lease => {
        const row = tokens.get(token); tokens.delete(token);
        if (!row || row.expires <= now()) throw conflict("Asset confirmation is stale or expired. Prepare again.");
        const current = await inspect(row.id);
        if (current.fingerprint !== row.fingerprint) throw conflict("Asset or reference inventory changed. Prepare again.");
        return deps.assets.remove(row.id, lease);
      });
    },
    removeUnreferenced(id: string) {
      return withAssetReferenceMutation(async lease => {
        const store = await deps.assets.snapshot();
        // Pending admission already authorizes cleanup; retained historical references must not block retry.
        if (!historicalIds(store).includes(id) && assetIsReferenced(await completeWorkspaces(), id)) {
          throw conflict("This asset is still referenced by a conversation and cannot be removed safely.");
        }
        return deps.assets.remove(id, lease);
      });
    },
  };
}
