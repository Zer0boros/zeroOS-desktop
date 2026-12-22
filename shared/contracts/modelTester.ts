export const MODEL_TESTER_STOP_UNCONFIRMED = 'Model Tester could not confirm that its work stopped. The tester paused for safety.';

export type ModelTesterScore = {
  modelId: string;
  modelName: string;
  fixtureId: string;
  fixtureName: string;
  role: 'coding';
  finished: boolean;
  passed: boolean;
  steps: number;
  timeMs: number;
  checks: { passed: number; failed: number; total: number; complete: boolean };
  tests: { passed: number; failed: number; total: number; status: 'passed' | 'failed' | 'did-not-complete' } | null;
  error: string | null;
  measuredAt: string;
};

export type ModelTesterRun = {
  id: string;
  state: 'running' | 'stopping';
  modelId: string | null;
  fixtureId: string | null;
  completed: number;
  total: number;
};

export type ModelTesterView = {
  run: ModelTesterRun | null;
  scores: ModelTesterScore[];
  error: string | null;
};
