import { describeError, errorCode, isErrorCode, renderErrorBox } from './error-messages.js';
import { api } from './api.js';

const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const post = value => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) });
const errors = {
  FRONTEND_HANDOFF_PACKAGE_INVALID: '导出物格式不符合要求，请使用配套的前端模块导出 Skill 重新导出 JSON。',
  FRONTEND_HANDOFF_STORAGE_INVALID: '已保存的交接资料校验失败，请保留原文件并检查工作台记录。',
  FRONTEND_HANDOFF_SERVICE_NOT_READY: '前端交接资料服务尚未加载，请在当前任务结束后重启工作台。',
  FRONTEND_HANDOFF_REVISION_UNAVAILABLE: '当前工作台服务不支持交接资料版本校验，请更新或重启工作台后重新读取；为避免覆盖其他操作，暂不能修改。',
  WORKBENCH_UNREACHABLE: '工作台暂时无法连接，请稍后重试。',
};

export function frontendHandoffsHtml(data) {
  const rows = data.handoffs || [];
  return rows.length ? rows.map(item => `<article class="notice"><h3>${esc(item.module.name)} · ${item.enabled ? '已启用' : '未启用'}</h3>
    <p>源码版本：${esc(item.source_revision || '未提供版本号')} · ${item.page_count} 个页面 · ${item.control_count} 个控件</p>
    <p class="muted">模块匹配：${esc([item.module.name, ...item.module.aliases].join('、'))} · 导入时间：${esc(item.imported_at)}</p>
    <details><summary>待确认信息（${item.unresolved.length} 项）与版本记录</summary>
      ${item.unresolved.length ? `<ul>${item.unresolved.map(issue => `<li>${esc(issue.topic)}：${esc(isErrorCode(issue.reason) ? describeError(issue.reason) : issue.reason)}</li>`).join('')}</ul>` : '<p>导出包未列出待确认项。实际页面仍需在生成时核对。</p>'}
      <p class="muted">导出编号：${esc(item.package_id)}<br>内容摘要：${esc(item.sha256)}</p></details>
    <button class="button" type="button" data-handoff-id="${esc(item.handoff_id)}" data-handoff-enable="${item.enabled ? 'false' : 'true'}">${item.enabled ? '停用交接资料' : '启用此版本'}</button></article>`).join('')
    : '<p class="muted">尚未导入前端技术交接资料。已有用例仍可直接生成脚本。</p>';
}

