import type { ApprovedRuntimeModel } from "./mlxRuntime.js";

export const fixtureRevision = "a".repeat(40);
export const fixtureModel = {
  model: "synthetic",
  modelPath: "/synthetic/models--fixture--coder/snapshots/" + fixtureRevision,
  modelSnapshot: fixtureRevision,
  modelFingerprint: "b".repeat(64),
  locatorKind: "hf-snapshot",
} as const satisfies ApprovedRuntimeModel;

export const fixtureLoadIdentity = {
  model: fixtureModel.model,
  runtime: "mlx-lm",
  modelPath: fixtureModel.modelPath,
  modelSnapshot: fixtureRevision,
  codingSnapshot: { path: fixtureModel.modelPath, revision: fixtureRevision, fingerprint: fixtureModel.modelFingerprint },
};
