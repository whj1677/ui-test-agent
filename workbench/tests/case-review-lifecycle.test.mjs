import test from 'node:test';
import assert from 'node:assert/strict';
import { openCaseContentReview } from '../web-v2/case-review.js';

const route = '#/projects/project-lifecycle/cases';
const project = {
  project_id: 'project-lifecycle', revision: 7,
  cases: [{
    case_id: 'case-lifecycle', external_id: 'UI-1', current_version: 1,
    versions: [{ version: 1, content_sha256: 'frozen-content-sha', content: {
      external_id: 'UI-1', title: '取消模板编辑', case_type: 'UI', status: 'PENDING_CONFIRMATION',
      preconditions: '独立测试模板', test_data: '', steps: [{ order: 1, action: '取消编辑', expected: '模板不变化' }],
    } }],
  }],
};

function confirmedProject(base = project) {
  return { ...base, revision: base.revision + 1, cases: base.cases.map(item => ({
    ...item, status: 'CONFIRMED', current_version: item.current_version + 1,
    versions: [...item.versions, { version: item.current_version + 1, source: 'MANUAL_CONFIRMATION',
      reviewed_by: '王测试', content: { ...item.versions[0].content, status: 'CONFIRMED' } }],
  })) };
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function control({ value = '', checked = false, disabled = false } = {}) {
  let disabledValue = disabled, text = '';
  return {
    value, checked, disabledWrites: [], textWrites: [],
    get disabled() { return disabledValue; },
    set disabled(next) { disabledValue = next; this.disabledWrites.push(next); },
    get textContent() { return text; },
    set textContent(next) { text = next; this.textWrites.push(next); },
  };
}

let projectSerial = 0;
function fixture(t, { environmentNeverResolves = false } = {}) {
  const saved = Object.fromEntries(['document', 'window', 'location', 'fetch'].map(key => [key, {
    existed: Object.hasOwn(globalThis, key), value: globalThis[key],
  }]));
  t.after(() => {
    for (const [key, previous] of Object.entries(saved)) {
      if (previous.existed) globalThis[key] = previous.value;
      else delete globalThis[key];
    }
  });
  const callbacks = [], errors = [], requests = [], events = new Map(), keyEvents = new Set(), dialogs = [], root = { firstElementChild: null };
  const opener = { isConnected: true, focus() { document.activeElement = this; } };
  const testProject = { ...project, project_id: `project-lifecycle-${++projectSerial}` };
  const location = { hash: route };
  Object.defineProperty(root, 'innerHTML', {
    set(html) {
      if (root.firstElementChild) root.firstElementChild.isConnected = false;
      const controls = new Map([
        ['[data-review-person]', control()],
        ['[data-review-ack]', control()],
        ['[data-review-submit]', control({ disabled: true })],
        ['[data-review-submit-help]', control()],
        ['[data-review-error]', control()],
        ['[data-review-refresh]', control()],
      ]);
      const closers = [control(), control()];
      const inputsAndButtons = [controls.get('[data-review-person]'), controls.get('[data-review-ack]'),
        controls.get('[data-review-submit]'), ...closers];
      inputsAndButtons.forEach(node => Object.assign(node, { focus() { document.activeElement = this; },
        getClientRects() { return [1]; }, closest() { return null; } }));
      const dialog = {
        html, isConnected: true, controls, inputsAndButtons, closers,
        querySelector: selector => selector === '[role="dialog"]' ? dialog : controls.get(selector),
        querySelectorAll: selector => selector === '[data-review-close]' ? closers :
          selector === 'input,button' ? inputsAndButtons : selector.startsWith('a[href]') ?
            [...closers.slice(0, 1), ...inputsAndButtons.slice(0, 3), closers[1]].filter(node => !node.disabled) : [],
        contains(node) { return node === this || inputsAndButtons.includes(node); },
        setAttribute() {}, focus() { document.activeElement = this; },
        remove() {
          this.isConnected = false;
          if (root.firstElementChild === this) root.firstElementChild = null;
        },
      };
      root.firstElementChild = dialog; dialogs.push(dialog);
    },
  });
  globalThis.location = location;
  globalThis.window = {
    location,
    addEventListener(name, handler) {
      if (!events.has(name)) events.set(name, new Set());
      events.get(name).add(handler);
    },
    removeEventListener(name, handler) {
      events.get(name)?.delete(handler);
      if (!events.get(name)?.size) events.delete(name);
    },
  };
  globalThis.document = { activeElement: opener, querySelector: selector => selector === '#modal-root' ? root : null,
    addEventListener(name, handler) { if (name === 'keydown') keyEvents.add(handler); },
    removeEventListener(name, handler) { if (name === 'keydown') keyEvents.delete(handler); },
  };
  globalThis.fetch = async (url, options = {}) => {
    if (url.endsWith('/environment') && !options.method) {
      if (environmentNeverResolves) return new Promise(() => {});
      return { ok: true, status: 200, json: async () => ({ ui: { operator: '王测试' } }) };
    }
    assert.equal(url, `/api/case-library/projects/${testProject.project_id}/cases/confirm-content`);
    assert.equal(options.method, 'POST');
    const pending = deferred();
    requests.push({ ...pending, body: JSON.parse(options.body) });
    return pending.promise;
  };
  return {
    root, dialogs, callbacks, errors, requests, events, keyEvents, opener, project: testProject,
    escape() { const event = { key: 'Escape', preventDefault() {}, stopPropagation() {} }; for (const handler of [...keyEvents]) handler(event); },
    async open() {
      await openCaseContentReview({ project: testProject, environmentTimeoutMs: 10, requestTimeoutMs: 40, isCurrent: () => location.hash === route,
        onError: error => errors.push(error.message),
        onConfirmed: updated => { callbacks.push(updated); } });
      return root.firstElementChild;
    },
    submit(dialog) {
      const person = dialog.controls.get('[data-review-person]');
      if (!person.value) { person.value = '王测试'; person.oninput(); }
      const acknowledge = dialog.controls.get('[data-review-ack]');
      acknowledge.checked = true; acknowledge.onchange();
      assert.equal(dialog.controls.get('[data-review-submit]').disabled, false);
      return dialog.controls.get('[data-review-submit]').onclick();
    },
    navigate(hash) {
      location.hash = hash;
      for (const handler of [...(events.get('hashchange') || [])]) handler();
    },
    settle(index, ok = true, value = confirmedProject(testProject)) {
      requests[index].resolve({ ok, status: ok ? 200 : 409,
        json: async () => ok ? value : { error: 'CASE_CONTENT_REVIEW_CONFLICT' } });
    },
  };
}

test('cancelling a review does not submit or invoke confirmation navigation', async t => {
  const f=fixture(t),dialog=await f.open();
  dialog.closers[1].onclick();
  assert.equal(f.root.firstElementChild,null);assert.equal(dialog.isConnected,false);
  assert.deepEqual(f.requests,[]);assert.deepEqual(f.callbacks,[]);assert.equal(f.events.size,0);
});

test('review dialog focuses its own controls, blocks Escape during submission, and restores focus after rejection', async t => {
  const f = fixture(t), dialog = await f.open();
  assert.equal(document.activeElement, dialog.closers[0]);
  const submitting = f.submit(dialog);
  f.escape(); assert.equal(f.root.firstElementChild, dialog); assert.equal(f.requests.length, 1);
  f.settle(0, false); await submitting;
  f.escape(); assert.equal(f.root.firstElementChild, null); assert.equal(document.activeElement, f.opener);
  assert.equal(f.keyEvents.size, 0);
});

test('review navigation removes keyboard handling without returning focus to the previous page', async t => {
  const f = fixture(t); await f.open();
  const destination = { focus() { document.activeElement = this; } }; destination.focus();
  f.navigate('#/projects/other');
  assert.equal(document.activeElement, destination); assert.equal(f.keyEvents.size, 0);
});

test('current content confirmation calls the success callback once and disposes its modal', async t => {
  const f = fixture(t), dialog = await f.open();
  const submitting = f.submit(dialog);
  assert.equal(f.requests.length, 1);
  assert.ok(dialog.inputsAndButtons.every(item => item.disabled));
  // The original handler cannot submit another request while the first is pending.
  await dialog.controls.get('[data-review-submit]').onclick();
  assert.equal(f.requests.length, 1);
  assert.deepEqual(f.requests[0].body, {
    revision: 7, reviewer: '王测试', confirm_content: true,
    items: [{ case_id: 'case-lifecycle', case_version: 1, content_sha256: 'frozen-content-sha' }],
  });
  const updated = confirmedProject(f.project);
  f.settle(0, true, updated); await submitting;
  assert.deepEqual(f.callbacks, [updated]);
  assert.equal(f.root.firstElementChild, null);
  assert.equal(dialog.isConnected, false);
  assert.equal(f.events.size, 0);
  await dialog.controls.get('[data-review-submit]').onclick();
  assert.equal(f.requests.length, 1);
  assert.equal(f.callbacks.length, 1);
});

test('a successful HTTP response without trustworthy confirmation data leaves the request unresolved', async t => {
  const invalids = [null, {},
    { ...confirmedProject(), revision: 999 },
    { ...confirmedProject(), cases: [] },
    { ...confirmedProject(), cases: [{ ...confirmedProject().cases[0], status: 'PENDING_CONFIRMATION' }] },
    { ...confirmedProject(), cases: [{ ...confirmedProject().cases[0], versions: [] }] },
    { ...confirmedProject(), cases: [{ ...confirmedProject().cases[0], current_version: 9 }] },
    { ...confirmedProject(), cases: [{ ...confirmedProject().cases[0], versions: [project.cases[0].versions[0],
      { ...confirmedProject().cases[0].versions[1], reviewed_by: '其他人' }] }] },
  ];
  for (const invalid of invalids) {
    const f = fixture(t), dialog = await f.open();
    const submitting = f.submit(dialog);
    // Give otherwise valid samples the correct project identity to isolate the malformed field.
    if (invalid && invalid.revision) invalid.project_id = `project-lifecycle-${projectSerial}`;
    f.settle(0, true, invalid); await submitting;
    assert.equal(dialog.controls.get('[data-review-submit]').disabled, true);
    assert.equal(dialog.controls.get('[data-review-person]').value, '王测试');
    assert.match(dialog.controls.get('[data-review-error]').textContent, /结果暂时未知/);
    assert.deepEqual(f.callbacks, []);
  }
});

test('leaving during submission blocks reopening until the page is refreshed, even after a late success', async t => {
  const f = fixture(t), oldDialog = await f.open();
  const submitting = f.submit(oldDialog);
  f.navigate('#/projects/another-project/cases');
  assert.equal(oldDialog.isConnected, false);
  assert.equal(f.root.firstElementChild, null);
  assert.equal(f.events.size, 0);
  assert.equal(f.requests.length, 1, 'the dispatched confirmation request remains in flight');
  f.navigate(route);
  const newDialog = await f.open();
  assert.equal(newDialog, null);
  assert.match(f.errors.at(-1), /刷新页面查看用例状态/);
  f.settle(0); await submitting;
  assert.deepEqual(f.callbacks, []);
  assert.equal(await f.open(), null, 'late success cannot update the stale project view');
  assert.equal(f.events.size, 0);
});

test('a late failure after navigation neither restores detached controls nor overwrites the new modal', async t => {
  const f = fixture(t), oldDialog = await f.open();
  const submitting = f.submit(oldDialog);
  const oldWrites = oldDialog.inputsAndButtons.map(item => [...item.disabledWrites]);
  f.navigate('#/projects/another-project/cases');
  assert.equal(oldDialog.isConnected, false);
  assert.equal(f.root.firstElementChild, null);
  f.navigate(route);
  f.settle(0, false); await submitting;
  const newDialog = await f.open();
  const newError = newDialog.controls.get('[data-review-error]');
  newError.textContent = '新弹窗已有提示';
  const beforeControls = newDialog.inputsAndButtons.map(item => [...item.disabledWrites]);
  assert.deepEqual(f.callbacks, []);
  assert.equal(f.root.firstElementChild, newDialog);
  assert.equal(newDialog.isConnected, true);
  assert.deepEqual(oldDialog.inputsAndButtons.map(item => item.disabledWrites), oldWrites);
  assert.ok(oldDialog.inputsAndButtons.every(item => item.disabled));
  assert.deepEqual(oldDialog.controls.get('[data-review-error]').textWrites, []);
  assert.deepEqual(newDialog.inputsAndButtons.map(item => item.disabledWrites), beforeControls);
  assert.deepEqual(newError.textWrites, ['新弹窗已有提示']);
  assert.equal(f.events.get('hashchange').size, 1);
});

test('an unavailable environment lookup times out and still lets the reviewer enter a name', async t => {
  const f = fixture(t, { environmentNeverResolves: true });
  const dialog = await f.open();
  assert.ok(dialog?.isConnected);
  assert.equal(f.requests.length, 0);
  assert.equal(dialog.controls.get('[data-review-person]').value, '');
});

test('a hung confirmation becomes unknown, keeps the draft, and prevents retry until refresh', async t => {
  const f = fixture(t), dialog = await f.open();
  await f.submit(dialog);
  assert.equal(dialog.controls.get('[data-review-person]').value, '王测试');
  assert.equal(dialog.controls.get('[data-review-ack]').checked, true);
  assert.equal(dialog.controls.get('[data-review-submit]').disabled, true);
  assert.equal(dialog.closers[1].disabled, false);
  assert.match(dialog.controls.get('[data-review-error]').textContent, /可能已生效.*刷新页面/);
  await dialog.controls.get('[data-review-submit]').onclick();
  assert.equal(f.requests.length, 1);
  dialog.closers[1].onclick();
  assert.equal(await f.open(), null);
  assert.match(f.errors.at(-1), /刷新页面/);
  f.settle(0); // A response after timeout cannot turn uncertainty into a callback.
  await Promise.resolve();
  assert.deepEqual(f.callbacks, []);
});

test('a documented conflict is a definite rejection and does not lock retry', async t => {
  const f = fixture(t), dialog = await f.open();
  const submitting = f.submit(dialog);
  f.settle(0, false); await submitting;
  assert.match(dialog.controls.get('[data-review-error]').textContent, /用例版本已变化/);
  assert.match(dialog.controls.get('[data-review-error]').innerHTML, /<code>CASE_CONTENT_REVIEW_CONFLICT<\/code>/);
  assert.equal(dialog.controls.get('[data-review-submit]').disabled, false);
  dialog.closers[1].onclick();
  assert.ok(await f.open());
});

test('an unexpected server error leaves the outcome unknown', async t => {
  const f = fixture(t), dialog = await f.open();
  const submitting = f.submit(dialog);
  f.requests[0].resolve({ ok: false, status: 500, json: async () => ({ error: 'UNKNOWN' }) });
  await submitting;
  assert.equal(dialog.controls.get('[data-review-submit]').disabled, true);
  assert.match(dialog.controls.get('[data-review-error]').textContent, /结果暂时未知/);
});

test('a lost connection and a malformed success response both require refreshing before retry', async t => {
  for (const failure of [() => Promise.reject(Error('connection lost')), () => ({ ok: true, status: 200, json: async () => { throw Error('invalid json'); } })]) {
    const f = fixture(t), dialog = await f.open();
    const submitting = f.submit(dialog);
    f.requests[0].resolve(failure());
    await submitting;
    assert.equal(dialog.controls.get('[data-review-submit]').disabled, true);
    assert.match(dialog.controls.get('[data-review-error]').textContent, /结果暂时未知/);
    assert.equal(f.requests.length, 1);
  }
});
