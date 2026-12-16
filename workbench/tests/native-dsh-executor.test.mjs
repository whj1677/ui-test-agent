import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { diagnostics } from '../server/diagnostics.mjs';
import { executeNativeScript } from '../server/native-dsh/executor.mjs';

// Keep the real Playwright package on the fixture's Node resolution path even
// on Windows accounts that cannot create junctions.
const symlink = fs.symlink;
test.before(t => {
  t.mock.method(fs, 'symlink', async (target, destination, type) => {
    try { await symlink(target, destination, type); }
    catch (error) {
      if (error.code !== 'EPERM' || path.basename(destination) !== 'node_modules') throw error;
      assert.equal(target, path.resolve(import.meta.dirname, '../node_modules'));
    }
  });
});

async function fixture() {
  const root = await fs.mkdtemp(path.join(import.meta.dirname, 'native-dsh-executor-'));
  const workspace = path.join(root, 'project');
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, 'case.spec.mjs'), "import {test,expect} from '@playwright/test'; import {value} from './lib.mjs'; test('CASE-1 ordinary',async()=>expect(value).toBe(1));\n");
  await fs.writeFile(path.join(workspace, 'lib.mjs'), 'export const value=1;\n');
  let count = 0;
  return { root, workspace, options: extra => ({ workspace, runDirectory: path.join(root, `run-${++count}`), entry: 'case.spec.mjs', caseId: 'CASE-1', ...extra }), close: () => fs.rm(root, { recursive: true, force: true }) };
}

const testResult = (status = 'passed') => ({ id: 'test-1', title: 'CASE-1 ordinary', status, expected_status: 'passed', duration_ms: 2, errors: status === 'failed' ? ['Expected value differs'] : [] });

test('unbound formal evidence is diagnosed before business execution; diagnostics remain unscored', async () => {
  const f = await fixture();
  try {
    const identity = {run_id:'run-contract',project_id:'project-contract',source_task_id:'task-contract',executed_case_id:'case-contract',executed_case_version:1,executed_content_sha256:'a'.repeat(64),executed_external_id:'CASE-1'};
    const frozenCaseContent={steps:[{order:1,action:'first',expected:'one'},{order:2,action:'second',expected:'two'}]};
    const result = await executeNativeScript(f.options({identity,frozenCaseContent}),{execute:()=>assert.fail('Unbound business must not execute'),prepareRecorder:()=>assert.fail('No browser recorder before mapping')});
    assert.equal(result.status,'ERROR');assert.equal(result.error,'NATIVE_EVIDENCE_CONTRACT_UNBOUND');
    assert.equal(result.failure_category,'EVIDENCE_CONTRACT_UNBOUND');
    assert.equal(result.evidence_preflight.business_execution_started,false);
    assert.equal(result.evidence_mapping.status,'UNAVAILABLE');assert.notEqual(result.evidence_status,'COMPLETE');
    const diagnostic=await executeNativeScript(f.options({identity,frozenCaseContent,purpose:'diagnostic'}),{execute:fakeProcess()});
    assert.equal(diagnostic.status,'PASSED');assert.equal(diagnostic.purpose,'diagnostic');assert.equal(diagnostic.evidence_preflight,undefined);
  } finally {await f.close();}
});
function fakeProcess({ status = 'passed', tests = [testResult(status)], errors = [], collection_error, termination = null, outputComplete = true, mutate = null, headless = false } = {}) {
  return async (command, args, options) => {
    assert.equal(command, process.execPath);
    assert.match(args[0], /[\\/]workbench[\\/]node_modules[\\/]@playwright[\\/]test[\\/]cli\.js$/);
    assert.equal(options.env.DEEPSEEK_API_KEY, undefined);
    assert.equal(options.env.NODE_OPTIONS, undefined);
    const url = pathToFileURL(args.at(-1)).href;
    const config = options.env.WORKBENCH_ACCOUNT_PORT
      ? JSON.parse((await promisify(execFile)(command, ['--input-type=module', '-e', `
          const fetchAccount = globalThis.fetch;
          globalThis.fetch = async (url, init) => {
            try { return await fetchAccount(url, init); }
            catch (error) {
              if (error.cause?.code !== 'EACCES' || url !== 'http://127.0.0.1:' + process.env.WORKBENCH_ACCOUNT_PORT + '/' ||
                  init.headers.authorization !== 'Bearer ' + process.env.WORKBENCH_ACCOUNT_ACCESS) throw error;
              return Response.json({cookies:[],origins:[]});
            }
          };
          const {default:c}=await import(process.argv[1]);
          console.log(JSON.stringify({use:{headless:c.use.headless,video:c.use.video,trace:c.use.trace,screenshot:c.use.screenshot},reporter:c.reporter}));
        `, url], {env:options.env})).stdout)
      : (await import(url)).default;
    assert.equal(config.use.headless, headless);
    assert.equal(config.use.video, 'on'); assert.equal(config.use.trace, options.env.WORKBENCH_ACCOUNT_PORT ? 'off' : 'on'); assert.equal(config.use.screenshot, 'on');
    const reportPath = config.reporter[0][1].outputFile;
    await fs.writeFile(reportPath, JSON.stringify({ status, finished_at: new Date().toISOString(), tests, errors, collection_error }));
    await mutate?.({ options, config });
    return { exitCode: status === 'passed' ? 0 : 1, stdout: 'ordinary test output', stderr: '', termination, outputComplete };
  };
}

