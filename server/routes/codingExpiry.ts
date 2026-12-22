import {checkIdentityBodyBytes} from '../identityHttp.js';
/** Internal authenticated Owner control, never a model tool/general delete endpoint. */
import type { RouteHandler } from './types.js';
import {isThreadExpiryRoute} from './codingExpiryRoute.js';
import { validateSessionCredential } from '../requestGuard.js';
import { workspaceObject, workspaceId } from '../codingWorkspaceForms.js';
import { previewThreadExpiry, confirmThreadExpiry, retryThreadExpiry } from '../codingWorkspaceExpiry.js';
export const handle: RouteHandler = async ({ req, res, url, sessionSecret, sendJson, confirmEffect }) => {
    if (!isThreadExpiryRoute(req.method,url))
        return false;
    if (!validateSessionCredential(req.headers, sessionSecret).ok) {
        sendJson(res, 401, { ok: false, code: 'THREAD_EXPIRY_AUTHORITY_DENIED' });
        return true;
    }
    try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const c of req) {
            const b = Buffer.from(c);
            size += b.length;
            if (size > 4096)
                throw new Error('THREAD_EXPIRY_BODY_INVALID');
            chunks.push(b);
        }
        checkIdentityBodyBytes(req,Buffer.concat(chunks));
        const preview = url.pathname.endsWith('/preview'), retry = url.pathname.endsWith('/retry');
        const body = workspaceObject(JSON.parse(Buffer.concat(chunks).toString('utf8')), preview ? ['threadId'] : retry ? ['threadId', 'operationId', 'consent'] : ['ticket', 'operationId', 'consent']);
        let result: unknown;
        if (preview) {
            workspaceId(body.threadId);
            result = await previewThreadExpiry(String(body.threadId), sessionSecret);
        }
        else {
            if (body.consent !== true || typeof body.operationId !== 'string')
                throw new Error('THREAD_EXPIRY_AUTHORITY_DENIED');
            if (retry) {
                workspaceId(body.threadId);
                result = await retryThreadExpiry({ threadId: String(body.threadId), operationId: body.operationId, consent: true }, sessionSecret, confirmEffect);
            }
            else {
                if (typeof body.ticket !== 'string')
                    throw new Error('THREAD_EXPIRY_BODY_INVALID');
                result = await confirmThreadExpiry({ ticket: body.ticket, operationId: body.operationId, consent: true }, sessionSecret, confirmEffect);
            }
        }
        sendJson(res, 200, { ok: true, data: result });
    }
    catch (e) {
        const message = e instanceof Error ? e.message : 'THREAD_EXPIRY_REFUSED';
        sendJson(res, 409, { ok: false, code: message.split(':')[0], error: { message } });
    }
    return true;
};
