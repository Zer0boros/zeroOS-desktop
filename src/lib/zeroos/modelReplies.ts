import type { AIRuntimeStatus } from "./lifecycleApi";

/** The Supervisor's last completed direct-MLX reply, as measured when it finished. oMLX never reports here. */
export type LastModelReply = { finishedAt: number; generationTps: number | null; peakGiB: number | null };

const measured = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;

/** Null when no reply finished since the Supervisor started, or when a Supervisor sends figures without the time of
 *  the reply they belong to: such figures may be carried over from an earlier reply, so they are not shown. */
export function lastModelReply(
  runtime: Pick<AIRuntimeStatus, "lastReplyAt" | "lastGenerationTps" | "lastInferencePeakGb"> | null | undefined,
): LastModelReply | null {
  if (!runtime || !measured(runtime.lastReplyAt)) return null;
  return {
    finishedAt: runtime.lastReplyAt,
    generationTps: measured(runtime.lastGenerationTps) ? runtime.lastGenerationTps : null,
    peakGiB: measured(runtime.lastInferencePeakGb) ? runtime.lastInferencePeakGb : null,
  };
}
