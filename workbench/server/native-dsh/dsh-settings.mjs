import fs from 'node:fs/promises';
import path from 'node:path';
import {writeAtomicJson} from '../atomic-json.mjs';

export const DSH_PERMISSION_MODES = Object.freeze(['danger-full-access', 'workspace-write']);

export function validatePermissionMode(mode) {
  if (!DSH_PERMISSION_MODES.includes(mode)) throw Object.assign(Error('DSH_PERMISSION_MODE_INVALID'), {code:'DSH_PERMISSION_MODE_INVALID'});
  return mode;
}

export function createDshSettings(dataRoot) {
  const file = path.join(dataRoot, 'dsh-settings.json');
  async function read() {
    let json;
    try { json = await fs.readFile(file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return 'danger-full-access'; throw error; }
    const data = JSON.parse(json);
    return validatePermissionMode(data && Object.keys(data).length === 1 && data.permission_mode);
  }
  async function save(mode) {
    await writeAtomicJson(file, {permission_mode:validatePermissionMode(mode)});
  }
  async function status(runtimeMode = null) {
    const permission_mode = await read();
    const status = runtimeMode === null ? 'saved_next_run' : runtimeMode === permission_mode ? 'applied' : 'pending_after_task';
    return {permission_mode, runtime_permission_mode:runtimeMode, status, applied:status === 'applied'};
  }
  return {read, save, status};
}
