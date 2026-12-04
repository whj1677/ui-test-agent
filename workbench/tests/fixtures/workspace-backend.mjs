import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkbenchServer } from '../../server/app.mjs';
import { CaseLibraryStore } from '../../server/cases/store.mjs';
import { CaseAssistantStore } from '../../server/case-assistant/store.mjs';
import { CaseAssistantManager } from '../../server/case-assistant/manager.mjs';
import { RequirementsStore } from '../../server/requirements/store.mjs';
import { RequirementsManager } from '../../server/requirements/manager.mjs';
import { WorkspaceStore } from '../../server/requirements/workspace-store.mjs';

export async function until(check) {
  const deadline = Date.now() + 10000;
  do {
    const result = await check();
    if (result) return result;
    await delay(10);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for backend state');
}
export async function fixture(t, { nativeDocumentReader, modelClient, client, confirmCases } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workspace-backend-'));
  const projectStore = new CaseLibraryStore(path.join(root, 'projects'));
  await projectStore.init();
  const { project_id: id } = await projectStore.createProject({ name: 'Workspace' });
  const requirementsStore = new RequirementsStore(path.join(root, 'requirements'));
  const assistantStore = new CaseAssistantStore(path.join(root, 'assistant'));
  const ws = new WorkspaceStore({ requirementsStore, assistantStore,
    activeGeneration: () => manager.active, activeAssistant: () => assistant.active });
  const manager = new RequirementsManager({ root: requirementsStore.root, store: requirementsStore,
    workspaceStore: ws, projectStore, nativeDocumentReader, modelClient, confirmCases });
  const assistant = new CaseAssistantManager({ store: assistantStore, workspaceStore: ws, projectStore, sourceStore: requirementsStore, client });
  await manager.init();
  await assistant.init();
  t.after(async () => {
    await Promise.all([manager.shutdown(), assistant.shutdown()]);
    await fs.rm(root, { recursive: true, force: true });
  });
  const nativeDshManager = {};
  const server = createWorkbenchServer({ requirementsManager: manager, caseAssistantManager: assistant, nativeDshManager });
  function request(method, route, body = {}, headers = {}, project = id) {
    const req = Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]);
    Object.assign(req, { method, url: '/api/case-library/projects/' + project + route, headers: {
      host: '127.0.0.1:4322', origin: 'http://127.0.0.1:4322', 'content-type': 'application/json', ...headers } });
    return new Promise(resolve => {
      const res = new EventEmitter();
      res.writeHead = status => { res.statusCode = status; };
      res.end = bytes => { res.emit('finish'); resolve({ status: res.statusCode, data: JSON.parse(bytes) }); };
      server.emit('request', req, res);
    });
  }
  const workspace = async () => (await ws.inspectWorkspace(id)).workspace;
  const version = async () => {
    const { epoch, revision } = await workspace();
    return { epoch, expected_revision: revision };
  };
  const patch = async changes => ws.patchDraft(id, { ...await version(), changes });
  const upload = (body = 'Source text') => manager.upload(id, { kind: 'PRD', fileName: 'source.md', body: Buffer.from(body) });
  return { id, ws, manager, assistant, projectStore, nativeDshManager, request, workspace, version, patch, upload };
}
