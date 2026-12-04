// These fields are emitted by /api/health even when an executor has no work.
const indicators = [
  'preparing', 'active_demonstration_id', 'active_run_id', 'active_build_task_id',
  'active_batch_id', 'active_script_operation_id', 'active_backend_generation_batch_id', 'backend',
  'requirements.active', 'requirements.starting', 'requirements.document_reads', 'case_import.document_reads',
  'workbench_window.starting', 'workbench_window.document_reads', 'workbench_window.pending_downloads',
  'workbench_window.dialog_pending', 'case_assistant.active_turn_id', 'case_assistant.starting',
  'case_assistant.storage_fault', 'native_dsh.active_task_id', 'native_dsh.starting', 'native_dsh.state_unconfirmed',
  'run_storage_error', 'storage_fault',
];

export function assessServiceActivity(health) {
  const reasons = [], missing = [];
  for (const field of indicators) {
    const value = field.split('.').reduce((object, key) => object?.[key], health);
    if (value === undefined) missing.push(field);
    else if (value) reasons.push(field);
  }
  if (health?.accepting === false || ['stopping','degraded'].includes(health?.status)) reasons.push('service_unavailable');
  if (health?.build_diagnostics?.storage_status === 'FAILED') reasons.push('build_diagnostics.storage_status');
  if ([health, health?.native_dsh, health?.requirements, health?.backend].some(component =>
    [component?.status, component?.state, component?.phase].includes('STOP_UNCONFIRMED'))) reasons.push('STOP_UNCONFIRMED');
  const busy = reasons.length > 0;
  if (missing.length) reasons.push('无法确认可重启，健康快照缺少 ' + missing.join(', '));
  return {busy, reasons, confirmable: missing.length === 0};
}
