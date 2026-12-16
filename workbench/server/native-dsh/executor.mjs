import {diagnostics} from '../diagnostics.mjs';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { startCaseEvidenceMonitor } from '../build/evidence-budget.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire, isBuiltin } from 'node:module';
import { openAccountChannel } from './account-channel.mjs';
import {openManualChannel} from './manual-channel.mjs';
import {MANUAL_WAIT_MS} from './manual-checks.mjs';
import {manualCheckPlan} from '../../web-v2/manual-check-plan.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runOwnedProcess } from '../../../harness-probe/src/process-control.mjs';
import {ownedProcessPath, buildOwnedRunArgs, waitOwnedMeta, matchingOwnedMeta, stopOwnedJob} from '../windows/owned-process.mjs';
import { prepareWindowRecorder } from '../build/window-recorder.mjs';
import { readNativeEvidence, generateNativeReplay, finalizeNativeEvidence } from './evidence-result.mjs';
import {validateScriptPackages,scriptPath} from '../cases/script-package.mjs';
import {formalEntry} from './execution-purpose.mjs';
import { instrumentNativeSource } from './evidence-transform.mjs';
import { safeExecutionError, safeReport, safeProgress } from './log-safety.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const workbench = path.resolve(here, '../..');
const require = createRequire(path.join(workbench, 'package.json'));
const playwrightRoot = path.dirname(require.resolve('playwright/package.json'));
const { babelParse } = require(path.join(playwrightRoot, 'lib/transform/babelBundle.js'));
const playwrightCli = require.resolve('@playwright/test/cli');
const extensions = new Set(['.mjs', '.js', '.ts', '.json']);
const excludedDirectories = new Set(['node_modules', '.git', '.dsh', '.sessions', '.private', 'private', 'runtime', 'runs', 'test-results', 'playwright-report', '.requests', '.responses', 'references']);
const excludedFiles = new Set(['execute.mjs', 'current-task.json']);
const sensitiveFile = /^(?:\.env(?:\..*)?|.*(?:credentials|storage[-_]?state|auth[-_]?state|session[-_]?state|cookies|tokens).*\.json)$/i;
const maxFiles = 1000, maxFileBytes = 2 * 1024 * 1024, maxBundleBytes = 20 * 1024 * 1024;
const digest = value => createHash('sha256').update(value).digest('hex');
const posix = value => value.split(path.sep).join('/');
export const inside = (root, value) => value === root || (!path.relative(root, value).startsWith('..' + path.sep) && path.relative(root, value) !== '..' && !path.isAbsolute(path.relative(root, value)));
const errorText = safeExecutionError;
const escapeRe = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function atomicJson(file, value) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await fs.writeFile(temporary, JSON.stringify(value, null, 2));
  await fs.rename(temporary, file);
}

