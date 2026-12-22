import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mock } from 'node:test';
import type { CallerProviderHooks } from './mlxRuntime.js';
import type { CallerSelection } from './callerContracts.js';
import type { AIRuntimeMessage } from './modelProvider.js';

const sharedHome = process.env.ZEROOS_BUILD_FIXTURE_HOME;
if (sharedHome && (!path.isAbsolute(sharedHome) || !path.basename(sharedHome).startsWith('coding-build-')
  || path.dirname(sharedHome) !== await fs.realpath(os.tmpdir()))) throw new Error('Invalid shared synthetic HOME');
export const home = sharedHome ?? await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'coding-build-')));
// Suites that must mock os.homedir before other Coding modules load (e.g. codingBuildContinue.test.ts)
// already applied this mock; remocking node:os throws ERR_INVALID_STATE.
if (os.homedir() !== home) {
  mock.module('node:os', { namedExports: {...os, homedir: () => home}, defaultExport: {...os, homedir: () => home} });
}
const stub = (name: string, namedExports: Record<string, unknown>) => mock.module(new URL(`./${name}.ts`, import.meta.url).href, { namedExports });
export const responses: (Record<string, unknown> | string)[] = [];
export const proposalReplies:string[]=[];
export const proposalSchemas: Record<string,unknown>[]=[];
export const proposalCalls:{messages:AIRuntimeMessage[];maxTokens?:number}[]=[];
export const proposalControl:{hold?: (signal:AbortSignal)=>Promise<void>}={};
export const calls: AIRuntimeMessage[][] = [];
export const controls = { hold: undefined as ((signal: AbortSignal) => Promise<void>) | undefined, count: 20, legacyCalls: 0 };
stub('supervisor', {canAcceptAIRequests: () => true, beginAIRequest: () => true, endAIRequest: () => {}, status: () => ({lifecycle:'ready'}),
  withWorkspaceRecovery: async () => {throw new Error('Recovery route excluded from Build fixture');}});
export const ramSample={pressureLevel:'normal',sampledAt:'2026-10-15T00:00:00.000Z',headroomGb:12,swap:{usedGb:0},policy:{reason:'Synthetic normal memory',trigger:'none'}};
stub('ramPolice', {sample: async () => ramSample});
stub('modelProvider', {localMlxProvider: {
  id: 'local-mlx', status: () => ({loaded:true,state:'ready',model:'fixture',runtime:'fixture',contextWindowTokens:131072}),
  supportsStructuredCaller: () => true,
  countCallerTokens: async () => ({promptTokens: controls.count, contextWindowTokens: 131072}),
  generateCaller: async (messages: AIRuntimeMessage[], selection: CallerSelection, signal: AbortSignal, hooks: CallerProviderHooks) => {
    if(hooks.responseSchema?.properties && Object.hasOwn(hooks.responseSchema.properties as object,'route')){
      proposalSchemas.push(structuredClone(hooks.responseSchema));
      await hooks.beforeDispatch();
      const reply=await scriptedProvider.chat(messages,selection.maxTokens,'chat',0,true,signal);
      return {...reply,provider:selection.provider,mode:selection.mode,callerResponseFormat:'json-object'};
    }
    calls.push(structuredClone(messages));
    hooks.inspectWire(JSON.stringify({op:'chat',messages,maxTokens:selection.maxTokens,mode:selection.mode,temperature:selection.temperature,requireContextAdmission:true,protocol:1,id:'fixture',callerResponseFormat:'json-object',...(hooks.responseSchema ? {callerResponseSchema:hooks.responseSchema} : {})}));
    await hooks.beforeDispatch(); await controls.hold?.(signal); signal.throwIfAborted();
    const next = responses.shift();
    return {text: typeof next === 'string' ? next : JSON.stringify({kind:'zeroos.build-action',version:1,...next}),provider:selection.provider,model:selection.model,runtime:selection.runtime,mode:selection.mode,callerResponseFormat:'json-object'};
  },
  countTokens:async()=>({promptTokens:20,contextWindowTokens:131072}),
  chat: async (messages:AIRuntimeMessage[],maxTokens:number,_mode:unknown,_thinking:unknown,_admission:unknown,signal:AbortSignal) => { if(proposalReplies.length||maxTokens===256){proposalCalls.push({messages:structuredClone(messages),maxTokens});await proposalControl.hold?.(signal);signal?.throwIfAborted();return {ok:true,text:proposalReplies.shift()??'malformed',model:'fixture',runtime:'fixture'};}controls.legacyCalls++; return {text:'diff --git a/src/legacy.txt b/src/legacy.txt\nnew file mode 100644\n--- /dev/null\n+++ b/src/legacy.txt\n@@ -0,0 +1 @@\n+legacy\n',model:'fixture',runtime:'fixture'}; },
}});
const actualRoles = await import('./roleModels.js');
const { localMlxProvider: scriptedProvider } = await import('./modelProvider.js');
const routingCaller=scriptedProvider.generateCaller;

