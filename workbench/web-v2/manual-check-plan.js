// Shared by the editor and executor: detection proposes an observation, never a business expectation.
export function manualCheckForStep(step,{allowIncomplete=false}={}) {
  const mode = step.verification_mode || 'DETECT';
  if (!['DETECT', 'AUTO', 'MANUAL', 'MIXED'].includes(mode)) throw Error('MANUAL_CHECK_MODE_INVALID');
  if (step.manual_expected != null && (typeof step.manual_expected !== 'string' || step.manual_expected.length > 4000)) throw Error('MANUAL_CHECK_EXPECTED_INVALID');
  const expected = (step.manual_expected || step.expected || '').trim();
  const physical = /人工.*(?:确认|观察)|现场.*(?:确认|观察)|实物.*反馈|肉眼|听(?:到|见)|蜂鸣器.*(?:响|鸣|声)|指示灯.*(?:亮|灭|闪)|(?:电机|马达|风扇).*(?:转动|停止转动)|设备.*(?:振动|震动)|打印机.*出纸/.test(step.expected || '');
  if (mode === 'AUTO' || mode === 'DETECT' && !physical) return null;
  if (!expected) {if(allowIncomplete)return null;throw Error('MANUAL_CHECK_EXPECTED_REQUIRED');}
  return { order: step.order, action: step.action, expected, mode: mode === 'DETECT' ? 'MIXED' : mode, detected: mode === 'DETECT' };
}

export const manualCheckPlan = (content,options={}) => (content?.steps || []).map(step=>manualCheckForStep(step,options)).filter(Boolean);

export function manualCheckFields(step, escape) {
  const selected = step.verification_mode || 'DETECT';
  return `<label class="field"><span>验证方式</span><select data-verification-mode>${[['DETECT','自动识别人工检查项'],['AUTO','自动验证'],['MANUAL','人工观察实物'],['MIXED','自动验证 + 人工观察']].map(([value,label])=>`<option value="${value}" ${selected===value?'selected':''}>${label}</option>`).join('')}</select></label><label class="field"><span>人工观察预期（留空沿用对应预期）</span><textarea data-manual-expected maxlength="4000" rows="2">${escape(step.manual_expected || '')}</textarea><small>运行前先提示观察人员准备；自动断言仍保留。可明确选择验证方式，修正自动识别。</small></label>`;
}
