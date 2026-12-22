import {conversationPartitionAccess} from './contentPartition.js';
import {CONTENT_UI_ORIGIN} from './requestGuard.js';
import type {RouteContext} from './routes/types.js';

/** Recheck the live Studio ticket issued to the paired local ZER0 surface. */
export function checkNativeCodingCaller(context:RouteContext):void {
 const {req,res,contentScope,checkUploadAdmission}=context;
 if(req.headers?.origin!==CONTENT_UI_ORIGIN||req.aborted||res.destroyed||typeof checkUploadAdmission!=='function'
    ||(contentScope&&contentScope.principal!=='studio'))throw Error('Open ZER0 and reconnect to continue.');
 checkUploadAdmission();
 if(contentScope)conversationPartitionAccess(contentScope);
}
