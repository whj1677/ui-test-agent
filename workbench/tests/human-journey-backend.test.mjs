import test from 'node:test';
import assert from 'node:assert/strict';
import { freezeEnvironmentSnapshot, frozenEnvironmentBinding } from '../server/native-dsh/environment-snapshot.mjs';
import { reportDownloadDisposition } from '../server/report-download.mjs';
import { TargetAuthSessions } from '../server/auth/session.mjs';

test('environment display freezes only safe facts and never fills missing historical or foreign identities', () => {
  const identity = { environment_id: 'env-a', configuration_sha256: 'a'.repeat(64) };
  const env = { id: 'env-a', project_id: 'p1', name: '合成环境', normal_url: 'https://user:password@example.test/protected?token=hidden#private', cookie: 'private-cookie' };
  const snapshot = freezeEnvironmentSnapshot('p1', identity, env);
  assert.equal(snapshot.base_url, 'https://example.test/protected');
  assert.equal(JSON.stringify(snapshot).includes('private'), false);
  assert.equal(freezeEnvironmentSnapshot('p2', identity, env), null);
  assert.equal(freezeEnvironmentSnapshot('p1', { ...identity, environment_id: 'other' }, env), null);
  const task = { project_id: 'p1', environment_identity: identity, environment_snapshot: snapshot };
  env.name = '后续更名'; env.normal_url = 'https://new.test/';
  assert.equal(frozenEnvironmentBinding('p1', task, {}).name, '合成环境');
  assert.equal(frozenEnvironmentBinding('p1', task, {}).base_url, 'https://example.test/protected');
  assert.deepEqual(frozenEnvironmentBinding('p2', task, {}), identity);
  assert.deepEqual(frozenEnvironmentBinding('p1', { ...task, environment_snapshot: null }, {}), identity);
  const changed = { ...identity, configuration_sha256: 'b'.repeat(64) };
  assert.deepEqual(frozenEnvironmentBinding('p1', task, { environment_identity: changed }), changed);
  assert.equal(freezeEnvironmentSnapshot('p1', identity, { ...env, normal_url: 'file:///secret' }).base_url, null);
});

test('environment display masks sensitive path segments and long opaque identifiers while retaining ordinary paths', () => {
  const identity = { environment_id: 'env-a', configuration_sha256: 'a'.repeat(64) };
  const snapshotFor = pathname => freezeEnvironmentSnapshot('p1', identity, {
    id: 'env-a', project_id: 'p1', normal_url: `https://example.test${pathname}`,
  });
  assert.equal(snapshotFor('/protected').base_url, 'https://example.test/protected');
  for (const [pathname, secret] of [
    ['/session/abc123def456ghi789', 'abc123def456ghi789'],
    ['/token/secret', 'secret'],
    ['/protected/u6xA78Q09nBgR4vpZMLx4CwgYi5jTR2n', 'u6xA78Q09nBgR4vpZMLx4CwgYi5jTR2n'],
  ]) {
    const frozen = snapshotFor(pathname);
    assert.ok(frozen, 'a safe snapshot is still recorded');
    assert.ok(frozen.base_url === null || !decodeURIComponent(frozen.base_url).includes(secret), 'sensitive path data must not be stored');
  }
});

test('download disposition is UTF-8 readable, bounded, injection-safe and leaves snapshot unchanged', () => {
  const snapshot = { report_id: 'report-0123456789abcdef', project: { name: '中文 项目/危险\r\nX-Header:evil' }, scope: 'native_task', created_at: '2026-10-31T03:04:05.000Z' };
  const before = structuredClone(snapshot);
  const header = reportDownloadDisposition(snapshot);
  assert.match(header, /^attachment; filename="report-456789abcdef.html"; filename\*=UTF-8''/);
  const filename = decodeURIComponent(header.split("UTF-8''")[1]);
  assert.match(filename, /^中文 项目-危险--X-Header-evil-测试任务-20261031T030405Z-/);
  assert.doesNotMatch(filename, /[\r\n/\\:*?"<>|]/);
  assert.deepEqual(snapshot, before);
  assert.ok(reportDownloadDisposition({ project: { name: '长'.repeat(1000) } }).length < 1000);
  assert.doesNotThrow(() => reportDownloadDisposition({ project: { name: '\ud800' } }));
});

test('shared auth status timestamps only actual checks and keeps project/environment scopes isolated', async () => {
  let clock = Date.parse('2026-10-31T03:00:00Z'), reason = null;
  const scope = { project_id: 'project-p1', environment_id: 'auth-a', role: 'tester' };
  const sessions = new TargetAuthSessions({ environments: [{ environment_id: 'auth-a', roles: ['tester'], origin: 'https://example.test', login_url: 'https://example.test/login', entry_url: 'https://example.test/protected', path_prefix: '/', verification_mode: 'browser-page' }], now: () => clock, browserPageProbe: async () => reason });
  const item = { scope, version: 'v1', status: 'AWAITING_LOGIN', verificationMode: 'browser-page', identity: null, browser: { isConnected: () => true }, context: {}, page: null };
  sessions.sessions.set(JSON.stringify(['project-p1', 'auth-a', 'tester']), item);
  assert.equal((await sessions.check(scope)).checked_at, null);
  const valid = await sessions.check(scope, { confirmLogin: true });
  assert.equal(valid.status, 'VALID'); assert.equal(valid.checked_at, new Date(clock).toISOString());
  clock += 1000;
  assert.equal(sessions.status(scope).checked_at, valid.checked_at, 'read-only page refresh does not pretend to recheck');
  assert.equal(sessions.status({ ...scope, project_id: 'project-p2' }).checked_at ?? null, null);
  assert.equal(sessions.status({ ...scope, environment_id: 'auth-b' }).checked_at ?? null, null);
  reason = 'LOGIN_REQUIRED';
  const expired = await sessions.check(scope);
  assert.equal(expired.status, 'EXPIRED'); assert.equal(expired.checked_at, new Date(clock).toISOString());
  assert.equal(expired.account_verified, false); assert.equal(expired.role_verified, false);
});
