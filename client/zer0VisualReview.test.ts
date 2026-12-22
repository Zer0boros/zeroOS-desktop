import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import { createReviewFixture, renderReviewState, reviewDocument } from './fixtures/zer0VisualReview';
import type { ExecutionDetail, ExecutionRow } from '../src/zer0/api/productTypes';

test('review fixtures use only in-memory GETs and retained rows/details pass actual validators', async () => {
  const fixture = await createReviewFixture('completed');
  try {
    assert.ok(fixture.calls.length > 8);
    assert.ok(fixture.calls.every(call => call.method === 'GET'));
    for (const kind of ['evidence', 'writes', 'checks'] as const) {
      assert.equal(fixture.records.getSnapshot()[kind].error, null);
      assert.equal(fixture.records.getSnapshot()[kind].items.length, 1);
      await fixture.records.open(kind, fixture.ids[kind]);
      assert.equal(fixture.records.getSnapshot().detail?.error, null);
      assert.ok(fixture.records.getSnapshot().detail?.value);
    }
    await assert.rejects(fixture.requestFetch('http://127.0.0.1:8787/coding/caller/submit', { method: 'POST' }), /read-only/);
  } finally { fixture.dispose(); }
});

test('actual components render eligible exact Stop, truthful model gating, and compact width panels', async () => {
  const fixture = await createReviewFixture('running');
  try {
    assert.equal(fixture.task.stopTarget()?.executionId, fixture.ids.execution);
    const desktop = renderReviewState(fixture, 1440);
    const stop = desktop.match(/<button\b[^>]*aria-label="Stop task"[^>]*>/)?.[0];
    assert.ok(stop); assert.doesNotMatch(stop, /disabled/);
    assert.match(desktop, /READ call completed/);
    assert.match(desktop, /qualification pending/);
    const compact = renderReviewState(fixture, 1080);
    assert.match(compact, /data-layout="compact"/);
    assert.match(compact, /data-navigation="compact"/);
    assert.doesNotMatch(compact, /id="zer0-context"/);
  } finally { fixture.dispose(); }
});

test('A–D review states use actual connection and independent P3 row observations', async () => {
  for (const [mode, orbMoving, activeRows] of [['empty', false, 0], ['idle', true, 0], ['running', true, 3], ['blocked', true, 0]] as const) {
    const fixture = await createReviewFixture(mode);
    try {
      const markup = renderReviewState(fixture, 1440);
      assert.match(markup, new RegExp(`class="zer0-orb" data-moving="${orbMoving}"`), mode);
      assert.equal((markup.match(/class="zer0-row-light" data-moving="true"/g) ?? []).length, activeRows, mode);
      if (mode !== 'empty') assert.equal((markup.match(/class="zer0-row-light"/g) ?? []).length, 6, mode);
      // The empty fixture renders the real shell's accepted ZER0 default;
      // populated legacy review states supply their own zeroOS experience.
      assert.match(markup, new RegExp(`class="zer0-chrome-brand"><strong>${mode==='empty'?'ZER0':'zeroOS'}<\\/strong>`));
      assert.ok(fixture.calls.every(call => call.method === 'GET'));
      if (mode === 'empty') {
        const compact = renderReviewState(fixture, 1080);
        assert.match(compact, /Backend offline · stale views/);
        assert.doesNotMatch(compact, /Connected · lifecycle:/);
      }
      if (mode === 'running') {
        assert.equal(new Set(Object.values(fixture.navigation.getSnapshot().histories).flatMap(page => page.items.map(row => row.requestPreview))).size, 6);
        assert.equal(fixture.calls.filter(call => call.path === '/coding/product/execution').length, 7, 'selected P3 detail reused after activity refresh; only five additional row reads');
      }
    } finally { fixture.dispose(); }
  }
});

