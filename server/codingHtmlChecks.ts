import {parse, version, type Node} from 'acorn';

/** Existing lockfile/qualified-release parser, never project-local tooling. */
const PARSER_VERSION = '8.18.0';
const LIMIT = 256 * 1024;
type Evidence = {label:string;ok:boolean;detail:string};
type Ast = Node & { [key:string]: any };
type Script = {text:string;module:boolean;line:number};
type Document = {scripts:Script[];handlers:string[];external:number;scriptSources:string[];hasBase:boolean;inert:number;limited:string[]};
const jsTypes = new Set(['', 'text/javascript','application/javascript','text/ecmascript','application/ecmascript',
  'application/x-javascript','application/x-ecmascript','text/javascript1.0','text/javascript1.1','text/javascript1.2',
  'text/javascript1.3','text/javascript1.4','text/javascript1.5','text/jscript','text/livescript','text/x-javascript','text/x-ecmascript']);
const lineAt=(text:string,index:number)=>text.slice(0,index).split('\n').length;
function scan(html:string):Document {
  if (Buffer.byteLength(html)>LIMIT) throw new Error('HTML exceeds the supported 256 KiB static-check limit.');
  const result:Document={scripts:[],handlers:[],external:0,scriptSources:[],hasBase:false,inert:0,limited:[]};
  let pos=0, templateDepth=0;
  while(pos<html.length){
    const start=html.indexOf('<',pos);if(start<0)break;
    if(html.startsWith('<!--',start)){const end=html.indexOf('-->',start+4);if(end<0)throw new Error('Unterminated HTML comment; script extraction unavailable.');pos=end+3;continue;}
    if (/^<!doctype\s/i.test(html.slice(start))) {
      let end=start+2,quote='';
      for(;end<html.length;end++){const c=html[end];if(quote){if(c===quote)quote='';}else if(c==='"'||c==="'")quote=c;else if(c==='>')break;}
      if(end===html.length)throw new Error('Unterminated doctype; script extraction unavailable.');
      pos=end+1;continue;
    }
    if(html.startsWith('<!',start)||html.startsWith('<?',start))throw new Error('Unsupported HTML declaration; script extraction unavailable.');
    // HTML starts a tag immediately after < or </. Read the full name up
    // to an HTML delimiter so ordinary text and script-like names stay inert.
    const head=/^<(\/?)([a-z][^\t\n\f\r />]*)/i.exec(html.slice(start));
    if(!head){pos=start+1;continue;}
    let end=start+head[0].length,quote='';
    for(;end<html.length;end++){const c=html[end];if(quote){if(c===quote)quote='';}else if(c==='"'||c==="'")quote=c;else if(c==='>')break;}
    if(end===html.length)throw new Error('Unterminated HTML tag; script extraction unavailable.');
    const name=head[2].toLowerCase(),closing=!!head[1];pos=end+1;
    if(name==='svg'||name==='math')throw new Error('Foreign HTML namespaces are outside supported script extraction.');
    if(name==='template'){templateDepth+=closing?-1:1;if(templateDepth<0)throw new Error('Unbalanced template; script extraction unavailable.');continue;}
    if(closing)continue;
    const attrs=new Map<string,string>();let tail=html.slice(start+head[0].length,end);
    while(tail.trim()&&tail.trim()!=='/'){
      const attr=/^\s*([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/.exec(tail);
      if(!attr)throw new Error('Unsupported HTML attribute syntax; script extraction unavailable.');
      const key=attr[1].toLowerCase();if(!attrs.has(key))attrs.set(key,attr[2]??attr[3]??attr[4]??'');tail=tail.slice(attr[0].length);
    }
    if(!templateDepth && name==='base' && attrs.has('href'))result.hasBase=true;
    if(!templateDepth)for(const [key,value]of attrs)if(/^on[a-z]+$/.test(key)){
      if(value.includes('&'))result.limited.push('Entity-encoded inline handlers NOT CHECKED.');else result.handlers.push(value);
    }
    // HTML raw-text/RCDATA elements do not contain active child script tags.
    if(['script','style','textarea','title','xmp','iframe','noembed','noframes','noscript','plaintext'].includes(name)){
      if(name==='plaintext')break;
      const close=new RegExp(`</${name}(?=[\\s/>])[^>]*>`,'ig');close.lastIndex=pos;const match=close.exec(html);
      if(!match)throw new Error(`Unterminated ${name}; script extraction unavailable.`);
      const text=html.slice(pos,match.index),line=lineAt(html,pos);pos=close.lastIndex;
      if(name!=='script'||templateDepth)continue;
      const type=(attrs.get('type')??'').trim().toLowerCase();
      if(type.includes('&')||attrs.has('language')&&!attrs.has('type'))throw new Error('Encoded script type or legacy language attribute is outside supported extraction.');
      const module=type==='module';
      if(!module&&!jsTypes.has(type)){result.inert++;continue;}
      if(attrs.has('src')){
        result.external++;
        if(!attrs.has('nomodule'))result.scriptSources.push(attrs.get('src')!.trim());
        continue;
      }
      if(attrs.has('nomodule')){result.limited.push('nomodule script behavior NOT CHECKED.');continue;}
      // Escaped/double-escaped script tokenizer states need a full HTML parser.
      if(text.includes('<!--')&&/<script[\s/>]/i.test(text))throw new Error('HTML escaped script tokenizer state is outside supported extraction.');
      result.scripts.push({text,module,line});
    }
  }
  if(templateDepth)throw new Error('Unbalanced template; script extraction unavailable.');
  return result;
}
function ast(text:string,module:boolean):Ast {
  return parse(text,{ecmaVersion:2025,sourceType:module?'module':'script',locations:true}) as Ast;
}
function walk(node:Ast,visit:(node:Ast)=>void){
  visit(node);
  for(const value of Object.values(node)){
    if(Array.isArray(value)){for(const child of value)if(child&&typeof child.type==='string')walk(child,visit);}
    else if(value&&typeof value==='object'&&typeof value.type==='string')walk(value,visit);
  }
}
/** Narrow structural check, not name resolution or browser execution. Explicit
 * global bridges/classic providers suppress the module-private diagnostic. */
// Inline-handler environments also contain browser/element/form bindings.
// These calls are ambiguous and must never be rejected as module-private.
const handlerProviders = new Set([...Object.getOwnPropertyNames(globalThis),
  'alert','confirm','prompt','print','focus','blur','open','close','stop','find',
  'scroll','scrollTo','scrollBy','moveTo','moveBy','resizeTo','resizeBy','matchMedia',
  'getComputedStyle','getSelection','requestAnimationFrame','cancelAnimationFrame',
  'requestIdleCallback','cancelIdleCallback','createImageBitmap',
  'click','submit','requestSubmit','reset','select','checkValidity','reportValidity',
  'addEventListener','removeEventListener','dispatchEvent','postMessage',
  'append','prepend','remove','replaceWith','replaceChildren','before','after',
  'querySelector','querySelectorAll','getAttribute','setAttribute','removeAttribute',
  'toggleAttribute','insertAdjacentHTML','insertAdjacentElement','insertAdjacentText',
  'contains','closest','matches','getBoundingClientRect','scrollIntoView',
  'requestFullscreen','requestPointerLock','setPointerCapture','releasePointerCapture',
]);
function moduleHandlers(doc:Document,trees:Ast[]):string[] {
  if(doc.external||doc.scripts.some(s=>!s.module))return [];
  const local=new Set<string>(),published=new Set<string>();let dynamicGlobal=false;
  for(const tree of trees){
    for(const node of tree.body){
      const declaration=node.type==='ExportNamedDeclaration'?node.declaration:node;
      if(declaration?.type==='FunctionDeclaration'&&declaration.id)local.add(declaration.id.name);
    }
    walk(tree,node=>{
      if(node.type==='MemberExpression'&&node.object.type==='Identifier'&&['window','globalThis','self'].includes(node.object.name)){
        const name=!node.computed?node.property.name:node.property.type==='Literal'?node.property.value:null;
        if(typeof name==='string')published.add(name);else dynamicGlobal=true;
      }
      if(node.type==='CallExpression'&&node.callee.type==='MemberExpression'&&node.callee.object.name==='Object'
        &&node.callee.property.name==='assign'&&['window','globalThis','self'].includes(node.arguments[0]?.name)){
        if(node.arguments.slice(1).every((arg:Ast)=>arg.type==='ObjectExpression'))for(const arg of node.arguments.slice(1))for(const prop of arg.properties){
          if(prop.type==='SpreadElement'||prop.computed)dynamicGlobal=true;else published.add(prop.key.name??prop.key.value);
        }else dynamicGlobal=true;
      }
      if(node.type==='CallExpression'&&node.callee.type==='Identifier'&&['eval','Function'].includes(node.callee.name))dynamicGlobal=true;
    });
  }
  if(dynamicGlobal)return [];
  const missing=new Set<string>();
  for(const handler of doc.handlers){
    // Only bare calls are supported; arbitrary inline programs are not resolved.
    let tree:Ast;try{tree=ast(handler,false);}catch{continue;}
    if(tree.body.length!==1)continue;
    const call=tree.body[0].expression;
    if(call?.type==='CallExpression'&&call.callee.type==='Identifier'&&local.has(call.callee.name)&&!published.has(call.callee.name)&&!handlerProviders.has(call.callee.name))missing.add(call.callee.name);
  }
  return [...missing];
}
// Only the initial ZER0 scaffold supplies a complete inventory. Match plain
// path segments against captured file names without opening or executing them.
const scriptPath = /^(?:[a-zA-Z0-9_-][a-zA-Z0-9._-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9._-]*\.[cm]?js$/u;
function missingScriptPath(relative:string,doc:Document,files?:ReadonlySet<string>):Evidence|undefined {
  if (!files || doc.hasBase || !doc.scriptSources.length || !/^app\/index\.html?$/u.test(relative) || !files.has(relative)) return;
  const folded = new Set(Array.from(files, file=>file.toLowerCase()));
  const alternatives = new Map<string,string|null>();
  for (const file of files) {
    if (!file.startsWith('app/')) continue;
    const path = file.slice(4);
    const name = path.slice(path.lastIndexOf('/')+1).toLowerCase();
    alternatives.set(name, alternatives.has(name) ? null : path);
  }
  for (const src of doc.scriptSources) {
    const path = src.split(/[?#]/u,1)[0].replace(/^\.\//u,'');
    if (!scriptPath.test(path) || folded.has('app/'+path.toLowerCase())) continue;
    // Keep the specific duplicated app/ repair. For other missing links,
    // require a unique generated script with the same exact filename.
    const name = path.slice(path.lastIndexOf('/')+1);
    const target = path.startsWith('app/') && files.has(path) ? path.slice(4) : alternatives.get(name.toLowerCase());
    if (!target || !scriptPath.test(target) || target.slice(target.lastIndexOf('/')+1)!==name) continue;
    return {label:'HTML script path · ' + relative, ok:false,
      detail:'The script path in ' + relative + ' points to missing app/' + path +
        '. Use ' + target + ' relative to the page and keep any query or fragment. Static check only. Browser behavior NOT TESTED.'};
  }
}
export function checkHtmlStatic(relative:string,html:string,freshFiles?:ReadonlySet<string>):Evidence[] {
  const label=`HTML script syntax · ${relative}`;
  try{
    if(version!==PARSER_VERSION)throw new Error(`Pinned Acorn ${PARSER_VERSION} is unavailable.`);
    const doc=scan(html),trees:Ast[]=[];
    const pathFailure = missingScriptPath(relative,doc,freshFiles);
    if (pathFailure) return [pathFailure];
    for(const script of doc.scripts){
      try{trees.push(ast(script.text,script.module));}
      catch(error){if(!(error instanceof SyntaxError))throw error;return [{label,ok:false,detail:`${script.module?'Module':'Classic'} script at HTML line ${script.line}: ${error instanceof Error?error.message:'syntax error'}. Correct this script before FINAL. Static parsing only; application behavior NOT TESTED.`}];}
    }
    const classics=doc.scripts.filter(s=>!s.module);
    if(classics.length>1){
      try{ast(';\n'+classics.map(s=>s.text).join('\n;\n'),false);}
      catch(error){if(!(error instanceof SyntaxError))throw error;return [{label,ok:false,detail:`Classic scripts share global declarations: ${error instanceof Error?error.message:'declaration conflict'}. Static parsing only; behavior NOT TESTED.`}];}
    }
    const missing=moduleHandlers(doc,trees);
    const scope=`Parsed ${doc.scripts.length} inline JavaScript script(s) using pinned Acorn ${PARSER_VERSION}, ECMAScript 2025 script/module grammar. External scripts (${doc.external}), data blocks (${doc.inert}), import resolution, dynamic globals, arbitrary handlers and application behavior NOT CHECKED. ${doc.limited.join(' ')}`;
    return [{label,ok:true,detail:scope},...(missing.length?[{label:`HTML module/inline handler wiring · ${relative}`,ok:false,
      detail:`Inline handler calls ${missing.slice(0,8).join(', ')}; matching functions are module-local with no explicit global bridge. Inline handlers cannot access module declarations. Use module event listeners or explicit global handlers. Structural check only; browser behavior NOT TESTED.`}]:[])];
  }catch(error){return [{label:`HTML static checks unavailable · ${relative}`,ok:false,detail:error instanceof Error?error.message:'HTML static checks unavailable.'}];}
}
