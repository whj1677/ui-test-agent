import { describeError, errorCode } from './error-messages.js';
import { requirementsApi, workspaceDraftPath } from './requirements-api.js';
import { localDocumentErrorMessage } from './local-document.js';

const projects = new Map();
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const object = value => value != null && typeof value === 'object' && !Array.isArray(value);
const fields = changes => Object.entries(changes).flatMap(([group, value]) =>
  group === 'assistant' || group === 'legacy' ? Object.entries(value).map(([key, v]) => [group + '.' + key, v]) : [[group, value]]);
const read = (workspace, path) => path.split('.').reduce((v, key) => v[key], workspace);
function put(target, path, value) {
  const [group, field] = path.split('.');
  if (field) (target[group] ??= {})[field] = value;
  else target[group] = value;
}

// A field can itself contain independent case edits or upload metadata.
function merge(base, local, remote) {
  if (equal(local, remote) || equal(base, remote)) return { value: local };
  if (equal(base, local)) return { value: remote };
  if ([base, local, remote].every(object)) {
    const value = {};
    let conflict = false;
    for (const key of new Set([...Object.keys(base), ...Object.keys(local), ...Object.keys(remote)])) {
      const part = merge(base[key], local[key], remote[key]);
      if (part.value !== undefined) value[key] = part.value;
      conflict ||= Boolean(part.conflict);
    }
    return { value, conflict };
  }
  return { value: local, conflict: true };
}

export function getProjectWorkspaceSync(projectId, deps) {
  if (!projects.has(projectId)) projects.set(projectId, createWorkspaceSync(projectId, deps));
  return projects.get(projectId);
}

