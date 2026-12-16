import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Reporter from '../server/native-dsh/reporter.mjs';
import { executeNativeScript } from '../server/native-dsh/executor.mjs';
import { safeFailure, safeExecutionError, safeReport, safeProgress } from '../server/native-dsh/log-safety.mjs';

const secret = 'SYNTHETIC_SECRET_492105';
const unsafe = `https://example.test/path?q=${secret}#${secret} data-private-value=${secret}`;
const check = text => assert.doesNotMatch(text, /SYNTHETIC_SECRET_492105/);

test('reporter never writes arbitrary titles, errors, attachments or event fields', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-report-safe-'));
  const outputFile = path.join(root, 'report.json');
  const writes = []; const original = process.stdout.write;
  process.stdout.write = function (chunk, ...rest) { if (String(chunk).startsWith('NATIVE_EXECUTION_EVENT ')) { writes.push(String(chunk)); return true; } return original.call(this, chunk, ...rest); };
  try {
    const reporter = new Reporter({ outputFile, caseId: 'CASE-1' });
    const item = { id: unsafe, title: `CASE-1 ${unsafe}`, titlePath: () => [unsafe], expectedStatus: 'passed' };
    reporter.onBegin({}, { allTests: () => [item] });
    reporter.onTestBegin(item);
    reporter.onTestEnd(item, { status: 'failed', duration: 22, retry: 0, errors: [{ message: `toHaveURL ${unsafe}` }, { message: `toHaveAttribute ${unsafe}` }], attachments: [{ name: unsafe, path: path.join(root, unsafe), contentType: unsafe }], steps: [{ title: 'CASE_STEP_1', category: 'test.step', duration: 1, location: {file: unsafe, line: 12, column: 4}, steps: [{title: unsafe, category: unsafe}] }] });
    reporter.onError({ message: unsafe }); reporter.onEnd({ status: 'failed' });
    const raw = await fs.readFile(outputFile, 'utf8'); check(raw); writes.forEach(check);
    const report = JSON.parse(raw); assert.equal(report.tests[0].status, 'failed');
    assert.equal(report.executed_tests, 1); assert.equal(report.collection_error, false);
    assert.equal(report.tests[0].title, 'CASE-1'); assert.match(report.tests[0].errors[0], /toHaveURL/); assert.match(report.tests[0].errors[1], /toHaveAttribute/);
    assert.equal(report.tests[0].steps[0].location.line, 12); assert.equal(report.tests[0].steps[0].location.column, 4);
  } finally { process.stdout.write = original; await fs.rm(root, {recursive:true, force:true}); }
});

test('reporter marks collection failure only when no tests executed', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-report-collection-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const outputFile = path.join(root, 'report.json');
  const reporter = new Reporter({ outputFile, caseId: 'CASE-1' });
  reporter.onBegin({}, { allTests: () => [] });
  reporter.onError({ message: unsafe });
  reporter.onEnd({ status: 'failed' });
  const raw = await fs.readFile(outputFile, 'utf8');
  check(raw);
  const report = JSON.parse(raw);
  assert.equal(report.executed_tests, 0);
  assert.equal(report.collection_error, true);
});

test('timeout status and safe codes survive filtering, invalid counts fall back to test length', () => {
  const report = { status: 'timedout', tests: [{ status: 'timedOut' }] };
  const safe = safeReport({ ...report, executed_tests: 3 }, 'CASE-1');
  assert.equal(safe.status, 'timedout');
  assert.equal(safe.tests[0].status, 'timedout');
  assert.equal(safeProgress({ type: 'test_finished', status: 'timedOut' }, 'CASE-1').status, 'timedout');
  assert.equal(safe.executed_tests, 3);
  assert.equal(safe.collection_error, false);
  for (const executed_tests of [undefined, -1, 1.5, unsafe]) {
    assert.equal(safeReport({ ...report, executed_tests }, 'CASE-1').executed_tests, 1);
  }
  for (const code of ['NATIVE_CASE_TIMED_OUT', 'NATIVE_DSH_CASE_TIMEOUT_LIMIT']) {
    assert.equal(safeExecutionError(code + ': ' + unsafe), code);
  }
});

