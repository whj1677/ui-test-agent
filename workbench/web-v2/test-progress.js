import { esc } from './workflow.js';

const TONES = new Set(['running', 'blocked', 'idle', 'done', 'unknown']);
const TONE_LABELS = {
  running: '进行中',
  blocked: '需处理',
  idle: '空闲',
  done: '已结束',
  unknown: '状态未知',
};

let returnFocus = null;
let closeHandler = null;

function dataOf(view) {
  return view && typeof view === 'object' ? view : {};
}

function asText(value, fallback = '') {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || fallback;
}

function toneOf(view) {
  return TONES.has(view.tone) ? view.tone : 'unknown';
}

function countOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function resultLabel(view) {
  const total = countOf(view.total);
  const executed = countOf(view.executed);

  if (executed !== null && total !== null) {
    return `正式结果 ${executed}/${total}`;
  }
  if (executed !== null) {
    return `正式结果 ${executed} 条`;
  }
  if (total !== null) {
    return `${view.scopeLabel} ${total} 条`;
  }
  return view.tone === 'idle' ? '暂无进行中的测试' : '结果计数暂未取得';
}

function liveSummary(view) {
  const headline = asText(view.headline, '状态暂未取得');
  const stage = asText(view.stage, '阶段未提供');
  return `${headline}；阶段：${stage}；${resultLabel(view)}`;
}

function countMarkup(view) {
  const total = countOf(view.total);
  const executed = countOf(view.executed);
  const passed = countOf(view.passed);
  const failed = countOf(view.failed);
  const blocked = countOf(view.blocked);
  let primary = '';

  if (executed !== null && total !== null) {
    primary = `
      <div class="test-progress-dialog__primary-count">
        <strong>${executed}<span>/${total}</span></strong>
        <span>正式结果</span>
      </div>`;
  } else if (executed !== null) {
    primary = `
      <div class="test-progress-dialog__primary-count">
        <strong>${executed}</strong>
        <span>正式结果（总数未知）</span>
      </div>`;
  } else if (total !== null) {
    primary = `
      <div class="test-progress-dialog__primary-count">
        <strong>${total}</strong>
        <span>${esc(view.scopeLabel)}</span>
      </div>`;
  }

  const metrics = [
    ['passed', '通过', passed],
    ['failed', '失败', failed],
    ['blocked', '阻塞', blocked],
  ].filter(([, , value]) => value !== null);

  if (!primary && metrics.length === 0) {
    return `<p class="test-progress-dialog__empty">${view.tone === 'idle' ? '开始测试后显示执行结果。' : '结果计数暂未取得'}</p>`;
  }

  const metricMarkup = metrics.map(([key, label, value]) => `
    <div class="test-progress-dialog__metric test-progress-dialog__metric--${key}">
      <span>${label}</span>
      <strong>${value}</strong>
    </div>`).join('');

  return `
    <div class="test-progress-dialog__count-layout">
      ${primary}
      ${metrics.length ? `<div class="test-progress-dialog__metrics">${metricMarkup}</div>` : ''}
    </div>${total > 0 && executed !== null ? `<progress class="test-progress-meter" aria-label="已有正式结果的用例" max="${total}" value="${executed}"></progress>` : ''}`;
}

export function renderTestProgress(view) {
  const data = dataOf(view);
  const tone = toneOf(data);
  const headline = asText(data.headline, '状态暂未取得');
  const source = asText(data.source);
  const stage = asText(data.stage);
  const activity = asText(data.activity, '最近动作暂未取得');
  const total = countOf(data.total);
  const blocked = countOf(data.blocked);
  const detail = stage ? `阶段：${stage} · ${activity}` : activity;
  const results = total !== null && countOf(data.executed) !== null ? resultLabel(data) : '';
  const counts = [results, blocked > 0 ? `另有 ${blocked} 条阻塞` : ''].filter(Boolean).join(' · ');

  return `
    <button type="button"
      class="test-progress-bar is-${tone}"
      data-open-test-progress
      aria-haspopup="dialog">
      <span class="test-progress-bar__status">
        <span class="test-progress-bar__marker" aria-hidden="true"></span>
        <span class="test-progress-bar__copy">
          <span class="test-progress-bar__eyebrow">
            测试状态${source ? ` · ${esc(source)}` : ''}
          </span>
          <strong class="test-progress-bar__headline">${esc(headline)}</strong>
          <span class="test-progress-bar__detail">${esc(detail)}</span>
        </span>
      </span>
      <span class="test-progress-bar__count">
        <strong>${esc(total === null ? resultLabel(data) : `${data.scopeLabel} ${total} 条`)}</strong>
        ${counts ? `<span>${esc(counts)}</span>` : ''}
      </span>
      <span class="test-progress-bar__action">
        查看测试进度 <span aria-hidden="true">→</span>
      </span>
    </button>`;
}