test('simultaneous synthetic executions belong to separate single-turn threads in one Project', async () => {
  for (const mode of ['running', 'blocked', 'reduced-motion'] as const) {
    const fixture = await createReviewFixture(mode);
    try {
      const state = fixture.navigation.getSnapshot();
      assert.equal(state.threads.items.length, 6);
      assert.equal(Object.keys(state.histories).length, 6);
      const livePerThread = new Map<string, number>();
      for (const thread of state.threads.items) {
        assert.equal(thread.workspaceId, fixture.ids.workspace);
        assert.equal(thread.revision, 1); assert.equal(thread.turnCount, 1);
        const page = state.histories[thread.id];
        assert.equal(page.items.length, 1);
        const row = page.items[0];
        assert.equal(row.threadId, thread.id);
        assert.equal(row.executionId, thread.lastExecutionId);
        assert.equal(row.turnId, thread.lastTurnId);
        const listed = await fixture.requestFetch(`http://127.0.0.1:8787/coding/product/executions?threadId=${thread.id}`);
        assert.deepEqual((await listed.json() as { data: { items: ExecutionRow[] } }).data.items, page.items);
        const response = await fixture.requestFetch(`http://127.0.0.1:8787/coding/product/execution?executionId=${row.executionId}`);
        const detail = (await response.json() as { data: ExecutionDetail }).data;
        assert.equal(detail.threadId, thread.id); assert.equal(detail.threadRevision, 1);
        assert.equal(detail.turnId, row.turnId); assert.equal(detail.executionId, row.executionId);
        livePerThread.set(detail.threadId, (livePerThread.get(detail.threadId) ?? 0) + Number(detail.live));
      }
      assert.ok([...livePerThread.values()].every(count => count <= 1));
      assert.equal(state.selection.threadId, fixture.ids.thread);
      assert.equal(state.detail.value?.executionId, fixture.ids.execution);
    } finally { fixture.dispose(); }
  }
});

test('E review deterministically applies actual reduced-motion rules without changing task truth', async () => {
  const fixture = await createReviewFixture('reduced-motion');
  try {
    const markup = renderReviewState(fixture, 1440);
    const html = reviewDocument(markup, 'steel', 'dark', 'Reduced Motion', true);
    assert.match(html, /data-review-reduced-motion="true"/);
    assert.match(html, /REVIEW ONLY · Reduced Motion forced from actual CSS media rules/);
    assert.match(html, /\.zer0-orb > \.zero-mark::before[^}]*animation:\s*none/);
    assert.match(html, /\.zer0-row-light > rect[^}]*animation:\s*none/);
    assert.equal((markup.match(/class="zer0-row-light" data-moving="true"/g) ?? []).length, 3, 'verified task state retained; actual CSS removes travel');
    assert.doesNotMatch(html, /<script\b|connect-src (?!'none')/);
  } finally { fixture.dispose(); }
});

test('review output is script-free and synthetic retained HTML remains escaped', async () => {
  const fixture = await createReviewFixture('completed', '<script>synthetic only</script>');
  try {
    await fixture.records.open('evidence', fixture.ids.evidence);
    const markup = renderReviewState(fixture, 1240, 'evidence');
    assert.match(markup, /&lt;script&gt;synthetic only&lt;\/script&gt;/);
    const html = reviewDocument(markup, 'steel', 'dark', 'review');
    assert.doesNotMatch(html, /<script\b|<link\b|@import|url\(https?:/i);
    assert.match(html, /connect-src 'none'/);
    assert.match(html, /data-theme="dark"/);
    const root = new URL('../src/', import.meta.url);
    const walk = (directory: URL): string[] => fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => entry.isDirectory() ? walk(new URL(entry.name + '/', directory)) : /\.(ts|tsx)$/.test(entry.name) ? [fs.readFileSync(new URL(entry.name, directory), 'utf8')] : []);
    assert.ok(walk(root).every(source => !source.includes('fixtures/zer0VisualReview')));
  } finally { fixture.dispose(); }
});

