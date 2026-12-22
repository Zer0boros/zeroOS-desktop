import {createServer, type IncomingMessage, type ServerResponse, type Server} from 'node:http';
import type {Plugin, ViteDevServer, PreviewServer} from 'vite';
/** Listener-owned origin selection. No Host or URL can select another surface. */
export function frontendSurfaceAllowed(port:number, host:string|undefined, target:string):boolean {
  if(![8080,8090].includes(port)||host!==`127.0.0.1:${port}`)return false;
  let path:string;try{path=decodeURIComponent(target.split('?')[0]);}catch{return false;}
  if(!path.startsWith('/')||path.includes('\\')||path.includes('%')||path.includes('#')||path.split('/').some(p=>p==='.'||p==='..'))return false;
  const own=port===8080?'/index.html':'/zer0.html';
  return !/\.html(?:\/|$)/i.test(path)||path===own;
}
export function frontendSurfaces():Plugin {
  let secondary:Server|undefined;
  let closing:Promise<void>|undefined;
  const closeSecondary=()=>closing??=new Promise<void>(resolve=>{if(!secondary){resolve();return;}secondary.closeAllConnections();secondary.close(()=>resolve());});
  function attach(server:ViteDevServer|PreviewServer){
    secondary=createServer((req,res)=>{if(!guard(8090,req,res))return;if(req.url?.split('?')[0]==='/')req.url='/zer0.html';server.middlewares(req,res);});
    // Applied before Vite's transform/fallback handlers. MPA mode has no index fallback.
    server.middlewares.use((req,res,next)=>{const port=req.socket.localPort;if(!guard(port??0,req,res))return;next();});
    const primary=server.httpServer as Server|null;
    if(!primary)throw Error('Frontend requires its owned HTTP listener');
    primary.once('listening',()=>{secondary!.listen({host:'127.0.0.1',port:8090,exclusive:true});});
    secondary.on('error',error=>{primary.close();server.config.logger.error(`ZER0 frontend unavailable: ${error.message}`);});
    primary.once('close',()=>{void closeSecondary();});
  }
  function guard(port:number,req:IncomingMessage,res:ServerResponse){
    res.setHeader('Content-Security-Policy',"frame-ancestors 'self'");
    if(frontendSurfaceAllowed(port,req.headers.host,req.url??''))return true;
    res.writeHead(404,{'Cache-Control':'no-store'});res.end();return false;
  }
  return {name:'zeroos-frontend-surfaces',configureServer:attach,configurePreviewServer:attach,closeBundle:closeSecondary};
}
/** Minimal production CSP for the ZER0 document only (not a CSP redesign). The pairing-key bridge is
 * reachable from any script in the trusted main frame, so the built zer0.html refuses inline and foreign
 * script (incl. javascript: URLs and inline handlers from rendered content), plugins, <base> rewriting,
 * every frame (no same-origin iframe can reach window.parent.webkit) and form posts. Workers stay
 * same-origin via script-src. Development (Vite inline preamble) is unchanged. */
export const ZER0_CONTENT_SECURITY_POLICY="script-src 'self'; object-src 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'";
export function zer0ContentSecurityPolicy():Plugin {
  return {name:'zer0-content-security-policy',apply:'build',transformIndexHtml:{order:'pre',handler(html,context){
    if(!context.filename.replaceAll('\\','/').endsWith('/zer0.html'))return html;
    if(/http-equiv=["']?content-security-policy/i.test(html))throw Error('zer0.html already declares a CSP');
    return {html,tags:[{tag:'meta',attrs:{'http-equiv':'Content-Security-Policy',content:ZER0_CONTENT_SECURITY_POLICY},injectTo:'head-prepend'}]};
  }}};
}
