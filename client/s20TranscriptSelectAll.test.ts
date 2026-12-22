import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { selectTranscriptMessages, shouldFocusTranscript } from '../src/components/zeroos/transcriptSelectAll';
import { AssistantMessageControls } from '../src/components/zeroos/AssistantMessageControls';
import { SourceDisclosure } from '../src/components/zeroos/SourceDisclosure';
import { MarkdownMessage } from '../src/components/zeroos/MarkdownMessage';

type FakeElement = {
  nodeType: number; tagName: string; textContent: string; parentElement: FakeElement | null;
  isContentEditable: boolean; attrs: Record<string, string>; style: { userSelect: string };
  contains: (node: FakeElement) => boolean;
  getAttribute: (name: string) => string | null;
  querySelectorAll: (selector: string) => FakeElement[];
};
function element(tagName: string, parent: FakeElement | null = null, textContent = '', attrs: Record<string, string> = {}): FakeElement {
  const el: FakeElement = {
    nodeType: 1, tagName, parentElement: parent, textContent, attrs, isContentEditable: false, style: { userSelect: "" },
    contains(node) { for (let n: FakeElement | null = node; n; n = n.parentElement) if (n === this) return true; return false; },
    getAttribute(name) { return this.attrs[name] ?? null; },
    querySelectorAll() { return []; },
  };
  return el;
}
function fixture() {
  const root = element('DIV');
  const user = element('DIV', root, 'User message');
  const copy = element('BUTTON', root, 'Copy');
  const sources = element('DETAILS', root, 'Sources (1)');
  const assistant = element('DIV', root, 'Assistant answer');
  root.querySelectorAll = selector => {
    if (selector === '[data-transcript-message-content]') return [user, assistant];
    if (selector === '[data-transcript-noncontent]') return [copy, sources];
    throw new Error(`Unexpected selector: ${selector}`);
  };
  const chrome = element('NAV', null, 'Sidebar');
  const ranges: Array<{ start?: FakeElement; end?: FakeElement }> = [];
  const selection = { ranges: [] as unknown[], removeAllRanges() { this.ranges = []; }, addRange(range: unknown) { this.ranges.push(range); } };
  const createRange = () => {
    const range: { start?: FakeElement; end?: FakeElement } = {};
    ranges.push(range);
    return { setStartBefore(node: FakeElement) { range.start = node; }, setEndAfter(node: FakeElement) { range.end = node; } };
  };
  const key = (target: FakeElement, patch: Record<string, unknown> = {}) => {
    let prevented = false;
    const event = { key: 'a', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false,
      defaultPrevented: false, isComposing: false, target, preventDefault() { prevented = true; }, ...patch };
    return { event, get prevented() { return prevented; } };
  };
  const select = (event: ReturnType<typeof key>['event']) => selectTranscriptMessages(
    event as unknown as KeyboardEvent, root as unknown as HTMLElement,
    selection as unknown as Selection, createRange as unknown as () => Range,
  );
  return { root, user, copy, sources, assistant, chrome, ranges, selection, key, select };
}

test('S20 Meta+A in transcript selects user through assistant content, not app chrome', () => {
  const f = fixture(); const k = f.key(f.user);
  assert.equal(f.select(k.event), true); assert.equal(k.prevented, true);
  assert.equal(f.ranges[0].start, f.user); assert.equal(f.ranges[0].end, f.assistant);
  assert.notEqual(f.ranges[0].start, f.chrome); assert.notEqual(f.ranges[0].end, f.chrome);
  assert.equal(f.selection.ranges.length, 1);
});

test('S20 Ctrl+A follows the same transcript selection path', () => {
  const f = fixture(); const k = f.key(f.assistant, { metaKey: false, ctrlKey: true });
  assert.equal(f.select(k.event), true); assert.equal(k.prevented, true);
  assert.equal(f.ranges[0].start, f.user); assert.equal(f.ranges[0].end, f.assistant);
});

test('S20 input, textarea, contenteditable and native controls keep native Select All', () => {
  for (const tag of ['INPUT', 'TEXTAREA', 'SELECT', 'BUTTON', 'SUMMARY', 'A']) {
    const f = fixture(); const target = element(tag, f.root); const k = f.key(target);
    assert.equal(f.select(k.event), false, tag); assert.equal(k.prevented, false, tag);
    assert.equal(f.ranges.length, 0, tag);
    assert.equal(shouldFocusTranscript(target as unknown as EventTarget, f.root as unknown as HTMLElement), false, tag);
  }
  const f = fixture(); const editable = element('DIV', f.root); editable.isContentEditable = true;
  const child = element('SPAN', editable); const k = f.key(child);
  assert.equal(f.select(k.event), false); assert.equal(k.prevented, false);
  assert.equal(shouldFocusTranscript(child as unknown as EventTarget, f.root as unknown as HTMLElement), false);
});

test('S20 outside chrome and unrelated shortcuts are untouched', () => {
  const f = fixture(); const outside = f.key(f.chrome);
  assert.equal(f.select(outside.event), false); assert.equal(outside.prevented, false);
  for (const patch of [{ key: 'c' }, { altKey: true }, { shiftKey: true }, { metaKey: false, ctrlKey: false }, { defaultPrevented: true }, { isComposing: true }]) {
    const g = fixture(); const k = g.key(g.user, patch);
    assert.equal(g.select(k.event), false); assert.equal(k.prevented, false);
  }
});

