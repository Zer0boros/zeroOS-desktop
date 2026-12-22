import { validateCallerAgentSessions } from './agentSessions.js';
import { assertProjectArchiveSettled } from "./projectArchiveTransition.js";
import fs from 'node:fs/promises';
import path from 'node:path';
import { createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { healthFile } from './appleHealthGeneration.js';
import { assertBioVaultImportsSettled } from './biovaultImports.js';

/** S4 gate: a referenced-bytes check that may skip an unchanged file. Only Supervisor Start and Stop pass one;
 * every other caller (Recovery included) gets the full check. It throws the same error as the full check. */
export type ReferencedDigest = (root: string, relative: string, expected: string, bytes?: number) => Promise<void>;
let hashObserver: ((relative: string) => void) | undefined;
/** Tests only (S4 hash counter, as fsIdentity's setVolumeSourceForTesting): no environment, configuration or route reaches it. */
export function setHashObserverForTesting(observer?: (relative: string) => void) { hashObserver = observer; }
export function observeReferencedHash(relative: string) { hashObserver?.(relative); }

/** Present canonical stores must pass their owner parser. Absence is valid before
 * creation only without mandatory references. Derived Recall is rebuildable;
 * external Knowledge may degrade. Validation never initializes owner state. */
export async function validateLifecycleIntegrity(root: string, cached?: ReferencedDigest) {
  await assertProjectArchiveSettled(root);
  await validateCallerAgentSessions(root);
  const read = async (relative: string): Promise<unknown | undefined> => {
    let file: string;
    try { file = await healthFile(root, relative); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
    return JSON.parse(await fs.readFile(file, 'utf8')) as unknown;
  };
  const parse = async <T>(relative: string, parser: (value: unknown) => T): Promise<T | undefined> => {
    const value = await read(relative);
    if (value === undefined) return undefined;
    try { return parser(value); }
    catch (error) { throw new Error(`${relative}: ${error instanceof Error ? error.message : 'Invalid store'}`); }
  };
  const { readConversationWorkspaceAt,validateCodingOriginalsAt } = await import('./conversations.js');
  await validateCodingOriginalsAt(root);
  const workspaces = [];
  for (const access of ['user', 'advanced', 'admin'] as const) {
    const store = await readConversationWorkspaceAt(root,access);
    if (store) workspaces.push(store);
  }
  const { parseMemoryStore } = await import('./memory.js');
  const memory = await parse('memory/memories.json', parseMemoryStore);
  const { parseProjectsStore,conversationProjectRecords } = await import('./projects.js');
  const projects = await parse('projects/index.json', parseProjectsStore);
  const { parseAssetsStore, historicalAssetIds } = await import('./assets.js');
  const assets = await parse('assets/index.json', value => parseAssetsStore(value as Parameters<typeof parseAssetsStore>[0]));
  const fullDigest = async (relative: string, expected: string, bytes?: number) => {
    const file = await healthFile(root, relative);
    observeReferencedHash(relative);
    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of createReadStream(file)) { hash.update(chunk); size += Buffer.byteLength(chunk); }
    if ((bytes !== undefined && size !== bytes) || hash.digest('hex') !== expected) throw new Error(`${relative}: referenced bytes failed integrity validation.`);
  };
  const digest = cached ? (relative: string, expected: string, bytes?: number) => cached(root, relative, expected, bytes) : fullDigest;
  for (const asset of assets?.assets ?? []) await digest(`assets/${asset.filename}`, asset.sha256);
  const containsFiles = async (relative: string): Promise<boolean> => {
    let entries;
    try { entries = await fs.readdir(path.join(root, relative), { withFileTypes: true }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
    for (const entry of entries) if (!entry.isDirectory() || await containsFiles(`${relative}/${entry.name}`)) return true;
    return false;
  };
  if (!assets && await containsFiles('assets/generated')) throw new Error('Generated asset bytes require canonical asset metadata.');
  const { parseBioVaultStore } = await import('./biovault.js');
  const vault = await parse('biovault/vault.json', parseBioVaultStore);
  await assertBioVaultImportsSettled(path.join(root, 'biovault'), vault?.documents ?? [], vault !== undefined);
  for (const document of vault?.documents ?? []) await digest(`biovault/${document.id}`, document.hash, document.bytes);
  const { parseContinuityFile } = await import('./continuity.js');
  const names = ['manifest.json', 'chronicle.json', 'model-ledger.json', 'evolution.json'];
  let present = 0;
  for (const name of names) if (await parse(`continuity/${name}`, value => parseContinuityFile(name, value)) !== undefined) present++;
  if (present && present !== names.length) throw new Error('Continuity canonical file set is incomplete.');
  for (const [relative, module, parser] of [
    ['permissions/store.json', './permissions.js', 'parsePermissionStore'],
    ['deployment/store.json', './deploymentGate.js', 'parseDeploymentStore'],
    ['coding/store.json', './codingAgent.js', 'parseCodingStore'],
  ] as const) {
    const owner = await import(module) as Record<string, (value: unknown) => unknown>;
    await parse(relative, owner[parser]);
  }
  await (await import('./codingWorkspace.js')).validateWorkspaceArtifacts(root);
  await (await import('./codingWorkspace.js')).assertWorkspaceQuiescent(root);
  const { validateAppleHealthLifecycle } = await import('./appleHealth.js');
  await validateAppleHealthLifecycle(root);
  const allProjects=await conversationProjectRecords(root);
  const projectIds = new Set(projects?.projects.map(project => project.id));
  const { effectiveConversationState } = await import('./conversationLifecycle.js');
  const assetIds = new Set([...(assets?.assets.map(asset => asset.id) ?? []), ...(assets ? historicalAssetIds(assets) : [])]);
  for (const workspace of workspaces) for (const conversation of workspace.conversations) {
    if (conversation.projectId && !allProjects.some(p=>p.id===conversation.projectId&&(!p.experience||p.experience===(conversation.experience??'zeroos')))) throw new Error('Conversation references a missing Project record.');
    effectiveConversationState(conversation, allProjects);
    for (const message of conversation.messages) if (message.assetId && !assetIds.has(message.assetId)) throw new Error('Conversation references a missing active asset.');
  }
  for (const record of memory?.memories ?? []) if (record.scope === 'project' && (!record.projectId || !projectIds.has(record.projectId))) throw new Error('Project-scoped Memory references a missing Project record.');
  if (await read('knowledge/index.json') === undefined && await containsFiles('knowledge/sources')) throw new Error('Managed Knowledge files require their canonical index.');
  const { validateKnowledgeStore } = await import('./knowledge.js');
  const knowledge = await validateKnowledgeStore(root);
  if (!knowledge.ok) throw new Error(`Knowledge state failed validation: ${knowledge.message}`);
  return knowledge;
}
