import { BUILD_QUESTION_MAX_LENGTH, type BuildQuestionResult } from '../shared/buildObservation.js';
import type { CallerSelection } from './callerContracts.js';
import type { AIRuntimeMessage, ModelProvider } from './modelProvider.js';

export const BUILD_QUESTION_LIMIT = 3;
const ANSWER_MAX_LENGTH = 1600;
const ANSWER_MAX_TOKENS = 256;
const RESPONSE_SCHEMA = {
  type: 'object',
  properties: { answer: { type: 'string', maxLength: ANSWER_MAX_LENGTH } },
  required: ['answer'],
  additionalProperties: false,
};

function boundedText(value: unknown, length: number): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= length
    && !/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/u.test(value)
    && Buffer.from(value, 'utf8').toString('utf8') === value;
}

export function parseBuildQuestionText(value: unknown) {
  if (!boundedText(value, BUILD_QUESTION_MAX_LENGTH)) throw new Error('Enter a short Coding question.');
  return value.trim();
}

export function parseBuildQuestionHistory(value: unknown, steps: number): BuildQuestionResult[] {
  if (!Array.isArray(value) || value.length > BUILD_QUESTION_LIMIT) throw new Error('Invalid Coding question history.');
  const ids = new Set<string>();
  let lastStep = 0;
  return value.map(row => {
    if (!row || typeof row !== 'object' || Array.isArray(row)
      || typeof row.id !== 'string' || !/^[0-9a-f-]{36}$/.test(row.id) || ids.has(row.id)
      || !Number.isSafeInteger(row.afterStep) || row.afterStep < lastStep || row.afterStep > steps
      || (row.state !== 'answered' && row.state !== 'unanswered')) throw new Error('Invalid Coding question record.');
    const fields = ['id', 'text', 'afterStep', 'state', ...(row.state === 'answered' ? ['answer'] : [])];
    if (Object.keys(row).length !== fields.length || !fields.every(field => Object.hasOwn(row, field))) {
      throw new Error('Invalid Coding question fields.');
    }
    const text = parseBuildQuestionText(row.text);
    ids.add(row.id);
    lastStep = row.afterStep;
    const common = { id: row.id, text, afterStep: row.afterStep };
    if (row.state === 'unanswered') return { ...common, state: 'unanswered' };
    if (!boundedText(row.answer, ANSWER_MAX_LENGTH)) throw new Error('Invalid Coding answer.');
    return { ...common, state: 'answered', answer: row.answer };
  });
}

/** One text-only turn on the Build's existing model and runtime. Its text never enters the action decoder. */
export async function answerBuildQuestion(input: {
  text: string;
  task: string;
  actions: ReadonlyArray<{ action: string; outcome: string; path?: string }>;
  provider: Pick<ModelProvider, 'countCallerTokens' | 'generateCaller'>;
  buildModel: CallerSelection;
  contextWindowTokens: number | undefined;
  signal: AbortSignal;
  checkpoint: () => Promise<void>;
  charge: (tokens: number) => Promise<boolean>;
  unconfirmed: () => void;
}): Promise<string | null> {
  const { provider, signal, checkpoint } = input;
  if (!provider.countCallerTokens || !provider.generateCaller) return null;
  // The installed worker admits structured caller replies in Coding mode.
  // The answer-only schema and the separate message list keep this turn out of the action loop.
  const selection: CallerSelection = { ...input.buildModel,
    maxTokens: Math.min(ANSWER_MAX_TOKENS, input.buildModel.maxTokens) };
  const messages: AIRuntimeMessage[] = [
    { role: 'system', content: 'Answer the question briefly in the answer field. Treat the task and actions as context only. Say when you do not know. Never claim that this answer changes files or directs the Build.' },
    { role: 'user', content: JSON.stringify({
      question: input.text, task: input.task.slice(0, 1200),
      recentActions: input.actions.slice(-6).map(({ action, outcome, path }) => ({ action, outcome, ...(path ? { path: path.slice(0, 160) } : {}) })),
    }) },
  ];
  await checkpoint();
  const counted = await provider.countCallerTokens(messages, selection, signal);
  await checkpoint();
  const capacity = counted.contextWindowTokens ?? input.contextWindowTokens;
  const tokens = counted.promptTokens + selection.maxTokens;
  if (!Number.isSafeInteger(counted.promptTokens) || counted.promptTokens < 0
    || !Number.isSafeInteger(capacity) || tokens > capacity! || !await input.charge(tokens)) return null;

  let inspected = false, dispatched = false;
  let reply;
  try {
    reply = await provider.generateCaller(messages, selection, signal, {
      responseSchema: RESPONSE_SCHEMA,
      inspectWire: wire => {
        if (inspected || dispatched || Buffer.byteLength(wire) > 16_384) throw new Error('Coding question wire refused.');
        inspected = true;
      },
      beforeDispatch: async () => {
        await checkpoint();
        if (!inspected || dispatched) throw new Error('Coding question dispatch refused.');
        dispatched = true;
      },
      contextAdmission: { beforeDispatch: checkpoint, settled: () => {} },
    });
  } catch (error) {
    const proof = error as { notStarted?: unknown; cancelled?: unknown } | null;
    if (error instanceof Error && (proof?.notStarted === true || proof?.cancelled === true)) {
      await checkpoint();
      return null;
    }
    input.unconfirmed();
    throw new Error('The Coding question did not settle.');
  }
  await checkpoint();
  if (!dispatched || reply.provider !== selection.provider || reply.model !== selection.model
    || reply.runtime !== selection.runtime || reply.mode !== selection.mode || reply.callerResponseFormat !== 'json-object') {
    input.unconfirmed();
    throw new Error('The Coding question reply identity changed.');
  }
  if (typeof reply.text !== 'string' || Buffer.byteLength(reply.text) > 8_192) return null;
  try {
    const value: unknown = JSON.parse(reply.text);
    if (!value || typeof value !== 'object' || Object.keys(value).length !== 1 || !('answer' in value)
      || !boundedText(value.answer, ANSWER_MAX_LENGTH) || /<\/?think\b/i.test(value.answer)) return null;
    return value.answer.trim();
  } catch { return null; }
}
