import fs from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {once} from 'node:events';

export async function ownedProcessPath() {
  const exe = fileURLToPath(new URL('./owned-process.exe', import.meta.url));
  const [binary, manifest] = await Promise.all([fs.readFile(exe), fs.readFile(new URL('./owned-process.build.json', import.meta.url), 'utf8')]);
  const build = JSON.parse(manifest);
  if (build.schema !== 'workbench/owned-process-build-v1' || build.bytes !== binary.length ||
      build.sha256 !== createHash('sha256').update(binary).digest('hex')) throw Error('OWNED_PROCESS_INTEGRITY_INVALID');
  return exe;
}

export function buildOwnedRunArgs({stopEvent, metaPath, parentPid, graceMs}, exe, args = []) {
  return ['run', '--stop-event', stopEvent, '--meta', metaPath,
    ...(parentPid === undefined ? [] : ['--parent-pid', String(parentPid)]),
    ...(graceMs === undefined ? [] : ['--grace-ms', String(graceMs)]), '--', exe, ...args];
}

export async function readOwnedMeta(path) {
  const meta = JSON.parse(await fs.readFile(path, 'utf8'));
  if (meta.schema !== 'workbench/owned-process-meta-v1') throw Error('OWNED_PROCESS_META_INVALID');
  return meta;
}

export async function signalStopEvent(name) {
  const child = spawn(await ownedProcessPath(), ['signal', '--stop-event', name], {windowsHide:true, stdio:'ignore', timeout:1000});
  return (await once(child, 'close'))[0] === 0;
}

// The unique event and metadata path are saved before spawn. The wrapper writes
// its PID and start time atomically before resuming the suspended child.
export async function matchingOwnedMeta(owner) {
  const meta = await readOwnedMeta(owner.meta_path).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!meta || !Number.isInteger(meta.wrapper_pid) || !/^\d+$/.test(meta.wrapper_started_utc_ticks) || meta.stop_event !== owner.stop_event ||
      (owner.wrapper_pid != null && meta.wrapper_pid !== owner.wrapper_pid) ||
      (owner.wrapper_started_utc_ticks != null && meta.wrapper_started_utc_ticks !== owner.wrapper_started_utc_ticks)) return null;
  return meta;
}

export async function waitOwnedMeta(owner, predicate) {
  const deadline = Date.now() + 3000;
  do {
    const meta = await matchingOwnedMeta(owner);
    if (meta && predicate(meta)) return meta;
    await delay(30);
  } while (Date.now() < deadline);
  return null;
}

export async function stopOwnedJob(owner) {
  const meta = await waitOwnedMeta(owner, () => true);
  if (!meta) return false;
  const cleared = value => value?.job_cleared === true && ['EXITED','STOPPED'].includes(value.status);
  if (cleared(meta)) return true;
  if (!await signalStopEvent(owner.stop_event)) return cleared(await matchingOwnedMeta(owner));
  return Boolean(await waitOwnedMeta(owner, cleared));
}

export async function acquireNamedMutex(name, timeoutMs) {
  const args = ['mutex', '--name', name];
  if (timeoutMs !== undefined) args.push('--timeout-ms', String(timeoutMs));
  const child = spawn(await ownedProcessPath(), args, {windowsHide:true, stdio:['pipe','pipe','ignore']});
  const closed = once(child, 'close').then(([code]) => code);
  let reply = '';
  const acquired = new Promise(resolve => child.stdout.on('data', chunk => {
    reply += chunk;
    if (reply === 'ACQUIRED\n') resolve(true);
  }));
  if (!await Promise.race([acquired, closed.then(code => {
    if (code === 3) return false;
    throw Error('OWNED_PROCESS_MUTEX_FAILED');
  })])) return null;
  return {pid:child.pid, async release() {
    child.stdin.end();
    if (await closed !== 0) throw Error('OWNED_PROCESS_MUTEX_FAILED');
  }};
}
