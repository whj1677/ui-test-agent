import test from 'node:test';
import assert from 'node:assert/strict';
import {assessServiceActivity} from '../server/service-activity.mjs';

function idleHealth() {
  return {service:'approved-test-workbench',status:'ready',preparing:false,
    active_demonstration_id:null,active_run_id:null,active_build_task_id:null,active_batch_id:null,
    active_script_operation_id:null,active_backend_generation_batch_id:null,backend:null,
    requirements:{active:null,starting:false,document_reads:0},case_import:{document_reads:0},
    workbench_window:{open:true,starting:false,document_reads:0,pending_downloads:0,dialog_pending:false},
    case_assistant:{active_turn_id:null,starting:false,storage_fault:false},
    native_dsh:{active_task_id:null,starting:false,state_unconfirmed:false},storage_fault:false,run_storage_error:null};
}

test('an open idle window is restartable and each independent activity blocks restart',()=>{
  assert.deepEqual(assessServiceActivity(idleHealth()),{busy:false,reasons:[],confirmable:true});
  for(const [field,value] of [
    ['preparing',true],['active_run_id','r'],['active_build_task_id','b'],['active_batch_id','b'],
    ['active_demonstration_id','d'],['active_script_operation_id','s'],['active_backend_generation_batch_id','b'],
    ['backend',{plan_id:'p'}],['requirements.active',{}],['requirements.starting',true],['requirements.document_reads',1],
    ['case_import.document_reads',1],['workbench_window.document_reads',1],['workbench_window.starting',true],
    ['workbench_window.pending_downloads',1],['workbench_window.dialog_pending',true],
    ['case_assistant.active_turn_id','t'],['case_assistant.starting',true],['case_assistant.storage_fault',true],
    ['native_dsh.active_task_id','t'],['native_dsh.starting',true],['native_dsh.state_unconfirmed',true],
    ['storage_fault',true],['run_storage_error',{}],['native_dsh.status','STOP_UNCONFIRMED'],
  ]) {
    const health=idleHealth(),parts=field.split('.'),key=parts.pop();
    (parts.length?health[parts[0]]:health)[key]=value;
    const result=assessServiceActivity(health);
    assert.equal(result.busy,true,field);assert.ok(result.reasons.length);
  }
});

test('official verifier explains why a legacy service cannot be confirmed idle',async t=>{
  const health=idleHealth();
  delete health.native_dsh;
  assert.equal(assessServiceActivity(health).confirmable,false);
  t.mock.method(globalThis,'fetch',async url=>{
    assert.equal(url,'http://127.0.0.1:4322/api/health');
    return Response.json(health);
  });
  await assert.rejects(import('../scripts/verify-official-workbench.mjs'),/无法确认可重启.*native_dsh/);
});
