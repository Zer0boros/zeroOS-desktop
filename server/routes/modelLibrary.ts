import { MAX_CONVERSATION_ID_LENGTH } from '../../shared/contracts/conversationExperience.js';
import { releaseVariants } from '../firstRunVariants.js';
import { CodingDeveloperToolsError, verifiedCodingGit } from '../codingDeveloperTools.js';
import { readConfig } from '../config.js';
import { conversationPartitionAccess } from '../contentPartition.js';
import { parseConversationAccess, servingConversations } from '../conversations.js';
import { rootIdentity } from '../lifecycleStoreIO.js';
import { getCodingModelChoices, getModelLibrary, ModelLibraryError, resolveApprovedModel, setCodingModelOverride, updateModelLibrary } from '../modelLibrary.js';
import { ModelTesterInputError } from '../modelTester.js';
import { modelTester } from '../modelTesterRuntime.js';
import { externalOmlxVersion } from '../omlx/nativeLaunch.js';
import { CONTENT_UI_ORIGIN, TRUSTED_UI_ORIGIN } from '../requestGuard.js';
import { reconcileCodingModelPreferences, studioModelScope } from '../roleModels.js';
import { checkRuntimeRelease, inspectRuntimePrerequisite } from '../runtimePrerequisites.js';
import type { RouteHandler } from './types.js';


function exact(value: Record<string, unknown>, fields: readonly string[]) {
  return Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
}

