/** A local in-memory result keeps its original model authority up to publication. */
export type MediaPublication = {
  check(): void;
  publish<T>(commit: () => Promise<T>): Promise<T>;
};
const authorities = new WeakMap<object, MediaPublication>();

export function bindMediaResult<T extends object>(result: T, authority: MediaPublication | undefined): T {
  if (authority) {
    authority.check();
    authorities.set(result, authority);
  }
  return result;
}

export function mediaResultAuthority(result: object): MediaPublication | undefined {
  return authorities.get(result);
}

export function publishMediaResult<T>(authority: MediaPublication | undefined, commit: () => Promise<T>) {
  return authority ? authority.publish(commit) : commit();
}
