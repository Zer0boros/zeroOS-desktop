import { browseStorageFolder } from "../storageFolderChooser.js";
import * as dataRoot from "../dataRoot.js";
import * as supervisor from "../supervisor.js";
import type { RouteHandler } from "./types.js";

const actions: Record<string, dataRoot.RootChange['action']> = {
  '/config/data-root': 'select', '/data-root/create': 'create',
  '/data-root/adopt': 'adopt', '/data-root/repair': 'repair', '/data-root/move': 'move',
};
export const handle: RouteHandler = async ({ req, res, url, sendJson, readJson, confirmEffect }) => {
  if (req.method === 'POST' && url.pathname === '/data-root/browse') {
    try { sendJson(res, 200, { ok: true, data: await browseStorageFolder() }); }
    catch { sendJson(res, 503, { ok: false, error: { code: 'UNSAFE_PATH', message: 'Folder chooser unavailable. Enter a path manually.' } }); }
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/data-root/configured') {
    const data = await dataRoot.configuredRoot();
    sendJson(res, 200, { ok: true, data });
    return true;
  }
  if (req.method === 'GET' && url.pathname === '/data-root/status') {
    const result = await dataRoot.inspectCandidate(url.searchParams.get('path') ?? '');
    sendJson(res, result.ok ? 200 : 400, result);
    return true;
  }
  const action = actions[url.pathname];
  if (req.method !== 'POST' || !action) return false;
  const body = await readJson(req);
  const root = typeof body.path === 'string' ? body.path.trim() : '';
  const from = typeof body.from === 'string' ? body.from.trim() : '';
  const to = typeof body.to === 'string' ? body.to.trim() : '';
  if ((action !== 'repair' && action !== 'move' && !root) || (action === 'move' && (!from || !to))) {
    sendJson(res, 400, { ok: false, error: { message: 'A dataRoot path is required.' } });
    return true;
  }
  if (action === 'move' && body.confirm !== true) {
    sendJson(res, 400, { ok: false, code: 'ZEROOS-DATA-ROOT-CONFIRM-001', error: { message: 'Moving the data root requires explicit confirmation.' } });
    return true;
  }
  const result = await supervisor.changeDataRoot({ action, path: root, from, to, expectedConfiguredIdentity: typeof body.expectedConfiguredIdentity === 'string' ? body.expectedConfiguredIdentity : undefined }, confirmEffect);
  sendJson(res, result.ok ? 200 : result.error.code === 'MOVE_CONFLICT' ? 409 : 400,
    result.ok && action === 'select'
      ? { ok: true, data: { dataRoot: result.data.path, layoutVersion: dataRoot.LAYOUT_VERSION } }
      : result);
  return true;
};
