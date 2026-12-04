import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {ownedProcessPath, buildOwnedRunArgs, readOwnedMeta, signalStopEvent, stopOwnedJob, acquireNamedMutex} from '../server/windows/owned-process.mjs';

const windows = {skip:process.platform !== 'win32', timeout:15000};
async function run(t, script, args = [], options = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'owned-process-test-'));
  const metaPath = path.join(dir, '进程 信息.json'), stopEvent = 'Local\\' + randomUUID();
  const child = spawn(await ownedProcessPath(), buildOwnedRunArgs({stopEvent, metaPath, ...options}, process.execPath,
    ['-e', script, ...args]), {windowsHide:true});
  const closed = once(child, 'close').then(([code]) => code);
  t.after(async () => {
    child.kill();
    await closed;
    await fs.rm(dir, {recursive:true, force:true});
  });
  return {child, closed, stopEvent, metaPath, meta:() => readOwnedMeta(metaPath)};
}

test('run transparently forwards binary streams, Windows argv and the root exit code', windows, async t => {
  const args = ['路径 空格', 'a"b', '', 'ends\\', 'a\\"b'];
  const {child, closed, meta} = await run(t, `
    process.stderr.write(JSON.stringify(process.argv.slice(1)));
    process.stdin.on('data', b => process.stdout.write(b));
    process.stdin.on('end', () => {process.exitCode = 37});`, args);
  const output = [], errors = [];
  child.stdout.on('data', b => output.push(b));
  child.stderr.on('data', b => errors.push(b));
  const input = Buffer.from([0,255,34,13,10,0]);
  child.stdin.end(input);
  assert.equal(await closed, 37);
  assert.deepEqual(Buffer.concat(output), input);
  assert.deepEqual(JSON.parse(Buffer.concat(errors)), args);
  const receipt = await meta();
  assert.equal(receipt.status, 'EXITED');
  assert.equal(receipt.child_exit_code, 37);
  assert.equal(receipt.job_cleared, true);
});

const spawnDescendant = `const descendant = require('node:child_process').spawn(process.execPath,
  ['-e','setTimeout(()=>{},60000)'], {stdio:'ignore', windowsHide:true}); descendant.unref();
  process.stdout.write(String(descendant.pid) + '\\n');`;
for (const reason of ['root exit', 'stop event', 'parent exit']) {
  test('run clears the entire job on ' + reason, windows, async t => {
    const parent = reason === 'parent exit' && spawn(process.execPath, ['-e','setTimeout(()=>{},60000)'], {stdio:'ignore',windowsHide:true});
    if (parent) t.after(() => parent.kill());
    const {child, meta, closed, stopEvent} = await run(t, spawnDescendant + "process.stdin.once('data', () => process.exit(9));",
      [], parent ? {parentPid:parent.pid} : {});
    const [data] = await once(child.stdout, 'data');
    const pid = Number(data);
    const initial = await meta();
    assert.equal(initial.wrapper_pid, child.pid);
    assert.equal(initial.stop_event, stopEvent);
    assert.equal(initial.status, 'RUNNING');
    assert.equal(initial.job_cleared, false);
    for (const field of ['child_started_utc_ticks','wrapper_started_utc_ticks']) assert.ok(BigInt(initial[field]) > 0n);
    process.kill(pid, 0);
    if (parent) parent.kill();
    else if (reason === 'stop event') assert.equal(await signalStopEvent(stopEvent), true);
    else child.stdin.end('exit');
    const normal = reason === 'root exit';
    assert.equal(await closed, normal ? 9 : 0);
    const receipt = await meta();
    assert.equal(receipt.status, normal ? 'EXITED' : 'STOPPED');
    if (!normal) assert.equal(receipt.stopped, true);
    assert.equal(receipt.job_cleared, true);
    assert.throws(() => process.kill(pid, 0), {code:'ESRCH'});
    assert.equal(await signalStopEvent(stopEvent), false);
  });
}

test('mutex reports timeout under contention and releases on EOF', windows, async () => {
  const name = randomUUID(), owner = await acquireNamedMutex(name, 0);
  try { assert.equal(await acquireNamedMutex(name, 100), null); }
  finally { await owner.release(); }
  await (await acquireNamedMutex(name, 0)).release();
});

test('mutex acquires an abandoned object that another handle keeps alive', windows, async t => {
  const name = randomUUID(), owner = await acquireNamedMutex(name, 0);
  // Preserve the same kernel object after killing its owner, even before the next WaitOne.
  const observer = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    `$mutex=[Threading.Mutex]::OpenExisting('Local\\${name}'); [Console]::WriteLine('open'); [Console]::In.ReadLine(); $mutex.Dispose()`],
    {windowsHide:true});
  const closed = once(observer, 'close');
  t.after(async () => { observer.stdin.end(); await closed; });
  await once(observer.stdout, 'data');
  process.kill(owner.pid);
  const next = await acquireNamedMutex(name, 3000);
  assert.ok(next);
  await next.release();
});

test('recovery verifies the persisted owner and signals an already running job',windows,async t=>{
  const runInfo=await run(t,spawnDescendant+"setInterval(()=>{},60000);");
  const [output]=await once(runInfo.child.stdout,'data');
  const meta=await runInfo.meta();
  const owner={wrapper_pid:meta.wrapper_pid,wrapper_started_utc_ticks:meta.wrapper_started_utc_ticks,
    stop_event:runInfo.stopEvent,meta_path:runInfo.metaPath};
  assert.equal(await stopOwnedJob(owner),true);
  await runInfo.closed;
  assert.throws(()=>process.kill(Number(output),0),{code:'ESRCH'});
  assert.equal(await stopOwnedJob(owner),true);
});
