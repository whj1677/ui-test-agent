import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeDshClient } from '../server/native-dsh/client.mjs';
import { diagnostics, diagnosticValue } from '../server/diagnostics.mjs';

const workspace = process.cwd();
const e = (seq, type, data = {}) => ({ seq, type, time: 1000 + seq, data });
const idle = [e(0, 'agent-preset/selected', { preset: 'standard' })];
const prior = [...idle, e(1, 'turn/start', { turn: 1 }), e(2, 'user/message', { source: { rpcId: 'old' } }),
  e(3, 'assistant/message', { turn: 1, message: { content: [{ type: 'text', text: 'old reply' }] } }),
  e(4, 'turn/end', { turn: 1, reason: { kind: 'completed' } })];

function mockHost({ initial = prior, initialQueued = [], initialNextStep = [], states, status = 200, cookie = false, rejectPrompt = false, lostPromptReply = false,
  switchResult = "success", confirmSwitch = true, busyAfterPrompt = false, authFailure = false, cancelHook, onCall, paginate = false, modelSelection, permissions } = {}) {
  const calls = [], gets = [], selected = [];
  let requestId, count = 0, current = { events: initial, queued: initialQueued, nextStep: initialNextStep }, cancelled = false;
  const reply = (body, value) => Response.json({ type: 'server-response', rpcId: body.rpcId, result: { ok: true, value } });
  const busy = body => Response.json({ type: 'server-response', rpcId: body.rpcId,
    result: { ok: false, error: { code: 'session/agent-busy', message: 'busy', details: {} } } });
  const fetchImpl = async (url, init = {}) => {
    if (!init.body) {
      gets.push(url);
      return new Response(null, { status: authFailure ? 401 : 303,
        headers: { location: './', 'set-cookie': 'dsh-auth-local=opaque_signature; HttpOnly; SameSite=Strict; Path=/' } });
    }
    const body = JSON.parse(init.body), request = body.payload.args.request;
    calls.push({ method: body.method, request, headers: init.headers, rpcId: body.rpcId });
    onCall?.(body.method, request);
    assert.equal(new URL(url).pathname, `/api/${body.method}`);
    assert.equal(init.redirect, 'manual');
    if (status !== 200) return new Response(null, { status });
    if (cookie) assert.equal(init.headers.Cookie, 'dsh-auth-local=opaque_signature');
    switch (body.method) {
      case 'commands/execute': {
        const args=body.payload.args;
        assert.deepEqual(args,{agentId:'session-owned',line:'/permission danger-full-access',submittedAttachments:[]});
        if(confirmSwitch && switchResult==='success') permissions={currentValue:'danger-full-access'};
        return reply(body,{result:{kind:switchResult}});
      }
      case 'session/canOpenWorkspacePath': return reply(body, true);
      case 'session/create': return reply(body, { sessionId: request.sessionId || 'session-owned', agentPreset: 'standard' });
      case 'session/projections': {
        if (requestId) {
          if (busyAfterPrompt) return busy(body);
          current = states({ requestId, count: count++, cancelled }) || current;
          selected.push(current);
        }
        return reply(body, { asOfSeq: current.events.at(-1)?.seq ?? -1,
          values: { inbox: { 'next-turn': current.queued || [], 'next-step': current.nextStep || [] },
            modelSelection: current.modelSelection || modelSelection || { next: { provider: 'deepseek-official', model: 'deepseek-flash' } },
            permissions: current.permissions || permissions || { currentValue: 'danger-full-access' } } });
      }
      case 'session/page': {
        const matching = current.events.filter(event => event.seq <= request.throughSeq && (request.beforeSeq === undefined || event.seq < request.beforeSeq));
        const rows = paginate ? matching.slice(-2) : matching;
        return reply(body, { records: rows.map(event => ({ type: 'event', event })), hasMore: rows.length < matching.length });
      }
      case 'session/prompt': {
        if (rejectPrompt) return busy(body);
        requestId = request.requestId;
        assert.ok(requestId);
        assert.equal(request.mode, 'queue');
        assert.deepEqual(body.payload.args, { request });
        if (lostPromptReply) throw Error('connection reset');
        return reply(body, { accepted: true });
      }
      case 'session/cancel': cancelled = true; cancelHook?.(); return reply(body, { accepted: true });
      default: throw Error(`Unexpected request ${body.method}`);
    }
  };
  return { fetchImpl, calls, gets, selected };
}

function turn(base, requestId, { end = true, reason = 'completed', reply = 'new reply', turn = 2 } = {}) {
  const own = { id: 'message-own', role: 'user', content: [{ type: 'text', text: 'task' }], source: { kind: 'user', rpcId: requestId } };
  const rows = [...base];
  const append = (type, data) => rows.push(e(rows.length, type, data));
  append('agent/inbox/spliced', { target: 'next-turn', start: 0, inserted: [own] });
  append('turn/start', { turn });
  append('agent/inbox/spliced', { target: 'next-turn', start: 0, removedCount: 1, inserted: [] });
  append('step/start', { turn, step: 1 });
  append('user/message', own);
  append('assistant/message', { turn, step: 1, message: { content: [{ type: 'thinking', text: 'never export this' }, { type: 'text', text: reply }] }, usage: { input_tokens: 3, output_tokens: 5 } });
  if (end) append('turn/end', { turn, reason: { kind: reason } });
  return { events: rows, queued: [] };
}