export function createWorkspaceSync(projectId, { api = requirementsApi, storage = globalThis.window?.localStorage,
  session = globalThis.window?.sessionStorage, fetcher = globalThis.fetch } = {}) {
  const projectPrefix = 'workspace-outbox:' + encodeURIComponent(projectId) + ':';
  const tabKey = projectPrefix + 'writer';
  const previousPrefix = projectPrefix + session?.getItem(tabKey) + ':';
  const writer = crypto.randomUUID();
  session?.setItem(tabKey, writer);
  const prefix = projectPrefix + writer + ':';
  const pending = new Map(), listeners = new Set(), inherited = new Map();
  let base, projection, readonly = false, notice = '', error = '', timer, saving = false;
  let tail = Promise.resolve(), storageKey, keepalive, recovered = false;
  const serial = operation => {
    const result = tail.then(operation);
    tail = result.catch(() => {});
    return result;
  };
  const notify = reason => { for (const listener of listeners) listener(reason); };
  const report = err => { error = describeError(err); notify('status'); };
  function persist() {
    if (!storage) return;
    const key = prefix + base.epoch + ':' + base.revision;
    try {
      if (pending.size) storage.setItem(key, JSON.stringify([...pending]));
      if (storageKey && (!pending.size || storageKey !== key)) storage.removeItem(storageKey);
      storageKey = pending.size ? key : null;
    } catch (err) { notice = '本地草稿暂存失败：' + describeError(err); }
  }
  function accept(view) {
    const latest = view.workspace;
    if (!recovered && storage) {
      recovered = true;
      const keys = Object.keys(storage).filter(key => key.startsWith(projectPrefix));
      for (const key of keys.sort((a, b) => Number(b.startsWith(previousPrefix)) - Number(a.startsWith(previousPrefix)))) {
        const [, epoch] = key.slice(projectPrefix.length).split(':');
        if (Number(epoch) !== latest.epoch) {
          storage.removeItem(key); notice = '工作台已重置，已加载最新工作台。'; continue;
        }
        const raw = storage.getItem(key);
        let edits;
        try { edits = JSON.parse(raw); }
        catch { notice = '本地暂存内容无法读取'; continue; }
        if (!Array.isArray(edits) || !edits.every(row => {
          if (!Array.isArray(row) || row.length !== 2 || !object(row[1])) return false;
          const [path, edit] = row;
          if (path === 'selected_source_ids') return Array.isArray(edit.base) && Array.isArray(edit.value);
          const match = /^(assistant|legacy)\.(\w+)$/.exec(path);
          return match && Object.hasOwn(latest[match[1]], match[2]) && Object.hasOwn(edit, 'base') && Object.hasOwn(edit, 'value');
        })) { notice = '本地暂存内容无法读取'; continue; }
        const adopted = edits.filter(([path]) => !pending.has(path));
        for (const [path, edit] of adopted) pending.set(path, edit);
        if (adopted.length === edits.length) inherited.set(key, { raw, edits });
      }
    }
    const reset = base && base.epoch !== latest.epoch;
    if (reset) { pending.clear(); notice = '工作台已重置，已加载最新工作台。'; }
    base = latest;
    projection = view;
    for (const [path, edit] of pending) {
      const remote = read(base, path);
      if (equal(edit.value, remote)) { pending.delete(path); continue; }
      if (equal(edit.base, remote)) continue;
      if (path === 'selected_source_ids') {
        const removed = edit.base.filter(id => !edit.value.includes(id));
        edit.value = [...new Set([...remote.filter(id => !removed.includes(id)), ...edit.value.filter(id => !edit.base.includes(id))])];
      } else {
        const result = merge(edit.base, edit.value, remote);
        edit.value = result.value;
        edit.conflict = edit.conflict || result.conflict;
      }
      edit.base = remote;
      if (equal(edit.value, remote)) pending.delete(path);
    }
    persist(); retireInherited();
    notify(reset ? 'reset' : 'workspace');
  }
  function retireInherited() {
    for (const [key, { raw, edits }] of inherited) {
      if (storage.getItem(key) !== raw) inherited.delete(key);
      else if (edits.every(([path]) => !pending.has(path))) {
        storage.removeItem(key); inherited.delete(key);
      }
    }
  }
  function payload(entries) {
    const changes = {};
    for (const [path, edit] of entries) put(changes, path, edit.value);
    return { epoch: base.epoch, expected_revision: base.revision, changes };
  }
  async function drain() {
    clearTimeout(timer);
    if (readonly) return;
    if (keepalive) {
      await keepalive;
      keepalive = null;
      accept(await api.getWorkspace(projectId));
    }
    while (pending.size) {
      const entries = structuredClone([...pending].filter(([, edit]) => !edit.conflict));
      if (!entries.length) break;
      saving = true;
      try {
        const result = await api.patchWorkspaceDraft(projectId, payload(entries));
        Object.assign(base, result);
        for (const [path, sent] of entries) {
          put(base, path, sent.value);
          const edit = pending.get(path);
          if (equal(edit.value, sent.value)) pending.delete(path);
          else edit.base = sent.value;
        }
        error = ''; persist(); retireInherited();
      } catch (err) {
        if (!['WORKSPACE_EPOCH_CONFLICT', 'WORKSPACE_REVISION_CONFLICT'].includes(err.code)) { report(err); throw err; }
        accept(await api.getWorkspace(projectId));
      } finally { saving = false; notify('status'); }
    }
  }
  function change(changes, immediate = false) {
    if (readonly) return;
    for (const [path, value] of fields(changes)) {
      const edit = pending.get(path);
      if (equal(edit ? edit.value : read(base, path), value)) continue;
      pending.set(path, { base: edit ? edit.base : read(base, path), value: structuredClone(value), conflict: edit?.conflict });
    }
    if (!pending.size) return;
    error = ''; persist(); notify('status'); clearTimeout(timer);
    const save = () => sync.flush().catch(report);
    if (immediate) void save(); else timer = setTimeout(save, 300);
  }
  async function open() {
    let view = await api.getWorkspace(projectId);
    readonly = false;
    if (!view.initialized) {
      try { view = await api.openWorkspace(projectId); }
      catch (err) {
        if (!(err.status === 503 || (err.status === 409 && err.code === 'NATIVE_DSH_BUSY'))) throw err;
        readonly = true;
      }
    }
    accept(view);
    if (readonly) return;
    const key = 'case-assistant-draft:' + projectId + ':' + (base.conversation_id || 'new');
    const old = session?.getItem(key);
    if (old) {
      let draft;
      try { draft = JSON.parse(old); } catch { notice = '旧草稿无法读取'; }
      const ws = sync.workspace;
      if (draft && ws.epoch === 1) {
        const assistant = {};
        if (!ws.assistant.input_text && draft.text) assistant.input_text = draft.text;
        if (!ws.assistant.pending_send && draft.request) assistant.pending_send = draft.request;
        change({ assistant, ...(!ws.selected_source_ids.length && draft.sourceIds?.length ? { selected_source_ids: draft.sourceIds } : {}) });
      }
    }
    try { await drain(); }
    catch (err) { report(err); return; }
    if (old) session.removeItem(key);
    if (session?.getItem('case-assistant-active:' + projectId) === base.conversation_id) session?.removeItem('case-assistant-active:' + projectId);
  }
  const sync = {
    projectId, api,
    open: () => serial(open),
    refresh: () => serial(async () => { accept(await api.getWorkspace(projectId)); await drain(); }),
    flush: () => serial(drain),
    change,
    async beforeMutation() {
      const epoch = base.epoch;
      await sync.flush();
      if (base.epoch !== epoch) throw Error('工作台已重置，请核对当前内容');
      if (readonly || sync.conflicts.length) throw Error('请先处理工作台只读状态或草稿冲突');
    },
    sendMessage(text, requestId, send) {
      const epoch = base.epoch;
      return serial(async () => {
        await drain();
        if (readonly || sync.conflicts.length || base.epoch !== epoch) throw Error('工作台已更新，请先核对草稿');
        const conversation = await send();
        // Rebase keystrokes made during the POST onto the accepted (empty) input.
        for (const [path, matches, cleared] of [
          ['assistant.input_text', value => value === text, ''],
          ['assistant.pending_send', value => value?.request_id === requestId, null],
        ]) {
          const edit = pending.get(path);
          if (edit && matches(edit.value)) pending.delete(path);
          else if (edit && matches(edit.base)) edit.base = cleared;
          if (matches(read(base, path))) put(base, path, cleared);
        }
        persist();
        try {
          accept(await api.getWorkspace(projectId));
          await drain();
        } catch (err) { report(err); }
        return conversation;
      });
    },
    reset: () => serial(async () => {
      await drain();
      let workspace;
      try { ({ workspace } = await api.resetWorkspace(projectId, { epoch: base.epoch, expected_revision: base.revision, confirm: true })); }
      catch (err) {
        if (['WORKSPACE_EPOCH_CONFLICT','WORKSPACE_REVISION_CONFLICT'].includes(err.code)) accept(await api.getWorkspace(projectId));
        throw err;
      }
      accept({ initialized: true, workspace, reader_owner: null, generation: null, local_read: null });
    }),
    resolve(path, keep) {
      if (keep) pending.get(path).conflict = false; else pending.delete(path);
      persist(); retireInherited(); notify('workspace'); return sync.flush();
    },
    pagehide() {
      if (!base || readonly || saving || keepalive) return;
      const entries = [...pending].filter(([, edit]) => !edit.conflict);
      const body = JSON.stringify(payload(entries));
      if (entries.length && new Blob([body]).size < 60 * 1024) {
        keepalive = fetcher(workspaceDraftPath(projectId), { method: 'PATCH', keepalive: true, headers: { 'content-type': 'application/json' }, body }).catch(report);
      }
    },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    get workspace() {
      const ws = { ...base, assistant: { ...base.assistant }, legacy: { ...base.legacy } };
      for (const [path, edit] of pending) put(ws, path, edit.value);
      return ws;
    },
    get view() { return projection; }, get readonly() { return readonly; }, get notice() { return notice; },
    get conflicts() { return [...pending].filter(([, edit]) => edit.conflict).map(([path]) => path); },
    get status() { return error ? '保存失败：' + error : sync.conflicts.length ? '保存失败 · 待处理冲突' : pending.size || saving ? '保存中' : '已保存'; },
  };
  return sync;
}


