import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';

// Real file input and DOM behavior with an in-memory API; no workbench or SUT is
// started here. Acceptance against the formal 4322 instance is separate.
test('file import and version toggle do not submit environment settings or lose a rejected file', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(7000);
  await page.route('**/*', route => route.abort());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent('<form id="environment"><input name="base_url" value="saved-draft"><button type="submit">保存环境</button></form><section id="handoffs"></section>');
  await page.evaluate(async moduleUrl => {
    window.environmentSubmits = 0; document.querySelector('#environment').addEventListener('submit', event => { event.preventDefault(); window.environmentSubmits++; });
    window.requests = []; window.rows = []; window.rejectNext = true;
    window.fetch = async (url, options = {}) => {
      const body = options.body ? JSON.parse(options.body) : null;
      window.requests.push({ url, method: options.method || 'GET', body });
      if (!options.method) return { ok: true, status: 200, json: async () => ({ handoffs: window.rows, write_revision: 0 }) };
      if (window.rejectNext) { window.rejectNext = false; return { ok: false, status: 422, json: async () => ({ error: 'FRONTEND_HANDOFF_PACKAGE_INVALID' }) }; }
      const item = { handoff_id: 'handoff-' + 'a'.repeat(64), sha256: 'a'.repeat(64), module: { name: '电价模板', aliases: [] },
        imported_at: '2026-10-14', source_revision: 'frontend-v1', package_id: 'export-v1', page_count: 1, control_count: 4,
        unresolved: [{ topic: '部署版本', reason: '待核对' }], enabled: body.enabled };
      window.rows = [item]; return { ok: true, status: 200, json: async () => item };
    };
    const { renderFrontendHandoffs } = await import(moduleUrl);
    await renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
  }, moduleUrl);
  const input = page.getByLabel('前端模块导出文件'), submit = page.getByRole('button', { name: '导入并启用' });
  assert.equal(await submit.isDisabled(), true);
  await input.setInputFiles({ name: 'module.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"example"}') });
  await submit.click();
  await page.getByText('导出物格式不符合要求', { exact: false }).waitFor();
  assert.equal(await input.evaluate(node => node.files.length), 1);
  assert.equal(await submit.isDisabled(), false);
  await submit.click();
  await page.getByRole('button', { name: '停用交接资料' }).waitFor();
  assert.equal(await input.evaluate(node => node.files.length), 0);
  assert.equal(await page.locator('[name=base_url]').inputValue(), 'saved-draft');
  await page.getByRole('button', { name: '停用交接资料' }).click();
  await page.getByRole('button', { name: '启用此版本' }).waitFor();
  const state = await page.evaluate(() => ({ requests: window.requests, environmentSubmits: window.environmentSubmits }));
  assert.equal(state.environmentSubmits, 0);
  assert.equal(state.requests.filter(item => item.method === 'POST').length, 3);
  assert.deepEqual(state.requests.filter(item => item.method === 'POST').at(-1).body, { enabled: false, expected_write_revision: 0 });
  assert.ok(state.requests.every(item => item.url.includes('/project-example/frontend-handoffs')));
});

