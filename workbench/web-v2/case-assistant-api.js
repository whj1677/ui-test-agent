import { api, downloadFile } from './api.js';

const base = projectId => `/api/case-library/projects/${encodeURIComponent(projectId)}/case-assistant`;
const conversationPath = (projectId, id) => `${base(projectId)}/conversations/${encodeURIComponent(id)}`;
const turnPath = (projectId, id, turnId) => `${conversationPath(projectId, id)}/turns/${encodeURIComponent(turnId)}`;
const json = body => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const draftMutation = body => ({ ...json(body), signal: AbortSignal.timeout(30_000) });

export const caseAssistantApi = {
  list: projectId => api(base(projectId)),
  create: (projectId, body = {}) => api(`${base(projectId)}/conversations`, json(body)),
  get: (projectId, id) => api(conversationPath(projectId, id)),
  send: (projectId, id, body) => api(`${conversationPath(projectId, id)}/messages`, json(body)),
  cancel: (projectId, id) => api(`${conversationPath(projectId, id)}/cancel`, json({})),
  saveDraft: (projectId, id, turnId, body) => api(`${turnPath(projectId, id, turnId)}/draft`, draftMutation(body)),
  transferDrafts: (projectId, id, turnId, body) => api(`${turnPath(projectId, id, turnId)}/transfer`, draftMutation(body)),
  async export(projectId, id, turnId, caseType) {
    const path = `${turnPath(projectId, id, turnId)}/export?case_type=${encodeURIComponent(caseType)}`;
    return downloadFile(path, {
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      invalidResponseCode: 'CASE_ASSISTANT_EXPORT_RESPONSE_INVALID', fallbackName: `${caseType === 'UI' ? '前端' : '后端'}测试用例.xlsx`,
    });
  },
};
