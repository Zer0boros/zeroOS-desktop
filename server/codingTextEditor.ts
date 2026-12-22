import {execFile} from 'node:child_process';

/** The system opener owns the temporary text document created from stdin. It receives no project path. */
export function dispatchCodingTextEditor(text:string,check:()=>void):Promise<void>{
 if(Buffer.byteLength(text)>65536||text.includes('\0'))throw Error('This file is unavailable as a text copy.');
 check();
 return new Promise((resolve,reject)=>{
  const child=execFile('/usr/bin/open',['-f','-b','com.apple.TextEdit'],{timeout:5000,maxBuffer:8192},error=>{
   if(error)reject(Error('TextEdit did not confirm the open request.'));
   else resolve();
  });
  child.stdin?.on('error',()=>reject(Error('TextEdit could not receive the source copy.')));
  child.stdin?.end(text,'utf8');
 });
}
