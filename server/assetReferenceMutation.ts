/** Single in-process ordering boundary for canonical Asset references and deletion.
 * Leases permit a deletion authority to call its store without reacquiring the queue.
 * Never expose a lease to a browser or retain it after the callback returns. */
export type AssetReferenceLease = Readonly<{ kind: "asset-reference-mutation" }>;
const live = new WeakSet<AssetReferenceLease>();
let tail: Promise<unknown> = Promise.resolve();
export function withAssetReferenceMutation<T>(operation: (lease: AssetReferenceLease) => Promise<T>, lease?: AssetReferenceLease): Promise<T> {
  if (lease) {
    if (!live.has(lease)) return Promise.reject(new Error("Asset reference mutation lease expired."));
    return operation(lease);
  }
  const next = tail.then(async () => {
    const acquired: AssetReferenceLease = Object.freeze({ kind: "asset-reference-mutation" });
    live.add(acquired);
    try { return await operation(acquired); }
    finally { live.delete(acquired); }
  });
  tail = next.then(() => undefined, () => undefined);
  return next;
}
