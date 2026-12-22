import path from 'node:path';
import { chatRequestSlots } from './chatRequests.js';
import { configFilePath } from './config.js';
import { getModelLibrary, resolveApprovedModel, type ApprovedLocalModel } from './modelLibrary.js';
import { createModelTester, ModelTesterInputError } from './modelTester.js';
import { codingInferenceProvider } from './omlx/codingProvider.js';
import { acquireCodingOmlx, stopCodingOmlx } from './omlx/runtime.js';
import { codingInferenceSettings } from './omlx/settings.js';
import { openApprovedModel, stopApprovedModels } from './roleModels.js';
import * as supervisor from './supervisor.js';

let tester: ReturnType<typeof createModelTester> | undefined;

export function modelTester() {
  return tester ??= createModelTester({
    storePath: () => path.join(path.dirname(configFilePath()), 'model-tester.json'),
    runtimeProfile() {
      const {engine,requestTimeoutMs} = codingInferenceSettings();
      return engine + ':' + requestTimeoutMs;
    },
    reserve() {
      if (chatRequestSlots().running) throw new ModelTesterInputError('Wait for the current chat to finish before starting Model Tester.');
      try { return supervisor.reserveModelTester(); }
      catch { throw new ModelTesterInputError('Model Tester starts when zeroOS is ready and the current work has finished.'); }
    },
    async openModel(modelId, signal) {
      const model = await resolveApprovedModel(modelId);
      const lease = await openApprovedModel(model, signal, true);
      const provider = codingInferenceProvider(lease.provider, {
        settings: codingInferenceSettings(),
        modelIdentity: () => lease.provider.getCodingModelIdentity?.(),
        acquire: acquireCodingOmlx,
        onEngine: () => {},
      });
      return {
        modelId, modelName: model.name, modelFingerprint: model.modelFingerprint, provider,
        async release() {
          await lease.release();
          await stopCodingOmlx();
          await stopApprovedModels();
        },
      };
    },
  });
}

export async function cancelModelTester() {
  await tester?.cancelAndDrain();
  if (tester?.needsRecovery()) throw new Error('Model Tester needs Recovery to confirm its work stopped.');
}

export async function recoverModelTesterAfterRuntimeStop() {
  await tester?.recoverAfterRuntimeStop();
}

export async function pickTestedCodingModel(assigned: ApprovedLocalModel, signal: AbortSignal) {
  const {models} = await getModelLibrary();
  const candidates = new Map([[assigned.id, assigned]]);
  for (const entry of models) {
    signal.throwIfAborted();
    if (!entry.approved || entry.id === assigned.id || entry.fit !== 'fits' || entry.availability !== 'available') continue;
    try { candidates.set(entry.id, await resolveApprovedModel(entry.id)); }
    catch { /* A disconnected or changed model cannot win selection. */ }
  }
  const result = await modelTester().pick(assigned.id, [...candidates.values()].map(model => ({
    id: model.id, fingerprint: model.modelFingerprint,
  })));
  signal.throwIfAborted();
  const model = result && candidates.get(result.id);
  return result && model ? {model, reason: result.reason} : null;
}
