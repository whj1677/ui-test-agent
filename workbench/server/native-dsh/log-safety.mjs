// Free-form Playwright text can contain arbitrary page data. Keep only fixed
// vocabulary and structural metadata; pattern replacement cannot make it safe.
const statuses = new Set(['passed', 'failed', 'timedout', 'skipped', 'interrupted', 'running']);
const matchers = ['toHaveURL', 'toHaveAttribute', 'toHaveText', 'toContainText', 'toBeVisible', 'toBeHidden', 'toHaveCount', 'toBe', 'toEqual', 'toStrictEqual', 'toContain', 'toHaveLength'];
const codes = new Set(`NATIVE_SOURCE_SYMLINK_NOT_ALLOWED NATIVE_SOURCE_SYNTAX_INVALID NATIVE_DYNAMIC_DEPENDENCY_NOT_ALLOWED NATIVE_ENTRY_NOT_IN_SOURCE_BUNDLE NATIVE_EXTERNAL_DEPENDENCY_NOT_ALLOWED NATIVE_DEPENDENCY_PATH_INVALID NATIVE_DEPENDENCY_OUTSIDE_WORKSPACE NATIVE_DEPENDENCY_NOT_SNAPSHOTTED NATIVE_SOURCE_BUNDLE_TOO_LARGE NATIVE_SOURCE_CHANGED_DURING_SNAPSHOT NATIVE_EXECUTED_SOURCE_CHANGED NATIVE_FROZEN_SOURCE_BINDING_MISMATCH NATIVE_FROZEN_SOURCE_MANIFEST_INVALID NATIVE_FROZEN_SOURCE_PATH_INVALID NATIVE_FROZEN_SOURCE_FILE_INVALID NATIVE_FROZEN_SOURCE_CHANGED NATIVE_FROZEN_ENTRY_MISMATCH NATIVE_ARTIFACT_SYMLINK_NOT_ALLOWED NATIVE_DSH_EXECUTION_MODE_INVALID NATIVE_EXECUTION_INPUT_INVALID NATIVE_TIMEOUT_INVALID NATIVE_ENTRY_OUTSIDE_WORKSPACE NATIVE_RUN_DIRECTORY_MUST_BE_SEPARATE NATIVE_EVIDENCE_IDENTITY_INCOMPLETE NATIVE_EVIDENCE_CONTRACT_UNBOUND NATIVE_STORAGE_STATE_INVALID CASE_SCRIPT_PATH_INVALID CASE_SCRIPT_PACKAGE_INVALID CASE_SCRIPT_FILE_MISMATCH CASE_SCRIPT_BUNDLE_MISMATCH CASE_SCRIPT_NOT_FOUND NATIVE_DSH_CASE_ID_INVALID NATIVE_DSH_ENTRY_INVALID NATIVE_DSH_PURPOSE_INVALID NATIVE_DSH_FORMAL_ENTRY_MISMATCH NATIVE_CASE_TIMED_OUT NATIVE_DSH_CASE_TIMEOUT_LIMIT`.split(' '));
export function safeExecutionError(error) {
  const message = String(error?.message || error || '');
  const code = message.split(':', 1)[0];
  return codes.has(code) ? code : 'NATIVE_EXECUTION_ERROR_DETAILS_WITHHELD';
}
export function safeFailure(error, matcher) {
  const value = String(error?.message || error?.value || error || '');
  const found = matchers.find(name => name === matcher || value.includes(name));
  return found ? `错误详情已隐藏（可能涉及 ${found}）。` : '测试失败；错误详情已隐藏。';
}
function status(value) {
  const normalized = value === 'timedOut' ? 'timedout' : value;
  return statuses.has(normalized) ? normalized : 'unknown';
}
const number = value => Number.isFinite(value) && value >= 0 ? value : null;
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) ? value : null;
function step(item) {
  const title = /^CASE_STEP_[1-9]\d{0,3}$/.test(item?.title || '') ? item.title : '步骤详情已隐藏';
  const loc = item?.location;
  return { title, category: ['test.step', 'expect', 'hook', 'fixture', 'pw:api'].includes(item?.category) ? item.category : null,
    duration_ms: number(item?.duration_ms), started_at: date(item?.started_at),
    location: loc && Number.isInteger(loc.line) && loc.line > 0 ? { file: '[测试脚本]', line: loc.line, column: Number.isInteger(loc.column) && loc.column > 0 ? loc.column : null } : null,
    status: ['PASSED', 'FAILED'].includes(item?.status) ? item.status : 'UNKNOWN', steps: Array.isArray(item?.steps) ? item.steps.map(step) : [] };
}
export function safeReport(report, caseId) {
  if (!report || typeof report !== 'object') return null;
  const tests = Array.isArray(report.tests) ? report.tests.map((item, index) => {
    const title = typeof item?.title === 'string' && item.title.includes(caseId) ? caseId : '未匹配的测试';
    return { id: `test-${index + 1}`, title, title_path: [title], status: status(item?.status), expected_status: status(item?.expected_status),
      duration_ms: number(item?.duration_ms), retry: number(item?.retry), errors: Array.isArray(item?.errors) ? item.errors.map(error => safeFailure(error)) : [],
      steps: Array.isArray(item?.steps) ? item.steps.map(step) : [], attachments: [] };
  }) : [];
  return { schema: 'native-playwright-report-v1', case_id: caseId, started_at: date(report.started_at), finished_at: date(report.finished_at), status: status(report.status),
    discovered_tests: Number.isInteger(report.discovered_tests) && report.discovered_tests >= 0 ? report.discovered_tests : tests.length,
    executed_tests: Number.isInteger(report.executed_tests) && report.executed_tests >= 0 ? report.executed_tests : tests.length,
    collection_error: Boolean(report.collection_error), tests,
    errors: Array.isArray(report.errors) ? report.errors.map(error => safeFailure(error)) : [] };
}
export function safeProgress(event, caseId) {
  if (!event || !['test_started', 'test_finished'].includes(event.type)) return null;
  const result = { type: event.type, title: caseId };
  if (event.type === 'test_finished') result.status = status(event.status);
  if (date(event.at)) result.at = event.at;
  return result;
}
