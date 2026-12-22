import { isPersonalDocumentId } from './personalLibrary.js';
import type { PersonalTool } from './personalManagement.js';

/** The grant revision is part of the signed URL. Only concrete service operations belong here. */
export function parsePersonalToolRoute(method: string, target: string): { tool: PersonalTool; path: string; revision: number } | null {
  const match = /^([^?#]+)\?grant=(0|[1-9][0-9]{0,15})$/.exec(target);
  if (!match) return null;
  const [, path, value] = match;
  const revision = Number(value);
  if (!Number.isSafeInteger(revision)) return null;
  if ((method === 'GET' && (path === '/library' || path.startsWith('/library/') && isPersonalDocumentId(path.slice(9)))) ||
      (method === 'POST' && ['/library/upload','/library/delete'].includes(path))) return { tool:'library', path, revision };
  if ((method === 'GET' && path === '/memory') ||
      (method === 'POST' && ['/memory/create','/memory/update','/memory/archive'].includes(path))) return { tool:'memory', path, revision };
  if ((method === 'GET' && path === '/biovault') ||
      (method === 'POST' && ['/biovault/profile','/biovault/measurement'].includes(path))) return { tool:'biovault', path, revision };
  if ((method === 'GET' && (path === '/imagine' || path === '/imagine/conversations' || path.startsWith('/imagine/') && isPersonalDocumentId(path.slice(9)))) ||
      (method === 'POST' && ['/imagine/generate','/imagine/images/delete','/imagine/conversations/save','/imagine/conversations/archive','/imagine/conversations/delete','/imagine/conversations/restore'].includes(path))) return { tool:'imagine', path, revision };
  return null;
}
