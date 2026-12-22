/** An entry remains source metadata until a separately qualified renderer is available. */
export type CodingWebsiteEntry = {path:string;title:string};

function displayTitle(text:string){
 const head=text.slice(0,65536);
 let title='';
 const starts=/<!--|<(script|style|title)(?=[\s>])/gi;
 for(let match=starts.exec(head);match;match=starts.exec(head)){
  if(!match[1]){
   const end=head.indexOf('-->',starts.lastIndex);
   if(end<0)break;
   starts.lastIndex=end+3;
   continue;
  }
  const name=match[1].toLowerCase(),start=head.indexOf('>',starts.lastIndex);
  if(start<0)break;
  const closing=new RegExp('</'+name+'\\s*>','ig');
  closing.lastIndex=start+1;
  const close=closing.exec(head);
  if(!close)break;
  if(name==='title'){title=head.slice(start+1,close.index);break;}
  starts.lastIndex=closing.lastIndex;
 }
 const entities:Record<string,string>={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '};
 return title.replace(/&(amp|lt|gt|quot|apos|nbsp);/gi,(_,name:string)=>entities[name.toLowerCase()])
  .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim().slice(0,120);
}

export function codingWebsiteEntry(entries:readonly {path:string;after?:{text:string}|null}[]):CodingWebsiteEntry|undefined{
 for(const path of ['app/index.html','index.html']){
  const entry=entries.find(file=>file.path===path&&file.after);
  if(entry?.after)return {path,title:displayTitle(entry.after.text)||'index.html'};
 }
}