test('executor emits safe logs, failure and progress for arbitrary child output', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-logs-safe-'));
  const workspace = path.join(root, 'project'), runDirectory = path.join(root, 'run');
  const progress = [];
  try {
    await fs.mkdir(workspace); await fs.writeFile(path.join(workspace, 'case.mjs'), "import {test} from '@playwright/test';test('CASE-1',()=>{});");
    const result = await executeNativeScript({ workspace, runDirectory, entry:'case.mjs', caseId:'CASE-1', onProgress: e => progress.push(e) }, { execute: async (_cmd, args, options) => {
      const config = (await import(pathToFileURL(args.at(-1)).href)).default;
      options.onStdoutLine('NATIVE_EXECUTION_EVENT ' + JSON.stringify({type:'test_finished',title:unsafe,status:'failed',extra:unsafe}));
      options.onStdoutLine('NATIVE_EXECUTION_EVENT ' + JSON.stringify({type:unsafe,title:unsafe}));
      await fs.writeFile(config.reporter[0][1].outputFile, JSON.stringify({status:'failed',finished_at:new Date().toISOString(),tests:[{title:'CASE-1 '+unsafe,status:'failed',expected_status:'passed',errors:[`toHaveAttribute ${unsafe}`]}], errors:[unsafe]}));
      return {exitCode:1,stdout:unsafe,stderr:unsafe,outputComplete:true};
    }});
    assert.equal(result.status,'FAILED'); assert.equal(result.exit_code,1); assert.match(result.error,/toHaveAttribute/);
    for (const name of ['stdout.log','stderr.log','execution-report.json','execution-result.json']) check(await fs.readFile(path.join(runDirectory,name),'utf8'));
    check(JSON.stringify(progress)); check(JSON.stringify(result.error));
    assert.equal(progress.find(e => e.type === 'test_finished').status,'failed');
    assert.equal(safeExecutionError(`NATIVE_SOURCE_SYNTAX_INVALID: ${unsafe}`),'NATIVE_SOURCE_SYNTAX_INVALID');
    check(safeExecutionError(unsafe)); check(safeFailure(unsafe));
  } finally { await fs.rm(root, {recursive:true, force:true}); }
});

test('step observation hides custom messages and failure text while preserving actual values', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'native-runtime-safe-'));
  const configPath = path.join(root, 'config.json');
  const previous = process.env.NATIVE_EVIDENCE_CONFIG;
  try {
    await fs.writeFile(configPath, JSON.stringify({runDirectory:root,identity:{},executionMode:'BACKGROUND',recordingPresentation:'ASSERTION_CLIPS'}));
    process.env.NATIVE_EVIDENCE_CONFIG = configPath;
    const runtime = await import('../server/native-dsh/evidence-runtime.mjs?log-safety-test');
    if (previous === undefined) delete process.env.NATIVE_EVIDENCE_CONFIG; else process.env.NATIVE_EVIDENCE_CONFIG = previous;
    let before, after;
    const api = {use(){},beforeEach: fn => {before=fn;}, afterEach: fn => {after=fn;}, info: () => ({errors:[]})};
    const page = {context:()=>({addInitScript:async()=>{}}),evaluate:async()=>{},screenshot:async()=>{}};
    runtime.install(api, {status:'BOUND'});
    await before({page}); await runtime.boundary(1);
    const originalError = Error(`toEqual ${unsafe}`);
    const expect = runtime.wrapExpect(() => ({toEqual:()=>{throw originalError;}}), {soft:false});
    try { expect(false, unsafe).toEqual(0); assert.fail('expected matcher failure'); }
    catch (error) { assert.equal(error, originalError); runtime.failure(error); }
    await runtime.end(); await after();
    const dir = path.join(root,'artifacts','step-evidence');
    const raw = await fs.readFile(path.join(dir,'step-observations.ndjson'),'utf8'); check(raw);
    const observation = JSON.parse(raw), assertion = observation.assertions[0];
    assert.equal(observation.status,'FAILED'); assert.match(observation.raw_error,/toEqual/);
    assert.equal(assertion.actual,false); assert.equal(assertion.assertion_expected,0);
    assert.match(assertion.message,/已隐藏/); assert.match(assertion.raw_error,/toEqual/);
    check(await fs.readFile(path.join(dir,'runtime-metadata.json'),'utf8'));
  } finally {
    if (previous === undefined) delete process.env.NATIVE_EVIDENCE_CONFIG; else process.env.NATIVE_EVIDENCE_CONFIG = previous;
    await fs.rm(root,{recursive:true,force:true});
  }
});
