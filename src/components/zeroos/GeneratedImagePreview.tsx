import {GeneratedImageButton,GENERATED_IMAGE_BITMAP_CLASS} from './presentation/GeneratedImage';
import { ProtectedImage, useAccessAllowedAgain } from './ProtectedResource';
"use client";

import { useState } from "react";
import { assetUrl, type AssetIdentityState } from "@/lib/zeroos/assetsApi";
import { HistoricalAssetNotice } from "./HistoricalAssetNotice";

type GeneratedImagePreviewProps = {
  assetId?: string;
  imageUrl?: string;
  assetState?: AssetIdentityState | "checking" | "unavailable";
  onOpen: (src: string) => void;
};

export function GeneratedImagePreview(props: GeneratedImagePreviewProps) {
  const source = props.assetId ? assetUrl(props.assetId) : props.imageUrl ?? "";
  const [failedSource, setFailedSource] = useState<string | null>(null);
  // Fixpack B-1: a failure is not kept across a recheck; once access is allowed again the image is re-read.
  useAccessAllowedAgain(() => setFailedSource(null));

  return <GeneratedImagePreviewView {...props} failed={failedSource === source}
    onError={() => setFailedSource(source)} />;
}

export function GeneratedImagePreviewView({ assetId, imageUrl, assetState, failed, onOpen, onError }:
  GeneratedImagePreviewProps & { failed: boolean; onError: () => void }) {
  if (assetId && assetState !== "active") {
    return <HistoricalAssetNotice state={assetState ?? "checking"} inlineCopyPresent={Boolean(imageUrl)} />;
  }

  const source = assetId ? assetUrl(assetId) : imageUrl ?? "";
  if (!source || failed) {
    return <p role="status" className="zero-chat-notice text-xs text-subtle">Generated image preview unavailable.</p>;
  }

  return (
    <GeneratedImageButton onOpen={() => onOpen(source)}>
      <ProtectedImage src={source} alt="Generated image" onError={onError}
        className={GENERATED_IMAGE_BITMAP_CLASS} />
    </GeneratedImageButton>
  );
}
