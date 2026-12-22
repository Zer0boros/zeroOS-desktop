/** Incremental SHA-256 for immutable upload Blobs. No Request tee or streaming fetch.
 * Only one 1 MiB slice is read at a time; compression state is constant size.
 */
const K=new Uint32Array([
 0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
 0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
 0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
 0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
 0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
 0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
 0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
 0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]);
const rotate=(x:number,n:number)=>(x>>>n)|(x<<(32-n));
export async function digestBlob(blob:Blob,signal?:AbortSignal):Promise<string>{
 const h=new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
 const w=new Uint32Array(64);
 function blocks(bytes:Uint8Array){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  for(let offset=0;offset<bytes.length;offset+=64){
   for(let i=0;i<16;i++)w[i]=view.getUint32(offset+i*4);
   for(let i=16;i<64;i++){
    const x=w[i-15],y=w[i-2];
    w[i]=w[i-16]+(rotate(x,7)^rotate(x,18)^(x>>>3))+w[i-7]+(rotate(y,17)^rotate(y,19)^(y>>>10));
   }
   let [a,b,c,d,e,f,g,j]=h;
   for(let i=0;i<64;i++){
    const t1=(j+(rotate(e,6)^rotate(e,11)^rotate(e,25))+((e&f)^(~e&g))+K[i]+w[i])>>>0;
    const t2=((rotate(a,2)^rotate(a,13)^rotate(a,22))+((a&b)^(a&c)^(b&c)))>>>0;
    j=g;g=f;f=e;e=(d+t1)>>>0;d=c;c=b;b=a;a=(t1+t2)>>>0;
   }
   const result=[a,b,c,d,e,f,g,j];for(let i=0;i<8;i++)h[i]+=result[i];
  }
 }
 const chunk=1024*1024; // Multiple of the SHA256 block size.
 let tail=new Uint8Array(0);
 for(let offset=0;offset<blob.size;offset+=chunk){
  signal?.throwIfAborted();
  const bytes=new Uint8Array(await blob.slice(offset,Math.min(offset+chunk,blob.size)).arrayBuffer());
  signal?.throwIfAborted();
  const full=bytes.length-bytes.length%64;blocks(bytes.subarray(0,full));
  if(full<bytes.length)tail=bytes.slice(full);
 }
 signal?.throwIfAborted();
 const final=new Uint8Array(tail.length<56?64:128);final.set(tail);final[tail.length]=0x80;
 const length=new DataView(final.buffer);const bits=BigInt(blob.size)*8n;
 length.setUint32(final.length-8,Number(bits>>32n));length.setUint32(final.length-4,Number(bits&0xffffffffn));blocks(final);
 return Array.from(h,n=>n.toString(16).padStart(8,'0')).join('');
}
