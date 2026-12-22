export const PERSONAL_IMAGINE_LIMITS = Object.freeze({
  width:512, height:512, steps:4, images:16, pngBytes:2*1024*1024,
  totalPngBytes:16*1024*1024, storeBytes:24*1024*1024,
});
export type PersonalImage = {id:string; prompt:string; createdAt:number; width:512; height:512; sizeBytes:number;canDelete?:true};
export type PersonalImageEngineState = 'idle'|'starting'|'ready';
export type PersonalGallery = {images:PersonalImage[]; canGenerate:boolean;engineState?:PersonalImageEngineState;canDelete?:true;revision?:number;deletedImageIds?:string[]};
export type PersonalImageRead = PersonalImage & {contentBase64:string; mediaType:'image/png'};

export type PersonalImagineMessage = {
  id:string; role:'user'|'assistant'; content:string; createdAt:number;
  personalImageId?:string;
};
export type PersonalImagineConversation = {
  id:string; title:string; createdAt:number; updatedAt:number;
  personalKind:'imagine'; experience?:'zeroos'; pinned?:boolean;
  state?:'active'|'archived'|'deleted';
  archivedAt?:number; archiveCause?:{kind:'individual'};
  deletedAt?:number; purgeAfter?:number;
  beforeDeleteState?:'active'|'archived'; beforeDeleteArchivedAt?:number;
  beforeDeleteArchiveCause?:{kind:'individual'};
  messages:PersonalImagineMessage[];
};
export type PersonalImagineWorkspace = {
  schemaVersion:9; access:'user'; revision:number; currentId:string;
  conversations:PersonalImagineConversation[]; savedAt:number;
};
export type PersonalImagineEdit =
  | {kind:'append'; messageId:string; text:string; title:string; draft?:{createdAt:number;projectId:null}}
  | {kind:'rename'; title:string}
  | {kind:'pin'; pinned:boolean};
export type PersonalImagineSave = {
  access:'user'; conversationId:string; expectedRevision:number; edit:PersonalImagineEdit;
};
export type PersonalImagineLifecycle = {access:'user';conversationId:string;expectedRevision:number};
/** A turn's UUID is also its generation requestId, so explicit retry survives reload. */
export type PersonalImagineGenerate = {requestId:string;conversationId:string;userMessageId:string};
export type PersonalImagineConversationResult = {image:PersonalImage;workspace:PersonalImagineWorkspace};
