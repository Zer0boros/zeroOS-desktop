import {before} from 'node:test';
import {disabledIdentityPresentation} from './runtimeAvailability.fixture';
before(disabledIdentityPresentation);
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Rule } from 'postcss';
import { ZER0Mark } from '../src/zer0/identity/ZER0Mark';
import { loadCss, resolve } from './themeTokenTestUtils';
import { palettes, color, contrast } from './zer0ThemeTestUtils';

const css = loadCss(new URL('../src/zer0/styles.css', import.meta.url).pathname);
// Bounded paint contract, not a browser/pixel assertion: exact scoped selectors
// and relevant media only. A lost mask, paused clock, or dark-face ink override
// fails here; source spelling or equality to another stylesheet is not tested.
function paint(selectors: string[], reduced = false) {
  const values: Record<string, string> = {};
  css.walkRules((rule: Rule) => {
    if (!rule.selectors.some(selector => selectors.includes(selector))) return;
    for (let parent = rule.parent; parent && parent.type !== 'root'; parent = parent.parent) {
      if (parent.type !== 'atrule' || parent.name !== 'media') return;
      if (parent.params === '(prefers-reduced-motion: reduce)' ? !reduced : true) return;
    }
    rule.each(node => { if (node.type === 'decl') values[node.prop] = node.value; });
  });
  return values;
}