test('runner timeout hierarchy preserves short overrides and budgets both phases of manual checks', async t => {
  const f = await fixture();
  t.after(() => f.close());
  await fs.writeFile(path.join(f.workspace, 'case.spec.mjs'), `import {test,expect} from '@playwright/test';
    test('CASE-1',async()=>{await test.step('CASE_STEP_1',async()=>{expect(1).toBe(1);});});`);
  const identity = {run_id:'run-timeout', project_id:'project', source_task_id:'task', executed_case_id:'case',
    executed_case_version:1, executed_content_sha256:'a'.repeat(64), executed_external_id:'CASE-1'};
  for (const timeoutMs of [undefined, 30_000, 1_800_000]) {
    for (const manual of [false, true]) {
      const frozenCaseContent = {steps:[{order:1, action:'点击', expected:'灯亮', verification_mode:manual ? 'MIXED' : 'AUTO'}]};
      let actual;
      const result = await executeNativeScript(f.options({identity, frozenCaseContent, timeoutMs,
        requestManualCheck:async()=>{}, readManualChecks:async()=>[{phase:'OBSERVE', order:1, status:'PASSED'}]}), {
        prepareRecorder:async()=>null,
        execute:fakeProcess({mutate:async ({config, options}) => {
          const evidence = JSON.parse(await fs.readFile(options.env.NATIVE_EVIDENCE_CONFIG, 'utf8'));
          actual = [config.timeout, config.globalTimeout, options.timeoutMs, evidence.timeoutMs, evidence.manualBudget];
        }}),
      });
      const budget = manual ? 600_000 : 0;
      const base = timeoutMs ?? 540_000;
      assert.deepEqual(actual, [Math.min(base, 240_000), (base === 30_000 ? 30_000 : 510_000) + budget, base + budget, base, budget], result.error);
    }
  }
  const invalid = await executeNativeScript(f.options({timeoutMs:1_800_001}));
  assert.match(invalid.error, /NATIVE_TIMEOUT_INVALID/);
});

