export type CodingInferenceSettings = Readonly<{
  engine: 'omlx' | 'mlx-direct';
  requestTimeoutMs: number;
}>;

const DEFAULT_REQUEST_TIMEOUT_MS = 240_000;

/** Server-owned launch settings. Invalid engine selection disables the optional sidecar. */
export function codingInferenceSettings(env: NodeJS.ProcessEnv = process.env): CodingInferenceSettings {
  const engine = env.ZEROOS_CODING_ENGINE;
  const seconds = env.ZEROOS_CODING_REQUEST_TIMEOUT_SECONDS;
  const validTimeout = seconds !== undefined && /^[0-9]{3}$/.test(seconds)
    && Number(seconds) >= 240 && Number(seconds) <= 600;
  return {
    engine: engine === undefined || engine === 'omlx' ? 'omlx' : 'mlx-direct',
    requestTimeoutMs: validTimeout ? Number(seconds) * 1000 : DEFAULT_REQUEST_TIMEOUT_MS,
  };
}
