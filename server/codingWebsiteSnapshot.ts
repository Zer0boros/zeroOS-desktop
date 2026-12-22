import {posix} from 'node:path';

export const WEBSITE_COPY_LIMITS=Object.freeze({files:64,bytes:4*1024*1024});
export type WebsiteFile=Readonly<{path:string;bytes:Buffer;sha256:string}>;
export type WebsiteSnapshot=Readonly<{entry:'index.html';files:readonly WebsiteFile[]}>;

const extensions=new Set(['.html','.css','.js','.mjs','.json','.svg','.png','.jpg','.webp','.gif','.ico','.woff2']);
const textExtensions=new Set(['.html','.css','.js','.mjs','.json','.svg']);
export function isWebsiteAsset(name:string){return extensions.has(posix.extname(name).toLowerCase());}
export function isWebsiteText(name:string){return textExtensions.has(posix.extname(name).toLowerCase());}

/** Reject aliases that may resolve to a different name on macOS volumes. */
export function websitePathParts(name:string){
 const parts=name.split('/');
 if(name.length>1024||parts.length>16||parts.some(part=>!/^[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/.test(part)||part.endsWith('.')))
  throw Error('The website has an unsupported file path.');
 return parts;
}
