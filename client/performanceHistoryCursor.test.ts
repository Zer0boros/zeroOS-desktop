import assert from 'node:assert/strict';
import test from 'node:test';
import type {HTMLAttributes, ReactElement, ReactNode} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createElement} from 'react';
import {PerformanceHistory} from '../src/components/zeroos/system/PerformanceHistory';
import type {RamSample} from '../src/lib/zeroos/ramPoliceApi';
import {elements, harness, words} from './phase2dUiHarness';

const now = Date.parse('2026-11-28T12:00:00Z');
const history = [[-90, 0], [-85, 18.5], [-80, null], [-10, 37.25]].map(([seconds, watts]) => {
  const at = now + Number(seconds) * 1000;
  return {at: new Date(at).toISOString(), totalGb: 32, usedGb: 8, headroomGb: 24, policyPressurePct: 25,
    swapUsedGb: 0, swapDeltaGb: 0, swapRisingFast: false, level: 'normal',
    performance: {at, values: watts === null ? {} : {systemPowerWatts: watts}}} satisfies RamSample;
});
const clock = (at: number) => new Date(at).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit', second:'2-digit'});

function chartCursor() {
  const component = elements(PerformanceHistory({history, now})).find(el =>
    'label' in el.props && el.props.label === 'System power' && 'points' in el.props);
  assert.ok(component && typeof component.type === 'function', 'the System power chart includes a sample cursor');
  const props = component.props;
  const render = component.type as (input: typeof props) => ReactNode;
  const view = harness(() => render(props));
  const slider = () => {
    const element = elements(view.render()).find(el => el.props.role === 'slider');
    assert.ok(element);
    return (element as ReactElement<HTMLAttributes<HTMLDivElement>>).props;
  };
  const reading = () => {
    const tooltip = elements(view.render()).find(el => el.props.role === 'tooltip');
    return tooltip && words(tooltip.props.children).replace(/\s+/g, ' ').trim();
  };
  const area = {getBoundingClientRect: () => ({left: 100, width: 600})};
  const point = (seconds: number, touch = false) => {
    const event = {clientX: 700 + seconds, currentTarget: area, pointerType: touch ? 'touch' : 'mouse'};
    const props = slider();
    (touch ? props.onPointerDown : props.onPointerMove)!(event as Parameters<NonNullable<typeof props.onPointerMove>>[0]);
  };
  const key = (key: string) => {
    const props = slider();
    props.onKeyDown!({key, preventDefault() {}} as Parameters<NonNullable<typeof props.onKeyDown>>[0]);
  };
  return {view, slider, reading, point, key};
}

test('pointer inspection gives the measured value, unit and local sample time, with honest gaps', () => {
  const cursor = chartCursor();
  try {
    for (const [second, expected] of [[-90, '0 W'], [-86, '18.5 W']] as const) {
      cursor.point(second);
      assert.ok(cursor.reading()?.includes(expected));
      const measuredAt = second === -86 ? -85 : second;
      assert.ok(cursor.reading()?.includes(clock(now + measuredAt * 1000)));
      assert.equal(cursor.slider()['aria-valuenow'], now + measuredAt * 1000);
    }
    for (const second of [-585, -80, -49, -2]) {
      cursor.point(second);
      assert.ok(cursor.reading()?.includes('No reading'));
      assert.doesNotMatch(cursor.reading()!, /\d W/);
    }
  } finally { cursor.view.restore(); }
});

test('keyboard and touch inspect the same samples, and Escape dismisses the reading', () => {
  const cursor = chartCursor();
  try {
    const html = renderToStaticMarkup(createElement(PerformanceHistory, {history, now}));
    assert.match(html, /aria-label="System power history"/);
    assert.equal(cursor.slider().tabIndex, 0);
    cursor.key('Home');
    assert.ok(cursor.reading()?.includes('0 W'));
    cursor.key('ArrowRight');
    assert.ok(cursor.reading()?.includes('18.5 W'));
    cursor.key('ArrowRight');
    assert.ok(cursor.reading()?.includes('No reading'));
    cursor.key('End');
    assert.ok(cursor.reading()?.includes(clock(now - 10_000)));
    cursor.key('Escape');
    assert.equal(cursor.reading(), undefined);
    cursor.point(-85, true);
    assert.ok(cursor.reading()?.includes('18.5 W'));
  } finally { cursor.view.restore(); }
});
