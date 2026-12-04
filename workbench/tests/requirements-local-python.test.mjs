import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { RequirementsManager } from '../server/requirements/manager.mjs';
import { requirementsRoute } from '../server/requirements-routes.mjs';
import { candidateRootSource } from '../server/requirements/candidates.mjs';
import { sha256 } from '../server/requirements/documents.mjs';
import { docxFixture, PNG } from './fixtures/docx-image-fixture.mjs';
import { localReaderProcess } from './fixtures/local-reader-process.mjs';

const projectId = 'project-00000000-0000-4000-8000-000000000001';
test('synchronous local upload keeps the reader occupied after a bounded stop', {skip:process.platform !== 'win32'}, async t => {
  const host = localReaderProcess({selectionTimeoutMs:5}), manager = await managerFor(t, host.read);
  const failed = assert.rejects(manager.uploadLocal(projectId), /REQUIREMENT_LOCAL_STOP_UNCONFIRMED/);
  const {child} = await host.ready;
  try {
    await failed;
    assert.equal(manager.documentReads, 1);
    await assert.rejects(manager.uploadLocal(projectId), /READER_BUSY/);
  } finally { child.emit('close', 1); await manager.shutdown(); }
  assert.equal(manager.documentReads, 0);
});
const snapshot = body => ({ bytes: body.length, sha256: sha256(body) });
async function managerFor(t, nativeDocumentReader) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'requirements-local-python-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const manager = new RequirementsManager({ root, projectStore: { getProject: async () => ({}) }, nativeDocumentReader });
  await manager.init();
  return manager;
}

test('native Word and Excel bind parsing, images and citations to readable bytes while retaining the selected original', async t => {
  const book = new ExcelJS.Workbook();
  book.addWorksheet('规则').getCell('A1').value = '重复编号必须拒绝。';
  const documents = [['需求.docx', docxFixture(), 'python-docx'], ['协议.xlsx', Buffer.from(await book.xlsx.writeBuffer()), 'python-xlsx']];
  for (const [fileName, readableBody, parser] of documents) {
    const originalBody = Buffer.from(`synthetic encrypted original ${fileName}`);
    const manager = await managerFor(t, async options => {
      assert.equal(options.originalPath, undefined);
      assert.deepEqual(options.extensions, ['.docx', '.xlsx']);
      assert.ok(options.signal instanceof AbortSignal);
      return { fileName, originalBody, readableBody, reading: { method: 'python-local-path',
        original_snapshot: snapshot(originalBody), readable_snapshot: snapshot(readableBody), original_preserved: true } };
    });
    const source = await manager.uploadLocal(projectId, { kind: 'PRD', documentVersion: 'v1', documentStatus: 'DRAFT' });
    assert.equal(source.reading_method, 'python-local-path'); assert.equal(source.reading.parser, parser);
    assert.equal(source.sha256, sha256(readableBody)); assert.notEqual(source.sha256, sha256(originalBody));
    assert.equal(source.document_status, 'REVIEW_DRAFT'); assert.equal(source.document_version, 'v1');
    assert.deepEqual(await manager.store.getSourceBytes(projectId, source.snapshot_id), readableBody);
    assert.deepEqual(source.reading.original_snapshot, snapshot(originalBody));
    assert.deepEqual(source.reading.readable_snapshot, snapshot(readableBody));
    assert.ok(source.segments.some(segment => segment.text.includes('重复编号')));
    const directory = manager.store.sourceRoot(projectId, source.snapshot_id);
    assert.deepEqual(await fs.readFile(path.join(directory, 'selected-original.bin')), originalBody);
    if (parser === 'python-docx') {
      const image = await manager.getImage(projectId, source.snapshot_id, 'image-1');
      assert.deepEqual(image.body, PNG);
      const design = await manager.createDesign(projectId, { sourceIds: [source.snapshot_id], scope: { mode: 'ALL', description: '' } });
      const root = candidateRootSource(design, { candidate_id: 'candidate-1' });
      assert.deepEqual(root.source_snapshots[0].reading, source.reading);
    }
    await fs.writeFile(path.join(directory, 'selected-original.bin'), Buffer.from('tampered original'));
    await assert.rejects(manager.getSource(projectId, source.snapshot_id), /REQUIREMENT_SOURCE_INTEGRITY_FAILED/);
    await fs.writeFile(path.join(directory, 'selected-original.bin'), originalBody);
    await fs.writeFile(path.join(directory, 'original.bin'), Buffer.from('tampered readable'));
    await assert.rejects(manager.store.getSourceBytes(projectId, source.snapshot_id), /REQUIREMENT_SOURCE_INTEGRITY_FAILED/);
  }
});

