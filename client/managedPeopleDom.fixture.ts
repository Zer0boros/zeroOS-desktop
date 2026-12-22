export class El{textContent='';hidden=false;disabled=false;checked=false;type='';dataset:Record<string,string>={};attrs:Record<string,string>={};value='';maxLength=0;children:El[]=[];onclick?:()=>void;onchange?:()=>void;constructor(readonly tagName:string){}
 setAttribute(k:string,v:string){this.attrs[k]=v;}append(...n:El[]){this.children.push(...n);}replaceChildren(...n:El[]){this.children=n;}all():El[]{return [this,...this.children.flatMap(c=>c.all())];}querySelectorAll(tag:string){return this.all().filter(n=>n.tagName===tag);}}
export const doc={createElement:(tag:string)=>new El(tag)};