test('S20 empty transcript prevents chrome selection without creating a range', () => {
  const f = fixture(); f.root.querySelectorAll = () => [];
  const k = f.key(f.root);
  assert.equal(f.select(k.event), true); assert.equal(k.prevented, true);
  assert.equal(f.ranges.length, 0);
});

test('S20 repeated Select All replaces the prior range and stays on the same conversation', () => {
  const f = fixture(); const first = f.key(f.user); const second = f.key(f.assistant);
  assert.equal(f.select(first.event), true); assert.equal(f.select(second.event), true);
  assert.equal(f.selection.ranges.length, 1);
  assert.equal(f.ranges[1].start, f.user); assert.equal(f.ranges[1].end, f.assistant);
});

test('S20 message controls, Sources and code toolbar are marked outside transcript selection', () => {
  const message = { id: 'a', role: 'assistant' as const, content: 'Answer', createdAt: 1, assetId: 'asset' };
  const controls = renderToStaticMarkup(createElement(AssistantMessageControls, { message }));
  const sources = renderToStaticMarkup(createElement(SourceDisclosure, { messageId: 'a', sources: [{ ref: 'K1', sourceId: 's', name: 'x', chunkId: 'c', ordinal: 1, score: 1, excerpt: 'e', sha256: 'h' }] }));
  const code = renderToStaticMarkup(createElement(MarkdownMessage, { content: '```ts\nconst x = 1;\n```' }));
  assert.match(controls, /data-transcript-noncontent=""/);
  assert.match(sources, /data-transcript-noncontent=""/);
  assert.match(code, /data-transcript-noncontent=""/);
  assert.doesNotMatch(controls, /hidden thinking|internal-model/);
});

test('S20 clicking message text establishes reading focus, clicking Sources and controls does not', () => {
  const f = fixture();
  assert.equal(shouldFocusTranscript(f.user as unknown as EventTarget, f.root as unknown as HTMLElement), true);
  assert.equal(shouldFocusTranscript(f.copy as unknown as EventTarget, f.root as unknown as HTMLElement), false);
  assert.equal(shouldFocusTranscript(f.sources as unknown as EventTarget, f.root as unknown as HTMLElement), false);
  assert.equal(shouldFocusTranscript(f.chrome as unknown as EventTarget, f.root as unknown as HTMLElement), false);
});


test('S20 prepares the content-only rendering boundary before building the Range', () => {
  const f = fixture(); const k = f.key(f.user);
  let prepared = false;
  const selected = selectTranscriptMessages(
    k.event as unknown as KeyboardEvent, f.root as unknown as HTMLElement,
    f.selection as unknown as Selection, () => {
      assert.equal(prepared, true);
      return { setStartBefore() {}, setEndAfter() {} } as unknown as Range;
    }, () => { prepared = true; },
  );
  assert.equal(selected, true);
  assert.equal(f.copy.style.userSelect, '');
  assert.equal(f.sources.style.userSelect, '');
});

test('S20 rendered multi-message Range excludes controls while retaining prose and code', () => {
  const renderFixture = (selectionMode: boolean) => {
    const user = '<div data-transcript-message-content>User message</div>';
    const assistant = `<div data-transcript-message-content>${renderToStaticMarkup(createElement(MarkdownMessage, {
      content: 'Assistant prose\n\n```python\nprint(123)\n```', selectionMode,
    }))}</div>`;
    const sources = selectionMode ? '' : renderToStaticMarkup(createElement(SourceDisclosure, {
      messageId: 'a', sources: [{ ref: 'K1', sourceId: 's', name: 'fixture', chunkId: 'c', ordinal: 1, score: 1, excerpt: 'fixture excerpt', sha256: 'hash' }],
    }));
    const controls = selectionMode ? '' : renderToStaticMarkup(createElement(AssistantMessageControls, {
      message: { id: 'a', role: 'assistant', content: 'Assistant prose', createdAt: 1 },
    }));
    const last = '<div data-transcript-message-content>Last user message</div>';
    const rendered = `<nav>App chrome</nav><section>${user}<article>${assistant}${sources}${controls}</article>${last}</section><textarea>Composer</textarea>`;
    const selectionMarkup = rendered.slice(rendered.indexOf(user), rendered.indexOf(last) + last.length);
    return { selectedText: selectionMarkup.replace(/<[^>]*>/g, ''), rendered };
  };
  const normal = renderFixture(false);
  assert.match(normal.selectedText, /Sources/);
  assert.match(normal.selectedText, /Copy/);
  assert.match(normal.selectedText, /python/i);
  const selecting = renderFixture(true);
  assert.match(selecting.selectedText, /User message/);
  assert.match(selecting.selectedText, /Assistant prose/);
  assert.match(selecting.selectedText, /print\(123\)/);
  assert.match(selecting.selectedText, /Last user message/);
  assert.doesNotMatch(selecting.selectedText, /Sources|Copy|PYTHON|Composer|App chrome/i);
  assert.match(normal.rendered, /Sources/);
  assert.match(normal.rendered, /Copy/);
});