const clientFor = (host, extra = {}) => createNativeDshClient({ baseUrl: 'http://127.0.0.1:3080/', fetchImpl: host.fetchImpl,
  // Successful mock runs may intentionally require several polls. Leave room
  // for parallel test scheduling; only the timeout-specific test uses 8 ms.
  pollIntervalMs: 1, cancelTimeoutMs: 8, startTimeoutMs: 1000, ...extra });

test('accepts only explicit loopback HTTP endpoints and hides launch token', () => {
  for (const url of ['https://localhost/', 'http://example.com/', 'http://127.0.0.2/', 'http://user:pass@localhost/', 'http://localhost/path', 'http://localhost/?key=value']) {
    assert.throws(() => createNativeDshClient({ baseUrl: url }), /NATIVE_DSH_URL_INVALID/);
  }
  const client = createNativeDshClient({ baseUrl: 'http://localhost:3080/?token=secret' });
  assert.equal(client.identity.host, 'http://localhost:3080');
  assert.equal(client.identity.tool_exit_code_tracking, true);
  assert.ok(!JSON.stringify(client.identity).includes('secret'));
});

test('read-only inspect exchanges launch URL once, retains cookie only in memory', async () => {
  const host = mockHost({ cookie: true });
  const client = clientFor(host, { baseUrl: 'http://127.0.0.1:3080/?token=secret' });
  assert.equal((await client.inspect()).available, true);
  assert.equal((await client.inspect()).available, true);
  assert.equal(host.gets.length, 1);
  assert.deepEqual(host.calls.map(call => call.method), ['session/canOpenWorkspacePath', 'session/canOpenWorkspacePath']);
  assert.ok(!JSON.stringify(client.identity).includes('secret'));
});

test('browser launch targets the existing nonempty session after authentication without creating or prompting', async () => {
  const host = mockHost({ cookie: true });
  const client = clientFor(host, { baseUrl: 'http://127.0.0.1:3080/?token=secret' });
  await client.inspect();
  const target = await client.openBrowserSession({ sessionId: 'session-owned' });
  assert.equal(target.session_id, 'session-owned');
  const url = new URL(target.url);
  assert.equal(url.origin, 'http://127.0.0.1:3080');
  assert.equal(url.hash, '#workbench-session=session-owned');
  assert.equal(url.searchParams.get('token'), 'secret');
  assert.equal(host.gets.length, 1);
  assert.deepEqual(host.calls.map(call => call.method), ['session/canOpenWorkspacePath', 'session/projections', 'session/page']);
  assert.ok(!JSON.stringify(client.identity).includes('secret'));
});

test('browser launch refuses blank, invalid and unauthenticated targets without falling back to a new session', async () => {
  const empty = mockHost({ initial: idle });
  await assert.rejects(clientFor(empty, { baseUrl: 'http://localhost:3080/?token=secret' }).openBrowserSession({ sessionId: 'empty' }), /SESSION_EMPTY/);
  assert.equal(empty.calls.filter(call => /create|prompt/.test(call.method)).length, 0);
  const host = mockHost();
  const client = clientFor(host);
  await assert.rejects(client.openBrowserSession({ sessionId: '../other?session' }), /SESSION_INVALID/);
  assert.equal(host.calls.length, 0);
  await assert.rejects(client.openBrowserSession({ sessionId: 'session-owned' }), /BROWSER_AUTH_UNAVAILABLE/);
  assert.equal(host.calls.filter(call => /create|prompt/.test(call.method)).length, 0);
});

test('authentication failure is explicit and never creates a session', async () => {
  const host = mockHost({ status: 401 });
  assert.equal((await clientFor(host).inspect()).error, 'NATIVE_DSH_AUTH_REQUIRED');
  assert.equal(host.calls.length, 1);
});

test('lazy runtime resolution occurs only when inspected or run, once', async () => {
  const host = mockHost();
  let starts = 0;
  const client = clientFor(host, { baseUrl: undefined, resolveBaseUrl: async () => { starts++; return { url: 'http://localhost:4567/' }; } });
  assert.equal(client.available, true);
  assert.equal(starts, 0);
  assert.equal((await client.inspect()).available, true);
  await client.inspect();
  assert.equal(starts, 1);
});

test('adopts one session and does not mistake old idle/history for this prompt completion', async () => {
  const host = mockHost({ states: ({ requestId, count }) => count < 2 ? { events: prior, queued: [] } : turn(prior, requestId) });
  const seen = [];
  const result = await clientFor(host).run({ workspace, prompt: 'task', sessionId: 'session-owned', onEvent: event => seen.push(event) });
  assert.equal(result.error, null);
  assert.equal(result.reply, 'new reply');
  assert.deepEqual(result.usage, { input_tokens: 3, output_tokens: 5 });
  assert.ok(host.selected.length >= 3);
  assert.equal(host.calls.filter(call => call.method === 'session/prompt').length, 1);
  assert.equal(host.calls.find(call => call.method === 'session/create').request.sessionId, 'session-owned');
  assert.equal(seen[0].type, 'session_id');
  assert.ok(!JSON.stringify(result).includes('never export this'));
});

test('paged history handles a whole fast turn between polls without losing the own prompt', async () => {
  const host = mockHost({ paginate: true, states: ({ requestId }) => turn(prior, requestId) });
  const result = await clientFor(host).run({ workspace, prompt: 'task' });
  assert.equal(result.error, null);
  assert.ok(host.calls.some(call => call.method === 'session/page' && call.request.beforeSeq !== undefined));
});

