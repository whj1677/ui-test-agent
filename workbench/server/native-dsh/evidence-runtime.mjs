import fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { types } from 'node:util';
import { structuredAssertion } from '../build/step-observer.mjs';
import { hideActionHighlight, installActionHighlight } from '../build/action-highlight.mjs';
import { startWindowRecording } from '../build/window-recorder.mjs';
import { observeLocatorActual, safeAttributeName, safeAttributeExpected, safeUrlExpected } from './locator-observation.mjs';
import { captureAssertionTarget, recordMarkedTarget, targetCaptureToken } from './assertion-target-capture.mjs';
import { safeFailure } from './log-safety.mjs';
import { ContinuousRecording } from './continuous-recording.mjs';
import {requestManualCheck} from './manual-channel.mjs';
import {MANUAL_WAIT_MS} from './manual-checks.mjs';
import { detectRecordingDisplay, recordingDisplay } from './recording-display.mjs';

const config = process.env.NATIVE_EVIDENCE_CONFIG ? JSON.parse(readFileSync(process.env.NATIVE_EVIDENCE_CONFIG, 'utf8')) : null;
const display=config ? (config.recordingDisplay ? recordingDisplay(config.recordingDisplay) : detectRecordingDisplay()) : null;
const continuous=config && config.recordingPresentation!=='ASSERTION_CLIPS';
const identityKeys = new Set(['run_id','project_id','source_task_id','candidate_sha256','bundle_sha256','candidate_bundle_sha256','executed_external_id','executed_case_id','executed_case_version','executed_content_sha256','source_kind','source_draft_id']);
const identity = Object.fromEntries(Object.entries(config?.identity || {}).filter(([key]) => identityKeys.has(key)));
const directory = config && path.join(config.runDirectory, 'artifacts', 'step-evidence');
const plainMatchers = new Set(['toBe','toEqual','toStrictEqual','toContain','toContainEqual','toHaveLength','toBeTruthy','toBeFalsy','toBeNull','toBeDefined','toBeUndefined','toBeNaN','toBeGreaterThan','toBeGreaterThanOrEqual','toBeLessThan','toBeLessThanOrEqual','toBeCloseTo','toMatch','toMatchObject','toHaveProperty','toBeInstanceOf']);
let testApi, page, recorder, active, mapping, ordinal = 0, installed = false, errors = [], unbound = [], highlight = 'UNAVAILABLE', testCount = 0;
const now = () => new Date().toISOString();
async function safeWrite(name, value, append = false) {
  try { await fs.mkdir(directory, { recursive: true }); await fs[append ? 'appendFile' : 'writeFile'](path.join(directory, name), JSON.stringify(value) + '\n'); }
  catch { errors.push('EVIDENCE_WRITE_FAILED'); }
}
function observeError() { errors.push('EVIDENCE_RUNTIME_ERROR_DETAILS_WITHHELD'); }
function argumentSnapshot(name, key, value) {
  if (key === 'expected' && types.isRegExp(value)) {
    try { return structuredAssertion({ matcherResult: { name, expected: RegExp.prototype.toString.call(value) } }); } catch { return null; }
  }
  // Inspect data descriptors only: collecting evidence must not invoke getters.
  function plain(item, depth = 0, seen = new WeakSet()) {
    if (item === null || typeof item !== 'object') return true;
    if (depth > 3 || types.isProxy(item) || seen.has(item)) return false;
    seen.add(item);
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype) return false;
    const descriptors = Object.getOwnPropertyDescriptors(item);
    return Object.values(descriptors).every(d => Object.hasOwn(d, 'value') && plain(d.value, depth + 1, seen));
  }
  try { return plain(value) ? structuredAssertion({ matcherResult: { name, [key]: value } }) : null; }
  catch { return null; }
}