test('CLI renders selected source read-only with all palettes and widths using one React instance', () => {
  const temporary = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'zer0-review-regression-')));
  const selected = path.join(temporary, 'selected-source');
  const output = path.join(temporary, 'output');
  try {
    fs.mkdirSync(selected);
    fs.cpSync(fileURLToPath(new URL('../src/', import.meta.url)), path.join(selected, 'src'), { recursive: true });
    fs.cpSync(fileURLToPath(new URL('../shared/', import.meta.url)), path.join(selected, 'shared'), { recursive: true });
    const stylesheet = path.join(selected, 'src/zer0/styles.css');
    const selectedCss = fs.readFileSync(stylesheet, 'utf8') + '\n.review-fixture-source-proof { color: red; }\n';
    fs.writeFileSync(stylesheet, selectedCss);
    const stdout = execFileSync(process.execPath, ['--import', 'tsx', fileURLToPath(new URL('./fixtures/zer0VisualReview.tsx', import.meta.url)), '--source-root', selected, '--output', output, '--label', 'isolated source test'], { cwd: fileURLToPath(new URL('../', import.meta.url)), encoding: 'utf8' });
    assert.equal((JSON.parse(stdout) as { files: number }).files, 1126);
    const manifest = JSON.parse(fs.readFileSync(path.join(output, 'manifest.json'), 'utf8')) as { sourceRoot: string; palettes: string[]; widths: number[]; productRequests: { method: string }[] };
    assert.equal(manifest.sourceRoot, selected);
    assert.equal(manifest.palettes.length, 22);
    assert.deepEqual(manifest.widths, [1440, 1240, 1080]);
    assert.ok(manifest.productRequests.every(call => call.method === 'GET'));
    assert.match(fs.readFileSync(path.join(output, 'steel-dark-1440.html'), 'utf8'), /A · Offline\/empty[\s\S]*B · Connected\/idle[\s\S]*C · Connected\/running[\s\S]*D · Finished\/blocked\/awaiting approval[\s\S]*E · Reduced Motion/);
    assert.equal(fs.readFileSync(stylesheet, 'utf8'), selectedCss);
    assert.match(fs.readFileSync(path.join(output, 'ember-light-1080-settings.html'), 'utf8'), /review-fixture-source-proof/);
    assert.match(fs.readFileSync(path.join(output, 'ember-light-1080-settings.html'), 'utf8'), /<dialog open/);
    assert.doesNotMatch(fs.readFileSync(path.join(output, 'completed-evidence-detail.html'), 'utf8'), /<script\b/);
  } finally { fs.rmSync(temporary, { recursive: true }); }
});

test('Run12.8 A–H actual components show trusted call outcomes and selected orb across palettes/widths', async () => {
  const cases = [['idle', 'neutral', false], ['running', 'ongoing', true], ['read-success', 'success', false], ['read-denied', 'unsuccessful', false], ['read-outcomes', 'cancelled', false], ['write-check', 'success', false], ['pending', 'pending', true], ['awaiting-access', 'pending', false], ['activity-blocked', 'neutral', false], ['offline', 'neutral', false], ['stale', 'neutral', false], ['reduced-motion', 'ongoing', true]] as const;
  for (const [mode, status, moving] of cases) {
    const fixture = await createReviewFixture(mode);
    try {
      for (const width of [1440, 1240, 1080]) {
        const markup = renderReviewState(fixture, width);
        assert.match(markup, new RegExp(`zer0-conversation-orb" data-moving="${moving}"`), `${mode}/${width}`);
        assert.match(markup, new RegExp(`data-status="${status}"`), `${mode}/${width}`);
        if (mode === 'read-outcomes') for (const result of ['cancelled', 'stale', 'neutral']) assert.match(markup, new RegExp(`data-status="${result}"`));
        if (mode === 'write-check') assert.equal((markup.match(/data-status="success"/g) ?? []).length, 2);
        if (['pending', 'awaiting-access', 'activity-blocked', 'offline', 'stale'].includes(mode)) assert.doesNotMatch(markup, /data-status="ongoing"|data-status="success"/);
        if (mode === 'reduced-motion') assert.match(reviewDocument(markup, 'steel', 'dark', 'Reduced', true), /\.zer0-operation-spinner[^}]*animation:\s*none/);
      }
      assert.ok(fixture.calls.every(call => call.method === 'GET'));
    } finally { fixture.dispose(); }
  }
});
