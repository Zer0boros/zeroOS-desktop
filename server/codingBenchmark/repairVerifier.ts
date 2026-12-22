import { performance } from 'node:perf_hooks';
import { queryCodingRole, roleStringField, type RoleModel } from './codingRoles.js';

export type RepairVerifierReceipt = {
  readonly outcome: 'issue-found' | 'no-issue' | 'unavailable' | 'unconfirmed';
  readonly wallMs: number;
};

const SCHEMA = {
  type: 'object', properties: { outcome: { type: 'string', enum: ['issue-found', 'no-issue'] } },
  required: ['outcome'], additionalProperties: false,
};

/** Uses only the Worker's confirmed diff and original task. */
export async function measureRepairVerifier(input: RoleModel & {
  task: string;
  diff: string;
}): Promise<RepairVerifierReceipt> {
  const started = performance.now();
  const receipt = (outcome: RepairVerifierReceipt['outcome']) => ({ outcome, wallMs: Math.round(performance.now() - started) });
  if (Buffer.byteLength(input.task) > 2048 || !input.diff || Buffer.byteLength(input.diff) > 12_288) return receipt('unavailable');
  const reply = await queryCodingRole({ ...input, role: 'verifier', data: { task: input.task, diff: input.diff }, responseSchema: SCHEMA,
    maxTokens: 192, maxReplyBytes: 1024 });
  if (reply.state !== 'reply') return receipt(reply.state);
  const outcome = roleStringField(reply.value, 'outcome');
  return receipt(outcome === 'issue-found' || outcome === 'no-issue' ? outcome : 'unavailable');
}