test('source and dependencies are frozen, private state excluded and fixed runtime owns evidence', async () => {
  const f = await fixture();
  try {
    await fs.writeFile(path.join(f.workspace, '.env'), 'SECRET=x');
    await fs.mkdir(path.join(f.workspace, 'private'));
    await fs.writeFile(path.join(f.workspace, 'private', 'secret.json'), '{"password":"x"}');
    await fs.writeFile(path.join(f.workspace, 'storage-state.json'), '{"secret":"x"}');
    await fs.writeFile(path.join(f.workspace, 'execute.mjs'), 'const bearer="must-not-export";');
    await fs.writeFile(path.join(f.workspace, 'current-task.json'), '{"bearer":"must-not-export"}');
    await fs.mkdir(path.join(f.workspace, 'references'));
    await fs.writeFile(path.join(f.workspace, 'references', 'old.mjs'), 'reference only');
    const input = f.options({ storageState: { cookies: [], origins: [] } });
    const result = await executeNativeScript(input, { execute: fakeProcess() });
    assert.equal(result.status, 'PASSED', result.error);
    assert.ok(result.script_sha256); assert.ok(result.bundle_sha256);
    assert.ok(result.artifacts.some(item => item.relative_path === 'snapshot/lib.mjs'));
    assert.ok(result.artifacts.some(item => item.relative_path === 'stdout.log'));
    assert.ok(result.artifacts.every(item => item.sha256.length === 64));
    assert.ok(!result.artifacts.some(item => /storage-state|private|\.env|node_modules|current-task|execute\.mjs|references/.test(item.relative_path)));
    await assert.rejects(fs.stat(path.join(input.runDirectory, '.private')), { code: 'ENOENT' });
    await fs.writeFile(path.join(f.workspace, 'lib.mjs'), 'export const value=2;\n');
    const second = await executeNativeScript(f.options(), { execute: fakeProcess() });
    assert.equal(second.script_sha256, result.script_sha256);
    assert.notEqual(second.bundle_sha256, result.bundle_sha256);
    assert.equal(await fs.readFile(path.join(input.runDirectory, 'snapshot/lib.mjs'), 'utf8'), 'export const value=1;\n');
    await fs.writeFile(path.join(f.workspace, 'lib.mjs'), "import './execute.mjs';export const value=2;");
    assert.match((await executeNativeScript(f.options(), { execute: fakeProcess() })).error, /DEPENDENCY_NOT_SNAPSHOTTED/);
  } finally { await f.close(); }
});

test('path escape, symlink, external dependency and oversized source fail before execution', async t => {
  const f = await fixture(); let executions = 0;
  const deps = { execute: async () => { executions++; throw Error('must not execute'); } };
  try {
    const escaped = await executeNativeScript(f.options({ entry: '../outside.mjs' }), deps);
    assert.match(escaped.error, /ENTRY_OUTSIDE/);
    const nested = await executeNativeScript(f.options({ runDirectory: path.join(f.workspace, 'run') }), deps);
    assert.match(nested.error, /MUST_BE_SEPARATE/);
    await fs.mkdir(path.join(f.root, 'outside'));
    const linked = path.join(f.workspace, 'linked');
    try { await fs.symlink(path.join(f.root, 'outside'), linked, process.platform === 'win32' ? 'junction' : 'dir'); }
    catch (error) {
      if (error.code !== 'EPERM') throw error;
      await fs.writeFile(linked, '');
      const lstat = fs.lstat;
      t.mock.method(fs, 'lstat', (file, ...args) => file === linked ? {isSymbolicLink:()=>true} : lstat(file, ...args));
    }
    assert.match((await executeNativeScript(f.options(), deps)).error, /SYMLINK/);
    await fs.unlink(path.join(f.workspace, 'linked'));
    await fs.writeFile(path.join(f.workspace, 'lib.mjs'), "import lodash from 'lodash'; export const value=1;\n");
    assert.match((await executeNativeScript(f.options(), deps)).error, /EXTERNAL_DEPENDENCY/);
    await fs.writeFile(path.join(f.workspace, 'lib.mjs'), "import x from '../../outside.mjs'; export const value=1;\n");
    assert.match((await executeNativeScript(f.options(), deps)).error, /DEPENDENCY_OUTSIDE/);
    await fs.writeFile(path.join(f.workspace, 'lib.mjs'), ' '.repeat(2 * 1024 * 1024 + 1));
    assert.match((await executeNativeScript(f.options(), deps)).error, /BUNDLE_TOO_LARGE/);
    assert.equal(executions, 0);
  } finally { await f.close(); }
});