test('failed reads are retryable without repeating saved or uncertain writes', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(7000);
  await page.route('**/*', route => route.abort());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent('<section id="handoffs"></section>');
  await page.evaluate(async moduleUrl => {
    window.rows = []; window.requests = []; window.failRead = true; window.uncertainWrite = false;
    const item = { handoff_id: 'handoff-' + 'a'.repeat(64), sha256: 'a'.repeat(64), module: { name: '合成模块', aliases: [] },
      imported_at: '2026-10-14', source_revision: 'v1', package_id: 'example', page_count: 1, control_count: 1, unresolved: [], enabled: true };
    window.fetch = async (url, options = {}) => {
      const method = options.method || 'GET', body = options.body ? JSON.parse(options.body) : null;
      window.requests.push({ method, url });
      if (method === 'GET') {
        if (window.failRead) { window.failRead = false; throw Error('connection lost'); }
        return { ok: true, status: 200, json: async () => ({ handoffs: window.rows, write_revision: 0 }) };
      }
      item.enabled = body.enabled; window.rows = [{ ...item }];
      if (window.uncertainWrite) { window.uncertainWrite = false; throw Error('response lost after save'); }
      window.failRead = true;
      return { ok: true, status: 200, json: async () => ({ ...item }) };
    };
    const { renderFrontendHandoffs } = await import(moduleUrl);
    await renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
  }, moduleUrl);
  const retry = page.getByRole('button', { name: '重新读取交接资料' });
  const input = page.getByLabel('前端模块导出文件');
  const submit = page.getByRole('button', { name: '导入并启用' });
  await retry.waitFor();
  await input.setInputFiles({ name: 'module.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"example"}') });
  assert.equal(await submit.isDisabled(), true, 'unread list cannot be mistaken for empty');
  await retry.click();
  assert.equal(await submit.isEnabled(), true);
  await submit.click();
  await page.getByText('已导入并启用', { exact: false }).waitFor();
  await page.getByText('列表暂未刷新', { exact: false }).waitFor();
  assert.equal(await input.evaluate(node => node.files.length), 0, 'successful import is not offered again');
  await retry.click();
  await page.getByRole('button', { name: '停用交接资料' }).click();
  await page.getByText('已停用。交接资料和历史结果已保留。', { exact: false }).waitFor();
  assert.equal(await page.getByRole('button', { name: '停用交接资料' }).isDisabled(), true, 'stale row cannot trigger a second write');
  assert.equal(await retry.evaluate(node => node === document.activeElement), true, 'refresh failure returns focus to the safe read-only retry');
  await retry.click();
  await page.getByRole('button', { name: '启用此版本' }).waitFor();
  await input.setInputFiles({ name: 'module.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"example"}') });
  await page.evaluate(() => { window.uncertainWrite = true; });
  await submit.click();
  await page.getByText('导入结果尚未确认，可能已经保存', { exact: false }).waitFor();
  assert.equal(await submit.isDisabled(), true);
  assert.equal(await input.evaluate(node => node.files.length), 1, 'uncertain response retains selected input');
  const before = await page.evaluate(() => window.requests.filter(request => request.method === 'POST').length);
  await retry.click();
  assert.equal(await page.evaluate(() => window.requests.filter(request => request.method === 'POST').length), before, 'retry reads only');
  await page.getByText('已重新读取，请核对列表', { exact: false }).waitFor();
  assert.doesNotMatch(await page.locator('[data-handoff-status]').innerText(), /列表暂未刷新/, 'successful retry no longer claims that list is stale');
  assert.equal(await submit.isDisabled(), true, 'reading the list does not establish that the unknown write has ended');
  await page.getByRole('button', { name: '我已了解风险，允许再次修改' }).click();
  assert.equal(await submit.isEnabled(), true);
  assert.match(await page.locator('[data-handoff-unknown]').innerText(), /仍可能在后台完成/);
});

test('a stuck list read stops waiting and offers a read-only retry', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(7000);
  await page.route('**/*', route => route.abort());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent('<section id="handoffs"></section>');
  await page.evaluate(async moduleUrl => {
    const realSetTimeout = window.setTimeout.bind(window); window.timeoutValues = []; window.calls = 0; window.aborted = false;
    window.setTimeout = (callback, ms, ...args) => { window.timeoutValues.push(ms); return realSetTimeout(callback, ms === 15000 ? 30 : ms, ...args); };
    window.fetch = async (_url, options = {}) => {
      window.calls++;
      if (window.calls === 1) return await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => { window.aborted = true; reject(Error('aborted')); }));
      return { ok: true, status: 200, json: async () => ({ handoffs: [], write_revision: 0 }) };
    };
    const { renderFrontendHandoffs } = await import(moduleUrl);
    await renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
  }, moduleUrl);
  const state = await page.evaluate(() => ({ aborted: window.aborted, timeoutValues: window.timeoutValues }));
  assert.equal(state.aborted, true);
  assert.ok(state.timeoutValues.includes(15000));
  await page.getByText('读取超时', { exact: false }).waitFor();
  await page.getByRole('button', { name: '重新读取交接资料' }).click();
  await page.getByText('尚未导入前端技术交接资料', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => window.calls), 2);
});

