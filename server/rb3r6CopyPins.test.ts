/** rb3-r6 (Auditor Check 16, PREREVIEW items 1/4/5): pins for reworded visible and model-facing copy. Ids and tags stay byte-identical. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const src = (p: string) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const literals = (text: string) => [...text.matchAll(/message:\s*(?:"([^"]*)"|'([^']*)'|`([^`]*)`)/g)].map(m => m[1] ?? m[2] ?? m[3]);

test('rb3-r6: supervisor check messages pin the Mac admin Permission Engine text and carry no owner role word', () => {
  const messages = literals(src('server/supervisor.ts'));
  assert.ok(messages.length > 10, 'supervisor check messages were found');
  assert.ok(messages.includes('Development boundary is localhost-only · local Mac admin Permission Engine active · external authentication is not enabled'));
  assert.deepEqual(messages.filter(m => /owner/i.test(m.replaceAll('local-owner', ''))), [], 'no supervisor check message uses owner');
});

test('rb3-r6: Build observation abbreviation label is Task prompt', () => {
  const text = src('server/codingBuildObservation.ts');
  assert.match(text, /shorten\(view\.prompt,'Task prompt',1024\)/);
  assert.doesNotMatch(text, /'[^'\n]*\bowner\b[^'\n]*'/i);
});

test('rb3-r6: Research and Reviewer framings keep their tags and drop the Owner role word', async () => {
  const { RESEARCH_FRAMING } = await import('./researchRuntime.js');
  const { REVIEWER_FRAMING } = await import('./agentReviewer.js');
  assert.ok(RESEARCH_FRAMING.startsWith('zeroos.research.v1: '));
  assert.ok(REVIEWER_FRAMING.startsWith('zeroos.reviewer.v1: '));
  assert.match(RESEARCH_FRAMING, /the exact user request/);
  assert.match(REVIEWER_FRAMING, /the user request/);
  for (const f of [RESEARCH_FRAMING, REVIEWER_FRAMING]) assert.doesNotMatch(f, /owner/i);
  assert.doesNotMatch(src('server/researchRuntime.ts'), /exact Owner/);
});