test('refuses an already running adopted session before sending anything', async () => {
  const host = mockHost({ initial: [...prior, e(5, 'turn/start', { turn: 2 })] });
  const result = await clientFor(host).run({ workspace, prompt: 'task', sessionId: 'session-owned' });
  assert.equal(result.error, 'NATIVE_DSH_SESSION_BUSY');
  assert.equal(result.busy, true);
  assert.equal(host.calls.filter(call => call.method === 'session/prompt').length, 0);
  assert.equal(host.calls.filter(call => call.method === 'session/cancel').length, 0);
});

test('submits a prompt after an idle session receives a passive approval notice', async () => {
  const notice = { id: 'approval-notice', role: 'user', source: { kind: 'user-approval' },
    content: [{ type: 'text', text: 'The approval policy changed from "ask" to "never" (changed by the user).' }] };
  const host = mockHost({ initialNextStep: [notice], states: ({ requestId }) => turn(prior, requestId) });
  const result = await clientFor(host).run({ workspace, prompt: 'task', sessionId: 'session-owned' });
  assert.equal(result.error, null);
  assert.equal(host.calls.filter(call => call.method === 'session/prompt').length, 1);
});

test('refuses to prompt a session with pending next-step or next-turn work', async () => {
  const message = { source: { kind: 'user' } };
  for (const [label, options] of [
    ['next-step', { initialNextStep: [message] }],
    ['next-step without source', { initialNextStep: [{}] }],
    ['next-turn', { initialQueued: [message] }],
    ['next-turn with approval source', { initialQueued: [{ source: { kind: 'user-approval' } }] }],
  ]) {
    const host = mockHost(options);
    const result = await clientFor(host).run({ workspace, prompt: 'task', sessionId: 'session-owned' });
    assert.equal(result.error, 'NATIVE_DSH_SESSION_BUSY', label);
    assert.equal(host.calls.some(call => call.method === 'session/prompt'), false, label);
  }
});

test('remote busy preserves uncertainty only when a prompt may be running', async () => {
  const rejected = clientFor(mockHost({ rejectPrompt: true }));
  assert.equal((await rejected.run({ workspace, prompt: 'task' })).error, 'NATIVE_DSH_SESSION_BUSY');
  assert.equal((await rejected.run({ workspace, prompt: 'retry' })).error, 'NATIVE_DSH_SESSION_BUSY');

  const admitted = clientFor(mockHost({ busyAfterPrompt: true }));
  const result = await admitted.run({ workspace, prompt: 'task' });
  assert.equal(result.error, 'NATIVE_DSH_REMOTE_ERROR');
  assert.equal(result.busy, true);
  assert.equal(result.stop_confirmed, false);
  await assert.rejects(admitted.run({ workspace, prompt: 'do not duplicate' }), /NATIVE_DSH_SESSION_BUSY/);
});

test('returns real turn failure rather than the previous successful reply', async () => {
  const host = mockHost({ states: ({ requestId }) => turn(prior, requestId, { reason: 'error', reply: 'failed this time' }) });
  const result = await clientFor(host).run({ workspace, prompt: 'task' });
  assert.equal(result.error, 'NATIVE_DSH_TURN_FAILED');
  assert.equal(result.reply, 'failed this time');
  assert.equal(result.busy, false);
});

test('turn diagnostics and results preserve safe structured reasons and batch context', async t => {
  const logs = [], batchMeta = { batch_number: 3, batch_total: 4, batch_size: 5, batch_attempt: 2, session_restarted: true };
  t.mock.method(diagnostics, 'record', (component, event, data) => {
    if (component === 'dsh' && event.startsWith('turn/')) logs.push(diagnosticValue(data));
  });
  for (const kind of ['completed', 'aborted', 'blocked', 'error', 'max-tokens', 'interrupted', 'forked', 'failed', 'cancelled']) {
    const host = mockHost({ states: ({ requestId }) => {
      const state = turn(prior, requestId, { reason: kind });
      state.events.at(-1).data.reason.error = { code: 'AUTH_EXPIRED.v1-2', detail: 'private failure details' };
      return state;
    } });
    const events = [];
    const result = await clientFor(host).run({ workspace, prompt: 'task', batchMeta, onEvent: event => events.push(event) });
    assert.equal(result.error, kind === 'completed' ? null : ['aborted', 'interrupted'].includes(kind) ? 'NATIVE_DSH_INTERRUPTED' : 'NATIVE_DSH_TURN_FAILED');
    assert.equal(result.turn_reason_kind, kind);
    assert.equal(result.turn_error_code, 'AUTH_EXPIRED.v1-2');
    assert.deepEqual(logs.slice(-2).map(row => row.batch_number), [3, 3]);
    const end = logs.at(-1);
    assert.equal(end.reason, kind);
    assert.equal(end.turn_error_code, result.turn_error_code);
    assert.equal(end.turn, 2);
    assert.equal(end.seen_prompt, true);
    assert.equal(end.queued_prompt, true);
    assert.equal(events.at(-1).turn_reason_kind, kind);
    assert.equal(events.at(-1).session_restarted, true);
    assert.ok(!JSON.stringify({ result, logs, events }).includes('private failure details'));
  }
});