test('keyboard toggle restores its row after redraw without stealing moved focus', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(7000);
  await page.route('**/*', route => route.abort());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent('<button id="outside">其他操作</button><section id="handoffs"></section>');
  await page.evaluate(async moduleUrl => {
    const item = { handoff_id: 'handoff-a', sha256: 'a', module: { name: '合成模块', aliases: [] }, imported_at: '2026-11-01', package_id: 'test', page_count: 1, control_count: 1, unresolved: [], enabled: true };
    window.holdToggle = false;
    window.fetch = async (_url, options = {}) => {
      if (!options.method) return { ok: true, status: 200, json: async () => ({ handoffs: [{ ...item }], write_revision: 0 }) };
      item.enabled = JSON.parse(options.body).enabled;
      if (window.holdToggle) await new Promise(resolve => { window.releaseToggle = resolve; });
      return { ok: true, status: 200, json: async () => ({ ...item }) };
    };
    const { renderFrontendHandoffs } = await import(moduleUrl);
    await renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
  }, moduleUrl);
  const disable = page.getByRole('button', { name: '停用交接资料' });
  await disable.focus(); await page.keyboard.press('Enter');
  const enable = page.getByRole('button', { name: '启用此版本' });
  await enable.waitFor();
  await page.waitForFunction(() => document.activeElement?.textContent === '启用此版本');
  assert.equal(await enable.evaluate(node => node === document.activeElement), true);
  await page.evaluate(() => { window.holdToggle = true; });
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => typeof window.releaseToggle === 'function');
  await page.locator('#outside').focus();
  await page.evaluate(() => window.releaseToggle());
  await disable.waitFor();
  assert.equal(await page.locator('#outside').evaluate(node => node === document.activeElement), true, 'delayed update does not take focus away from the user');
});

