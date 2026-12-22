import {BUILD_HTML_PREVIEW_DISABLED} from '../shared/buildObservation.js';
type Runner = (file: string, args: string[], options: {timeout: number; maxBuffer: number; encoding: 'utf8'}) => Promise<{stdout: string}>;
/** Legacy entry points are retained only to refuse. No file read, checkpoint,
 * native dispatch or external-opener fallback is permitted after Run24. */
export function createBuildPreviewOpener(_run?: Runner, _platform = process.platform) {
  return async (_input: {worktree: string; checkpoint: () => Promise<void>}): Promise<never> => {
    throw new Error(BUILD_HTML_PREVIEW_DISABLED);
  };
}
export const openBuildPreview = createBuildPreviewOpener();
