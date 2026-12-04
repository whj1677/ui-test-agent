import fs from 'node:fs/promises';
import path from 'node:path';
import {StartingRequests} from './request-receipts.mjs';
import { randomUUID, createHash } from 'node:crypto';
import { batchChecks, resolveTrialCandidate } from './build/candidate-trials.mjs';
import { writeAtomicJson } from './atomic-json.mjs';

export const reviewFor = (manager, selection) => (manager.requirementReviews || []).find(r =>
  ['project_id','case_id','case_version','content_sha256','source_task_id','bundle_sha256'].every(k => r[k] === selection[k])) || null;
export const rejectedReview = review => ['NOT_ACCEPTED_ACTION_CHANGED','BUSINESS_DIFFERENCE_WITH_COVERAGE_GAP','FROZEN_CASE_INPUT_CONFLICT'].includes(review?.requirements_status);
const failedScript = candidate => candidate?.technical_status === 'INCOMPLETE' && candidate?.human_review_status === 'NOT_READY';
const terminal = new Set(['FINISHED','CANCELLED','INTERRUPTED']);
const now = () => new Date().toISOString();

// Durable preview is the frozen selection, not a second execution system.
export class BatchManager {
  constructor({root, buildManager, caseStore, runStore, atomicJson = writeAtomicJson}) { Object.assign(this,{root,buildManager,caseStore,runStore,atomicJson}); this.startingRequests=new StartingRequests(); this.queue=Promise.resolve(); this.writeQueue=Promise.resolve(); this.active=null; this.starting=false; }
  serial(fn) { const p=this.queue.then(fn,fn);this.queue=p.catch(()=>{});return p; }
  file(id) { if(!/^batch-[a-f0-9-]{36}$/.test(id))throw Error('BATCH_ID_INVALID');return path.join(this.root,id+'.json'); }
  save(b) { const snapshot=structuredClone(b); const operation=async()=>{await this.atomicJson(this.file(b.batch_id),snapshot);return b;};const next=this.writeQueue.then(operation,operation).catch(error=>{this.buildManager.reportStorageFault(error,'batch_save');throw error;});this.writeQueue=next.catch(()=>{});return next; }
  async get(id, project, includeTiming = false) {
    let batch;
    try { batch = JSON.parse(await fs.readFile(this.file(id), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') throw Error('BATCH_NOT_FOUND'); throw error; }
    if (project && batch.project_id !== project) throw Error('BATCH_PROJECT_MISMATCH');
    if (includeTiming) {
      for (const item of batch.items) {
        if (!item.run_id || item.execution_timing) continue;
        const run = await this.runStore.getRun(item.run_id);
        if (run?.batch_id === id && run.project_id === batch.project_id)
          item.execution_timing = {started_at:run.started_at, finished_at:run.finished_at};
      }
    }
    return batch;
  }
  async list(project) {
    const files=await fs.readdir(this.root).catch(error=>{if(error.code==='ENOENT')return [];throw error;});
    const all=await Promise.all(files.filter(f=>/^batch-[a-f0-9-]{36}\.json$/.test(f)).map(f=>this.get(f.slice(0,-5))));return all.filter(b=>!project||b.project_id===project).sort((a,b)=>b.created_at.localeCompare(a.created_at)); }
  async init() { await fs.mkdir(this.root,{recursive:true});for(const b of await this.list())if(['QUEUED','RUNNING','STOPPING'].includes(b.state)){b.state='INTERRUPTED';b.finished_at=now();for(const i of b.items)if(['QUEUED','RUNNING'].includes(i.state)){const r=i.run_id&&await this.runStore.getRun(i.run_id);i.state=r?.execution_status==='FINISHED'?'FINISHED':'NOT_RUN';i.reason=r?.execution_status==='FINISHED'?(r.technical_error?.code||null):'SERVICE_INTERRUPTED_NO_REPLAY';if(r){i.result=r.status;i.complete_pass=r.complete_pass;}}await this.save(b);} }
  async requestReceipt(project, requestId) {
    if (this.startingRequests.has(project, requestId)) return {status:'STARTING', task:null};
    const task = (await this.list(project)).find(b => b.request_id === requestId || b.preview_request_id === requestId);
    return {status:task ? 'FOUND' : this.startingRequests.has(project, requestId) ? 'STARTING' : 'NOT_FOUND', task:task || null};
  }
  async preview(request, {persist = true} = {}) {
    const {project_id, preview_request_id} = request;
    if (!persist || preview_request_id === undefined) return this.buildPreview(request, persist);
    if (!/^[-\w]{8,100}$/.test(preview_request_id)) throw Error('BATCH_REQUEST_INVALID');
    return this.startingRequests.track(project_id, preview_request_id, this.serial(async () => {
      const fingerprint = createHash('sha256').update(JSON.stringify(request)).digest('hex');
      const previous = (await this.list(project_id)).find(b => b.preview_request_id === preview_request_id || b.request_id === preview_request_id);
      if (previous) {
        if (previous.preview_sha256 !== fingerprint) throw Error('BATCH_REQUEST_CONFLICT');
        return previous;
      }
      const preview = await this.buildPreview(request, false);
      return this.save({...preview, batch_id:'batch-' + randomUUID(), preview_request_id, preview_sha256:fingerprint});
    }));
  }
  async buildPreview(request, persist) {
    const {project_id,scope,case_ids,selections=[],software_version='',mode='technical'}=request;
    if(!['single','selected','project'].includes(scope)||!['technical','diagnostic'].includes(mode)||typeof software_version!=='string'||software_version.length>160||!Array.isArray(selections))throw Error('BATCH_REQUEST_INVALID');
    const project=await this.caseStore.getProject(project_id);if(!project)throw Error('CASE_PROJECT_NOT_FOUND');
    const ids=scope==='project'?project.cases.map(c=>c.case_id):case_ids;
    if(!Array.isArray(ids)||!ids.length||new Set(ids).size!==ids.length||(scope==='single'&&ids.length!==1))throw Error('BATCH_SELECTION_INVALID');
    if(selections.some(s=>!ids.includes(s.case_id))||new Set(selections.map(s=>s.case_id)).size!==selections.length)throw Error('BATCH_SELECTION_INVALID');
    const items=[];
    const checks = batchChecks(project);
    let automationContext;
    for(const id of ids){
      const item=project.cases.find(c=>c.case_id===id);if(!item)throw Error('BATCH_CROSS_PROJECT_CASE');
      const explicit=selections.find(s=>s.case_id===id),v=item.versions.find(v=>v.version===(explicit?.case_version??item.current_version));if(!v)throw Error('BATCH_CASE_VERSION_INVALID');
      if(v.content.case_type==='BACKEND'){
        const candidates=this.backendManager?(await this.backendManager.automation(project_id,id,v.version,checks)).candidates:[];
        const matches=candidates.filter(c=>c.applies_to_selected_version);
        const chosen=explicit?matches.find(c=>Object.keys(c.selection).every(k=>c.selection[k]===explicit[k])):matches.length===1?matches[0]:null;
        const reason=chosen?.reason||(!chosen?(matches.length>1?'SCRIPT_SELECTION_REQUIRED':this.backendManager?'BACKEND_CONFIRMED_PLAN_REQUIRED':'BACKEND_EXECUTOR_NOT_CONFIGURED'):null);
        const env=chosen&&!reason?await this.backendManager.get(project_id,chosen.selection.environment_id):null;
        items.push({case_id:id,external_id:v.content.external_id,title:v.content.title,case_version:v.version,content_sha256:v.content_sha256,
          selection:chosen?.selection||null,script_version:chosen?.script_version||null,available_versions:[...new Set(candidates.map(c=>c.selection.case_version))],
          environment_identity:env?{environment_id:env.environment_id,configuration_sha256:env.configuration_sha256}:null,
          environment_name:env?.name || null,
          state:reason?'BLOCKED':'QUEUED',reason,qualification:chosen?'CONFIRMED_HTTP_PLAN_NOT_PRODUCT_APPROVAL':'NO_APPLICABLE_SCRIPT'});
        continue;
      }
      if (!automationContext) automationContext = typeof this.buildManager.store?.listTasks === 'function'
        ? { allTasks: await this.buildManager.store.listTasks(), checks } : { checks };
      const candidates=(await this.buildManager.caseAutomation(project_id,id,v.version,automationContext)).candidates;
      const matches=candidates.filter(c=>c.applies_to_selected_version);
      const selectable=mode==='diagnostic'?matches:matches.filter(c=>!failedScript(c));
      const runnable=mode==='diagnostic'?[]:selectable.filter(c=>!c.reason && c.technical_status==='TECHNICAL_VALIDATION_PASSED' && !rejectedReview(reviewFor(this.buildManager,c.selection)));
      const chosen=explicit?matches.find(c=>JSON.stringify(c.selection)===JSON.stringify(explicit)):selectable.length===1?selectable[0]:runnable.length===1?runnable[0]:null;
      let reason=mode!=='diagnostic' && (failedScript(chosen) || !chosen && matches.length && !selectable.length)
        ? 'SCRIPT_GENERATION_FAILED'
        : chosen?.reason||(!chosen?(selectable.length>1?'SCRIPT_SELECTION_REQUIRED':candidates.length?'CASE_VERSION_NOT_APPLICABLE':'SCRIPT_MISSING'):null);
      const review=chosen?reviewFor(this.buildManager,chosen.selection):null;
      if(rejectedReview(review)&&mode!=='diagnostic')reason='REQUIREMENTS_REJECTED_DIAGNOSTIC_ONLY';
      const env=chosen&&this.buildManager.candidateTrialEnvironments.find(e=>e.id===chosen.selection.environment_id);
      items.push({case_id:id,external_id:v.content.external_id,title:v.content.title,case_version:v.version,content_sha256:v.content_sha256,selection:chosen?.selection||null,script_version:chosen?.script_version||null,available_versions:[...new Set(candidates.map(c=>c.selection.case_version))],environment_identity:env?.configurationIdentity||null,requirement_review:review,qualification:chosen?(chosen.human_review_status==='NOT_REQUIRED' && chosen.validation_source==='SELF_TEST'?'SELF_TEST_PASSED':'LIMITED_TECHNICAL_TRIAL_NOT_APPROVED'):'NO_APPLICABLE_SCRIPT',state:reason?'BLOCKED':'QUEUED',reason});
    }
    const result={schema:'workbench/test-batch-v1',batch_id:persist?'batch-'+randomUUID():null,project_id,scope,mode,software_version:software_version.trim()||null,software_version_source:software_version.trim()?'USER_LABEL_NOT_DEPLOYMENT_PROOF':'NOT_PROVIDED',project_revision:project.revision,created_at:now(),state:'PREVIEW',items,harness_starts:0,model_calls:0};
    return persist?this.save(result):result;
  }
  async start(id,project,request) { return this.startingRequests.track(project, request.request_id, this.serial(async()=>{
    const m=this.buildManager;
    const b=await this.get(id,project);
    if(b.request_id){if(b.request_id!==request.request_id||b.allow_partial!==request.allow_partial)throw Error('BATCH_REQUEST_CONFLICT');return b;}
    m.assertStorageWritable();
    if(this.starting||this.active||m.generationStarting||m.generationOwner||m.active||m.starting||m.otherActive())throw Error('BATCH_EXECUTOR_BUSY');
    this.starting=true;m.batchStarting=true;
    try {
    if(b.state!=='PREVIEW'||!/^[-\w]{8,100}$/.test(request.request_id||''))throw Error('BATCH_REQUEST_INVALID');
    if((await this.list(project)).some(other=>other.preview_request_id===request.request_id || other.batch_id!==id&&other.request_id===request.request_id))throw Error('BATCH_REQUEST_CONFLICT');
    if(b.items.some(i=>i.state==='BLOCKED')&&request.allow_partial!==true)throw Error('BATCH_PARTIAL_CONFIRMATION_REQUIRED');
    if(this.active||m.generationOwner||m.generationStarting||m.active||m.starting||m.otherActive())throw Error('BATCH_EXECUTOR_BUSY');
    if(!b.items.some(i=>i.state==='QUEUED'))throw Error('BATCH_NO_RUNNABLE_CASES');
    // Revalidate the frozen selection before recording admission, as well as at execution.
    const checks = batchChecks(await this.caseStore.getProject(project));
    for(const item of b.items.filter(i=>i.state==='QUEUED')){
      m.assertStorageWritable();
      await this.validateEnvironment(item,b,checks);
    }
    if(this.active||m.generationOwner||m.active||m.starting||m.otherActive())throw Error('BATCH_EXECUTOR_BUSY');
    m.assertStorageWritable();
    if (this.codegate) {
      const environments = new Set(b.items.filter(i => i.state === 'QUEUED').map(i => i.environment_name || i.selection.environment_id));
      const frozen = await this.codegate.freeze(project, b.items, {build_label: b.software_version,
        environment: environments.size === 1 ? [...environments][0] : null, executed_at: now()});
      if (frozen) {
        for (const entry of frozen.entries) entry.actual_executed_at = null;
        b.codegate = frozen;
      }
    }
    b.request_id=request.request_id;b.allow_partial=request.allow_partial;b.state='QUEUED';b.started_at=now();b.service_identity=m.store.serviceIdentity||null;await this.save(b);
    m.assertStorageWritable();
    m.batchOwner=id;m.batchToken=randomUUID();this.active={id,token:m.batchToken,cancelled:false,controller:new AbortController(),batch:b};this.completion=this.execute(b).finally(()=>{m.batchOwner=null;m.batchToken=null;this.active=null;});
    void this.completion.catch(error=>m.reportStorageFault(error,'batch_background_completion'));
    return b;
    } finally {this.starting=false;m.batchStarting=false;}
  })); }
  async validateEnvironment(item,b,checks) {
    const backend=item.selection.kind==='HTTP_JSON';
    const {environment}=backend?await this.backendManager.resolveSelection(item.selection,checks)
      :await resolveTrialCandidate(this.buildManager,{...item.selection,lane:'normal',diagnostic:b.mode==='diagnostic'},true,checks);
    const identity=backend?{environment_id:environment.environment_id,configuration_sha256:environment.configuration_sha256}:environment?.configurationIdentity||null;
    if(JSON.stringify(identity)!==JSON.stringify(item.environment_identity))throw Error('BATCH_ENVIRONMENT_CONFIGURATION_CHANGED');
  }
  async execute(b) {
    try {
      b.state='RUNNING';await this.save(b);
      const blockedEnvironments=new Set();
      for(const item of b.items){
        this.buildManager.assertStorageWritable();
        if(item.state!=='QUEUED')continue;
        if(this.active.cancelled){item.state='NOT_RUN';item.reason='BATCH_CANCELLED';continue;}
        if(blockedEnvironments.has(item.selection.environment_id)){item.state='BLOCKED';item.reason='SHARED_ENVIRONMENT_UNAVAILABLE';continue;}
        try {
          await this.validateEnvironment(item,b);
          const {signal} = this.active.controller;
          if (signal.aborted) { item.state='NOT_RUN'; item.reason='BATCH_CANCELLED'; continue; }
          const backend=item.selection.kind==='HTTP_JSON';
          const run=backend?await this.backendManager.start(item.selection,{batch_id:b.batch_id,software_version:b.software_version,signal})
            :await this.buildManager.startCandidateTrial({...item.selection,lane:'normal',request_id:b.batch_id+'-'+b.items.indexOf(item),batch_id:b.batch_id,batch_token:this.active.token,diagnostic:b.mode==='diagnostic'},signal);
          if (b.codegate) {
            const entry = run.codegate?.entries[0] ?? b.codegate.entries[b.items.indexOf(item)];
            b.codegate.entries[b.items.indexOf(item)] = {...entry, actual_executed_at: run.started_at};
          }
          item.run_id=run.run_id;item.execution_timing={started_at:run.started_at};item.state='RUNNING';await this.save(b);
          await this.runStore.updateRun(run.run_id,r=>({...r,batch_id:b.batch_id,software_version:b.software_version,requirement_review:item.requirement_review,qualification:item.qualification}));
          await (backend?this.backendManager:this.buildManager).completions.get(run.run_id);
          const done=await this.runStore.getRun(run.run_id);item.state=done.business_verdict_settled?'FINISHED':done.execution_status==='CANCELLED'?'CANCELLED':done.result?'FINISHED':'BLOCKED';item.execution_timing={started_at:done.started_at,finished_at:done.finished_at};item.result=done.status;item.complete_pass=done.complete_pass;item.reason=done.technical_error?.code||null;
          if(item.reason&&/ENVIRONMENT|SITE_|ECONN|AUTH_SESSION/.test(item.reason))blockedEnvironments.add(item.selection.environment_id);
        }catch(e){if(this.buildManager.storageFault)throw e;if(this.active.cancelled){item.state='NOT_RUN';item.reason='BATCH_CANCELLED';continue;}item.state='BLOCKED';item.reason=e.message;if(/ENVIRONMENT|SITE_|AUTH_SESSION/.test(e.message))blockedEnvironments.add(item.selection.environment_id);}
        await this.save(b);
      }
      b.state=this.active.cancelled?'CANCELLED':'FINISHED';
    }catch(e){b.state='INTERRUPTED';b.error=e.message;for(const i of b.items)if(['RUNNING','QUEUED'].includes(i.state)){i.state='NOT_RUN';i.reason='BATCH_ENGINEERING_INTERRUPTED';}if(this.buildManager.storageFault)throw e;}
    b.finished_at=now();await this.save(b);
  }
  async stop(id,project) {
    const active = this.active;
    if (active?.id !== id || project && project !== active.batch.project_id) {
      const batch = await this.get(id,project);
      if (terminal.has(batch.state)) return batch;
      throw Error('BATCH_NOT_ACTIVE');
    }
    if (terminal.has(active.batch.state)) return this.get(id,project);
    active.cancelled = true;
    active.controller.abort('cancelled');
    const runner = this.backendManager?.active?.run_id
      ? this.backendManager.cancel(active.batch.project_id, this.backendManager.active.run_id)
      : this.buildManager.active?.runId ? this.buildManager.stopCandidateTrial(this.buildManager.active.runId) : null;
    active.batch.state = 'STOPPING';
    active.batch.cancel_requested_at ||= now();
    await Promise.all([runner, this.save(active.batch)]);
    return this.get(id,project);
  }
}
