/** Comparison only, never a credential. Both trusted native and client compute it. */
export const pairingCodeMessage=(publicKey:string,id:string)=>'zeroos-pair-v1'+publicKey+id;
export function pairingCodeFromHash(bytes:Uint8Array):string {
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,value=0,out='';
  for(const byte of bytes){value=(value<<8)|byte;bits+=8;while(bits>=5&&out.length<8){bits-=5;out+=alphabet[(value>>>bits)&31];}if(out.length===8)break;}
  if(out.length!==8)throw Error('Pairing digest incomplete');return out.slice(0,4)+'-'+out.slice(4);
}