test('TypeScript and literal relative imports work; unresolved and computed imports are rejected', async () => {
  const f = await fixture();
  try {
    await fs.writeFile(path.join(f.workspace, 'case.spec.mjs'), "import {test,expect} from '@playwright/test';import {value} from './lib';test('CASE-1',()=>expect(value).toBe(1));");
    await fs.unlink(path.join(f.workspace, 'lib.mjs'));
    await fs.writeFile(path.join(f.workspace, 'lib.ts'), 'export const value: number = 1;');
    assert.equal((await executeNativeScript(f.options(), { execute: fakeProcess() })).status, 'PASSED');
    await fs.writeFile(path.join(f.workspace, 'lib.ts'), "const name='fs';export const value=await import(name);");
    assert.match((await executeNativeScript(f.options(), { execute: fakeProcess() })).error, /DYNAMIC_DEPENDENCY/);
  } finally { await f.close(); }
});

test('skips, zero tests, mismatched cases and incomplete reports cannot produce PASS', async () => {
  const f = await fixture();
  try {
    assert.equal((await executeNativeScript(f.options(), { execute: fakeProcess({ tests: [testResult('skipped')] }) })).status, 'FAILED');
    assert.equal((await executeNativeScript(f.options(), { execute: fakeProcess({ tests: [] }) })).status, 'ERROR');
    assert.equal((await executeNativeScript(f.options(), { execute: fakeProcess({ tests: [{ ...testResult(), title: 'OTHER' }] }) })).status, 'FAILED');
    assert.equal((await executeNativeScript(f.options(), { execute: fakeProcess({ outputComplete: false }) })).status, 'ERROR');
    assert.equal((await executeNativeScript(f.options(), { execute: fakeProcess({ tests: [{ ...testResult(), expected_status: 'failed' }] }) })).status, 'FAILED');
  } finally { await f.close(); }
});

test('execution distinguishes cancellation, global timeout, case timeout and tests that did not run', async t => {
  const f = await fixture();
  t.after(f.close);
  const timedOut = testResult('timedOut');
  for (const [options, status, error, category] of [
    [{ termination: 'cancelled', status: 'timedout', tests: [timedOut] }, 'CANCELLED', 'NATIVE_EXECUTION_CANCELLED'],
    [{ status: 'timedout', tests: [timedOut] }, 'TIMED_OUT', 'NATIVE_EXECUTION_TIMED_OUT', 'GLOBAL_TIMEOUT'],
    [{ termination: 'timeout', tests: [] }, 'TIMED_OUT', 'NATIVE_EXECUTION_TIMED_OUT', 'GLOBAL_TIMEOUT'],
    [{ status: 'failed', tests: [timedOut], outputComplete: false }, 'TIMED_OUT', 'NATIVE_CASE_TIMED_OUT', 'TEST_TIMEOUT'],
    [{ tests: [], outputComplete: false }, 'ERROR', 'NATIVE_EXECUTION_REPORT_INCOMPLETE'],
    [{ tests: [], errors: ['collection failed'] }, 'ERROR', 'NATIVE_CASE_NOT_EXECUTED', 'TEST_COLLECTION_FAILED'],
    [{ tests: [], collection_error: true }, 'ERROR', 'NATIVE_CASE_NOT_EXECUTED', 'TEST_COLLECTION_FAILED'],
    [{ tests: [] }, 'ERROR', 'NATIVE_CASE_NOT_EXECUTED', 'TEST_NOT_EXECUTED_OR_FILTERED'],
  ]) {
    const result = await executeNativeScript(f.options(), { execute: fakeProcess(options) });
    assert.deepEqual([result.status, result.error, result.failure_category], [status, error, category]);
  }
});

