// A navigation shares only its task-list snapshot. Each candidate still goes
// through the existing source, bundle, version, environment and grant checks.
export async function projectAutomation({caseStore,buildManager,backendManager,projectId,revision,isCancelled=()=>false}) {
  if(!Number.isSafeInteger(revision)||revision<0)throw Error('CASE_AUTOMATION_REVISION_INVALID');
  const project=await caseStore.getProject(projectId);
  if(!project)throw Error('CASE_PROJECT_NOT_FOUND');
  if(project.revision!==revision)throw Error('CASE_PROJECT_REVISION_CONFLICT');
  if(isCancelled())return null;
  const backendCase=item=>Boolean(backendManager&&item.versions.find(v=>v.version===item.current_version).content.case_type==='BACKEND');
  const allTasks=project.cases.some(item=>!backendCase(item))?await buildManager.store.listTasks():[];
  const items=[];
  for(const item of project.cases){
    if(isCancelled())return null;
    const automation=backendCase(item)
      ?await backendManager.automation(projectId,item.case_id,item.current_version)
      :await buildManager.caseAutomation(projectId,item.case_id,item.current_version,{allTasks});
    items.push({case_id:item.case_id,case_version:item.current_version,automation});
  }
  if(isCancelled())return null;
  // Do not present results for a project changed during candidate validation.
  const current=await caseStore.getProject(projectId);
  if(!current)throw Error('CASE_PROJECT_NOT_FOUND');
  if(current.revision!==revision)throw Error('CASE_PROJECT_REVISION_CONFLICT');
  return {project_id:projectId,project_revision:revision,items};
}
