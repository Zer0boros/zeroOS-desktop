import { importedSkills, ImportedSkillError } from '../importedSkills.js';
import { TRUSTED_UI_ORIGIN } from '../requestGuard.js';
import type { RouteHandler } from './types.js';

export const handleImportedSkills: RouteHandler = async context => {
  const { req, res, url, readJson, sendJson, importedSkillAdmission, checkUploadAdmission } = context;
  if (url.pathname !== '/tools/imported-skills') return false;
  if (req.headers.origin !== TRUSTED_UI_ORIGIN || !importedSkillAdmission || !checkUploadAdmission) {
    sendJson(res, 403, { ok: false, error: { message: 'Open Settings on this computer to manage imported skills.' } });
    return true;
  }
  if (url.search || (req.method !== 'GET' && req.method !== 'POST')) {
    sendJson(res, 400, { ok: false, error: { message: 'The imported skills request is invalid.' } });
    return true;
  }
  const check = () => {
    checkUploadAdmission();
    importedSkillAdmission.check();
  };
  try {
    check();
    const body = req.method === 'POST' ? await readJson(req) : undefined;
    if (req.method === 'POST' && (!body || typeof body !== 'object' || Array.isArray(body)))
      throw new ImportedSkillError('The imported skills request is invalid.');
    check();
    const owner = importedSkillAdmission.owner;
    const data = !body
      ? importedSkills.list(check)
      : body.action === 'preview' && Object.keys(body).length === 1
        ? await importedSkills.preview(owner, check)
        : await importedSkills.change(body, owner, check);
    check();
    sendJson(res, 200, { ok: true, data });
  } catch (error) {
    const message = error instanceof ImportedSkillError ? error.message : 'Imported skills are unavailable.';
    sendJson(res, 409, { ok: false, error: { message } });
  }
  return true;
};