test('keyboard retry returns focus to refreshed controls and respects a later user focus change', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(7000); await page.route('**/*', route => route.abort());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent('<button id="outside">其他操作</button><details open><summary>资料</summary><section id="handoffs"></section></details>');
  await page.evaluate(async moduleUrl => {
    const store = new Map(); Object.defineProperty(window, 'sessionStorage', { configurable: true, value: { getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) } });
    window.item = { handoff_id: 'handoff-a', sha256: 'a', module: { name: '合成模块', aliases: [] }, imported_at: '2026-11-01', package_id: 'test', page_count: 1, control_count: 1, unresolved: [], enabled: true };
    window.failRead = true; window.holdRead = false; window.emptyList = false;
    window.fetch = async (_url, options = {}) => {
      if (options.method) return { ok: false, status: 409, json: async () => ({ error: 'FRONTEND_HANDOFF_REVISION_CONFLICT' }) };
      if (window.failRead) { window.failRead = false; throw Error('read failed'); }
      if (window.holdRead) await new Promise(resolve => { window.releaseRead = resolve; });
      return { ok: true, status: 200, json: async () => ({ handoffs: window.emptyList ? [] : [window.item], write_revision: 1 }) };
    };
    const { renderFrontendHandoffs } = await import(moduleUrl);
    window.mountHandoffs = () => renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
    await window.mountHandoffs();
  }, moduleUrl);
  const retry = page.getByRole('button', { name: '重新读取交接资料' });
  const toggle = page.getByRole('button', { name: '停用交接资料' });
  await retry.focus(); await page.keyboard.press('Enter'); await toggle.waitFor();
  assert.equal(await toggle.evaluate(node => node === document.activeElement), true, 'successful read focuses the first available list control');
  await page.keyboard.press('Enter'); await retry.waitFor();
  await page.evaluate(() => { window.failRead = true; });
  await retry.focus(); await page.keyboard.press('Enter');
  await page.getByText('工作台暂时无法连接', { exact: false }).waitFor();
  assert.equal(await retry.evaluate(node => node === document.activeElement), true, 'failed read keeps focus on retry');
  await page.evaluate(() => { window.holdRead = true; });
  await page.keyboard.press('Enter'); await page.waitForFunction(() => typeof window.releaseRead === 'function');
  await page.locator('#outside').focus(); await page.evaluate(() => { window.holdRead = false; window.releaseRead(); });
  await toggle.waitFor();
  assert.equal(await page.locator('#outside').evaluate(node => node === document.activeElement), true, 'late read must not steal focus');
  await toggle.focus(); await page.keyboard.press('Enter'); await retry.waitFor();
  await page.evaluate(() => { window.emptyList = true; });
  await retry.focus(); await page.keyboard.press('Enter');
  await page.getByText('尚未导入前端技术交接资料', { exact: false }).waitFor();
  assert.equal(await page.getByLabel('前端模块导出文件').evaluate(node => node === document.activeElement), true, 'empty list focuses file selection');
  await page.evaluate(async () => { window.failRead = true; await window.mountHandoffs(); window.holdRead = true; window.releaseRead = null; });
  await retry.focus(); await page.keyboard.press('Enter'); await page.waitForFunction(() => typeof window.releaseRead === 'function');
  await page.evaluate(() => document.querySelector('#handoffs').remove());
  await page.locator('#outside').focus(); await page.evaluate(() => window.releaseRead());
  assert.equal(await page.locator('#outside').evaluate(node => node === document.activeElement), true, 'leaving the page prevents late focus restoration');
});

test('a stuck write is unknown even when the client stops waiting and is never replayed automatically', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(7000);
  await page.route('**/*', route => route.abort());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent('<section id="handoffs"></section>');
  await page.evaluate(async moduleUrl => {
    const realSetTimeout = window.setTimeout.bind(window); window.timeoutValues = []; window.posts = 0; window.aborted = false; window.rows = [];
    const store = new Map(); Object.defineProperty(window, 'sessionStorage', { configurable: true, value: { getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) } });
    window.setTimeout = (callback, ms, ...args) => { window.timeoutValues.push(ms); return realSetTimeout(callback, ms === 30000 ? 30 : ms, ...args); };
    window.fetch = async (_url, options = {}) => {
      if (!options.method) return { ok: true, status: 200, json: async () => ({ handoffs: window.rows, write_revision: 0 }) };
      window.posts++;
      return await new Promise((_resolve, reject) => options.signal.addEventListener('abort', () => { window.aborted = true; reject(Error('aborted')); }));
    };
    const { renderFrontendHandoffs } = await import(moduleUrl);
    window.remountHandoffs = () => renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
    await window.remountHandoffs();
  }, moduleUrl);
  const input = page.getByLabel('前端模块导出文件');
  await input.setInputFiles({ name: 'module.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"example"}') });
  await page.getByRole('button', { name: '导入并启用' }).click();
  await page.getByText('可能已经保存或仍在处理', { exact: false }).waitFor();
  assert.equal(await input.evaluate(node => node.files.length), 1);
  assert.equal(await page.getByRole('button', { name: '导入并启用' }).isDisabled(), true);
  const before = await page.evaluate(() => ({ posts: window.posts, aborted: window.aborted, timers: window.timeoutValues }));
  assert.equal(before.posts, 1); assert.equal(before.aborted, true); assert.ok(before.timers.includes(30000));
  await page.getByRole('button', { name: '重新读取交接资料' }).click();
  assert.equal(await page.evaluate(() => window.posts), 1, 'retry must not repeat a write whose server outcome is unknown');
  assert.match(await page.locator('[data-handoff-status]').innerText(), /可能已经保存或仍在处理/);
  assert.equal(await page.getByRole('button', { name: '导入并启用' }).isDisabled(), true, 'old list cannot unlock unknown write');
  assert.equal(await page.getByRole('button', { name: '我已了解风险，允许再次修改' }).evaluate(node => node === document.activeElement), true, 'unknown result returns focus to the explicit risk decision');
  await page.evaluate(() => { window.rows = [{ handoff_id: 'handoff-late', sha256: 'late', module: { name: '迟到的合成模块', aliases: [] }, imported_at: '2026-11-01', package_id: 'late', page_count: 1, control_count: 1, unresolved: [], enabled: true }]; });
  assert.equal(await page.getByRole('button', { name: '导入并启用' }).isDisabled(), true, 'late server completion does not clear the guard');
  await page.getByRole('button', { name: '重新读取交接资料' }).click();
  await page.getByRole('heading', { name: '迟到的合成模块 · 已启用' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '停用交接资料' }).isDisabled(), true, 'late result stays locked until the person accepts the risk');
  assert.equal(await page.getByRole('button', { name: '我已了解风险，允许再次修改' }).evaluate(node => node === document.activeElement), true, 'disabled rows do not hide the next actionable choice');
  await page.evaluate(() => window.remountHandoffs());
  assert.equal(await page.getByRole('button', { name: '停用交接资料' }).isDisabled(), true, 'same-tab remount preserves the unresolved-write guard');
  await input.setInputFiles({ name: 'module.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"example"}') });
  assert.equal(await page.getByRole('button', { name: '导入并启用' }).isDisabled(), true);
  await page.getByRole('button', { name: '我已了解风险，允许再次修改' }).click();
  assert.equal(await page.getByRole('button', { name: '导入并启用' }).isEnabled(), true);
  assert.match(await page.locator('[data-handoff-unknown]').innerText(), /仍可能在后台完成/);
});

