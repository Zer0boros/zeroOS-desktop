import type {BuildController,BuildState} from '../state/buildController';
import {
  FOREIGN_FOLDER_OK_COPY as C,
  folderPathOf,
  projectForForeignFolderOk,
  shouldShowForeignFolderOk,
} from './foreignFolderOk';

export function ForeignFolderOkSheet({
  controller,
  state,
  codingProjectId,
}:{
  controller:Pick<BuildController,'confirmInstructionsOwnerOk'|'cancelForeignFolderOk'>;
  state:BuildState;
  codingProjectId?:string|null;
}){
  const project=projectForForeignFolderOk(state.projects,state.projectId,codingProjectId);
  if(!shouldShowForeignFolderOk({
    project,
    task:state.task,
    stampedIds:state.instructionsOwnerOkIds,
    dismissedIds:state.foreignFolderOkDismissedIds,
  }))return null;
  const path=folderPathOf(project);
  return <section className="zer0-foreign-folder-ok" aria-label={C.title} data-foreign-folder-ok="true">
    <h2>{C.title}</h2>
    <p>{C.body}</p>
    {path&&<p className="zer0-foreign-folder-ok-path"><code>{path}</code></p>}
    {state.foreignFolderOkError&&<p role="alert">{state.foreignFolderOkError}</p>}
    <div className="zer0-foreign-folder-ok-actions">
      <button type="button" className="zer0-principal" disabled={!!state.busy||!!state.foreignFolderOkPending} onClick={()=>void controller.confirmInstructionsOwnerOk()}>{C.primary}</button>
      <button type="button" onClick={()=>controller.cancelForeignFolderOk()}>{C.secondary}</button>
    </div>
  </section>;
}
