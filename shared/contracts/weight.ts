export type WeightObservation = {
  id: string; kg: number; date: string | null; instant?: string; localTime?: string;
  precision: 'instant' | 'date' | 'local-time' | 'unknown';
  source: 'manual' | 'apple_health' | 'legacy'; sourceName?: string;
};

function stable(a: WeightObservation, b: WeightObservation): number {
  if (a.source !== b.source) return a.source === 'manual' ? -1 : b.source === 'manual' ? 1 : a.source.localeCompare(b.source);
  return a.id.localeCompare(b.id);
}

/** First compare known instants together and calendar-only observations together.
 * Mixed precision compares recorded calendar dates, with manual then stable ID
 * for ambiguous ties. No insertion order, synthetic midnight or timezone. */
export function selectWeight(observations: readonly WeightObservation[]): WeightObservation | undefined {
  const precise = observations.filter(o => o.precision === 'instant' && o.instant)
    .sort((a,b) => Date.parse(b.instant!) - Date.parse(a.instant!) || stable(a,b))[0];
  const calendar = observations.filter(o => o.precision === 'date' || o.precision === 'local-time');
  const latestDate = calendar.map(o => o.date!).sort().at(-1);
  let latestDay = calendar.filter(o => o.date === latestDate);
  if (latestDay.length && latestDay.every(o => o.precision === 'local-time')) {
    const latestTime = latestDay.map(o => o.localTime!).sort().at(-1);
    latestDay = latestDay.filter(o => o.localTime === latestTime);
  }
  const dated = latestDay.sort(stable)[0];
  if (precise && dated) return [precise,dated].sort((a,b) => b.date!.localeCompare(a.date!) || stable(a,b))[0];
  return precise ?? dated ?? observations.filter(o => o.precision === 'unknown').sort(stable)[0];
}