export const handleModelLibrary: RouteHandler = async context => {
  const {req, res, url, readJson, sendJson} = context;
  const coding = url.pathname === '/conversations/models';
  const testing = url.pathname === '/model-library/tester';
  if (!coding && !testing && url.pathname !== '/model-library') return false;
  const prerequisite = coding || testing ? undefined : url.search === '?prerequisite=mlx' ? 'mlx'
    : url.search === '?prerequisite=omlx' ? 'omlx' : undefined;
  const releaseCheck = coding || testing ? undefined : url.search === '?check-prerequisite=mlx' ? 'mlx'
    : url.search === '?check-prerequisite=omlx' ? 'omlx' : undefined;
  if (req.method !== 'GET' && req.method !== 'POST' && !prerequisite && !releaseCheck) return false;

  const localAdmin = context.modelLibraryAdminAdmission;
  const check = () => {
    if (!context.checkUploadAdmission || req.aborted || res.destroyed) throw new Error('Model settings access ended.');
    context.checkUploadAdmission();
    context.contentScope?.check();
    if (!coding) localAdmin?.check();
  };
  if (!context.checkUploadAdmission || req.headers.origin !== (coding ? CONTENT_UI_ORIGIN : TRUSTED_UI_ORIGIN)
    || (coding ? context.contentScope?.principal !== 'studio' : !localAdmin)) {
    sendJson(res, 403, {ok:false,error:{message:'Open Models on this computer to continue.'}});
    return true;
  }
  if ((prerequisite || releaseCheck) && req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendJson(res, 405, {ok:false,error:{message:'Prerequisites can only be viewed from Settings.'}});
    return true;
  }

  try {
    check();
    const body = req.method === 'POST' ? await readJson(req) : undefined;
    check();
    let data: unknown;
    if (coding) {
      if (url.searchParams.get('experience') !== 'zer0'
        || [...url.searchParams.keys()].some(key => !['experience', 'access', 'conversationId'].includes(key))
        || new Set(url.searchParams.keys()).size !== [...url.searchParams.keys()].length
        || (body && (!exact(body, ['access', 'conversationId', 'modelId', 'selectionRevision']) || [...url.searchParams.keys()].length !== 1))) {
        throw new ModelLibraryError('Choose a model from the Coding chat.');
      }
      const access = parseConversationAccess(body ? body.access : url.searchParams.get('access'));
      const conversationId = body ? body.conversationId : url.searchParams.get('conversationId') ?? undefined;
      if ((body || conversationId !== undefined)
        && (typeof conversationId !== 'string' || conversationId.length === 0 || conversationId.length > MAX_CONVERSATION_ID_LENGTH)) {
        throw new ModelLibraryError('Choose an active Coding chat.');
      }
      const partition = conversationPartitionAccess(context.contentScope!);
      if (partition.root !== (await readConfig()).dataRoot) throw new Error('Coding workspace changed.');
      const root = await rootIdentity(partition.root);
      const scopeKey = studioModelScope(root);
      const checkScope = () => {
        check();
        if (studioModelScope(root) !== scopeKey) throw new ModelLibraryError('The Coding workspace changed.');
      };
      if (typeof conversationId === 'string') {
        const {conversations} = await servingConversations(access, 'active');
        if (!conversations.some(row => row.id === conversationId && row.experience === 'zer0')) {
          throw new ModelLibraryError('Choose an active Coding chat.');
        }
      }
      if (body && typeof conversationId === 'string') {
        if (body.modelId !== null && typeof body.modelId !== 'string') throw new ModelLibraryError('Choose an approved model.');
        if (typeof body.selectionRevision !== 'string' || !/^[a-f0-9]{64}$/.test(body.selectionRevision)) {
          throw new ModelLibraryError('Model settings changed. Reload Models and choose again.');
        }
        data = await setCodingModelOverride(access, conversationId, body.modelId, checkScope, scopeKey, body.selectionRevision);
      } else data = await getCodingModelChoices(access, typeof conversationId === 'string' ? conversationId : undefined, scopeKey);
      checkScope();
    } else if (prerequisite) {
      data = await inspectRuntimePrerequisite(prerequisite);
    } else if (releaseCheck) {
      data = await checkRuntimeRelease(releaseCheck);
    } else if (!testing && req.method === 'GET' && url.search === '?status=omlx') {
      data = {installedVersion: await externalOmlxVersion().catch(() => null)};
    } else if (url.search) throw new ModelLibraryError('Model settings request is invalid.');
    else if (!testing && body?.action === 'offer') {
      const preferred = exact(body, ['action','chatId','codingId']) && typeof body.chatId === 'string'
        && /^[a-f0-9]{64}$/.test(body.chatId) && (body.codingId === null || typeof body.codingId === 'string'
        && /^[a-f0-9]{64}$/.test(body.codingId)) ? {chatId:body.chatId,codingId:body.codingId} : undefined;
      if (!preferred && !exact(body,['action'])) throw new ModelLibraryError('Request the setup offer again from Models.');
      const catalog = releaseVariants();
      if (!catalog) data = {state:'release-list-unavailable'};
      else if (!catalog.variants.length) data = {state:'no-qualified-model'};
      else {
        const {firstRunServiceEpoch} = await import('../supervisor.js');
        const {firstRunOffer} = await import('../modelLibrary.js');
        const epoch = firstRunServiceEpoch();
        data = epoch ? await firstRunOffer(localAdmin!, () => {
          check();
          if (epoch !== firstRunServiceEpoch()) throw new ModelLibraryError('The model offer changed. Review it again.');
        }, epoch,preferred) : {state:'not-offered'};
      }
    } else if (!testing && body?.action === 'confirm-offer') {
      if (!exact(body,['action','offerId','digest']) || typeof body.offerId !== 'string'
          || !/^[a-f0-9-]{36}$/.test(body.offerId) || typeof body.digest !== 'string' || !/^[a-f0-9]{64}$/.test(body.digest)) {
        throw new ModelLibraryError('Request the setup offer again from Models.');
      }
      const {withFirstRunTransition} = await import('../supervisor.js');
      const {confirmFirstRun} = await import('../modelLibrary.js');
      const {offerId,digest} = body;
      data = {state:'saved',...await withFirstRunTransition((epoch,guard) => confirmFirstRun(localAdmin!,check,epoch,offerId,digest,guard))};
    }
    else if (!testing) {
      if (body?.action === 'assign' && (typeof body.selectionRevision !== 'string' || !/^[a-f0-9]{64}$/.test(body.selectionRevision))) {
        throw new ModelLibraryError('Model settings changed. Reload Models and choose again.');
      }
      const view = body ? await updateModelLibrary(body, check) : await getModelLibrary();
      if (body?.action === 'remove' || body?.action === 'remove-folder' || body?.action === 'assign' && body.role === 'coding') {
        reconcileCodingModelPreferences(new Set(view.models.filter(model => model.approved).map(model => model.id)),
          body.action === 'assign' ? view.assignments.coding : undefined);
      }
      data = view;
    }
    else if (!body) data = await modelTester().view();
    else if (body.action === 'start' && exact(body, ['action', 'modelIds'])) {
      const ids = body.modelIds;
      if (!Array.isArray(ids) || ids.length === 0 || ids.length > 8 || !ids.every(id => typeof id === 'string')) {
        throw new ModelTesterInputError('Choose one or more approved models to test.');
      }
      for (const id of ids) { await resolveApprovedModel(id); check(); }
      await verifiedCodingGit();
      check();
      data = modelTester().start(ids);
    } else if (body.action === 'stop' && exact(body, ['action', 'runId'])) {
      data = {stopping: modelTester().stop(body.runId)};
    } else throw new ModelTesterInputError('Choose a valid Model Tester action.');
    check();
    sendJson(res, 200, {ok:true,data});
  } catch (error) {
    const message = error instanceof ModelLibraryError || error instanceof ModelTesterInputError || error instanceof CodingDeveloperToolsError
      ? error.message : 'The model request could not be completed. Try again from this computer.';
    sendJson(res, 409, {ok:false,error:{message}});
  }
  return true;
};
