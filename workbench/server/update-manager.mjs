import http from 'node:http';
import https from 'node:https';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const programRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const write = (file, value) => writeFileSync(file, JSON.stringify(value));
const cancellable = ['DOWNLOADING', 'WAITING_IDLE'];
const silentCheckStates = new Set(['IDLE', 'UP_TO_DATE', 'FAILED', 'CANCELLED']);

export function createUpdateProbe({env=process.env, onCommit, onShutdown, pollMs=1000}) {
  const token = env.AGENT_UPDATE_PROBE_TOKEN;
  const pid = Number(env.AGENT_UPDATE_WATCH_PID);
  if (!token || !Number.isInteger(pid) || pid <= 0) throw Error('UPDATE_PROBE_CONTEXT_INVALID');
  let active = true;
  function finish(commit) {
    if (!active) return;
    active = false;
    clearInterval(timer);
    if (commit) onCommit();
    else onShutdown();
  }
  const timer = setInterval(() => {
    try { process.kill(pid, 0); } // Existence check only. No signal is sent.
    catch (error) {
      if (error.code === 'ESRCH') finish(false);
      else if (error.code !== 'EPERM') throw error;
    }
  }, pollMs);
  timer.unref();
  return {get active() {return active;}, accepts:value => value === token, finish};
}

const reasons = {
  preparing:'正在准备任务', active_run_id:'测试正在执行', active_build_task_id:'正在生成或验证脚本',
  active_batch_id:'批量测试正在执行', active_script_operation_id:'正在处理脚本',
  active_demonstration_id:'正在录制演示', backend:'后端任务正在执行',
  active_backend_generation_batch_id:'正在批量生成后端用例',
  'requirements.active':'正在处理需求', 'requirements.starting':'正在准备需求任务',
  'requirements.document_reads':'正在读取需求文档', 'case_import.document_reads':'正在导入用例',
  'workbench_window.starting':'工作台窗口正在打开', 'workbench_window.document_reads':'正在读取本机文档',
  'workbench_window.pending_downloads':'文件正在下载', 'workbench_window.dialog_pending':'文件选择窗口尚未关闭',
  'case_assistant.active_turn_id':'AI 用例助手正在运行', 'case_assistant.starting':'正在启动 AI 用例助手',
  'native_dsh.active_task_id':'原生 DSH 任务正在执行', 'native_dsh.starting':'原生 DSH 正在启动',
  'native_dsh.state_unconfirmed':'原生 DSH 停止状态待确认', STOP_UNCONFIRMED:'任务停止状态待确认',
  service_unavailable:'工作台暂不可用', storage_fault:'工作台存储异常', run_storage_error:'运行记录存储异常',
  'build_diagnostics.storage_status':'构建记录存储异常', 'case_assistant.storage_fault':'助手记录存储异常',
};

function latestRelease(hub) {
  const url = new URL(hub.replace(/\/$/, '') + '/api/apps/ui-test-agent/latest');
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {agent:false, signal:AbortSignal.timeout(10000)}, async response => {
      try {
        if (response.statusCode !== 200) {
          response.resume();
          if (response.statusCode === 404) return resolve(null);
          throw Error('HTTP ' + response.statusCode);
        }
        let body = '';
        response.setEncoding('utf8');
        for await (const chunk of response) body += chunk;
        const release = JSON.parse(body);
        if (release.app_id !== 'ui-test-agent' || !Number.isSafeInteger(release.build_number)) throw Error('版本信息无效');
        resolve(release);
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end();
  });
}

