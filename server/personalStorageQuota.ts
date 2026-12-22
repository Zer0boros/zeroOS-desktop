import {personalStorageLimitBytes,type PersonalStorageUsage} from '../shared/contracts/personalStorage.js';

export class PersonalStorageCapacityError extends Error {
 constructor(readonly usage:PersonalStorageUsage){
  super('Your Personal storage is full. Delete older files or pictures to make room.');
 }
}
export class PersonalStorageFormatLimit extends Error {}
export class PersonalStorageItemTooLarge extends Error {}

export type PersonalMediaPermit={prepareStorage():Promise<void>;storageLimitBytes():number|null};

export function checkStorageAddition(usedBytes:number,extraBytes:number,limit:()=>number|null=()=>personalStorageLimitBytes(undefined)){
 if(!Number.isSafeInteger(usedBytes)||!Number.isSafeInteger(extraBytes)||usedBytes<0||extraBytes<0||
    !Number.isSafeInteger(usedBytes+extraBytes))throw new PersonalStorageFormatLimit('Personal storage exceeds its supported record format.');
 const limitBytes=limit();
 if(limitBytes!==null&&extraBytes>0&&usedBytes+extraBytes>limitBytes)throw new PersonalStorageCapacityError({usedBytes,limitBytes});
}