const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const activeRead = read => ['WAITING_SELECTION', 'READING', 'CANCELLING', 'STOP_UNCONFIRMED'].includes(read?.phase);
export function localReadBanner({ read, reader_owner: owner }) {
  if (owner === 'OTHER_PROJECT') return '另一项目正在使用本机文档选择器，请完成后再试';
  if (owner === 'CASE_IMPORT') return '用例导入正在读取本机 Excel，请完成后再试';
  if (!read) return '';
  const labels = { WAITING_SELECTION: '正在等待本机选择 Word/Excel，请在桌面或任务栏找到“测试 Agent · 读取本机文档”', READING: '正在读取并校验文档原件',
    STOP_UNCONFIRMED: '正在核实读取窗口是否已关闭',
    CANCELLING: '正在取消并关闭原生选择窗口…', COMPLETED: esc(read.file_name) + ' 已自动加入本项目已选资料',
    CANCELLED: '已取消本次读取', FAILED: '读取失败', INTERRUPTED: '读取已中断' };
  let html = labels[read.phase] || '';
  if (activeRead(read) && read.phase !== 'STOP_UNCONFIRMED' && owner === 'THIS_PROJECT') html += ' <button type="button" class="button small" data-ws-cancel ' + (read.phase === 'CANCELLING' ? 'disabled' : '') + '>取消本次读取</button>';
  if (['FAILED', 'INTERRUPTED'].includes(read.phase)) html += ' · ' + esc(localDocumentErrorMessage(read.error)) + ' <button type="button" class="button small" data-ws-retry>重新选择</button>';
  return html;
}