function dialogMarkup(view) {
  const tone = toneOf(view);
  const headline = asText(view.headline, '状态暂未取得');
  const source = asText(view.source, '来源未提供');
  const stage = asText(view.stage, '阶段未提供');
  const activity = asText(view.activity, '最近动作暂未取得');
  const currentCase = asText(view.currentCase, '未提供');
  const notes = asText(view.notes);
  const started = asText(view.started);
  const ended = asText(view.ended);
  const updated = asText(view.updated);
  const hasTimes = Boolean(started || ended || updated);

  return `
    <div class="test-progress-dialog__shell">
      <header class="test-progress-dialog__header">
        <div class="test-progress-dialog__heading">
          <span class="test-progress-dialog__eyebrow">测试进度</span>
          <h2 id="test-progress-title" data-field="headline">${esc(headline)}</h2>
        </div>
        <button type="button" class="test-progress-dialog__close"
          data-test-progress-close aria-label="关闭测试进度弹窗" title="关闭">
          <span aria-hidden="true">×</span>
        </button>
      </header>
      <div class="test-progress-dialog__body">
        <section class="test-progress-dialog__current" aria-labelledby="test-progress-current-title">
          <div class="test-progress-dialog__section-heading">
            <h3 id="test-progress-current-title">当前进展</h3>
            <span class="test-progress-dialog__tone" data-field="tone-label">${TONE_LABELS[tone]}</span>
          </div>
          <dl class="test-progress-dialog__progress-list">
            <div>
              <dt>阶段</dt>
              <dd data-field="stage">${esc(stage)}</dd>
            </div>
            <div>
              <dt>最近动作</dt>
              <dd id="test-progress-activity" data-field="activity">${esc(activity)}</dd>
            </div>
            <div>
              <dt>当前用例</dt>
              <dd data-field="current-case">${esc(currentCase)}</dd>
            </div>
          </dl>
        </section>

        <section class="test-progress-dialog__counts" aria-labelledby="test-progress-counts-title">
          <div class="test-progress-dialog__section-heading">
            <h3 id="test-progress-counts-title">结果计数</h3>
          </div>
          <div data-field="counts">${countMarkup(view)}</div>
          <p class="test-progress-dialog__count-hint">正式结果不含登记、阻塞及诊断用例。</p>
        </section>

        <button type="button" class="button" data-field="stop" ${view.canStop?'':'hidden'} ${view.stopDisabled?'disabled':''}>停止本次测试</button>
        <p role="alert" data-field="stop-error" ${view.stopError?'':'hidden'}>${esc(view.stopError)}</p>
        <aside class="test-progress-dialog__notes" data-field="notes-wrap" ${notes ? '' : 'hidden'}>
          <h3>附注</h3>
          <p data-field="notes">${esc(notes)}</p>
        </aside>

        <section class="test-progress-dialog__times" aria-labelledby="test-progress-times-title">
          <h3 id="test-progress-times-title">时间与来源</h3>
          <dl>
            <div>
              <dt>数据来源</dt>
              <dd data-field="source">${esc(source)}</dd>
            </div>
            <div data-field="started-row" ${started ? '' : 'hidden'}>
              <dt>开始时间</dt>
              <dd data-field="started">${esc(started)}</dd>
            </div>
            <div data-field="ended-row" ${ended ? '' : 'hidden'}>
              <dt>结束时间</dt>
              <dd data-field="ended">${esc(ended)}</dd>
            </div>
            <div data-field="updated-row" ${updated ? '' : 'hidden'}>
              <dt>最近更新</dt>
              <dd data-field="updated">${esc(updated)}</dd>
            </div>
          </dl>
          <p class="test-progress-dialog__time-empty" data-field="time-empty" ${hasTimes ? 'hidden' : ''}>
            时间信息暂未取得
          </p>
        </section>
        <p class="test-progress-dialog__sr-only" aria-live="polite" aria-atomic="true"
          data-field="live-summary"></p>
      </div>
    </div>`;
}

function setText(dialog, field, value) {
  const element = dialog.querySelector(`[data-field="${field}"]`);
  if (element) {
    element.textContent = value;
  }
}

