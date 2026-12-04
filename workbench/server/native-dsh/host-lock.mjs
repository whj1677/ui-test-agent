import fs from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash,randomUUID} from 'node:crypto';
import {acquireNamedMutex} from '../windows/owned-process.mjs';

const exec = promisify(execFile);
const busy = () => Object.assign(Error('NATIVE_DSH_HOME_BUSY'), {code:'NATIVE_DSH_HOME_BUSY'});
const pid = value => Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff;
const schema = 'workbench/native-host-lock-v2';
const identitySource = 'windows-cim-creation-v1';
const validIdentity = (value, processId) => value?.source === identitySource && value.pid === processId &&
  typeof value.created_at === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z$/.test(value.created_at) && Number.isFinite(Date.parse(value.created_at));
export function processIsDead(value) {
  if (!pid(value)) return false;
  try { process.kill(value, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; } // Access denied is not proof of death.
}

// Preserve CIM's seven fractional digits; never compare a rounded JS timestamp
// to a stored process generation. Only legacy upper bounds use milliseconds.
export async function readProcessIdentity(value, {run=exec, platform=process.platform, systemRoot=process.env.SystemRoot}={}) {
  if (!pid(value) || platform !== 'win32' || !systemRoot) return null;
  const script = "$ErrorActionPreference='Stop'; $p=Get-CimInstance Win32_Process -Filter ('ProcessId = '+$env:WORKBENCH_LOCK_PID); if($null -eq $p -or $null -eq $p.CreationDate){'null';exit}; @{pid=[int64]$p.ProcessId;created_at=$p.CreationDate.ToUniversalTime().ToString(\"yyyy-MM-dd'T'HH:mm:ss.fffffff'Z'\",[Globalization.CultureInfo]::InvariantCulture)} | ConvertTo-Json -Compress";
  try {
    const {stdout} = await run(path.join(systemRoot,'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
      {windowsHide:true,timeout:6000,maxBuffer:4096,env:{SystemRoot:systemRoot,WINDIR:systemRoot,WORKBENCH_LOCK_PID:String(value)}});
    const result=JSON.parse(stdout.trim()), identity={source:identitySource,pid:result?.pid,created_at:result?.created_at};
    return validIdentity(identity,value)?identity:null;
  } catch { return null; }
}

// The Web Host is the direct child recorded in the lock. For an identified
// lock, a newer process outside that parent/host pair cannot be that child.
// Still block an explicit match of the bundled CLI, even for a newer process.
export async function noOrphanHost(dshBin, identifiedHost, {run=exec, platform=process.platform, systemRoot=process.env.SystemRoot}={}) {
  if (platform !== 'win32' || !systemRoot) return false;
  const script = String.raw`
    $ErrorActionPreference = 'Stop'
    $binary = $env:WORKBENCH_LOCK_DSH_BIN.Replace('/', '\')
    $hostStart = $null
    if ($env:WORKBENCH_LOCK_HOST_CREATED) {
      $hostStart = [DateTimeOffset]::Parse($env:WORKBENCH_LOCK_HOST_CREATED, [Globalization.CultureInfo]::InvariantCulture).UtcDateTime
    }
    foreach ($node in Get-CimInstance Win32_Process -Filter "Name='node.exe'") {
      if ($node.CommandLine) {
        if ($node.CommandLine.Replace('/', '\').IndexOf($binary, [StringComparison]::OrdinalIgnoreCase) -ge 0) { 'BUSY'; return }
      } elseif (-not $hostStart -or -not $node.CreationDate -or -not $node.ParentProcessId -or
        $node.CreationDate.ToUniversalTime() -le $hostStart -or
        $node.ParentProcessId -eq [long]$env:WORKBENCH_LOCK_PARENT_PID -or
        $node.ParentProcessId -eq [long]$env:WORKBENCH_LOCK_HOST_PID) { 'BUSY'; return }
    }
    'CLEAR'
  `;
  const env = {SystemRoot:systemRoot,WINDIR:systemRoot,WORKBENCH_LOCK_DSH_BIN:dshBin};
  if (identifiedHost) {
    env.WORKBENCH_LOCK_HOST_CREATED = identifiedHost.host_identity.created_at;
    env.WORKBENCH_LOCK_PARENT_PID = String(identifiedHost.parent_pid);
    env.WORKBENCH_LOCK_HOST_PID = String(identifiedHost.host_pid);
  }
  try {
    const {stdout} = await run(path.join(systemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
      ['-NoProfile','-NonInteractive','-EncodedCommand',Buffer.from(script,'utf16le').toString('base64')],
      {windowsHide:true,timeout:6000,maxBuffer:4096,env});
    return stdout.trim() === 'CLEAR';
  } catch { return false; }
}

// .NET UTC ticks retain the complete CIM process generation, including sub-millisecond digits.
function startedTicks(identity) {
  return String((BigInt(Date.parse(identity.created_at)) + 62135596800000n) * 10000n +
    BigInt(identity.created_at.slice(-5,-1)));
}

async function openRecoveryGate(gate, {mutex, isDead, recoveryIdentity}) {
  const create = () => fs.open(gate,'wx',0o600);
  try { return await create(); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const unverified = () => Object.assign(Error('NATIVE_DSH_RECOVERY_LOCK_UNVERIFIED'), {code:'NATIVE_DSH_RECOVERY_LOCK_UNVERIFIED'});
  if (!mutex) throw unverified();
  const info = await fs.lstat(gate);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 4096) throw unverified();
  const contents = await fs.readFile(gate,'utf8');
  let prior;
  try { prior = JSON.parse(contents); }
  catch (error) { if (error instanceof SyntaxError) throw unverified(); throw error; }
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(prior?.owner_token) || !pid(prior.pid) ||
      (typeof prior.started_utc_ticks !== 'string' || !/^[1-9]\d*$/.test(prior.started_utc_ticks)) || !Number.isFinite(Date.parse(prior.created_at))) throw unverified();
  const current = await recoveryIdentity(prior.pid);
  if (validIdentity(current,prior.pid)) {
    if (BigInt(startedTicks(current)) <= BigInt(prior.started_utc_ticks)) throw busy();
  } else if (!await isDead(prior.pid)) throw unverified();
  if (await fs.readFile(gate,'utf8') !== contents) throw unverified();
  await fs.unlink(gate);
  return create();
}

export async function acquireNativeHostLock({home, owner, dshBin, onRecovered=()=>{}},
  {isDead=processIsDead, orphanFree=noOrphanHost, processIdentity=readProcessIdentity,
    recoveryIdentity=processIdentity, acquireMutex=process.platform==='win32'?acquireNamedMutex:null}={}) {
  const lock = path.join(home,'workbench-native-host.lock'), gate=path.join(home,'workbench-native-host.recovery.lock');
  const mutexName = 'WorkbenchDshRecovery-' + createHash('sha256').update((await fs.realpath(home)).toLowerCase()).digest('hex');
  const mutex = await acquireMutex?.(mutexName, 10000);
  if (acquireMutex && !mutex) throw busy();
  let gateHandle;
  try {
    const self = await recoveryIdentity(process.pid);
    const start = validIdentity(self,process.pid) ? startedTicks(self) : null;
    if (mutex && !start) throw Error('NATIVE_DSH_RECOVERY_IDENTITY_UNAVAILABLE');
    gateHandle = await openRecoveryGate(gate,{mutex,isDead,recoveryIdentity});
    await gateHandle.writeFile(JSON.stringify({owner_token:owner,pid:process.pid,
      started_utc_ticks:start,created_at:new Date().toISOString()}));
    const info=await fs.lstat(lock).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
    if(info){
      if(!info.isFile() || info.isSymbolicLink() || info.size>4096)throw busy();
      let prior, bytes;
      try { bytes=await fs.readFile(lock);prior=JSON.parse(bytes); } catch { throw busy(); }
      if(!/^[a-f0-9-]{36}$/.test(prior.owner || '') || !pid(prior.parent_pid) || !Number.isFinite(Date.parse(prior.started_at)) ||
        prior.schema !== undefined && prior.schema !== schema || prior.host_pid != null && !pid(prior.host_pid))throw busy();
      const identified=prior.schema===schema;
      if(!identified && (Object.hasOwn(prior,'parent_identity') || Object.hasOwn(prior,'host_identity')))throw busy();
      for(const kind of ['parent','host'])if(prior[`${kind}_identity`]!=null && !validIdentity(prior[`${kind}_identity`],prior[`${kind}_pid`]))throw busy();
      const identity = async processId => {
        try { const value=await processIdentity(processId);return validIdentity(value,processId)?value:null; }
        catch { return null; }
      };
      const previousExited = async (processId, recorded, legacyUpperBound) => {
        try { if(await isDead(processId)===true)return true; } catch { return false; }
        const current=await identity(processId);
        if(!current)return false;
        if(identified)return Boolean(recorded && current.source===recorded.source && current.created_at!==recorded.created_at);
        // A legacy process that began after its recorded ownership cannot be
        // that owner. A delayed mtime makes this proof more conservative.
        return Date.parse(current.created_at)>legacyUpperBound;
      };
      const ownersExited = async () => await previousExited(prior.parent_pid,prior.parent_identity,Date.parse(prior.started_at)) &&
        (prior.host_pid==null || await previousExited(prior.host_pid,prior.host_identity,info.mtimeMs));
      const identifiedHost = identified && prior.parent_identity && prior.host_identity ? prior : null;
      if(!await ownersExited() || !await orphanFree(dshBin, identifiedHost) || !await ownersExited())throw busy();
      // The recovery gate serializes all new acquisitions; retain the old lock
      // bytes for diagnosis rather than silently removing ownership evidence.
      const current=await fs.lstat(lock);
      if(current.isSymbolicLink() || current.ino!==info.ino || current.size!==info.size || !(await fs.readFile(lock)).equals(bytes))throw busy();
      await fs.rename(lock,path.join(home,`recovered-host-lock-${randomUUID()}.json`));
      onRecovered({type:'runtime_lock_recovered',previous_parent_pid:prior.parent_pid,previous_host_pid:prior.host_pid ?? null});
    }
    const capture = async processId => {
      try { const value=await processIdentity(processId);return validIdentity(value,processId)?value:null; }
      catch { return null; }
    };
    const record={schema,owner,parent_pid:process.pid,parent_identity:recoveryIdentity===processIdentity?self:await capture(process.pid),host_pid:null,host_identity:null,started_at:new Date().toISOString()};
    await fs.writeFile(lock,JSON.stringify(record),{flag:'wx',mode:0o600});
    let operations=Promise.resolve(), released=false;
    const serial = action => {const pending=operations.then(action,action);operations=pending.catch(()=>{});return pending;};
    return {
      setHostPid(hostPid){return serial(async()=>{
        if(released || !pid(hostPid))throw busy();
        const hostIdentity=await capture(hostPid);
        const current=JSON.parse(await fs.readFile(lock));if(current.owner!==owner)throw busy();
        record.host_pid=hostPid;record.host_identity=hostIdentity;
        // Other acquirers reject the live parent even before this update.
        await fs.writeFile(lock,JSON.stringify(record));
      });},
      release(){return serial(async()=>{
        const info=await fs.lstat(lock).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        if(info && !info.isSymbolicLink() && JSON.parse(await fs.readFile(lock)).owner===owner)await fs.unlink(lock);
        released=true;
      });},
    };
  } finally {
    try { if (gateHandle) { await gateHandle.close(); await fs.unlink(gate); } }
    finally { await mutex?.release(); }
  }
}