export function createUpdateManager({root=programRoot, env=process.env, serviceRestart, serviceIdentity,
  release, activity, spawnProcess=spawn, pollMs=1000, updaterExe=path.resolve(root,'../updater/WorkbenchUpdater.exe')}) {
  const updates = path.resolve(root,'../updates');
  const config = path.resolve(root,'../updater/install-config.json');
  const installed = env.WORKBENCH_MANAGED_ENTRY === 'native' && existsSync(path.join(root,'portable-manifest.json')) && existsSync(updaterExe);
  const enabled = () => installed && serviceRestart?.isManaged() === true;
  const current = {current_version:release.version, current_build_number:release.build_number ?? 0};
  let state = 'IDLE', latest = null, mode = null, artifact, error = null, busyReasons = [];
  let timer, statusFile, downloading = false, checkGeneration = 0;
  let progress = {downloaded_bytes:0, verified:false};
  function status() {
    if (downloading && existsSync(statusFile)) progress = read(statusFile);
    return {...current, enabled:enabled(), state, latest, mode, downloaded_bytes:progress.downloaded_bytes,
      total_bytes:artifact?.bytes ?? 0, verified:progress.verified, busy_reasons:busyReasons,
      can_cancel:cancellable.includes(state), error};
  }
  function fail(reason) {
    state = 'FAILED';
    error = reason.message;
    busyReasons = [];
  }
  async function check({silent = false} = {}) {
    if (!enabled() || downloading || !(silentCheckStates.has(state) || (!silent && state === 'AVAILABLE'))) return status();
    const requestGen = ++checkGeneration;
    if (!silent) {
      state = 'CHECKING';
      latest = mode = artifact = error = null;
      progress = {downloaded_bytes:0, verified:false};
    }
    try {
      const candidate = await latestRelease(read(config).hub_url);
      if (requestGen !== checkGeneration || (silent && !silentCheckStates.has(state))) return status();
      if (candidate && candidate.build_number > current.current_build_number) {
        const light = release.runtime_hash && candidate.runtime_compat === release.runtime_compat && candidate.runtime_hash === release.runtime_hash;
        const selected = light ? candidate.artifacts?.app_layer : candidate.artifacts?.full_installer;
        if (!selected?.bytes || !selected.url || !selected.sha256) throw Error('缺少升级包信息');
        latest = candidate;
        mode = light ? 'app-layer' : 'full-installer';
        artifact = selected;
        error = null;
        progress = {downloaded_bytes:0, verified:false};
        state = 'AVAILABLE';
      } else if (!silent || state !== 'UP_TO_DATE') {
        if (!silent) latest = candidate;
        state = 'UP_TO_DATE';
        error = null;
      }
    } catch (reason) {
      if (!silent && requestGen === checkGeneration) fail(Error('检查更新失败，' + reason.message));
    }
    return status();
  }
  function handoff() {
    if (state !== 'WAITING_IDLE') return;
    try {
      const snapshot = activity();
      if (snapshot.busy || !snapshot.confirmable || !serviceRestart.available()) {
        busyReasons = [...new Set(snapshot.reasons.map(key => reasons[key] || '工作台状态待确认'))];
        if (!busyReasons.length) busyReasons.push('正在同步或保存工作台数据');
        timer = setTimeout(handoff, pollMs);
        timer.unref();
        return;
      }
      const wait_pids = [Number(env.WORKBENCH_LAUNCHER_PID), Number(env.WORKBENCH_SUPERVISOR_PID), process.pid];
      if (!wait_pids.every(pid => Number.isInteger(pid) && pid > 0)) throw Error('缺少受管启动进程信息');
      const plan = path.join(path.dirname(statusFile), 'apply-plan.json');
      write(plan, {transaction_id:progress.transaction_id, from_version:release.version, to_version:latest.version,
        to_build_number:latest.build_number, mode, staging_dir:progress.staging_dir, wait_pids,
        data_root_sha256:serviceIdentity.data_root_sha256, sqlite_snapshot_path:'', expected_port:4322});
      // Keep the updater's working directory outside program so Windows can rename the tree.
      const child = spawnProcess(updaterExe, ['apply','--config',config,'--plan',plan,'--ui'],
        {cwd:updates, detached:true, stdio:'ignore'});
      child.once('error', fail);
      if (!child.pid) return;
      child.unref();
      state = 'APPLYING';
      busyReasons = [];
      // No await from the idle check through closing write admission.
      serviceRestart.request(serviceIdentity.service_instance_id, {mode:'apply-update'}).then(result => {
        result.beginDrain?.();
        if (result.error) fail(Error(result.error));
      }, fail);
    } catch (reason) { fail(reason); }
  }
  function start() {
    if (!enabled() || state !== 'AVAILABLE') return status();
    try {
      const transaction_id = randomUUID();
      const dir = path.join(updates, 'plans', transaction_id);
      mkdirSync(dir, {recursive:true});
      const plan = path.join(dir, 'download-plan.json');
      statusFile = path.join(dir, 'status.json');
      write(plan, {transaction_id, version:latest.version, build_number:latest.build_number, mode,
        artifact_url:artifact.url, bytes:artifact.bytes, sha256:artifact.sha256,
        runtime_compat:latest.runtime_compat, runtime_hash:latest.runtime_hash});
      const child = spawnProcess(updaterExe, ['download','--config',config,'--plan',plan,'--status-file',statusFile],
        {cwd:updates, windowsHide:true, stdio:'ignore'});
      state = 'DOWNLOADING';
      downloading = true;
      child.once('error', reason => { downloading = false; fail(reason); });
      // STAGED can precede release of the updater's per-app mutex. Wait for exit.
      child.once('exit', code => {
        downloading = false;
        if (state === 'CANCELLED') return;
        try {
          progress = read(statusFile);
          if (code !== 0 || progress.state !== 'STAGED' || !progress.verified || progress.transaction_id !== transaction_id)
            throw Error(progress.error || '下载或校验失败');
          state = 'WAITING_IDLE';
          handoff();
        } catch (reason) { fail(reason); }
      });
    } catch (reason) { fail(reason); }
    return status();
  }
  function cancel() {
    if (enabled() && cancellable.includes(state)) {
      writeFileSync(statusFile + '.cancel', '');
      clearTimeout(timer);
      state = 'CANCELLED';
      busyReasons = [];
    }
    return status();
  }
  const last = path.join(updates, 'last-result.json');
  const ack = path.join(updates, 'result-ack.json');
  function result() {
    if (!enabled() || !existsSync(last)) return null;
    const value = read(last);
    return existsSync(ack) && read(ack).transaction_id === value.transaction_id ? null : value;
  }
  function acknowledge(transaction_id) {
    if (!transaction_id || result()?.transaction_id !== transaction_id) return false;
    write(ack, {transaction_id});
    return true;
  }
  return {enabled, status, check, start, cancel, result, acknowledge};
}
