import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const MANUAL_WAIT_MS = 5 * 60 * 1000;
const now = () => new Date().toISOString();
export function interruptManualChecks(task) {
  for (const check of task.manual_checks || []) if (check.status === 'WAITING') {
    check.status = 'INTERRUPTED'; check.finished_at = now(); check.actual = '服务中断，未取得人工判定；操作不会自动重发。';
  }
}

// Only the same-origin human endpoint may settle these waits. The runner can request a check, not answer it.
export class ManualChecks {
  constructor(manager, {waitMs = MANUAL_WAIT_MS} = {}) { this.manager = manager; this.waitMs = waitMs; this.pending = new Map(); }
  async wait({projectId, taskId, identity, plan, runDirectory, signal}, order, phase) {
    const step = plan.find(item => item.order === order);
    if (!step || !['READY','OBSERVE'].includes(phase)) throw Error('MANUAL_CHECK_REQUEST_INVALID');
    const history = (await this.manager.get(projectId, taskId)).manual_checks || [];
    if (history.some(row => row.run_id === identity.run_id && row.order === order && row.phase === phase)) throw Error('MANUAL_CHECK_ALREADY_REQUESTED');
    if (phase === 'OBSERVE' && !history.some(row => row.run_id === identity.run_id && row.order === order && row.phase === 'READY' && row.status === 'READY')) throw Error('MANUAL_CHECK_NOT_READY');
    if (signal?.aborted) throw Error('MANUAL_CHECK_CANCELLED');
    const check = {...identity, id: randomUUID(), order, phase, action: step.action, expected: step.expected,
      status: 'WAITING', created_at: now(), deadline: new Date(Date.now()+this.waitMs).toISOString(), attachments: []};
    let resolve, reject;
    const promise = new Promise((yes,no) => {resolve=yes;reject=no;});
    const pending = {projectId,taskId,check,runDirectory,resolve,reject,signal};
    this.pending.set(check.id,pending);
    try {
      await this.manager.update(projectId,taskId,task=>{
        (task.manual_checks ||= []).push(check);
        task.stage = `${phase==='READY'?'等待人工准备':'等待实物反馈确认'} · ${identity.executed_external_id} 第 ${order} 步`;
      });
    } catch(error) {this.pending.delete(check.id);throw error;}
    const finish = status => {void this.settle(pending,{status,actual:status==='TIMED_OUT'?'人工确认等待超时，未获得判定。':'运行已停止，未获得人工判定。',actor:null}).catch(reject);};
    pending.timer = setTimeout(()=>finish('TIMED_OUT'),this.waitMs);
    pending.abort = ()=>finish('CANCELLED');
    signal?.addEventListener('abort',pending.abort,{once:true});
    if(signal?.aborted)pending.abort();
    return promise.finally(()=>{clearTimeout(pending.timer);signal?.removeEventListener('abort',pending.abort);this.pending.delete(check.id);});
  }
  async settle(pending, decision) {
    // update() serializes races between timeout, user submission, cancellation and duplicate tabs.
    let saved;
    await this.manager.update(pending.projectId,pending.taskId,task=>{
      const check = task.manual_checks?.find(row=>row.id===pending.check.id);
      if (!check || check.status!=='WAITING') throw Error('MANUAL_CHECK_ALREADY_SETTLED');
      if (decision.actor && (pending.signal?.aborted || Date.now() >= Date.parse(check.deadline))) throw Error('MANUAL_CHECK_EXPIRED');
      Object.assign(check,decision,{finished_at:now()}); saved=structuredClone(check);
      task.stage = decision.status==='READY'?'观察人员已准备，继续执行当前步骤':decision.status==='PASSED'?'人工确认通过，继续测试': '人工检查已结束，正在保存结果';
    });
    pending.resolve(saved);
    return saved;
  }
  async answer(projectId,taskId,id,input) {
    const pending=this.pending.get(id);
    if(!pending || pending.projectId!==projectId || pending.taskId!==taskId)throw Error('MANUAL_CHECK_NOT_ACTIVE');
    const status=input?.status, actor=typeof input?.actor==='string'?input.actor.trim():'';
    const actual=typeof input?.actual==='string'?input.actual.trim():'';
    const choices=pending.check.phase==='READY'?['READY','UNABLE']:['PASSED','FAILED','UNABLE'];
    if(!choices.includes(status)||!actor||actor.length>120||actual.length>4000||status!=='READY'&&!actual)throw Error('MANUAL_CHECK_DECISION_INVALID');
    // Validate all bytes before any writes; filenames are generated, never supplied paths.
    const attachments=validateAttachments(input.attachments || []);
    const saved=[];
    for(const file of attachments){
      const relative=`manual-evidence/${randomUUID()}.${file.extension}`;
      await fs.mkdir(path.join(pending.runDirectory,'manual-evidence'),{recursive:true});
      await fs.writeFile(path.join(pending.runDirectory,relative),file.bytes,{flag:'wx'});
      saved.push({name:file.name,relative_path:relative,mime_type:file.mime,source:'HUMAN_PHYSICAL_OBSERVATION'});
    }
    return this.settle(pending,{status,actor,actual:actual||'观察人员已准备就绪。',attachments:saved,verification_source:'HUMAN_SELF_REPORTED'});
  }
  async finishRun(runId){
    for(const pending of this.pending.values())if(pending.check.run_id===runId){
      try{await this.settle(pending,{status:'INTERRUPTED',actual:'执行进程已结束，未取得人工判定；未重发操作。',actor:null});}
      catch(error){if(error.message!=='MANUAL_CHECK_ALREADY_SETTLED')throw error;}
    }
  }
}

export function validateAttachments(input) {
  if(!Array.isArray(input)||input.length>3)throw Error('MANUAL_EVIDENCE_INVALID');
  let total=0;
  return input.map(file=>{
    if(!file || typeof file.name!=='string'||file.name.length>180||typeof file.base64!=='string'||!/^[A-Za-z0-9+/]*={0,2}$/.test(file.base64))throw Error('MANUAL_EVIDENCE_INVALID');
    const bytes=Buffer.from(file.base64,'base64'); total+=bytes.length;
    if(!bytes.length||total>15*1024*1024)throw Error('MANUAL_EVIDENCE_TOO_LARGE');
    const type=bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))?['png','image/png']:
      bytes[0]===255&&bytes[1]===216&&bytes[2]===255?['jpg','image/jpeg']:
      bytes.subarray(0,4).equals(Buffer.from([26,69,223,163]))?['webm','video/webm']:
      bytes.subarray(4,8).toString()==='ftyp'?['mp4','video/mp4']:null;
    if(!type||file.mime!==type[1])throw Error('MANUAL_EVIDENCE_TYPE_INVALID');
    return {bytes,name:path.basename(file.name),extension:type[0],mime:type[1]};
  });
}