test('write-in-flight guard survives remount, clears on known outcome and preserves an older acknowledged risk', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(7000);
  await page.route('**/*', route => route.abort());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent('<section id="handoffs"></section>');
  await page.evaluate(async moduleUrl => {
    const store = new Map(); window.savedGuard = () => store.get('frontend-handoff-uncertain:project-example') || null;
    Object.defineProperty(window, 'sessionStorage', { configurable: true, value: { getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) } });
    window.fetch = async (_url, options = {}) => {
      if (!options.method) return { ok: true, status: 200, json: async () => ({ handoffs: [], write_revision: 0 }) };
      return await new Promise((resolve, reject) => { window.finishWrite = resolve; window.failWrite = reject; });
    };
    const { renderFrontendHandoffs } = await import(moduleUrl);
    window.remountHandoffs = () => renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
    await window.remountHandoffs();
  }, moduleUrl);
  const file = { name: 'module.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"example"}') };
  const input = page.getByLabel('前端模块导出文件'), submit = page.getByRole('button', { name: '导入并启用' });
  await input.setInputFiles(file); await submit.click();
  await page.waitForFunction(() => typeof window.finishWrite === 'function');
  assert.match(await page.evaluate(() => window.savedGuard()), /^pending:/);
  await page.evaluate(() => window.remountHandoffs());
  await input.setInputFiles(file);
  assert.equal(await submit.isDisabled(), true, 're-entering during a pending write remains locked');
  await page.evaluate(() => window.finishWrite({ ok: true, status: 200, json: async () => ({ handoff_id: 'handoff-a', module: { name: '示例' }, enabled: true }) }));
  await page.waitForFunction(() => window.savedGuard() === null);
  await page.evaluate(() => window.remountHandoffs());
  assert.equal(await page.locator('[data-handoff-unknown]').isHidden(), true, 'known completed write clears its pending marker');
  await page.evaluate(() => { window.failWrite = null; });
  await input.setInputFiles(file); await submit.click();
  await page.waitForFunction(() => typeof window.failWrite === 'function');
  await page.evaluate(() => window.failWrite(Error('response lost')));
  await page.getByText('可能已经保存或仍在处理', { exact: false }).waitFor();
  await page.getByRole('button', { name: '重新读取交接资料' }).click();
  await page.getByRole('button', { name: '我已了解风险，允许再次修改' }).click();
  assert.equal(await page.evaluate(() => window.savedGuard()), 'acknowledged');
  await page.evaluate(() => { window.finishWrite = null; });
  await submit.click();
  await page.waitForFunction(() => typeof window.finishWrite === 'function');
  await page.evaluate(() => window.finishWrite({ ok: true, status: 200, json: async () => ({ handoff_id: 'handoff-b', module: { name: '示例' }, enabled: true }) }));
  await page.waitForFunction(() => window.savedGuard() === 'acknowledged');
  await page.evaluate(() => window.remountHandoffs());
  assert.match(await page.locator('[data-handoff-unknown]').innerText(), /此前请求仍可能在后台完成/, 'later success cannot erase an older unresolved risk');
});

