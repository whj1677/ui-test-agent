import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import ExcelJS from 'exceljs';
import {CaseLibraryStore} from '../server/cases/store.mjs';
import {CaseLibraryManager} from '../server/cases/manager.mjs';
import {localReaderProcess} from './fixtures/local-reader-process.mjs';
import {readerOwnerFor} from '../server/requirements/local-python-reader.mjs';

test('Excel import holds its counter and shared picker through an unconfirmed stop', {skip:process.platform !== 'win32'}, async t => {
  const {manager} = await fixture(t);
  const host = localReaderProcess({selectionTimeoutMs:5});
  manager.localReader = host.read;
  const failed = assert.rejects(manager.uploadLocal(), /REQUIREMENT_LOCAL_STOP_UNCONFIRMED/);
  const {child} = await host.ready;
  try {
    await failed;
    assert.equal(readerOwnerFor('project'), 'CASE_IMPORT');
    assert.equal(manager.diagnostics().document_reads, 1);
    await assert.rejects(manager.uploadLocal(), /READER_BUSY/);
  } finally { child.emit('close', 1); await manager.shutdown(); }
  assert.equal(manager.diagnostics().document_reads, 0);
  assert.equal(readerOwnerFor('project'), 'FREE');
});

async function fixture(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'case-snapshot-'));
  t.after(() => fs.rm(dir, {recursive: true, force: true}));
  const store = new CaseLibraryStore(dir);
  await store.init();
  const manager = new CaseLibraryManager(store);
  const project = await manager.createProject({name: '合成快照验证'});
  return {store, manager, project};
}

async function xlsx() {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('用例');
  sheet.addRow(['用例编号', '标题', '步骤', '预期结果']);
  sheet.addRow(['T-1', '合成用例', '执行', '成功']);
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

test('native original-path import binds both snapshots and rejects later changes before confirmation', async t => {
  const {store, manager, project} = await fixture(t);
  const originalBody = Buffer.from('encrypted-original-fixture');
  const readableBody = await xlsx();
  manager.localReader = async ({extensions, signal}) => {
    assert.deepEqual(extensions, ['.xlsx']); assert.equal(signal.aborted, false);
    return {fileName:'本机 原始.xlsx', originalBody, readableBody, reading:{method:'python-local-path'}};
  };
  const upload = await manager.uploadLocal();
  assert.equal(manager.starting, false);
  assert.equal(upload.sha256, createHash('sha256').update(originalBody).digest('hex').toUpperCase());
  assert.equal(upload.readable_snapshot.sha256, createHash('sha256').update(readableBody).digest('hex').toUpperCase());
  assert.equal(upload.reading.method, 'python-local-path');
  const preview = await manager.preview(project.project_id, {upload_id:upload.upload_id, sheet_name:'用例'});
  assert.equal(preview.items.length, 1);
  assert.deepEqual(preview.source_file.reading, upload.reading);
  const directory = store.uploadDirectory(upload.upload_id);
  for (const [name, bytes] of [['original.bin',originalBody],['readable.bin',readableBody]]) {
    await fs.writeFile(path.join(directory,name), Buffer.from('changed'));
    await assert.rejects(manager.confirm(project.project_id, preview.preview_id), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
    assert.equal((await store.getProject(project.project_id)).cases.length, 0);
    await fs.writeFile(path.join(directory,name), bytes);
  }
  const confirmed = await manager.confirm(project.project_id, preview.preview_id);
  assert.equal(confirmed.result.added, 1);
});

test('shutdown cancels only its pending native document selection', async t => {
  const {manager} = await fixture(t);
  let entered;
  const started = new Promise(resolve => {entered = resolve;});
  manager.localReader = ({signal}) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(Error('REQUIREMENT_LOCAL_PICK_CANCELLED')), {once:true});
    entered();
  });
  const reading = manager.uploadLocal();
  const rejected = assert.rejects(reading, /REQUIREMENT_LOCAL_PICK_CANCELLED/);
  await started; assert.equal(manager.starting, true);
  await manager.shutdown(); await rejected;
  assert.equal(manager.starting, false);
  await assert.rejects(manager.uploadLocal(), /WORKBENCH_STOPPING/);
});

