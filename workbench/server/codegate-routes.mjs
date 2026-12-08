import {CodeGateError} from './codegate-client.mjs';

export async function codegateRoute({request, response, url, sync, sendJson, readJsonBody, trustedMutation}) {
  const match = /^\/api\/(?:case-library\/projects\/([^/]+)\/)?codegate(?:\/([a-z-]+))?$/.exec(url.pathname);
  if (!match) return false;
  const [, id, action = 'state'] = match, method = request.method;
  if (method !== 'GET' && !trustedMutation(request)) {
    sendJson(response, 403, {error: 'UNTRUSTED_LOCAL_ORIGIN'});
    return true;
  }
  if (!sync) { sendJson(response, 503, {error: 'CodeGate 联动未就绪'}); return true; }
  const client = sync.client;
  try {
    const input = method === 'POST' ? await readJsonBody(request) : {};
    let value;
    if (!id) {
      switch (method + ' ' + action) {
        case 'GET config': value = client.publicConfig(); break;
        case 'POST config': value = await client.save(input); break;
        case 'POST logout': value = await client.clear(); break;
        case 'POST test': value = await client.testConnection(input); break;
        case 'GET projects': value = await client.projects(); break;
        case 'GET requirements': value = await client.requirements(url.searchParams.get('project_id')); break;
        case 'GET alerts': value = await sync.alerts(); break;
        default: throw new CodeGateError(404, '未知 CodeGate 操作');
      }
    } else {
      if (!await sync.store.getProject(id)) throw Error('CASE_PROJECT_NOT_FOUND');
      switch (method + ' ' + action) {
        case 'GET design-review': value = await sync.getDesignReview(id); break;
        case 'POST design-review': value = await sync.triggerDesignReview(id, input); break;
        case 'GET state': value = await sync.status(id); break;
        case 'POST pull-prd': value = await sync.pullPrd(id, input); break;
        case 'POST pull-cases': value = await sync.pullCases(id); break;
        case 'POST sync-cases': value = await sync.syncCases(id, input.case_id ? [input.case_id] : null); break;
        case 'POST check': await sync.poll(); value = await sync.status(id); break;
        case 'POST acknowledge': case 'POST acknowledge-all':
        case 'POST dismiss': case 'POST refs': case 'POST auto-sync': case 'POST deprecate': case 'POST resolve':
          value = await sync.update(id, action, input); break;
        case 'GET package': value = await client.fetchPrdPackage(sync.bound(await sync.read(id)).requirement_id); break;
        case 'GET acceptance': {
          const binding = sync.bound(await sync.read(id));
          const batch = Number(url.searchParams.get('batch_id'));
          const pkg = await client.fetchPrdPackage(binding.requirement_id);
          sync.bound({binding});
          if (!pkg.batches.some(b => b.id === batch)) throw new CodeGateError(404, '批次不属于当前需求');
          value = await client.acceptance(batch); break;
        }
        case 'POST push-report': value = await sync.pushReport(id, input); break;
        default: throw new CodeGateError(404, '未知项目联动操作');
      }
    }
    sendJson(response, 200, value);
  } catch (error) {
    if (!(error instanceof CodeGateError)) throw error;
    sendJson(response, error.status, {error: error.message, detail: error.detail, ...(error.batch_id && {batch_id:error.batch_id})});
  }
  return true;
}