function setVisible(dialog, field, visible) {
  const element = dialog.querySelector(`[data-field="${field}"]`);
  if (element) {
    element.hidden = !visible;
  }
}

function updateContents(dialog, view) {
  const tone = toneOf(view);
  const notes = asText(view.notes);
  const started = asText(view.started);
  const ended = asText(view.ended);
  const updated = asText(view.updated);

  for (const name of TONES) {
    dialog.classList.toggle(`is-${name}`, name === tone);
  }

  setText(dialog, 'headline', asText(view.headline, '状态暂未取得'));
  setText(dialog, 'tone-label', TONE_LABELS[tone]);
  setText(dialog, 'stage', asText(view.stage, '阶段未提供'));
  setText(dialog, 'activity', asText(view.activity, '最近动作暂未取得'));
  setText(dialog, 'current-case', asText(view.currentCase, '未提供'));
  setText(dialog, 'source', asText(view.source, '来源未提供'));
  setText(dialog, 'notes', notes);
  setText(dialog, 'started', started);
  setText(dialog, 'ended', ended);
  setText(dialog, 'updated', updated);
  setVisible(dialog, 'notes-wrap', Boolean(notes));
  setVisible(dialog, 'started-row', Boolean(started));
  setVisible(dialog, 'ended-row', Boolean(ended));
  setVisible(dialog, 'updated-row', Boolean(updated));
  setVisible(dialog, 'time-empty', !(started || ended || updated));

  const stop = dialog.querySelector('[data-field="stop"]');
  if (stop) {stop.hidden = !view.canStop; stop.disabled = Boolean(view.stopDisabled);}
  setText(dialog, 'stop-error', view.stopError || '');
  setVisible(dialog, 'stop-error', Boolean(view.stopError));
  const counts = dialog.querySelector('[data-field="counts"]');
  if (counts) {
    counts.innerHTML = countMarkup(view);
  }

  const summary = liveSummary(view);
  if (dialog.dataset.liveSummary !== summary) {
    setText(dialog, 'live-summary', summary);
    dialog.dataset.liveSummary = summary;
  }
}

export function openTestProgress(view, { onClose, onStop } = {}) {
  const existing = document.getElementById('test-progress-dialog');
  if (existing?.open) {
    if (typeof onClose === 'function') {
      closeHandler = onClose;
    }
    const stop = existing.querySelector('[data-field="stop"]');
    if (stop) stop.onclick = onStop;
    updateContents(existing, dataOf(view));
    return existing;
  }

  existing?.remove();
  returnFocus = document.activeElement;
  closeHandler = typeof onClose === 'function' ? onClose : null;

  const dialog = document.createElement('dialog');
  const data = dataOf(view);
  dialog.id = 'test-progress-dialog';
  dialog.className = `test-progress-dialog is-${toneOf(data)}`;
  dialog.setAttribute('aria-labelledby', 'test-progress-title');
  dialog.setAttribute('aria-describedby', 'test-progress-activity');
  dialog.innerHTML = dialogMarkup(data);
  dialog.dataset.liveSummary = liveSummary(data);
  document.body.appendChild(dialog);

  const closeButton = dialog.querySelector('[data-test-progress-close]');
  const stop = dialog.querySelector('[data-field="stop"]');
  if (stop) stop.onclick = onStop;
  closeButton.addEventListener('click', () => dialog.close());

  dialog.addEventListener('click', (event) => {
    if (event.target !== dialog) {
      return;
    }
    const bounds = dialog.getBoundingClientRect();
    const outside = event.clientX < bounds.left || event.clientX > bounds.right
      || event.clientY < bounds.top || event.clientY > bounds.bottom;
    if (outside) {
      dialog.close();
    }
  });

  dialog.addEventListener('close', () => {
    const focusTarget = returnFocus;
    const callback = closeHandler;
    returnFocus = null;
    closeHandler = null;
    dialog.remove();

    if (focusTarget?.isConnected && typeof focusTarget.focus === 'function') {
      focusTarget.focus({ preventScroll: true });
    }
    if (callback) {
      callback();
    }
  });

  dialog.showModal();
  closeButton.focus({ preventScroll: true });
  return dialog;
}

export function updateTestProgress(view) {
  const dialog = document.getElementById('test-progress-dialog');
  if (dialog?.open) {
    updateContents(dialog, dataOf(view));
  }
}

export function closeTestProgress() {
  const dialog = document.getElementById('test-progress-dialog');
  if (dialog?.open) {
    dialog.close();
  }
}