export const workspacePanel = '<section class="workspace-panel" data-workspace-panel aria-label="当前工作台"></section>';
export function mountWorkspacePanel(sync, root, { onWorkspace, onReset, onRetry, onCompleted, onRead, onFocus, blocker = () => null, taskAction = () => null, historical = false }) {
  const node = root.querySelector('[data-workspace-panel]');
  const project = sync.projectId;
  let state = { read: sync.view.local_read, reader_owner: sync.view.reader_owner };
  let alive = true, timer, polling = false, confirming = false, resetting = false, message = '', waiting, serverBlock;
  function paint() {
    if (!alive || !node) return;
    const block = activeRead(state.read) ? state.read.read_id : blocker() || sync.view.generation?.task_id || serverBlock;
    const action = !historical && !activeRead(state.read) && taskAction();
    if (block || sync.readonly) confirming = false;
    const conflicts = sync.conflicts.map(path => '<div>草稿有更新（' + esc(path) + '） <button type="button" class="button small" data-ws-keep="' + esc(path) + '">保留本页修改</button> <button type="button" class="button small" data-ws-latest="' + esc(path) + '">采用最新服务端版本</button></div>').join('');
    node.innerHTML = '<span role="status">' + esc(sync.readonly ? '当前工作台暂时只读' : sync.status) + '</span> ' + esc(sync.notice) +
      (historical ? '' : conflicts + ' <button type="button" class="button small" data-ws-reset ' + (block || sync.readonly || resetting ? 'disabled' : '') + '>重置当前工作台</button>') +
      (block ? ' <span class="workspace-task-label" title="' + esc(block) + '">进行中的任务：' + esc(block) + '</span>' + (action ? ' <button type="button" class="button small" data-ws-task>' + esc(action.label) + '</button>' : '') : '') +
      (confirming ? '<div class="workspace-reset-confirmation"><p>重置将清除两个视图的当前输入、已选资料和未保存的编辑。已上传资料、历史对话与设计、已转入用例均保留。</p><button type="button" class="button small danger" data-ws-confirm>确认重置</button> <button type="button" class="button small" data-ws-back>保留工作台</button></div>' : '') +
      '<div role="status">' + (historical ? '' : localReadBanner(state)) + '</div><span role="alert">' + esc(message) + '</span>';
  }
  function fail(err) { message = describeError(err); serverBlock = err.blocking_task; paint(); }
  function schedule() {
    clearTimeout(timer);
    if (!alive) return;
    if (activeRead(state.read) || ['OTHER_PROJECT','CASE_IMPORT'].includes(state.reader_owner)) timer = setTimeout(poll, 800);
    else if (blocker() || sync.view.generation || serverBlock) timer = setTimeout(focus, 2000);
  }
  async function update(next, fromWorkspace = false) {
    if (!alive) return;
    if (equal(next, state)) { schedule(); return; }
    const previous = state.read;
    state = next;
    const settle = activeRead(next.read) ? null : waiting;
    if (settle) waiting = null;
    try {
      paint(); onRead?.();
      if (next.read?.phase === 'COMPLETED' && (previous?.phase !== 'COMPLETED' || previous.read_id !== next.read.read_id)) {
        if (!fromWorkspace) await sync.refresh();
        if (alive) await onCompleted?.();
      }
    } catch (err) {
      if (next.read?.phase !== 'COMPLETED') throw err;
      fail(Error('文档已读取，资料列表刷新失败。请刷新页面重试。'));
    } finally {
      settle?.(next.read);
      schedule();
    }
  }
  async function poll() {
    if (polling || !alive) return;
    polling = true;
    try { await update(await sync.api.getCurrentLocalRead(project)); }
    catch (err) { fail(err); schedule(); }
    finally { polling = false; }
  }
  async function start(metadata, bridgeStart) {
    message = '';
    await sync.beforeMutation();
    const payload = { ...metadata, epoch: sync.workspace.epoch, request_id: crypto.randomUUID() };
    try {
      const result = await (bridgeStart ? bridgeStart(payload) : sync.api.startLocalRead(project, payload));
      if (bridgeStart && alive && activeRead(result.read)) {
        const terminal = new Promise(resolve => { waiting = resolve; });
        await update(result);
        return terminal;
      }
      await update(result);
      return result.read;
    } catch (err) {
      if (err.reader_owner || errorCode(err) === 'REQUIREMENT_LOCAL_READER_BUSY') await poll();
      if (err.code === 'WORKSPACE_EPOCH_CONFLICT') await sync.refresh();
      throw err;
    }
  }
  node?.addEventListener?.('click', async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const d = button.dataset;
    try {
      if (d.wsCancel != null && !sync.readonly && state.reader_owner === 'THIS_PROJECT' && activeRead(state.read)) {
        const { epoch, read_id } = state.read;
        state = { ...state, read: { ...state.read, phase: 'CANCELLING' } }; paint();
        await sync.api.cancelLocalRead(project, read_id, { epoch }); await poll();
      } else if (d.wsRetry != null && !sync.readonly) await onRetry();
      else if (d.wsKeep != null || d.wsLatest != null) await sync.resolve(d.wsKeep ?? d.wsLatest, d.wsKeep != null);
      else if (d.wsTask != null) { button.disabled = true; await taskAction()?.run(); }
      else if (d.wsReset != null) confirming = true;
      else if (d.wsBack != null) confirming = false;
      else if (d.wsConfirm != null && !resetting) {
        resetting = true; confirming = false; paint(); await sync.reset();
      }
    } catch (err) { fail(err); }
    finally { resetting = false; paint(); }
  });
  const unsubscribe = sync.subscribe(reason => {
    if (reason === 'reset') onReset?.();
    else if (reason === 'workspace') {
      void update({ read: sync.view.local_read, reader_owner: sync.view.reader_owner }, true).catch(fail);
      onWorkspace?.();
    }
    paint();
  });
  let refreshing = false;
  const focus = async () => {
    if (refreshing || !alive) return;
    refreshing = true;
    serverBlock = null;
    try { await sync.refresh(); if (alive) await onFocus?.(); }
    catch (err) { fail(err); }
    finally { refreshing = false; schedule(); }
  };
  const visible = () => { if (globalThis.document?.visibilityState === 'visible') focus(); };
  globalThis.addEventListener?.('focus', focus);
  globalThis.addEventListener?.('pagehide', sync.pagehide);
  globalThis.document?.addEventListener?.('visibilitychange', visible);
  paint(); schedule();
  return { start, paint, get active() { return activeRead(state.read); },
    dispose() {
      alive = false; clearTimeout(timer); unsubscribe(); waiting?.(null); waiting = null;
      globalThis.removeEventListener?.('focus', focus);
      globalThis.removeEventListener?.('pagehide', sync.pagehide);
      globalThis.document?.removeEventListener?.('visibilitychange', visible);
    },
  };
}

