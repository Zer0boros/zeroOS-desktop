export const MODEL_ROLES = ['chat', 'coding', 'research'] as const;
export type ModelRole = typeof MODEL_ROLES[number];
export type MediaRole = 'vision' | 'image';
export type ImageProfile = `flux2-klein-${'4b'|'9b'}-${'4bit'|'8bit'}-mlx` | 'z-image-turbo-4bit-mflux';
export const LOCAL_IMAGE = 'Local Imagine fine-tune';
export type MediaProfile = ImageProfile | 'qwen3-vl-2b-4bit-mlx';
export type ModelAvailability = 'available' | 'disconnected' | 'changed' | 'unsupported';
export type ModelFit = 'fits' | 'too-large' | 'unknown';

export type ModelFolderView = {
  recheckAfterRestart?: boolean;
  id: string;
  name: string;
  external: boolean;
  builtIn: boolean;
  available: boolean;
};

export type ModelEntryView = {
  id: string;
  folderId: string;
  name: string;
  architecture: string | null;
  mediaRole?: MediaRole;
  localTransformerOffer?: string;
  verifyOnLoad?: boolean;
  parameters: number | null;
  quantizationBits: number | null;
  contextTokens: number | null;
  sizeBytes: number;
  memoryBytes: number | null;
  availability: ModelAvailability;
  fit: ModelFit;
  approved: boolean;
  reapprovalAvailable?: boolean;
  approvalVolumeChanged?: boolean;
};

export type ModelLibraryView = {
  folders: ModelFolderView[];
  models: ModelEntryView[];
  assignments: Record<ModelRole, string | null> & Partial<Record<MediaRole, string | null>>;
  mediaSetupAvailable?: boolean;
  selectionRevision: string;
  autoPick: boolean;
};

export type OmlxInstallationStatus = { installedVersion: string | null };

export type CodingModelChoices = {
  preferenceStatus?: 'default-only' | 'unverified';
  models: Pick<ModelEntryView, 'id' | 'name' | 'availability' | 'fit'>[];
  assignment: string | null;
  override: string | null;
  selectionRevision: string;
  /** Global Coding auto-pick setting. */
  autoPick: boolean;
};

export type ModelLibraryAction =
  | {action: 'choose-folder'}
  | {action: 'remove-folder'; folderId: string}
  | {action: 'approve' | 'remove'; modelId: string}
  | {action: 'approve-local-image'; modelId: string; offer:string}
  | {action: 'assign'; role: ModelRole | MediaRole; modelId: string | null; selectionRevision?: string}
  | {action: 'auto-pick'; enabled: boolean};

export const MODEL_DOES_NOT_FIT = 'This model does not fit on this computer. Choose a smaller model in Settings → Models.';

export type FirstRunChoice = {id:string;name:string;variant:string;revision:string};
export type FirstRunResult =
  | {state:'release-list-unavailable'|'no-qualified-model'|'not-offered'}
  | {state:'offer';offerId:string;digest:string;chat:FirstRunChoice;coding:FirstRunChoice|null;
     choices:{chat:FirstRunChoice[];coding:FirstRunChoice[]}}
  | {state:'saved';chat:'ready'|'cold'|'unknown';reason?:'another-model'|'load-unavailable'|'memory'|'admission'|'too-large'};
