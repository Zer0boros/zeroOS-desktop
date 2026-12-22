import { AppearanceControls } from '../src/components/zeroos/presentation/Appearance';
import React from 'react';
import { MemoryCard, MemoryDetail } from '../src/components/zeroos/presentation/Memory';
import { LibraryRecords, LibraryRecordFrame, LibraryRecordHeader, LibraryToolbar } from '../src/components/zeroos/presentation/Library';
import { ProtectedDownload } from '../src/components/zeroos/ProtectedResource';

// Only expand hook-free presentation components. Keep the key from the parent's list.
const parts = new Set<unknown>([AppearanceControls, MemoryCard, MemoryDetail, LibraryRecords, LibraryRecordFrame,
  LibraryRecordHeader, LibraryToolbar, ProtectedDownload]);
export function expandPresentation(node: React.ReactElement<Record<string, unknown>>) {
  if (!parts.has(node.type)) return node;
  const render = node.type as (props: Record<string, unknown>) => React.ReactElement<Record<string, unknown>>;
  const result = render(node.props);
  return node.key === null ? result : React.cloneElement(result, { key: node.key });
}
