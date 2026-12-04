export async function requirementsRoute({ request, response, url, manager, sendJson, readJsonBody, readBinaryBody, trustedMutation, trustedLocalOrigin }) {
  const match = url.pathname.match(/^\/api\/case-library\/projects\/([^/]+)\/(workspace|requirements)(?:\/(.*))?$/);
  if (!match) return false;
  if (!manager) { sendJson(response, 503, { error: 'REQUIREMENT_SERVICE_NOT_READY' }); return true; }
  const projectId = decodeURIComponent(match[1]);
  const parts = (match[3] || '').split('/').filter(Boolean).map(decodeURIComponent);
  const method = request.method;
  if (match[2] === 'workspace') {
    if (method !== 'GET' && !trustedMutation(request)) { sendJson(response, 403, { error: 'UNTRUSTED_LOCAL_ORIGIN' }); return true; }
    const action = parts.join('/');
    let result;
    if (!action && method === 'GET') result = await manager.workspace(projectId);
    else if (action === 'open' && method === 'POST') result = await manager.workspace(projectId, true);
    else if (action === 'draft' && method === 'PATCH') result = await manager.patchWorkspace(projectId, await readJsonBody(request, 512 * 1024));
    else if (action === 'reset' && method === 'POST') result = await manager.resetWorkspace(projectId, await readJsonBody(request));
    else { sendJson(response, 404, { error: 'REQUIREMENT_ROUTE_NOT_FOUND' }); return true; }
    sendJson(response, 200, result);
    return true;
  }
  if (parts[0] === 'sources' && parts.length === 3 && parts[2] === 'image' && method === 'GET') {
    const image = await manager.getImage(projectId, parts[1], url.searchParams.get('embedded'));
    response.writeHead(200, { 'content-type': image.mime_type, 'content-length': image.body.length,
      'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-source-sha256': image.sha256 });
    response.end(image.body);
    return true;
  }
  let value, status = 200;
  if (parts[0] === 'sources' && parts.length === 1 && method === 'POST') {
    if (!trustedLocalOrigin(request)) { sendJson(response, 403, { error: 'UNTRUSTED_LOCAL_ORIGIN' }); return true; }
    const json = String(request.headers['content-type'] || '').startsWith('application/json');
    const input = json ? await readJsonBody(request, 14 * 1024 * 1024) : {};
    if (json && typeof input?.body !== 'string') throw Error('REQUIREMENT_SOURCE_SIZE_INVALID');
    value = await manager.upload(projectId, { ...input,
      attach_to_workspace: request.headers['x-workspace-attach'] ?? request.headers['x-attach-to-workspace'] ?? url.searchParams.get('attach_to_workspace') ?? input.attach_to_workspace,
      workspace_epoch: request.headers['x-workspace-epoch'] ?? url.searchParams.get('workspace_epoch') ?? input.workspace_epoch,
      request_id: request.headers['x-workspace-request-id'] ?? request.headers['x-request-id'] ?? url.searchParams.get('request_id') ?? input.request_id,
      kind: request.headers['x-source-kind'] ?? input.kind, fileName: request.headers['x-file-name'] ? decodeURIComponent(request.headers['x-file-name']) : input.fileName,
      documentVersion: request.headers['x-document-version'] ? decodeURIComponent(request.headers['x-document-version']) : input.documentVersion, documentStatus: request.headers['x-document-status'] ?? input.documentStatus,
      replacesSourceId: request.headers['x-replaces-source-id'] ? decodeURIComponent(request.headers['x-replaces-source-id']) : input.replacesSourceId, body: json ? Buffer.from(input.body, 'base64') : await readBinaryBody(request) });
    status = 201;
  } else {
    if (method !== 'GET' && !trustedMutation(request)) { sendJson(response, 403, { error: 'UNTRUSTED_LOCAL_ORIGIN' }); return true; }
    const body = method === 'GET' ? null : await readJsonBody(request, 1024 * 1024);
    if (parts[0] === 'local-reads' && parts.length === 1 && method === 'POST') {
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key =>
        !['epoch','request_id','kind','documentVersion','documentStatus','replacesSourceId'].includes(key))) throw Error('REQUIREMENT_LOCAL_REQUEST_INVALID');
      value = await manager.startLocalRead(projectId, body); status = 202;
    } else if (parts.join('/') === 'local-reads/current' && method === 'GET') value = await manager.getCurrentLocalRead(projectId);
    else if (parts[0] === 'local-reads' && parts.length === 3 && parts[2] === 'cancel' && method === 'POST') {
      value = await manager.cancelLocalRead(projectId, parts[1], body); status = value.status;
    } else if (parts[0] === 'sources' && parts.length === 2 && ['local', 'office'].includes(parts[1]) && method === 'POST') {
      // A web request may open the native picker, never supply a filesystem path.
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['kind', 'documentVersion', 'documentStatus', 'replacesSourceId'].includes(key))) throw Error('REQUIREMENT_LOCAL_REQUEST_INVALID');
      value = await manager.uploadLocal(projectId, body); status = 201;
    }
    else if (parts[0] === 'sources' && parts.length === 1 && method === 'GET') value = { ...await manager.listSources(projectId), capabilities: manager.diagnostics() };
    else if (parts[0] === 'sources' && parts.length === 2 && method === 'GET') value = await manager.getSource(projectId, parts[1]);
    else if (parts[0] === 'designs' && parts.length === 1 && method === 'GET') value = await manager.listDesigns(projectId);
    else if (parts[0] === 'designs' && parts.length === 1 && method === 'POST') { value = await manager.createDesign(projectId, body); status = 201; }
    else if (parts[0] === 'designs' && parts.length === 2 && method === 'GET') value = await manager.getDesign(projectId, parts[1]);
    else if (parts[0] === 'designs' && parts.length === 3 && parts[2] === 'generate' && method === 'POST') { value = await manager.startGeneration(projectId, parts[1], body); status = 202; }
    else if (parts[0] === 'designs' && parts.length === 3 && parts[2] === 'confirm' && method === 'POST') value = await manager.confirmCandidates(projectId, parts[1], body);
    else if (parts[0] === 'designs' && parts.length === 3 && parts[2] === 'issue-review' && method === 'POST') value = await manager.reviewDesignIssue(projectId, parts[1], body);
    else if (parts[0] === 'designs' && parts.length === 4 && parts[2] === 'candidates' && method === 'PATCH') value = await manager.editCandidate(projectId, parts[1], parts[3], body);
    else if (parts[0] === 'generations' && parts.length === 2 && method === 'GET') value = await manager.getGeneration(projectId, parts[1]);
    else if (parts[0] === 'generations' && parts.length === 3 && parts[2] === 'cancel' && method === 'POST') value = await manager.cancelGeneration(projectId, parts[1]);
    else if (parts[0] === 'bindings' && parts.length === 1 && method === 'GET') value = await manager.getBindings(projectId, url.searchParams.get('case_id'));
    else if (parts[0] === 'bindings' && parts.length === 1 && method === 'POST') { value = await manager.createBinding(projectId, body); status = 201; }
    else if (parts[0] === 'binding-revisions' && parts.length === 1 && method === 'POST') { value = await manager.createBindingRevision(projectId, body); status = 201; }
    else if (parts[0] === 'case-revisions' && parts.length === 1 && method === 'POST') { value = await manager.createCaseRevision(projectId, body); status = value.idempotent ? 200 : 201; }
    else { sendJson(response, 404, { error: 'REQUIREMENT_ROUTE_NOT_FOUND' }); return true; }
  }
  sendJson(response, status, value);
  return true;
}
