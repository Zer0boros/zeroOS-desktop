/** Existing zeroOS own-history presentation policies, independent of any store or transport. */
export function recentFirst(a: { updatedAt?: number }, b: { updatedAt?: number }) { return (b.updatedAt || 0) - (a.updatedAt || 0); }
export function matchesChatSearch(c: { title?: string; messages?: { content?: string }[] }, q: string) {
 return (c.title ?? '').toLowerCase().includes(q) || (c.messages ?? []).some(m => typeof m.content === 'string' && m.content.toLowerCase().includes(q));
}
export function snippetFor(c: { title: string; messages?: { content?: string }[] }, q: string) {
  const messages = c.messages ?? [];
  const hit = messages.find((m) => typeof m.content === "string" && m.content.toLowerCase().includes(q));
  const source =
    hit?.content ??
    ((c.title ?? "").toLowerCase().includes(q) ? (messages[0]?.content ?? "") : "");
  if (!source) return "";
  const lower = source.toLowerCase();
  const idx = lower.indexOf(q);
  if (idx < 0) {
    const clipped = source.replace(/\s+/g, " ").trim();
    return clipped.length > 88 ? `${clipped.slice(0, 88)} …` : clipped;
  }
  let start = Math.max(0, idx - 18);
  if (start > 0) {
    const space = source.lastIndexOf(" ", idx);
    if (space > start - 12) start = space + 1;
  }
  const end = Math.min(source.length, idx + q.length + 64);
  let text = source.slice(start, end).replace(/\s+/g, " ").trim();
  if (end < source.length) text = `${text} …`;
  return text;
}

