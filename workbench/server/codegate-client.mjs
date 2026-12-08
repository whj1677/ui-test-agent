import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { writeAtomicJson } from './atomic-json.mjs';
import { verifyCredentialBroker } from '../scripts/native-runtime.mjs';
import { registerDiagnosticSecret } from './diagnostics.mjs';

export class CodeGateError extends Error {
  constructor(status, message, detail = message) {
    super(message);
    Object.assign(this, {status, detail});
  }
}
const defaults = () => ({base_url: '', username: '', poll_interval_seconds: 30});

function configuration({base_url, username, poll_interval_seconds = 30}) {
  const url = typeof base_url === 'string' && URL.canParse(base_url) && new URL(base_url);
  if (!url || !/^https?:\/\/[^/]/i.test(base_url) || /\p{Cc}/u.test(base_url) ||
      url.username || url.password)
    throw new CodeGateError(400, '请填写有效的 HTTP 或 HTTPS 服务地址');
  if (!username?.trim() || !Number.isSafeInteger(poll_interval_seconds) || poll_interval_seconds < 1 || poll_interval_seconds > 86400)
    throw new CodeGateError(400, '请填写账号及有效的轮询间隔');
  url.hash = '';
  return {base_url: url.search ? url.href : url.href.replace(/\/+$/, ''), username: username.trim(), poll_interval_seconds};
}

function passwordStore(platform, environment) {
  let memory = '';
  if (platform !== 'win32') return {
    read: async () => memory, write: async value => { memory = value; }, clear: async () => { memory = ''; },
  };
  const file = path.join(environment.USERPROFILE, '.ui-test-agent', 'credentials', 'codegate-password.dpapi');
  const exe = fileURLToPath(new URL('../scripts/native/WindowsCredential.exe', import.meta.url));
  async function invoke(action, password) {
    await verifyCredentialBroker();
    const args = [action, '--file', file];
    if (action === 'write') args.push('--stdin', '--replace');
    return new Promise((resolve, reject) => {
      const child = execFile(exe, args, {windowsHide: true, timeout: 15000, encoding: 'utf8'}, (error, output) =>
        error ? reject(new CodeGateError(503, 'Windows 凭据读写失败')) : resolve(output));
      if (action === 'write') child.stdin.end(password + '\n', 'utf8');
    });
  }
  return {
    read: async () => JSON.parse((await invoke('read')).replace(/^\uFEFF/, '')).apiKey,
    write: value => invoke('write', value), clear: () => fs.rm(file, {force: true}),
  };
}