export async function rejectSymlinkPath(absolute) {
  const parsed = path.parse(absolute);
  let current = parsed.root;
  for (const segment of absolute.slice(parsed.root.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    const info = await fs.lstat(current).catch(error => error.code === 'ENOENT' ? null : Promise.reject(error));
    if (info?.isSymbolicLink()) throw Error('NATIVE_SOURCE_SYMLINK_NOT_ALLOWED');
  }
}

function dependencies(source, filename) {
  let ast;
  try { ast = babelParse(source, filename, true); }
  catch (error) { throw Error(`NATIVE_SOURCE_SYNTAX_INVALID: ${filename}: ${error.message}`); }
  const found = [];
  function visit(node) {
    if (!node || typeof node !== 'object') return;
    if (['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration'].includes(node.type) && node.source) found.push(node.source.value);
    if (node.type === 'ImportExpression' || (node.type === 'CallExpression' && (node.callee?.type === 'Import' || node.callee?.name === 'require'))) {
      const argument = node.source ?? node.arguments?.[0];
      if (argument?.type !== 'StringLiteral') throw Error(`NATIVE_DYNAMIC_DEPENDENCY_NOT_ALLOWED: ${filename}`);
      found.push(argument.value);
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach(visit);
      else if (value && typeof value === 'object') visit(value);
    }
  }
  visit(ast.program);
  return found;
}

function assertImportGraph(files,workspace,entry){
  const byPath = new Map(files.map(file => [file.path, file]));
  if (!byPath.has(entry)) throw Error('NATIVE_ENTRY_NOT_IN_SOURCE_BUNDLE');
  const pending = [entry], visited = new Set();
  while (pending.length) {
    const selected = pending.pop();
    if (visited.has(selected)) continue;
    visited.add(selected);
    const file = byPath.get(selected);
    if (path.extname(file.path) === '.json') continue;
    for (const dependency of dependencies(file.content.toString('utf8'), file.path)) {
      if (dependency === '@playwright/test' || isBuiltin(dependency)) continue;
      if (!dependency.startsWith('./') && !dependency.startsWith('../')) throw Error(`NATIVE_EXTERNAL_DEPENDENCY_NOT_ALLOWED: ${dependency}`);
      if (dependency.includes('?') || dependency.includes('#') || dependency.includes('\\')) throw Error('NATIVE_DEPENDENCY_PATH_INVALID');
      const resolved = path.resolve(workspace, path.dirname(file.path), dependency);
      if (!inside(workspace, resolved)) throw Error('NATIVE_DEPENDENCY_OUTSIDE_WORKSPACE');
      const relative = posix(path.relative(workspace, resolved));
      const candidates = [relative, ...(relative.endsWith('.js') ? [relative.slice(0, -3) + '.ts'] : []), ...['.ts', '.js', '.mjs', '.json'].map(ext => relative + ext), ...['index.ts', 'index.js', 'index.mjs'].map(name => relative + '/' + name)];
      const selectedDependency = candidates.find(candidate => byPath.has(candidate));
      if (!selectedDependency) throw Error(`NATIVE_DEPENDENCY_NOT_SNAPSHOTTED: ${dependency}`);
      pending.push(selectedDependency);
    }
  }
  return byPath;
}

export async function snapshotSources(workspace, snapshot, entry) {
  const files = [];
  let bytes = 0;
  async function visit(directory) {
    for (const item of (await fs.readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
      if (excludedDirectories.has(item.name.toLowerCase()) || excludedFiles.has(item.name.toLowerCase()) || sensitiveFile.test(item.name)) continue;
      const file = path.join(directory, item.name);
      const info = await fs.lstat(file);
      if (info.isSymbolicLink()) throw Error('NATIVE_SOURCE_SYMLINK_NOT_ALLOWED');
      if (info.isDirectory()) { await visit(file); continue; }
      if (!info.isFile() || !extensions.has(path.extname(item.name).toLowerCase())) continue;
      if (info.size > maxFileBytes || ++files.length > maxFiles || (bytes += info.size) > maxBundleBytes) throw Error('NATIVE_SOURCE_BUNDLE_TOO_LARGE');
      const relative = posix(path.relative(workspace, file));
      const content = await fs.readFile(file);
      if (content.length !== info.size) throw Error('NATIVE_SOURCE_CHANGED_DURING_SNAPSHOT');
      files[files.length - 1] = { path: relative, bytes: content.length, sha256: digest(content), content };
    }
  }
  await visit(workspace);
  // A project may retain exploratory scripts using other tools. Only the selected
  // spec's import graph is executable; unrelated saved drafts are evidence, not entrypoints.
  const byPath=assertImportGraph(files,workspace,entry);
  for (const file of files) {
    const target = path.join(snapshot, file.path);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, file.content, { flag: 'wx' });
  }
  const manifest = files.map(({ content, ...file }) => file);
  return { files: manifest, script_sha256: byPath.get(entry).sha256, bundle_sha256: digest(JSON.stringify(manifest)) };
}

async function verifySnapshot(snapshot, manifest) {
  for (const file of manifest.files) {
    const absolute = path.join(snapshot, file.path);
    const info = await fs.lstat(absolute);
    if (!info.isFile() || info.isSymbolicLink() || digest(await fs.readFile(absolute)) !== file.sha256) throw Error('NATIVE_EXECUTED_SOURCE_CHANGED');
  }
}

async function copyFrozenSource(source, snapshot, entry) {
  const root = path.resolve(source.runDirectory);
  await rejectSymlinkPath(root);
  const manifest = JSON.parse(await fs.readFile(path.join(root, 'source-manifest.json'), 'utf8'));
  if (manifest.entry !== entry || source.entry !== entry || manifest.script_sha256 !== source.script_sha256 ||
      manifest.bundle_sha256 !== source.bundle_sha256 || !Array.isArray(manifest.files) || !manifest.files.length ||
      manifest.files.length > maxFiles || digest(JSON.stringify(manifest.files)) !== source.bundle_sha256)
    throw Error('NATIVE_FROZEN_SOURCE_BINDING_MISMATCH');
  let bytes = 0; const seen = new Set();
  for (const file of manifest.files) {
    if (typeof file.path !== 'string' || file.path.includes('\\') || path.posix.normalize(file.path) !== file.path ||
        file.path.startsWith('../') || path.posix.isAbsolute(file.path) || file.path.split('/').some(s => excludedDirectories.has(s.toLowerCase())) ||
        !extensions.has(path.extname(file.path)) || seen.has(file.path) || !Number.isInteger(file.bytes) || file.bytes < 0 ||
        file.bytes > maxFileBytes || (bytes += file.bytes) > maxBundleBytes) throw Error('NATIVE_FROZEN_SOURCE_MANIFEST_INVALID');
    seen.add(file.path);
    const original = path.resolve(root, 'snapshot', file.path);
    if (!inside(path.join(root, 'snapshot'), original)) throw Error('NATIVE_FROZEN_SOURCE_PATH_INVALID');
    await rejectSymlinkPath(original);
    if (!(await fs.stat(original)).isFile()) throw Error('NATIVE_FROZEN_SOURCE_FILE_INVALID');
    const content = await fs.readFile(original);
    if (content.length !== file.bytes || digest(content) !== file.sha256) throw Error('NATIVE_FROZEN_SOURCE_CHANGED');
    const target = path.join(snapshot, file.path); await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, { flag: 'wx' });
  }
  if (manifest.files.find(f => f.path === entry)?.sha256 !== source.script_sha256) throw Error('NATIVE_FROZEN_ENTRY_MISMATCH');
  return { files: manifest.files, script_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256 };
}