let currentAccount;
let pageRecording, stepDisplay, recordingError;
async function paintStep(target=page){
  if(continuous && target && stepDisplay)await target.evaluate(value=>window[Symbol.for('workbench.action-highlight.v1')]?.step(value),stepDisplay).catch(()=>{});
}
const highlightedPages = new WeakSet();
export async function setAccountEvidencePage(target, name) {
  page = target; currentAccount = name;
  if (!highlightedPages.has(target)) try {
    await target.context().addInitScript(installActionHighlight);
    await target.evaluate(installActionHighlight);
    highlightedPages.add(target); highlight = 'INSTALLED';
    target.on('domcontentloaded',()=>{void paintStep(target);});
  } catch { highlight = 'UNAVAILABLE'; errors.push('ACTION_HIGHLIGHT_INSTALL_FAILED'); }
  if(pageRecording && pageRecording.page!==target)try{await pageRecording.switchTo(target);}catch{pageRecording.error='CONTINUOUS_RECORDING_SWITCH_FAILED';}
  await paintStep(target);
}

export function install(api, sourceMapping) {
  if (!config || installed || !api) return;
  installed = true; testApi = api; mapping = sourceMapping;
  // Preserve page pixels instead of Playwright's default 800px downscale.
  api.use({video:{mode:'on',size:display.size},
    ...(config.executionMode==='BACKGROUND'?{viewport:display.viewport,deviceScaleFactor:display.deviceScaleFactor}:{})});
  api.beforeEach(async ({ page: currentPage }) => {
    testCount++; active = null; ordinal = 0;
    await setAccountEvidencePage(currentPage, config.accounts?.[0]?.account);
    if(continuous){
      pageRecording=new ContinuousRecording(directory,display.size);
      try{await pageRecording.start(currentPage);}catch{errors.push('CONTINUOUS_RECORDING_START_FAILED');}
    }
    if(config.executionMode !== 'BACKGROUND') try { recorder = await startWindowRecording({ page, directory: path.join(config.runDirectory, 'artifacts', 'window-recording'), identity,
      maximumDurationMs: Math.min(config.timeoutMs + config.manualBudget, 3_600_000), prepared: config.recorderPrepared }); }
    catch (error) {
      errors.push('WINDOW_RECORDING_START_FAILED');
      try { const target = path.join(config.runDirectory, 'artifacts', 'window-recording'); await fs.mkdir(target, { recursive: true });
        await fs.writeFile(path.join(target, 'recording.json'), JSON.stringify(error.recording || { status: 'UNAVAILABLE', identity, reason: 'WINDOW_RECORDING_START_FAILED' })); } catch {}
    }
    await safeWrite('runtime-metadata.json', { schema: 'native-step-runtime-v1', ...identity, mapping, test_count: testCount, errors });
  });
  api.afterEach(async () => {
    await end();
    let recording;
    if(pageRecording){
      try{recording=await pageRecording.stop();if(recording.truncated)errors.push(recording.truncate_reason);}catch{errors.push(pageRecording.error || 'CONTINUOUS_RECORDING_INCOMPLETE');recordingError=pageRecording.failureReason;}
      pageRecording=null;
    }
    try { await recorder?.stop(); } catch { errors.push('WINDOW_RECORDING_STOP_FAILED'); }
    recorder = null;
    await safeWrite('unbound-assertions.json', unbound);
    await safeWrite('runtime-metadata.json', { schema: 'native-step-runtime-v1', ...identity, mapping, test_count: testCount, errors, recording_display:display, recording_error:recordingError, continuous_recording:recording });
  });
}

