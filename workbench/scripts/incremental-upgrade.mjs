// Standalone updater: runs with the selected installation's existing Node.
// No dependencies, downloads, model requests or environment/data migration.
import fs from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
const sha=b=>createHash('sha256').update(b).digest('hex');
const json=b=>JSON.parse(String(b).replace(/^\uFEFF/,''));
const bytes=v=>Buffer.from(JSON.stringify(v,null,2)+'\n');
const fail=code=>{throw Error(code);};
const exists=async p=>{try{return await fs.lstat(p);}catch(e){if(e.code==='ENOENT')return null;throw e;}};
const officeId='office-docx-read-v1',nativeId='workspace-native-assistant-v1';
const stabilityId='workspace-stability-v2';
const uxId='workspace-stability-v3';
const batchRecoveryId='native-batch-recovery-v1';
const upgrades=new Map([
  [officeId,{suffix:'+office-read.1',lock:'office-update.lock'}],
  [nativeId,{suffix:'+native-ca.1',lock:'incremental-update.lock'}],
  [stabilityId,{suffix:'+stability.2',lock:'incremental-update.lock'}],
  [uxId,{suffix:'+ux.3',lock:'incremental-update.lock'}],
  [batchRecoveryId,{suffix:'+batch-fix.1',lock:'incremental-update.lock'}],
]);
const upgradeLocks=new Set([...upgrades.values()].map(({lock})=>lock));
const nativePaths=new Set([
  'workbench/release.json',
  'portable-manifest.json',
  'workbench/server/requirements/workspace-store.mjs',
  'workbench/web-v2/workspace-sync.js',
  'workbench/server/app.mjs',
  'workbench/server/case-assistant/dsh-client.mjs',
  'workbench/server/case-assistant/json-recovery.mjs',
  'workbench/server/case-assistant/manager.mjs',
  'workbench/server/case-assistant/mcp-session.mjs',
  'workbench/server/case-assistant/prompt.mjs',
  'workbench/server/case-assistant/store.mjs',
  'workbench/server/cases/manager.mjs',
  'workbench/server/index.mjs',
  'workbench/server/requirements-routes.mjs',
  'workbench/server/requirements/local-python-reader.mjs',
  'workbench/server/requirements/manager.mjs',
  'workbench/server/requirements/python-docx-reader.mjs',
  'workbench/server/requirements/python-xlsx-reader.mjs',
  'workbench/server/requirements/store.mjs',
  'workbench/server/skills/config-isolation.mjs',
  'workbench/server/workbench-window.mjs',
  'workbench/web-v2/api.js',
  'workbench/web-v2/app.js',
  'workbench/web-v2/case-assistant.js',
  'workbench/web-v2/requirements-api.js',
  'workbench/web-v2/requirements.css',
  'workbench/web-v2/requirements.js',
]);
const stabilityPaths=new Set([
  'workbench/release.json',
  'portable-manifest.json',
  'workbench/server/build/evidence-budget.mjs',
  'workbench/server/build/step-replay-worker.mjs',
  'workbench/server/request-receipts.mjs',
  'workbench/server/service-activity.mjs',
  'workbench/server/track-completion.mjs',
  'workbench/server/windows/owned-process.build.json',
  'workbench/server/windows/owned-process.cs',
  'workbench/server/windows/owned-process.exe',
  'workbench/server/windows/owned-process.mjs',
  'workbench/web-v2/record-polling.js',
  'harness-probe/src/process-control.mjs',
  'workbench/server/app.mjs',
  'workbench/server/backend-manager.mjs',
  'workbench/server/backend/execution.mjs',
  'workbench/server/batches.mjs',
  'workbench/server/build/candidate-trials.mjs',
  'workbench/server/build/development-task.mjs',
  'workbench/server/build/manager.mjs',
  'workbench/server/build/project-trial-authorization.mjs',
  'workbench/server/build/step-replay.mjs',
  'workbench/server/build/window-recorder.mjs',
  'workbench/server/case-assistant/dsh-client.mjs',
  'workbench/server/case-assistant/json-recovery.mjs',
  'workbench/server/case-assistant/manager.mjs',
  'workbench/server/case-assistant/mcp-session.mjs',
  'workbench/server/case-assistant/prompt.mjs',
  'workbench/server/case-assistant/store.mjs',
  'workbench/server/cases/manager.mjs',
  'workbench/server/executor.mjs',
  'workbench/server/index.mjs',
  'workbench/server/integrity.mjs',
  'workbench/server/native-dsh/client.mjs',
  'workbench/server/native-dsh/console.mjs',
  'workbench/server/native-dsh/continuous-recording.mjs',
  'workbench/server/native-dsh/drafts.mjs',
  'workbench/server/native-dsh/evidence-result.mjs',
  'workbench/server/native-dsh/evidence-runtime.mjs',
  'workbench/server/native-dsh/executor.mjs',
  'workbench/server/native-dsh/host-lock.mjs',
  'workbench/server/native-dsh/imported-source.mjs',
  'workbench/server/native-dsh/manager.mjs',
  'workbench/server/native-dsh/reruns.mjs',
  'workbench/server/native-dsh/routes.mjs',
  'workbench/server/project-environments.mjs',
  'workbench/server/requirements-routes.mjs',
  'workbench/server/requirements/local-python-reader.build.json',
  'workbench/server/requirements/local-python-reader.cs',
  'workbench/server/requirements/local-python-reader.exe',
  'workbench/server/requirements/local-python-reader.mjs',
  'workbench/server/requirements/manager.mjs',
  'workbench/server/requirements/python-docx-reader.mjs',
  'workbench/server/requirements/python-local-snapshot.py',
  'workbench/server/requirements/python-xlsx-reader.mjs',
  'workbench/server/requirements/store.mjs',
  'workbench/server/requirements/workspace-store.mjs',
  'workbench/server/service-shutdown.mjs',
  'workbench/server/skills/config-isolation.mjs',
  'workbench/server/store.mjs',
  'workbench/server/workbench-window.mjs',
  'workbench/web-v2/api.js',
  'workbench/web-v2/app.js',
  'workbench/web-v2/backend.js',
  'workbench/web-v2/batch-view.js',
  'workbench/web-v2/case-assistant.js',
  'workbench/web-v2/history.js',
  'workbench/web-v2/local-document.js',
  'workbench/web-v2/native-console-view.js',
  'workbench/web-v2/native-dsh.js',
  'workbench/web-v2/project-test-progress.js',
  'workbench/web-v2/project-workflow.js',
  'workbench/web-v2/requirements-api.js',
  'workbench/web-v2/requirements.css',
  'workbench/web-v2/requirements.js',
  'workbench/web-v2/test-history.js',
  'workbench/web-v2/workflow.js',
  'workbench/web-v2/workspace-sync.js',
]);
const uxPaths=new Set([
  'workbench/release.json',
  'portable-manifest.json',
  'harness-probe/src/process-control.mjs',
  'workbench/server/app.mjs',
  'workbench/server/backend-manager.mjs',
  'workbench/server/backend/execution.mjs',
  'workbench/server/batches.mjs',
  'workbench/server/build/candidate-trials.mjs',
  'workbench/server/build/development-task.mjs',
  'workbench/server/build/evidence-budget.mjs',
  'workbench/server/build/manager.mjs',
  'workbench/server/build/project-trial-authorization.mjs',
  'workbench/server/build/step-replay-worker.mjs',
  'workbench/server/build/step-replay.mjs',
  'workbench/server/build/user-workflow.mjs',
  'workbench/server/build/window-recorder.mjs',
  'workbench/server/case-assistant/dsh-client.mjs',
  'workbench/server/case-assistant/json-recovery.mjs',
  'workbench/server/case-assistant/manager.mjs',
  'workbench/server/case-assistant/mcp-session.mjs',
  'workbench/server/case-assistant/prompt.mjs',
  'workbench/server/case-assistant/store.mjs',
  'workbench/server/cases/manager.mjs',
  'workbench/server/cases/script-package.mjs',
  'workbench/server/executor.mjs',
  'workbench/server/index.mjs',
  'workbench/server/integrity.mjs',
  'workbench/server/native-dsh/client.mjs',
  'workbench/server/native-dsh/console.mjs',
  'workbench/server/native-dsh/continuous-recording.mjs',
  'workbench/server/native-dsh/drafts.mjs',
  'workbench/server/native-dsh/evidence-result.mjs',
  'workbench/server/native-dsh/evidence-runtime.mjs',
  'workbench/server/native-dsh/executor.mjs',
  'workbench/server/native-dsh/host-lock.mjs',
  'workbench/server/native-dsh/imported-source.mjs',
  'workbench/server/native-dsh/manager.mjs',
  'workbench/server/native-dsh/report-records.mjs',
  'workbench/server/native-dsh/reruns.mjs',
  'workbench/server/native-dsh/routes.mjs',
  'workbench/server/project-automation.mjs',
  'workbench/server/project-environments.mjs',
  'workbench/server/project-target-access.mjs',
  'workbench/server/report-download.mjs',
  'workbench/server/report-snapshots.mjs',
  'workbench/server/request-receipts.mjs',
  'workbench/server/requirements-routes.mjs',
  'workbench/server/requirements/local-python-reader.build.json',
  'workbench/server/requirements/local-python-reader.cs',
  'workbench/server/requirements/local-python-reader.exe',
  'workbench/server/requirements/local-python-reader.mjs',
  'workbench/server/requirements/manager.mjs',
  'workbench/server/requirements/python-docx-reader.mjs',
  'workbench/server/requirements/python-local-snapshot.py',
  'workbench/server/requirements/python-xlsx-reader.mjs',
  'workbench/server/requirements/store.mjs',
  'workbench/server/requirements/workspace-store.mjs',
  'workbench/server/script-operations.mjs',
  'workbench/server/service-activity.mjs',
  'workbench/server/service-shutdown.mjs',
  'workbench/server/skills/config-isolation.mjs',
  'workbench/server/store.mjs',
  'workbench/server/track-completion.mjs',
  'workbench/server/windows/owned-process.build.json',
  'workbench/server/windows/owned-process.cs',
  'workbench/server/windows/owned-process.exe',
  'workbench/server/windows/owned-process.mjs',
  'workbench/server/workbench-window.mjs',
  'workbench/web-v2/api.js',
  'workbench/web-v2/app.js',
  'workbench/web-v2/backend-bulk-review.js',
  'workbench/web-v2/backend.js',
  'workbench/web-v2/batch-view.js',
  'workbench/web-v2/case-assistant.js',
  'workbench/web-v2/case-lifecycle.js',
  'workbench/web-v2/case-review.js',
  'workbench/web-v2/demonstration-control.html',
  'workbench/web-v2/demonstration-control.js',
  'workbench/web-v2/demonstrations.js',
  'workbench/web-v2/diagnostics-ui.js',
  'workbench/web-v2/error-messages.js',
  'workbench/web-v2/execution-list.js',
  'workbench/web-v2/execution-media.js',
  'workbench/web-v2/execution-notes.js',
  'workbench/web-v2/frontend-handoffs.js',
  'workbench/web-v2/history.js',
  'workbench/web-v2/local-document.js',
  'workbench/web-v2/manual-check-ui.js',
  'workbench/web-v2/model-settings.js',
  'workbench/web-v2/native-console-view.js',
  'workbench/web-v2/native-dsh.js',
  'workbench/web-v2/project-setup.js',
  'workbench/web-v2/project-target-access.js',
  'workbench/web-v2/project-test-progress.js',
  'workbench/web-v2/project-workflow.js',
  'workbench/web-v2/record-polling.js',
  'workbench/web-v2/reports.js',
  'workbench/web-v2/requirements-api.js',
  'workbench/web-v2/requirements.css',
  'workbench/web-v2/requirements.js',
  'workbench/web-v2/script-actions.js',
  'workbench/web-v2/styles.css',
  'workbench/web-v2/test-blockers.js',
  'workbench/web-v2/test-history.js',
  'workbench/web-v2/test-progress.js',
  'workbench/web-v2/workflow.js',
  'workbench/web-v2/workspace-sync.js',
]);
const batchRecoveryPaths=new Set([
  'workbench/release.json',
  'portable-manifest.json',
  'workbench/server/native-dsh/batch-scheduler.mjs',
  'workbench/server/native-dsh/summary.mjs',
  'workbench/server/app.mjs',
  'workbench/server/native-dsh/client.mjs',
  'workbench/server/native-dsh/completion.mjs',
  'workbench/server/native-dsh/console.mjs',
  'workbench/server/native-dsh/executor.mjs',
  'workbench/server/native-dsh/log-safety.mjs',
  'workbench/server/native-dsh/manager.mjs',
  'workbench/server/native-dsh/report-records.mjs',
  'workbench/server/native-dsh/reporter.mjs',
  'workbench/server/native-dsh/routes.mjs',
  'workbench/server/report-snapshots.mjs',
  'workbench/web-v2/batch-view.js',
  'workbench/web-v2/error-messages.js',
  'workbench/web-v2/native-console-view.js',
  'workbench/web-v2/native-dsh.js',
  'workbench/web-v2/project-test-progress.js',
  'workbench/web-v2/test-history.js',
  'workbench/web-v2/test-progress.css',
  'workbench/web-v2/test-progress.js',
  'workbench/web-v2/theme-apple.css',
]);
function safe(relative,id) {
  if(id===batchRecoveryId)return batchRecoveryPaths.has(relative);
  if(id===uxId)return uxPaths.has(relative);
  if(id===stabilityId)return stabilityPaths.has(relative);
  if(id===nativeId)return nativePaths.has(relative);
  return id===officeId && typeof relative==='string' && /^(?:workbench\/server\/requirements\/[\w.-]+|workbench\/server\/requirements-routes\.mjs|workbench\/web-v2\/(?:case-assistant|requirements-api)\.js|workbench\/release\.json|portable-manifest\.json)$/.test(relative) && !relative.includes('..');
}
async function regular(root,relative,optional=false) {
  let current=root,item;
  for(const part of relative.split('/')) {
    current=path.join(current,part);item=await exists(current);
    if(!item) {if(optional)return null;fail('UPGRADE_FILE_MISSING');}
    if(item.isSymbolicLink())fail('UPGRADE_LINK_REFUSED');
  }
  if(!item.isFile())fail('UPGRADE_FILE_INVALID');
  return fs.readFile(current);
}
async function assertNativeDsh(root) {
  const directory='workbench/native/node_modules/@deepseek-ai/dsh/';
  try {
    const pkg=json(await regular(root,directory+'package.json'));
    if(pkg.name==='@deepseek-ai/dsh' && pkg.version==='0.2.0-rc.2') {
      await regular(root,directory+'lib/bin.js');
      return;
    }
  } catch {
    fail('UPGRADE_NATIVE_DSH_MISSING');
  }
  fail('UPGRADE_NATIVE_DSH_MISSING');
}
export async function assertStopped() {
  await new Promise((resolve,reject)=>{
    const socket=net.connect({host:'127.0.0.1',port:4322});
    const finish=error=>{socket.destroy();error?reject(error):resolve();};
    socket.once('connect',()=>finish(Error('UPGRADE_WORKBENCH_RUNNING')));
    socket.once('error',e=>finish(e.code==='ECONNREFUSED'?null:Error('UPGRADE_PORT_CHECK_FAILED')));
    socket.setTimeout(2000,()=>finish(Error('UPGRADE_PORT_CHECK_FAILED')));
  });
}
async function resolveProgram(selected,marker='portable-manifest.json') {
  if(typeof selected!=='string' || !path.isAbsolute(selected))fail('UPGRADE_SELECT_INSTALLATION');
  let root=path.resolve(selected);
  if(!(await exists(path.join(root,marker))) && await exists(path.join(root,'program',marker)))root=path.join(root,'program');
  if(!await exists(root))fail('UPGRADE_SELECT_INSTALLATION');
  const real=await fs.realpath(root);
  if(real.toLowerCase()!==root.toLowerCase() || (await fs.lstat(root)).isSymbolicLink())fail('UPGRADE_LINK_REFUSED');
  const packageFile=path.join(root,'package.json');
  if((await fs.lstat(packageFile)).isSymbolicLink() || json(await fs.readFile(packageFile)).name!=='deepseek-ui-test-agent' || !await exists(path.join(root,'runtime/node/node.exe')))fail('UPGRADE_UNSUPPORTED_INSTALLATION');
  return root;
}
export async function resolveInstallation(selected) {
  const root=await resolveProgram(selected);
  const manifest=json(await regular(root,'portable-manifest.json'));
  if(manifest.schema!=='workbench/portable-package-v1' || manifest.platform!=='win32-x64' || !Array.isArray(manifest.files))fail('UPGRADE_UNSUPPORTED_INSTALLATION');
  const names=new Set();
  for(const file of manifest.files) {
    if(typeof file.path!=='string' || file.path.includes('\\') || file.path.includes(':') || file.path.startsWith('/') || file.path.split('/').some(p=>!p||p==='.'||p==='..') || names.has(file.path))fail('UPGRADE_MANIFEST_INVALID');
    names.add(file.path);
  }
  return {root,manifest};
}
async function updatesDirectory(root,create=false) {
  let current=root;
  for(const part of ['workbench','.local','updates']) {
    current=path.join(current,part);const item=await exists(current);
    if(item?.isSymbolicLink() || item && !item.isDirectory())fail('UPGRADE_BACKUP_PATH_INVALID');
    if(create)await fs.mkdir(current,{recursive:true});
  }
  return current;
}
function isProcessAlive(pid) {
  try {process.kill(pid,0);return true;}
  catch(error) {
    if(error.code==='ESRCH')return false;
    if(error.code==='EPERM')return true;
    throw error;
  }
}
async function clearStaleLocks(base,isAlive) {
  for(const lock of upgradeLocks) {
    const file=path.join(base,lock),item=await exists(file);
    if(!item)continue;
    if(!item.isFile())fail('UPGRADE_IN_PROGRESS');
    const data=await fs.readFile(file,'utf8').catch(error=>{if(error.code==='ENOENT')return '';throw error;});
    let pid;
    try {pid=json(data)?.pid;} catch {}
    if(Number.isInteger(pid) && pid>0 && pid<=0x7fffffff && await isAlive(pid))fail('UPGRADE_IN_PROGRESS');
    await fs.unlink(file).catch(error=>{if(error.code!=='ENOENT')throw error;});
  }
}
async function withLock(base,id,run) {
  const lockName=upgrades.get(id).lock,lock=path.join(base,lockName);let handle;
  try {handle=await fs.open(lock,'wx');}catch(error){if(error.code==='EEXIST')fail('UPGRADE_IN_PROGRESS');throw error;}
  try {
    await handle.writeFile(bytes({pid:process.pid,id,started_at:new Date().toISOString()}));
    for(const other of upgradeLocks) {
      if(other!==lockName && await exists(path.join(base,other)))fail('UPGRADE_IN_PROGRESS');
    }
    return await run();
  } finally {
    await handle.close();await fs.unlink(lock);
  }
}
async function renameFile(temporary,file) {
  for(let attempt=0;;attempt++) {
    try {await fs.rename(temporary,file);return;}
    catch(error) {if(!['EPERM','EBUSY'].includes(error?.code) || attempt>=5)throw error;await new Promise(resolve=>setTimeout(resolve,60*(attempt+1)));}
  }
}
async function replace(root,relative,data,directory) {
  await regular(root,relative,true);
  const file=path.join(root,relative);await fs.mkdir(path.dirname(file),{recursive:true});
  // A crash during staging leaves the temporary file in the backup directory.
  const temporary=path.join(directory,'.program-'+randomUUID()+'.tmp');
  try {await fs.writeFile(temporary,data,{flag:'wx'});await renameFile(temporary,file);}
  finally {await fs.unlink(temporary).catch(()=>{});}
}
async function saveJournal(directory,journal) {
  const temporary=path.join(directory,`.journal-${randomUUID()}.tmp`);
  const handle=await fs.open(temporary,'wx');
  try {
    try {await handle.writeFile(bytes(journal));await handle.sync();}
    finally {await handle.close();}
    await fs.rename(temporary,path.join(directory,'journal.json'));
  } finally {await fs.unlink(temporary).catch(()=>{});}
}
function patchText(original,changes) {
  let text=original.toString('utf8');
  for(const {before,after} of changes) {
    if(!before || text.split(before).length!==2)fail('UPGRADE_VERSION_NOT_SUPPORTED');
    text=text.replace(before,()=>after);
  }
  return Buffer.from(text);
}
async function restore(root,directory,journal,{guard=false,prepared=false,appliedOnly=false}={}) {
  const backupRoot=path.join(directory,'files');
  if((await fs.lstat(backupRoot)).isSymbolicLink())fail('UPGRADE_LINK_REFUSED');
  const records=appliedOnly?journal.files.filter(row=>row.applied):journal.files;
  const restoreRecords=[];
  for(const record of records) {
    if(!safe(record.path,journal.id) || !/^[a-f0-9]{64}$/.test(record.after_sha256) || record.before_sha256!==null && !/^[a-f0-9]{64}$/.test(record.before_sha256))fail('UPGRADE_BACKUP_INVALID');
    const current=await regular(root,record.path,true);
    const digest=current===null?null:sha(current);
    const atBefore=prepared && digest===record.before_sha256;
    if((guard || prepared) && !atBefore && digest!==record.after_sha256)fail('UPGRADE_CHANGED_AFTER_INSTALL');
    const backup=record.before_sha256===null?null:await regular(backupRoot,record.path);
    if(backup!==null && sha(backup)!==record.before_sha256)fail('UPGRADE_BACKUP_INVALID');
    if(!atBefore)restoreRecords.push({name:record.path,backup});
  }
  if(guard || prepared) {
    journal.status='ROLLING_BACK';
    await saveJournal(directory,journal);
  }
  for(const {name,backup} of restoreRecords.reverse()) {
    if(backup===null)await fs.unlink(path.join(root,name)).catch(e=>{if(e.code!=='ENOENT')throw e;});
    else await replace(root,name,backup,directory);
  }
}
export async function upgradeInstallation({selected,bundle,checkOnly=false,portCheck=assertStopped,afterWrite=async()=>{}}) {
  await portCheck();
  const {root,manifest}=await resolveInstallation(selected);
  const definition=json(await fs.readFile(path.join(bundle,'upgrade.json')));
  const id=definition.id,upgrade=upgrades.get(id);
  if(definition.schema!=='workbench/incremental-upgrade-v1' || !upgrade || !Array.isArray(definition.payload) || !Array.isArray(definition.edits))fail('UPGRADE_BUNDLE_INVALID');
  const supportsNewEdits=id===stabilityId || id===uxId || id===batchRecoveryId;
  if(id===nativeId || supportsNewEdits)await assertNativeDsh(root);
  const installed=manifest.updates?.find(item=>item.id===id);
  if(installed) {
    for(const record of installed.files)if(!safe(record.path,id) || sha(await regular(root,record.path))!==record.sha256)fail('UPGRADE_CHANGED_AFTER_INSTALL');
    return {status:'ALREADY_CURRENT',version:manifest.release?.version,files:0};
  }
  const changes=new Map(),old=new Map(),unchanged=new Map();
  for(const item of definition.payload) {
    if(!safe(item.path,id) || changes.has(item.path) || !/^[a-f0-9]{64}$/.test(item.sha256))fail('UPGRADE_BUNDLE_INVALID');
    const data=await regular(path.join(bundle,'payload'),item.path);
    if(data.length!==item.bytes || sha(data)!==item.sha256)fail('UPGRADE_PAYLOAD_CHANGED');
    const previous=await regular(root,item.path,true);
    if(previous)fail('UPGRADE_NEW_FILE_ALREADY_EXISTS');
    changes.set(item.path,data);old.set(item.path,previous);
  }
  for(const item of definition.edits) {
    if(!safe(item.path,id) || changes.has(item.path) || unchanged.has(item.path) || !Array.isArray(item.variants))fail('UPGRADE_BUNDLE_INVALID');
    const previous=await regular(root,item.path,true);
    const previousSha=previous===null?null:sha(previous);
    const variant=item.variants.find(row=>row.before_sha256===previousSha);
    const recorded=manifest.files.find(row=>row.path===item.path);
    if(!variant) {
      if(previous===null && (recorded || !supportsNewEdits))fail('UPGRADE_FILE_MISSING');
      fail('UPGRADE_VERSION_NOT_SUPPORTED');
    }
    if(previous===null ? recorded : recorded?.sha256!==previousSha || recorded.bytes!==previous.length)fail('UPGRADE_INSTALLED_FILE_CHANGED');
    let changed;
    if(variant.payload===true) {
      changed=await regular(path.join(bundle,'payload'),item.path);
      if(changed.length!==variant.bytes || sha(changed)!==variant.after_sha256)fail('UPGRADE_PAYLOAD_CHANGED');
      if(previousSha===variant.after_sha256) {
        unchanged.set(item.path,previousSha);
        continue;
      }
    } else {
      if(previous===null)fail('UPGRADE_BUNDLE_INVALID');
      changed=patchText(previous,variant.changes);
      if(sha(changed)!==variant.after_sha256)fail('UPGRADE_BUNDLE_INVALID');
    }
    changes.set(item.path,changed);old.set(item.path,previous);
  }
  const releaseBytes=await regular(root,'workbench/release.json'),release=json(releaseBytes);
  if(release.schema!=='workbench/release-v1' || typeof release.version!=='string')fail('UPGRADE_UNSUPPORTED_INSTALLATION');
  const baseVersion=release.version;
  release.version=baseVersion+upgrade.suffix;
  if(!/^[0-9A-Za-z][0-9A-Za-z.+-]{0,79}$/.test(release.version))fail('UPGRADE_VERSION_INVALID');
  release.status='PENDING_ACCEPTANCE';release.incremental_update={id,base_version:baseVersion,requirement:definition.requirement};
  changes.set('workbench/release.json',bytes(release));old.set('workbench/release.json',releaseBytes);
  const updated=structuredClone(manifest);
  updated.release=release;
  for(const [name,data] of changes) {
    const record={path:name,bytes:data.length,sha256:sha(data)},index=updated.files.findIndex(row=>row.path===name);
    if(index<0)updated.files.push(record);else updated.files[index]=record;
  }
  updated.files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  updated.source_sha256=sha(bytes(updated.files.filter(row=>!row.path.startsWith('runtime/') && !row.path.startsWith('node_modules/') && !row.path.includes('/node_modules/'))));
  const installedFiles=[...changes].map(([name,data])=>({path:name,sha256:sha(data)}));
  for(const [name,digest] of unchanged)installedFiles.push({path:name,sha256:digest});
  updated.updates=[...(updated.updates || []),{id,base_version:baseVersion,files:installedFiles}];
  changes.set('portable-manifest.json',bytes(updated));old.set('portable-manifest.json',await regular(root,'portable-manifest.json'));
  if(checkOnly)return {status:'READY_TO_UPGRADE',base_version:baseVersion,version:release.version,files:changes.size};
  // Recheck just before writes: no partial upgrade if a workbench was started
  // while validation ran. The user keeps the application stopped during update.
  await portCheck();
  const base=await updatesDirectory(root,true);
  return withLock(base,id,async()=>{
    // Validate every preimage under the update lock before the first write.
    for(const [name,previous] of old) {
      const current=await regular(root,name,true);
      if((current===null)!==(previous===null) || current && sha(current)!==sha(previous))fail('UPGRADE_FILE_CHANGED_DURING_INSTALL');
    }
    for(const [name,digest] of unchanged) {
      const current=await regular(root,name,true);
      if(current===null || sha(current)!==digest)fail('UPGRADE_FILE_CHANGED_DURING_INSTALL');
    }
    const directory=path.join(base,new Date().toISOString().replace(/[:.]/g,'-')+'-'+randomUUID());
    await fs.mkdir(directory);
    const journal={schema:'workbench/incremental-backup-v1',id,status:'PREPARED',files:[]};
    for(const [name,data] of changes) {
      const previous=old.get(name),record={path:name,before_sha256:previous===null?null:sha(previous),after_sha256:sha(data),applied:false};
      journal.files.push(record);
      if(previous!==null) {
        const destination=path.join(directory,'files',name);await fs.mkdir(path.dirname(destination),{recursive:true});await fs.writeFile(destination,previous,{flag:'wx'});
      }
    }
    await saveJournal(directory,journal);
    try {
      for(const [name,data] of changes) {
        const current=await regular(root,name,true),before=old.get(name);
        if((current===null)!==(before===null) || current && sha(current)!==sha(before))fail('UPGRADE_FILE_CHANGED_DURING_INSTALL');
        await replace(root,name,data,directory);
        journal.files.find(row=>row.path===name).applied=true;
        if(sha(await regular(root,name))!==sha(data))fail('UPGRADE_WRITE_VERIFY_FAILED');
        await afterWrite(name);
      }
      journal.status='COMMITTED';await saveJournal(directory,journal);
      return {status:'UPGRADED',version:release.version,files:changes.size,backup:path.relative(root,directory)};
    }catch(error) {
      try {await restore(root,directory,journal,{appliedOnly:true});journal.status='ROLLED_BACK';await saveJournal(directory,journal);}
      catch {journal.status='ROLLBACK_FAILED';await saveJournal(directory,journal).catch(()=>{});fail('UPGRADE_ROLLBACK_FAILED');}
      throw error;
    }
  });
}
export async function rollbackInstallation({selected,id,portCheck=assertStopped,isAlive=isProcessAlive}) {
  await portCheck();
  if(id!==undefined && !upgrades.has(id))fail('UPGRADE_BUNDLE_INVALID');
  // Rollback checks the manifest against the journal like any other file.
  const root=await resolveProgram(selected,'package.json'),base=await updatesDirectory(root);
  if(!await exists(base))fail('UPGRADE_NO_BACKUP');
  await clearStaleLocks(base,isAlive);
  return withLock(base,id??officeId,async()=>{
    const entries=await fs.readdir(base,{withFileTypes:true});
    const directories=entries.filter(entry=>entry.isDirectory()).map(entry=>entry.name).sort().reverse();
    let transaction;
    for(const name of directories) {
      const directory=path.join(base,name),data=await regular(directory,'journal.json',true);
      if(data===null)continue;
      const journal=json(data);
      if(journal.schema!=='workbench/incremental-backup-v1' || !upgrades.has(journal.id) || id!==undefined && journal.id!==id)continue;
      const prepared=['PREPARED','ROLLING_BACK','ROLLBACK_FAILED'].includes(journal.status);
      if(prepared) {transaction={directory,journal,prepared};break;}
      if(!transaction && journal.status==='COMMITTED')transaction={directory,journal,prepared};
    }
    if(!transaction)fail('UPGRADE_NO_BACKUP');
    const {directory,journal,prepared}=transaction;
    if(!Array.isArray(journal.files))fail('UPGRADE_BACKUP_INVALID');
    await portCheck();
    await restore(root,directory,journal,prepared?{prepared:true}:{guard:true});
    journal.status='ROLLED_BACK';await saveJournal(directory,journal);
    return {status:'ROLLED_BACK',files:journal.files.length};
  });
}
const messages={
  UPGRADE_WORKBENCH_RUNNING:'工作台正在运行。请先保存输入，等待任务结束并正常退出，再进行升级或回退。',
  UPGRADE_SELECT_INSTALLATION:'请选择已安装的测试工作台目录，目录中应包含 program，或同时包含 runtime 和 workbench。',
  UPGRADE_VERSION_NOT_SUPPORTED:'旧版程序文件与本升级包支持的版本不匹配，未覆盖程序。请保留版本信息并联系维护者。',
  UPGRADE_INSTALLED_FILE_CHANGED:'待更新程序文件已被修改，未覆盖。请核对原安装包。',
  UPGRADE_CHANGED_AFTER_INSTALL:'升级后的文件又发生了变化，未强制覆盖或回退，请联系维护者。',
  UPGRADE_PAYLOAD_CHANGED:'升级包文件校验失败，请重新获取完整升级包。',
  UPGRADE_NATIVE_DSH_MISSING:'所选安装目录缺少完整的原生 DSH 0.2.0-rc.2。请选择包含此版本的原安装目录。',
  UPGRADE_NO_BACKUP:'这个目录没有可回退的本次升级备份。',
  UPGRADE_IN_PROGRESS:'这个目录已有升级操作或中断记录。请等待当前操作结束；如仍无法继续，请保留备份联系维护者。',
  UPGRADE_ROLLBACK_FAILED:'更新失败且自动回退未完成。请保留 workbench/.local/updates 备份并联系维护者，暂勿启动。',
};
if(process.argv[1] && path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2),value=name=>args.includes(name)?args[args.indexOf(name)+1]:undefined;
  const work=args.includes('--rollback')?rollbackInstallation({selected:value('--target'),id:args.includes('--id')?value('--id')??'':undefined}):upgradeInstallation({selected:value('--target'),bundle:value('--bundle'),checkOnly:args.includes('--check-only')});
  work.then(result=>console.log(JSON.stringify(result))).catch(error=>{
    const code=/^UPGRADE_[A-Z_]+$/.test(error.message)?error.message:['EACCES','EPERM'].includes(error.code)?'UPGRADE_WRITE_PERMISSION':'UPGRADE_FAILED';
    console.error((messages[code] || '未完成更新，未更换环境或修改用户配置。请保留错误码联系维护者。')+'\n'+code);process.exitCode=1;
  });
}
