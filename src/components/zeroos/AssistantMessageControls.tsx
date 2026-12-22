import {ImageReplyActions} from './presentation/GeneratedImage';
import {ProtectedDownload} from './ProtectedResource';
import type {ChatMessage} from '@/lib/zeroos/types';
import {assetDownloadUrl,type AssetIdentityState} from '@/lib/zeroos/assetsApi';

export {copyAssistantAnswer} from './presentation/CopyAnswer';

export function AssistantMessageControls({message,assetState}:{
  message:ChatMessage;assetState?:AssetIdentityState|'checking'|'unavailable';
}) {
  return (
    <ImageReplyActions
      message={message}
      download={message.assetId && assetState === 'active' ? (
        <ProtectedDownload href={assetDownloadUrl(message.assetId)} download>Download image</ProtectedDownload>
      ) : undefined}
    />
  );
}
