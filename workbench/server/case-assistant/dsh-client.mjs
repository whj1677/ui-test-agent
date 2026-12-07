import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import {diagnostics} from '../diagnostics.mjs';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { runHarnessEventProcess, assessHarnessRun } from '../../../harness-probe/src/harness-runner.mjs';
import { runOwnedProcess } from '../../../harness-probe/src/process-control.mjs';
import { harnessNetworkEnvironment } from '../../../harness-probe/src/provider-environment.mjs';
import { assertControlledNativeCaseAssistantConfig } from '../skills/config-isolation.mjs';
import { CaseAssistantMcpSession, startCaseAssistantMcp } from './mcp-session.mjs';
import { freezeCaseDesignSkill, caseAssistantPatch, caseAssistantPrompt, CASE_ASSISTANT_DISABLED_PLUGINS } from './prompt.mjs';
import { isToolJsonFailure, JSON_RECOVERY_LIMIT } from './json-recovery.mjs';

const validId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/.test(value);
const safeError = error => /^CASE_ASSISTANT_[A-Z_]+$/.test(error?.message || '') ? error.message : 'CASE_ASSISTANT_GENERATION_FAILED';
const safeTermination = value => ['timeout', 'tool_limit', 'cancelled', 'observer_error'].includes(value) ? value : null;
function childEnvironment(extra) {
  const keys = ['SystemRoot', 'WINDIR', 'COMSPEC', 'PATHEXT', 'PATH', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA',
    'USERPROFILE', 'HOME', 'LANG', 'NODE_EXTRA_CA_CERTS'];
  const environment = Object.fromEntries(keys.filter(key => process.env[key]).map(key => [key, process.env[key]]));
  return { ...environment, ...harnessNetworkEnvironment(), NO_COLOR: '1', ...extra };
}
const defaultProbe = ({ command, args, ...options }) => runOwnedProcess(command, args, options);

async function removeDirectoryForce(dir) {
  async function clearReadOnly(directory) {
    await fs.chmod(directory, 0o777);
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await clearReadOnly(entryPath);
      else if (entry.isFile()) await fs.chmod(entryPath, 0o666);
    }
  }
  if (process.platform === 'win32') await clearReadOnly(dir);
  await fs.rm(dir, { recursive: true, force: true });
}

const providerCodes = new Set(['AUTH', 'AUTHENTICATION', 'PERMISSION', 'QUOTA', 'RATE_LIMIT', 'CONTEXT_WINDOW_EXCEEDED',
  'INVALID_REQUEST', 'MISSING_CREDENTIAL', 'TRANSPORT', 'TIMEOUT', 'SERVER', 'SERVER_ERROR', 'EMPTY_RESPONSE',
  'MALFORMED_RESPONSE', 'ABORTED']);
function providerErrorCode(ending) {
  const code = ending?.reason?.error?.code;
  return typeof code === 'string' && (providerCodes.has(code) || /^HTTP_[45]\d{2}$/.test(code)) ? code : null;
}

function processEvidence(result, spawnErrorCode) {
  const process = result?.processResult || {};
  const events = Array.isArray(result?.events) ? result.events : [];
  const ending = [...events].reverse().find(event => event?.type === 'status' && event.phase === 'turn_end');
  const jsonRetries = events.filter(event => event?.type === 'status' && event.phase === 'case_assistant_json_retry' &&
    Number.isInteger(event.retry) && event.retry > 0 && event.retry <= JSON_RECOVERY_LIMIT && event.max_retries === JSON_RECOVERY_LIMIT);
  return { exit_code: Number.isInteger(process.exitCode) ? process.exitCode : null,
    termination: safeTermination(process.termination), output_complete: process.outputComplete === true,
    close_observed: process.closeObserved === true, final_seen: events.some(event => event?.type === 'final'),
    turn_end_reason: ['completed', 'aborted', 'error', 'cancelled'].includes(ending?.reason?.kind) ? ending.reason.kind : null,
    provider_error: providerErrorCode(ending), spawn_error_code: spawnErrorCode,
    startup_error_seen: !ending && events.some(event => event?.type === 'error'),
    tool_json_invalid: isToolJsonFailure(ending?.reason?.error),
    json_recovery_attempts: jsonRetries.map(event => ({ retry: event.retry, max_retries: event.max_retries })),
    tool_call_events: events.filter(event => event?.type === 'tool_call').length };
}

