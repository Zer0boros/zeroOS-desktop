import assert from 'node:assert/strict';
import {mock} from 'node:test';
import {revalidateStudioAccess, studioAccess} from '../../src/lib/zeroos/studioAccess';

export async function establishAttachmentSession() {
  const request = mock.method(globalThis, 'fetch', async (input: RequestInfo | URL) => {
    switch (new URL(String(input)).pathname) {
      case '/session': return new Response(null, {status: 204});
      case '/health': return Response.json({ok: true, service: 'zeroos-supervisor-api'});
      case '/identity/context': return Response.json({data: {status: 'ready', context: {
        account: 'studio', sessionId: 's_attachment_fixture', context: 'content',
        subcontexts: {content: true, admin: false}, writer: 'ok',
      }}});
      default: throw new Error('Unexpected request during fixture setup');
    }
  });
  try {
    await revalidateStudioAccess();
    assert.equal(studioAccess.get().phase, 'allowed');
  } finally { request.mock.restore(); }
}