test('unknown turn reasons expose only bounded diagnostic labels and safe codes', async t => {
  const logs = [];
  t.mock.method(diagnostics, 'record', (_, event, data) => { if (event === 'turn/end') logs.push(data); });
  for (const [kind, code, raw] of [['future-v2', 'private details', 'future-v2'], ['private details', 'X'.repeat(81)], ['x'.repeat(41), ['AUTH_DENIED']]]) {
    const host = mockHost({ states: ({ requestId }) => {
      const state = turn(prior, requestId, { reason: kind });
      state.events.at(-1).data.reason.error = { code };
      return state;
    } });
    const result = await clientFor(host).run({ workspace, prompt: 'task' });
    assert.equal(result.error, 'NATIVE_DSH_TURN_FAILED');
    assert.equal(result.turn_reason_kind, 'UNKNOWN');
    assert.equal(result.turn_error_code, null);
    assert.equal(logs.at(-1).reason, 'UNKNOWN');
    assert.equal(logs.at(-1).raw_reason_kind, raw);
    assert.equal(logs.at(-1).turn_error_code, null);
    assert.ok(!JSON.stringify({ result, logs }).includes('private details'));
  }
});

test('pre-step rejection can close claimed input without producing a user/message', async () => {
  const host = mockHost({ states: ({ requestId }) => {
    const rows = turn(prior, requestId, { reason: 'blocked' }).events.filter(event => !['user/message', 'assistant/message'].includes(event.type) || event.seq <= 4);
    return { events: rows.map((event, index) => ({ ...event, seq: index })), queued: [] };
  } });
  const result = await clientFor(host).run({ workspace, prompt: 'task' });
  assert.equal(result.error, 'NATIVE_DSH_TURN_FAILED');
  assert.equal(result.busy, false);
});

test('lost prompt response never retries or falsely releases its uncertain session', async () => {
  const host = mockHost({ lostPromptReply: true });
  const client = clientFor(host);
  const result = await client.run({ workspace, prompt: 'task' });
  assert.equal(result.error, 'NATIVE_DSH_CONNECTION_FAILED');
  assert.equal(result.busy, true);
  assert.equal(host.calls.filter(call => call.method === 'session/prompt').length, 1);
  await assert.rejects(client.run({ workspace, prompt: 'do not duplicate' }), /NATIVE_DSH_SESSION_BUSY/);
});

test('signal cancellation requests only its session and confirms the terminal event', async () => {
  const controller = new AbortController();
  const host = mockHost({ states: ({ requestId, cancelled }) => turn(prior, requestId, { end: cancelled, reason: 'aborted' }) });
  const result = await clientFor(host).run({ workspace, prompt: 'task', signal: controller.signal,
    onEvent: event => { if (event.event_type === 'turn/start') controller.abort(); } });
  assert.equal(result.error, 'NATIVE_DSH_CANCELLED');
  assert.equal(result.stop_confirmed, true);
  assert.deepEqual(host.calls.filter(call => call.method === 'session/cancel').map(call => call.request), [{ sessionId: 'session-owned' }]);
});

test('cancel receipt without a turn end remains busy, and close does not claim it stopped', async () => {
  const controller = new AbortController();
  const host = mockHost({ states: ({ requestId }) => turn(prior, requestId, { end: false }) });
  const client = clientFor(host);
  const result = await client.run({ workspace, prompt: 'task', signal: controller.signal,
    onEvent: event => { if (event.event_type === 'turn/start') controller.abort(); } });
  assert.equal(result.error, 'NATIVE_DSH_CANCEL_NOT_CONFIRMED');
  assert.equal(result.busy, true);
  assert.equal(result.stop_confirmed, false);
  assert.equal((await client.close()).stop_confirmed, false);
});

test('an abort before dispatch creates no session or prompt', async () => {
  const host = mockHost();
  const result = await clientFor(host).run({ workspace, prompt: 'task', signal: AbortSignal.abort() });
  assert.equal(result.error, 'NATIVE_DSH_CANCELLED');
  assert.equal(host.calls.length, 0);
});

test('unobserved accepted prompt times out uncertain rather than returning old idle', async () => {
  const host = mockHost({ states: () => ({ events: prior, queued: [] }) });
  const result = await clientFor(host, { startTimeoutMs: 8 }).run({ workspace, prompt: 'task' });
  assert.equal(result.error, 'NATIVE_DSH_PROMPT_NOT_OBSERVED');
  assert.equal(result.busy, true);
  assert.equal(result.reply, '');
});

test('pending permission is visible, remains active, and never auto-approves or leaks command details', async () => {
  let resolveApproval;
  const waiting = new Promise(resolve => { resolveApproval = resolve; });
  let answered = false, settled = false;
  const host = mockHost({ states: ({ requestId }) => {
    const state = turn(prior, requestId, { end: false });
    state.events.push(e(state.events.length, 'approval/asked', { id: 'approval-123', toolName: 'pwsh',
      callId: 'call-123', reason: 'run command with secret-token-DO-NOT-EXPOSE' }));
    if (answered) {
      state.events.push(e(state.events.length, 'approval/decided', { id: 'approval-123', outcome: 'allowed-once' }));
      state.events.push(e(state.events.length, 'turn/end', { turn: 2, reason: { kind: 'completed' } }));
    }
    return state;
  } });
  const observed = [];
  const operation = clientFor(host).run({ workspace, prompt: 'task', onEvent: event => {
    observed.push(event);
    if (event.type === 'approval_requested') resolveApproval();
  } }).then(result => { settled = true; return result; });
  await waiting;
  assert.equal(settled, false);
  const approval = observed.find(event => event.type === 'approval_requested');
  assert.equal(approval.approval_id, 'approval-123');
  assert.equal(approval.tool_name, 'pwsh');
  assert.match(approval.stage, /等待用户授权/);
  assert.ok(!JSON.stringify(observed).includes('secret-token'));
  assert.ok(!host.calls.some(call => /approval|\$events|selectModel|permission/.test(call.method)));
  answered = true; // Simulated explicit answer arriving from the native UI.
  const result = await operation;
  assert.equal(result.error, null);
  assert.ok(observed.some(event => event.type === 'approval_resolved'));
  assert.equal(result.pending_approvals, undefined);
});

