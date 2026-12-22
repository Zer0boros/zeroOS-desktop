import { INSTALLATION_DIAGNOSTICS_PATH } from '../../shared/contracts/installationDiagnostics.js';
import { readRecentStudioReplyFailures } from '../chatRequests.js';
import { collectInstallationDiagnostics } from '../installationDiagnostics.js';
import { CONTENT_UI_ORIGIN } from '../requestGuard.js';
import * as supervisor from '../supervisor.js';
import type { RouteHandler } from './types.js';

function observe() {
  const status = supervisor.status();
  const runtime = status.runtime;
  return {
    lifecycle:status.lifecycle,
    startupErrors:status.bootStages.filter(stage=>stage.state==='failed').length,
    models:{chat:runtime.loaded,codingService:status.codingInference.status,
      vision:runtime.visionLoaded??null,image:runtime.imageLoaded??null},
  };
}

export function createInstallationDiagnosticsHandler(read = collectInstallationDiagnostics): RouteHandler {
  return async ({req,res,url,sendJson,installationDiagnosticsAdmission}) => {
    if (url.pathname!==INSTALLATION_DIAGNOSTICS_PATH) return false;
    if (req.method!=='GET') {
      res.setHeader('Allow','GET');
      sendJson(res,405,{ok:false});
      return true;
    }
    const authority = installationDiagnosticsAdmission;
    if (!authority || url.search || req.headers.origin!==CONTENT_UI_ORIGIN) {
      sendJson(res,403,{ok:false});
      return true;
    }
    try {
      authority.check();
      const data = await read(authority,observe,readRecentStudioReplyFailures);
      authority.check();
      sendJson(res,200,{ok:true,data});
    } catch {
      sendJson(res,409,{ok:false});
    }
    return true;
  };
}

export const handleInstallationDiagnostics = createInstallationDiagnosticsHandler();
