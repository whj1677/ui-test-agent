import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { createWorkbenchServer } from '../server/app.mjs';
import { ReportSnapshots } from '../server/report-snapshots.mjs';

const baseUrl = 'http://127.0.0.1:4322';
const calls = [];
const diskBudget = { free_bytes: 0, required_bytes: 1024 ** 2 };
const manager = {
  active: null,
  async start(assetId, environment) {
    if (assetId === 'disk-full') throw Object.assign(Error('LOW_DISK'), { disk_budget: diskBudget, internal: 'private' });
    calls.push(['start', assetId, environment]);
    return { run_id: 'run-api-12345678', execution_status: 'RUNNING' };
  },
  async stop(runId) {
    calls.push(['stop', runId]);
    return { run_id: runId, execution_status: 'STOPPING' };
  },
};
const store = {
  async listAssets() { return []; }, async getAsset() { return null; }, async listRuns() { return []; }, async getRun() { return null; },
};

const snapshot = {
  schema: 'workbench/report-snapshot-v1', report_id: 'report-1', scope: 'project_latest',
  project: { project_id: 'project-a', name: '项目甲' },
  entries: [{ case_id: 'TC-1', media: [{ included: true, data_url: 'data:image/png;base64,UE5H' }] }],
};
const reportSnapshots = new ReportSnapshots({});
reportSnapshots.get = async (id, projectId) => {
  if (projectId !== snapshot.project.project_id) throw Error('REPORT_PROJECT_MISMATCH');
  assert.equal(id, snapshot.report_id);
  return snapshot;
};
reportSnapshots.html = async () => '<p>测试报告</p>';
const caseStore = { getProject: async id => ({ project_id: id }) };
const handleRequest = createWorkbenchServer({ store, manager, caseStore, reportSnapshots }).listeners('request')[0];

async function request(url, { method = 'GET', headers, body } = {}) {
  const incoming = Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
    method, url, headers: { host: new URL(baseUrl).host, ...headers },
  });
  const outgoing = new EventEmitter();
  const responseHeaders = new Headers();
  outgoing.setHeader = (key, value) => responseHeaders.set(key, value);
  outgoing.writeHead = (status, values) => {
    outgoing.statusCode = status;
    for (const [key, value] of Object.entries(values)) responseHeaders.set(key, value);
  };
  let data;
  outgoing.end = value => { data = value; outgoing.emit('finish'); };
  await handleRequest(incoming, outgoing);
  return new Response(data, { status: outgoing.statusCode, headers: responseHeaders });
}

test('state changes require exact local origin and JSON schema', async () => {
  const rejected = await request('/api/runs', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://example.invalid' },
    body: JSON.stringify({ asset_id: 'a', environment: 'normal' }),
  });
  assert.equal(rejected.status, 403);
  const accepted = await request('/api/runs', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ asset_id: 'a', environment: 'normal' }),
  });
  assert.equal(accepted.status, 202);
  assert.deepEqual(calls.at(-1), ['start', 'a', 'normal']);
  const extra = await request('/api/runs', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ asset_id: 'a', environment: 'normal', command: 'whoami' }),
  });
  assert.equal(extra.status, 400);
});

test('stop route accepts only an empty JSON object from local origin', async () => {
  const response = await request('/api/runs/run-api-12345678/stop', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl }, body: '{}',
  });
  assert.equal(response.status, 202);
  assert.deepEqual(calls.at(-1), ['stop', 'run-api-12345678']);
});

test('HTTP error envelope keeps the raw code and includes the disk budget', async () => {
  const response = await request('/api/runs', {
    method: 'POST', headers: { 'content-type': 'application/json', origin: baseUrl },
    body: JSON.stringify({ asset_id: 'disk-full', environment: 'normal' }),
  });
  assert.ok(response.status >= 400);
  assert.deepEqual(await response.json(), { error: 'LOW_DISK', disk_budget: diskBudget });
});

test('report JSON is a UTF-8 attachment and the HTML and snapshot routes keep their formats', async () => {
  const base = '/api/case-library/projects/project-a/reports/report-1';
  const json = await request(base + '/json');
  assert.equal(json.status, 200);
  assert.equal(json.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(json.headers.get('cache-control'), 'no-store');
  assert.equal(json.headers.get('x-content-type-options'), 'nosniff');
  assert.match(decodeURIComponent(json.headers.get('content-disposition')), /attachment;.*filename\*=UTF-8''项目甲.*\.json$/);
  assert.deepEqual((await json.json()).entries[0].media, [{ included: false }]);

  const html = await request(base + '/html?download');
  assert.match(html.headers.get('content-disposition'), /\.html$/);
  assert.equal(await html.text(), '<p>测试报告</p>');
  assert.deepEqual(await (await request(base)).json(), snapshot);
  const other = await request(base.replace('project-a', 'project-b') + '/json');
  assert.deepEqual(await other.json(), { error: 'REPORT_PROJECT_MISMATCH' });
  assert.deepEqual(await (await request(base.replace('/reports/', '/script-operations/') + '/json')).json(), { error: 'NOT_FOUND' });
  const post = await request(base.replace('report-1', 'cancel') + '/json', { method: 'POST' });
  assert.deepEqual(await post.json(), { error: 'NOT_FOUND' });
});

test('the workspace serves the standalone error message module as JavaScript', async () => {
  const response = await request('/workspace/error-messages.js');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.match(await response.text(), /export function describeError/);
});