test('a late stale import from another page is rejected without discarding the file or replaying the write', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  const item = { handoff_id: 'handoff-a', sha256: 'a', module: { name: '合成模块', aliases: [] }, imported_at: '2026-11-01', package_id: 'test', page_count: 1, control_count: 1, unresolved: [], enabled: true };
  let revision = 0, releaseFirst, firstReceived;
  const firstArrived = new Promise(resolve => { firstReceived = resolve; });
  const held = new Promise(resolve => { releaseFirst = resolve; });
  const requests = [];
  const handle = async (pageId, method, body) => {
    requests.push({ pageId, method, body });
    if (method === 'GET') return { status: 200, data: { handoffs: [{ ...item }], write_revision: revision } };
    if (pageId === 'A') { firstReceived(); await held; }
    if (body.expected_write_revision !== revision) return { status: 409, data: { error: 'FRONTEND_HANDOFF_REVISION_CONFLICT' } };
    item.enabled = body.enabled; revision++;
    return { status: 200, data: { ...item, write_revision: revision } };
  };
  const makePage = async id => {
    const page = await browser.newPage(); page.setDefaultTimeout(7000);
    await page.route('**/*', route => route.abort());
    await page.exposeFunction('fakeHandoffRequest', (method, body) => handle(id, method, body));
    await page.setContent('<section id="handoffs"></section>');
    await page.evaluate(async moduleUrl => {
      const store = new Map(); Object.defineProperty(window, 'sessionStorage', { configurable: true, value: { getItem: key => store.get(key) || null, setItem: (key, value) => store.set(key, value), removeItem: key => store.delete(key) } });
      window.fetch = async (_url, options = {}) => {
        const result = await window.fakeHandoffRequest(options.method || 'GET', options.body ? JSON.parse(options.body) : null);
        return { ok: result.status >= 200 && result.status < 300, status: result.status, json: async () => result.data };
      };
      const { renderFrontendHandoffs } = await import(moduleUrl);
      await renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
    }, moduleUrl);
    return page;
  };
  const a = await makePage('A'), b = await makePage('B');
  const input = a.getByLabel('前端模块导出文件'), submit = a.getByRole('button', { name: '导入并启用' });
  await input.setInputFiles({ name: 'module.json', mimeType: 'application/json', buffer: Buffer.from('{"schema":"example"}') });
  await submit.click(); await firstArrived;
  await b.getByRole('button', { name: '停用交接资料' }).click();
  await b.getByRole('button', { name: '启用此版本' }).waitFor();
  assert.equal(revision, 1);
  releaseFirst();
  await a.getByText('本次导入未保存', { exact: false }).waitFor();
  assert.equal(await input.evaluate(node => node.files.length), 1, 'conflict retains the original selected file');
  assert.equal(await submit.isDisabled(), true, 'stale revision cannot be retried before a fresh read');
  assert.equal(await a.locator('[data-handoff-unknown]').isHidden(), true, 'verified conflict is not an unknown write');
  assert.equal(requests.filter(request => request.pageId === 'A' && request.method === 'POST').length, 1);
  await a.getByRole('button', { name: '重新读取交接资料' }).click();
  assert.equal(await submit.isEnabled(), true);
  assert.equal(requests.filter(request => request.pageId === 'A' && request.method === 'POST').length, 1, 'refresh never replays the import');
  assert.equal(item.enabled, false, 'the newer saved change remains intact');
  assert.deepEqual(requests.filter(request => request.method === 'POST').map(request => request.body.expected_write_revision), [0, 0]);
  await b.getByRole('button', { name: '启用此版本' }).click();
  await b.getByRole('button', { name: '停用交接资料' }).waitFor();
  await a.getByRole('button', { name: '启用此版本' }).click();
  await a.getByText('本次启停未保存', { exact: false }).waitFor();
  assert.equal(await a.getByRole('button', { name: '启用此版本' }).isDisabled(), true, 'stale toggle stays locked until a read');
  assert.equal(await input.evaluate(node => node.files.length), 1, 'toggle conflict also preserves the selected import file');
  assert.equal(requests.filter(request => request.pageId === 'A' && request.method === 'POST').length, 2, 'only the explicit toggle was submitted');
  assert.equal(item.enabled, true, 'the more recent enabled version was not overwritten');
  await a.getByRole('button', { name: '重新读取交接资料' }).click();
  await a.getByRole('button', { name: '停用交接资料' }).waitFor();
  assert.equal(requests.filter(request => request.pageId === 'A' && request.method === 'POST').length, 2);
});