async function copyImportedSource(source,snapshot,entry,caseContent){
  const [pkg]=validateScriptPackages([source.importedPackage],caseContent);
  if(entry!==formalEntry(caseContent.external_id)||pkg.entry!==entry||source.entry!==entry||pkg.script_sha256!==source.script_sha256||pkg.bundle_sha256!==source.bundle_sha256)throw Error('NATIVE_FROZEN_SOURCE_BINDING_MISMATCH');
  const files=pkg.files.map((file,index)=>({...pkg.manifest[index],content:Buffer.from(file.content_base64,'base64')}));
  assertImportGraph(files,snapshot,entry);
  for(const file of files){const target=path.join(snapshot,file.path);await fs.mkdir(path.dirname(target),{recursive:true});await fs.writeFile(target,file.content,{flag:'wx'});}
  return {files:pkg.manifest,script_sha256:pkg.script_sha256,bundle_sha256:pkg.bundle_sha256};
}

function processEnvironment() {
  const names = ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PATH', 'TEMP', 'TMP', 'LOCALAPPDATA', 'PLAYWRIGHT_BROWSERS_PATH'];
  return Object.fromEntries(names.flatMap(name => process.env[name] ? [[name, process.env[name]]] : []));
}

function mediaType(relative) {
  const extension = path.extname(relative).toLowerCase();
  return ({ '.png': ['screenshot', 'image/png'], '.jpg': ['screenshot','image/jpeg'], '.jpeg': ['screenshot','image/jpeg'], '.mp4': ['video','video/mp4'], '.webm': ['video', 'video/webm'], '.zip': ['trace', 'application/zip'], '.json': ['report', 'application/json'], '.log': ['log', 'text/plain'], '.mjs': ['script', 'text/javascript'], '.js': ['script', 'text/javascript'], '.ts': ['script', 'text/plain'] })[extension] || ['evidence', 'application/octet-stream'];
}

export async function collectArtifacts(root) {
  const artifacts = [];
  async function visit(directory) {
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      if (['.private', 'node_modules'].includes(item.name) || (directory === root && item.name === 'owned-process.json')) continue;
      const absolute = path.join(directory, item.name);
      if (item.isSymbolicLink()) throw Error('NATIVE_ARTIFACT_SYMLINK_NOT_ALLOWED');
      if (item.isDirectory()) { await visit(absolute); continue; }
      if (!item.isFile() || item.name.endsWith('.tmp')) continue;
      const relative = posix(path.relative(root, absolute)), info = await fs.stat(absolute);
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(absolute)) hash.update(chunk);
      const [kind, mime_type] = mediaType(relative);
      artifacts.push({ id: digest(relative).slice(0, 24), relative_path: relative, bytes: info.size, sha256: hash.digest('hex'), kind: relative.startsWith('snapshot/') ? 'script' : kind, name: item.name, mime_type });
    }
  }
  await visit(root);
  return artifacts.sort((a, b) => a.relative_path.localeCompare(b.relative_path));
}

