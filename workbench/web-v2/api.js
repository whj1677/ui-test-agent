import { describeError, errorCode } from './error-messages.js';

export class ApiError extends Error {
  constructor(code, status, details = {}) {
    const rawCode = code || `HTTP_${status}`;
    super(describeError(rawCode, { ...details, status }));
    this.name = 'ApiError';
    this.code = rawCode;
    this.status = status;
    this.details = details;
    for (const field of ['reader_owner', 'read_id', 'current_revision', 'current_epoch', 'blocking_task', 'error_code', 'disk_budget']) {
      if (Object.hasOwn(details, field)) this[field] = details[field];
    }
  }
}

const mutationListeners = new Set();
export function onApiMutation(fn) {
  mutationListeners.add(fn);
  return () => mutationListeners.delete(fn);
}

async function decodeError(response) {
  try { return await response.json() || {}; }
  catch { return {}; }
}

async function request(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  let response;
  try { response = await fetch(path, options); }
  catch { throw new ApiError('WORKBENCH_UNREACHABLE', 0); }
  finally {
    if (method !== 'GET' && method !== 'HEAD') {
      for (const listener of mutationListeners) listener({ path, method });
    }
  }
  if (!response.ok) {
    const details = await decodeError(response);
    throw new ApiError(errorCode(details) || details.error, response.status, details);
  }
  return response;
}

export async function api(path, options = {}) {
  const response = await request(path, options);
  return response.status === 204 ? null : response.json();
}

export async function downloadFile(path, { contentType, invalidResponseCode, fallbackName }) {
  const response = await request(path);
  const type = (response.headers.get('content-type') || '').split(';', 1)[0].trim().toLowerCase();
  if (type !== contentType) throw new ApiError(invalidResponseCode, response.status);
  const rawName = response.headers.get('content-disposition')?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  let name = fallbackName;
  if (rawName) { try { name = decodeURIComponent(rawName); } catch { /* Keep the fallback when the header is malformed. */ } }
  return { blob: await response.blob(), name };
}

export async function uploadCaseFile(file) {
  const lower = file.name.toLocaleLowerCase();
  const contentType = lower.endsWith('.json') ? 'application/json'
    : lower.endsWith('.xlsx') ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : lower.endsWith('.csv') ? 'text/csv' : '';
  if (!contentType) throw new ApiError('CASE_UPLOAD_TYPE_UNSUPPORTED', 400);
  if (file.size > 10 * 1024 * 1024) throw new ApiError('CASE_UPLOAD_SIZE_INVALID', 413);
  const response = await request('/api/case-library/uploads', {
    method: 'POST', headers: { 'content-type': contentType, 'x-file-name': encodeURIComponent(file.name) }, body: file,
  });
  return response.json();
}

export async function uploadLocalCaseFile() {
  const response = await request('/api/case-library/uploads/local', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
  });
  return response.json();
}

export async function openWorkbenchWindow({route} = {}) {
  return api('/api/workbench/window', {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({route})});
}

export async function downloadPackage(projectId, caseIds = null) {
  const suffix = caseIds ? `?case_ids=${caseIds.map(encodeURIComponent).join(',')}` : '';
  return downloadFile(`/api/case-library/projects/${encodeURIComponent(projectId)}/export${suffix}`, {
    contentType: 'application/json', invalidResponseCode: 'CASE_EXPORT_RESPONSE_INVALID', fallbackName: `${projectId}-cases.json`,
  });
}