test('browser diagnostics include run identity, scoring, test counts and failure category', async t => {
  const f = await fixture();
  t.after(f.close);
  const events = [];
  t.mock.method(diagnostics, 'record', (component, event, data) => {
    if (component === 'browser') events.push({ event, ...data });
  });
  const input = f.options({ identity: { run_id: 'run-1' }, countsForCase: false });
  const result = await executeNativeScript(input, { execute: fakeProcess({ status: 'failed' }) });
  assert.equal(result.failure_category, 'ASSERTION_FAILED');
  for (const name of ['execution.started', 'execution.finished']) {
    const event = events.find(row => row.event === name);
    assert.equal(event.run_id, 'run-1');
    assert.equal(event.purpose, 'case');
    assert.equal(event.counts_for_case, false);
  }
  const finished = events.find(row => row.event === 'execution.finished');
  assert.equal(finished.business_execution_started, null);
  assert.equal(finished.evidence_status, null);
  assert.equal(finished.discovered_tests, 1);
  assert.equal(finished.executed_tests, 1);
  assert.equal(finished.failure_category, 'ASSERTION_FAILED');
});

test('cancel and timeout are terminal; private authentication input is deleted on both paths', async () => {
  const f = await fixture();
  try {
    for (const termination of ['cancelled', 'timeout']) {
      const input = f.options({ storageState: { cookies: [], origins: [] } });
      const result = await executeNativeScript(input, { execute: fakeProcess({ termination }) });
      assert.equal(result.status, termination === 'timeout' ? 'TIMED_OUT' : 'CANCELLED');
      assert.ok(result.finished_at); assert.ok(result.artifacts.length);
      await assert.rejects(fs.stat(path.join(input.runDirectory, '.private')), { code: 'ENOENT' });
    }
    const controller = new AbortController(); controller.abort();
    const cancelled = await executeNativeScript(f.options({ signal: controller.signal }), { execute: () => assert.fail('pre-cancelled task must not launch') });
    assert.equal(cancelled.status, 'CANCELLED');
  } finally { await f.close(); }
});

test('modified executed source invalidates a nominal passing result', async () => {
  const f = await fixture();
  try {
    const result = await executeNativeScript(f.options(), { execute: fakeProcess({ mutate: ({ options }) => fs.writeFile(path.join(options.cwd, 'lib.mjs'), 'export const value=99;') }) });
    assert.equal(result.status, 'ERROR'); assert.match(result.error, /EXECUTED_SOURCE_CHANGED/);
  } finally { await f.close(); }
});

test('an artifact symlink cannot export external files or leave a persisted PASS', async t => {
  const f = await fixture();
  try {
    const input = f.options();
    const result = await executeNativeScript(input, { execute: fakeProcess({ mutate: async ({ config }) => {
      await fs.mkdir(config.outputDir);
      try { await fs.symlink(f.workspace, path.join(config.outputDir, 'external'), process.platform === 'win32' ? 'junction' : 'dir'); }
      catch (error) {
        if (error.code !== 'EPERM') throw error;
        const readdir = fs.readdir;
        t.mock.method(fs, 'readdir', (dir, options) => dir === config.outputDir && options?.withFileTypes ?
          [{name:'external', isSymbolicLink:()=>true}] : readdir(dir, options));
      }
    } }) });
    assert.equal(result.status, 'ERROR'); assert.match(result.error, /ARTIFACT_SYMLINK/);
    assert.equal(JSON.parse(await fs.readFile(path.join(input.runDirectory, 'execution-result.json'), 'utf8')).status, 'ERROR');
    assert.equal(result.artifacts.length, 0);
  } finally { await f.close(); }
});