test('upload rejects a changed read-back without recording a successful workbook or preview', async t => {
  const {store, manager} = await fixture(t);
  const original = fs.readFile;
  let reads = 0;
  fs.readFile = async (file, ...args) => {
    const value = await original(file, ...args);
    if (path.basename(String(file)) === 'source.csv') { reads++; return Buffer.concat([value, Buffer.from('x')]); }
    return value;
  };
  try {
    await assert.rejects(manager.upload({fileName:'cases.csv', contentType:'text/csv', body:Buffer.from('用例编号,标题,步骤\nT-1,合成,执行\n')}), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  } finally { fs.readFile = original; }
  assert.equal(reads, 1);
  assert.deepEqual(await fs.readdir(store.previewsRoot), []);
  const uploads = await fs.readdir(store.uploadsRoot);
  assert.equal(uploads.length, 1);
  const saved = JSON.parse(await fs.readFile(path.join(store.uploadsRoot, uploads[0], 'upload.json'), 'utf8'));
  assert.equal(saved.workbook, undefined);
  assert.ok((await fs.stat(path.join(store.uploadsRoot, uploads[0], 'source.csv'))).isFile());
});

test('ordinary XLSX uploads still reject changes to their saved bytes', async t => {
  const {store, manager} = await fixture(t);
  const original = fs.readFile;
  fs.readFile = async (file, ...args) => {
    const value = await original(file, ...args);
    if (path.basename(String(file)) === 'source.xlsx') {
      const changed = Buffer.from(value); changed[changed.length - 1] ^= 1;
      return changed;
    }
    return value;
  };
  try {
    await assert.rejects(manager.upload({fileName:'cases.xlsx', contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body:await xlsx()}), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  } finally { fs.readFile = original; }
  assert.deepEqual(await fs.readdir(store.previewsRoot), []);
});

test('protected XLSX imports bind both the original request and the locally readable snapshot', async t => {
  const {store, manager, project} = await fixture(t);
  const readable = await xlsx();
  const body = Buffer.concat([Buffer.from('synthetic protected XLSX\n'), readable]);
  const hash = value => createHash('sha256').update(value).digest('hex').toUpperCase();
  const write = fs.writeFile;
  // Model only the observed filesystem boundary: the local .xlsx view is
  // readable, while original.bin retains the exact protected request bytes.
  fs.writeFile = (file, value, ...args) => write(file,
    path.basename(String(file)) === 'source.xlsx' && Buffer.isBuffer(value) && value.equals(body) ? readable : value, ...args);
  let upload;
  try {
    upload = await manager.upload({fileName:'受保护 用例.xlsx', contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body});
  } finally { fs.writeFile = write; }
  assert.equal(upload.bytes, body.length);
  assert.equal(upload.sha256, hash(body));
  assert.deepEqual(upload.readable_snapshot, {bytes:readable.length, sha256:hash(readable)});
  const directory = store.uploadDirectory(upload.upload_id);
  const originalFile = path.join(directory, 'original.bin');
  const sourceFile = path.join(directory, 'source.xlsx');
  assert.deepEqual(await fs.readFile(originalFile), body);
  const preview = await manager.preview(project.project_id, {upload_id:upload.upload_id, sheet_name:'用例'});
  assert.equal(preview.items[0].content.title, '合成用例');
  assert.equal(preview.source_file.sha256, hash(body));
  assert.deepEqual(preview.source_file.readable_snapshot, upload.readable_snapshot);

  const changedOriginal = Buffer.from(body); changedOriginal[0] ^= 1;
  await fs.writeFile(originalFile, changedOriginal);
  await assert.rejects(manager.preview(project.project_id, {upload_id:upload.upload_id, sheet_name:'用例'}), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  await assert.rejects(manager.confirm(project.project_id, preview.preview_id), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  await fs.writeFile(originalFile, body);

  const changedReadable = Buffer.from(readable); changedReadable[changedReadable.length - 1] ^= 1;
  await fs.writeFile(sourceFile, changedReadable);
  await assert.rejects(manager.preview(project.project_id, {upload_id:upload.upload_id, sheet_name:'用例'}), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  await assert.rejects(manager.confirm(project.project_id, preview.preview_id), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  await store.updateUpload({...upload, readable_snapshot:{bytes:changedReadable.length, sha256:hash(changedReadable)}});
  await assert.rejects(manager.confirm(project.project_id, preview.preview_id), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  assert.deepEqual((await store.getProject(project.project_id)).cases, []);
  await fs.writeFile(sourceFile, readable);
  await store.updateUpload(upload);
  const result = await manager.confirm(project.project_id, preview.preview_id);
  assert.equal(result.result.added, 1);
  assert.equal(result.project.cases[0].title, '合成用例');
});

test('preview rejects same-size changed XLSX bytes and confirmation rejects a later change', async t => {
  const {store, manager, project} = await fixture(t);
  const bytes = await xlsx();
  const upload = await manager.upload({fileName:'cases.xlsx', contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body:bytes});
  const file = path.join(store.uploadDirectory(upload.upload_id), 'source.xlsx');
  const changed = Buffer.from(bytes); changed[changed.length - 1] ^= 1;
  await fs.writeFile(file, changed);
  await assert.rejects(manager.preview(project.project_id, {upload_id:upload.upload_id, sheet_name:'用例'}), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  assert.deepEqual(await fs.readdir(store.previewsRoot), []);
  assert.equal((await store.getUpload(upload.upload_id)).sha256, upload.sha256);
  await fs.writeFile(file, bytes);
  const preview = await manager.preview(project.project_id, {upload_id:upload.upload_id, sheet_name:'用例'});
  assert.equal(preview.items.length, 1);
  await fs.writeFile(file, changed);
  await assert.rejects(manager.confirm(project.project_id, preview.preview_id), /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  const untouched = await store.getProject(project.project_id);
  assert.deepEqual(untouched.cases, []);
  assert.deepEqual(untouched.imports, []);
  assert.equal((await store.getPreview(preview.preview_id)).status, 'PREVIEWED');
});

test('preview parses the same verified CSV buffer without reopening its file', async t => {
  const {manager, project} = await fixture(t);
  const upload = await manager.upload({fileName:'cases.csv', contentType:'text/csv', body:Buffer.from('用例编号,标题,步骤,预期结果\nT-1,合成,执行,成功\n')});
  const original = fs.readFile;
  let reads = 0;
  fs.readFile = async (file, ...args) => {
    const value = await original(file, ...args);
    if (path.basename(String(file)) === 'source.csv') {
      reads++;
      if (reads > 1) return Buffer.from('unexpected second file read');
    }
    return value;
  };
  try {
    const preview = await manager.preview(project.project_id, {upload_id:upload.upload_id});
    assert.equal(preview.items[0].content.title, '合成');
    assert.equal(reads, 1);
  } finally { fs.readFile = original; }
});

test('XLSX preview and its hidden-snapshot inspection share one verified buffer', async t => {
  const {manager, project} = await fixture(t);
  const upload = await manager.upload({fileName:'cases.xlsx', contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body:await xlsx()});
  const original = fs.readFile;
  let reads = 0;
  fs.readFile = async (file, ...args) => {
    const value = await original(file, ...args);
    if (path.basename(String(file)) === 'source.xlsx') {
      reads++;
      if (reads > 1) return Buffer.from('unexpected second file read');
    }
    return value;
  };
  try {
    const preview = await manager.preview(project.project_id, {upload_id:upload.upload_id, sheet_name:'用例'});
    assert.equal(preview.items[0].content.title, '合成用例');
    assert.equal(reads, 1);
  } finally { fs.readFile = original; }
});

test('confirmation checks the source after entering the project write queue', async t => {
  const {store, manager, project} = await fixture(t);
  const bytes = await xlsx();
  const upload = await manager.upload({fileName:'cases.xlsx', contentType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body:bytes});
  const preview = await manager.preview(project.project_id, {upload_id:upload.upload_id, sheet_name:'用例'});
  const file = path.join(store.uploadDirectory(upload.upload_id), 'source.xlsx');
  let release, entered;
  const gate = new Promise(resolve => { release = resolve; });
  const queued = new Promise(resolve => { entered = resolve; });
  const hold = store.serial(() => gate);
  const update = store.updateProject.bind(store);
  store.updateProject = (...args) => { entered(); return update(...args); };
  const confirming = manager.confirm(project.project_id, preview.preview_id);
  try {
    await queued;
    const changed = Buffer.from(bytes); changed[changed.length - 1] ^= 1;
    await fs.writeFile(file, changed);
  } finally { release(); }
  await hold;
  await assert.rejects(confirming, /CASE_UPLOAD_SNAPSHOT_CHANGED/);
  const after = await store.getProject(project.project_id);
  assert.deepEqual(after.cases, []);
  assert.deepEqual(after.imports, []);
  assert.equal((await store.getPreview(preview.preview_id)).status, 'PREVIEWED');
});
