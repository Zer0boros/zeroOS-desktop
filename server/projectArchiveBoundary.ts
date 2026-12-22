let tail: Promise<void> = Promise.resolve();

/** Orders Project state transitions with canonical conversation commits. */
export async function withProjectArchiveBoundary<T>(work: () => Promise<T>): Promise<T> {
  const previous = tail;
  let release!: () => void;
  tail = new Promise<void>(resolve => { release = resolve; });
  await previous;
  try { return await work(); }
  finally { release(); }
}
