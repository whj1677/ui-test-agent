import net from 'node:net';
import { targetRequestAllowed } from '../project-target-access.mjs';
import { randomUUID } from 'node:crypto';
import { chromium } from 'playwright';
import { configuredAuthEnvironments, authOriginAllowed } from './catalog.mjs';
import { probeAuthenticatedPage, inspectAuthenticatedPages } from './browser-page.mjs';
import { sessionTerminationRequest } from './session-request-policy.mjs';

function scopeKey(scope) {
  if (!scope || !/^project-[\w-]+$/.test(scope.project_id || '') ||
      !/^[\w-]+$/.test(scope.environment_id || '') || !/^[\w-]+$/.test(scope.role || '')) {
    throw new Error('AUTH_SCOPE_INVALID');
  }
  const parts = [scope.project_id, scope.environment_id, scope.role];
  if (scope.account !== undefined) {
    if (typeof scope.account !== 'string' || !/^[\p{L}\p{N}_.@-]{1,80}$/u.test(scope.account)) throw Error('AUTH_ACCOUNT_INVALID');
    parts.push(scope.account);
  }
  return JSON.stringify(parts);
}

async function freeLoopbackPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

function publicState(item) {
  return {
    project_id: item.scope.project_id, environment_id: item.scope.environment_id, role: item.scope.role,
    ...(item.scope.account ? { account: item.scope.account, identity_confirmation: item.status === 'VALID' ? (item.verificationMode === 'browser-page' ? 'MANUAL' : 'VERIFIED') : null } : {}),
    session_version: item.version, status: item.status, account_id: item.identity?.account_id || null,
    expires_at: item.identity?.expires_at || null, reason: item.reason || null, checked_at: item.checkedAt || null,
    ...(item.verificationMode === 'browser-page' ? { verification_mode: 'browser-page', account_verified: false, role_verified: false } : {}),
  };
}

export class TargetAuthSessions {
  constructor({ environments, browserExecutable, browserType = chromium, headless = false,
    backendForProject = async () => null, loginPageProbe = probeLoginPage, browserPageProbe = probeAuthenticatedPage, now = () => Date.now() }) {
    this.environments = new Map(environments.map((item) => [item.environment_id, item]));
    this.browserExecutable = browserExecutable;
    this.browserType = browserType;
    this.headless = headless;
    this.now = now;
    this.loginPageProbe = loginPageProbe;
    this.browserPageProbe = browserPageProbe;
    this.backendForProject = backendForProject;
    this.sessions = new Map();
    this.operations = new Map();
    this.opening = new Map();
    this.closing = null;
    this.invalidationListener = null;
  }

  // 单个订阅者（工作台建例协调器）；会话从 VALID 变为不可用、被清除或浏览器断开时推送。
  // 只携带公开状态摘要，不暴露 Cookie、Token 或 CDP 地址。
  setInvalidationListener(listener) {
    this.invalidationListener = typeof listener === 'function' ? listener : null;
  }

