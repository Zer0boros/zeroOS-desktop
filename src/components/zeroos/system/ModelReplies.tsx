import type { CodingEngineOverview } from '../../../../shared/contracts/codingEngineOverview';
import type { AIRuntimeStatus } from "@/lib/zeroos/lifecycleApi";
import { lastModelReply } from "@/lib/zeroos/modelReplies";
import { Panel } from "../primitives";

const clock = (at: number) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const engineStates = {
  unavailable: 'Unavailable', stopped: 'Stopped', starting: 'Starting', backoff: 'Waiting to retry',
  retiring: 'Stopping', 'retirement-unconfirmed': 'Shutdown unconfirmed', ready: 'Waiting for a reading',
};

function CodingEngine({status, engine, now}: CodingEngineOverview & {now: number}) {
  const age = engine ? now - engine.observedAt : NaN;
  const validReading = status === 'ready' && Number.isFinite(age) && age >= 0 ? engine : null;
  const reading = validReading?.state === 'observed' ? validReading : null;
  const ageSeconds = Math.floor(age / 1000);
  const timestamp = age > 15_000 ? `Last observed ${ageSeconds}s ago` : `Checked ${ageSeconds}s ago`;
  const healthLabel = validReading?.state === 'loading' ? `Loading · ${timestamp}` : timestamp;
  const gib = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
  return (
    <section aria-label="oMLX Coding engine" className="mt-4 min-w-0 border-t border-line pt-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-medium">oMLX · Coding engine</p>
        <p className="text-xs text-muted">{validReading ? healthLabel : engineStates[status]}</p>
      </div>
      {reading && (
        <div className="mt-2 grid min-w-0 gap-3 text-sm sm:grid-cols-2">
          <div>
            <p className="text-xs text-muted">Model weights · oMLX estimate</p>
            <p className="tabular-nums">{reading.weightsBytes === null ? 'Not reported' : gib(reading.weightsBytes)}</p>
            <p className="text-xs text-muted">{reading.ceilingBytes === null ? 'Effective ceiling not reported' : `${gib(reading.ceilingBytes)} effective ceiling`}</p>
          </div>
          {reading.slots && <div>
            <p className="text-xs text-muted">Inference slots</p>
            <p className="tabular-nums">{reading.slots.reserved} of {reading.slots.limit} in use · {reading.slots.waiting} waiting</p>
            <p className="text-xs text-muted">Each Coding run shows its speed in ZER0.</p>
          </div>}
        </div>
      )}
    </section>
  );
}

/** Admin Overview: the last completed model reply beside the live hardware readings. Read-only. It shows only what
 *  the Supervisor measured for that one reply and never builds a history from repeated polling. */
export function ModelReplies({ runtime, unavailable, codingInference, now = Date.now() }: {
  runtime: AIRuntimeStatus | null; unavailable: string; codingInference?: CodingEngineOverview; now?: number;
}) {
  const reply = lastModelReply(runtime);
  return (
    <Panel className="mt-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="font-medium">Last model reply</p>
          <p className="text-sm text-muted">Measured once when the reply finished. Not a live reading.</p>
        </div>
        <p className="text-xs tabular-nums text-muted">
          {reply ? `Direct MLX · finished ${clock(reply.finishedAt)}` : runtime ? "Direct MLX · no reply has finished since zeroOS started" : unavailable}
        </p>
      </div>
      {reply ? (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <div className="rounded-lg bg-panel px-3 py-2">
            <p className="text-xs text-muted">Generation speed</p>
            <p className="mt-1 text-lg font-semibold tabular-nums">{reply.generationTps === null ? "Not measured" : `${reply.generationTps.toFixed(1)} tok/s`}</p>
            <p className="text-xs text-subtle">Tokens per second while this reply was written</p>
          </div>
          <div className="rounded-lg bg-panel px-3 py-2">
            <p className="text-xs text-muted">Peak memory</p>
            <p className="mt-1 text-lg font-semibold tabular-nums">{reply.peakGiB === null ? "Not measured" : `${reply.peakGiB.toFixed(2)} GiB`}</p>
            <p className="text-xs text-subtle">MLX worker during this reply, not whole-Mac memory</p>
          </div>
        </div>
      ) : null}
      <div className="mt-3 space-y-1 text-xs text-muted">
        {reply && (reply.generationTps === null || reply.peakGiB === null) ? (
          <p>This reply did not report every figure. Parallel Chat replies report neither; images report no speed.</p>
        ) : null}
        {codingInference?.engine === undefined && <p>oMLX (ZER0 Coding) does not report speed or peak memory to this overview. Each Coding run shows its own speeds in ZER0.</p>}
      </div>
      {codingInference?.engine !== undefined && <CodingEngine {...codingInference} now={now} />}
    </Panel>
  );
}
