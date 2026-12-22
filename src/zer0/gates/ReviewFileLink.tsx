/**
 * The one file-click entry point (A7): opens the Review panel at that file.
 * Used by timeline file rows (zer0a-timeline) and the A5 ending card (zer0a-review).
 * Outside a shell (no Review panel) it renders the plain path, as before.
 */
import {useContext} from 'react';
import {GATES_COPY as T} from './gatesCopy';
import {ReviewGatesContext} from './reviewGates';
export function ReviewFileLink({path,enabled=true}:{path:string;enabled?:boolean}){
 const gates=useContext(ReviewGatesContext);
 if(!gates||!enabled||!gates.canOpenReview(path))return <>{path}</>;
 return <button type="button" className="zer0-link-button zer0-review-file-link" aria-label={T.openFileInReview(path)} onClick={()=>gates.openReview({path})}>{path}</button>;
}