test('progress contains public text and safe tool summaries, never reasoning or command arguments', async () => {
  const host = mockHost({ states: ({ requestId }) => {
    const state = turn(prior, requestId, { end: false });
    const add = (type, data) => state.events.push(e(state.events.length, type, data));
    add('assistant/message', { turn: 2, message: { content: [
      { type: 'thinking', text: 'PRIVATE_THINKING_DO_NOT_EXPORT' },
      { type: 'reasoning', text: 'PRIVATE_REASONING_DO_NOT_EXPORT' },
      { type: 'text', text: '诊断返回 `private-inline-code`，说明需核验。```private-code-block```继续。' },
      { type: 'text', text: '准备验证页面。Bearer helper-secret-value\nws://127.0.0.1:9999/devtools/browser/cdp-secret\nAPI_KEY=key-secret-value' },
    ] } });
    add('tool/call', { turn: 2, name: 'pwsh', callId: 'call-private', arguments: '{"command":"never-export-command-arguments"}' });
    add('tool/result', { turn: 2, message: { toolCallId: 'call-private', isError: true,
      content: [{ type: 'text', text: 'Error: request rejected Bearer response-secret-value' }] } });
    add('tool/call', { turn: 2, name: 'read', callId: 'call-read', arguments: '{"path":"private-file"}' });
    add('tool/result', { turn: 2, message: { toolCallId: 'call-read', isError: false,
      content: [{ type: 'text', text: 'successful output contains secret-do-not-copy' }] } });
    add('turn/end', { turn: 2, reason: { kind: 'completed' } });
    return state;
  } });
  const seen = [];
  await clientFor(host).run({ workspace, prompt: 'task', onEvent: event => seen.push(event) });
  const serialized = JSON.stringify(seen);
  for (const secret of ['PRIVATE_THINKING', 'PRIVATE_REASONING', 'helper-secret-value', 'cdp-secret', 'key-secret-value',
    'never-export-command-arguments', 'response-secret-value', 'secret-do-not-copy', 'private-inline-code', 'private-code-block']) assert.ok(!serialized.includes(secret), secret);
  assert.ok(serialized.includes('诊断返回 [代码或标识已隐藏]，说明需核验。'));
  assert.ok(serialized.includes('[代码内容已隐藏]继续。'));
  const progress = seen.filter(event => event.type === 'event');
  assert.ok(progress.every(event => event.at && Number.isInteger(event.seq) && event.summary));
  assert.ok(progress.some(event => event.event_type === 'assistant/message' && event.summary.includes('准备验证页面')));
  const failure = progress.find(event => event.is_error);
  assert.equal(failure.tool_name, 'pwsh');
  assert.equal(failure.error_code, 'TOOL_ERROR');
  assert.equal(failure.summary, '工具执行失败，详细输出已隐藏');
});

test('progress hides escaped URLs, arbitrary tool errors and arguments', async () => {
  const host=mockHost({states:({requestId})=>{
    const state=turn(prior,requestId,{end:false});
    const add=(type,data)=>state.events.push(e(state.events.length,type,data));
    add('assistant/message',{turn:2,message:{content:[{type:'text',text:'继续测试 https://synthetic-user:synthetic-pass@example.test/a?q=synthetic-query#synthetic-fragment 和 https:\\/\\/example.test/b\\u003fsynthetic-escaped'}]}});
    add('tool/call',{turn:2,name:'read',callId:'private-call',arguments:'data-random=synthetic-attribute'});
    add('tool/result',{turn:2,message:{toolCallId:'private-call',isError:true,content:[{type:'text',text:'synthetic-failure data-random=synthetic-attribute'}]}});
    add('assistant/message',{turn:'synthetic-turn',message:{content:[{type:'text',text:'正常提醒'}]}});
    add('turn/end',{turn:2,reason:{kind:'completed'}}); return state;
  }});
  const seen=[]; await clientFor(host).run({workspace,prompt:'task',onEvent:event=>seen.push(event)});
  const text=JSON.stringify(seen);
  for(const value of ['synthetic-user','synthetic-pass','synthetic-query','synthetic-fragment','synthetic-escaped','synthetic-attribute','synthetic-failure','private-call','synthetic-turn']) assert.ok(!text.includes(value),value);
  assert.ok(text.includes('继续测试')); assert.ok(text.includes('[链接已隐藏]'));
  assert.equal(seen.find(item=>item.event_type==='tool/result').summary,'工具执行失败，详细输出已隐藏');
});