test('native endpoints reject caller-supplied paths and preserve document metadata', async () => {
  const calls = [], sent = [];
  const base = { request: { method: 'POST' }, response: {}, manager: { uploadLocal: async (...args) => { calls.push(args); return { snapshot_id: 'selected' }; } },
    sendJson: (_response, status, body) => sent.push({ status, body }), trustedMutation: () => true };
  for (const suffix of ['local', 'office']) {
    const input = { ...base, url: new URL(`http://127.0.0.1:4322/api/case-library/projects/${projectId}/requirements/sources/${suffix}`) };
    for (const body of [{ originalPath: 'C:/private.docx' }, { path: 'C:/private.docx' }, { provider: 'wps' }]) {
      await assert.rejects(requirementsRoute({ ...input, readJsonBody: async () => body }), /REQUIREMENT_LOCAL_REQUEST_INVALID/);
    }
    assert.equal(calls.length, suffix === 'local' ? 0 : 1);
    await requirementsRoute({ ...input, readJsonBody: async () => ({ kind: 'PROTOCOL', documentStatus: 'CONFIRMED', documentVersion: 'v2' }) });
    assert.deepEqual(calls.at(-1), [projectId, { kind: 'PROTOCOL', documentStatus: 'CONFIRMED', documentVersion: 'v2' }]);
    assert.equal(sent.at(-1).status, 201);
  }
});

test('unreadable uploaded Word bytes fail without invoking native Office or creating a source', async t => {
  const manager = await managerFor(t, () => assert.fail('byte upload must not invoke an implicit native fallback'));
  await assert.rejects(manager.upload(projectId, { kind: 'PRD', fileName: '受保护.docx', body: Buffer.alloc(1024, 0x17) }), /REQUIREMENT_DOCX_INVALID_ZIP/);
  assert.equal((await manager.listSources(projectId)).sources.length, 0);
  assert.equal(manager.diagnostics().document_reads, 0);
});

test('an unreadable native Python view fails visibly without storing or falling back to Office', async t => {
  const body = Buffer.alloc(1024, 0x17);
  const manager = await managerFor(t, async () => ({ fileName: '受保护.docx', originalBody: body, readableBody: body,
    reading: { method: 'python-local-path', original_snapshot: snapshot(body), readable_snapshot: snapshot(body), original_preserved: true } }));
  await assert.rejects(manager.uploadLocal(projectId), /REQUIREMENT_LOCAL_PYTHON_READ_FAILED/);
  assert.equal((await manager.listSources(projectId)).sources.length, 0);
});

test('local read remains visible to lifecycle checks and shutdown cancels it before persistence', async t => {
  let started;
  const begun = new Promise(resolve => { started = resolve; });
  const manager = await managerFor(t, ({ signal }) => new Promise((_resolve, reject) => {
    started(); signal.addEventListener('abort', () => reject(Error('REQUIREMENT_LOCAL_PICK_CANCELLED')), { once: true });
  }));
  const upload = manager.uploadLocal(projectId);
  const rejected = assert.rejects(upload, /REQUIREMENT_LOCAL_PICK_CANCELLED/);
  await begun; assert.equal(manager.diagnostics().document_reads, 1);
  await manager.shutdown(); await rejected;
  assert.equal(manager.diagnostics().document_reads, 0);
  assert.equal((await manager.listSources(projectId)).sources.length, 0);
});