test('every ZER0 identity renders the upright ellipse and short internal accent from real Mark', () => {
  const html = renderToStaticMarkup(React.createElement(ZER0Mark, { className: 'test-identity' }));
  assert.match(html, /class="[^"]*zero-mark-normal[^\"]*test-identity/);
  assert.match(html, /class="zero-mark-face"/);
  assert.match(html, /viewBox="0 0 30 42"/);
  assert.match(html, /<ellipse cx="15" cy="21" rx="13.5" ry="19.5"/);
  assert.match(html, /<rect class="zero-glyph-slash" x="10" y="19.5" width="10" height="3"/);
  assert.equal((html.match(/<ellipse /g) ?? []).length, 1);
  assert.equal((html.match(/<path /g) ?? []).length, 0, 'no former long diagonal artwork');
});

test('orb and row adapters retain their light/artwork nodes for both motion states', async () => {
  assert.ok(fs.existsSync(new URL('../src/zer0/identity/ZER0Orb.tsx', import.meta.url)), 'persistent orb adapter exists');
  assert.ok(fs.existsSync(new URL('../src/zer0/identity/RowLight.tsx', import.meta.url)), 'persistent row light adapter exists');
  const { ZER0Orb } = await import('../src/zer0/identity/ZER0Orb');
  const { RowLight } = await import('../src/zer0/identity/RowLight');
  for (const moving of [false, true]) {
    const orb = renderToStaticMarkup(React.createElement(ZER0Orb, { moving, className: 'test-orb' }));
    assert.match(orb, new RegExp(`<span class="zer0-orb test-orb" data-moving="${moving}"`));
    assert.equal((orb.match(/<ellipse /g) ?? []).length, 1);
    assert.equal((orb.match(/zero-mark-face/g) ?? []).length, 1);
    const row = renderToStaticMarkup(React.createElement(RowLight, { moving }));
    assert.match(row, new RegExp(`class="zer0-row-light" data-moving="${moving}"`));
    assert.match(row, /aria-hidden="true"/);
    assert.match(row, /focusable="false"/);
    assert.equal((row.match(/<rect /g) ?? []).length, 1, 'one segment, no echo');
    assert.match(row, /pathLength="1000"/);
  }
});

test('orb paints separate shell, inset face and specular reflection with a masked single edge', () => {
  const mark = paint(['.zer0-shell .zero-mark']);
  assert.equal(mark.position, 'relative');
  assert.equal(mark.isolation, 'isolate');
  assert.equal(mark['border-radius'], '50%');
  assert.match(mark['--zero-orb-shell'] ?? '', /linear-gradient\(145deg, #121824, #080c14 68%, #111722\)/);
  assert.equal(mark.background, 'var(--zero-orb-shell)');
  const face = paint(['.zer0-shell .zero-mark-face']);
  assert.equal(face.position, 'absolute');
  assert.equal(face.background, 'var(--zero-orb-face-material)');
  assert.match(face['box-shadow'] ?? '', /inset 0 1px/);
  assert.equal(paint(['.zer0-shell .zero-mark-face::before']).background, 'var(--zero-orb-specular)');
  const edge = paint(['.zer0-shell .zer0-orb > .zero-mark::before']);
  assert.equal(edge['mask-composite'], 'exclude');
  assert.equal(edge['-webkit-mask-composite'], 'xor');
  assert.match(edge.background ?? '', /^conic-gradient/);
  assert.equal((edge.background.match(/transparent/g) ?? []).length, 2, 'one contiguous illuminated window');
  assert.equal(edge['pointer-events'], 'none');
});

test('light clocks run only through data-moving, preserve pause continuity and follow rounded rows', () => {
  const orb = paint(['.zer0-shell .zer0-orb > .zero-mark::before']);
  const row = paint(['.zer0-shell .zer0-row-light > rect']);
  assert.match(orb.animation ?? '', /7\.4s linear infinite/);
  assert.match(row.animation ?? '', /7\.4s linear infinite/);
  assert.equal(orb['animation-play-state'], 'paused');
  assert.equal(row['animation-play-state'], 'paused');
  assert.equal(row['stroke-dasharray'], '110 890');
  assert.equal(row.rx, '9px');
  assert.equal(row.width, 'calc(100% - 2px)');
  for (const selector of ['.zer0-shell .zer0-orb[data-moving="true"] > .zero-mark::before', '.zer0-shell .zer0-row-light[data-moving="true"] > rect']) {
    assert.equal(paint([selector])['animation-play-state'], 'running');
    assert.equal(paint([selector]).animation, undefined, 'motion gate cannot replace/restart clock');
  }
  css.walkRules(rule => {
    if (!rule.selector.includes('zer0-row-light') || !/:(hover|focus|active)/.test(rule.selector)) return;
    rule.walkDecls(decl => assert.ok(!['animation', 'animation-play-state', 'opacity'].includes(decl.prop), 'interaction cannot activate row work light'));
  });
  let travel = false;
  css.walkAtRules('keyframes', rule => { if (rule.params === 'zer0-row-light-travel') rule.walkDecls('stroke-dashoffset', decl => { travel = decl.value === '-1000'; }); });
  assert.equal(travel, true, 'one full finite perimeter per loop');
});

test('reduced motion removes travel and actionable lift without replacing them with a pulse', () => {
  for (const selector of ['.zer0-shell .zer0-orb > .zero-mark::before', '.zer0-shell .zer0-row-light > rect']) {
    assert.equal(paint([selector], true).animation, 'none');
  }
  const card = paint(['.zer0-shell .zer0-record-card:not(:disabled):is(:hover, :focus-visible, :active)'], true);
  assert.equal(card.transform, 'none');
});

test('normal dark orb keeps white legible ellipse across all 22 shared appearance modes', () => {
  const glyph = paint(['.zer0-shell .zero-mark .zero-glyph']);
  assert.equal(glyph.width, '25.4237%');
  assert.equal(glyph.height, '35.5932%');
  for (const { tokens, mode } of palettes()) {
    const mark = paint(['.zer0-shell .zero-mark']);
    assert.ok(contrast(color(resolve(glyph.color, tokens)), color('#080c14')) > 12, mode);
    for (const property of ['--zero-orb-face-material', '--zero-orb-specular']) assert.doesNotMatch(resolve(mark[property], tokens), /var\(/);
  }
});

test('public-answer identity fills the accepted avatar rather than nesting a miniature orb', () => {
  const identity = paint(['.zer0-shell .zer0-answer-identity > .zero-mark']);
  assert.equal(identity.width, '100%');
  assert.equal(identity.height, '100%');
});

test('composer sheen and whole-card feedback stay decorative while information cards stay static', () => {
  const body = paint(['.zer0-composer-body']);
  assert.equal(body['backdrop-filter'], 'blur(22px) saturate(110%)');
  const sheen = paint(['.zer0-composer-body::before']);
  assert.equal(sheen.height, '42%');
  assert.equal(sheen['pointer-events'], 'none');
  assert.equal(paint(['.zer0-composer-shell'])['pointer-events'], 'none');
  assert.equal(paint(['.zer0-shell .zer0-record-card:not(:disabled):is(:hover, :focus-visible)']).transform, 'translateY(-3px)');
  assert.equal(paint(['.zer0-context-card:hover']).transform, undefined);
});

test('bounded composer scroll can shrink through its new body while action rows stay available', () => {
  // Losing the intermediate flex column makes the 40dvh cap stop constraining
  // the actual scroll area, pushing Send/readiness and dictation below it.
  const outer = paint(['.zer0-composer']);
  assert.equal(outer['max-height'], '40dvh');
  assert.equal(outer.display, 'flex');
  assert.equal(outer['flex-direction'], 'column');
  const body = paint(['.zer0-composer-body']);
  assert.equal(body.display, 'flex');
  assert.equal(body['flex-direction'], 'column');
  assert.equal(body.flex, '1 1 auto');
  assert.equal(body['min-height'], '0');
  assert.equal(body.overflow, 'visible', 'model popover must retain visible overflow');
  const scroll = paint(['.zer0-composer-scroll']);
  assert.equal(scroll['min-height'], '0');
  assert.equal(scroll.overflow, 'auto');
  for (const selector of ['.zer0-composer-footer', '.zer0-task-controls', '.zer0-readiness-note', '.zer0-dictation-status']) {
    assert.equal(paint([selector])['flex-shrink'], '0', `${selector} must remain outside the shrinking scroll area`);
  }
});

test('canonical composer has one compact field and separate lower controls',async()=>{
 const {ZER0Shell}=await import('../src/zer0/ZER0Shell');const html=renderToStaticMarkup(React.createElement(ZER0Shell));
 assert.match(html,/class="zer0-chat-field"/);assert.match(html,/class="zer0-chat-composer-row"/);
 assert.match(html,/<textarea[^>]*aria-label="Message"[^>]*rows="1"/);assert.match(html,/aria-label="Attach documents"/);
 assert.equal((html.match(/aria-label="Send"/g)??[]).length,1);
 assert.doesNotMatch(html,/class="zer0-composer-shell"|aria-label="Refresh coding readiness"/);
});
