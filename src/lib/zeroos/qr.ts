/** Small QR encoder (byte mode, error correction M, versions 1–40). Owner t519u: Invite shows a QR code.
 *  No network, no dependency; the caller renders the boolean matrix. */
/*!
 * QR Code generator library (TypeScript)
 *
 * Copyright (c) Project Nayuki. (MIT License)
 * https://www.nayuki.io/page/qr-code-generator-library
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy of
 * this software and associated documentation files (the "Software"), to deal in
 * the Software without restriction, including without limitation the rights to
 * use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of
 * the Software, and to permit persons to whom the Software is furnished to do so,
 * subject to the following conditions:
 * - The above copyright notice and this permission notice shall be included in
 *   all copies or substantial portions of the Software.
 * - The Software is provided "as is", without warranty of any kind, express or
 *   implied, including but not limited to the warranties of merchantability,
 *   fitness for a particular purpose and noninfringement. In no event shall the
 *   authors or copyright holders be liable for any claim, damages or other
 *   liability, whether in an action of contract, tort or otherwise, arising from,
 *   out of or in connection with the Software or the use or other dealings in the
 *   Software.
 */
// Medium tables and v32 alignment exception: Project Nayuki v1.8.0, typescript-javascript/qrcodegen.ts.
const ECC=[0,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28],BLOCKS=[0,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49];
function rawModules(ver:number){let r=(16*ver+128)*ver+64;if(ver>=2){const n=Math.floor(ver/7)+2;r-=(25*n-10)*n-55;if(ver>=7)r-=36;}return r;}
function mul(x:number,y:number){let z=0;for(let i=7;i>=0;i--){z=(z<<1)^((z>>>7)*0x11d);z^=((y>>>i)&1)*x;}return z&0xff;}
function divisor(degree:number){const r=new Array(degree).fill(0);r[degree-1]=1;let root=1;for(let i=0;i<degree;i++){for(let j=0;j<degree;j++){r[j]=mul(r[j],root);if(j+1<degree)r[j]^=r[j+1];}root=mul(root,2);}return r;}
function remainder(data:number[],div:number[]){const r=new Array(div.length).fill(0);for(const b of data){const f=b^(r.shift() as number);r.push(0);div.forEach((c,i)=>{r[i]^=mul(c,f);});}return r;}
export function qrMatrix(text:string):boolean[][]{
 const data=Array.from(new TextEncoder().encode(text));let ver=1;
 for(;ver<=40;ver++){const cap=Math.floor(rawModules(ver)/8)-ECC[ver]*BLOCKS[ver];if(4+(ver<10?8:16)+8*data.length<=cap*8)break;}
 if(ver>40)throw Error('QR text too long.');
 const raw=Math.floor(rawModules(ver)/8),ecl=ECC[ver],nb=BLOCKS[ver],cap=raw-ecl*nb,bits:number[]=[];
 const put=(v:number,n:number)=>{for(let i=n-1;i>=0;i--)bits.push((v>>>i)&1);};
 put(4,4);put(data.length,ver<10?8:16);data.forEach(b=>put(b,8));put(0,Math.min(4,cap*8-bits.length));put(0,(8-bits.length%8)%8);
 for(let p=0xec;bits.length<cap*8;p^=0xec^0x11)put(p,8);
 const bytes:number[]=[];for(let i=0;i<bits.length;i+=8)bytes.push(parseInt(bits.slice(i,i+8).join(''),2));
 const short=nb-raw%nb,shortLen=Math.floor(raw/nb),div=divisor(ecl),blocks:number[][]=[];
 for(let i=0,k=0;i<nb;i++){const dat=bytes.slice(k,k+shortLen-ecl+(i<short?0:1));k+=dat.length;const ec=remainder(dat,div);if(i<short)dat.push(0);blocks.push(dat.concat(ec));}
 const words:number[]=[];for(let i=0;i<blocks[0].length;i++)blocks.forEach((b,j)=>{if(i!==shortLen-ecl||j>=short)words.push(b[i]);});
 const size=ver*4+17,m:boolean[][]=Array.from({length:size},()=>new Array(size).fill(false)),fn:boolean[][]=Array.from({length:size},()=>new Array(size).fill(false));
 const set=(x:number,y:number,v:boolean)=>{m[y][x]=v;fn[y][x]=true;};
 for(let i=0;i<size;i++){set(6,i,i%2===0);set(i,6,i%2===0);}
 for(const [cx,cy] of [[3,3],[size-4,3],[3,size-4]])for(let dy=-4;dy<=4;dy++)for(let dx=-4;dx<=4;dx++){const x=cx+dx,y=cy+dy;if(x>=0&&x<size&&y>=0&&y<size){const d=Math.max(Math.abs(dx),Math.abs(dy));set(x,y,d!==2&&d!==4);}}
 if(ver>1){const n=Math.floor(ver/7)+2,step=ver===32?26:Math.ceil((ver*4+4)/(n*2-2))*2,pos=[6];for(let p=size-7;pos.length<n;p-=step)pos.splice(1,0,p);
  pos.forEach((a,i)=>pos.forEach((b,j)=>{if((i===0&&j===0)||(i===0&&j===n-1)||(i===n-1&&j===0))return;for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)set(a+dx,b+dy,Math.max(Math.abs(dx),Math.abs(dy))!==1);}));}
 const format=(mask:number)=>{const d=(0<<3)|mask;let r=d;for(let i=0;i<10;i++)r=(r<<1)^((r>>>9)*0x537);const b=((d<<10)|r)^0x5412,bit=(i:number)=>((b>>>i)&1)!==0;
  for(let i=0;i<=5;i++)set(8,i,bit(i));set(8,7,bit(6));set(8,8,bit(7));set(7,8,bit(8));for(let i=9;i<15;i++)set(14-i,8,bit(i));
  for(let i=0;i<8;i++)set(size-1-i,8,bit(i));for(let i=8;i<15;i++)set(8,size-15+i,bit(i));set(8,size-8,true);};
 format(0);
 if(ver>=7){let r=ver;for(let i=0;i<12;i++)r=(r<<1)^((r>>>11)*0x1f25);const b=(ver<<12)|r;for(let i=0;i<18;i++){const v=((b>>>i)&1)!==0,a=size-11+i%3,c=Math.floor(i/3);set(a,c,v);set(c,a,v);}}
 let i=0;for(let right=size-1;right>=1;right-=2){if(right===6)right=5;for(let vert=0;vert<size;vert++)for(let j=0;j<2;j++){const x=right-j,up=((right+1)&2)===0,y=up?size-1-vert:vert;if(!fn[y][x]&&i<words.length*8){m[y][x]=((words[i>>>3]>>>(7-(i&7)))&1)!==0;i++;}}}
 const masks=[(x:number,y:number)=>(x+y)%2===0,(_x:number,y:number)=>y%2===0,(x:number)=>x%3===0,(x:number,y:number)=>(x+y)%3===0,(x:number,y:number)=>(Math.floor(x/3)+Math.floor(y/2))%2===0,(x:number,y:number)=>x*y%2+x*y%3===0,(x:number,y:number)=>(x*y%2+x*y%3)%2===0,(x:number,y:number)=>((x+y)%2+x*y%3)%2===0];
 const apply=(k:number)=>{for(let y=0;y<size;y++)for(let x=0;x<size;x++)if(!fn[y][x]&&masks[k](x,y))m[y][x]=!m[y][x];};
 const penalty=()=>{let p=0;for(let a=0;a<size;a++)for(const row of [true,false]){let run=1;for(let b=1;b<size;b++){const v=row?m[a][b]:m[b][a],u=row?m[a][b-1]:m[b-1][a];if(v===u){run++;if(run===5)p+=3;else if(run>5)p++;}else run=1;}}
  for(let y=0;y<size-1;y++)for(let x=0;x<size-1;x++){const c=m[y][x];if(c===m[y][x+1]&&c===m[y+1][x]&&c===m[y+1][x+1])p+=3;}
  let dark=0;m.forEach(r=>r.forEach(v=>{if(v)dark++;}));return p+Math.floor(Math.abs(dark*20-size*size*10)/(size*size))*10;};
 let best=0,score=Infinity;for(let k=0;k<8;k++){apply(k);format(k);const s=penalty();if(s<score){score=s;best=k;}apply(k);}
 apply(best);format(best);return m;
}
export function qrSvg(text:string,dark='#000',light='#fff'){
 const m=qrMatrix(text),n=m.length+8;let path='';m.forEach((r,y)=>r.forEach((v,x)=>{if(v)path+=`M${x+4},${y+4}h1v1h-1z`;}));
 return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
}