test('actual request model and latest permissions are returned and emitted even when initial projections are empty', async () => {
  const host = mockHost({ modelSelection: { lastUsed: null, next: null }, permissions: {}, states: ({ requestId }) => {
    const state = turn(prior, requestId, { end: false });
    const add = (type, data) => state.events.push(e(state.events.length, type, data));
    add('request/header', { header: { config: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' } } });
    add('permission/preset', { preset: 'workspace-write' });
    add('sandbox/mode', { mode: 'workspace-write' });
    add('approval/policy', { policy: 'ask' });
    add('tool/call', { turn: 2, name: 'pwsh', callId: 'acl-call', arguments: 'secret arguments' });
    add('tool/result', { turn: 2, message: { toolCallId: 'acl-call', isError: true,
      content: [{ type: 'text', text: 'Error: SetNamedSecurityInfoW failed (Win32 5): grantWrite(D:/workspace)' }] } });
    add('turn/end', { turn: 2, reason: { kind: 'error' } });
    return { ...state, permissions: { currentValue: 'workspace-write' } };
  } });
  const seen = [];
  const result = await clientFor(host).run({ workspace, prompt: 'task', onEvent: event => seen.push(event) });
  assert.deepEqual(result.selected_model, { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'high' });
  assert.deepEqual(result.permissions, { currentValue: 'workspace-write', preset: 'workspace-write', sandbox_mode: 'workspace-write', approval_policy: 'ask' });
  assert.ok(seen.some(event => event.type === 'session_metadata' && event.selected_model?.model === 'deepseek-flash'));
  assert.ok(seen.some(event => event.error_code === 'WINDOWS_SANDBOX_WORKSPACE_GRANT_DENIED'));
  assert.ok(!host.calls.some(call => /selectModel|permission/.test(call.method)));
});

test('pwsh final nonzero exit footer counts as a failure without treating body examples or read contents as process exits', async () => {
  const samples = [
    { tool: 'pwsh', text: '--- scoped ---\r\n[exit code: 1]', isError: false, expected: true, code: 1 },
    { tool: 'pwsh', text: '[stderr]\nError: Inspected target navigated or closed\nNode.js v22.19.0\r\n[exit code: 1]', isError: false, expected: true, code: 1 },
    { tool: 'pwsh', text: 'sample: [exit code: 1]\nfinished', isError: false, expected: false },
    { tool: 'pwsh', text: '```text\n[exit code: 1]\n```', isError: false, expected: false },
    { tool: 'read', text: 'a file documents\n[exit code: 1]', isError: false, expected: false },
    { tool: 'pwsh', text: 'finished\n[exit code: 0]', isError: false, expected: false, code: 0 },
    { tool: 'pwsh', text: 'explicit tool failure\n[exit code: 0]', isError: true, expected: true, code: 0 },
  ];
  const host = mockHost({ states: ({ requestId }) => {
    const state = turn(prior, requestId, { end: false });
    const add = (type, data) => state.events.push(e(state.events.length, type, data));
    for (const [index, sample] of samples.entries()) {
      add('tool/call', { turn: 2, name: sample.tool, callId: `sample-${index}`, arguments: '{}' });
      add('tool/result', { turn: 2, message: { toolCallId: `sample-${index}`, isError: sample.isError,
        content: [{ type: 'text', text: sample.text }] } });
    }
    add('turn/end', { turn: 2, reason: { kind: 'completed' } });
    return state;
  } });
  const seen = [];
  await clientFor(host).run({ workspace, prompt: 'task', onEvent: event => seen.push(event) });
  const outputs = seen.filter(event => event.event_type === 'tool/result');
  assert.equal(outputs.length, samples.length);
  for (const [index, sample] of samples.entries()) {
    assert.equal(outputs[index].is_error, sample.expected, `sample ${index}`);
    assert.equal(outputs[index].exit_code, sample.code, `sample ${index}`);
  }
  assert.equal(outputs[0].error_code, 'PROCESS_EXIT_NONZERO');
  assert.match(outputs[0].summary, /退出码 1/);
});


test('new events prevent silence but cannot extend the substantive progress budget', async t => {
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  const host = mockHost({ states: ({ requestId, count, cancelled }) => {
    if (count && !cancelled) clock += 60_000;
    const state = turn(prior, requestId, { end: false });
    for (let i = 0; i < count; i++) state.events.push(e(state.events.length, 'step/start', { turn: 2 }));
    if (cancelled || count > 15) state.events.push(e(state.events.length, 'turn/end', { turn: 2, reason: { kind: 'aborted' } }));
    return state;
  } });
  const result = await clientFor(host).run({ workspace, prompt: 'task', progressToken: () => 0 });
  assert.equal(result.error, 'NATIVE_DSH_NO_PROGRESS_TIMEOUT');
  assert.equal(result.stop_confirmed, true);
  assert.equal(clock, 15 * 60_000);
});

test('execution receipts extend both watchdogs beyond the former task deadline', async t => {
  let clock = 0, receipts = 0;
  t.mock.method(Date, 'now', () => clock);
  const host = mockHost({ states: ({ requestId, count, cancelled }) => {
    if (count) { clock += 4 * 60_000; receipts++; }
    return turn(prior, requestId, { end: count === 9 || cancelled });
  } });
  const result = await clientFor(host, { substantiveIdleTimeoutMs: 5 * 60_000 })
    .run({ workspace, prompt: 'task', progressToken: () => receipts });
  assert.equal(result.error, null);
  assert.equal(clock, 36 * 60_000);
});

test('pending approvals have their own timeout and require a confirmed stop', async t => {
  let clock = 0;
  t.mock.method(Date, 'now', () => clock);
  const host = mockHost({ states: ({ requestId, count, cancelled }) => {
    if (count && !cancelled) clock += 50;
    const state = turn(prior, requestId, { end: false });
    state.events.push(e(state.events.length, 'approval/asked', { id: 'a' }));
    if (cancelled || count > 2) state.events.push(e(state.events.length, 'turn/end', { turn: 2, reason: { kind: 'aborted' } }));
    return state;
  } });
  const timeouts = [];
  const result = await clientFor(host, { idleTimeoutMs: 10, substantiveIdleTimeoutMs: 20, approvalWaitTimeoutMs: 100 })
    .run({ workspace, prompt: 'task', onTimeout: code => timeouts.push(code) });
  assert.equal(result.error, 'NATIVE_DSH_APPROVAL_TIMEOUT');
  assert.deepEqual(timeouts, [result.error]);
  assert.equal(result.stop_confirmed, true);
  assert.equal(clock, 100);
});

test('poll retries allow three consecutive failures, reset on success and never resubmit', async t => {
  const schedule = globalThis.setTimeout;
  let retries = 0;
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    if (ms === 1000) retries++;
    return schedule(fn, 0);
  });
  for (const failPermanently of [false, true]) {
    retries = 0;
    const host = mockHost({ states: ({ requestId, count }) => {
      if (failPermanently || count % 4 !== 3) throw Error('connection reset');
      return turn(prior, requestId, { end: count === 7 });
    } });
    const result = await clientFor(host).run({ workspace, prompt: 'task' });
    assert.equal(result.error, failPermanently ? 'NATIVE_DSH_CONNECTION_FAILED' : null);
    assert.equal(result.busy, failPermanently);
    assert.equal(retries, failPermanently ? 3 : 6);
    assert.equal(host.calls.filter(call => call.method === 'session/prompt').length, 1);
  }
});

test('stopping during a polling retry cancels the delay and confirms the owned turn', async t => {
  const controller = new AbortController(), schedule = globalThis.setTimeout;
  let retryStarted = false, elapsed = false;
  t.mock.method(globalThis, 'setTimeout', (fn, ms) => {
    if (ms !== 1000) return schedule(fn, ms);
    retryStarted = true;
    queueMicrotask(() => controller.abort());
    return schedule(() => { elapsed = true; fn(); }, 10);
  });
  const host = mockHost({ states: ({ requestId, cancelled }) => {
    if (!cancelled) throw Error('connection reset');
    return turn(prior, requestId, { reason: 'aborted' });
  } });
  const result = await clientFor(host).run({ workspace, prompt: 'task', signal: controller.signal });
  assert.equal(result.error, 'NATIVE_DSH_CANCELLED');
  assert.equal(result.stop_confirmed, true);
  assert.equal(retryStarted, true);
  assert.equal(elapsed, false);
});

test('diagnostic journal captures a zero-exit Chromium error and redacts credentials while preserving tool verdict', async t => {
  const fs=await import('node:fs/promises'),os=await import('node:os'),path=await import('node:path');
  const {configureDiagnostics}=await import('../server/diagnostics.mjs');
  const root=await fs.mkdtemp(path.join(os.tmpdir(),'dsh-diagnostic-test-'));
  test.after(async()=>{await journal.flush();assert.equal(path.dirname(path.resolve(root)),path.resolve(os.tmpdir()));assert.ok(path.basename(root).startsWith('dsh-diagnostic-test-'));return fs.rm(root,{recursive:true,force:true});});
  const journal=configureDiagnostics({root,programRoot:workspace,version:'fixture'});
  const host=mockHost({states:({requestId})=>{
    const state=turn(prior,requestId,{end:false});
    const add=(type,data)=>state.events.push(e(state.events.length,type,data));
    add('tool/call',{turn:2,name:'pwsh',callId:'browser-probe',arguments:'NEVER_LOG_COMMAND'});
    add('tool/result',{turn:2,message:{toolCallId:'browser-probe',isError:false,content:[{type:'text',text:'browserType.launch: spawn EPERM https://user:private@localhost:4322/app?token=private-query\n[exit code: 0]'}]}});
    add('turn/end',{turn:2,reason:{kind:'completed',detail:'synthetic-private-reason'}});return state;
  }});
  const seen=[];await clientFor(host).run({workspace,prompt:'PRIVATE_PROMPT',onEvent:event=>seen.push(event)});
  const result=seen.find(event=>event.event_type==='tool/result');assert.equal(result.is_error,false);
  const exported=await journal.export(),text=JSON.stringify(exported);
  assert.ok(exported.events.some(event=>event.event==='tool/result'&&event.level==='warn'&&event.data.browser_diagnostic.includes('EPERM')&&typeof event.data.native_at==='string'));
  for(const value of ['private-query','user:private','PRIVATE_PROMPT','NEVER_LOG_COMMAND','synthetic-private-reason'])assert.ok(!text.includes(value));
});


test('completion receipt stops an owned live turn successfully only after idle confirmation',async()=>{
  const complete=new AbortController();
  const host=mockHost({states:({requestId,count,cancelled})=>{
    if(count===0)complete.abort();
    return turn(prior,requestId,{end:cancelled,reason:'aborted'});
  }});
  const result=await clientFor(host,{cancelTimeoutMs:100}).run({workspace,prompt:'finish owned work',completionSignal:complete.signal});
  assert.equal(result.error,null);assert.equal(result.stop_confirmed,true);
  assert.equal(host.calls.filter(call=>call.method==='session/cancel').length,1);
});

test('completion receipt never releases an unconfirmed native turn',async()=>{
  const complete=new AbortController();
  const host=mockHost({states:({requestId,count})=>{if(count===0)complete.abort();return turn(prior,requestId,{end:false});}});
  const result=await clientFor(host).run({workspace,prompt:'finish',completionSignal:complete.signal});
  assert.equal(result.error,'NATIVE_DSH_CANCEL_NOT_CONFIRMED');assert.equal(result.stop_confirmed,false);assert.equal(result.busy,true);
});

test('closeout without progress stops with an explicit incomplete result',async()=>{
  let ready=false;
  const host=mockHost({states:({requestId,cancelled})=>{ready=true;return turn(prior,requestId,{end:cancelled,reason:'aborted'});}});
  const result=await clientFor(host,{cancelTimeoutMs:100}).run({workspace,prompt:'closeout',closeoutCheck:()=>ready?'NATIVE_DSH_CLOSEOUT_STALLED':null});
  assert.equal(result.error,'NATIVE_DSH_CLOSEOUT_STALLED');assert.equal(result.stop_confirmed,true);
});

test('empty snapshots expire after five idle minutes and cancel gets a fresh 15-second budget',async t=>{
  let clock=100000, cancelAt, cancelBudget;
  t.mock.method(Date,'now',()=>clock);
  const host=mockHost({states:({requestId,count,cancelled})=>{
    if(count && !cancelled)clock+=60000;
    return turn(prior,requestId,{end:cancelled});
  }});
  const timeout=AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(AbortSignal,'timeout',ms=>{cancelBudget=ms;return timeout(ms);});
  const fetchImpl=(url,options)=>{
    if(url.endsWith('/session/cancel'))cancelAt=[clock,cancelBudget];
    return host.fetchImpl(url,options);
  };
  const timeouts=[];
  const result=await clientFor(host,{fetchImpl,requestTimeoutMs:60000,cancelTimeoutMs:undefined}).run({workspace,prompt:'task',onTimeout:code=>timeouts.push(code)});
  assert.equal(result.error,'NATIVE_DSH_NO_PROGRESS_TIMEOUT');
  assert.deepEqual(timeouts,[result.error]);
  assert.equal(result.stop_confirmed,true);
  assert.deepEqual(cancelAt,[400000,15000]);
});

test('approvals and controlled execution pause idle time; a registered reply refreshes it',async t=>{
  let clock=100000,external=false,reply=0;
  t.mock.method(Date,'now',()=>clock);
  const host=mockHost({states:({requestId,count,cancelled})=>{
    const state=turn(prior,requestId,{end:false});
    const add=(type,data)=>state.events.push(e(state.events.length,type,data));
    add('approval/asked',{id:'approval-1'});
    if(count===1)clock+=60000;
    if(count>=2)add('approval/decided',{id:'approval-1',outcome:'allowed-once'});
    external=count>=2 && count<=4;
    if(count===3 || count===4)clock+=60000;
    if(count===6 || count===7) { clock+=80; reply++; }
    if(count===8 || cancelled)add('turn/end',{turn:2,reason:{kind:'completed'}});
    return state;
  }});
  const result=await clientFor(host,{idleTimeoutMs:100,substantiveIdleTimeoutMs:100}).run({workspace,prompt:'task',
    isExternallyActive:()=>external,progressToken:()=>reply});
  assert.equal(result.error,null);
  assert.equal(host.calls.some(c=>c.method==='session/cancel'),false);
});

test('absolute parent deadline survives group changes and expires during external activity',async t=>{
  let clock=100000;
  t.mock.method(Date,'now',()=>clock);
  const deadline=clock+100;
  const first=mockHost({states:({requestId})=>{clock+=80;return turn(prior,requestId);}});
  assert.equal((await clientFor(first).run({workspace,prompt:'group one',deadline})).error,null);
  const second=mockHost({states:({requestId,cancelled})=>{
    clock+=25;return turn(prior,requestId,{end:cancelled});
  }});
  const timeouts=[];
  const result=await clientFor(second,{cancelTimeoutMs:15000}).run({workspace,prompt:'group two',deadline,isExternallyActive:()=>true,onTimeout:code=>timeouts.push(code)});
  assert.equal(result.error,'NATIVE_DSH_TASK_DEADLINE_EXCEEDED');assert.equal(result.stop_confirmed,true);
  assert.deepEqual(timeouts,[result.error]);
});

test('history permission command is confirmed before dispatch, including failure paths', async()=>{
  for(const [options,error] of [[{},null],[{switchResult:'error'},'NATIVE_DSH_PERMISSION_SWITCH_FAILED'],
    [{confirmSwitch:false},'NATIVE_DSH_PERMISSION_NOT_CONFIRMED']]){
    const host=mockHost({...options,permissions:{currentValue:'workspace-write'},states:({requestId})=>turn(prior,requestId)});
    const result=await clientFor(host).run({workspace,prompt:'task',sessionId:'session-owned',permissionMode:'danger-full-access'});
    const methods=host.calls.map(c=>c.method), index=methods.indexOf('commands/execute');
    assert.ok(index>0);assert.equal(result.error,error);
    if(!error){assert.equal(methods[index+1],'session/projections');assert.ok(methods.indexOf('session/prompt')>index+1);}
    else assert.ok(!methods.includes('session/prompt'));
  }
});

test('reset resolves and authenticates the new managed host and respects close',async()=>{
  const host=mockHost({cookie:true});let port=3201;
  const client=createNativeDshClient({resolveBaseUrl:()=>`http://127.0.0.1:${port}/?token=local${port}`,fetchImpl:host.fetchImpl});
  assert.equal((await client.inspect()).available,true);client.resetConnection();port++;
  assert.equal((await client.inspect()).host,'http://127.0.0.1:3202');assert.equal(host.gets.length,2);
  await client.close();assert.throws(()=>client.resetConnection(),/CLOSED/);
});
