import assert from 'node:assert/strict';
import test from 'node:test';
import * as React from 'react';
import { Button } from '../src/components/ui/button.tsx';
import { PurgeClockNotice } from '../src/components/zeroos/PurgeClockNotice.tsx';

type Element = React.ReactElement<{ children?: React.ReactNode; onClick?: () => void }>;
function elements(node: React.ReactNode): Element[] {
  if (!React.isValidElement(node)) return [];
  const element = node as Element;
  return [element, ...React.Children.toArray(element.props.children).flatMap(elements)];
}
function words(node: React.ReactNode): string {
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(words).join(' ');
  return React.isValidElement(node) ? words((node as Element).props.children) : '';
}
import { harness as componentHarness } from './phase2dUiHarness.ts';
function harness() {
  const h=componentHarness(PurgeClockNotice);
  return {...h,setup(){h.flush();return ()=>h.unmount();}};
}
Object.defineProperty(globalThis,'window',{configurable:true,value:{addEventListener:()=>{},removeEventListener:()=>{}}});
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise<void>(resolve => setImmediate(resolve)); };

test('Recently Deleted clock notice reviews, confirms and reports the real session state', async t => {
  const requests: Request[] = [];
  let confirmed=false;
  t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    requests.push(request);
    const path = new URL(request.url).pathname;
    if (path.endsWith('/review')) return Response.json({ ok: true, data: {
      token: 'synthetic-review', lifetimeMs: 30000, observedAt: 1_700_000_000_000, warning: 'Overdue content may be permanently deleted.',
    } });
    if (path.endsWith('/confirm')) { confirmed=true; return Response.json({ ok: true, data: { confirmationRequired: false, fault: null, eligibilityTime: 1_700_000_000_000 } }); }
    return Response.json({ ok: true, data: { confirmationRequired: !confirmed, fault: null, eligibilityTime: confirmed ? 1_700_000_000_000 : null } });
  });
  const ui = harness();
  try {
    ui.render();
    const cleanup = ui.setup();
    await settle();
    let tree = ui.render();
    assert.match(words(tree), /Confirm the clock on this computer before Restore expiry checks/);
    const review = elements(tree).find(item => item.type === Button && item.props.children === 'Review current time');
    assert.ok(review);
    review.props.onClick?.();
    await settle();
    tree = ui.render();
    assert.match(words(tree), /Overdue content may be permanently deleted/);
    const confirm = elements(tree).find(item => item.type === Button && item.props.children === 'Confirm this time and allow overdue purge');
    assert.ok(confirm);
    confirm.props.onClick?.();
    await settle();
    assert.match(words(ui.render()), /Clock confirmed for this zeroOS session/);
    assert.deepEqual(requests.map(item => [new URL(item.url).pathname, item.method]), [
      ['/lifecycle/purge-clock', 'GET'], ['/lifecycle/purge-clock/review', 'POST'], ['/lifecycle/purge-clock', 'GET'], ['/lifecycle/purge-clock/confirm', 'POST'], ['/lifecycle/purge-clock', 'GET'],
    ]);
    assert.equal(requests.every(item => item.credentials === 'include'), true);
    assert.deepEqual(await requests[1].json(), {});
    assert.deepEqual(await requests[3].json(), { token: 'synthetic-review', confirm: true });
    assert.equal(requests[3].headers.get('Content-Type'), 'application/json');
    if (typeof cleanup === 'function') cleanup();
  } finally { ui.restore(); }
});
