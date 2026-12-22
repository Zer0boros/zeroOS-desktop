/** Volatile, anonymous observations on the Admin System Overview. Bytes are engine estimates. */
export type CodingEngineStatus = 'unavailable' | 'stopped' | 'starting' | 'ready' | 'backoff' | 'retiring' | 'retirement-unconfirmed';
export type EngineHealthReading = {state: 'loading'} | {state: 'observed'; weightsBytes: number | null; ceilingBytes: number | null};
export type TimedEngineReading = EngineHealthReading & {observedAt: number};
export type CodingEngineOverview = {
  status: CodingEngineStatus;
  engine?: (TimedEngineReading & {slots?: {reserved: number; waiting: number; limit: number}}) | null;
};