export class CodeGateClient {
  constructor({dataRoot, environment = process.env, platform = process.platform, credentialStore, fetchImpl = fetch}) {
    this.file = path.join(dataRoot, 'codegate-config.json');
    this.passwords = credentialStore ?? passwordStore(platform, environment);
    this.fetch = fetchImpl;
    this.config = defaults();
    this.changes = Promise.resolve();
  }
  async init() {
    try { this.config = configuration(JSON.parse(await fs.readFile(this.file, 'utf8'))); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  publicConfig() { return {...this.config, authenticated: Boolean(this.token)}; }
  change(operation) {
    const next = this.changes.then(operation);
    this.changes = next.catch(() => {});
    return next;
  }
  save(input) {
    return this.change(async () => {
      const next = configuration(input);
      const same = next.base_url === this.config.base_url && next.username === this.config.username;
      if (!same && !input.password) throw new CodeGateError(400, '更换连接时请重新输入密码');
      const previous = this.config;
      const switching = !same && Boolean(previous.base_url);
      if (input.password && /[\x00-\x1f\x7f]/.test(input.password)) throw new CodeGateError(400, '密码包含无效字符');
      if (input.password) registerDiagnosticSecret(input.password);
      // Remove the old destination before replacing its password. A process exit
      // between these two files must never pair the new password with the old URL.
      if (switching) {
        await fs.rm(this.file);
        this.config = defaults();
        this.token = null;
      }
      if (input.password) {
        try { await this.passwords.write(input.password); }
        catch (error) {
          if (switching) { await writeAtomicJson(this.file, previous); this.config = previous; }
          throw error;
        }
      }
      await writeAtomicJson(this.file, next);
      this.config = next;
      this.token = null;
      return this.publicConfig();
    });
  }
  async disconnect() {
    this.token = null;
    this.config = defaults();
    await fs.rm(this.file, {force: true});
    await this.passwords.clear();
  }
  clear() { return this.change(async () => { await this.disconnect(); return this.publicConfig(); }); }
  async exchange(config, route, {method = 'GET', body, token, login = false} = {}) {
    const multipart = body instanceof FormData;
    const headers = {...(token && {Authorization: 'Bearer ' + token}),
      ...(body && !multipart && {'Content-Type': 'application/json'})};
    let res;
    try {
      const endpoint = new URL(config.base_url);
      endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/api' + route;
      res = await this.fetch(endpoint, {method, headers, redirect: 'error',
        signal: AbortSignal.timeout(30000), body: multipart ? body : JSON.stringify(body)});
    } catch (error) {
      if (error.name === 'TimeoutError') throw new CodeGateError(504, 'CodeGate 请求超时');
      if (error instanceof TypeError) throw new CodeGateError(502, '无法连接 CodeGate，请核对服务地址');
      throw error;
    }
    if (!res.ok) {
      if (login) throw new CodeGateError(res.status, 'CodeGate 登录失败');
      const raw = await res.text();
      let detail = raw;
      try { detail = JSON.parse(raw).detail ?? raw; } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
      throw new CodeGateError(res.status, typeof detail === 'string' ? detail : 'CodeGate 请求失败', detail);
    }
    return res.json();
  }
  async login(config, password) {
    registerDiagnosticSecret(password);
    const result = await this.exchange(config, '/auth/login', {method: 'POST', login: true, body: {username: config.username, password}});
    if (!result.access_token) throw new CodeGateError(502, 'CodeGate 登录响应缺少令牌');
    registerDiagnosticSecret(result.access_token);
    return result;
  }
  async testConnection(input) {
    const config = configuration(input);
    let password = input.password;
    if (!password && this.config.base_url === config.base_url && this.config.username === config.username) {
      const saved = this.config;
      await this.changes;
      if (saved !== this.config) throw new CodeGateError(409, 'CodeGate 连接已变更');
      password = await this.passwords.read();
      if (saved !== this.config) throw new CodeGateError(409, 'CodeGate 连接已变更');
    }
    if (!password) throw new CodeGateError(400, '请输入密码');
    const {name, role} = await this.login(config, password);
    return {connected: true, name, role};
  }
  async authenticate(config) {
    if (this.loginAttempt?.config === config) return this.loginAttempt.promise;
    const promise = (async () => {
      const password = await this.passwords.read();
      if (this.config !== config) throw new CodeGateError(409, 'CodeGate 连接已变更');
      if (!password) throw new CodeGateError(401, '请重新输入 CodeGate 密码');
      const result = await this.login(config, password);
      if (this.config !== config) throw new CodeGateError(409, 'CodeGate 连接已变更');
      return this.token = result.access_token;
    })();
    this.loginAttempt = {config, promise};
    try { return await promise; }
    finally { if (this.loginAttempt?.promise === promise) this.loginAttempt = null; }
  }
  async request(route, options = {}) {
    const config = this.config;
    await this.changes;
    if (this.config !== config) throw new CodeGateError(409, 'CodeGate 连接已变更');
    if (!config.base_url) throw new CodeGateError(409, '请先设置 CodeGate 连接');
    for (let attempt = 0; ; attempt++) {
      const token = this.token || await this.authenticate(config);
      try {
        const result = await this.exchange(config, route, {...options, token});
        if (this.config !== config) throw new CodeGateError(409, 'CodeGate 连接已变更');
        return result;
      } catch (error) {
        if (error.status !== 401 || this.config !== config) throw error;
        if (this.token === token) this.token = null;
        if (attempt) throw error;
      }
    }
  }
  projects() { return this.request('/projects'); }
  requirements(id) { return this.request('/projects/' + encodeURIComponent(id) + '/requirements'); }
  fetchPrdPackage(id) { return this.request('/requirements/' + encodeURIComponent(id) + '/prd-package'); }
  listTestCases(id) { return this.request('/requirements/' + encodeURIComponent(id) + '/test-cases'); }
  syncTestCases(id, body) { return this.request('/requirements/' + encodeURIComponent(id) + '/test-cases/sync', {method: 'POST', body}); }
  startDesignReview(id, body = {}) { return this.request('/requirements/' + encodeURIComponent(id) + '/test-cases/design-review', {method: 'POST', body}); }
  designReview(id) { return this.request('/requirements/' + encodeURIComponent(id) + '/test-cases/design-review'); }
  watchPrds(items) { return this.request('/tester/prd-watch', {method: 'POST', body: {items}}); }
  createBatch(id, body) { return this.request('/requirements/' + encodeURIComponent(id) + '/batches', {method: 'POST', body}); }
  acceptance(id) { return this.request('/batches/' + encodeURIComponent(id) + '/acceptance'); }
  uploadReport(id, report) {
    const body = new FormData();
    body.set('file', new Blob([JSON.stringify(report)], {type: 'application/json'}), 'report.json');
    body.set('source', 'test_agent');
    return this.request('/batches/' + encodeURIComponent(id) + '/reports', {method: 'POST', body});
  }
}