test('real standard Playwright produces readable screenshots, video and trace for pass and failure on a local file', { timeout: 90_000 }, async t => {
  if (process.platform === 'win32') process.env.PLAYWRIGHT_BROWSERS_PATH ??= path.join(process.env.USERPROFILE, 'AppData/Local/ms-playwright');
  const chromium = (await promisify(execFile)(process.execPath, ['-p', "require('playwright').chromium.executablePath()"], {cwd:import.meta.dirname})).stdout.trim();
  const browserExecutable = process.env.DSH_PROBE_BROWSER_EXECUTABLE || (existsSync(chromium) ? chromium : 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe');
  if (!await fs.stat(browserExecutable).catch(() => null)) return t.skip('No local test browser configured');
  const f = await fixture();
  try {
    const pageFile = path.join(f.root, 'fixture.html');
    await fs.writeFile(pageFile, '<!doctype html><title>Local engineering test</title><h1>Ready</h1><button>Continue</button>');
    const url = pathToFileURL(pageFile).href;
    for (const expected of ['Ready', 'Deliberate failure']) {
      await fs.writeFile(path.join(f.workspace, 'case.spec.mjs'), `import {test,expect} from '@playwright/test';test('CASE-1 local engineering',async({page})=>{await page.goto(${JSON.stringify(url)});await expect(page.getByRole('heading')).toHaveText(${JSON.stringify(expected)},{timeout:100});});`);
      const owners=[];
      const result = await executeNativeScript(f.options({ browserExecutable, timeoutMs: 30_000, onOwnedProcess:owner=>owners.push({...owner}) }));
      if(process.platform==='win32'){
        const owner=owners.at(-1), meta=JSON.parse(await fs.readFile(owner.meta_path,'utf8'));
        assert.ok(owner.wrapper_pid>0);assert.equal(meta.wrapper_pid,owner.wrapper_pid);
        assert.equal(meta.wrapper_started_utc_ticks,owner.wrapper_started_utc_ticks);
        assert.equal(meta.stop_event,owner.stop_event);assert.equal(meta.job_cleared,true);
      }
      assert.equal(result.status, expected === 'Ready' ? 'PASSED' : 'FAILED', result.error);
      for (const kind of ['screenshot', 'video', 'trace']) {
        const artifact = result.artifacts.find(item => item.kind === kind);
        assert.ok(artifact, `${kind} missing: ${JSON.stringify(result)}`); assert.ok(artifact.bytes > 20);
      }
      assert.equal(result.tests.length, 1);
      if (expected !== 'Ready') { assert.match(result.error, /错误详情已隐藏/); assert.doesNotMatch(result.error, /Deliberate failure/); }
    }
  } finally { await f.close(); }
});


test('explicit background config is headless with page video, trace and screenshots; invalid modes never execute',async()=>{
  const f=await fixture();
  try{
    const background=await executeNativeScript(f.options({executionMode:'BACKGROUND'}),{execute:fakeProcess({headless:true}),prepareRecorder:()=>assert.fail('Background must not prepare a desktop recorder')});
    assert.equal(background.status,'PASSED',background.error);assert.equal(background.execution_mode,'BACKGROUND');
    const invalid=await executeNativeScript(f.options({executionMode:'HIDDEN_WINDOW'}),{execute:()=>assert.fail('Invalid mode must not execute')});
    assert.match(invalid.error,/EXECUTION_MODE_INVALID/);
  }finally{await f.close();}
});

test('native case budget aborts business execution and removes its private TEMP', async t => {
  const f = await fixture();
  t.after(() => f.close());
  let exceed, temp;
  const result = await executeNativeScript(f.options(), {
    startMonitor: async ({ dirs, onBudgetExceeded }) => {
      temp = dirs[1];
      exceed = onBudgetExceeded;
      return { stop() {} };
    },
    execute: fakeProcess({ mutate: async ({ options }) => {
      assert.equal(options.env.TEMP, temp);
      exceed({ code: 'LOW_DISK', reason: 'LOW_DISK', bytes: 123, free_bytes: 456 });
      assert.equal(options.signal.aborted, true);
    } }),
  });
  assert.equal(result.status, 'ERROR');
  assert.equal(result.error, 'LOW_DISK');
  assert.equal(result.evidence_status, 'INCOMPLETE');
  await assert.rejects(fs.stat(temp), { code: 'ENOENT' });
});
