// Synthetic authenticator only. Private key exists in process memory, never exported.
import {createHash,generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import type {AuthenticationResponseJSON,RegistrationResponseJSON} from '@simplewebauthn/server';
const b64=(v:Uint8Array)=>Buffer.from(v).toString('base64url');
const sha=(v:string|Buffer)=>createHash('sha256').update(v).digest();
function cbor(v:unknown):Buffer {
 const head=(major:number,n:number)=>n<24?Buffer.from([major*32+n]):n<256?Buffer.from([major*32+24,n]):Buffer.from([major*32+25,n>>8,n&255]);
 if(typeof v==='number')return head(v<0?1:0,v<0?-1-v:v);
 if(typeof v==='string'){const b=Buffer.from(v);return Buffer.concat([head(3,b.length),b]);}
 if(v instanceof Uint8Array)return Buffer.concat([head(2,v.length),Buffer.from(v)]);
 if(v instanceof Map)return Buffer.concat([head(5,v.size),...Array.from(v,([k,x])=>Buffer.concat([cbor(k),cbor(x)]))]);
 throw Error('Unsupported fixture CBOR');
}
export function authenticatorFixture(userHandle=b64(randomBytes(32)),authority:{origin:string;rpId:string}={origin:'https://zeroos.home.arpa:8443',rpId:'zeroos.home.arpa'}){
 const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'}),jwk=publicKey.export({format:'jwk'});
 const publicCOSE=cbor(new Map<unknown,unknown>([[1,2],[3,-7],[-1,1],[-2,Buffer.from(jwk.x!,'base64url')],[-3,Buffer.from(jwk.y!,'base64url')]]));
 const id=b64(randomBytes(32));
 const client=(type:string,challenge:string,extra:Record<string,unknown>)=>Buffer.from(JSON.stringify({type,challenge,origin:authority.origin,crossOrigin:false,...extra}));
 function data(flags:number,count:number,rp:string){const n=Buffer.alloc(4);n.writeUInt32BE(count);return Buffer.concat([sha(rp),Buffer.from([flags]),n]);}
 // userHandle mirrors the user.id an authenticator stores at create; tests bind it from /enroll/begin (PC7(a)).
 const api={id,userHandle,publicCOSE,
  bind(start:{userHandle?:string}){if(start.userHandle!==undefined)api.userHandle=start.userHandle;return api;},
  registration(challenge:string,extra:Record<string,unknown>={},flags=0x45,rp=authority.rpId):RegistrationResponseJSON {
   const raw=Buffer.from(id,'base64url'),len=Buffer.alloc(2);len.writeUInt16BE(raw.length);
   const authData=Buffer.concat([data(flags,0,rp),Buffer.alloc(16),len,raw,publicCOSE]);
   return {id,rawId:id,type:'public-key',clientExtensionResults:{},response:{clientDataJSON:b64(client('webauthn.create',challenge,extra)),attestationObject:b64(cbor(new Map([['fmt','none'],['attStmt',new Map()],['authData',authData]] as Array<[string,unknown]>)))}};
  },
  authentication(challenge:string,extra:Record<string,unknown>={},flags=5,count=1,rp=authority.rpId):AuthenticationResponseJSON {
   const cd=client('webauthn.get',challenge,extra),ad=data(flags,count,rp);
   return {id,rawId:id,type:'public-key',clientExtensionResults:{},response:{clientDataJSON:b64(cd),authenticatorData:b64(ad),signature:b64(sign('sha256',Buffer.concat([ad,sha(cd)]),privateKey)),userHandle:api.userHandle}};
  }
 };
 return api;
}