export function createCaseAssistantClient({ config = {}, root, runHarness = runHarnessEventProcess, probeConfig = defaultProbe } = {}) {
  const directoryRoot = root ? path.resolve(root) : null;
  let verifiedProbeKey;
  const configured = () => Boolean(directoryRoot && config.enabled !== false && config.provider === 'deepseek-official' && config.model === 'deepseek-flash' &&
    typeof config.credentialProvider === 'function' && typeof config.binary === 'string' && existsSync(config.binary) && typeof config.homeRoot === 'string');
  return {
    get available() { return configured(); },
    async generate({ taskId, projectId, turnId, messages, sources, previous = null, codegateContext = null, signal, onProgress = async () => {} }) {
      void diagnostics.record('case-assistant','generation.started',{task_id:taskId,project_id:projectId,turn_id:turnId,model:config.model,provider:config.provider,source_count:Array.isArray(sources)?sources.length:null});
      if (!configured()) throw new Error('CASE_ASSISTANT_DSH_UNAVAILABLE');
      if (![taskId, projectId, turnId].every(validId)) throw new Error('CASE_ASSISTANT_ID_INVALID');
      if (!Array.isArray(sources) || sources.length > 20 || !Array.isArray(messages) || messages.length > 200) throw new Error('CASE_ASSISTANT_INPUT_LIMIT_EXCEEDED');
      const startedAt = Date.now();
      const started = new Date(startedAt).toISOString();
      const timeoutMs = Number.isInteger(config.timeoutMs) && config.timeoutMs > 0 && config.timeoutMs <= 600000 ? config.timeoutMs : 360000;
      const controller = new AbortController();
      let timedOut = false;
      const forwardAbort = () => controller.abort('cancelled');
      if (signal?.aborted) forwardAbort(); else signal?.addEventListener('abort', forwardAbort, { once: true });
      const timer = setTimeout(() => { timedOut = true; controller.abort('timeout'); }, timeoutMs);
      const check = () => {
        if (controller.signal.aborted) throw new Error(timedOut ? 'CASE_ASSISTANT_TIMED_OUT' : 'CASE_ASSISTANT_CANCELLED');
      };
      const remainingMs = () => Math.max(1, timeoutMs - (Date.now() - startedAt));
      const reportProgress = async event => { check(); await onProgress({ ...event, elapsed_ms: Date.now() - startedAt }); check(); };
      let endpoint, session, skill, execution;
      const turnHome = path.join(path.resolve(config.homeRoot), turnId);
      let homeCreated = false, phase = 'probe', spawnErrorCode = null;
      const captureProcessError = event => {
        if (['process_error', 'stdin_error'].includes(event.type) &&
            ['ENOENT', 'EACCES', 'EPERM', 'ENAMETOOLONG', 'EPIPE', 'ENOMEM', 'EMFILE'].includes(event.code)) spawnErrorCode = event.code;
      };
      const evidence = () => ({ provider: config.provider, model: config.model, engine: 'dsh-native',
        native_dsh_version: config.nativeVersion || null, phase,
        started_at: started, finished_at: new Date().toISOString(), elapsed_ms: Date.now() - startedAt,
        skill: skill ? { name: skill.name, sha256: skill.sha256 } : null,
        process: processEvidence(execution, spawnErrorCode), ...(session?.evidence() || {}),
        limits: { tool_calls: 80, wall_ms: timeoutMs, source_files: 20, images: 20, json_retries: JSON_RECOVERY_LIMIT },
        executes_tests: false, auto_imports: false });
      try {
        check();
        await reportProgress({ stage: 'STARTING' });
        try { skill = await freezeCaseDesignSkill(); }
        catch { throw new Error('CASE_ASSISTANT_SKILL_UNAVAILABLE'); }
        const credentials = await config.credentialProvider();
        check();
        if (!credentials?.apiKey) throw new Error('CASE_ASSISTANT_CREDENTIALS_UNAVAILABLE');
        const directory = path.join(directoryRoot, projectId, taskId, turnId, 'runtime');
        await fs.mkdir(turnHome, { recursive: true });
        homeCreated = true;
        await fs.mkdir(directory, { recursive: true });
        const patchPath = path.join(directory, 'case-assistant.cordis.yml');
        const patch = caseAssistantPatch();
        await fs.writeFile(patchPath, patch, 'utf8');
        await fs.writeFile(path.join(directory, 'SKILL.snapshot.md'), skill.text, 'utf8');
        check();
        const args = [config.binary, '--profile', 'headless', '--patch', patchPath];
        const key = createHash('sha256').update(config.binary).update(await fs.readFile(config.binary)).update(patch).digest('hex');
        if (key !== verifiedProbeKey) {
          const probe = await probeConfig({ command: process.execPath, args: [...args, '--dump-config'],
            cwd: directory, env: childEnvironment({ DSH_HOME: turnHome }), signal: controller.signal, timeoutMs: Math.min(30000, remainingMs()), onLifecycle: captureProcessError });
          execution = { processResult: probe };
          check();
          if (probe.exitCode !== 0 || probe.termination || probe.observerError) throw new Error('CASE_ASSISTANT_DSH_CONFIG_INVALID');
          assertControlledNativeCaseAssistantConfig(probe.stdout, { guard: 'workbench-case-assistant-guard',
            guardUrl: new URL('./mcp-session.mjs', import.meta.url).href, mcp: 'workbench-case-assistant-mcp',
            disabledPlugins: CASE_ASSISTANT_DISABLED_PLUGINS, errorCode: 'CASE_ASSISTANT_DSH_CONFIG_INVALID' });
          verifiedProbeKey = key;
        }
        phase = 'run';
        execution = undefined;
        session = new CaseAssistantMcpSession({ projectId, messages, sources, previous, codegateContext, signal: controller.signal, onProgress: reportProgress });
        endpoint = await startCaseAssistantMcp(session);
        await reportProgress({ stage: 'THINKING' });
        execution = await runHarness({ command: process.execPath,
          args: [...args, '--json', '-'], stdin: caseAssistantPrompt(skill),
          cwd: directory, env: childEnvironment({ DSH_HOME: turnHome, WORKBENCH_CASE_ASSISTANT_ENDPOINT: endpoint.url,
            DEEPSEEK_API_KEY: credentials.apiKey }),
          signal: controller.signal, timeoutMs: remainingMs(), maxToolCalls: 80,
          onLifecycle: async event => {
            captureProcessError(event);
            if (event.type === 'process_spawn') await reportProgress({ stage: 'THINKING' });
            if (event.type === 'harness_event' && event.phase === 'case_assistant_json_retry') await reportProgress({ stage: 'REPAIRING_FORMAT' });
          } });
        check();
        const assessment = assessHarnessRun({ processResult: execution.processResult, events: execution.events,
          candidateExists: Boolean(session.response), browserToolRequired: false });
        if (!assessment.success) {
          const termination = execution.processResult?.termination;
          throw new Error(termination === 'timeout' ? 'CASE_ASSISTANT_TIMED_OUT' : termination === 'tool_limit' ? 'CASE_ASSISTANT_TOOL_LIMIT_EXCEEDED'
            : termination === 'cancelled' ? 'CASE_ASSISTANT_CANCELLED' : processEvidence(execution, spawnErrorCode).tool_json_invalid ? 'CASE_ASSISTANT_TOOL_JSON_INVALID'
              : !assessment.completed ? 'CASE_ASSISTANT_DSH_FAILED' : 'CASE_ASSISTANT_RESPONSE_MISSING');
        }
        void diagnostics.record('case-assistant','generation.finished',{task_id:taskId,project_id:projectId,turn_id:turnId,elapsed_ms:Date.now()-startedAt});
        return { ...structuredClone(session.response), execution: evidence() };
      } catch (error) {
        const code = controller.signal.aborted ? timedOut ? 'CASE_ASSISTANT_TIMED_OUT' : 'CASE_ASSISTANT_CANCELLED' : safeError(error);
        const executionEvidence = evidence();
        await diagnostics.record('case-assistant', 'generation.failed', { task_id: taskId, project_id: projectId,
          turn_id: turnId, phase, error_code: code, process: executionEvidence.process, error }, 'error');
        const failure = new Error(code);
        failure.execution = { ...executionEvidence, error_code: code };
        if (session?.stagedCases.size) failure.stagedCases = structuredClone([...session.stagedCases.values()]);
        throw failure;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener('abort', forwardAbort);
        try { await endpoint?.close(); }
        finally {
          if (homeCreated) {
            try { await removeDirectoryForce(turnHome); }
            catch (error) { await diagnostics.record('case-assistant', 'generation.cleanup_failed', { turn_id: turnId, error }, 'error'); }
          }
        }
      }
    },
  };
}