export const configuredBuildLease = { enabled: false, opened: 0, released: 0 };
export const roleObservations: [Parameters<typeof actualRoles.openRoleModel>[0],
  Parameters<typeof actualRoles.openRoleModel>[2]][] = [];
const assignedModel = {
  id: 'fixture-coding', name: 'Fixture Coding', modelPath: path.join(home, 'approved-model'),
  modelSnapshot: 'fixture-snapshot', modelFingerprint: 'fixture-fingerprint', locatorKind: 'approved-directory' as const,
  architecture: 'fixture', parameters: null, quantizationBits: null, contextTokens: 131072, sizeBytes: 0, memoryBytes: null,
  revalidate: async () => {},
};
const configuredSelection = actualRoles.createRoleModelSelection({
  library: async () => ({
    resolveModelSelection: async role => {
      assert.equal(role, 'coding');
      return { model: assignedModel, source: 'assignment' as const, autoPick: false };
    },
  }),
  open: async (model, signal, codingRole) => {
    assert.equal(model, assignedModel);
    assert.equal(codingRole, true);
    signal.throwIfAborted();
    configuredBuildLease.opened++;
    return { model, provider: scriptedProvider, release: async () => { configuredBuildLease.released++; } };
  },
});
stub('roleModels', {
  ...actualRoles,
  // Build tests can inject an engine or deadline into their caller. The routing lease
  // uses the selected model directly, independent of the Build engine selection.
  openRoutingModel: async (...args: Parameters<typeof actualRoles.openRoutingModel>) => {
    const lease=await actualRoles.openRoutingModel(...args);
    return {...lease,provider:{...lease.provider,generateCaller:routingCaller}};
  },
  openRoleModel: (...args: Parameters<typeof actualRoles.openRoleModel>) => {
    roleObservations.push([args[0], args[2]]);
    return configuredBuildLease.enabled
      ? configuredSelection.openRoleModel(...args)
      : actualRoles.openRoleModel(...args);
  },
});
export const coding = await import('./codingAgent.js');
const { buildPlanTestHooks } = await import('./codingBuild.js');
// B6: scripted fixture tasks start with a confirmed plan so existing CREATE/WRITE/EDIT/RUN/FINAL
// scripts exercise the post-plan action set. Product admission never sets this hook.
// codingBuildPlan.test.ts uses newBuildProgressBare() so gate tests stay plan-less in-process.
buildPlanTestHooks.seedConfirmedPlan = true;
export const config = await import('./config.js');
export const permissions = await import('./permissions.js');
export const sessions = await import('./agentSessions.js');
const exec = promisify(execFile);
export const git = async (repo: string, ...args: string[]) => (await exec('/usr/bin/git', ['-C',repo,'-c','user.name=fixture','-c','user.email=fixture@invalid',...args])).stdout.trim();
export async function fixture() {
  assert.equal(config.configFilePath(), path.join(home, '.zeroos', 'config.json'),
    'Build fixture configuration must match exact synthetic HOME');
  ramSample.pressureLevel='normal';responses.length = 0; calls.length = 0; controls.hold = undefined; controls.count = 20;
  const root = await fs.mkdtemp(path.join(home,'data-')); await config.writeConfig({dataRoot:root,layoutVersion:1});
  const repo = await fs.mkdtemp(path.join(home,'repo-')); await fs.mkdir(path.join(repo,'src')); await fs.writeFile(path.join(repo,'src/base.txt'),'base\n');
  await git(repo,'init','-b','main'); await git(repo,'add','.'); await git(repo,'commit','-m','fixture');
  const project = await coding.registerProject({path:repo,allowedRoots:['src']}); await permissions.grantProject({projectId:project.id,path:repo,allowedRoots:['src']});
  return {root,repo,project};
}
export { fs, path };
