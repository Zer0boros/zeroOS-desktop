import { createHash } from "node:crypto";

/** fix-b69188 (6): bounded LRU of exact single-message token counts (see ContextAssemblyOptions.singleMessageCountCache). */
export class SingleMessageCountCache {
  constructor(private readonly limit = 4096, private readonly scope: string | null = null, private readonly values = new Map<string, number>()) {}
  /**
   * fix-b69188 (6) BA S-1: a view whose keys also carry the caller (access + conversation id), so two callers never
   * share an entry (a hit skips a worker round trip, which another caller could otherwise time). Same bounded store.
   */
  forCaller(scope: string): SingleMessageCountCache { return new SingleMessageCountCache(this.limit, scope, this.values); }
  key(runtime: { model: string; contextWindowTokens?: number }, mode: string, message: { role: string; content: string }): string {
    return createHash("sha256").update(JSON.stringify([this.scope, runtime.model, runtime.contextWindowTokens ?? null, mode, message.role, message.content])).digest("hex");
  }
  get(key: string): number | undefined { const value = this.values.get(key); if (value !== undefined) { this.values.delete(key); this.values.set(key, value); } return value; }
  set(key: string, value: number) {
    this.values.delete(key); this.values.set(key, value);
    while (this.values.size > this.limit) { const oldest = this.values.keys().next().value; if (oldest === undefined) break; this.values.delete(oldest); }
  }
  get size() { return this.values.size; }
}
