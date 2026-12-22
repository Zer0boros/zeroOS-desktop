import * as React from 'react';
import * as Shell from '../src/components/zeroos/presentation/Shell';
import * as Chat from '../src/components/zeroos/presentation/Chat';
import {GeneratedImageButton,GeneratedImageDialog,GeneratedImageDialogFrame,ImageReplyActions} from '../src/components/zeroos/presentation/GeneratedImage';
import * as Library from '../src/components/zeroos/presentation/Library';
// Expand only extracted, hook-free presentation. Stateful owners remain under each test's existing harness.
const pure=new Set<unknown>([...Object.values(Shell),...Object.values(Chat),...Object.values(Library),GeneratedImageButton,GeneratedImageDialogFrame,ImageReplyActions].filter(v=>typeof v==='function'&&v!==Shell.NavButton&&v!==Shell.CollapseHead));
export function expandPresentation(node:React.ReactElement):React.ReactNode|null {
 if(node.type===GeneratedImageDialog)return GeneratedImageDialogFrame(node.props as Parameters<typeof GeneratedImageDialogFrame>[0]);
 return pure.has(node.type)?(node.type as (props:unknown)=>React.ReactNode)(node.props):null;
}
