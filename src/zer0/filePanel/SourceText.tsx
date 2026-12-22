import {Fragment} from 'react';

const webKeywords=/\b(?:as|async|await|break|case|class|const|continue|debugger|default|do|else|export|extends|false|finally|for|from|function|if|import|in|interface|let|new|null|of|return|static|super|switch|this|throw|true|try|type|undefined|var|while|yield)\b/g;
const webTokens=/(\/\/.*|\/\*[^]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:\.\d+)?\b)/g;
const htmlTokens=/(<!--[^]*?-->|<\/?[\w:-]+|\/?>|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')/g;

type Token = {text:string;kind?:'string'|'keyword'|'comment'|'number'};
function webKind(text:string):Token['kind']{
 if(text.startsWith('//')||text.startsWith('/*'))return 'comment';
 if(/^[\d]/.test(text))return 'number';
 return 'string';
}

export function sourceTokens(path:string,line:string):Token[]{
 const extension=path.split('.').at(-1)?.toLowerCase()??'';
 const html=['html','htm','xml','svg'].includes(extension);
 const web=['js','jsx','ts','tsx','mjs','cjs','css','json'].includes(extension);
 if((!html&&!web)||line.length>4096)return [{text:line}];
 const tokens:Token[]=[];
 let end=0;
 function plain(text:string){
  if(!text)return;
  if(!web||extension==='css'||extension==='json'){tokens.push({text});return;}
  let position=0;
  for(const match of text.matchAll(webKeywords)){
   const index=match.index!;
   if(index>position)tokens.push({text:text.slice(position,index)});
   tokens.push({text:match[0],kind:'keyword'});
   position=index+match[0].length;
  }
  if(position<text.length)tokens.push({text:text.slice(position)});
 }
 for(const match of line.matchAll(html?htmlTokens:webTokens)){
  const index=match.index!,text=match[0];
  plain(line.slice(end,index));
  tokens.push({text,kind:html?(text.startsWith('<!--')?'comment':/^[<\/>]/.test(text)?'keyword':'string'):webKind(text)});
  end=index+text.length;
 }
 plain(line.slice(end));
 return tokens;
}

export function SourceText({path,text}:{path:string;text:string}){
 const lines=text.split('\n');
 return <div className="zer0-file-panel-source" tabIndex={0} aria-label="Source code">
  <pre><code>{lines.map((line,index)=><span className="zer0-file-panel-line" key={index}>
   <span className="zer0-file-panel-number" aria-hidden="true">{index+1}</span>
   <span>{sourceTokens(path,line).map(({text:part,kind},position)=>kind?<span key={position} data-syntax={kind}>{part}</span>:<Fragment key={position}>{part}</Fragment>)}</span>
   {index<lines.length-1?'\n':null}
  </span>)}</code></pre>
 </div>;
}