test('older or malformed list responses remain readable but do not allow unguarded writes', async t => {
  const browser = await chromium.launch({ headless: true, executablePath: process.env.WORKBENCH_TEST_BROWSER || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(7000); await page.route('**/*', route => route.abort());
  const apiSource = await fs.readFile(new URL('../web-v2/api.js', import.meta.url), 'utf8');
  const apiUrl = `data:text/javascript;base64,${Buffer.from(apiSource).toString('base64')}`;
  const source = (await fs.readFile(new URL('../web-v2/frontend-handoffs.js', import.meta.url), 'utf8')).replace("'./api.js'", JSON.stringify(apiUrl));
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
  await page.setContent('<section id="handoffs"></section>');
  await page.evaluate(async moduleUrl => {
    window.posts = 0; window.revisionValue = undefined;
    window.fetch = async (_url, options = {}) => {
      if (options.method) { window.posts++; throw Error('unexpected write'); }
      return { ok: true, status: 200, json: async () => ({ handoffs: [], write_revision: window.revisionValue }) };
    };
    const { renderFrontendHandoffs } = await import(moduleUrl);
    await renderFrontendHandoffs({ projectId: 'project-example', container: document.querySelector('#handoffs') });
  }, moduleUrl);
  await page.getByText('当前工作台服务不支持交接资料版本校验', { exact: false }).waitFor();
  await page.getByText('尚未导入前端技术交接资料', { exact: false }).waitFor();
  await page.getByLabel('前端模块导出文件').setInputFiles({ name: 'module.json', mimeType: 'application/json', buffer: Buffer.from('{}') });
  assert.equal(await page.getByRole('button', { name: '导入并启用' }).isDisabled(), true);
  await page.evaluate(() => { window.revisionValue = -1; });
  await page.getByRole('button', { name: '重新读取交接资料' }).click();
  assert.equal(await page.getByRole('button', { name: '导入并启用' }).isDisabled(), true);
  assert.equal(await page.evaluate(() => window.posts), 0);
  await page.evaluate(() => { window.revisionValue = 0; });
  await page.getByRole('button', { name: '重新读取交接资料' }).click();
  assert.equal(await page.getByRole('button', { name: '导入并启用' }).isEnabled(), true);
});
