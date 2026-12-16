const active = new Set(['DOWNLOADING', 'WAITING_IDLE', 'APPLYING']);
const retryStates = new Set(['IDLE', 'FAILED', 'CANCELLED']);
const size = bytes => `${(bytes / 1024 ** 2).toFixed(1)} MB`;

function statusText({state, current_version, downloaded_bytes, total_bytes, busy_reasons, error}) {
  switch (state) {
    case 'CHECKING': return '正在检查更新…';
    case 'UP_TO_DATE': return `当前已是最新版本 ${current_version}。`;
    case 'DOWNLOADING': return downloaded_bytes === total_bytes ? '下载完成，正在校验和解包…'
      : `正在下载 · ${size(downloaded_bytes)} / ${size(total_bytes)}`;
    case 'WAITING_IDLE': return `更新包已就绪，工作台空闲后将自动升级。\n${busy_reasons.join('、')}`;
    case 'APPLYING': return '正在关闭工作台，升级完成后会自动打开新窗口。';
    case 'CANCELLED': return '已取消升级。';
    case 'FAILED': return error || '无法检查更新，请确认内网连接后重试。';
    default: return '';
  }
}

export function setupUpdates({status, api, jsonOptions, isDirty, toast,
  retryMs = 30000, recheckMs = 600000, focusCooldownMs = 60000}) {
  const post = (path, body = {}) => api(path, jsonOptions(body));
  const element = id => document.getElementById(`update-${id}`);
  const check = element('check'), badge = element('badge'), dialog = element('dialog');
  const banner = element('banner');
  const start = element('start'), cancel = element('cancel'), later = element('later');
  const progress = element('progress'), message = element('status');
  const listeners = new AbortController();
  const on = (target, type, callback) => target.addEventListener(type, callback, {signal:listeners.signal});
  const keepDialogError = silent => silent && dialog.open && message.classList.contains('update-error');
  let timer, resultTimer, dismissedBuildNumber, probeRequest, generation = 0, lastCheck = -Infinity;

  function render(silent = false) {
    const {state, latest, total_bytes, downloaded_bytes, can_cancel} = status;
    const available = state === 'AVAILABLE';
    const running = active.has(state);
    const mode = status.mode === 'app-layer'
      ? `轻量增量更新 · ${size(total_bytes)}`
      : `完整安装包 · ${size(total_bytes)}（含运行环境更新）`;
    check.hidden = !status.enabled;
    badge.hidden = !status.enabled || !available;
    check.classList.toggle('has-update', !badge.hidden);
    banner.hidden = badge.hidden || !latest?.build_number || dismissedBuildNumber === latest.build_number || dialog.open;
    if (!banner.hidden) {
      element('banner-title').textContent = `新版本 ${latest.version} 已可更新`;
      element('banner-summary').textContent = mode;
    }
    if (keepDialogError(silent)) return;
    element('details').hidden = !available && !running;
    if (available || running) {
      element('versions').textContent = `${status.current_version} → ${latest.version}`;
      element('mode').textContent = mode;
      element('notes').textContent = latest.notes?.join('\n') || '此版本暂无更新说明。';
    }
    progress.hidden = !running;
    if (running) {
      progress.max = total_bytes;
      progress.value = downloaded_bytes;
      progress.title = `${downloaded_bytes.toLocaleString()} / ${total_bytes.toLocaleString()} 字节`;
    }
    element('title').textContent = available ? '发现新版本' : running ? '升级工作台' : '检查更新';
    message.classList.toggle('update-error', state === 'FAILED');
    message.textContent = statusText(status);
    later.hidden = running;
    later.textContent = available ? '稍后' : '关闭';
    start.hidden = !available;
    cancel.hidden = !can_cancel;
    cancel.disabled = start.disabled = false;
  }

  const canProbe = () => status.enabled && (retryStates.has(status.state) || status.state === 'UP_TO_DATE');
  function scheduleProbe() {
    if (canProbe()) timer = setTimeout(probe, status.state === 'UP_TO_DATE' ? recheckMs : retryMs);
  }

  async function probe() {
    if (!canProbe() || probeRequest === generation) return;
    clearTimeout(timer);
    lastCheck = Date.now();
    const request = probeRequest = ++generation;
    // A background probe can fail while the browser or local service reconnects.
    const next = await post('/api/update/check?silent=1').catch(() => null);
    if (request !== generation) return;
    probeRequest = undefined;
    if (next) {
      status = next;
      render(true);
    }
    if (active.has(status.state) || status.state === 'CHECKING') void refresh('status', true);
    else scheduleProbe();
  }

  async function refresh(action, silent = false) {
    clearTimeout(timer);
    const request = ++generation;
    if (action === 'check') {
      lastCheck = Date.now();
      status = {...status, state: 'CHECKING'};
      render();
    }
    try {
      const next = action === 'status' ? await api('/api/update/status') : await post(`/api/update/${action}`);
      if (request !== generation) return;
      status = next;
    } catch (error) {
      if (request !== generation) return;
      if (action === 'check' || (action === 'start' && error.status)) {
        const reason = action === 'check' ? '无法检查更新，请确认内网连接后重试。' : '未能启动升级，请重新检查更新。';
        status = {...status, state: 'FAILED', error: reason};
      } else {
        if (!keepDialogError(silent)) {
          message.textContent = action === 'cancel' ? '未能确认取消，正在重新读取进度…' : '正在重新连接工作台…';
          later.hidden = false;
        }
        timer = setTimeout(() => refresh('status', silent), 1500);
        return;
      }
    }
    render(silent);
    if (active.has(status.state) || status.state === 'CHECKING') timer = setTimeout(() => refresh('status', silent), 600);
    else scheduleProbe();
  }

  function openDialog() {
    banner.hidden = true;
    dialog.showModal();
  }

  function dismissBuild() {
    dismissedBuildNumber = status.latest?.build_number;
    banner.hidden = true;
  }

  on(check, 'click', () => {
    if (!active.has(status.state) && status.state !== 'CHECKING') void refresh('check');
    openDialog();
  });
  on(badge, 'click', openDialog);
  on(element('banner-details'), 'click', openDialog);
  on(element('banner-later'), 'click', dismissBuild);
  function closeDialog() {
    if (!start.hidden) dismissBuild();
    dialog.close();
    render();
  }
  on(later, 'click', closeDialog);
  on(dialog, 'cancel', event => {
    event.preventDefault();
    if (!later.hidden) closeDialog();
  });
  function startUpdate() {
    if (isDirty()) {
      message.textContent = '请先保存或取消当前编辑，再升级工作台。';
      message.classList.add('update-error');
      return;
    }
    start.disabled = later.hidden = true;
    void refresh('start');
  }
  on(start, 'click', startUpdate);
  on(element('banner-start'), 'click', () => {
    openDialog();
    startUpdate();
  });
  on(cancel, 'click', () => {
    cancel.disabled = true;
    void refresh('cancel');
  });
  on(window, 'online', probe);
  on(document, 'visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck >= focusCooldownMs) void probe();
  });

  async function showResult(attempt = 0) {
    const result = await api('/api/update/result');
    if (listeners.signal.aborted) return;
    if (!result) {
      // The managed window can load before the updater writes its commit result.
      if (attempt < 2) resultTimer = setTimeout(readResult, [1000, 3000][attempt], attempt + 1);
      return;
    }
    const messages = {
      SUCCEEDED: `升级成功，已更新至 ${result.to_version}。`,
      ROLLED_BACK: `升级失败，已自动回滚至 ${result.from_version}。`,
      ROLLBACK_FAILED: '升级失败，自动回滚未完成。请保留现场并联系维护人员。',
      WITHDRAWN: '新版本已撤回，工作台仍保留原版本。',
    };
    toast(messages[result.status] || '升级失败，请重新检查更新。', result.status === 'SUCCEEDED' ? '' : 'error');
    await post('/api/update/result/ack', {transaction_id: result.transaction_id});
  }
  function readResult(attempt) {
    void showResult(attempt).catch(error => console.warn('Update result unavailable', error));
  }
  function cleanup() {
    listeners.abort();
    ++generation;
    clearTimeout(timer);
    clearTimeout(resultTimer);
  }
  on(window, 'pagehide', event => { if (!event.persisted) cleanup(); });

  render();
  if (!status.enabled) return cleanup;
  if (active.has(status.state) || status.state === 'CHECKING') {
    if (active.has(status.state)) openDialog();
    void refresh('status');
  } else if (status.state === 'IDLE') {
    void probe();
  } else {
    scheduleProbe();
  }
  readResult();
  return cleanup;
}