async function capture(stepId, phase) {
  const started = Date.now(), file_name = `${stepId.toLowerCase()}-${phase}.png`;
  try {
    await fs.mkdir(directory, { recursive: true });
    await pageRecording?.suspend();
    await page.screenshot({ path: path.join(directory, file_name), timeout: 5000, ...(continuous?{}:{style:hideActionHighlight}) });
    return { phase, file_name, captured_at: now(), capture_duration_ms: Date.now() - started };
  } catch { return { phase, file_name: null, captured_at: now(), capture_duration_ms: Date.now() - started, capture_error: 'STEP_SCREENSHOT_UNAVAILABLE' }; }
  finally{pageRecording?.resume();}
}
export async function begin() { /* beforeEach owns recording; original test timeout is unchanged. */ }
async function manualGate(item,phase) {
  const info=testApi.info(), before=Date.now(), originalTimeout=info.timeout;
  // Only human wait time is added to the test budget; normal assertions keep their own timeouts.
  testApi.setTimeout(originalTimeout+MANUAL_WAIT_MS+10000);
  stepDisplay={...stepDisplay,status:phase==='READY'?'等待观察人员准备 · 尚未执行此步':'等待人工确认实物反馈',verdict:'running'};
  await paintStep();
  let check;
  try{check=await requestManualCheck(item.order,phase);}
  catch{check={status:'UNABLE',actual:'人工确认连接中断，未取得判定。'};}
  finally{testApi.setTimeout(originalTimeout+(Date.now()-before));}
  if(phase==='OBSERVE'||check.status!=='READY'){
    item.assertions.push({matcher_name:'manualConfirmation',verification_source:'MANUAL',value_source:'HUMAN_SELF_REPORTED',
      status:check.status==='PASSED'?'PASSED':check.status==='FAILED'?'FAILED':'INCOMPLETE',actual_present:phase==='OBSERVE'&&['PASSED','FAILED'].includes(check.status),
      actual_recorded:phase==='OBSERVE'&&['PASSED','FAILED'].includes(check.status),expected_present:true,
      actual:check.actual,assertion_expected:config.manualPlan.find(s=>s.order===item.order)?.expected,
      confirmed_by:check.actor,confirmed_at:check.finished_at,check_id:check.id,attachments:check.attachments||[],started_at:check.created_at,ended_at:check.finished_at});
  }
  if(!['READY','PASSED'].includes(check.status)){
    item.status=check.status==='FAILED'?'FAILED':'INCOMPLETE';
    item.manual_not_ready=phase==='READY';
    const error=Error(check.status==='FAILED'?'MANUAL_ASSERTION_FAILED':'MANUAL_ASSERTION_NOT_CONFIRMED');error.manualCheck=true;
    throw error;
  }
}
export async function boundary(order) {
  try {
    if (mapping?.status !== 'BOUND' || order !== ordinal + 1 || testCount !== 1) { errors.push('STEP_BOUNDARY_NOT_UNIQUE'); return; }
    await end(); ordinal = order;
    const step_id = `CASE_STEP_${order}`;
    active = { schema: 'workbench/step-observation-v1', ...identity, step_id, order, depth: 0, raw_title: step_id,
      status: 'PASSED', started_at: now(), business_started_at: null, business_ended_at: null, ended_at: null,
      action_highlight: { version: 'passive-dom-v1', style:'operation-verdict', status: highlight }, captures: [], assertions: [], raw_error: null,
      mapping: { ...mapping, boundaries: undefined }, errors_before: testApi.info().errors.length };
    const source=config.caseContent.steps.find(step=>step.order===order);
    stepDisplay={order,total:config.caseContent.steps.length,action:source.action,expected:source.expected,status:'执行中',verdict:'running'};
    await paintStep();
    if(config.manualPlan?.some(step=>step.order===order))await manualGate(active,'READY');
    stepDisplay={...stepDisplay,status:'执行中',verdict:'running'};await paintStep();
    active.captures.push(await capture(step_id, 'before')); active.business_started_at = now();
  } catch (error) { if(error.manualCheck){await end();throw error;} observeError(error); }
}
export function failure(error) {
  try { if (active) { active.status = 'FAILED'; active.raw_error = safeFailure(error); } }
  catch (error) { observeError(error); }
}
export async function end() {
  if (!active) return;
  const item = active; active = null;
  let manualError;
  try {
    if (currentAccount) {
      item.account = currentAccount;
      const required = config.accounts.find(row => row.steps?.includes(item.order));
      if (required && required.account !== currentAccount) errors.push('NATIVE_DSH_ACCOUNT_STEP_MISMATCH');
    }
    item.business_ended_at = now();
    if (testApi.info().errors.length > item.errors_before) item.status = 'FAILED';
    if(item.status==='PASSED' && config.manualPlan?.some(step=>step.order===item.order)){
      try{await manualGate(item,'OBSERVE');}catch(error){manualError=error;}
    }
    if(continuous){
      stepDisplay={...stepDisplay,status:item.status==='FAILED'?(item.lastFailureDisplay || '✕ 本步骤未通过'):item.status==='PASSED'?'✓ 本步骤通过':'人工检查未完成',verdict:item.status==='FAILED'?'failed':item.status==='PASSED'?'passed':'running'};
      await paintStep();await new Promise(resolve=>setTimeout(resolve,400));
    }
    delete item.errors_before;
    item.captures.push(await capture(item.step_id, item.status === 'FAILED' ? 'failure-after' : 'after')); item.ended_at = now();
    await safeWrite('step-observations.ndjson', item, true);
  } catch (error) { observeError(error); }
  if(manualError)throw manualError;
}