export async function renderFrontendHandoffs({ projectId, container, isCurrent = () => true }) {
  if (!container) return;
  const base = `/api/case-library/projects/${encodeURIComponent(projectId)}/frontend-handoffs`;
  container.innerHTML = `<div class="panel-body">
    <p>导入前端开发者通过 Skill 导出的 JSON，用于定位页面、控件及等待条件；原测试预期保持不变。</p>
    <p class="muted">同一模块启用新版本后，旧版本及历史脚本会保留。停用仅影响后续生成。</p>
    <form data-handoff-form><div class="field"><span class="handoff-field-label">前端模块导出文件</span><label class="handoff-file-picker"><input type="file" accept=".json,application/json" aria-label="前端模块导出文件" data-handoff-file><span class="handoff-file-button">选择 JSON 文件</span><span class="handoff-file-name" data-handoff-file-label>尚未选择文件</span></label></div>
      <button class="button primary" type="submit" disabled>导入并启用</button></form>
    <div data-handoff-status role="status" aria-live="polite"></div><p data-handoff-unknown role="alert" hidden></p><button class="button" type="button" data-handoff-retry hidden>重新读取交接资料</button> <button class="button" type="button" data-handoff-ack hidden>我已了解风险，允许再次修改</button><div data-handoff-list>正在读取交接资料，最多等待 15 秒…</div></div>`;
  const form = container.querySelector('[data-handoff-form]'), input = container.querySelector('[data-handoff-file]');
  const fileLabel = container.querySelector('[data-handoff-file-label]');
  const submit = form.querySelector('button'), status = container.querySelector('[data-handoff-status]'), list = container.querySelector('[data-handoff-list]'), retry = container.querySelector('[data-handoff-retry]'), unknown = container.querySelector('[data-handoff-unknown]'), acknowledge = container.querySelector('[data-handoff-ack]');
  const guardKey = `frontend-handoff-uncertain:${projectId}`;
  const readGuard = () => { try { return sessionStorage.getItem(guardKey); } catch { return null; } };
  const saveGuard = value => { try { sessionStorage.setItem(guardKey, value); return true; } catch { return false; } };
  const clearGuard = () => { try { sessionStorage.removeItem(guardKey); } catch { /* Current page still protects the request. */ } };
  const restoredGuard = readGuard();
  const unresolved = value => value === 'locked' || value?.startsWith('pending:');
  let busy = false, needsRefresh = true, writeUnknown = Boolean(unresolved(restoredGuard)), refreshMessage = '', writeRevision = null;
  if (unresolved(restoredGuard) || restoredGuard === 'acknowledged') {
    unknown.hidden = false;
    unknown.textContent = unresolved(restoredGuard)
      ? '原请求可能仍在后台完成并改变启用状态；重新读取列表不能证明它已结束。请先读取并核对，再明确确认风险后才能再次修改。'
      : '已确认继续操作；此前请求仍可能在后台完成并改变启用状态，请留意并重新核对列表。';
    acknowledge.hidden = !unresolved(restoredGuard);
  }
  const connected = () => isCurrent() && container.isConnected && container.contains(form);
  const beginWrite = () => {
    const previous = readGuard(), token = `pending:${globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    if (!saveGuard(token)) {
      unknown.hidden = false;
      unknown.textContent = '当前浏览器无法保存写入中提醒；离开或刷新页面后，原请求仍可能完成，请重新核对。';
    }
    return { previous, token };
  };
  const finishKnownWrite = ({ previous, token }) => {
    if (readGuard() !== token) return;
    if (previous === 'acknowledged') saveGuard(previous); else clearGuard();
  };
  const setBusy = value => {
    busy = value; input.disabled = value; submit.disabled = value || needsRefresh || writeUnknown || !input.files?.length;
    retry.disabled = value; acknowledge.disabled = value || needsRefresh;
    for (const button of list.querySelectorAll('button')) button.disabled = value || needsRefresh || writeUnknown;
  };
  const errorText = error => errors[errorCode(error)] || describeError(error);
  const write = async (url, body) => {
    const controller = new AbortController(); let timeout;
    try {
      return await Promise.race([
        api(url, { ...post(body), signal: controller.signal }),
        new Promise((_, reject) => { timeout = setTimeout(() => { controller.abort(); reject(Error('提交等待超时')); }, 30000); }),
      ]);
    } finally { clearTimeout(timeout); }
  };
  const refresh = async () => {
    const controller = new AbortController(); let timeout;
    try {
      const data = await Promise.race([
        api(base, { signal: controller.signal }),
        new Promise((_, reject) => { timeout = setTimeout(() => { controller.abort(); reject(Error('读取超时')); }, 15000); }),
      ]);
      if (!Array.isArray(data?.handoffs)) throw Error('交接资料列表格式无效');
      if (!Number.isSafeInteger(data.write_revision) || data.write_revision < 0) {
        writeRevision = null;
        if (connected()) list.innerHTML = frontendHandoffsHtml(data);
        throw Error('FRONTEND_HANDOFF_REVISION_UNAVAILABLE');
      }
      writeRevision = data.write_revision;
      if (connected()) { list.innerHTML = frontendHandoffsHtml(data); needsRefresh = false; retry.hidden = unknown.hidden; }
    } finally { clearTimeout(timeout); }
  };
  const refreshFailed = (text, error, uncertainWrite = false) => {
    if (!connected()) return;
    needsRefresh = true; retry.hidden = false; refreshMessage = text;
    if (uncertainWrite) {
      writeUnknown = true; acknowledge.hidden = false; unknown.hidden = false;
      unknown.textContent = '原请求可能仍在后台完成并改变启用状态；重新读取列表不能证明它已结束。请先读取并核对，再明确确认风险后才能再次修改。';
      if (!saveGuard('locked')) unknown.textContent += '当前浏览器无法保存此提醒，离开页面前请记录该风险。';
    }
    renderErrorBox(status, error, { message: `${text} 列表暂未刷新，请重新读取并核对后再操作。` });
  };
  const readAfterWrite = async success => {
    try { await refresh(); if (connected()) status.textContent = success; }
    catch (error) { refreshFailed(`${success} ${errorText(error)}`, error); }
  };
  retry.addEventListener('click', async () => {
    if (busy || !connected()) return;
    const prior = refreshMessage, hadFocus = document.activeElement === retry;
    let focusMoved = false, readSucceeded = false;
    const moved = event => {
      if (event.type === 'focusin' && (event.target === document.body || event.target === document.documentElement)) return;
      if (event.type === 'keydown' && event.key !== 'Tab') return;
      focusMoved = true;
    };
    setBusy(true); status.textContent = '正在重新读取交接资料，最多等待 15 秒…';
    if (hadFocus) for (const type of ['focusin', 'pointerdown', 'keydown']) document.addEventListener(type, moved, true);
    try { await refresh(); readSucceeded = true; if (connected()) { status.textContent = prior ? `${prior} 已重新读取，请核对列表。` : '已重新读取交接资料。'; refreshMessage = ''; } }
    catch (error) { refreshFailed(`${prior || '读取交接资料未完成。'} ${errorText(error)}`, error); }
    finally {
      if (hadFocus) for (const type of ['focusin', 'pointerdown', 'keydown']) document.removeEventListener(type, moved, true);
      if (connected()) {
        setBusy(false);
        const active = document.activeElement;
        if (hadFocus && !focusMoved && document.hasFocus() && (!active || active === retry || active === document.body || !active.isConnected)) {
          const first = [...list.querySelectorAll('[data-handoff-id]')].find(node => !node.disabled);
          const target = readSucceeded ? first || (!acknowledge.hidden && !acknowledge.disabled ? acknowledge : null) || (!input.disabled ? input : null) || container.closest('details')?.querySelector('summary') : retry;
          target?.focus();
        }
      }
    }
  });
  acknowledge.addEventListener('click', () => {
    if (busy || needsRefresh || !writeUnknown || !connected()) return;
    writeUnknown = false; acknowledge.hidden = true;
    unknown.textContent = '已确认继续操作；此前请求仍可能在后台完成并改变启用状态，请留意并重新核对列表。';
    if (!saveGuard('acknowledged')) unknown.textContent += '当前浏览器无法保存此提醒，离开页面前请记录该风险。';
    setBusy(false);
  });
  input.addEventListener('change', () => { fileLabel.textContent = input.files?.[0]?.name || '尚未选择文件'; setBusy(busy); if (!needsRefresh) status.textContent = ''; });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || needsRefresh || writeUnknown || !connected()) return;
    const file = input.files?.[0]; if (!file) return;
    setBusy(true); status.textContent = '正在校验并导入交接资料，最多等待 30 秒…';
    try {
      if (!/\.json$/i.test(file.name) || file.size > 256 * 1024) throw Error('请选择不超过 256 KiB 的 JSON 导出文件。');
      let document; try { document = JSON.parse(await file.text()); } catch { throw Error('文件不是有效的 JSON，请重新选择导出文件。'); }
      if (!connected()) return;
      let value;
      const pending = beginWrite();
      try {
        value = await write(base, { package: document, enabled: true, expected_write_revision: writeRevision });
        if (!value || typeof value.handoff_id !== 'string' || typeof value.module?.name !== 'string' || value.enabled !== true) throw Error('IMPORT_RESPONSE_INVALID');
      } catch (error) {
        if (error.status === 422 && errorCode(error) === 'FRONTEND_HANDOFF_PACKAGE_INVALID') { finishKnownWrite(pending); throw error; }
        if (error.status === 409 && errorCode(error) === 'FRONTEND_HANDOFF_REVISION_CONFLICT') {
          finishKnownWrite(pending);
          if (connected()) refreshFailed('交接资料已被其他操作修改，本次导入未保存。请重新读取并核对后再手动导入。', error);
          return;
        }
        if (connected()) refreshFailed('导入结果尚未确认，可能已经保存或仍在处理。', error, true);
        return;
      }
      finishKnownWrite(pending);
      if (!connected()) return;
      input.value = ''; fileLabel.textContent = '尚未选择文件';
      await readAfterWrite(`${value.module.name} 已导入并启用，后续匹配模块的生成将使用此版本。`);
    } catch (error) { if (connected()) renderErrorBox(status, error, { message: errorText(error) }); }
    finally { if (connected()) setBusy(false); }
  });
  list.addEventListener('click', async event => {
    const button = event.target.closest('[data-handoff-id]');
    if (!button || busy || needsRefresh || writeUnknown || !connected()) return;
    const handoffId = button.dataset.handoffId, hadFocus = document.activeElement === button;
    let focusMoved = false;
    const moved = event => {
      if (event.type === 'focusin' && (event.target === document.body || event.target === document.documentElement)) return;
      if (event.type === 'keydown' && event.key !== 'Tab') return;
      focusMoved = true;
    };
    const enabled = button.dataset.handoffEnable === 'true';
    setBusy(true); status.textContent = enabled ? '正在启用此版本，最多等待 30 秒…' : '正在停用交接资料，最多等待 30 秒…';
    if (hadFocus) for (const type of ['focusin', 'pointerdown', 'keydown']) document.addEventListener(type, moved, true);
    try {
      let value;
      const pending = beginWrite();
      try {
        value = await write(`${base}/${encodeURIComponent(button.dataset.handoffId)}/enabled`, { enabled, expected_write_revision: writeRevision });
        if (!value || value.handoff_id !== button.dataset.handoffId || value.enabled !== enabled) throw Error('ENABLE_RESPONSE_INVALID');
      } catch (error) {
        if (error.status === 409 && errorCode(error) === 'FRONTEND_HANDOFF_REVISION_CONFLICT') {
          finishKnownWrite(pending);
          if (connected()) refreshFailed('交接资料已被其他操作修改，本次启停未保存。请重新读取并核对后再手动操作。', error);
          return;
        }
        if (connected()) refreshFailed('启用状态的提交结果尚未确认，可能已经保存或仍在处理。', error, true);
        return;
      }
      finishKnownWrite(pending);
      if (!connected()) return;
      await readAfterWrite(enabled ? '此版本已启用。' : '已停用。交接资料和历史结果已保留。');
    } catch (error) { if (connected()) renderErrorBox(status, error, { message: errorText(error) }); }
    finally {
      if (hadFocus) for (const type of ['focusin', 'pointerdown', 'keydown']) document.removeEventListener(type, moved, true);
      if (connected()) {
        setBusy(false);
        const active = document.activeElement;
        if (hadFocus && !focusMoved && document.hasFocus() && (!active || active === button || active === document.body || !active.isConnected)) {
          const same = [...list.querySelectorAll('[data-handoff-id]')].find(node => node.dataset.handoffId === handoffId && !node.disabled);
          const fallback = !retry.hidden && !retry.disabled ? retry : container.closest('details')?.querySelector('summary') || input;
          (same || fallback)?.focus();
        }
      }
    }
  });
  try { await refresh(); }
  catch (error) { if (connected()) { if (errorCode(error) !== 'FRONTEND_HANDOFF_REVISION_UNAVAILABLE') list.textContent = ''; refreshFailed(`读取交接资料未完成：${errorText(error)}。`, error); } }
  finally { if (connected()) setBusy(false); }
}