/** Owns one isolated execution. This is an execution boundary, not a hostile-code sandbox. */
export async function executeNativeScript({ workspace, runDirectory, entry, purpose = 'case', countsForCase = purpose === 'case', caseId, baseUrl, storageState, accounts = [], readAccount, requestManualCheck, readManualChecks, browserExecutable, executionMode = 'FOREGROUND', signal, timeoutMs = 540_000, onProgress, onOwnedProcess, identity, frozenCaseContent, frozenSource, recordingDisplay, recordingPresentation }, { execute = runOwnedProcess, startMonitor = startCaseEvidenceMonitor, renderReplay, prepareRecorder = prepareWindowRecorder, finalizeEvidence = finalizeNativeEvidence } = {}) {
  const started_at = new Date().toISOString();
  const result = { entry, purpose, status: 'ERROR', error: null, execution_mode: executionMode, started_at, finished_at: null, script_sha256: null, bundle_sha256: null, artifacts: [], tests: [], report: null };
  const budgetController = new AbortController();
  signal = signal ? AbortSignal.any([signal, budgetController.signal]) : budgetController.signal;
  let monitor, tempDirectory, replayOwner, businessVerdictSettled = false;
  let channel, manualChannel, manualPlan=[], root, privateDirectory, snapshot, manifest, created = false, dependencyLink, evidenceIdentity, observations = [];
  try {
    if (!['BACKGROUND','FOREGROUND'].includes(executionMode)) throw Error('NATIVE_DSH_EXECUTION_MODE_INVALID');
    const background = executionMode === 'BACKGROUND';
    const imported=Boolean(frozenSource?.importedPackage);
    if ((!workspace && !frozenSource?.runDirectory&&!imported) || !runDirectory || !entry || !caseId || !/^[\w.-]{1,160}$/.test(caseId)) throw Error('NATIVE_EXECUTION_INPUT_INVALID');
    if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 1_800_000) throw Error('NATIVE_TIMEOUT_INVALID');
    manualPlan=manualCheckPlan(frozenCaseContent);
    if(manualPlan.length && (purpose!=='case'||!identity||!requestManualCheck||!readManualChecks))throw Error('MANUAL_CHECK_CHANNEL_REQUIRED');
    const manualBudget=manualPlan.length*2*MANUAL_WAIT_MS;
    root = path.resolve(runDirectory);await rejectSymlinkPath(root);
    if(imported){
      if(workspace||frozenSource.runDirectory||purpose!=='case')throw Error('NATIVE_EXECUTION_INPUT_INVALID');
      entry=scriptPath(entry);
      if(!/\.(?:mjs|js|ts)$/i.test(entry))throw Error('NATIVE_ENTRY_OUTSIDE_WORKSPACE');
    }else{
      workspace = path.resolve(frozenSource ? path.join(frozenSource.runDirectory, 'snapshot') : workspace);
      if (inside(workspace, root) || inside(root, workspace)) throw Error('NATIVE_RUN_DIRECTORY_MUST_BE_SEPARATE');
      await rejectSymlinkPath(workspace);workspace = await fs.realpath(workspace);
      const entryAbsolute = path.resolve(workspace, entry);
      if (!inside(workspace, entryAbsolute) || entryAbsolute === workspace || !/\.(?:mjs|js|ts)$/i.test(entry)) throw Error('NATIVE_ENTRY_OUTSIDE_WORKSPACE');
      entry = posix(path.relative(workspace, entryAbsolute));
    }
    result.entry = entry;
    await fs.mkdir(path.dirname(root), { recursive: true });
    await fs.mkdir(root); created = true;
    tempDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'native-case-'));
    monitor = await startMonitor({ dirs: [root, tempDirectory], volumePaths: [root, tempDirectory],
      onBudgetExceeded: detail => { result.evidence_budget = detail; budgetController.abort(detail.code); } });
    privateDirectory = path.join(root, '.private'); snapshot = path.join(root, 'snapshot');
    await fs.mkdir(privateDirectory, { mode: 0o700 }); await fs.mkdir(snapshot);
    manifest = imported ? await copyImportedSource(frozenSource,snapshot,entry,frozenCaseContent) : frozenSource ? await copyFrozenSource(frozenSource, snapshot, entry) : await snapshotSources(workspace, snapshot, entry);
    Object.assign(result, { script_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256 });
    if (identity && frozenCaseContent && purpose === 'case') {
      for (const name of ['run_id','project_id','source_task_id','executed_case_id','executed_case_version','executed_content_sha256','executed_external_id'])
        if (identity[name] == null) throw Error('NATIVE_EVIDENCE_IDENTITY_INCOMPLETE');
      evidenceIdentity = { ...identity, candidate_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256, candidate_bundle_sha256: manifest.bundle_sha256 };
      Object.assign(result, { candidate_sha256: manifest.script_sha256, frozen_case_content: structuredClone(frozenCaseContent), evidence_status: 'INCOMPLETE' });
    }
    await atomicJson(path.join(root, 'source-manifest.json'), { ...manifest, entry, purpose, case_id: caseId, created_at: started_at, playwright_version: require('@playwright/test/package.json').version });
    if (evidenceIdentity) {
      // Diagnose frozen bytes before opening a browser. Never rewrite the source
      // or turn an unexecuted, unbound draft into a successful case.
      let mapping;
      try {
        mapping = entry.endsWith('.mjs') ? instrumentNativeSource(await fs.readFile(path.join(snapshot, entry), 'utf8'), entry,
          { entry: true, steps: frozenCaseContent.steps || [] }).mapping : { status: 'UNAVAILABLE', reason: 'NATIVE_EVIDENCE_REQUIRES_ESM_MJS' };
      } catch { mapping = { status: 'UNAVAILABLE', reason: 'NATIVE_EVIDENCE_SOURCE_NOT_PARSEABLE' }; }
      result.evidence_preflight = { ...mapping, business_execution_started: false };
      await atomicJson(path.join(root, 'evidence-preflight.json'), result.evidence_preflight);
      if (mapping.status !== 'BOUND') {
        result.failure_category = 'EVIDENCE_CONTRACT_UNBOUND';
        result.evidence_mapping = mapping;
        result.evidence_errors = ['NATIVE_EVIDENCE_CONTRACT_UNBOUND'];
        throw Error('NATIVE_EVIDENCE_CONTRACT_UNBOUND');
      }
    }
    if (signal?.aborted) { result.status = 'CANCELLED'; result.error = 'NATIVE_CANCELLED_BEFORE_START'; return result; }
    if (storageState) {
      const state = typeof storageState === 'string' ? JSON.parse(await fs.readFile(storageState, 'utf8')) : structuredClone(storageState);
      if (!state || !Array.isArray(state.cookies) || !Array.isArray(state.origins)) throw Error('NATIVE_STORAGE_STATE_INVALID');
      channel = await openAccountChannel(state, accounts, readAccount);
    }
    dependencyLink = path.join(snapshot, 'node_modules');
    if(manualPlan.length)manualChannel=await openManualChannel(requestManualCheck);
    await fs.symlink(path.join(workbench, 'node_modules'), dependencyLink, process.platform === 'win32' ? 'junction' : 'dir');
    const reportPath = path.join(root, 'execution-report.json');
    const config = {
      testDir: snapshot, testMatch: null, grep: null, workers: 1, retries: 0, fullyParallel: false, forbidOnly: true,
      timeout: Math.min(timeoutMs, 240_000), globalTimeout: (timeoutMs >= 540_000 ? 510_000 : timeoutMs) + manualBudget, expect: { timeout: 10_000 },
      outputDir: path.join(root, 'artifacts'), preserveOutput: 'always',
      reporter: [[path.join(here, 'reporter.mjs'), { outputFile: reportPath, caseId }]],
      use: { browserName: 'chromium', headless: background, video: 'on', trace: channel ? 'off' : 'on', screenshot: 'on', baseURL: baseUrl || undefined, launchOptions: browserExecutable ? { executablePath: browserExecutable } : {} },
    };
    const childEnv = { ...processEnvironment(), TEMP: tempDirectory, TMP: tempDirectory, TMPDIR: tempDirectory, ...channel?.env, ...manualChannel?.env, NO_COLOR: '1' };
    if (evidenceIdentity) {
      config.use.viewport = background ? {width:1280,height:800} : null;
      const evidenceConfigPath = path.join(privateDirectory, 'evidence-config.json');
      const recorderPrepared = background ? null : await prepareRecorder().catch(() => null);
      await fs.writeFile(evidenceConfigPath, JSON.stringify({ runDirectory: root, snapshot, entry, files: manifest.files,
        identity: evidenceIdentity, caseContent: frozenCaseContent, manualPlan, manualBudget, accounts: accounts.map(({account,steps})=>({account,steps})), executionMode, timeoutMs, recorderPrepared, recordingDisplay, recordingPresentation }), { mode: 0o600 });
      childEnv.NATIVE_EVIDENCE_CONFIG = evidenceConfigPath;
      config['@playwright/test'] = { babelPlugins: [[path.join(here, 'evidence-plugin.cjs'), { run_id: identity.run_id }]] };
    }
    const configPath = path.join(privateDirectory, 'playwright.config.mjs');
    const accountRuntime = channel ? `import {getAccountState,installAccountSwitch} from ${JSON.stringify(pathToFileURL(path.join(here,'account-worker.mjs')).href)};\ninstallAccountSwitch(${JSON.stringify(accounts.map(row=>row.account))},${JSON.stringify(baseUrl)},${JSON.stringify(path.join(root,'artifacts','account-pages'))});\n` : '';
    await fs.writeFile(configPath, `${accountRuntime}const config=${JSON.stringify(config)};\n${channel ? "config.use.storageState=await getAccountState();" : ""}\nconfig.testMatch=new RegExp(${JSON.stringify('(?:^|[/\\\\])' + escapeRe(entry).replaceAll('/', '[/\\\\]') + '$')});\nconfig.grep=new RegExp(${JSON.stringify(escapeRe(caseId))});\nexport default config;\n`);
    let command = process.execPath, args = [playwrightCli, 'test', '--config', configPath], owner;
    if (process.platform === 'win32' && execute === runOwnedProcess) {
      const wrapper = await ownedProcessPath().catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (wrapper) {
        owner = {stop_event: 'Local\\' + randomUUID(), meta_path: path.join(root, 'owned-process.json')};
        args = buildOwnedRunArgs({stopEvent: owner.stop_event, metaPath: owner.meta_path, parentPid: process.pid}, command, args);
        command = wrapper;
        await onOwnedProcess?.(owner);
      }
    }
    if (signal?.aborted) { result.status = 'CANCELLED'; result.error = 'NATIVE_CANCELLED_BEFORE_START'; return result; }
    onProgress?.({ type: 'execution_started', case_id: caseId, script_sha256: manifest.script_sha256, bundle_sha256: manifest.bundle_sha256 });
    void diagnostics.record('browser','execution.started',{case_id:caseId,run_id:identity?.run_id,purpose,counts_for_case:Boolean(countsForCase),browser_executable:browserExecutable,execution_mode:executionMode});
    if (result.evidence_preflight) result.evidence_preflight.business_execution_started = true;
    const child = await execute(command, args, {
      ...(owner && {terminate: () => stopOwnedJob(owner), onLifecycle: async event => {
        if (event.type !== 'process_spawn' || !event.pid) return;
        owner.wrapper_pid = event.pid;
        const meta = await waitOwnedMeta(owner, () => true);
        if (!meta) throw Error('NATIVE_WRAPPER_IDENTITY_UNCONFIRMED');
        owner.wrapper_started_utc_ticks = meta.wrapper_started_utc_ticks;
        await onOwnedProcess?.(owner);
      }}),
      cwd: snapshot, env: childEnv, signal, timeoutMs:timeoutMs+manualBudget,
      onStdoutLine: line => { if (line.startsWith('NATIVE_EXECUTION_EVENT ')) { try { const event = safeProgress(JSON.parse(line.slice(23)), caseId); if (event) onProgress?.(event); } catch {} } },
      maxCaptureBytes: 1024 * 1024,
    });
    if (owner && child.pid) {
      result.stop_unconfirmed = true;
      if ((await matchingOwnedMeta(owner))?.job_cleared === true) delete result.stop_unconfirmed;
    }
    const termination = ['cancelled', 'timeout'].includes(child.termination) ? child.termination : child.termination ? 'other' : null;
    result.exit_code = Number.isInteger(child.exitCode) ? child.exitCode : null;
    void diagnostics.record('browser','process.finished',{case_id:caseId,run_id:identity?.run_id,exit_code:result.exit_code,termination,error:child.error ? errorText(child.error) : null},child.exitCode===0?'info':'error');
    await fs.writeFile(path.join(root, 'stdout.log'), `原始标准输出已隐藏，可能包含敏感信息。退出码：${result.exit_code ?? '未知'}。\n`);
    await fs.writeFile(path.join(root, 'stderr.log'), `原始标准错误已隐藏，可能包含敏感信息。退出码：${result.exit_code ?? '未知'}。\n`);
    result.report = await fs.readFile(reportPath, 'utf8').then(JSON.parse).then(report => safeReport(report, caseId)).catch(() => null);
    if (result.report) await atomicJson(reportPath, result.report);
    result.tests = result.report?.tests || [];
    if (!owner && child.pid && (child.exitObserved === false && child.closeObserved === false ||
        process.platform === 'win32' && execute === runOwnedProcess && child.termination)) result.stop_unconfirmed = true;
    if (signal?.aborted || child.termination === 'cancelled') { result.status = 'CANCELLED'; result.error = 'NATIVE_EXECUTION_CANCELLED'; }
    else if (child.termination === 'timeout' || result.report?.status === 'timedout') {
      result.status = 'TIMED_OUT'; result.error = 'NATIVE_EXECUTION_TIMED_OUT'; result.failure_category = 'GLOBAL_TIMEOUT';
    } else if (result.tests.some(test => test.status === 'timedout')) {
      result.status = 'TIMED_OUT'; result.error = 'NATIVE_CASE_TIMED_OUT'; result.failure_category = 'TEST_TIMEOUT';
    }
    else if (child.error || child.termination || child.observerError || !result.report?.finished_at || child.outputComplete === false) { result.status = 'ERROR'; result.error = child.error ? errorText(child.error) : child.observerError ? errorText(child.observerError) : child.termination ? 'NATIVE_EXECUTION_TERMINATED' : 'NATIVE_EXECUTION_REPORT_INCOMPLETE'; }
    else if (!result.tests.length) {
      result.status = 'ERROR'; result.error = 'NATIVE_CASE_NOT_EXECUTED';
      result.failure_category = result.report.errors.length || result.report.collection_error ? 'TEST_COLLECTION_FAILED' : 'TEST_NOT_EXECUTED_OR_FILTERED';
      if (result.evidence_preflight) result.evidence_preflight.business_execution_started = false;
    }
    else if (result.tests.some(test => !test.title.includes(caseId) || test.status === 'skipped')) { result.status = 'FAILED'; result.error = 'NATIVE_CASE_SKIPPED_OR_MISMATCHED'; }
    else if (child.exitCode === 0 && result.report.status === 'passed' && result.tests.every(test => test.status === 'passed' && test.expected_status === 'passed')) result.status = 'PASSED';
    else {
      result.status = 'FAILED'; result.failure_category = 'ASSERTION_FAILED';
      result.error = result.tests.flatMap(test => test.errors || []).join('\n').slice(0, 12000) || result.report.errors?.join('\n') || 'NATIVE_TEST_FAILED';
    }
    const evidenceInput = { root, result, identity: evidenceIdentity, caseContent: frozenCaseContent };
    let canReplay = false;
    if (evidenceIdentity && !result.stop_unconfirmed) {
      ({ observations, canReplay } = await readNativeEvidence(evidenceInput));
    }
    await verifySnapshot(snapshot, manifest);
    if(manualPlan.length && readManualChecks)try{
      result.manual_checks=await readManualChecks();
      const checks=result.manual_checks.filter(check=>check.phase==='OBSERVE');
      const autoFailed=observations.some(step=>(step.assertions||[]).some(a=>a.verification_source!=='MANUAL'&&a.status==='FAILED'));
      if(checks.some(check=>check.status==='FAILED')){result.status='FAILED';result.error='MANUAL_ASSERTION_FAILED';}
      else if(autoFailed && result.status==='PASSED'){result.status='FAILED';result.error='NATIVE_TEST_FAILED';}
      else if(!autoFailed && result.manual_checks.some(check=>['UNABLE','TIMED_OUT','INTERRUPTED','CANCELLED'].includes(check.status)) && !['CANCELLED','ERROR','TIMED_OUT'].includes(result.status)){
        result.status='INCOMPLETE';result.error='MANUAL_ASSERTION_NOT_CONFIRMED';
      }else if(result.status==='PASSED' && manualPlan.some(step=>!checks.some(check=>check.order===step.order&&check.status==='PASSED'))){
        result.status='INCOMPLETE';result.error='MANUAL_ASSERTION_MISSING';
        result.evidence_errors.push(result.error);
      }
    }catch{result.status='ERROR';result.error='MANUAL_CHECK_PERSISTENCE_UNCONFIRMED';}
    if (budgetController.signal.aborted) {
      result.status = 'ERROR';
      result.error = result.evidence_budget.code;
    }
    businessVerdictSettled = true;
    if (evidenceIdentity && !result.stop_unconfirmed) onProgress?.({ type: 'stage', stage: 'GENERATING_EVIDENCE' });
    if (canReplay) {
      replayOwner = await generateNativeReplay({ ...evidenceInput, browserExecutable, signal, tempDirectory, renderReplay });
      if (replayOwner) { result.stop_unconfirmed = true; await onOwnedProcess?.(replayOwner); }
    }
  } catch (error) {
    if (businessVerdictSettled) {
      result.evidence_status = 'INCOMPLETE';
      const reason = signal.aborted ? 'STEP_REPLAY_CANCELLED' : error.name === 'TimeoutError' ? 'STEP_REPLAY_TIMEOUT' :
        ['STEP_REPLAY_TIMEOUT', 'REPLAY_SIZE_LIMIT_EXCEEDED'].includes(error.message) ? error.message : 'NATIVE_EVIDENCE_ASSEMBLY_FAILED';
      result.step_replay = { ...result.step_replay, status: 'UNAVAILABLE', reason };
      (result.evidence_errors ||= []).push(reason);
    } else {
      result.status = signal.aborted && !budgetController.signal.aborted ? 'CANCELLED' : 'ERROR';
      result.error = result.evidence_budget?.code ?? errorText(error);
    }
  } finally {
    monitor?.stop();
    if (result.evidence_budget) {
      result.evidence_status = 'INCOMPLETE';
      (result.evidence_errors ||= []).push(result.evidence_budget.code);
      if (!businessVerdictSettled) { result.status = 'ERROR'; result.error = result.evidence_budget.code; }
    }
    if (tempDirectory && !replayOwner) await fs.rm(tempDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(error => { result.temp_cleanup_error = error.code; });
    if (manualChannel) await manualChannel.close();
    if (channel) await channel.close();
    if (dependencyLink) await fs.unlink(dependencyLink).catch(() => {});
    if (privateDirectory) await fs.rm(privateDirectory, { recursive: true, force: true }).catch(error => { result.status = 'ERROR'; result.error = `NATIVE_PRIVATE_INPUT_CLEANUP_FAILED: ${error.code}`; });
    result.finished_at = new Date().toISOString();
    if (created) {
      await atomicJson(path.join(root, 'execution-result.json'), { ...result, artifacts: undefined }).catch(() => {});
      try {
        result.artifacts = await collectArtifacts(root);
        if (evidenceIdentity) {
          try { finalizeEvidence(result, evidenceIdentity, observations); }
          catch { result.evidence_status = 'INCOMPLETE'; (result.evidence_errors ||= []).push('NATIVE_EVIDENCE_FINALIZATION_FAILED'); }
          await atomicJson(path.join(root, 'execution-result.json'), { ...result, artifacts: undefined });
          result.artifacts = await collectArtifacts(root);
        }
      }
      catch (error) {
        if (!businessVerdictSettled || error.message === 'NATIVE_ARTIFACT_SYMLINK_NOT_ALLOWED') {
          result.status = 'ERROR'; result.error = errorText(error);
        }
        result.evidence_status = 'INCOMPLETE';
        (result.evidence_errors ||= []).push('NATIVE_ARTIFACT_COLLECTION_FAILED');
        await atomicJson(path.join(root, 'execution-result.json'), { ...result, artifacts: undefined }).catch(() => {});
      }
    }
    onProgress?.({ type: 'execution_finished', status: result.status, error: result.error, case_id: caseId });
    void diagnostics.record('browser','execution.finished',{
      case_id:caseId, run_id:identity?.run_id || null, purpose, counts_for_case:Boolean(countsForCase), status:result.status, error:result.error,
      business_execution_started:result.evidence_preflight ? Boolean(result.evidence_preflight.business_execution_started) : null,
      evidence_status:result.evidence_status || null, discovered_tests:result.report?.discovered_tests ?? null,
      executed_tests:result.tests.length, failure_category:result.failure_category || null,
    },result.status==='PASSED'?'info':'warn');
  }
  return result;
}