  #notifyInvalid(item, trigger) {
    if (!this.invalidationListener || !item) return;
    try {
      this.invalidationListener({ ...publicState(item), trigger });
    } catch (error) {
      console.error(JSON.stringify({ type: 'auth_invalidation_listener_error', code: error?.message || 'UNKNOWN' }));
    }
  }

  registerEnvironment(input) {
    const validated = configuredAuthEnvironments([input]).find(item => item.environment_id === input.environment_id);
    if (!/^project-[\w-]+$/.test(input.project_id || '')) throw Error('AUTH_SCOPE_INVALID');
    const environment = { ...validated, project_id: input.project_id, path_prefix: input.path_prefix };
    const previous = this.environments.get(input.environment_id);
    if (previous && JSON.stringify(previous) !== JSON.stringify(environment)) throw Error('AUTH_ENVIRONMENT_CONFIGURATION_CHANGED');
    this.environments.set(input.environment_id, environment);
  }

  environment(scope) {
    scopeKey(scope);
    const environment = this.environments.get(scope.environment_id);
    if (environment?.project_id && environment.project_id !== scope.project_id) throw Error('AUTH_ENVIRONMENT_PROJECT_MISMATCH');
    if (!environment || !environment.roles.includes(scope.role)) throw new Error('AUTH_ENVIRONMENT_ROLE_NOT_ALLOWED');
    for (const field of environment.verification_mode === 'browser-page' ? ['login_url', 'entry_url'] : ['login_url', 'identity_url']) {
      const url = new URL(environment[field]);
      if (url.origin !== environment.origin || !['https:', 'http:'].includes(url.protocol)) throw new Error('AUTH_ENVIRONMENT_ORIGIN_INVALID');
      if (!authOriginAllowed(url)) throw new Error('AUTH_ENVIRONMENT_ORIGIN_INVALID');
    }
    return environment;
  }

  list(projectId = null) {
    return [...this.environments.values()].filter(item => !item.project_id || item.project_id === projectId).map(({ environment_id, name, roles, verification_mode }) => ({ environment_id, name, roles,
      ...(verification_mode === 'browser-page' ? { verification_mode } : {}) }));
  }

  accounts(scope) {
    this.environment(scope);
    return [...this.sessions.values()].filter(({ scope: s }) => s.project_id === scope.project_id &&
      s.environment_id === scope.environment_id && s.role === scope.role && s.account).map(publicState);
  }

  status(scope) {
    const item = this.sessions.get(scopeKey(scope));
    return item ? publicState(item) : { ...scope, session_version: null, status: 'NOT_LOGGED_IN', account_id: null, expires_at: null, reason: null, checked_at: null,
      ...(this.environments.get(scope.environment_id)?.verification_mode === 'browser-page' ? { verification_mode: 'browser-page', account_verified: false, role_verified: false } : {}) };
  }

  async open(scope, { reuseExisting = false } = {}) {
    const environment = this.environment(scope);
    const key = scopeKey(scope);
    if (this.closing) throw new Error('AUTH_SESSIONS_CLOSING');
    if (this.opening.has(key)) return this.opening.get(key);
    const pending = this.#enqueue(key, async () => {
      const existing = this.sessions.get(key);
      if (reuseExisting && existing?.browser.isConnected()) {
        let page = existing.context.pages().find(page => !page.isClosed() && page.url() !== 'about:blank');
        page ||= existing.context.pages().find(page => !page.isClosed());
        page ||= await existing.context.newPage();
        if (page.url() === 'about:blank' && !existing.protectionLeases?.size) {
          await page.goto(existing.status === 'VALID' ? (environment.entry_url || environment.login_url) : environment.login_url,
            { waitUntil: 'domcontentloaded', timeout: 30000 });
        }
        await page.bringToFront();
        return publicState(existing);
      }
      return this.#openUnlocked(scope, environment, key);
    });
    this.opening.set(key, pending);
    pending.finally(() => { if (this.opening.get(key) === pending) this.opening.delete(key); }).catch(() => {});
    return pending;
  }

  beginTaskProtection(scope, expectedVersion) {
    this.environment(scope);
    const item = this.sessions.get(scopeKey(scope));
    if (!item || item.status !== 'VALID' || item.version !== expectedVersion) throw new Error('AUTH_SESSION_NOT_VALID');
    const lease = Symbol('auth-task-protection');
    item.protectionLeases ||= new Set();
    item.protectionLeases.add(lease);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      item.protectionLeases.delete(lease);
    };
  }

  #enqueue(key, operation) {
    const previous = this.operations.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    this.operations.set(key, current);
    current.finally(() => { if (this.operations.get(key) === current) this.operations.delete(key); }).catch(() => {});
    return current;
  }

  async #openUnlocked(scope, environment, key) {
    if (!this.browserExecutable) throw new Error('AUTH_BROWSER_EXECUTABLE_REQUIRED');
    await this.loginPageProbe(environment.login_url);
    if (this.sessions.has(key)) await this.#clearUnlocked(scope, key);
    const port = await freeLoopbackPort();
    const browser = await this.browserType.launch({
      headless: this.headless, executablePath: this.browserExecutable,
      args: ['--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${port}`],
    });
    try {
      // newContext is off-the-record; no persistent profile is reused.
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
      let item;
      const backendAllowed = async url => {
        const backend = await this.backendForProject(scope.project_id);
        return backend?.allowed_path_prefixes.some(prefix =>
          targetRequestAllowed({origin: backend.base_url, path_prefix: prefix.replace(/\/$/, '') || '/'}, url));
      };
      const sameOrigin = url => targetRequestAllowed({origin: environment.origin, path_prefix: '/'}, url);
      if (context.routeWebSocket) await context.routeWebSocket('**/*', async socket => {
        if (sameOrigin(socket.url()) || await backendAllowed(socket.url())) socket.connectToServer();
        else socket.close();
      });
      await context.route('**/*', async route => {
        let target;
        try { target = new URL(route.request().url()); } catch { return route.abort(); }
        const api = ['xhr','fetch'].includes(route.request().resourceType?.());
        if (!sameOrigin(target.href) && !(api && await backendAllowed(target.href))) return route.abort();
        if (!api && item?.protectionLeases?.size && environment.path_prefix && !targetRequestAllowed(environment, target.href)) return route.abort('blockedbyclient');
        if (item?.protectionLeases?.size && sessionTerminationRequest(target.href, route.request().method(),
          environment.origin, environment.session_termination_endpoints)) return route.abort('blockedbyclient');
        return route.continue();
      });
      const page = await context.newPage();
      try { await page.goto(environment.login_url, { waitUntil: 'domcontentloaded', timeout: 30000 }); }
      catch { throw new Error('AUTH_LOGIN_PAGE_UNAVAILABLE'); }
      item = { scope: { ...scope }, version: randomUUID(), browser, context, page, port,
        verificationMode: environment.verification_mode,
        status: 'AWAITING_LOGIN', identity: null, reason: null, protectionLeases: new Set() };
      browser.on('disconnected', () => {
        if (this.sessions.get(key) === item) {
          const wasValid = item.status === 'VALID';
          item.status = 'BROWSER_CLOSED'; item.identity = null; item.reason = 'BROWSER_CLOSED';
          if (wasValid) this.#notifyInvalid(item, 'browser_disconnected');
        }
      });
      await page.bringToFront();
      this.sessions.set(key, item);
      return publicState(item);
    } catch (error) {
      await browser.close().catch(() => {});
      throw error;
    }
  }

  async check(scope, { confirmLogin = false, passive = false } = {}) {
    const environment = this.environment(scope);
    const key = scopeKey(scope);
    return this.#enqueue(key, () => this.#checkUnlocked(scope, environment, key, confirmLogin, passive));
  }

  async #checkUnlocked(scope, environment, key, confirmLogin = false, passive = false) {
    const item = this.sessions.get(key);
    if (!item) return this.status(scope);
    const wasValid = item.status === 'VALID';
    let checked = false;
    const finish = () => {
      if (checked) item.checkedAt = new Date(this.now()).toISOString();
      if (wasValid && item.status !== 'VALID') this.#notifyInvalid(item, 'identity_check');
      return publicState(item);
    };
    if (!item.browser.isConnected()) {
      item.status = 'BROWSER_CLOSED'; item.identity = null; item.reason = 'BROWSER_CLOSED';
      return finish();
    }
    if (environment.verification_mode === 'browser-page') {
      if (!confirmLogin && item.status !== 'VALID') return finish();
      // Passive inspection only examines already-open pages; it does not probe
      // the protected entry and must not advance its last checked timestamp.
      checked = !(passive && !confirmLogin);
      const reason = passive && !confirmLogin
        ? await inspectAuthenticatedPages(item.context, environment)
        : await this.browserPageProbe(item.context, environment, wasValid ? null : async page => {
          if (!item.page.isClosed()) await item.page.close();
          item.page = page;
        });
      if (!item.browser.isConnected()) {
        item.status = 'BROWSER_CLOSED'; item.identity = null; item.reason = 'BROWSER_CLOSED';
        return finish();
      }
      if (reason) {
        item.status = reason === 'LOGIN_REQUIRED' ? (wasValid ? 'EXPIRED' : 'AWAITING_LOGIN') :
          reason === 'PERMISSION_DENIED' ? 'PERMISSION_DENIED' : 'CHECK_UNAVAILABLE';
        item.identity = null; item.reason = reason;
        return finish();
      }
      if (!wasValid) item.version = randomUUID();
      item.status = 'VALID'; item.reason = null;
      // Account and role remain unknown in this mode. Only the confirmed
      // browser session and the configured entry's accessibility are checked.
      item.identity = null;
      return finish();
    }
    let response;
    checked = true;
    try {
      // BrowserContext.request shares this context's cookies; the endpoint is
      // explicitly configured as read-only and supplies account and role facts.
      response = await item.context.request.get(environment.identity_url, { timeout: 5000, failOnStatusCode: false, maxRedirects: 0 });
    } catch {
      item.status = 'CHECK_UNAVAILABLE'; item.reason = 'IDENTITY_CHECK_UNAVAILABLE';
      return finish();
    }
    if (!item.browser.isConnected()) {
      item.status = 'BROWSER_CLOSED'; item.identity = null; item.reason = 'BROWSER_CLOSED';
      return finish();
    }
    if (response.status() === 401) {
      const waiting = item.status === 'AWAITING_LOGIN';
      item.status = waiting ? 'AWAITING_LOGIN' : 'EXPIRED'; item.identity = null;
      item.reason = waiting ? 'LOGIN_REQUIRED' : 'SESSION_EXPIRED';
      return finish();
    }
    if (response.status() === 403) {
      item.status = 'PERMISSION_DENIED'; item.identity = null; item.reason = 'PERMISSION_DENIED';
      return finish();
    }
    if (!response.ok()) {
      item.status = 'CHECK_UNAVAILABLE'; item.reason = 'IDENTITY_CHECK_UNAVAILABLE';
      return finish();
    }
    let body;
    try { body = await response.json(); } catch {}
    if (!item.browser.isConnected()) {
      item.status = 'BROWSER_CLOSED'; item.identity = null; item.reason = 'BROWSER_CLOSED';
      return finish();
    }
    if (body?.authenticated !== true || typeof body.account_id !== 'string' || !body.account_id ||
        typeof body.role !== 'string' || !body.role) {
      item.status = 'IDENTITY_UNVERIFIED'; item.identity = null; item.reason = 'IDENTITY_EVIDENCE_MISSING';
      return finish();
    }
    if (scope.account && body.account_id !== scope.account) {
      item.status = 'IDENTITY_CHANGED'; item.identity = null; item.reason = 'ACCOUNT_MISMATCH';
      return finish();
    }
    if (body.role !== scope.role) {
      item.status = 'ROLE_MISMATCH'; item.identity = null; item.reason = 'ROLE_MISMATCH';
      return finish();
    }
    if (item.identity && item.identity.account_id !== body.account_id) {
      item.status = 'IDENTITY_CHANGED'; item.identity = null; item.reason = 'IDENTITY_CHANGED';
      return finish();
    }
    const expires = typeof body.expires_at === 'string' ? Date.parse(body.expires_at) : null;
    if (expires != null && (!Number.isFinite(expires) || expires <= this.now())) {
      item.status = 'EXPIRED'; item.identity = null; item.reason = 'SESSION_EXPIRED';
      return finish();
    }
    const firstVerified = item.status !== 'VALID';
    if (['EXPIRED', 'ROLE_MISMATCH', 'PERMISSION_DENIED', 'IDENTITY_CHANGED'].includes(item.status)) item.version = randomUUID();
    item.identity = { account_id: body.account_id, role: body.role, expires_at: expires == null ? null : new Date(expires).toISOString() };
    item.status = 'VALID'; item.reason = null;
    if (firstVerified && item.page && !item.page.isClosed()) {
      // The model attaches only after this transition. Discard the tab that
      // handled the password/MFA form, retaining only its in-memory context.
      await item.page.close();
      item.page = await item.context.newPage();
      if (environment.entry_url) await item.page.goto(environment.entry_url, {waitUntil: 'domcontentloaded', timeout: 15000});
    }
    return finish();
  }

  async stateForExecution(scope, expectedVersion) {
    const environment = this.environment(scope);
    const key = scopeKey(scope);
    return this.#enqueue(key, async () => {
      const status = await this.#checkUnlocked(scope, environment, key);
      if (status.status !== 'VALID' || status.session_version !== expectedVersion) throw new Error('AUTH_SESSION_NOT_VALID');
      const item = this.sessions.get(key);
      return structuredClone(await item.context.storageState({ indexedDB: true }));
    });
  }

  async attachEndpoint(scope, expectedVersion) {
    const environment = this.environment(scope);
    const key = scopeKey(scope);
    return this.#enqueue(key, async () => {
      const status = await this.#checkUnlocked(scope, environment, key);
      if (status.status !== 'VALID' || status.session_version !== expectedVersion) throw new Error('AUTH_SESSION_NOT_VALID');
      const item = this.sessions.get(key);
      const response = await fetch(`http://127.0.0.1:${item.port}/json/version`);
      if (!response.ok) throw new Error('AUTH_BROWSER_CDP_UNAVAILABLE');
      const endpoint = (await response.json()).webSocketDebuggerUrl;
      if (!/^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\w-]+$/.test(endpoint || '')) {
        throw new Error('AUTH_BROWSER_CDP_UNAVAILABLE');
      }
      return endpoint;
    });
  }

  async clear(scope) {
    const key = scopeKey(scope);
    return this.#enqueue(key, () => this.#clearUnlocked(scope, key));
  }

  async #clearUnlocked(scope, key) {
    const item = this.sessions.get(key);
    if (!item) return this.status(scope);
    this.sessions.delete(key);
    const wasValid = item.status === 'VALID';
    item.identity = null;
    if (wasValid) {
      // 显式分类后再推送，监听方拿到的是 SESSION_CLEARED 而不是上一刻的 VALID。
      item.status = 'CLEARED'; item.reason = 'SESSION_CLEARED';
      this.#notifyInvalid(item, 'cleared');
    }
    await item.browser.close().catch(() => {});
    return this.status(scope);
  }

  async close() {
    if (this.closing) return this.closing;
    this.closing = (async () => {
      await Promise.allSettled([...this.operations.values()]);
      await Promise.all([...this.sessions.entries()].map(([key, item]) => this.#enqueue(key, () => this.#clearUnlocked(item.scope, key))));
    })();
    return this.closing;
  }
}

async function probeLoginPage(url) {
  let response;
  try {
    // No session cookies; redirects are not followed beyond the configured URL.
    response = await fetch(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(4000) });
  } catch {
    throw new Error('AUTH_LOGIN_TARGET_UNREACHABLE');
  }
  await response.body?.cancel().catch(() => {});
  if (response.status >= 500) throw new Error('AUTH_LOGIN_PAGE_UNAVAILABLE');
}