// Matcher proxies only observe calls. They preserve synchronous return values,
// async settlement, .not/.soft, thrown error identity, and original call count.
export function wrapExpect(expectFunction, location) {
  return function observedExpect(received, ...messages) {
    const original = expectFunction(received, ...messages);
    const receivedSnapshot = argumentSnapshot('received', 'actual', received);
    function proxy(target, flags = {}) {
      return new Proxy(target, { get(object, property, receiver) {
        const value = Reflect.get(object, property, receiver);
        if (['not','resolves','rejects'].includes(property)) return proxy(value, { ...flags, [property]: true });
        if (typeof value !== 'function' || typeof property !== 'string') return value;
        return function observedMatcher(...args) {
          const owner = active, started_at = now();
          // Attribute matchers take the attribute name first and the expected
          // value second; a name-only check has no explicit expected value.
          const expected = property === 'toHaveAttribute' ? (safeAttributeExpected(args[0],args[1]) ? argumentSnapshot(property, 'expected', args[1]) : null)
            : property === 'toHaveURL' ? (safeUrlExpected(args[0]) ? argumentSnapshot(property, 'expected', args[0]) : null)
            : args.length ? argumentSnapshot(property, 'expected', property === 'toHaveProperty' && args.length > 1 ? args[1] : args[0]) : null;
          const before = testApi?.info().errors.length || 0;
          const expectedText=typeof expected?.expected==='string' && !/password|token|secret|密码|密钥/i.test(expected.expected)
            ? ` · ${property==='toContainText'?(flags.not?'不应包含':'应包含'):property==='toHaveText'?(flags.not?'不应显示':'应显示'):(flags.not?'否定预期':'预期')}「${expected.expected.slice(0,120)}」` : '';
          async function observeOutcome(failed, only = false) {
            if(continuous && owner){
              if(failed)owner.hadFailure=true;
              stepDisplay={...stepDisplay,status:`${failed?'✕':owner.hadFailure?'!':'✓'} 第 ${owner.assertions.length+1} 条断言${failed?'失败':'通过'}${expectedText}${!failed&&owner.hadFailure?'（本步已有失败）':''}`,verdict:owner.hadFailure?'failed':'passed'};
              if(failed)owner.lastFailureDisplay=stepDisplay.status;
              await paintStep();
            }
            const captureToken = failed ? targetCaptureToken(property, flags, owner) : owner && randomUUID();
            const observation = await observeLocatorActual(received, property, args, flags, {failed, only, captureToken});
            if (!captureToken || observation?.reason || active !== owner) return observation;
            try {
              const file_name = owner.step_id.toLowerCase() + '-target-' + captureToken + '.png';
              const clip_file_name = file_name.replace('.png','.webm');
              if(continuous){
                if(observation?.highlighted)await recordMarkedTarget(received,captureToken,null,failed);
                return observation;
              }
              if (!failed) {
                if (!observation?.highlighted) return observation;
                const clip=await recordMarkedTarget(received,captureToken,path.join(directory,clip_file_name),false);
                return clip && active===owner ? {...observation, recorded_clip:{...clip,file_name:clip_file_name,phase:'AFTER_MATCHER'}} : observation;
              }
              const capture = await captureAssertionTarget(received, captureToken, path.join(directory,clip_file_name));
              if (active !== owner) return observation;
              // A wide table row is a valid video target even when it cannot
              // qualify for the separately redacted text-leaf screenshot.
              const clip = !capture?.hasClip && observation?.highlighted
                ? await recordMarkedTarget(received,captureToken,path.join(directory,clip_file_name),true) : null;
              const recorded = clip && active === owner
                ? {...observation,recorded_clip:{...clip,file_name:clip_file_name,phase:'AFTER_MATCHER'}} : observation;
              if (!capture || active !== owner) return recorded;
              await fs.writeFile(path.join(directory, file_name), capture.png);
              const viewport_file_name = capture.viewportPng ? file_name.replace('.png', '-viewport.png') : null;
              if (viewport_file_name) await fs.writeFile(path.join(directory, viewport_file_name), capture.viewportPng);
              return {...recorded, target_capture: {file_name, phase:'AFTER_MATCHER',
                ...(capture.hasClip ? {clip_file_name} : {}),
                ...(viewport_file_name ? {viewport_file_name, viewport_rect:capture.viewport_rect} : {})}};
            } catch { return observation; }
          }
          function record(error, observation) {
            try {
              const softFailure = location.soft && (testApi?.info().errors.length || 0) > before;
              const failed = Boolean(error || softFailure), real = error && structuredAssertion(error);
              const safeMatcherValue = value => property === 'toHaveURL' ? safeUrlExpected(value)
                : property === 'toHaveAttribute' ? (value === null ? safeAttributeName(args[0]) : safeAttributeExpected(args[0], value)) : true;
              const realActual = real?.actual_complete && safeMatcherValue(real.actual);
              const realExpected = real?.expected_complete && safeMatcherValue(real.expected);
              const safeArguments = plainMatchers.has(property) && !flags.resolves && !flags.rejects;
              const argumentActual = safeArguments && receivedSnapshot?.actual_complete;
              const domActual = observation?.value_source === 'PLAYWRIGHT_LOCATOR_OBSERVATION';
              const actualPresent = Boolean(realActual || argumentActual || domActual);
              const expectedPresent = Boolean(realExpected || expected?.expected_complete);
              const value_source = realActual ? 'PLAYWRIGHT_MATCHER_RESULT' : argumentActual ?
                (location.soft ? 'PLAYWRIGHT_SOFT_MATCHER_ARGUMENTS' : 'PLAYWRIGHT_MATCHER_ARGUMENTS') : domActual ? observation.value_source : null;
              const entry = { matcher_name: property, message: messages.length ? '自定义断言说明已隐藏。' : null,
                ...(failed && actualPresent && typeof messages[0]==='string' && /^必需测试数据(?:$|[：:])/.test(messages[0]) ? {failure_category:'MISSING_TEST_DATA'} : {}),
                location, is_not: Boolean(flags.not), is_soft: Boolean(location.soft), started_at, ended_at: now(),
                status: failed ? 'FAILED' : 'PASSED', actual_present: actualPresent, actual_recorded: actualPresent,
                expected_present: expectedPresent, value_source,
                ...(actualPresent ? { actual: realActual ? real.actual : argumentActual ? receivedSnapshot.actual : observation.actual } : {}),
                ...(value_source === 'PLAYWRIGHT_LOCATOR_OBSERVATION' ? observation : {}),
                ...(observation?.target_capture ? {target_capture:observation.target_capture} : {}),
                ...(observation?.recorded_clip ? {recorded_clip:observation.recorded_clip} : {}),
                ...(expectedPresent ? { assertion_expected: realExpected ? real.expected : expected.expected } : {}),
                value_unavailable_reason: actualPresent ? null : observation?.reason || 'MATCHER_DID_NOT_EXPOSE_SAFE_ACTUAL',
                raw_error: error ? safeFailure(error, property) : null };
              (owner?.assertions || unbound).push(entry);
            } catch (error) { observeError(error); }
          }
          try {
            if(continuous && owner){
              stepDisplay={...stepDisplay,status:`检查中 · 第 ${owner.assertions.length+1} 条断言${expectedText}`,verdict:'running'};
              void paintStep();
            }
            const outcome = Reflect.apply(value, object, args);
            if (outcome && typeof outcome.then === 'function') return outcome.then(async result => {
              const failed = Boolean(location.soft && (testApi?.info().errors.length || 0) > before);
              const observation = await observeOutcome(failed); record(null, observation); return result;
            }, async error => {
              const observation = await observeOutcome(true, Boolean(structuredAssertion(error)?.actual_complete));
              record(error, observation); throw error;
            });
            record(); return outcome;
          } catch (error) { record(error); throw error; }
        };
      } });
    }
    return proxy(original);
  };
}
