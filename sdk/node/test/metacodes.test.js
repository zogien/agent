'use strict';
// End-to-end tests of the Node package against the real AgentCore library and
// the addon in prebuilds/. Without them the suite skips, unless
// METACODES_NODE_SDK_REQUIRE_LIB=1, which CI sets so a missing build fails.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { Worker } = require('node:worker_threads');
const { execFile, execFileSync, spawn, spawnSync } = require('node:child_process');
const { promisify } = require('node:util');
const { once } = require('node:events');
const { createHash } = require('node:crypto');

const metacodes = require('..');
const { lastToolResult, startMockProvider } = require('./mock_provider');

const addon = path.join(__dirname, '..', 'prebuilds', `${process.platform}-${process.arch}`, 'metacodes.node');
const available = fs.existsSync(addon) && metacodes.candidateLibraryPaths().some((candidate) => fs.existsSync(candidate));
const skip = !available && process.env.METACODES_NODE_SDK_REQUIRE_LIB !== '1'
  ? 'addon or AgentCore library not built; see README.md'
  : false;

function workspace(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'metacodes-node-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

async function withProvider(t, script) {
  const provider = await startMockProvider(script);
  t.after(() => provider.close());
  return provider;
}

function open(t, runtimeOptions, provider, root, sessionOptions = {}) {
  const runtime = new metacodes.Runtime(runtimeOptions);
  t.after(() => runtime.close());
  const session = runtime.session('mock-model', {
    baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root, ...sessionOptions,
  });
  return { runtime, session };
}

for (const scenario of ['saved-sessions', 'no-root']) {
  test('transcript and runtime settings: ' + scenario, { skip }, async t => {
    const cwd = workspace(t);
    const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, CODEX_HOME: cwd,
      CLAUDE_CONFIG_DIR: cwd, XDG_CONFIG_HOME: cwd, APPDATA: cwd, LOCALAPPDATA: cwd,
      METACODES_AGENTCORE_LIB: metacodes.candidateLibraryPaths().find(p => fs.existsSync(p)) };
    delete env.METACODES_HOME;
    await promisify(execFile)(process.execPath, [path.join(__dirname, 'fixtures/saved-sessions.js'), scenario], { cwd, env });
  });
}

function stdioMock(t) {
  const mock = process.env.METACODES_MOCK_MCP_SERVER || path.resolve(__dirname, '../../../zig-out/bin',
    process.platform === 'win32' ? 'mock_mcp_server.exe' : 'mock_mcp_server');
  if (!fs.existsSync(mock) && !process.env.METACODES_MOCK_MCP_SERVER) {
    execFileSync(process.env.ZIG || 'zig', ['build', 'test:harness', '-Doptimize=ReleaseSafe'],
      { cwd: path.resolve(__dirname, '../../..'), stdio: 'inherit' });
  }
  fs.accessSync(mock);
  return mock;
}

async function discoverStdio(server) {
  const runtime = new metacodes.Runtime({ tools: [], mcpServers: [{
    namespace: 'fixture', negotiationPolicy: 'legacy_2025_06_only',
    serverBindingIdentity: 'ab'.repeat(32), configurationFingerprint: 'cd'.repeat(32), ...server,
  }] });
  try {
    const generation = await runtime.refreshMcp();
    const snapshot = runtime.describeMcp();
    assert.equal(BigInt(snapshot.catalog_generation), generation);
    assert.deepEqual(snapshot.issues, []);
    assert.equal(snapshot.servers.length, 1);
    const names = snapshot.tools.map(tool => tool.canonical_name);
    assert.equal(names.length, 9);
    assert.ok(names.includes('echo'));
    return names;
  } finally {
    runtime.close();
  }
}

test('stdio catalog discovery returns the same tools with and without a server ping', { skip }, async t => {
  const command = stdioMock(t);
  if (!command) return;
  const args = ['--version', '2025-06-18'];
  const control = await discoverStdio({ command, args });
  assert.deepEqual(await discoverStdio({ command, args: [...args, '--ping'] }), control);
});

const windowsStdio = { skip: process.platform !== 'win32' ? 'requires Windows cmd.exe' : skip };

function batchDirectory(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp launcher & '));
  t.after(() => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
  return dir;
}

test('Windows MCP stdio discovers tools through an explicit .cmd launcher', windowsStdio, async t => {
  const mock = stdioMock(t);
  if (!mock) return;
  const command = path.join(batchDirectory(t), 'fixture ^ %MCP_WORD%!.cmd');
  fs.writeFileSync(command, '@"%MCP_MOCK%" %*\r\n');
  await discoverStdio({ command, args: ['--version', '2025-06-18'], env: { ...process.env, MCP_MOCK: mock, MCP_WORD: 'expanded' } });
});

test('Windows MCP stdio resolves an extensionless launcher through PATH and PATHEXT', windowsStdio, async t => {
  const mock = stdioMock(t);
  if (!mock) return;
  const dir = batchDirectory(t);
  fs.writeFileSync(path.join(dir, 'mcp-test.cmd'), '@"%MCP_MOCK%" %*\r\n');
  fs.writeFileSync(path.join(dir, 'mcp-test.bat'), '@exit /b 7\r\n');
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(path|pathext)$/i.test(key)));
  await discoverStdio({ command: 'mcp-test', args: ['--version', '2025-06-18'],
    env: { ...env, Path: '"' + dir + '"', PathExt: '.CMD;.BAT', MCP_MOCK: mock } });
});

test('Windows MCP stdio forwards literal .bat arguments without executing extra commands', windowsStdio, async t => {
  const mock = stdioMock(t);
  if (!mock) return;
  const dir = batchDirectory(t);
  const cwd = path.join(dir, 'cwd');
  fs.mkdirSync(cwd);
  const command = path.join(dir, 'record.bat');
  fs.writeFileSync(command, '@"%MCP_NODE%" "%~dp0record.cjs" %*\r\n@"%MCP_MOCK%" --version 2025-06-18\r\n');
  const log = path.join(dir, 'argv.jsonl');
  fs.writeFileSync(path.join(dir, 'record.cjs'),
    "require('node:fs').appendFileSync(process.env.MCP_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');");
  const args = ['', 'two words', 'a"b', 'left&right', 'left|right', 'in<file', 'out>file',
    'a^b', '%MCP_WORD%', '!MCP_WORD!', 'backslash\\"quote', 'trailing\\', '"& | < > ^ % !"'];
  await discoverStdio({ command, cwd, args, env: { ...process.env, MCP_NODE: process.execPath, MCP_MOCK: mock,
    MCP_LOG: log, MCP_WORD: 'expanded' } });
  assert.deepEqual(fs.readFileSync(log, 'utf8').trimEnd().split('\n').map(line => JSON.parse(line)), [args]);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('stdio matches the pending response after interleaved frames during discovery and tool calls', { skip }, async t => {
  function serve() {
    const send = message => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
    let pending;
    require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
      const { id, method, result } = JSON.parse(line);
      if (id === undefined) return;
      if (method === 'initialize') {
        send({ id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' } } });
      } else if (method === 'tools/list' || method === 'tools/call') {
        const pingId = method === 'tools/list' ? String(id) : '9007199254740993';
        pending = { id, method, pingId };
        process.stdout.write('{"jsonrpc":"2.0","method":"ping","id":' + pingId + '}\n');
      } else {
        if (method || line.match(/"id"\s*:\s*(\d+)/)?.[1] !== pending.pingId || JSON.stringify(result) !== '{}') process.exit(1);
        send({ method: 'notifications/progress', params: { progressToken: 'test', progress: 1 } });
        send({ id: pending.id + 1, error: { code: -32603, message: 'unrelated response' } });
        if (pending.method === 'tools/list') {
          send({ result: { tools: [{ name: 'echo', inputSchema: { type: 'object' } }] }, id: pending.id });
        } else {
          send({ result: { content: [{ type: 'text', text: '"{\\}'.repeat(2 * 1024 * 1024) }] }, id: pending.id + 1 });
          process.stdout.write('{"jsonrpc":"2.0","result":{"content":[{"type":"text","text":"matched tool response"}]},' +
            ' '.repeat(8 * 1024 * 1024) + '"id":' + pending.id + '}\n');
        }
        pending = null;
      }
    });
  }
  const identity = 'ab'.repeat(32);
  const step = ['tool', '', {}];
  const provider = await withProvider(t, [step, ['echo']]);
  const runtime = new metacodes.Runtime({ tools: [], mcpServers: [{
    namespace: 'fixture', command: process.execPath, args: ['-e', '(' + serve.toString() + ')()'],
    negotiationPolicy: 'legacy_2025_06_only', serverBindingIdentity: identity, configurationFingerprint: 'cd'.repeat(32),
  }] });
  t.after(() => runtime.close());
  await runtime.refreshMcp();
  assert.deepEqual(runtime.describeMcp().issues, []);
  const session = runtime.session('mock-model', { apiKey: 'test', baseUrl: provider.baseUrl, workspace: workspace(t),
    permissionMode: 'full_access', mcpSelection: [{ serverBindingIdentity: identity, toolName: 'echo' }] });
  step[1] = session.describe().mcp.tools[0].model_name;
  assert.match((await session.run('call echo')).text, /matched tool response/);
});

test('MCP refresh discovers the live stdio catalog and selections control actual calls', { skip }, async t => {
  const mock = stdioMock(t);
  if (!mock) return;
  const root = workspace(t);
  const flag = path.join(root, 'paginate');
  const launcher = `const args = ['--version', '2025-06-18'];
    if (require('fs').existsSync(process.argv[2])) args.push('--paginate');
    process.exit(require('child_process').spawnSync(process.argv[1], args, {stdio:'inherit'}).status ?? 1);`;
  const id = 'ab'.repeat(32);
  const server = { namespace: 'fixture', command: process.execPath, args: ['-e', launcher, mock, flag],
    negotiationPolicy: 'legacy_2025_06_only', serverBindingIdentity: id, configurationFingerprint: 'cd'.repeat(32),
    env: { ...process.env, MCP_FIXTURE_VALUE: 'arrived-at-mock' } };
  const runtime = new metacodes.Runtime({ tools: [], mcpServers: [server],
    mcpCatalogLimits: { maxServers: 1, maxIssues: 8, maxNamespaceBytes: 12 } });
  t.after(() => runtime.close());
  assert.throws(() => runtime.describeMcp(), { code: 'MCP_NOT_REFRESHED' });
  const refresh = runtime.refreshMcp();
  assert.throws(() => runtime.close(), /in progress/);
  const first = await refresh;
  const catalog = runtime.describeMcp();
  assert.equal(BigInt(catalog.catalog_generation), first);
  assert.equal(catalog.servers[0].server_binding_identity, id);
  assert.ok(catalog.tools.some(tool => tool.canonical_name === 'env'));
  assert.equal(typeof catalog.servers[0].ttl_remaining_ms, 'number');
  const step = ['tool', '', { name: 'MCP_FIXTURE_VALUE' }];
  const provider = await withProvider(t, [step, ['echo'], ['text', 'unselected']]);
  const session = runtime.session('mock-model', { apiKey: 'test', baseUrl: provider.baseUrl, workspace: root,
    permissionMode: 'full_access', mcpSelection: [{ serverBindingIdentity: id, toolName: 'env' }] });
  step[1] = session.describe().mcp.tools[0].model_name;
  assert.match((await session.run('get the fixture value')).text, /env:MCP_FIXTURE_VALUE=arrived-at-mock/);
  assert.ok(provider.requests[0].tools.some(tool => tool.name === step[1]));
  session.updateMcpSelection([]);
  await session.run('now without the tool');
  assert.ok(!(provider.requests[2].tools || []).some(tool => tool.name === step[1]));
  fs.writeFileSync(flag, '');
  const generation = await runtime.refreshMcp();
  assert.ok(generation > first);
  const updated = runtime.describeMcp();
  assert.deepEqual(updated.tools.map(tool => tool.canonical_name).sort(), ['echo', 'page.two']);
  assert.throws(() => session.updateMcpSelection([{ serverBindingIdentity: id, toolName: 'env' }]), { code: 'INVALID_MCP_SELECTION' });
  const revision = 9007199254740993n;
  const report = await runtime.applyMcpConfiguration({ desiredRevision: revision, servers: [] });
  assert.equal(report.disposition, 'applied');
  assert.equal(report.activeRevision, revision);
  assert.deepEqual(runtime.describeMcp().tools, []);
  const applied = await runtime.applyMcpConfiguration({ desiredRevision: revision + 1n, servers: [server] });
  assert.equal(applied.disposition, 'applied');
  assert.equal(runtime.describeMcp().servers[0].namespace, 'fixture');
  await assert.rejects(runtime.applyMcpConfiguration({ desiredRevision: revision + 2n, servers: [server, server] }),
    { code: 'RESOURCE_LIMIT' });
  const rejected = await runtime.applyMcpConfiguration({ desiredRevision: revision + 3n, servers: [
    { ...server, command: path.join(root, 'missing-server'), configurationFingerprint: '01'.repeat(32) },
  ] });
  assert.equal(rejected.disposition, 'rejected');
  assert.equal(rejected.activeRevision, applied.activeRevision);
  assert.deepEqual(runtime.describeMcp().tools, updated.tools);
});

test('a host connector streams tool results from the HTTP MCP fixture', { skip }, async t => {
  const python = process.env.METACODES_TEST_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const fixture = process.env.METACODES_MOCK_MCP_HTTP || path.resolve(__dirname, '../../../tests/_harness/mock_mcp_http_server.py');
  const child = spawn(python, [fixture], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = once(child, 'exit');
  t.after(async () => { child.stdin.end(); await exited; });
  const [port] = await once(child.stdout, 'data');
  const endpoint = `http://127.0.0.1:${port.toString().trim()}/keepalive`;
  const id = 'ef'.repeat(32);
  const request = (body, { signal }) => fetch(endpoint, { method: 'POST', body, signal,
    headers: { 'Content-Type': 'application/json', 'MCP-Protocol-Version': '2025-11-25' } });
  const server = { namespace: 'remote', transport: 'streamable_http', serverBindingIdentity: id,
    configurationFingerprint: id, negotiationPolicy: 'legacy_only', open: () => ({
      async request(frame, options) {
        const response = await request(frame, options);
        const body = await response.text();
        const event = body.split('\n').find(line => line.startsWith('data: '));
        return { httpStatus: response.status, body: event ? event.slice(6) : body };
      },
      async notify(frame, options) { await (await request(frame, options)).arrayBuffer(); },
      async *requestToolStream(frame, options) {
        const response = await request(frame, options);
        for await (const bytes of response.body) yield bytes;
      },
      close() {},
    }) };
  const runtime = new metacodes.Runtime({ tools: [], mcpServers: [server] });
  t.after(() => runtime.close());
  await runtime.refreshMcp();
  const catalog = runtime.describeMcp();
  assert.deepEqual(catalog.tools.map(tool => tool.canonical_name), ['kept']);
  const step = ['tool', '', {}];
  const provider = await withProvider(t, [step, ['echo']]);
  const session = runtime.session('mock-model', { apiKey: 'test', baseUrl: provider.baseUrl, workspace: workspace(t),
    permissionMode: 'full_access', mcpSelection: [{ serverBindingIdentity: id, toolName: 'kept' }] });
  step[1] = session.describe().mcp.tools[0].model_name;
  assert.match((await session.run('call the remote tool')).text, /kept-call/);
});

test('a Worker can terminate during MCP discovery', { skip, timeout: 10000 }, async () => {
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { Runtime } = require(workerData);
    const runtime = new Runtime({ tools: [], mcpServers: [{ namespace: 'wait', transport: 'streamable_http',
      serverBindingIdentity: 'ab'.repeat(32), configurationFingerprint: 'cd'.repeat(32), timeoutMs: 60000,
      open() { parentPort.postMessage('opening'); return new Promise(() => {}); } }] });
    runtime.refreshMcp();
  `, { eval: true, workerData: require.resolve('..') });
  try { await once(worker, 'message'); } finally { await worker.terminate(); }
});

test('a team member sees the roster and its lead drains the reply once', { skip }, async t => {
  const root = workspace(t);
  const provider = await withProvider(t, [['tool', 'TeamCreate', { name: 'crew' }],
    ['tool', 'SpawnTeammate', { name: 'solver', prompt: 'solve' }], ['text', 'delegated'],
    ['tool', 'SendMessage', { to: 'team-lead', message: 'computed 42', summary: 'done' }], ['text', 'idle']]);
  const options = { workspaceHome: root, workspace: root, baseUrl: provider.baseUrl, apiKey: 'test', permissionMode: 'full_access' };
  const { runtime, session: lead } = open(t, { tools: [], enableTeams: true }, provider, root,
    { ...options, tools: ['TeamCreate', 'SpawnTeammate'], team: { role: 'lead' } });
  await lead.run('create a team and delegate');
  assert.equal(lead.describeTeam().pending_spawns[0].name, 'solver');
  const member = runtime.session('mock-model', { ...options, tools: ['SendMessage'], team: { role: 'member',
    teamName: 'crew', memberName: 'solver', leadSessionId: lead.describe().session_id, memberLease: '12'.repeat(12) } });
  const roster = member.describeTeam();
  assert.equal(roster.role, 'member');
  assert.ok(roster.members.some(entry => entry.name === 'solver'));
  assert.equal(member.pollTeam(), null);
  await member.run('report your result');
  assert.match(lead.pollTeam(), /computed 42/);
  assert.equal(lead.pollTeam(), null);
});

test('progressUpdates requires a boolean', () => {
  for (const value of [1, 'true', null]) {
    assert.throws(() => new metacodes.Runtime({ progressUpdates: value }),
      { name: 'TypeError', message: 'progressUpdates must be a boolean' });
  }
});

for (const options of [{}, { progressUpdates: true }]) {
  test(`silent tool rounds with progressUpdates ${options.progressUpdates ?? 'omitted'}`, { skip }, async t => {
    const { script, toolDelayMs, marker } = require('../../fixtures/progress-updates.json');
    const provider = await withProvider(t, script);
    let calls = 0;
    const pause = metacodes.tool({ name: 'pause', async handler() {
      calls++;
      await new Promise(resolve => setTimeout(resolve, toolDelayMs));
      return 'ok';
    } });
    const { session } = open(t, { tools: [], hostTools: [pause], ...options }, provider, workspace(t),
      { permissionMode: 'full_access' });
    assert.equal((await session.run('use pause three times')).text, 'finished');
    assert.equal(calls, 3);
    assert.deepEqual(provider.requests.map(req => JSON.stringify(req.messages).includes(marker)),
      [false, false, false, options.progressUpdates === true]);
  });
}

test('a permission request exposes its optional reason, absent for other requests', () => {
  const { UiRequest } = metacodes;
  const credential = new UiRequest('permission', { request_id: 'r1', policy_generation: 1, reason: 'credential_to_file' });
  assert.equal(credential.reason, 'credential_to_file');
  assert.equal(credential.allowOnce().permission, 'allow_once');
  const plain = new UiRequest('permission', { request_id: 'r2', policy_generation: 1 });
  assert.equal(plain.reason, undefined);
});

test('permission mode names map to their wire codes', () => {
  const rows = fs.readFileSync(path.join(__dirname, '../../../tests/contract/abi/permission_modes.tsv'), 'utf8').trimEnd().split(/\r?\n/).slice(1);
  for (const row of rows) {
    const [name, kernelCode, , code, canonical] = row.split('\t');
    assert.equal(metacodes.permissionModeCode(name), Number(code) || null, name);
    if (Number(kernelCode)) assert.equal(metacodes.PERMISSION_MODE_NAMES[kernelCode], canonical, name);
  }
  assert.equal(metacodes.ABI_REVISION, 39);
  assert.equal(metacodes.permissionModeCode('accept-edits'), 2);
  assert.equal(metacodes.permissionModeCode('bypass'), 5);
  assert.equal(metacodes.permissionModeCode('prompt'), 1);
  assert.equal(metacodes.permissionModeCode('plan'), null);
  for (const [code, name] of Object.entries(metacodes.PERMISSION_MODE_NAMES)) {
    assert.equal(metacodes.permissionModeCode(name), Number(code));
  }
});

test('a missing library names the settings that point at one', { skip }, () => {
  const missing = path.join(os.tmpdir(), 'metacodes-missing', 'libmetask_agentcore.so');
  const script = 'try { new (require(process.argv[1]).Runtime)({ library: process.argv[2] }); }'
    + ' catch (error) { process.stdout.write(JSON.stringify({ code: error.code, message: error.message })); }';
  const child = spawnSync(process.execPath, ['-e', script, path.join(__dirname, '..'), missing], { encoding: 'utf8' });
  assert.equal(child.status, 0, child.stderr);
  const error = JSON.parse(child.stdout);
  assert.equal(error.code, 'LIBRARY_NOT_FOUND');
  for (const hint of ['METACODES_AGENTCORE_LIB', 'METACODES_AGENTCORE_SDK', missing]) {
    assert.ok(error.message.includes(hint), error.message);
  }
});

test('shared permission names reach session creation and control', { skip }, (t) => {
  const root = workspace(t);
  const runtime = new metacodes.Runtime({ tools: [] });
  t.after(() => runtime.close());
  const session = runtime.session('mock-model', { apiKey: 'test-key', workspace: root });
  const rows = fs.readFileSync(path.join(__dirname, '../../../tests/contract/abi/permission_modes.tsv'), 'utf8').trimEnd().split(/\r?\n/).slice(1);
  for (const row of rows) {
    const [name, , , code] = row.split('\t');
    if (Number(code)) {
      const created = runtime.session('mock-model', { apiKey: 'test-key', workspace: root, permissionMode: name });
      const expected = { 1: 'default', 2: 'accept_edits', 3: 'auto', 4: 'dont_ask', 5: 'full_access' }[code];
      assert.equal(created.describe().permission_mode, expected, name);
      session.setPermissionMode(name);
      assert.equal(session.describe().permission_mode, expected, name);
      created.close();
    } else {
      assert.throws(() => runtime.session('mock-model', { permissionMode: name }), /permissionMode/);
      assert.throws(() => session.setPermissionMode(name), /permissionMode/);
    }
  }
});

test('preview must be enabled before a preview tool enters the native runtime', { skip }, async (t) => {
  assert.throws(() => new metacodes.Runtime({ tools: ['ExecuteCode'] }), /PreviewFeatureDisabled/);
  const provider = await withProvider(t, [
    ['tool', 'ExecuteCode', { code: '40 + 2' }],
    ['echo'],
  ]);
  const { session } = open(t, { tools: [], preview: true }, provider, workspace(t), { permissionMode: 'full_access' });
  const result = await session.run('compute with preview');
  assert.match(result.text, /"value":42/);
  assert.ok(provider.requests[0].tools.some((tool) => tool.name === 'ExecuteCode'));
});

test('state initialization preserves Goal usage and a rejected import leaves the id available', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'continued']]);
  const root = workspace(t);
  const runtime = new metacodes.Runtime({ tools: [] });
  t.after(() => runtime.close());
  const goal = { id: '0123456789abcdef01234567', objective: 'imported goal', status: 'active',
    token_budget: null, tokens_used: 10, time_used_ms: 42, created_at_ms: 1, updated_at_ms: 2 };
  const options = { apiKey: 'test-key', workspace: root, baseUrl: provider.baseUrl, newSessionId: goal.id };
  assert.throws(() => runtime.session('mock-model', { ...options, initialGoalJson: JSON.stringify({ goal: { ...goal, tokens_used: -1 } }) }), (error) => error.code === 'INVALID_ARGUMENT');
  const session = runtime.session('mock-model', { ...options, initialGoalJson: JSON.stringify({ goal }) });
  const events = [];
  const result = await session.run('continue', { onEvent: (event) => events.push(event) });
  const updated = events.filter((event) => event.goal_updated).at(-1).goal_updated;
  assert.equal(session.describe().session_id, goal.id);
  assert.equal(updated.id, goal.id);
  assert.equal(updated.created_at_ms, 1);
  assert.equal(updated.tokens_used, 10 + result.usage.input_tokens + result.usage.output_tokens - result.usage.cache_read_input_tokens);
  assert.ok(updated.time_used_ms >= 42);
  assert.equal(provider.requests.length, 1);
});

test('a text run returns the final answer, events and usage', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'hello from the mock']]);
  const { session } = open(t, {}, provider, workspace(t));
  const tags = [];
  const result = await session.run('say hello', { onEvent: (event) => tags.push(Object.keys(event)[0]) });
  assert.equal(result.text, 'hello from the mock');
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(result.turns, 1);
  assert.equal(result.usage.input_tokens, 11);
  assert.ok(tags.includes('text_chunk'));
  assert.ok(tags.includes('output_segment_end'));
  assert.match(JSON.stringify(provider.requests[0].messages), /say hello/);
});

test('context blocks are copied when the Run is called and its id stays exact', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'ok']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const blocks = [{ label: 'Document', text: '原始内容' }];
  const runId = 9007199254740993n;
  const run = session.run('go', { runId, contextBlocks: blocks });
  blocks[0].text = '调用后替换';
  assert.equal((await run).runId, runId);
  assert.match(session._native.sessionDescribe(session._handle), /"last_run_id":\s*9007199254740993\b/);
  assert.match(JSON.stringify(provider.requests[0]), /原始内容/);
  assert.doesNotMatch(JSON.stringify(provider.requests[0]), /调用后替换/);
  await assert.rejects(session.run('go', { contextBlocks: [{ label: 'a', text: '字'.repeat(22000) }] }), { code: 'RESOURCE_LIMIT' });
  assert.equal(provider.requests.length, 1);
});

test('run and stream apply time context to the current user record', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'ok'], ['text', 'ok']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  for (const options of [
    { timeContext: 'utc_offset', utcOffsetMinutes: -841 }, { timeContext: 'utc_offset', utcOffsetMinutes: 841 },
    { timeContext: 'off', utcOffsetMinutes: 1 }, { utcOffsetMinutes: -1 }, { timeContext: 'local' },
    { timeContext: 'utc_offset', utcOffsetMinutes: 0.5 }, { timeContext: 'utc_offset', utcOffsetMinutes: 2 ** 32 },
  ]) await assert.rejects(session.run('invalid', options));
  await session.stream('no date', { timeContext: 'off' }).result;
  assert.doesNotMatch(JSON.stringify(provider.requests[0]), /# currentDate/);
  const day = () => new Date(Date.now() - 840 * 60000).toISOString().slice(0, 10);
  const before = day();
  await session.run('offset date', { timeContext: 'utc_offset', utcOffsetMinutes: -840 });
  const user = JSON.stringify(provider.requests[1].messages.at(-1));
  assert.match(user, /# currentDate/);
  assert.match(user, /UTC-14:00/);
  assert.ok([before, day()].some(date => user.includes(date)));
  assert.equal(provider.requests.length, 2);
});

test('a session retains its skill catalog and enforces replacement grants', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'ran'], ['text', 'streamed']]);
  const root = workspace(t);
  for (const [source, body] of [['.agents', 'default'], ['extra', 'selected']]) {
    const dir = path.join(root, source, 'skills', 'review');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'SKILL.md'),
      '---\nname: Review\ndescription: Review a target\narguments: [target]\n---\n' + body + ' review for $target');
  }
  const runtime = new metacodes.Runtime({ tools: [] });
  t.after(() => runtime.close());
  const catalog = runtime.resolveWorkspaceSkillCatalog({ workspace: root, workspaceEpoch: 'first',
    defaultWorkspaceSourcePriority: -1, additionalSources: [
      { scope: 'workspace', root: path.join(root, 'extra', 'skills'), sourceInstanceId: 'host.extra' },
    ] });
  assert.equal(catalog.skills.length, 1);
  const [skill] = catalog.skills;
  assert.equal(skill.source.source_instance_id, 'host.extra');
  const options = { workspace: root, apiKey: 'test', baseUrl: provider.baseUrl, skillCatalog: catalog };
  const otherRuntime = new metacodes.Runtime({ tools: [] });
  t.after(() => otherRuntime.close());
  assert.throws(() => otherRuntime.session('mock-model', { ...options, skillPolicy: [] }), /another runtime/);
  assert.throws(() => runtime.session('mock-model', options), /skillPolicy/);
  const session = runtime.session('mock-model', { ...options, skillPolicy: [skill.skill_id] });
  const input = { skillId: skill.skill_id, catalogRevision: catalog.catalog_revision, values: ['the changes'] };
  await session.runSkill(input);
  assert.match(JSON.stringify(provider.requests[0].messages), /selected review for the changes/);
  session.bindPolicy(catalog, []);
  assert.throws(() => session.bindPolicy(catalog, ['unknown-id']));
  await assert.rejects(session.runSkill(input), { code: 'SKILL_POLICY_VIOLATION' });
  session.bindPolicy(catalog, [skill.skill_id]);
  runtime.releaseCatalog(catalog);
  assert.throws(() => session.bindPolicy(catalog, []), /released/);
  assert.throws(() => runtime.releaseCatalog(catalog), /released/);
  assert.throws(() => runtime.session('mock-model', { ...options, skillPolicy: [] }), /released/);
  session.bindPolicy(null, []);
  await assert.rejects(session.runSkill(input), { code: 'SKILL_POLICY_VIOLATION' });
  session.bindPolicy(null, [skill.skill_id]);
  assert.equal((await session.stream({ kind: 'skill', ...input }).result).text, 'streamed');
  assert.equal(provider.requests.length, 2);
});

test('goals preserve exact budgets, generate continuation input and survive restore', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'progress']]);
  const { runtime, session } = open(t, { tools: [] }, provider, workspace(t));
  const budget = 9007199254740993n;
  assert.equal(session.getGoal(), null);
  session.setGoal('initial', budget);
  const goal = session.getGoal();
  assert.equal(goal.objective, 'initial');
  const exact = (value) => assert.match(session._native.getGoal(session._handle), new RegExp(`"token_budget":\\s*${value}\\b`));
  exact(budget);
  assert.deepEqual(session.describe().goal, goal);
  assert.throws(() => session.updateGoal({ objective: 'invalid budget', tokenBudget: 1n << 64n }), RangeError);
  assert.deepEqual(session.getGoal(), goal);
  session.updateGoal({ objective: 'Review <changes>', tokenBudget: budget + 2n });
  const events = [];
  await session.continueGoal({ onEvent: e => events.push(e) });
  assert.match(JSON.stringify(provider.requests[0].messages), /<objective>[\s\S]*Review &lt;changes&gt;[\s\S]*<\/objective>/);
  const charged = session.getGoal();
  assert.equal(charged.id, goal.id);
  exact(budget + 2n);
  assert.ok(charged.tokens_used > 0);
  assert.deepEqual(events.filter(e => e.goal_updated).at(-1).goal_updated, charged);
  session.updateGoal({ action: 'pause' });
  const paused = session.describe().goal;
  assert.equal(paused.status, 'paused');
  await assert.rejects(session.stream({ kind: 'goal_continuation' }).result, { code: 'GOAL_CONFLICT' });
  await assert.rejects(session.run({ type: 'goal_continuation' }), TypeError);
  assert.equal(provider.requests.length, 1);
  const { data } = session.exportCheckpoint();
  session.close();
  const restored = runtime.restoreSession({ checkpoint: data, workspace: workspace(t), baseUrl: provider.baseUrl, apiKey: 'test' });
  assert.deepEqual(restored.getGoal(), paused);
  restored.clearGoal();
  assert.equal(restored.describe().goal, null);
});

function toolResultFiles(root) {
  return path.join(root, 'tool-results', 'sha256');
}

test('a checkpoint with its tool-result files restores readable artifacts in a fresh workspace', { skip }, async (t) => {
  const bytes = 'x'.repeat(180000) + 'portable-result';
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const read = ['tool', 'ReadArtifact', { artifact_id: 'sha256:' + sha256, offset: 180000, limit: 15 }];
  const provider = await withProvider(t, [['tool', 'large', {}], ['text', 'remember this response'], read, ['echo'], read, ['echo']]);
  const large = metacodes.tool({ name: 'large', handler: () => bytes });
  const config = { tools: ['ReadArtifact'], hostTools: [large] };
  const { session, runtime } = open(t, config, provider, workspace(t), { permissionMode: 'full_access' });
  const id = session.describe().session_id;
  await session.run('first conversation turn', { runId: 9007199254740993n });
  assert.match(JSON.stringify(provider.requests[1].messages), new RegExp(sha256));
  const { data, checkpointGeneration, digest } = session.exportCheckpoint();
  assert.equal(checkpointGeneration, BigInt(session.describe().checkpoint_generation));
  assert.equal(digest, createHash('sha256').update(data.subarray(0, -32)).digest('hex'));
  assert.equal(digest, data.subarray(-32).toString('hex'));
  const saved = path.join(workspace(t), 'blobs');
  fs.cpSync(toolResultFiles(session.describe().artifacts.root), saved, { recursive: true });
  runtime.close();

  const fresh = new metacodes.Runtime(config);
  t.after(() => fresh.close());
  const options = { checkpoint: data, apiKey: 'new-key', baseUrl: provider.baseUrl, permissionMode: 'full_access' };
  const restored = fresh.restoreSession({ ...options, workspace: workspace(t) });
  assert.equal(restored.restoreReport.session_id, id);
  const store = toolResultFiles(restored.describe().artifacts.root);
  fs.mkdirSync(store, { recursive: true, mode: 0o700 });
  fs.cpSync(saved, store, { recursive: true });
  const run = await restored.run('read the saved artifact');
  assert.match(run.text, /"data":"portable-result"/);
  assert.equal(run.runId, 9007199254740994n);
  assert.match(JSON.stringify(provider.requests[2].messages), /remember this response/);
  restored.close();

  const without = fresh.restoreSession({ ...options, workspace: workspace(t) });
  assert.doesNotMatch((await without.run('read it without the files')).text, /portable-result/);
});

test('checkpoint limits reach the codec on export and restore', { skip }, async t => {
  const provider = await withProvider(t, [['text', 'saved'], ['text', 'continued']]);
  const { session, runtime } = open(t, { tools: [] }, provider, workspace(t));
  await session.run([{ kind: 'text', text: 'a'.repeat(200) }, { kind: 'text', text: 'b'.repeat(200) }]);
  for (const limits of [
    { hardBytes: 256 }, { maxSectionBytes: 256, maxStringBytes: 256 },
    { maxStringBytes: 100 }, { maxMessages: 1 }, { maxBlocksPerMessage: 1n },
    { hardBytes: (1n << 30n) + 1n }, { chunkBytes: (1 << 20) + 1 },
  ]) {
    for (const name of ['exportCheckpoint', 'exportState']) assert.throws(() => session[name]({ limits }), { code: 'RESOURCE_LIMIT' });
  }
  const { data } = session.exportCheckpoint({ limits: { chunkBytes: 7 } });
  session.close();
  const options = { checkpoint: data, workspace: workspace(t), baseUrl: provider.baseUrl, apiKey: 'test' };
  assert.throws(() => runtime.restoreSession({ ...options, limits: { hardBytes: 256 } }), { code: 'RESOURCE_LIMIT' });
  const restored = runtime.restoreSession({ ...options, limits: { chunkBytes: 7 } });
  assert.equal((await restored.run('continue')).text, 'continued');
  assert.match(JSON.stringify(provider.requests.at(-1).messages), /a{200}/);
});

test('request overrides a Messages route cannot carry are named once, before the request', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'one'], ['text', 'two']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  session.setRunPolicy({ request_overrides: { temperature: 0.5, response_format: 'json_object' } });
  const events = [];
  const first = await session.run('first', { onEvent: (event) => events.push(event) });
  await session.run('second', { onEvent: (event) => events.push(event) });
  const unsent = events.filter((event) => 'request_overrides_unsent' in event).map((event) => event.request_overrides_unsent);
  assert.deepEqual(unsent, [{
    fields: ['temperature', 'response_format'],
    protocol: 'anthropic_messages',
    message: 'Not sent on Anthropic Messages: temperature, response_format.',
  }]);
  assert.equal(first.text, 'one');
  assert.equal(provider.requests.length, 2);
  for (const request of provider.requests) {
    assert.equal('temperature' in request, false);
    assert.equal('response_format' in request, false);
  }
});

test('an event tag this package does not know reaches listeners and changes nothing', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'after']]);
  const seen = [];
  const { session } = open(t, { tools: [] }, provider, workspace(t), { onEvent: (event) => seen.push(event) });
  session._event(JSON.stringify({ future_event: { answer: 42 } }), false);
  const result = await session.run('go');
  assert.deepEqual(seen[0], { future_event: { answer: 42 } });
  assert.equal(result.text, 'after');
  assert.equal(result.stopReason, 'end_turn');
});

test('the Host selects a new session id', { skip }, async (t) => {
  const newSessionId = '1234567890abcdef12345678';
  const provider = await withProvider(t, [['text', 'selected']]);
  const root = workspace(t);
  const { runtime, session } = open(t, { tools: [] }, provider, root, { newSessionId });
  const options = { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root, newSessionId };
  assert.equal(session.describe().session_id, newSessionId);
  assert.throws(() => runtime.session('mock-model', options), { code: 'LOGICAL_SESSION_CONFLICT' });
  assert.equal((await session.run('hello')).text, 'selected');
  session.close();
  assert.equal(runtime.session('mock-model', options).describe().session_id, newSessionId);
  assert.throws(() => runtime.session('mock-model', { ...options, newSessionId: '../../etc' }), { code: 'INVALID_ARGUMENT' });
});

test('host model limits reach describe, the request and set_model', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'one'], ['text', 'two']]);
  const root = workspace(t);
  const { runtime, session } = open(t, { tools: [] }, provider, root, {
    modelCapabilities: [
      { model: 'MOCK-MODEL', maxInputTokens: 300000, maxTokens: 52000 },
      { model: 'other', imageInput: true },
    ],
  });
  const options = { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root };
  for (const fields of [{}, { maxTokens: 2 ** 32 }, { maxInputTokens: -1 }, { maxTokens: 0.5 }, { imageInput: 1 }]) {
    assert.throws(() => runtime.session('mock-model', { ...options, modelCapabilities: [{ model: 'other', ...fields }] }));
  }
  assert.throws(
    () => runtime.session('mock-model', { ...options, modelCapabilities: [{ model: 'm', imageInput: true }, { model: 'M', maxTokens: 5 }] }),
    { code: 'INVALID_ARGUMENT' },
  );
  let described = session.describe();
  assert.equal(described.context.window_tokens, 300000);
  assert.equal(described.context.manual_compact_threshold, 150000);
  assert.equal(described.max_input_tokens, 300000);
  assert.equal(described.max_tokens, 52000);
  assert.equal((await session.run('one')).text, 'one');
  assert.equal(provider.requests[0].max_tokens, 52000);
  session.setModel('other');
  described = session.describe();
  assert.equal(described.context.window_tokens, 200000);
  assert.deepEqual(described.image_input, { supported: true, source: 'host' });
  assert.equal((await session.run('two')).text, 'two');
  assert.equal(provider.requests[1].max_tokens, 32000);
});

test('a model failure reaches the result and a later success clears it', { skip }, async (t) => {
  const provider = await withProvider(t, [
    ['status', 402, { 'x-request-id': 'req-node-1' }, { error: { code: 'insufficient_balance', message: 'Balance too low' } }],
    ['text', 'fine now'],
  ]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const tags = [];
  const failed = await session.run('fails', { onEvent: (event) => tags.push(Object.keys(event)[0]) });
  assert.equal(failed.stopReason, 'api_error');
  assert.equal(failed.modelError.category, 'payment_required');
  assert.equal(failed.modelError.code, 'insufficient_balance');
  assert.equal(failed.modelError.message, 'Balance too low');
  assert.equal(failed.modelError.http_status, 402);
  assert.equal(failed.modelError.request_id, 'req-node-1');
  assert.equal(failed.modelError.retry, 'not_retryable');
  assert.equal(tags.filter((tag) => tag === 'model_error').length, 1);
  assert.equal(tags[tags.length - 1], 'run_state');
  const recovered = await session.run('succeeds');
  assert.equal(recovered.stopReason, 'end_turn');
  assert.equal(recovered.modelError, null);
});

test('a message too large for the window is left out with zero attempts', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'small answer']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const leftOut = await session.run('h'.repeat(1024 * 1024));
  assert.equal(leftOut.stopReason, 'api_error');
  assert.equal(leftOut.modelError.category, 'context_window');
  assert.equal(leftOut.modelError.code, 'message_exceeds_context_window');
  assert.equal(leftOut.modelError.attempts, 0);
  assert.equal(leftOut.modelError.http_status, null);
  assert.equal(leftOut.modelError.retry, 'not_retryable');
  assert.match(leftOut.modelError.message, /K tokens/);
  const answered = await session.run('small');
  assert.equal(answered.stopReason, 'end_turn');
  assert.equal(provider.requests.length, 1);
});

const RESTART_AFTER_STREAM_CUT =
  'Your previous response was cut off mid-stream and none of it was kept. Answer ag' +
  'ain from the start and get to the point: reason briefly, then give the response or make a tool call.';

function withRestartRequest(request) {
  const expected = structuredClone(request);
  expected.messages.at(-1).content.push({ type: 'text', text: RESTART_AFTER_STREAM_CUT });
  return expected;
}

test('a stream cut after thinking is sent again under the budget (Revision 28)', { skip }, async (t) => {
  // Issue #452: thinking, then the body ends with no stop reason.
  const provider = await withProvider(t, [['thinking_cut', 'private reasoning'], ['text', 'recovered']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const events = [];
  const result = await session.run('think', { streamRetryBudget: 1, onEvent: (event) => events.push(event) });
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(result.text, 'recovered');
  assert.equal(result.modelError, null);
  assert.equal(provider.requests.length, 2);
  assert.deepEqual(provider.requests[1], withRestartRequest(provider.requests[0]));
  const payloads = (tag) => events.filter((event) => tag in event).map((event) => event[tag]);
  assert.deepEqual(payloads('thinking_discarded'), [{ index: 0, turn: 1, group: 0, bytes: 17 }]);
  // One failed stream of at most three: the first attempt, the request's own
  // re-issue (#461) and the budget's one, after the short backoff.
  assert.deepEqual(payloads('retry_notice'), [{ attempt: 1, max: 3, delay_ms: 500 }]);
  assert.deepEqual(result.segments.map((segment) => segment.disposition), ['discarded', 'final']);
});

test('without a budget a request cut twice after thinking ends the Run', { skip }, async (t) => {
  // Issue #461: every request has one re-issue of its own; the second cut of
  // the same request ends the Run.
  const provider = await withProvider(t, [
    ['thinking_cut', 'private reasoning'],
    ['thinking_cut', 'private reasoning'],
    ['text', 'never sent'],
  ]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const events = [];
  const result = await session.run('think', { onEvent: (event) => events.push(event) });
  assert.equal(result.stopReason, 'api_error');
  assert.equal(provider.requests.length, 2);
  assert.deepEqual(provider.requests[1], withRestartRequest(provider.requests[0]));
  const payloads = (tag) => events.filter((event) => tag in event).map((event) => event[tag]);
  assert.deepEqual(payloads('thinking_discarded'), [{ index: 0, turn: 1, group: 0, bytes: 17 }]);
  assert.deepEqual(payloads('retry_notice'), [{ attempt: 1, max: 2, delay_ms: 500 }]);
  assert.equal(result.modelError.attempts, 2);
  await assert.rejects(session.run('think', { streamRetryBudget: 9 }), RangeError);
  assert.equal(provider.requests.length, 2);
});

test('every event of a Run arrives before its Promise settles', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'ordered']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const tags = [];
  await session.run('go', { onEvent: (event) => tags.push(Object.keys(event)[0]) });
  const last = tags.at(-1);
  assert.equal(last, 'run_state');
});

test('an async JavaScript tool result reaches the model', { skip }, async (t) => {
  const calls = [];
  const add = metacodes.tool({
    name: 'add',
    description: 'Add two integers.',
    inputSchema: { type: 'object', properties: { a: { type: 'integer' }, b: { type: 'integer' } }, required: ['a', 'b'] },
    handler: async ({ a, b }) => {
      calls.push([a, b]);
      await new Promise((resolve) => setTimeout(resolve, 10));
      return String(a + b);
    },
  });
  const provider = await withProvider(t, [['tool', 'add', { a: 2, b: 3 }], ['echo']]);
  const { session } = open(t, { tools: [], hostTools: [add] }, provider, workspace(t), { permissionMode: 'full_access' });
  const result = await session.run('add 2 and 3');
  assert.deepEqual(calls, [[2, 3]]);
  assert.equal(result.text, 'saw: 5');
  assert.equal(result.toolCalls, 1);
  assert.ok(provider.requests[0].tools.some((advertised) => advertised.name === 'add'));
});

test('a throwing tool becomes a model-visible error', { skip }, async (t) => {
  const broken = metacodes.tool({ name: 'broken', handler: () => { throw new Error('disk on fire'); } });
  const provider = await withProvider(t, [['tool', 'broken', {}], ['echo']]);
  const { session } = open(t, { tools: [], hostTools: [broken] }, provider, workspace(t), { permissionMode: 'full_access' });
  const result = await session.run('try it');
  assert.match(result.text, /disk on fire/);
  assert.equal(result.stopReason, 'end_turn');
});

test('host-selected run IDs reach the tool and preserve the next automatic ID', { skip }, async t => {
  const ids = [];
  const record = metacodes.tool({ name: 'record', handler: (_, ctx) => { ids.push(ctx.runId); return 'ok'; } });
  const provider = await withProvider(t, [['tool', 'record', {}], ['echo'], ['tool', 'record', {}], ['echo'], ['text', 'ok']]);
  const { session } = open(t, { tools: [], hostTools: [record] }, provider, workspace(t), { permissionMode: 'full_access' });
  assert.equal((await session.stream('first', { runId: 5n }).result).runId, 5n);
  assert.equal((await session.run('next')).runId, 6n);
  assert.deepEqual(ids, [5n, 6n]);
  await assert.rejects(session.run('stale', { runId: 3 }), /strictly increasing/);
  assert.equal((await session.run('still usable')).runId, 7n);
});

function toolFailureCases() {
  const text = 'line 1\n引号 " and NUL \0';
  return [
    [new Error('ordinary'), metacodes.HOST_FAILED, 'Error: ordinary'],
    [new metacodes.ToolError(text), metacodes.HOST_FAILED, text],
    [new metacodes.ToolError(text, metacodes.HOST_REJECTED), metacodes.HOST_REJECTED, text],
  ];
}

test('tool deadlines include time queued behind synchronous JavaScript', { skip }, async t => {
  for (const [timeoutMs, stream] of [[undefined, false], [20, false], [60, false], [40, true]]) {
    let blocked = false;
    let calls = 0;
    const spec = { name: 'ticket', timeoutMs, handler: () => {
      calls++;
      return 'handler value';
    } };
    const ticket = stream ? metacodes.streamTool({ ...spec, mediaType: 'text_utf8' }) : metacodes.tool(spec);
    const provider = await withProvider(t, [['tool', 'ticket', {}], ['echo']]);
    const { session } = open(t, { tools: [], hostTools: [ticket] }, provider, workspace(t), { permissionMode: 'full_access' });
    const result = await session.run('call ticket', { onEvent(event) {
      if (event.tool_start?.name === 'ticket') {
        blocked = true;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 250);
      }
    } });
    assert.equal(blocked, true);
    assert.equal(result.stopReason, 'end_turn');
    assert.equal(calls, timeoutMs === undefined ? 1 : 0);
    const raw = lastToolResult(provider.requests[1]);
    if (timeoutMs === undefined) assert.equal(raw, 'handler value');
    else {
      assert.deepEqual(Buffer.from(JSON.parse(raw).error.detail), Buffer.from('ticket timed out'));
      assert.doesNotMatch(JSON.stringify(provider.requests[1].messages), /handler value/);
    }
  }
});

test('a running stream handler observes deadline cancellation and loses its sink', { skip, timeout: 10000 }, async t => {
  let signalObserved;
  let reason;
  const observed = new Promise(resolve => { signalObserved = resolve; });
  const slow = metacodes.streamTool({ name: 'slow', mediaType: 'text_utf8', timeoutMs: 1000,
    async handler(_, { signal }, sink) {
      await sink.write('partial');
      if (!signal.aborted) await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      reason = signal.reason;
      signalObserved(sink.write('late').then(() => 'wrote', e => e.message));
    },
  });
  const provider = await withProvider(t, [['tool', 'slow', {}], ['echo']]);
  const { session } = open(t, { tools: [], hostTools: [slow] }, provider, workspace(t), { permissionMode: 'full_access' });
  assert.equal((await session.run('go')).stopReason, 'end_turn');
  assert.equal(JSON.parse(lastToolResult(provider.requests[1])).error.detail, 'slow timed out');
  assert.match(await observed, /aborted/);
  assert.ok(reason instanceof DOMException);
  assert.equal(reason.name, 'TimeoutError');
});

test('abortOnTimeout requires a tool deadline', () => {
  const spec = { name: 'commit', abortOnTimeout: true, handler() {} };
  assert.throws(() => metacodes.tool(spec), TypeError);
  assert.throws(() => metacodes.streamTool({ ...spec, mediaType: 'text_utf8' }), TypeError);
});

test('session.abort preserves a native timeout queued behind the running handler', { skip, timeout: 20000 }, async t => {
  const sawTimeout = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const worker = new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { startMockProvider, lastToolResult } = require(workerData.mock);
    (async () => {
      const provider = await startMockProvider([
        ['tool', 'slow', {}], ['tool', 'park', {}, () => {
          const { error } = JSON.parse(lastToolResult(provider.requests[1]));
          Atomics.store(workerData.sawTimeout, 0, error.detail === 'slow timed out' ? 1 : -1);
          Atomics.notify(workerData.sawTimeout, 0);
        }],
      ]);
      parentPort.postMessage(provider.baseUrl);
    })();
  `, { eval: true, workerData: { mock: require.resolve('./mock_provider'), sawTimeout } });
  t.after(() => worker.terminate());
  const [baseUrl] = await once(worker, 'message');
  let signal, observed, status;
  const slow = metacodes.tool({ name: 'slow', timeoutMs: 500, handler(_, context) {
    signal = context.signal;
    Atomics.wait(sawTimeout, 0, 0, 10000);
    observed = Atomics.load(sawTimeout, 0);
    status = session.abort();
    return 'late';
  } });
  const park = metacodes.tool({ name: 'park', handler: () => new Promise(() => {}) });
  const { session } = open(t, { tools: [], hostTools: [slow, park] }, { baseUrl }, workspace(t), { permissionMode: 'full_access' });
  assert.equal((await session.run('call slow')).stopReason, 'aborted');
  assert.equal(observed, 1);
  assert.equal(status, 'OK');
  assert.ok(signal.reason instanceof DOMException);
  assert.equal(signal.reason.name, 'TimeoutError');
});

test('a handler returning after native expiry observes the deadline reason', { skip }, async t => {
  let signal;
  const tool = metacodes.tool({ name: 'commit', timeoutMs: 100, abortOnTimeout: true, handler(_, ctx) {
    signal = ctx.signal;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300);
    return 'late';
  } });
  const provider = await withProvider(t, [['tool', 'commit', {}], ['echo']]);
  const { session } = open(t, { tools: [], hostTools: [tool] }, provider, workspace(t), { permissionMode: 'full_access' });
  assert.equal((await session.run('write')).stopReason, 'aborted');
  assert.equal(provider.requests.length, 1);
  assert.equal(signal.reason.name, 'TimeoutError');
  assert.equal((await session.run('resume')).stopReason, 'end_turn');
  assert.equal(JSON.parse(lastToolResult(provider.requests[1])).error.detail, 'commit timed out');
});

test('a tool timeout stops its Run and cancels parallel host work', { skip, timeout: 15000 }, async t => {
  for (const streaming of [false, true]) {
    const signals = {};
    const pending = name => (_, { signal }) => {
      signals[name] = signal;
      return new Promise(() => {});
    };
    const spec = { name: 'commit', timeoutMs: 500, abortOnTimeout: true, handler: pending('commit') };
    const commit = streaming ? metacodes.streamTool({ ...spec, mediaType: 'text_utf8' }) : metacodes.tool(spec);
    const sibling = metacodes.tool({ name: 'sibling', handler: pending('sibling') });
    const provider = await withProvider(t, [['tools', [['commit', {}], ['sibling', {}]]], ['text', 'resumed']]);
    const { session } = open(t, { tools: [], hostTools: [commit, sibling] }, provider, workspace(t), { permissionMode: 'full_access' });
    assert.equal((await session.run('write')).stopReason, 'aborted');
    assert.equal(provider.requests.length, 1);
    assert.equal(signals.commit.reason.name, 'TimeoutError');
    assert.equal(signals.sibling.reason.name, 'AbortError');
    assert.equal((await session.run('continue')).text, 'resumed');
    assert.equal(JSON.parse(lastToolResult(provider.requests[1])).error.detail, 'commit timed out');
  }
});

test('abort sends the requested reason to AgentCore from a host tool', { skip }, async t => {
  const reasons = require('../../fixtures/abort-reasons.json');
  assert.equal(metacodes.ABORT_TIMEOUT, reasons.ABORT_TIMEOUT);
  assert.equal(metacodes.ABORT_USER_REQUEST, reasons.ABORT_USER_REQUEST);
  let refused;
  const checked = metacodes.tool({ name: 'checked', async handler({ invalid }) {
    if (invalid) {
      try { stream.abort(reasons.unknown); } catch (error) { refused = error; }
    } else session.abort(metacodes.ABORT_TIMEOUT);
    return 'checked';
  } });
  const provider = await withProvider(t, [['tool', 'checked', {}], ['tool', 'checked', { invalid: true }], ['echo']]);
  const { session } = open(t, { tools: [], hostTools: [checked] }, provider, workspace(t), { permissionMode: 'full_access' });
  assert.equal((await session.run('stop')).stopReason, 'aborted');
  assert.equal(provider.requests.length, 1);
  const stream = session.stream('continue');
  const result = await stream.result;
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(result.text, 'saw: checked');
  assert.ok(refused instanceof RangeError);
});

test('stream tool accepts text_utf8 for UTF-8 receipts and rejects text', { skip }, async t => {
  const spec = { name: 'spool', handler: (_, context, sink) => sink.write('雪'.repeat(64 * 1024)) };
  assert.throws(() => metacodes.streamTool({ ...spec, mediaType: 'text' }), TypeError);
  const spool = metacodes.streamTool({ ...spec, mediaType: 'text_utf8' });
  const provider = await withProvider(t, [['tool', 'spool', {}], ['echo']]);
  const { session } = open(t, { tools: [], hostTools: [spool] }, provider, workspace(t), { permissionMode: 'full_access' });
  assert.equal((await session.run('write')).stopReason, 'end_turn');
  assert.equal(JSON.parse(lastToolResult(provider.requests[1])).media_type, 'text/plain; charset=utf-8');
});

test('short stream output is stored and readable by SHA-256', { skip }, async t => {
  const expected = Buffer.from('雪だより第二块 🙂');
  const digest = createHash('sha256').update(expected).digest('hex');
  const artifactId = 'sha256:' + digest;
  const spool = metacodes.streamTool({ name: 'spool', mediaType: 'text_utf8', async handler(_, context, sink) {
    await sink.write('雪だより');
    await sink.write('第二块 🙂');
  } });
  const provider = await withProvider(t, [['tool', 'spool', {}],
    ['tool', 'ReadArtifact', { artifact_id: artifactId }], ['echo']]);
  const root = workspace(t);
  const { session } = open(t, { tools: [], hostTools: [spool] }, provider, root, { permissionMode: 'full_access' });
  assert.equal((await session.run('write and read spool')).stopReason, 'end_turn');
  const sessionRoot = path.join(root, '.metacodes', 'agentcore', 'sessions', session.describe().session_id);
  assert.deepEqual(fs.readFileSync(path.join(sessionRoot, 'tool-results', 'sha256', digest + '.blob')), expected);
  const read = JSON.parse(lastToolResult(provider.requests[2]));
  assert.equal(read.artifact_id, artifactId);
  assert.deepEqual(Buffer.from(read.data), expected);
});

test('stream tool publishes a multi-chunk artifact readable by the model', { skip }, async t => {
  const fixture = require('../../fixtures/host-tool-stream.json');
  let retained;
  const spool = metacodes.streamTool({ name: 'spool', mediaType: 'binary', async handler(_, context, sink) {
    retained = sink;
    const chunk = Buffer.alloc(fixture.chunkBytes, 'x');
    await sink.write(chunk);
    await sink.write(chunk);
    await sink.write(fixture.tail);
  } });
  const provider = await withProvider(t, [['tool', 'spool', {}],
    ['tool', 'ReadArtifact', { artifact_id: 'sha256:' + fixture.sha256, offset: fixture.chunkBytes * 2, limit: 64 }], ['echo']]);
  const { session } = open(t, { tools: [], hostTools: [spool] }, provider, workspace(t), { permissionMode: 'full_access' });
  assert.equal((await session.run('read spool')).stopReason, 'end_turn');
  const receipt = JSON.parse(lastToolResult(provider.requests[1]));
  assert.equal(receipt.projection, 'artifact');
  assert.equal(receipt.sha256, fixture.sha256);
  assert.equal(receipt.original_bytes, fixture.originalBytes);
  assert.equal(receipt.media_type, 'application/octet-stream');
  assert.equal(JSON.parse(lastToolResult(provider.requests[2])).data, fixture.tail);
  await assert.rejects(retained.write('late'), /closed/);
});

test('aborting a stream rejects writes and leaves the session usable', { skip }, async t => {
  let writeResult;
  const spool = metacodes.streamTool({ name: 'spool', mediaType: 'text_utf8', async handler(_, context, sink) {
    await sink.write('partial');
    session.abort();
    writeResult = sink.write('during abort').then(() => 'wrote', e => e.message);
  } });
  const provider = await withProvider(t, [['tool', 'spool', {}], ['text', 'again']]);
  const { session } = open(t, { tools: [], hostTools: [spool] }, provider, workspace(t), { permissionMode: 'full_access' });
  assert.equal((await session.run('write')).stopReason, 'aborted');
  assert.match(await writeResult, /aborted/);
  assert.equal((await session.run('continue')).text, 'again');
});

test('stream rejection forwards HOST_REJECTED and preserves UTF-8 detail', { skip }, async t => {
  const text = 'stream 雪\0\n';
  const spool = metacodes.streamTool({ name: 'spool', mediaType: 'json', async handler(_, context, sink) {
    await sink.write('{}');
    throw new metacodes.ToolError(text, metacodes.HOST_REJECTED);
  } });
  const provider = await withProvider(t, [['tool', 'spool', {}], ['echo']]);
  const { session } = open(t, { tools: [], hostTools: [spool] }, provider, workspace(t), { permissionMode: 'full_access' });
  const native = session._native;
  let status;
  session._native = Object.create(native, { completeCall: { value(handle, id, code, detail) {
    status = code;
    return native.completeCall(handle, id, code, detail);
  } } });
  assert.equal((await session.run('write')).stopReason, 'end_turn');
  assert.equal(status, metacodes.HOST_REJECTED);
  assert.deepEqual(Buffer.from(JSON.parse(lastToolResult(provider.requests[1])).error.detail), Buffer.from(text));
});

test('ToolError accepts only the two host error statuses', () => {
  assert.deepEqual([metacodes.HOST_FAILED, metacodes.HOST_REJECTED, metacodes.UI_CANCELLED], [1, 2, 3]);
  assert.equal(new metacodes.ToolError('failure', metacodes.HOST_FAILED).status, metacodes.HOST_FAILED);
  for (const status of [0, metacodes.UI_CANCELLED, true, '2']) {
    assert.throws(() => new metacodes.ToolError('invalid', status), TypeError);
  }
  const cause = new Error('cause');
  const plain = new metacodes.ToolError('failure', { cause });
  assert.deepEqual([plain.name, plain.status, plain.cause], ['ToolError', metacodes.HOST_FAILED, cause]);
});

test('tool dispatch passes status and UTF-8 detail to the native addon', async () => {
  for (const [error, status, text] of toolFailureCases()) {
    const session = Object.create(metacodes.Session.prototype);
    session.runtime = { hostTools: [{ handler() { throw error; } }] };
    session._active = { runId: 1n, calls: new Map() };
    session._handle = 1;
    const result = await new Promise(resolve => {
      session._native = { completeCall(_handle, _id, code, detail) { resolve([code, Buffer.from(detail)]); } };
      session._dispatch('tool', 1n, '{}', 0, 1n, 'session');
    });
    assert.deepEqual(result, [status, Buffer.from(text)]);
  }
});

test('host tool results preserve model-visible code and detail', { skip }, async t => {
  const cases = toolFailureCases();
  const errors = cases.map(([error]) => error);
  const broken = metacodes.tool({ name: 'broken', handler: () => { throw errors.shift(); } });
  const provider = await withProvider(t, cases.flatMap(() => [['tool', 'broken', {}], ['echo']]));
  const { session } = open(t, { tools: [], hostTools: [broken] }, provider, workspace(t), { permissionMode: 'full_access' });
  for (const [error, , text] of cases) {
    assert.equal((await session.run('go')).stopReason, 'end_turn');
    const raw = lastToolResult(provider.requests.at(-1));
    const result = JSON.parse(raw).error;
    assert.equal(result.code, 'other');
    assert.deepEqual(Buffer.from(result.detail), Buffer.from(text));
    if (!(error instanceof metacodes.ToolError)) {
      const baseline = '{"error":{"code":"other","category":"system_error","detail":"Error: ordinary","recoverable":true}}';
      assert.deepEqual(Buffer.from(raw), Buffer.from(baseline));
    }
  }
});

test('process plugin source registers and executes its tool', { skip: process.platform === 'win32' || skip }, async t => {
  const name = 'acme_dreview__Echo';
  const root = path.relative(process.cwd(), path.join(__dirname, '../../fixtures/process-echo'));
  const provider = await withProvider(t, [['tool', name, {}], ['echo']]);
  const { session } = open(t, { tools: [], processPlugins: [{ root, layer: 'project' }] }, provider,
    workspace(t), { tools: [name], permissionMode: 'full_access' });
  assert.equal((await session.run('call it')).text, 'saw: process fixture reply');
  assert.ok(provider.requests[0].tools.some(tool => tool.name === name));
});

test('run reports real checkpoint pressure and the soft-limit recommendation', { skip }, async t => {
  const provider = await withProvider(t, [['text', 'X'.repeat(1000)], ['text', 'X'.repeat(1000)]]);
  for (const [providerResultCapBytes, expected] of [[32, 'resource_limit'], [5000, 'none']]) {
    const durableBudget = { hardBytes: 32768, softBytes: 256, inputCapBytes: 512, providerRequestCapBytes: 16384,
      providerResultCapBytes, toolResultCapBytes: 512, mcpResultCapBytes: 512, auditReserveBytes: 512, terminalReserveBytes: 512 };
    const { session } = open(t, { tools: [] }, provider, workspace(t), { durableBudget });
    const result = await session.run('hi');
    assert.equal(result.checkpointOutcome, expected);
    assert.equal(result.requiredCheckpointBytes > 0n, expected === 'resource_limit');
    assert.ok(result.durableUsageBytes >= 256n);
    assert.equal(result.compactionRecommended, true);
  }
});

test('a ToolError reaches the model word for word', { skip }, async (t) => {
  const { ToolError } = metacodes;
  const receipt = JSON.stringify({ code: 'stale-version', retry: false });
  const thrown = [new Error(receipt), new ToolError(receipt), Object.assign(new ToolError('x'), { message: 7 })];
  const provider = await withProvider(t, [...thrown.map(() => ['tool', 'broken', {}]), ['text', 'done']]);
  const broken = metacodes.tool({ name: 'broken', handler: async () => { throw thrown.shift(); } });
  const { session } = open(t, { tools: [], hostTools: [broken] }, provider, workspace(t), { permissionMode: 'full_access' });
  await session.run('try it');
  const results = toolResults(provider.requests.at(-1));
  assert.deepEqual(results.map((result) => result.is_error), [true, true, true]);
  assert.deepEqual(results.map((result) => JSON.parse(result.content).error.detail), [`Error: ${receipt}`, receipt, 'ToolError: 7']);
});

test('the built-in Read tool reads the workspace', { skip }, async (t) => {
  const root = workspace(t);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'the secret is 42\n');
  const provider = await withProvider(t, [['tool', 'Read', { file_path: 'notes.txt' }], ['echo']]);
  const { session } = open(t, { tools: ['Read'] }, provider, root);
  const result = await session.run('read notes.txt');
  assert.match(result.text, /the secret is 42/);
});

test('the built-in Grep and Glob tools search the workspace', { skip }, async (t) => {
  const root = workspace(t);
  fs.writeFileSync(path.join(root, 'notes.txt'), 'the secret is 42\n');
  const searches = [
    ['Grep', { pattern: 'secret', output_mode: 'content' }, /the secret is 42/],
    ['Glob', { pattern: '*.txt' }, /notes\.txt/],
  ];
  for (const [name, args, expected] of searches) {
    const provider = await withProvider(t, [['tool', name, args], ['echo']]);
    const { session } = open(t, { tools: [name] }, provider, root);
    const result = await session.run('find the secret');
    assert.match(result.text, expected);
  }
});

test('Grep and Glob use the ripgrep beside the library before PATH', {
  skip: skip || (process.platform === 'win32' ? 'the decoy rg is a shell script' : false),
}, (t) => {
  const root = workspace(t);
  const decoy = path.join(root, 'decoy-bin');
  fs.mkdirSync(decoy);
  fs.writeFileSync(path.join(decoy, 'rg'), '#!/bin/sh\necho decoy-rg\n', { mode: 0o755 });
  const env = { ...process.env, PATH: `${decoy}${path.delimiter}${process.env.PATH ?? ''}` };
  delete env.RG_BIN;
  delete env.NODE_TEST_CONTEXT;
  const child = spawnSync(process.execPath, [
    '--test', '--test-reporter=tap', '--test-name-pattern', '^the built-in Grep and Glob tools search the workspace$', __filename,
  ], { env, encoding: 'utf8', timeout: 120000 });
  assert.equal(child.status, 0, child.stdout + child.stderr);
  assert.match(child.stdout, /# pass 1\b/);
});

test('default workspace search', { skip }, async t => {
  const fixture = require('../../fixtures/workspace-search.json');
  const root = workspace(t);
  fs.writeFileSync(path.join(root, fixture.filename), fixture.text);
  const provider = await withProvider(t, fixture.script);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(path|rg_bin)$/i.test(key)));
  await promisify(execFile)(process.execPath, [
    path.join(__dirname, 'fixtures', 'default-search.js'), provider.baseUrl,
  ], { cwd: root, env: { ...env, PATH: root } });
  const advertised = provider.requests[0].tools.map(tool => tool.name);
  for (const name of ['Read', 'Glob', 'Grep']) assert.ok(advertised.includes(name), name);
  assert.ok(!advertised.includes('Bash'));
  const [, files, match, miss, empty] = provider.requests.map(lastToolResult);
  assert.deepEqual(JSON.parse(files).filenames.map(file => path.basename(file)), [fixture.filename]);
  assert.ok(match.includes(fixture.text.trim()));
  assert.equal(miss, 'No matches found');
  assert.deepEqual(JSON.parse(empty).filenames, []);
});

test('unsupported workspace builtins are rejected', () => {
  for (const name of ['CodeMap', 'FindSymbol']) {
    assert.throws(() => new metacodes.Runtime({ tools: [name] }), /unknown built-in tools/);
  }
});

test('MCP resource and worktree builtins reach the provider tool surface', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'ready']]);
  const tools = ['ListMcpResourcesTool', 'ReadMcpResourceTool', 'EnterWorktree', 'ExitWorktree'];
  const { runtime, session } = open(t, { tools }, provider, workspace(t));
  assert.throws(() => runtime.connectConfigured({}), { code: 'INVALID_ARGUMENT' });
  assert.equal(session.setRunPolicy({}).configured_mcp, false);
  assert.throws(() => session.setRunPolicy({ configured_mcp: true }), { code: 'INVALID_ARGUMENT' });
  const result = await session.run('inspect the available tools');
  assert.equal(result.text, 'ready');
  assert.deepEqual(provider.requests[0].tools.map((tool) => tool.name).sort(), [...tools, 'ReadArtifact'].sort());
});

test('knowledge-graph builtins reach the provider tool surface', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'ready']]);
  const tools = ['KgRemember', 'KgRecall', 'KgContext'];
  const { session } = open(t, { tools }, provider, workspace(t));
  const result = await session.run('inspect the available tools');
  assert.equal(result.text, 'ready');
  assert.deepEqual(provider.requests[0].tools.map((tool) => tool.name).sort(), [...tools, 'ReadArtifact'].sort());
});

// The metacodes-kgd of the bundle built for this machine, with TinyKG beside it.
function bundledKgService() {
  if (process.env.METACODES_TEST_KGD) return process.env.METACODES_TEST_KGD;
  const os_ = { win32: 'windows', darwin: 'macos', linux: 'linux' }[process.platform];
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch];
  const root = path.resolve(__dirname, '../../../zig-out/agentcore');
  for (const name of fs.existsSync(root) ? fs.readdirSync(root) : []) {
    const manifestPath = path.join(root, name, 'manifest.json');
    if (!fs.existsSync(manifestPath)) continue;
    const { target } = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const kgd = path.join(root, name, 'bin', process.platform === 'win32' ? 'metacodes-kgd.exe' : 'metacodes-kgd');
    if (target.os === os_ && target.architecture === arch && fs.existsSync(kgd)) return kgd;
  }
  return null;
}

// The service outlives the Runtime that started it; stop every process whose
// command line names this test's state directory.
async function stopProcessesNaming(dir) {
  const running = () => {
    if (process.platform === 'win32') {
      const script = 'Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains($env:KG_TEST_DIR) } | ForEach-Object { $_.ProcessId }';
      const out = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script],
        { env: { ...process.env, KG_TEST_DIR: dir }, encoding: 'utf8' }).stdout || '';
      return out.split(/\s+/).filter(Boolean).map(Number).filter((pid) => pid !== process.pid);
    }
    const out = spawnSync('ps', ['-eo', 'pid=,args='], { encoding: 'utf8' }).stdout || '';
    return out.split('\n').map((line) => /^\s*(\d+)\s+(.*)$/.exec(line))
      .filter((match) => match && match[2].includes(dir)).map((match) => Number(match[1]))
      .filter((pid) => pid !== process.pid);
  };
  for (let attempt = 0; attempt < 50; attempt++) {
    const pids = running();
    if (pids.length === 0) return;
    for (const pid of pids) {
      try { process.kill(pid, attempt < 25 ? 'SIGTERM' : 'SIGKILL'); } catch { /* already gone */ }
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  assert.fail(`processes naming ${dir} did not stop`);
}

const kgService = bundledKgService();
const kgSkip = skip || (!kgService && process.env.METACODES_NODE_SDK_REQUIRE_LIB !== '1'
  ? 'no bundle with metacodes-kgd for this machine; run zig build agentcore:bundle'
  : false);

test('the bundled KG service remembers and recalls through a Session', { skip: kgSkip }, async (t) => {
  assert.ok(kgService, 'zig-out/agentcore has no bundle with metacodes-kgd for this machine');
  const cwd = workspace(t);
  const stateDir = path.join(cwd, 'state');
  fs.mkdirSync(stateDir);
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd, CODEX_HOME: cwd,
    CLAUDE_CONFIG_DIR: cwd, XDG_CONFIG_HOME: cwd, APPDATA: cwd, LOCALAPPDATA: cwd,
    METACODES_AGENTCORE_LIB: metacodes.candidateLibraryPaths().find((p) => fs.existsSync(p)) };
  delete env.METACODES_HOME;
  try {
    await promisify(execFile)(process.execPath, [path.join(__dirname, 'fixtures/knowledge-graph.js'), kgService, stateDir],
      { cwd, env, timeout: 120000 });
  } finally {
    // Before the workspace goes: on Windows a running service holds its files.
    await stopProcessesNaming(stateDir);
  }
});

test('a permission request reaches the handler and a deny holds', { skip }, async (t) => {
  const root = workspace(t);
  const target = path.join(root, 'out.txt');
  const requests = [];
  const provider = await withProvider(t, [['tool', 'Write', { file_path: target, content: 'x' }], ['echo']]);
  const { session } = open(t, { tools: ['Write'] }, provider, root, {
    onUiRequest: (request) => { requests.push(request); return request.denyOnce(); },
  });
  const result = await session.run('write a file');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].kind, 'permission');
  assert.equal(requests[0].data.tool.name, 'Write');
  assert.equal(fs.existsSync(target), false);
  assert.equal(result.stopReason, 'end_turn');
});

test('a credential-to-file request from the real library carries its reason, and a plain Bash request does not', { skip }, async (t) => {
  const root = workspace(t);
  const target = path.join(root, 'pw.txt');
  const requests = [];
  const provider = await withProvider(t, [
    ['tool', 'Bash', { command: `security find-generic-password -s x -w > ${target}` }],
    ['tool', 'Bash', { command: 'rm -r none-dir' }],
    ['echo'],
  ]);
  const { session } = open(t, { tools: ['Bash'] }, provider, root, {
    shell: 'unrestricted',
    onUiRequest: (request) => { requests.push(request); return request.denyOnce(); },
  });
  await session.run('save the password, then remove a directory');
  assert.equal(requests.length, 2);
  assert.equal(requests[0].reason, 'credential_to_file');
  assert.equal(requests[0].data.hard_to_undo, true);
  assert.equal(requests[1].reason, undefined);
  assert.equal(fs.existsSync(target), false);
});

test('an MCP tool permission request from the real library names its server', { skip }, (t) => {
  const root = workspace(t);
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'metacodes-node-home-')));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const mock = path.join(__dirname, 'mock_mcp_server.js');
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ mcpServers: { plc: { command: process.execPath, args: [mock] } } }));
  const child = `
const metacodes = require(${JSON.stringify(path.join(__dirname, '..'))});
const { startMockProvider } = require(${JSON.stringify(path.join(__dirname, 'mock_provider.js'))});
(async () => {
  const root = ${JSON.stringify(root)};
  const provider = await startMockProvider([['tool', 'mcp__plc__echo', { message: 'hi' }], ['echo']]);
  const runtime = new metacodes.Runtime({});
  runtime.connectConfigured({ workspace_root: root, server: 'plc' });
  for (let i = 0; i < 200; i += 1) {
    if (runtime.describeMcp().configured.state !== 'connecting') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const requests = [];
  const session = runtime.session('mock-model', {
    baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root,
    onUiRequest: (request) => { requests.push({ tool: request.data.tool, server: request.toolServer }); return request.denyOnce(); },
  });
  session.setRunPolicy({ configured_mcp: true });
  await session.run('ping it');
  console.log(JSON.stringify(requests));
  await provider.close();
  runtime.close();
})().catch((error) => { console.error(error); process.exit(1); });
`;
  const run = spawnSync(process.execPath, ['-e', child], {
    env: { ...process.env, METACODES_HOME: home }, encoding: 'utf8', timeout: 120000,
  });
  assert.equal(run.status, 0, run.stderr);
  const requests = JSON.parse(run.stdout.trim().split('\n').pop());
  assert.equal(requests.length, 1);
  assert.equal(requests[0].tool.namespace, 'mcp');
  assert.equal(requests[0].tool.name, 'echo');
  assert.equal(requests[0].server, 'plc');
});

test('an async allow lets the write happen', { skip }, async (t) => {
  const root = workspace(t);
  const target = path.join(root, 'out.txt');
  const provider = await withProvider(t, [['tool', 'Write', { file_path: target, content: 'written' }], ['text', 'done']]);
  const { session } = open(t, { tools: ['Write'] }, provider, root, {
    onUiRequest: async (request) => request.allowOnce(),
  });
  const result = await session.run('write a file');
  assert.equal(fs.readFileSync(target, 'utf8'), 'written');
  assert.equal(result.text, 'done');
});

test('without a handler the write is not allowed', { skip }, async (t) => {
  const root = workspace(t);
  const target = path.join(root, 'out.txt');
  const provider = await withProvider(t, [['tool', 'Write', { file_path: target, content: 'x' }], ['text', 'ok']]);
  const { session } = open(t, { tools: ['Write'] }, provider, root);
  await session.run('write a file');
  assert.equal(fs.existsSync(target), false);
});

test('stream yields events and then the result', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'streamed']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const stream = session.stream('go');
  const tags = [];
  for await (const event of stream) tags.push(Object.keys(event)[0]);
  assert.ok(tags.includes('text_chunk'));
  assert.equal((await stream.result).text, 'streamed');
});

test('a throwing listener rejects the Run and the session survives', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'answer'], ['text', 'answer']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  await assert.rejects(session.run('one', { onEvent: () => { throw new TypeError('listener bug'); } }), /listener bug/);
  const result = await session.run('two');
  assert.equal(result.text, 'answer');
});

test('idle observations stay on the Session when the next Run starts', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'answer']]);
  const allEvents = [];
  const runEvents = [];
  const { session } = open(t, { tools: [] }, provider, workspace(t), {
    diagnosticEvents: true, extendedEvents: true, onEvent: (event) => allEvents.push(event),
  });
  session.setPermissionMode('accept_edits');
  const result = await session.run('one', { onEvent: (event) => runEvents.push(event) });
  assert.equal(result.text, 'answer');
  assert.equal(allEvents.filter((event) => event.config_changed).length, 1);
  assert.equal(runEvents.filter((event) => event.config_changed).length, 0);
  assert.ok(runEvents.some((event) => event.diag_turn_begin));
  assert.ok(runEvents.some((event) => Object.hasOwn(event, 'stream_begin')));
  session.setPermissionMode('accept_edits');
  session.pollEvents();
  await new Promise(setImmediate);
  assert.equal(allEvents.filter((event) => event.config_changed).length, 1);
});

test('idle inputs continue existing history without an extra user message', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'answer']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  await assert.rejects(session.continueHistory(), (error) => error.code === 'INVALID_STATE' && /NothingToContinue/.test(error.diagnostic));
  session.appendInput('input-alpha');
  session.appendInput([{ kind: 'text', text: 'input-beta' }, { kind: 'text', text: 'input-gamma' }]);
  assert.equal(provider.requests.length, 0);
  const result = await session.continueHistory();
  assert.equal(result.text, 'answer');
  assert.equal(provider.requests.length, 1);
  assert.equal(session.describe().conversation.message_count, 3);
  assert.equal(result.inputAccepted, 0);
  assert.equal(result.inputAdopted, 0);
  const message = JSON.stringify(provider.requests[0].messages);
  assert.ok(message.indexOf('input-alpha') < message.indexOf('input-beta'));
  assert.ok(message.indexOf('input-beta') < message.indexOf('input-gamma'));
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const lastUserBlocks = (request) => request.messages.findLast((message) => message.role === 'user').content;

test('run and stream send text and image parts in order as one user message', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'one'], ['text', 'two']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t), {
    modelCapabilities: [{ model: 'mock-model', imageInput: true }],
  });
  const parts = [
    { kind: 'text', text: 'before' },
    { kind: 'image', mediaType: 'image/png', data: PNG },
    { kind: 'text', text: 'after' },
  ];
  const running = session.run(parts);
  parts[0].text = 'changed';
  parts.length = 1;
  assert.equal((await running).text, 'one');
  const sent = lastUserBlocks(provider.requests[0]).slice(-3);
  assert.deepEqual(sent.map((block) => block.type), ['text', 'image', 'text']);
  assert.equal(sent[0].text, 'before');
  assert.deepEqual(sent[1].source, { type: 'base64', media_type: 'image/png', data: PNG });
  assert.equal(sent[2].text, 'after');
  assert.equal((await session.stream([{ kind: 'text', text: 'streamed' }]).result).text, 'two');
  assert.equal(lastUserBlocks(provider.requests[1]).at(-1).text, 'streamed');
});

test('a malformed or refused part ends the Run before any request and the session survives', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'still works']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  for (const parts of [[], [undefined], [{ type: 'text', text: 'x' }], [{ kind: 'text' }], [{ kind: 'image', mediaType: 'image/png' }], new Array(1)]) {
    await assert.rejects(session.run(parts), TypeError);
  }
  await assert.rejects(session.run(Object.create(null)), TypeError);
  assert.throws(() => session.appendInput([{ kind: 'image', data: PNG }]), TypeError);
  await assert.rejects(session.run([{ kind: 'image', mediaType: 'image/png', data: PNG }]),
    (error) => error.code === 'IMAGE_INPUT_CAPABILITY_UNKNOWN');
  await assert.rejects(session.run([{ kind: 'image', mediaType: 'image/png', data: 'AAAA' }]),
    (error) => error.code === 'INVALID_ARGUMENT');
  assert.equal(provider.requests.length, 0);
  assert.equal((await session.run('hello')).text, 'still works');
});

test('context blocks lead the user message of the Run they are given to', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'one'], ['text', 'two']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  await session.run('question', { contextBlocks: [{ label: 'page', text: 'first fact' }, { label: 'cursor', text: 'second fact' }] });
  const blocks = lastUserBlocks(provider.requests[0]).map((block) => block.text);
  const context = blocks.findIndex((text) => text.includes('# page\nfirst fact') && text.includes('# cursor\nsecond fact'));
  assert.ok(context >= 0 && context < blocks.lastIndexOf('question'));
  assert.ok(blocks[context].indexOf('first fact') < blocks[context].indexOf('second fact'));
  for (const contextBlocks of [{}, [null], [{ label: 'page' }], [{ label: 1, text: 'x' }]]) {
    await assert.rejects(session.run('x', { contextBlocks }), TypeError);
  }
  await assert.rejects(session.run('x', { contextBlocks: new Array(33).fill({ label: 'a', text: 'b' }) }), RangeError);
  await assert.rejects(session.run('x', { contextBlocks: [{ label: '!', text: 'b' }] }), (error) => error.code === 'INVALID_ARGUMENT');
  await assert.rejects(session.continueHistory({ contextBlocks: [{ label: 'a', text: 'b' }] }), (error) => error.code === 'INVALID_ARGUMENT');
  assert.equal(provider.requests.length, 1);
  await session.run('next');
  assert.ok(!JSON.stringify(lastUserBlocks(provider.requests[1])).includes('first fact'));
});

test('a prompt profile edits the system prompt of every Run', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'one'], ['text', 'two'], ['text', 'three'], ['text', 'four']]);
  const root = workspace(t);
  const promptProfile = [
    { op: 'replace', id: 'metacodes:identity', text: 'You are the Paper assistant.' },
    { op: 'add', id: 'host:rules', order: 150, text: 'Work in {{workspace_root}} with {{model}}.', interpolate: true },
    { op: 'remove', id: 'metacodes:tone' },
  ];
  const { runtime, session } = open(t, { tools: [] }, provider, root, { promptProfile });
  const events = [];
  await session.run('hello', { onEvent: (event) => events.push(event) });
  const { system } = provider.requests[0];
  assert.match(system, /You are the Paper assistant\./);
  assert.ok(system.includes(`Work in ${root} with mock-model.`), system);
  const plain = runtime.session('mock-model', { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root });
  await plain.run('hello');
  assert.doesNotMatch(provider.requests[1].system, /Paper assistant|Work in /);
  const ids = events.find((event) => event.prompt_manifest).prompt_manifest.sections.map((section) => section.id);
  assert.ok(ids.includes('host:rules') && !ids.includes('metacodes:tone'), ids.join());
  assert.deepEqual(session.describe().prompt.profile, [
    { ...promptProfile[0], order: 0, interpolate: false },
    promptProfile[1],
    { ...promptProfile[2], order: 0, text: '', interpolate: false },
  ]);

  session.setPromptProfile([{ op: 'add', id: 'host:rules', order: -5, text: 'Answer in French.' }]);
  await session.run('again');
  assert.match(provider.requests[2].system, /Answer in French\./);
  assert.doesNotMatch(provider.requests[2].system, /Paper assistant/);
  session.setPromptProfile(null);
  await session.run('and again');
  assert.equal(provider.requests[3].system, provider.requests[1].system);
  assert.deepEqual(session.describe().prompt.profile, []);
});

test('a refused prompt profile changes nothing', { skip }, async (t) => {
  const provider = await withProvider(t, [['tool', 'probe', {}], ['text', 'done']]);
  const kept = [{ op: 'add', id: 'host:kept', order: 1, text: 'kept', interpolate: false }];
  let busy;
  const probe = metacodes.tool({
    name: 'probe',
    handler: () => {
      try { session.setPromptProfile(null); } catch (error) { busy = error; }
      return 'ok';
    },
  });
  const { runtime, session } = open(t, { tools: [], hostTools: [probe] }, provider, workspace(t), {
    promptProfile: kept, permissionMode: 'bypassPermissions',
  });
  const add = { op: 'add', id: 'host:a', text: 'a' };
  const refusals = [
    ['add', TypeError], [{ sections: [] }, TypeError], [[null], TypeError], [['add'], TypeError],
    [[{ ...add, op: 'append' }], TypeError], [[{ ...add, op: undefined }], TypeError], [[{ ...add, op: 'toString' }], TypeError],
    [[{ ...add, id: 7 }], TypeError], [[{ ...add, text: null }], TypeError], [[{ ...add, order: 1.5 }], TypeError],
    [[{ ...add, interpolate: 1 }], TypeError], [[{ ...add, title: 'x' }], /no field title/],
    [[{ op: 'replace', id: 'metacodes:safety-policy', text: 'x' }], { code: 'INVALID_ARGUMENT' }],
    [[{ op: 'remove', id: 'metacodes:identity' }], { code: 'INVALID_ARGUMENT' }],
    [[add, add], { code: 'INVALID_ARGUMENT' }],
    [[{ ...add, text: '{{user}}', interpolate: true }], { code: 'INVALID_ARGUMENT' }],
    [[{ ...add, text: 'x'.repeat(64 * 1024 + 1) }], { code: 'RESOURCE_LIMIT' }],
  ];
  const sessions = runtime.sessions.size;
  for (const [profile, expected] of refusals) {
    assert.throws(() => session.setPromptProfile(profile), expected, JSON.stringify(profile).slice(0, 80));
    assert.throws(() => runtime.session('mock-model', { apiKey: 'test-key', promptProfile: profile }), expected);
  }
  assert.throws(() => session.setPromptProfile(undefined), TypeError);
  assert.equal(runtime.sessions.size, sessions);
  const run = session.run('call the probe');
  assert.throws(() => session.setPromptProfile(null), { code: 'BUSY' });
  assert.equal((await run).text, 'done');
  assert.equal(busy.code, 'BUSY');
  assert.deepEqual(session.describe().prompt.profile, kept);
  assert.match(provider.requests[1].system, /kept/);
});

test('a part that starts a Run while it is read does not lose that Run', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'inner'], ['text', 'later']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  let inner;
  const part = { kind: 'text', get text() { inner = session.run('inner'); return 'outer'; } };
  await assert.rejects(session.run([part]), /already active/);
  assert.equal((await inner).text, 'inner');
  assert.equal((await session.run('later')).text, 'later');
});

test('a Run whose request exceeds the durable budget says how much it needed', { skip }, async (t) => {
  const provider = await withProvider(t, []);
  const { session } = open(t, { tools: [] }, provider, workspace(t), {
    modelCapabilities: [{ model: 'mock-model', maxInputTokens: 4_000_000_000, maxTokens: 1000 }],
  });
  for (let index = 0; index < 3; index += 1) session.appendInput('x'.repeat(5.5 * 1024 * 1024));
  const result = await session.run('go');
  assert.equal(result.stopReason, 'checkpoint_budget_exhausted');
  assert.equal(result.checkpointOutcome, 'budget_exhausted');
  assert.ok(result.requiredCheckpointBytes > 16n * 1024n * 1024n);
  assert.equal(provider.requests.length, 0);
});

test('a result names its Run and reports the checkpoint budget', { skip }, async (t) => {
  const provider = await withProvider(t, [['tool', 'which_run', {}], ['text', 'done'], ['text', 'again']]);
  let seen = 0n;
  const which = metacodes.tool({ name: 'which_run', handler: (args, context) => { seen = context.runId; return 'ok'; } });
  const { session } = open(t, { tools: [], hostTools: [which] }, provider, workspace(t), { permissionMode: 'full_access' });
  const first = await session.run('go');
  assert.equal(first.runId, 1n);
  assert.equal(first.runId, seen);
  assert.equal(first.checkpointOutcome, 'none');
  assert.equal(first.compactionRecommended, false);
  assert.equal(first.durableUsageBytes, BigInt(session.describe().budget.durable_usage_bytes));
  assert.ok(first.durableUsageBytes > 0n);
  assert.equal(first.requiredCheckpointBytes, 0n);
  const second = await session.run('go on');
  assert.equal(second.runId, 2n);
  assert.ok(second.durableUsageBytes > first.durableUsageBytes);
  const stopped = session.run('never sent');
  session.abort();
  const aborted = await stopped;
  assert.equal(aborted.runId, 3n);
  assert.deepEqual(
    [aborted.stopReason, aborted.checkpointOutcome, aborted.compactionRecommended, aborted.durableUsageBytes, aborted.requiredCheckpointBytes],
    ['aborted', 'none', false, 0n, 0n],
  );
});

test('pending input probes end the job wait normally and validate their result', { skip }, async (t) => {
  for (const invalid of [false, true]) {
    const provider = await withProvider(t, [
      ['tool', 'Bash', { command: 'sleep 30', run_in_background: true }], ['text', 'waiting'],
    ]);
    let calls = 0;
    const { session } = open(t, { tools: ['Bash'] }, provider, workspace(t), {
      permissionMode: 'full_access', shell: 'unrestricted',
      hasPendingInput: (run) => {
        calls += 1;
        assert.equal(run.runId, 1n);
        assert.match(run.sessionId, /^[0-9a-f]{24}$/);
        return invalid ? Promise.resolve(true) : true;
      },
    });
    session.setRunPolicy({ background_job_notifications: true });
    if (invalid) {
      await assert.rejects(session.run('start a background command'), /hasPendingInput must return a boolean/);
      await assert.rejects(session.run('poisoned'), (error) => error.code === 'INVALID_STATE');
    } else {
      const result = await session.run('start a background command');
      assert.equal(result.stopReason, 'end_turn');
      assert.equal(result.inputAccepted, 0);
      assert.equal(result.inputAdopted, 0);
    }
    assert.equal(calls, 1);
    assert.equal(provider.requests.length, 2);
    session.close();
  }
});

test('a second concurrent run on one session is refused', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'first'], ['text', 'second']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const first = session.run('one');
  await assert.rejects(session.run('two'), /already active/);
  assert.equal((await first).text, 'first');
});

test('a 96-byte Transcript table has no import_progress', { skip }, async (t) => {
  const provider = await withProvider(t, []);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  assert.equal(session._native.transcriptTableHasImportProgress(96), false);
  assert.equal(session._native.transcriptTableHasImportProgress(103), false);
  assert.equal(session._native.transcriptTableHasImportProgress(104), true);
});

test('directories are described in the shape of the fixture', { skip }, async (t) => {
  const tables = JSON.parse(fs.readFileSync(path.join(__dirname, '../../fixtures/agentcore-json-tables-v1.json'), 'utf8'));
  const expected = tables.runtime_describe_directories;
  const runtime = new metacodes.Runtime({ tools: [] });
  t.after(() => runtime.close());
  const described = await runtime.describeDirectories();
  assert.deepEqual(Object.keys(described).sort(), Object.keys(expected).sort());
  for (const name of ['shared_sessions_root', 'metacodes_sessions_root', 'metacodes_sessions_in_use']) {
    assert.deepEqual(Object.keys(described[name]).sort(), Object.keys(expected[name]).sort());
  }
  assert.ok(['some', 'none', 'unknown'].includes(described.unmoved_legacy_sessions));
});

test('each optional Session tail is read at its own end offset', { skip }, async (t) => {
  const provider = await withProvider(t, []);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const tails = (size, abortShell) => session._native.sessionTableTails(size, abortShell);
  assert.deepEqual(tails(72, true), { runInputConstrained: false, abortShell: false });
  assert.deepEqual(tails(80, true), { runInputConstrained: true, abortShell: false });
  assert.deepEqual(tails(88, true), { runInputConstrained: true, abortShell: true });
  assert.deepEqual(tails(88, false), { runInputConstrained: true, abortShell: false });
  assert.throws(() => session.abortShell(9), (error) => error.code === 'INVALID_STATE');
  assert.throws(() => session.abortShell(0), (error) => error.code === 'INVALID_ARGUMENT');
});

test('two sessions run concurrently', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'same'], ['text', 'same']]);
  const runtime = new metacodes.Runtime({ tools: [] });
  t.after(() => runtime.close());
  const root = workspace(t);
  const options = { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root };
  const [a, b] = await Promise.all([
    runtime.session('mock-model', options).run('a'),
    runtime.session('mock-model', options).run('b'),
  ]);
  assert.equal(a.text, 'same');
  assert.equal(b.text, 'same');
});

test('a shell tool requires a shell policy', { skip }, async (t) => {
  const provider = await withProvider(t, []);
  const runtime = new metacodes.Runtime({ tools: ['Bash'] });
  t.after(() => runtime.close());
  assert.throws(
    () => runtime.session('mock-model', { baseUrl: provider.baseUrl, apiKey: 'k', workspace: workspace(t), tools: ['Bash'] }),
    (error) => error.code === 'INVALID_ARGUMENT',
  );
});

test('the Host reads a model task ledger from event callbacks', { skip }, async (t) => {
  const provider = await withProvider(t, [
    ['tool', 'TaskCreate', { subject: 'parser', description: 'write it', activeForm: 'writing' }],
    ['tool', 'TaskUpdate', { taskId: '1', status: 'completed', owner: 'worker' }],
    ['text', 'done'],
  ]);
  const { session } = open(t, { tools: ['TaskCreate', 'TaskUpdate'] }, provider, workspace(t), { permissionMode: 'full_access' });
  const snapshots = [];
  const result = await session.run('plan', { onEvent: () => snapshots.push(session.listTasks()) });
  const { tasks } = session.listTasks();
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].subject, 'parser');
  assert.equal(tasks[0].active_form, 'writing');
  assert.equal(tasks[0].owner, 'worker');
  assert.equal(tasks[0].status, 'completed');
  assert.ok(tasks[0].completed_ms > 0);
  assert.ok(snapshots.some((snapshot) => snapshot.tasks.some((row) => row.status === 'pending')));
});

test('describe and setModel', { skip }, async (t) => {
  const provider = await withProvider(t, []);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  assert.equal(session.describe().model, 'mock-model');
  assert.deepEqual(session.listTasks(), { tasks: [] });
  assert.deepEqual(session.listJobs().teamwork, { pending_run_id: null, runs: [] });
  assert.throws(() => session.abortTeamworkInterview('unknown'), { code: 'INVALID_STATE' });
  session.setModel('mock-model-2');
  assert.equal(session.describe().model, 'mock-model-2');
});

test('unknown built-in tools are rejected', { skip }, () => {
  assert.throws(() => new metacodes.Runtime({ tools: ['Telepathy'] }), /unknown built-in tools/);
});

// A regression of the tests below hangs instead of failing (AgentCore waits
// for a call that never completes), so each carries a timeout.
const TIMEOUT = 30_000;

// -- results a handler cannot serialize ------------------------------------

test('a tool result JSON.stringify throws on is a model-visible error, not a crash', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'big', {}], ['echo']]);
  const big = metacodes.tool({ name: 'big', description: 'Returns a BigInt.', handler: () => ({ n: 1n }) });
  const { session } = open(t, { tools: [], hostTools: [big] }, provider, workspace(t), { permissionMode: 'full_access' });
  const result = await session.run('go');
  assert.match(result.text, /TypeError/);
  assert.equal(result.stopReason, 'end_turn');
});

test('a tool result JSON.stringify drops is a model-visible error', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'fn', {}], ['echo']]);
  const fn = metacodes.tool({ name: 'fn', description: 'Returns a function.', handler: () => () => 1 });
  const { session } = open(t, { tools: [], hostTools: [fn] }, provider, workspace(t), { permissionMode: 'full_access' });
  const result = await session.run('go');
  assert.match(result.text, /fn result is not JSON-serializable/);
});

test('a UI answer JSON.stringify throws on rejects the Run and the session survives', { skip, timeout: TIMEOUT }, async (t) => {
  const root = workspace(t);
  const target = path.join(root, 'out.txt');
  const provider = await withProvider(t, [
    ['tool', 'Write', { file_path: target, content: 'x' }], ['text', 'unused'], ['text', 'second'],
  ]);
  const { session } = open(t, { tools: ['Write'] }, provider, root, { onUiRequest: () => ({ bad: 1n }) });
  await assert.rejects(session.run('write'), TypeError);
  assert.equal(fs.existsSync(target), false);
  const again = await session.run('hi');
  assert.equal(again.text, 'second');
});

test('a handler rejecting with a value that has no string form still answers the call', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'odd', {}], ['echo']]);
  const odd = metacodes.tool({ name: 'odd', description: 'Throws a bare object.', handler: () => { throw Object.create(null); } });
  const { session } = open(t, { tools: [], hostTools: [odd] }, provider, workspace(t), { permissionMode: 'full_access' });
  const result = await session.run('go');
  assert.match(result.text, /Error/);
  assert.equal(result.stopReason, 'end_turn');
});

// -- an active Run: submit, abort, close -----------------------------------

function blockingTool() {
  let release;
  let started;
  const startedPromise = new Promise((resolve) => { started = resolve; });
  const released = new Promise((resolve) => { release = resolve; });
  const wait = metacodes.tool({
    name: 'wait',
    description: 'Waits for the test.',
    // Capped so a broken test fails instead of holding the suite.
    // unref(): the cap must not keep the test process alive after the suite.
    handler: async () => {
      started();
      await Promise.race([released, new Promise((resolve) => setTimeout(resolve, 10_000).unref())]);
      return 'waited';
    },
  });
  return { wait, started: startedPromise, release };
}

test('submit hands the active Run more input', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'wait', {}], ['text', 'done']]);
  const { wait, started, release } = blockingTool();
  const { session } = open(t, { tools: [], hostTools: [wait] }, provider, workspace(t), { permissionMode: 'full_access' });
  const run = session.run('start');
  await started;
  session.submit('and mention the weather');
  release();
  const result = await run;
  assert.equal(result.inputAccepted, 1);
  assert.equal(result.inputAdopted, 1);
  assert.match(JSON.stringify(provider.requests[1].messages), /and mention the weather/);
});

test('submitted input IDs correlate adoption within each Run', { skip, timeout: TIMEOUT }, async t => {
  const runs = require('../../fixtures/submitted-input-ids.json');
  const provider = await withProvider(t, runs.flatMap(() => [['tool', 'send', {}], ['text', 'done']]));
  let requested, receipts;
  const send = metacodes.tool({ name: 'send', handler: () => {
    for (const id of requested) {
      try { receipts.push(id === null ? session.submit('auto') : session.submit('chosen', { inputId: id })); }
      catch (error) { receipts.push(error.code); }
    }
    return 'sent';
  } });
  const { session } = open(t, { tools: [], hostTools: [send] }, provider, workspace(t), { permissionMode: 'full_access' });
  for (const run of runs) {
    requested = run.requested;
    receipts = [];
    const adopted = [];
    const result = await session.run('send inputs', { onEvent: event => {
      if (event.input_adopted) adopted.push(event.input_adopted.input_id);
    } });
    assert.equal(result.stopReason, 'end_turn');
    assert.deepEqual(receipts, run.receipts);
    assert.deepEqual(adopted, run.adopted);
  }
});

const BACKGROUND_TASK = { description: 'echo', prompt: 'Echo one', run_in_background: true };

async function waitForAgentJob(session) {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const agents = (session.listJobs().agent || []);
    if (agents.length === 1 && agents[0].status !== 'running') return agents[0];
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('the background sub-agent did not finish');
}

test('a background sub-agent calls a Host tool after its Run returned, with the Run and the listed job', { skip, timeout: TIMEOUT }, async (t) => {
  const seen = [];
  const echo = metacodes.tool({
    name: 'echo',
    description: 'Echo a value.',
    inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    handler: (args, context) => {
      seen.push(context);
      return 'host-ok';
    },
  });
  const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'echo', { text: 'hello' }], ['echo']]);
  const { session } = open(t, { tools: ['Task'], hostTools: [echo] }, provider, workspace(t), { permissionMode: 'auto' });
  await session.run('PARENT delegate', { maxTurns: 1 });
  const job = await waitForAgentJob(session);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].runId, 1n);
  assert.equal(seen[0].jobId, job.id);
  assert.ok(seen[0].sessionId.length > 0);
  assert.equal(job.status, 'done');
  assert.match(JSON.stringify(provider.requests[2].messages), /host-ok/);
  session.close();
});

test('background Host tools off hides the Host tool from the background sub-agent', { skip, timeout: TIMEOUT }, async (t) => {
  const echo = metacodes.tool({ name: 'echo', description: 'Echo a value.', handler: () => { throw new Error('must not run'); } });
  const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['text', 'child done']]);
  const { session } = open(t, { tools: ['Task'], hostTools: [echo] }, provider, workspace(t), { permissionMode: 'auto', backgroundHostTools: false });
  await session.run('PARENT delegate', { maxTurns: 1 });
  await waitForAgentJob(session);
  session.close();
  assert.ok(provider.requests[0].tools.some((advertised) => advertised.name === 'echo'));
  assert.ok(!provider.requests[1].tools.some((advertised) => advertised.name === 'echo'));
});

test('close returns while a background Host call is pending, and the background sub-agent makes no further request', { skip, timeout: TIMEOUT }, async (t) => {
  let entered;
  const enteredPromise = new Promise((resolve) => { entered = resolve; });
  const hold = metacodes.tool({
    name: 'hold',
    description: 'Never answers.',
    handler: () => {
      entered();
      return new Promise(() => {});
    },
  });
  const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'hold', {}], ['text', 'never sent']]);
  const { session } = open(t, { tools: ['Task'], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'auto' });
  await session.run('PARENT delegate', { maxTurns: 1 });
  await enteredPromise;
  session.close();
  assert.equal(session._handle, null);
  assert.equal(provider.requests.length, 2);
});

test('close and stopBackgroundWork from a background Host callback return BUSY, and the call still answers its result', { skip, timeout: TIMEOUT }, async (t) => {
  let session;
  const outcomes = {};
  const probe = metacodes.tool({
    name: 'probe',
    description: 'Tries to close its own Session.',
    handler: () => {
      try { session.close(); outcomes.close = 'closed'; } catch (error) { outcomes.close = error.code; }
      try { session.stopBackgroundWork(); outcomes.stop = 'stopped'; } catch (error) { outcomes.stop = error.code; }
      return 'host-ok';
    },
  });
  const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'probe', {}], ['echo']]);
  ({ session } = open(t, { tools: ['Task'], hostTools: [probe] }, provider, workspace(t), { permissionMode: 'auto' }));
  await session.run('PARENT delegate', { maxTurns: 1 });
  const job = await waitForAgentJob(session);
  assert.deepEqual(outcomes, { close: 'BUSY', stop: 'BUSY' });
  assert.equal(job.status, 'done');
  assert.match(JSON.stringify(provider.requests[2].messages), /host-ok/);
  assert.doesNotMatch(JSON.stringify(provider.requests[2].messages), /session closing/);
  session.close();
  assert.equal(session._handle, null);
});

function holdTool(options) {
  const calls = [];
  let entered;
  const tool = metacodes.tool({
    name: 'hold', description: 'Answers when told to.', ...options,
    handler: (_args, context) => new Promise((resolve) => { calls.push({ context, resolve }); entered(); }),
  });
  return { tool, calls, entered: new Promise((resolve) => { entered = resolve; }) };
}

test('cancelling a later Run leaves a background Host call pending, and its answer still arrives', { skip, timeout: TIMEOUT }, async (t) => {
  const hold = holdTool();
  const provider = await withProvider(t, [
    ['tool', 'Task', BACKGROUND_TASK], ['tool', 'hold', {}], ['tool', 'hold', {}], ['echo'],
  ]);
  const { session } = open(t, { tools: ['Task'], hostTools: [hold.tool] }, provider, workspace(t), { permissionMode: 'auto' });
  await session.run('PARENT delegate', { maxTurns: 1 });
  await hold.entered;
  const [background] = hold.calls;
  const later = session.run('PARENT again');
  while (hold.calls.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  const foreground = hold.calls[1];
  assert.equal(foreground.context.jobId, null);
  assert.equal(foreground.context.runId, 2n);
  session.abort();
  assert.equal((await later).stopReason, 'aborted');
  assert.equal(foreground.context.signal.aborted, true);
  assert.equal(background.context.signal.aborted, false);
  background.resolve('host-ok');
  const job = await waitForAgentJob(session);
  assert.equal(job.id, background.context.jobId);
  assert.equal(job.status, 'done');
  assert.match(JSON.stringify(provider.requests[3].messages), /host-ok/);
  session.close();
});

test('a background Host call past its deadline fails alone, without aborting the Run in progress', { skip, timeout: TIMEOUT }, async (t) => {
  const hold = holdTool({ timeoutMs: 300, abortOnTimeout: true });
  const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'hold', {}], ['echo'], ['text', 'later']]);
  const { session } = open(t, { tools: ['Task'], hostTools: [hold.tool] }, provider, workspace(t), { permissionMode: 'auto' });
  await session.run('PARENT delegate', { maxTurns: 1 });
  const job = await waitForAgentJob(session);
  assert.equal(job.status, 'done');
  assert.equal(hold.calls[0].context.signal.reason.name, 'TimeoutError');
  assert.match(JSON.stringify(provider.requests[2].messages), /hold timed out/);
  assert.equal((await session.run('PARENT again')).stopReason, 'end_turn');
  session.close();
});

for (const [name, stop, reason] of [
  ['close', (session) => session.close(), 'Session closed'],
  ['closeAsync', (session) => session.closeAsync(), 'Session closed'],
  ['stopBackgroundWork', (session) => session.stopBackgroundWork(), 'Background jobs stopped'],
  ['stopBackgroundWorkAsync', (session) => session.stopBackgroundWorkAsync(), 'Background jobs stopped'],
]) {
  test(`${name} ends a pending background Host call and aborts its signal`, { skip, timeout: TIMEOUT }, async (t) => {
    const hold = holdTool();
    const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'hold', {}], ['text', 'never sent']]);
    const { session } = open(t, { tools: ['Task'], hostTools: [hold.tool] }, provider, workspace(t), { permissionMode: 'auto' });
    await session.run('PARENT delegate', { maxTurns: 1 });
    await hold.entered;
    await stop(session);
    assert.equal(hold.calls[0].context.signal.reason.message, reason);
    hold.calls[0].resolve('too late');
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(provider.requests.length, 2);
    session.close();
  });
}

test('two worker threads each refuse a close from their own handler without overwriting each other', { skip, timeout: TIMEOUT }, async (t) => {
  const { Worker } = require('node:worker_threads');
  const script = `
    const { parentPort, workerData } = require('node:worker_threads');
    const fs = require('node:fs');
    const os = require('node:os');
    const path = require('node:path');
    const metacodes = require(workerData.entry);
    const { startMockProvider } = require(workerData.mock);
    const pause = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
    (async () => {
      const outcomes = [];
      for (let round = 0; round < 3; round += 1) {
        const provider = await startMockProvider([['tool', 'Task', ${JSON.stringify(BACKGROUND_TASK)}], ['tool', 'probe', {}], ['echo']]);
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'metacodes-worker-'));
        const seen = {};
        let session;
        const probe = metacodes.tool({
          name: 'probe',
          description: 'Tries to close its own Session.',
          handler: () => {
            pause();
            try { session.close(); seen.close = 'closed'; } catch (error) { seen.close = error.code; }
            return 'host-ok';
          },
        });
        const runtime = new metacodes.Runtime({ tools: ['Task'], hostTools: [probe] });
        session = runtime.session('mock-model', { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root, permissionMode: 'auto' });
        await session.run('PARENT delegate', { maxTurns: 1 });
        for (let attempt = 0; attempt < 1000; attempt += 1) {
          const agents = session.listJobs().agent || [];
          if (agents.length === 1 && agents[0].status !== 'running') break;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
        outcomes.push(seen.close);
        runtime.close();
        provider.close();
        fs.rmSync(root, { recursive: true, force: true });
      }
      parentPort.postMessage({ outcomes });
    })().catch((error) => parentPort.postMessage({ error: String((error && error.stack) || error) }));
  `;
  const runWorker = () => new Promise((resolve, reject) => {
    const worker = new Worker(script, {
      eval: true,
      workerData: { entry: path.join(__dirname, '..'), mock: path.join(__dirname, 'mock_provider.js') },
    });
    worker.once('message', (message) => (message.error ? reject(new Error(message.error)) : resolve(message.outcomes)));
    worker.once('error', reject);
  });
  const [first, second] = await Promise.all([runWorker(), runWorker()]);
  assert.deepEqual(first, ['BUSY', 'BUSY', 'BUSY']);
  assert.deepEqual(second, ['BUSY', 'BUSY', 'BUSY']);
});

test('updateCredential from a tool changes the next request', { skip, timeout: TIMEOUT }, async (t) => {
  let session;
  const rotate = metacodes.tool({
    name: 'rotate',
    description: 'Rotates the provider key.',
    handler: async () => {
      session.updateCredential('rotated-key');
      return 'rotated';
    },
  });
  const provider = await withProvider(t, [['tool', 'rotate', {}], ['text', 'done'], ['text', 'again']]);
  ({ session } = open(t, { tools: [], hostTools: [rotate] }, provider, workspace(t), { permissionMode: 'full_access', apiKey: 'first-key' }));
  const result = await session.run('rotate the key');
  assert.equal(result.text, 'done');
  assert.throws(() => session.updateCredential('bad key'), (error) => !String(error.message).includes('bad key'));
  await session.run('once more');
  // The Run's first request used the creation key; the turn after the tool,
  // and the next Run after the refused update, the rotated one.
  assert.deepEqual(provider.authorizations, ['Bearer first-key', 'Bearer rotated-key', 'Bearer rotated-key']);
});

test('abort stops the active Run', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'wait', {}], ['text', 'never asked']]);
  const { wait, started, release } = blockingTool();
  const { session } = open(t, { tools: [], hostTools: [wait] }, provider, workspace(t), { permissionMode: 'full_access' });
  const run = session.run('start');
  await started;
  session.abort();
  release();
  const result = await run;
  assert.equal(result.stopReason, 'aborted');
  assert.equal(provider.requests.length, 1);
});

test('abort targets its Run and wakes an unresolved host call', { skip, timeout: TIMEOUT }, async (t) => {
  let started;
  const pending = new Promise(resolve => { started = resolve; });
  let finish;
  const wait = metacodes.tool({ name: 'wait', handler: (_, context) => {
    started(context);
    return new Promise(resolve => { finish = resolve; });
  } });
  const provider = await withProvider(t, [['tool', 'wait', {}], ['text', 'next']]);
  const { session } = open(t, { tools: [], hostTools: [wait] }, provider, workspace(t), { permissionMode: 'full_access' });
  const sessionId = session.describe().session_id;
  const stream = session.stream('start', { contextBlocks: [{ label: 'host', text: 'call context' }] });
  const context = await pending;
  assert.equal(context.sessionId, sessionId);
  assert.equal(context.runId, 1n);
  assert.equal(context.callId, 1n);
  assert.equal(stream.abort(metacodes.ABORT_TIMEOUT), 'OK');
  assert.equal(context.signal.aborted, true);
  assert.ok(context.signal.reason instanceof DOMException);
  assert.equal(context.signal.reason.name, 'AbortError');
  assert.equal((await stream.result).stopReason, 'aborted');
  const next = session.run('again');
  finish('late answer');
  assert.equal((await next).text, 'next');
});

test('a host tool that aborts its own Run before its deadline keeps the abort as its signal reason', { skip, timeout: TIMEOUT }, async (t) => {
  let observed;
  const finished = new Promise(resolve => { observed = resolve; });
  const cancel = metacodes.tool({ name: 'cancel', timeoutMs: 10000, async handler(_, context) {
    const status = session.abort();
    const immediate = context.signal.reason;
    await run;
    observed([immediate, status, context.signal.reason]);
  } });
  const provider = await withProvider(t, [['tool', 'cancel', {}]]);
  const { session } = open(t, { tools: [], hostTools: [cancel] }, provider, workspace(t), { permissionMode: 'full_access' });
  const run = session.run('cancel from tool');
  assert.equal((await run).stopReason, 'aborted');
  const [immediate, status, finalReason] = await finished;
  assert.ok(immediate instanceof DOMException);
  assert.equal(immediate.name, 'AbortError');
  assert.equal(status, 'OK');
  assert.equal(finalReason, immediate);
  assert.equal(provider.requests.length, 1);
});

test('terminating Workers with pending host callbacks leaves the process usable', { skip, timeout: TIMEOUT }, async (t) => {
  const workerProvider = await withProvider(t, [['tool', 'wait', {}], ['tool', 'wait', {}]]);
  const workers = Array.from({ length: 2 }, () => new Worker(`
    const { parentPort, workerData } = require('node:worker_threads');
    const { Runtime, tool } = require(workerData.sdk);
    const wait = tool({ name: 'wait', handler() {
      parentPort.postMessage('waiting');
      return new Promise(() => {});
    } });
    new Runtime({ tools: [], hostTools: [wait] }).session('mock-model', workerData.options).run('go');
  `, { eval: true, workerData: { sdk: require.resolve('..'), options: {
    baseUrl: workerProvider.baseUrl, workspace: workspace(t), apiKey: 'test', permissionMode: 'full_access',
  } } }));
  t.after(() => Promise.all(workers.map(w => w.terminate())));
  await Promise.all(workers.map(w => once(w, 'message')));
  assert.deepEqual(await Promise.all(workers.map(w => w.terminate())), [1, 1]);
  const provider = await withProvider(t, [['text', 'still alive']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  assert.equal((await session.run('go')).text, 'still alive');
});

const HANDLER_CAP = 15_000;
const ABORT_CAP = 10_000;

function heldPromise(entered) {
  return new Promise((resolve, reject) => {
    setTimeout(resolve, HANDLER_CAP, null).unref();
    entered(resolve, reject);
  });
}

function holdingTool() {
  const calls = [];
  const waiting = [];
  const hold = metacodes.tool({
    name: 'hold',
    description: 'Answers only when the test does.',
    handler: (args, context) => heldPromise((resolve) => {
      calls.push({ context, resolve });
      for (const waiter of waiting.splice(0)) waiter();
    }),
  });
  const called = async (count = 1) => {
    while (calls.length < count) await new Promise((resolve) => { waiting.push(resolve); });
  };
  return { hold, calls, called };
}

async function abortedWithoutHandler(session, run) {
  let cap;
  const waited = new Promise((_, reject) => {
    cap = setTimeout(reject, ABORT_CAP, new Error('the Run waited for a handler that never answers'));
  });
  session.abort();
  try {
    assert.equal((await Promise.race([run, waited])).stopReason, 'aborted');
  } finally {
    clearTimeout(cap);
  }
}

function toolResults(request) {
  return request.messages
    .flatMap((message) => (Array.isArray(message.content) ? message.content : []))
    .filter((block) => block.type === 'tool_result');
}

test('abort ends a Run whose tool never answers, and the Session stays usable', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'hold', {}], ['text', 'second']]);
  const { hold, called } = holdingTool();
  const { session } = open(t, { tools: [], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'full_access' });
  const run = session.run('first');
  await called();
  await abortedWithoutHandler(session, run);
  assert.equal(provider.requests.length, 1);
  assert.equal((await session.run('second')).text, 'second');
  const [result] = toolResults(provider.requests[1]);
  assert.equal(result.is_error, true);
  assert.match(JSON.stringify(result.content), /outcome is unknown/);
  session.close();
  assert.equal(session._handle, null);
});

test('abort ends a Run whose permission prompt never answers and shows no further prompt', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tools', [['hold', {}], ['hold', {}]]], ['text', 'second']]);
  const { hold, calls } = holdingTool();
  let prompts = 0;
  let asked;
  const prompted = new Promise((resolve) => { asked = resolve; });
  const { session } = open(t, { tools: [], hostTools: [hold] }, provider, workspace(t), {
    onUiRequest: () => heldPromise(() => { prompts += 1; asked(); }),
  });
  const run = session.run('first');
  await prompted;
  await abortedWithoutHandler(session, run);
  assert.equal((await session.run('second')).stopReason, 'end_turn');
  assert.equal(prompts, 1);
  assert.equal(calls.length, 0);
  const results = toolResults(provider.requests[1]);
  assert.equal(results.length, 2);
  for (const result of results) assert.match(JSON.stringify(result.content), /cancelled its permission request before anyone answered/);
  session.close();
});

test('abort ends a Run whose question never answers', { skip, timeout: TIMEOUT }, async (t) => {
  const question = { question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] };
  const provider = await withProvider(t, [['tool', 'AskUserQuestion', { questions: [question] }], ['text', 'second']]);
  let asked;
  const prompted = new Promise((resolve) => { asked = resolve; });
  const { session } = open(t, { tools: ['AskUserQuestion'] }, provider, workspace(t), {
    permissionMode: 'full_access',
    onUiRequest: (request) => heldPromise(() => asked(request.kind)),
  });
  const run = session.run('first');
  assert.equal(await prompted, 'ask_question');
  await abortedWithoutHandler(session, run);
  assert.equal((await session.run('second')).stopReason, 'end_turn');
  assert.match(JSON.stringify(toolResults(provider.requests[1])), /InputAborted/);
});

test('a tool and a prompt learn from their signal that the Run was aborted', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'hold', {}], ['tool', 'ask', {}], ['tool', 'hold', {}], ['text', 'last']]);
  const { hold, calls, called } = holdingTool();
  const ask = metacodes.tool({ name: 'ask', handler: () => 'ran' });
  const prompts = [];
  let asked;
  const prompted = new Promise((resolve) => { asked = resolve; });
  const { session } = open(t, { tools: [], hostTools: [hold, ask] }, provider, workspace(t), {
    allow: ['hold'],
    onUiRequest: (request) => heldPromise(() => { prompts.push(request); asked(); }),
  });
  const first = session.run('first');
  await called();
  const [{ context }] = calls;
  assert.equal(context.signal.aborted, false);
  let reentered = 0;
  context.signal.addEventListener('abort', () => { reentered += 1; session.abort(); });
  await abortedWithoutHandler(session, first);
  assert.equal(context.signal.aborted, true);
  assert.equal(context.signal.reason.name, 'AbortError');
  assert.equal(reentered, 1);
  const second = session.run('second');
  await prompted;
  assert.equal(prompts[0].signal.aborted, false);
  await abortedWithoutHandler(session, second);
  assert.equal(prompts[0].signal.aborted, true);
  const third = session.run('third');
  await called(2);
  calls[1].resolve('answered');
  await third;
  session.close();
  assert.equal(calls[1].context.signal.aborted, false);
});

test('a background call\'s signal ignores its Run and follows stopBackgroundWork and close', { skip, timeout: TIMEOUT }, async (t) => {
  const ending = {
    stopBackgroundWork: (session) => session.stopBackgroundWork(),
    stopBackgroundWorkAsync: (session) => session.stopBackgroundWorkAsync(),
    close: (session) => session.close(),
    closeAsync: (session) => session.closeAsync(),
  };
  for (const [name, end] of Object.entries(ending)) {
    const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'hold', {}], ['tool', 'hold', {}]]);
    const { hold, calls, called } = holdingTool();
    const { session } = open(t, { tools: ['Task'], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'full_access' });
    const run = session.run('PARENT delegate');
    await called(2);
    const background = calls.find((call) => call.context.jobId !== null);
    const foreground = calls.find((call) => call.context.jobId === null);
    await abortedWithoutHandler(session, run);
    assert.equal(foreground.context.signal.aborted, true, name);
    assert.equal(background.context.signal.aborted, false, name);
    await end(session);
    assert.equal(background.context.signal.aborted, true, name);
    session.close();
  }
});

test('a background call that ended before it was dispatched starts no handler', { skip, timeout: TIMEOUT }, async (t) => {
  for (const end of ['stopBackgroundWork', 'close']) {
    const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'hold', {}]]);
    const { hold, calls } = holdingTool();
    const { session } = open(t, { tools: ['Task'], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'full_access' });
    await session.run('PARENT delegate', { maxTurns: 1 });
    while (provider.requests.length < 2) await new Promise((resolve) => setImmediate(resolve));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500);
    session[end]();
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(calls.length, 0, end);
    session.close();
  }
});

test('abort answers every tool call of the turn and starts no further handler', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tools', Array.from({ length: 12 }, () => ['hold', {}])], ['text', 'second']]);
  const { hold, calls, called } = holdingTool();
  const { session } = open(t, { tools: [], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'full_access' });
  const run = session.run('first');
  await called(2);
  const started = calls.length;
  await abortedWithoutHandler(session, run);
  assert.equal(calls.length, started);
  assert.equal((await session.run('second')).stopReason, 'end_turn');
  const results = toolResults(provider.requests[1]);
  assert.equal(new Set(results.map((result) => result.tool_use_id)).size, 12);
  const saying = (text) => results.filter((result) => JSON.stringify(result.content).includes(text)).length;
  assert.equal(saying('outcome is unknown'), started);
  assert.equal(saying('aborted before this tool started'), 12 - started);
});

test('a tool answer after the abort changes nothing', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'hold', {}], ['tool', 'hold', {}], ['echo']]);
  const { hold, calls, called } = holdingTool();
  const { session } = open(t, { tools: [], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'full_access' });
  const aborted = session.run('first');
  await called();
  await abortedWithoutHandler(session, aborted);
  const next = session.run('second');
  await called(2);
  let serialized = false;
  calls[0].resolve({ toJSON: () => { serialized = true; } });
  await new Promise((resolve) => setImmediate(resolve));
  calls[1].resolve('from the second Run');
  assert.equal((await next).text, 'saw: from the second Run');
  assert.equal(serialized, false);
});

test('a prompt that rejects after the abort fails neither its own Run nor the next', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'ask', {}], ['tool', 'hold', {}], ['text', 'second']]);
  const ask = metacodes.tool({ name: 'ask', description: 'Needs permission.', handler: () => 'ran' });
  const { hold, calls, called } = holdingTool();
  let asked;
  let reject;
  const prompted = new Promise((resolve) => { asked = resolve; });
  const { session } = open(t, { tools: [], hostTools: [ask, hold] }, provider, workspace(t), {
    allow: ['hold'],
    onUiRequest: () => heldPromise((_, fail) => { reject = fail; asked(); }),
  });
  const aborted = session.run('first');
  await prompted;
  await abortedWithoutHandler(session, aborted);
  const next = session.run('second');
  await called();
  reject(new Error('late'));
  await new Promise((resolve) => setImmediate(resolve));
  calls[0].resolve('ran');
  assert.equal((await next).text, 'second');
});

test('abort from inside a tool handler or a permission handler ends the Run', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'stop', {}], ['tool', 'stop', {}]]);
  let session;
  const stop = metacodes.tool({ name: 'stop', description: 'Aborts its Run.', handler: () => { session.abort(); return 'answered'; } });
  const { runtime, session: first } = open(t, { tools: [], hostTools: [stop] }, provider, workspace(t), { permissionMode: 'full_access' });
  session = first;
  assert.equal((await session.run('tool')).stopReason, 'aborted');
  session = runtime.session('mock-model', {
    baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: workspace(t),
    onUiRequest: (request) => { session.abort(); return request.allowOnce(); },
  });
  assert.equal((await session.run('prompt')).stopReason, 'aborted');
  assert.equal(provider.requests.length, 2);
});

test('abort leaves another Session\'s Run with the same id waiting', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'hold', {}], ['tool', 'hold', {}], ['text', 'finished']]);
  const { hold, calls, called } = holdingTool();
  const root = workspace(t);
  const { runtime, session } = open(t, { tools: [], hostTools: [hold] }, provider, root, { permissionMode: 'full_access' });
  const other = runtime.session('mock-model', { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root, permissionMode: 'full_access' });
  const otherId = other.describe().session_id;
  const aborted = session.run('first');
  const kept = other.run('first');
  await called(2);
  assert.deepEqual(calls.map((call) => call.context.runId), [1n, 1n]);
  await abortedWithoutHandler(session, aborted);
  calls.find((call) => call.context.sessionId === otherId).resolve('answered');
  const result = await kept;
  assert.equal(result.text, 'finished');
  assert.match(JSON.stringify(toolResults(provider.requests[2])), /answered/);
});

test('abort ends a Run whose foreground sub-agent waits for a tool', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'Task', { description: 'child', prompt: 'CHILD', subagent_type: 'general-purpose' }], ['tool', 'hold', {}]]);
  const { hold, calls, called } = holdingTool();
  const { session } = open(t, { tools: ['Task'], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'full_access' });
  const run = session.run('delegate');
  await called();
  assert.equal(calls[0].context.jobId, null);
  await abortedWithoutHandler(session, run);
  assert.equal(provider.requests.length, 2);
});

test('abort of a Run leaves a background sub-agent\'s tool call waiting', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'hold', {}], ['tool', 'hold', {}], ['echo']]);
  const { hold, calls, called } = holdingTool();
  const { session } = open(t, { tools: ['Task'], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'full_access' });
  const run = session.run('PARENT delegate');
  await called(2);
  const background = calls.find((call) => call.context.jobId !== null);
  assert.ok(background);
  await abortedWithoutHandler(session, run);
  background.resolve('background answer');
  assert.equal((await waitForAgentJob(session)).status, 'done');
  assert.match(JSON.stringify(toolResults(provider.requests.at(-1))), /background answer/);
});

test('abort ends a waiting tool after a background request gate failure poisoned the Session', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'Task', BACKGROUND_TASK], ['tool', 'hold', {}], ['tool', 'hold', {}]]);
  const { hold, calls, called } = holdingTool();
  const { session } = open(t, { tools: ['Task'], hostTools: [hold] }, provider, workspace(t), { permissionMode: 'full_access' });
  let gateCalls = 0;
  const run = session.run('PARENT delegate', {
    requestGate: () => {
      gateCalls += 1;
      if (gateCalls <= 3) return true;
      throw new Error('gate failed');
    },
  });
  await called(2);
  calls.find((call) => call.context.jobId !== null).resolve('ask again');
  const poisoned = () => {
    try {
      session.updateCredential('test-key');
      return false;
    } catch (error) {
      assert.equal(error.code, 'INVALID_STATE');
      return true;
    }
  };
  while (!poisoned()) await new Promise((resolve) => setTimeout(resolve, 5));
  await assert.rejects(abortedWithoutHandler(session, run), /gate failed/);
  await session.closeAsync();
  assert.equal(session._handle, null);
});

test('abort ends a Run of a Session made with the exported class', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'hold', {}]]);
  const { hold, called } = holdingTool();
  const runtime = new metacodes.Runtime({ tools: [], hostTools: [hold] });
  t.after(() => runtime.close());
  const session = new metacodes.Session(runtime, 'mock-model', {
    baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: workspace(t), permissionMode: 'full_access',
  });
  const run = session.run('first');
  await called();
  await abortedWithoutHandler(session, run);
});

test('an aborted tool call is saved once with its unknown outcome', { skip, timeout: TIMEOUT }, (t) => {
  const root = workspace(t);
  const sessionsDir = path.join(root, 'sessions');
  const child = spawnSync(process.execPath, ['-e', `
    const [sdk, mock, sessionsDir, workspace] = process.argv.slice(1);
    const metacodes = require(sdk);
    require(mock).startMockProvider([['tool', 'hold', {}]]).then(async (provider) => {
      let session;
      const hold = metacodes.tool({ name: 'hold', description: 'Never answers.', handler: () => { setImmediate(() => session.abort()); return new Promise(() => {}); } });
      const runtime = new metacodes.Runtime({ tools: [], hostTools: [hold], sessionsDir });
      session = runtime.session('mock-model', { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace, permissionMode: 'full_access', persistTranscript: true });
      const result = await session.run('first');
      runtime.close();
      await provider.close();
      process.stdout.write(result.stopReason + ' ' + result.transcriptOutcome);
    });
  `, path.join(__dirname, '..'), path.join(__dirname, 'mock_provider.js'), sessionsDir, root], { encoding: 'utf8', timeout: TIMEOUT });
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stdout, 'aborted written');
  const saved = fs.readdirSync(sessionsDir, { recursive: true }).filter((name) => path.basename(name) === 'transcript.jsonl');
  assert.equal(saved.length, 1);
  const transcript = fs.readFileSync(path.join(sessionsDir, saved[0]), 'utf8');
  assert.equal(transcript.match(/"tool_result"/g).length, 1);
  assert.match(transcript, /outcome is unknown/);
});

test('a finished stream handle does not abort a later Run', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'earlier'], ['tool', 'wait', {}], ['text', 'active run finished']]);
  const { wait, started, release } = blockingTool();
  const { session } = open(t, { tools: [], hostTools: [wait] }, provider, workspace(t), { permissionMode: 'full_access' });
  const earlier = session.stream('earlier');
  assert.equal((await earlier.result).stopReason, 'end_turn');
  const active = session.stream('active');
  await started;
  assert.equal(earlier.abort(), 'STALE_RUN');
  release();
  const result = await active.result;
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(result.text, 'active run finished');
  assert.equal(provider.requests.length, 3);
});

test('a refused stream handle does not abort the active Run', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'wait', {}], ['text', 'active run finished']]);
  const { wait, started, release } = blockingTool();
  const { session } = open(t, { tools: [], hostTools: [wait] }, provider, workspace(t), { permissionMode: 'full_access' });
  const active = session.stream('active');
  await started;
  const refused = session.stream('refused');
  await assert.rejects(refused.result, /already active/);
  assert.equal(refused.abort(), 'STALE_RUN');
  release();
  const result = await active.result;
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(provider.requests.length, 2);
});

function phases(events) {
  return events.filter((event) => event.run_state).map((event) => event.run_state.phase);
}

function expectAbortedBeforeGenerating(events) {
  const seen = phases(events);
  assert.equal(seen[0], 'starting');
  assert.equal(seen.at(-1), 'aborted');
  assert.equal(seen.filter((phase) => phase === 'aborted').length, 1);
  assert.equal(seen.includes('generating'), false);
}

function expectNeverStarted(result, events) {
  assert.equal(result.stopReason, 'aborted');
  assert.equal(result.turns, 0);
  assert.equal(result.toolCalls, 0);
  assert.equal(result.transcriptOutcome, 'none');
  assert.deepEqual(result.segments, []);
  assert.deepEqual(events, []);
}

test('abort right after run ends the Run before any request', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, []);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  for (let i = 0; i < 20; i += 1) {
    const events = [];
    const run = session.run(`prompt ${i}`, { onEvent: (event) => events.push(event) });
    assert.equal(session.abort(), 'OK');
    expectNeverStarted(await run, events);
  }
  for (let i = 0; i < 20; i += 1) {
    const events = [];
    const stream = session.stream(`stream ${i}`);
    stream.abort();
    for await (const event of stream) events.push(event);
    expectNeverStarted(await stream.result, events);
  }
  assert.equal(provider.requests.length, 0);
});

function countNativeRuns(session) {
  const calls = [];
  const native = session._native;
  session._native = Object.create(native, {
    sessionRun: { value: (...args) => { calls.push(args[1]); return native.sessionRun(...args); } },
  });
  return calls;
}

test('a Run does not start before the caller that started it returns', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'next']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const calls = countNativeRuns(session);
  const events = [];
  const run = session.run('slow caller', { onEvent: (event) => events.push(event) });
  const until = Date.now() + 200;
  while (Date.now() < until) assert.deepEqual(calls, []);
  session.abort();
  expectNeverStarted(await run, events);
  assert.deepEqual(calls, []);
  assert.equal(provider.requests.length, 0);
  assert.equal((await session.run('next')).stopReason, 'end_turn');
  assert.deepEqual(calls, [2n]);
});

test('an abort before the Run thread checks for one ends the Run without AgentCore', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, []);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const stages = [];
  session._runThreadHook = (stage) => { stages.push(stage); if (stage === 1) session.abort(); };
  const events = [];
  expectNeverStarted(await session.run('abort before the check', { onEvent: (event) => events.push(event) }), events);
  assert.deepEqual(stages, [1]);
  assert.equal(provider.requests.length, 0);
});

test('an abort while a request gate call is queued ends the Run and keeps the Session', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'next']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  let asked = 0;
  const run = session.run('gated', { requestGate: () => { asked += 1; return true; } });
  while (!session._active.started) await null;
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  assert.equal(asked, 0);
  assert.equal(session.abort(), 'OK');
  assert.equal((await run).stopReason, 'aborted');
  assert.equal(asked, 1);
  assert.equal((await session.run('next')).text, 'next');
  assert.equal(provider.requests.length, 1);
});

test('an abort refused before admission is sent again once the Run is admitted', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, []);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const stages = [];
  const statuses = [];
  session._runThreadHook = (stage) => {
    stages.push(stage);
    if (stage === 2) {
      statuses.push(session._native.sessionAbort(session._handle, session._active.runId, metacodes.ABORT_TIMEOUT));
      statuses.push(session.abort());
    }
  };
  const events = [];
  const result = await session.run('abort before admission', { onEvent: (event) => events.push(event) });
  assert.deepEqual(statuses, ['STALE_RUN', 'OK']);
  assert.deepEqual(stages, [1, 2, 3]);
  assert.equal(result.stopReason, 'aborted');
  assert.equal(result.turns, 0);
  expectAbortedBeforeGenerating(events);
  assert.equal(provider.requests.length, 0);
});

test('repeated aborts after admission end the Run aborted without a provider request', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'next']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const stages = [];
  const statuses = [];
  session._runThreadHook = (stage) => {
    stages.push(stage);
    if (stage === 3) for (let i = 0; i < 3; i += 1) statuses.push(session.abort());
  };
  const events = [];
  const stream = session.stream('abort after admission');
  for await (const event of stream) events.push(event);
  const result = await stream.result;
  statuses.push(stream.abort(), session.abort());
  assert.deepEqual(statuses, ['OK', 'OK', 'OK', 'TOO_LATE', 'TOO_LATE']);
  assert.deepEqual(stages, [1, 2, 3]);
  assert.equal(result.stopReason, 'aborted');
  assert.equal(result.turns, 0);
  expectAbortedBeforeGenerating(events);
  assert.equal(provider.requests.length, 0);
  delete session._runThreadHook;
  assert.equal((await session.run('next')).stopReason, 'end_turn');
  assert.equal(provider.requests.length, 1);
});

function recordAborts(session) {
  const sent = [];
  const native = session._native;
  session._native = Object.create(native, {
    sessionAbort: { value: (...args) => { const status = native.sessionAbort(...args); sent.push([args[2], status]); return status; } },
  });
  return sent;
}

test('abort passes its reason on and answers with the status', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'wait', {}], ['tool', 'wait', {}], ['tool', 'wait', {}], ['text', 'next']]);
  const { ABORT_USER_REQUEST, ABORT_TIMEOUT } = metacodes;
  assert.deepEqual([ABORT_USER_REQUEST, ABORT_TIMEOUT], [1, 2]);
  let began = () => {};
  const wait = metacodes.tool({ name: 'wait', handler: () => { began(); return new Promise(() => {}); } });
  const { session } = open(t, { tools: [], hostTools: [wait] }, provider, workspace(t), { permissionMode: 'full_access' });
  const sent = recordAborts(session);
  assert.equal(session.abort(), 'STALE_RUN');
  for (const [given, code] of [[[], ABORT_USER_REQUEST], [[ABORT_TIMEOUT], ABORT_TIMEOUT], [[new Event('abort')], ABORT_USER_REQUEST]]) {
    const waiting = new Promise((resolve) => { began = resolve; });
    const stream = session.stream('wait');
    await waiting;
    for (const unknown of [0, 3, NaN]) assert.throws(() => stream.abort(unknown), RangeError);
    assert.equal(stream.abort(...given), 'OK');
    assert.deepEqual(sent.splice(0), [[code, 'OK']]);
    assert.equal((await stream.result).stopReason, 'aborted');
    assert.equal(stream.abort(), 'TOO_LATE');
    assert.deepEqual(sent.splice(0), [[ABORT_USER_REQUEST, 'TOO_LATE']]);
  }
  assert.equal((await session.run('next')).stopReason, 'end_turn');
});

test('abort answers as the library does when no Run is active', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'first'], ['text', 'second']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const first = session.stream('first');
  await first.result;
  assert.deepEqual([first.abort(), session.abort(), session.abort()], ['TOO_LATE', 'TOO_LATE', 'TOO_LATE']);
  await session.run('second');
  assert.deepEqual([first.abort(), session.abort()], ['STALE_RUN', 'TOO_LATE']);
  const unstarted = session.run('never sent');
  assert.equal(session.abort(), 'OK');
  await unstarted;
  assert.equal(session.abort(), 'STALE_RUN');
  await assert.rejects(session.run('poisoned', { requestGate: () => { throw new Error('gate failed'); } }), /gate failed/);
  assert.equal(session.abort(), 'INVALID_STATE');
  const closing = session.closeAsync();
  assert.equal(session.abort(), 'BUSY');
  await closing;
  assert.equal(session.abort(), 'INVALID_STATE');
});

test('an old stream handle does not lose the abort of a Run waiting for admission', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'first']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const first = session.stream('first');
  await first.result;
  const statuses = [];
  session._runThreadHook = (stage) => { if (stage === 2) statuses.push(session.abort(), first.abort()); };
  assert.equal((await session.run('second')).stopReason, 'aborted');
  assert.equal(statuses[0], 'OK');
  assert.notEqual(statuses[1], 'OK');
  assert.equal(provider.requests.length, 1);
});

test('close and closeAsync are refused while a Run waits to start', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'first'], ['text', 'second']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const first = session.run('first');
  assert.throws(() => session.close(), /a Run is active/);
  assert.equal((await first).stopReason, 'end_turn');
  const second = session.run('second');
  await assert.rejects(session.closeAsync(), /a Run is active/);
  assert.equal((await second).stopReason, 'end_turn');
  assert.ok(session._handle);
  await session.closeAsync();
  assert.equal(session._handle, null);
  assert.equal(provider.requests.length, 2);
});

test('close during a Run is refused and keeps the handle', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'wait', {}], ['text', 'done']]);
  const { wait, started, release } = blockingTool();
  const { runtime, session } = open(t, { tools: [], hostTools: [wait] }, provider, workspace(t), { permissionMode: 'full_access' });
  const run = session.run('start');
  await started;
  assert.throws(() => session.close());
  assert.ok(session._handle);
  release();
  assert.equal((await run).text, 'done');
  session.close();
  assert.equal(session._handle, null);
  assert.equal(runtime.sessions.has(session), false);
});

// -- permissions ---------------------------------------------------------

function writeScript(root, ...names) {
  return [...names.map((name) => ['tool', 'Write', { file_path: path.join(root, name), content: name }]), ['text', 'done']];
}

test('allow and deny rules decide without asking', { skip, timeout: TIMEOUT }, async (t) => {
  const root = workspace(t);
  const asked = [];
  const onUiRequest = (request) => { asked.push(request); return request.allowOnce(); };
  const denied = await withProvider(t, writeScript(root, 'denied.txt'));
  await open(t, { tools: ['Write'] }, denied, root, { deny: ['Write'], onUiRequest }).session.run('write');
  const allowed = await withProvider(t, writeScript(root, 'allowed.txt'));
  await open(t, { tools: ['Write'] }, allowed, root, { allow: ['Write'], onUiRequest }).session.run('write');
  assert.equal(fs.existsSync(path.join(root, 'denied.txt')), false);
  assert.equal(fs.existsSync(path.join(root, 'allowed.txt')), true);
  assert.deepEqual(asked, []);
});

test('replacement rules govern the next tool decision', { skip }, async t => {
  const root = workspace(t);
  const provider = await withProvider(t, ['allowed', 'denied', 'asked'].flatMap(name => writeScript(root, name)));
  let questions = 0;
  const { session } = open(t, { tools: ['Write'] }, provider, root, {
    onUiRequest: request => { questions++; return request.allowOnce(); },
  });
  for (const action of ['allow', 'deny', 'ask']) {
    session.updatePermissionRules({ [action]: ['Write'] });
    await session.run('write');
  }
  assert.equal(questions, 1);
  assert.equal(fs.existsSync(path.join(root, 'allowed')), true);
  assert.equal(fs.existsSync(path.join(root, 'denied')), false);
  assert.equal(fs.existsSync(path.join(root, 'asked')), true);
});

test('prompt edits survive replacement and checkpoint restore', { skip }, async t => {
  const provider = await withProvider(t, []);
  const profile = text => [{ op: 'replace', id: 'metacodes:identity', text }];
  const { runtime, session } = open(t, { tools: [] }, provider, workspace(t), { promptProfile: profile('first identity') });
  await session.run('one');
  assert.match(JSON.stringify(provider.requests[0].system), /first identity/);
  session.setPromptProfile(profile('second identity'));
  for (const edits of [Array(65).fill(profile('x')[0]), profile('界'.repeat(21846)), Array(5).fill(profile('x'.repeat(65536))[0])])
    assert.throws(() => session.setPromptProfile(edits), { code: 'RESOURCE_LIMIT' });
  await session.run('two');
  assert.match(JSON.stringify(provider.requests[1].system), /second identity/);
  assert.doesNotMatch(JSON.stringify(provider.requests[1].system), /first identity/);
  const { data } = session.exportCheckpoint();
  session.close();
  const restored = runtime.restoreSession({ checkpoint: data, workspace: workspace(t), baseUrl: provider.baseUrl, apiKey: 'k' });
  await restored.run('three');
  assert.match(JSON.stringify(provider.requests[2].system), /second identity/);
  restored.setPromptProfile(null);
  await restored.run('four');
  assert.doesNotMatch(JSON.stringify(provider.requests[3].system), /second identity/);
});

test('model changes and checkpoint restore use the current host token limits', { skip }, async t => {
  const provider = await withProvider(t, []);
  const root = workspace(t);
  const options = { workspace: root, baseUrl: provider.baseUrl, apiKey: 'k' };
  const { runtime, session } = open(t, { tools: [] }, provider, root, {
    modelCapabilities: [{ model: 'other', maxInputTokens: 900000, maxTokens: 52000 }],
  });
  for (const fields of [{}, { maxTokens: 2 ** 32 }, { maxInputTokens: -1 }, { maxTokens: 0.5 }]) {
    assert.throws(() => runtime.session('other', { ...options, modelCapabilities: [{ model: 'other', ...fields }] }));
  }
  assert.equal(session.describe().max_input_tokens, 200000);
  session.setModel('other');
  assert.equal(session.describe().max_input_tokens, 900000);
  await session.run('one');
  assert.equal(provider.requests[0].max_tokens, 52000);
  const { data } = session.exportCheckpoint();
  session.close();
  const restored = runtime.restoreSession({ checkpoint: data, ...options,
    modelCapabilities: [{ model: 'OTHER', maxTokens: 43000 }],
  });
  assert.equal(restored.describe().max_input_tokens, 200000);
  await restored.run('two');
  assert.equal(provider.requests[1].max_tokens, 43000);
});

test('ordered image parts and current host options apply on create and restore', { skip }, async t => {
  const provider = await withProvider(t, []);
  const modelCapabilities = [{ model: 'mock-model', imageInput: true }];
  const options = { modelCapabilities, runJournalMode: 'durable_workspace', workspaceHome: workspace(t) };
  const { runtime, session } = open(t, { tools: [] }, provider, workspace(t), options);
  const image = { kind: 'image', mediaType: 'image/png', data: 'iVBORw0KGgpQTkdEQVRB' };
  const parts = [{ kind: 'text', text: 'before' }, image, { kind: 'text', text: 'after' }];
  for (const invalid of [[], Array(65).fill(parts[0])]) await assert.rejects(session.run(invalid), TypeError);
  await assert.rejects(session.run([{ ...image, data: 'A'.repeat(5000001) }]), { code: 'RESOURCE_LIMIT' });
  await session.stream(parts).result;
  const content = provider.requests[0].messages.at(-1).content;
  assert.deepEqual(content.slice(-3), [{ type: 'text', text: 'before' },
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image.data } }, { type: 'text', text: 'after' }]);
  const journal = path.join('.metacodes', 'agentcore', 'sessions', session.describe().session_id, 'tool-observations.jsonl');
  assert.match(fs.readFileSync(path.join(options.workspaceHome, journal), 'utf8'), /provider_attempt/);
  const { data } = session.exportCheckpoint();
  session.close();
  const home = workspace(t);
  const restored = runtime.restoreSession({ checkpoint: data, ...options, workspaceHome: home, workspace: workspace(t),
    apiKey: 'k', baseUrl: provider.baseUrl, modelCapabilities: [{ model: 'mock-model', imageInput: false }],
    durableBudget: { hardBytes: 64 << 20, softBytes: 48 << 20, inputCapBytes: 1024n, providerRequestCapBytes: 16 << 20,
      providerResultCapBytes: 4 << 20, toolResultCapBytes: 2 << 20, mcpResultCapBytes: 2 << 20,
      auditReserveBytes: 4096, terminalReserveBytes: 1024 },
  });
  await assert.rejects(restored.run(parts), { code: 'IMAGE_INPUT_UNSUPPORTED' });
  await assert.rejects(restored.run('x'.repeat(2048)), { code: 'CHECKPOINT_BUDGET_REQUIRED' });
  assert.equal(provider.requests.length, 1);
  restored.rewindToUserMessage(1);
  assert.equal((await restored.run('continue')).stopReason, 'end_turn');
  assert.match(fs.readFileSync(path.join(home, journal), 'utf8'), /provider_attempt/);
});

const HISTORY_RUNS = 12;

async function compactableSession(t, summary) {
  const history = [...Array(HISTORY_RUNS - 1).fill(['text', 'answer']), ['text', 'last answer', 60000]];
  const provider = await withProvider(t, [...history, summary, ['text', 'continued']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t), {
    modelCapabilities: [{ model: 'mock-model', maxInputTokens: 100000, maxTokens: 4096 }],
  });
  await session.run('A'.repeat(8192));
  for (let i = 1; i < HISTORY_RUNS; i++) await session.run('recent context');
  return { session, provider };
}

test('compact summarizes prior messages on a worker thread', { skip, timeout: TIMEOUT }, async t => {
  const { session, provider } = await compactableSession(t, ['text', 'short summary']);
  const result = await session.compact();
  assert.equal(result.outcome, 'compacted');
  assert.ok(result.beforeContextTokens > result.afterContextTokens && result.afterContextTokens > 0n);
  for (const count of [result.beforeContextTokens, result.afterContextTokens, ...Object.values(result.usage)])
    assert.equal(typeof count, 'bigint');
  assert.ok(result.usage.input_tokens > 0n && result.usage.output_tokens > 0n);
  assert.match(JSON.stringify(provider.requests[HISTORY_RUNS].messages), /A{128}/);
  await session.run('next');
  assert.ok(provider.requests.at(-1).messages.length < provider.requests[HISTORY_RUNS - 1].messages.length);
  assert.match(JSON.stringify(provider.requests.at(-1).messages), /short summary/);
  assert.doesNotMatch(JSON.stringify(provider.requests.at(-1).messages), /A{128}/);
});

test('compact accepts host IDs and can continue after a rejected ID', { skip }, async t => {
  const provider = await withProvider(t, [['text', 'continued']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  await session.compact({ compactId: 7 });
  assert.equal(session.describe().last_compact_id, 7);
  await session.compact();
  assert.equal(session.describe().last_compact_id, 8);
  await assert.rejects(session.compact({ compactId: 3n }), { code: 'STALE_COMPACT' });
  await assert.rejects(session.compact({ compactId: 0 }), { code: 'INVALID_ARGUMENT' });
  await session.compact();
  assert.equal(session.describe().last_compact_id, 9);
  assert.equal((await session.run('continue')).text, 'continued');
});

test('abortCompact cancels a pending summary while JS remains responsive', { skip, timeout: TIMEOUT }, async t => {
  let received, release;
  const started = new Promise(resolve => { received = resolve; });
  const held = new Promise(resolve => { release = resolve; });
  const { session } = await compactableSession(t, ['hold', 'late summary', () => { received(); return held; }]);
  const pending = session.compact();
  try {
    await started;
    assert.throws(() => session.close(), { code: 'BUSY' });
    await assert.rejects(session.run('busy'), /compaction/);
    await session.abortCompact();
  } finally { release(); }
  assert.equal((await pending).outcome, 'aborted');
  assert.equal((await session.run('next')).text, 'continued');
});

test('setPermissionMode applies to the next Run', { skip, timeout: TIMEOUT }, async (t) => {
  const root = workspace(t);
  const provider = await withProvider(t, [...writeScript(root, 'first.txt'), ...writeScript(root, 'second.txt')]);
  const { session } = open(t, { tools: ['Write'] }, provider, root);
  await session.run('write one');
  session.setPermissionMode('full_access');
  await session.run('write two');
  assert.equal(fs.existsSync(path.join(root, 'first.txt')), false);
  assert.equal(fs.existsSync(path.join(root, 'second.txt')), true);
});

test('rewindToUserMessage reruns an edited message', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'first answer'], ['text', 'second answer'], ['text', 'edited answer']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  await session.run('alpha-prompt');
  const position = session.describe().conversation.message_count + 1;
  await session.run('beta-prompt');
  assert.equal(session.describe().conversation.message_count, 4);
  // An assistant reply and a position past the end are refused with their
  // own codes and change nothing.
  assert.throws(() => session.rewindToUserMessage(2), { code: 'NOT_USER_MESSAGE' });
  assert.throws(() => session.rewindToUserMessage(9), { code: 'MESSAGE_POSITION_OUT_OF_RANGE' });
  assert.throws(() => session.rewindToUserMessage(0), TypeError);
  assert.equal(session.describe().conversation.message_count, 4);
  assert.equal(provider.requests.length, 2);
  session.rewindToUserMessage(position);
  assert.equal(session.describe().conversation.message_count, 2);
  const result = await session.run('gamma-edited');
  assert.equal(result.text, 'edited answer');
  const rerun = JSON.stringify(provider.requests[2].messages);
  assert.match(rerun, /alpha-prompt/);
  assert.match(rerun, /gamma-edited/);
  assert.doesNotMatch(rerun, /beta-prompt/);
  assert.doesNotMatch(rerun, /second answer/);
});

test('allowSession is asked once per target', { skip, timeout: TIMEOUT }, async (t) => {
  const root = workspace(t);
  const asked = [];
  const provider = await withProvider(t, writeScript(root, 'a.txt', 'a.txt', 'b.txt'));
  const { session } = open(t, { tools: ['Write'] }, provider, root, {
    onUiRequest: (request) => { asked.push(request.data.candidate.target); return request.allowSession(); },
  });
  await session.run('write three times');
  const physicalRoot = fs.realpathSync.native(root);
  assert.deepEqual(asked.map((target) => path.resolve(target)), [path.join(physicalRoot, 'a.txt'), path.join(physicalRoot, 'b.txt')]);
});

test('an ask_question answer reaches the model', { skip, timeout: TIMEOUT }, async (t) => {
  const question = {
    question: 'Which colour?', header: 'Colour', multiSelect: false,
    options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }],
  };
  const provider = await withProvider(t, [['tool', 'AskUserQuestion', { questions: [question] }], ['echo']]);
  const kinds = [];
  const { session } = open(t, { tools: ['AskUserQuestion'] }, provider, workspace(t), {
    onUiRequest: (request) => { kinds.push(request.kind); return request.answer(['Blue']); },
  });
  const result = await session.run('ask me');
  assert.deepEqual(kinds, ['ask_question']);
  assert.match(result.text, /Blue/);
});

function assertCancelledPermission(text) {
  const { error } = JSON.parse(text);
  assert.equal(error.code, 'permission_denied');
  assert.equal(error.detail, "'Write' did not run: an interrupt or a close cancelled its permission request before anyone answered. The user did not decline it; you may offer to ask again.");
  assert.equal(error.recoverable, true);
}

test('UI deadlines include dispatch time and discard late permission answers', { skip, timeout: TIMEOUT }, async t => {
  for (const queued of [false, true]) {
    let calls = 0;
    let reason;
    const block = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
    const provider = await withProvider(t, [
      ['tool', 'Write', { file_path: 'late.txt', content: 'x' }, queued ? block : undefined], ['echo'],
    ]);
    const root = workspace(t);
    const { session } = open(t, { tools: ['Write'] }, provider, root, {
      uiTimeoutMs: queued ? 30 : 300,
      async onUiRequest(request) {
        calls++;
        await new Promise(resolve => request.signal.addEventListener('abort', resolve, { once: true }));
        reason = request.signal.reason;
        return request.allowOnce();
      },
    });
    const result = await session.run('write');
    assert.equal(result.stopReason, 'end_turn');
    assertCancelledPermission(lastToolResult(provider.requests[1]));
    assert.equal(calls, queued ? 0 : 1);
    if (!queued) {
      assert.ok(reason instanceof DOMException);
      assert.equal(reason.name, 'TimeoutError');
    }
    assert.equal(fs.existsSync(path.join(root, 'late.txt')), false);
  }
});

test('a question deadline returns InputAborted and a missing UI stays unavailable', { skip }, async t => {
  const question = { question: 'Which?', header: 'Colour', multiSelect: false,
    options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] };
  const provider = await withProvider(t, [['tool', 'AskUserQuestion', { questions: [question] }], ['echo'],
    ['tool', 'Write', { file_path: 'no-ui.txt', content: 'x' }], ['echo']]);
  const { runtime, session } = open(t, { tools: ['AskUserQuestion', 'Write'] }, provider, workspace(t), {
    uiTimeoutMs: 100, onUiRequest: () => new Promise(() => {}),
  });
  assert.match((await session.run('ask')).text, /InputAborted/);
  for (const uiTimeoutMs of [0, -1, 1.5, Infinity])
    assert.throws(() => runtime.session('mock-model', { uiTimeoutMs }), RangeError);
  const withoutUi = runtime.session('mock-model', { uiTimeoutMs: 1, baseUrl: provider.baseUrl, workspace: workspace(t), apiKey: 'test' });
  assert.match((await withoutUi.run('write')).text, /no way to ask for permission/);
});

test('aborting pending permission prompts preserves recoverable results in history', { skip, timeout: TIMEOUT }, async t => {
  const writes = ['first.txt', 'second.txt'].map(file_path => ['Write', { file_path, content: 'x' }]);
  const provider = await withProvider(t, [['tools', writes], ['text', 'resumed']]);
  const root = workspace(t);
  const signals = [];
  const { session } = open(t, { tools: ['Write'] }, provider, root, {
    onUiRequest(request) {
      signals.push(request.signal);
      session.abort();
      return request.allowOnce();
    },
  });
  assert.equal((await session.run('write both')).stopReason, 'aborted');
  assert.equal(signals.length, 1);
  assert.ok(signals[0].reason instanceof DOMException);
  assert.equal(signals[0].reason.name, 'AbortError');
  assert.equal(provider.requests.length, 1);
  assert.equal((await session.run('continue')).text, 'resumed');
  const results = provider.requests[1].messages.flatMap(m => m.content).filter(b => b.type === 'tool_result');
  assert.equal(results.length, 2);
  for (const result of results) assertCancelledPermission(lastToolResult({ messages: [{ content: [result] }] }));
  for (const [, args] of writes) assert.equal(fs.existsSync(path.join(root, args.file_path)), false);
});

test('UI cancellation sends a recoverable permission denial or an aborted question to the model', { skip }, async t => {
  const question = { question: 'Which?', header: 'Colour', multiSelect: false,
    options: [{ label: 'Red', description: 'warm' }, { label: 'Blue', description: 'cool' }] };
  for (const [name, args] of [['Write', { file_path: 'cancel.txt', content: 'x' }],
    ['AskUserQuestion', { questions: [question] }]]) {
    const provider = await withProvider(t, [['tool', name, args], ['echo'], ['text', 'next']]);
    const root = workspace(t);
    const { session } = open(t, { tools: [name] }, provider, root, { onUiRequest: () => metacodes.UI_CANCELLED });
    const result = await session.run('try');
    assert.equal(result.stopReason, 'end_turn');
    if (name === 'Write') {
      assertCancelledPermission(result.text.slice('saw: '.length));
      assert.equal(fs.existsSync(path.join(root, 'cancel.txt')), false);
    } else assert.match(result.text, /InputAborted/);
    assert.equal((await session.run('continue')).text, 'next');
  }
});

test('an unrenderable permission request reaches the model and leaves the session usable', { skip }, async t => {
  const root = workspace(t);
  const provider = await withProvider(t, [
    ['tool', 'Write', { file_path: 'unshown.txt', content: 'x' }], ['echo'], ['text', 'next'],
  ]);
  const { session } = open(t, { tools: ['Write'] }, provider, root, {
    onUiRequest: () => metacodes.UI_UNRENDERABLE,
  });
  assert.match((await session.run('try')).text, /cannot render permission prompts/);
  assert.equal(fs.existsSync(path.join(root, 'unshown.txt')), false);
  assert.equal((await session.run('continue')).text, 'next');
});

test('a prompt can be answered cancelled or unrenderable', { skip, timeout: TIMEOUT }, async (t) => {
  const question = { question: 'Which?', header: 'Pick', multiSelect: false, options: [{ label: 'A', description: 'a' }, { label: 'B', description: 'b' }] };
  const answers = [metacodes.UI_CANCELLED, metacodes.UI_UNRENDERABLE, null, metacodes.UI_CANCELLED, metacodes.UI_UNRENDERABLE, null];
  const provider = await withProvider(t, [
    ...[1, 2, 3].map(() => ['tool', 'AskUserQuestion', { questions: [question] }]),
    ...[1, 2, 3].map(() => ['tool', 'ask', {}]),
    ['text', 'done'],
  ]);
  const ask = metacodes.tool({ name: 'ask', handler: () => 'ran' });
  const { session } = open(t, { tools: ['AskUserQuestion'], hostTools: [ask] }, provider, workspace(t), {
    onUiRequest: async () => answers.shift(),
  });
  assert.equal((await session.run('ask me')).text, 'done');
  assert.equal(answers.length, 0);
  const said = toolResults(provider.requests.at(-1)).map((result) => JSON.stringify(result.content));
  assert.match(said[0], /InputAborted/);
  assert.match(said[1], /cannot render questions/);
  assert.doesNotMatch(said[2], /InputAborted|cannot render/);
  assert.match(said[3], /cancelled its permission request before anyone answered/);
  assert.match(said[4], /cannot render permission prompts/);
  assert.match(said[5], /no way to ask for permission/);
});

// -- providers -----------------------------------------------------------

test('the openai provider speaks chat completions', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['text', 'hello over chat completions']]);
  const runtime = new metacodes.Runtime({ tools: [] });
  t.after(() => runtime.close());
  const session = runtime.session('mock-model', {
    provider: 'openai', baseUrl: provider.openaiUrl, apiKey: 'test-key', workspace: workspace(t),
  });
  const result = await session.run('say hello');
  assert.equal(result.text, 'hello over chat completions');
  assert.equal(result.stopReason, 'end_turn');
  assert.match(JSON.stringify(provider.requests[0].messages), /say hello/);
});


test('a baseUrl at another protocol\'s endpoint is refused', { skip, timeout: TIMEOUT }, (t) => {
  const runtime = new metacodes.Runtime({ tools: [] });
  t.after(() => runtime.close());
  for (const [options, endpoint, selected] of [
    [{ provider: 'openai', openaiProtocol: 'responses', baseUrl: 'http://127.0.0.1:9/v1/chat/completions' }, 'OpenAI Chat Completions', 'OpenAI Responses'],
    [{ provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1/responses' }, 'OpenAI Responses', 'OpenAI Chat Completions'],
    [{ provider: 'anthropic', baseUrl: 'http://127.0.0.1:9/v1/chat/completions' }, 'OpenAI Chat Completions', 'Anthropic Messages'],
  ]) {
    assert.throws(() => runtime.session('mock-model', { ...options, apiKey: 'test-key', workspace: workspace(t) }), (error) => {
      assert.equal(error.code, 'INVALID_ARGUMENT');
      assert.equal(error.message, `session.create failed: INVALID_ARGUMENT: base_url ends in the ${endpoint} endpoint path, but provider_kind_code and protocol_kind_code select ${selected}`);
      return true;
    });
  }
  assert.equal(runtime.sessions.size, 0);
  const session = runtime.session('mock-model', {
    provider: 'openai', openaiProtocol: 'responses', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'test-key', workspace: workspace(t),
  });
  session.close();
});

test('webSearch offers WebSearch on OpenAI Chat and Responses routes, which leave it out without one', { skip, timeout: TIMEOUT }, async (t) => {
  const backend = await withProvider(t, []);
  const routes = [
    { name: 'anthropic', options: {}, url: (provider) => provider.baseUrl, without: true },
    { name: 'chat', options: { provider: 'openai' }, url: (provider) => provider.openaiUrl, without: false },
    { name: 'responses', options: { provider: 'openai', openaiProtocol: 'responses' }, url: (provider) => provider.responsesUrl, without: false },
  ];
  for (const route of routes) {
    for (const configured of [false, true]) {
      const provider = await withProvider(t, [['text', 'done']]);
      const runtime = new metacodes.Runtime({ tools: ['Read', 'WebSearch', 'WebFetch'] });
      t.after(() => runtime.close());
      const webSearch = configured ? { baseUrl: backend.baseUrl, model: 'search-model', apiKey: 'search-key' } : undefined;
      const session = runtime.session('mock-model', {
        ...route.options, baseUrl: route.url(provider), apiKey: 'test-key', workspace: workspace(t), webSearch,
      });
      const result = await session.run('hello', { maxTurns: 1 });
      assert.equal(result.stopReason, 'end_turn', route.name);
      const tools = (provider.requests[0].tools || []).map((entry) => entry.name || (entry.function && entry.function.name));
      assert.equal(tools.includes('WebSearch'), configured || route.without, `${route.name} configured=${configured}`);
      assert.ok(tools.includes('WebFetch') && tools.includes('Read'), route.name);
      const search = session.describe().web_search;
      if (configured) assert.deepEqual(search, { base_url: backend.baseUrl, model: 'search-model', auth_scheme: null, credential: 'own' });
      else assert.equal(search, null);
    }
  }
  assert.equal(backend.requests.length, 0);
});

test('a webSearch backend answers WebSearch with its own model and key', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'WebSearch', { query: 'zig language' }], ['text', 'done']]);
  const backend = await withProvider(t, [['text', 'Zig is a systems language.']]);
  const runtime = new metacodes.Runtime({ tools: ['WebSearch'] });
  t.after(() => runtime.close());
  const session = runtime.session('route-model', {
    provider: 'openai', baseUrl: provider.openaiUrl, apiKey: 'route-key', workspace: workspace(t), permissionMode: 'full_access',
    webSearch: { baseUrl: backend.baseUrl, model: 'search-model', apiKey: 'search-key' },
  });
  const result = await session.run('search the web for zig', { maxTurns: 4 });
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(provider.requests.length, 2);
  assert.equal(backend.requests.length, 1);
  assert.equal(backend.requests[0].model, 'search-model');
  assert.equal(backend.authorizations[0], 'Bearer search-key');
  assert.ok(backend.requests[0].tools.some((entry) => entry.type === 'web_search_20250305'));
  assert.ok(provider.authorizations.every((value) => value === 'Bearer route-key'));
  assert.match(JSON.stringify(provider.requests[1].messages), /Zig is a systems language/);
});

test('webSearch keeps the Metask dialect and catalog of a route with a kept Metask listing', { skip, timeout: TIMEOUT }, (t) => {
  const root = workspace(t);
  const childScript = [
    "const assert = require('node:assert/strict');",
    "const crypto = require('node:crypto');",
    "const fs = require('node:fs');",
    "const path = require('node:path');",
    `const metacodes = require(${JSON.stringify(path.resolve(__dirname, '..'))});`,
    `const { startMockProvider } = require(${JSON.stringify(path.resolve(__dirname, 'mock_provider.js'))});`,
    '(async () => {',
    "  const provider = await startMockProvider([['text', 'one'], ['text', 'two']]);",
    '  try {',
    "    const digest = crypto.createHash('sha256').update(`${provider.baseUrl}\\0authorization\\0Bearer test-key`).digest('hex').slice(0, 32);",
    "    const kept = path.join(process.env.METACODES_HOME, 'cache', 'models', `${digest}.json`);",
    '    fs.mkdirSync(path.dirname(kept), { recursive: true });',
    "    const body = JSON.stringify({ data: [{ id: 'mock-model', max_tokens: 1234, max_input_tokens: 50000 }] });",
    '    fs.writeFileSync(kept, JSON.stringify({ schema_version: 1, fetched_at: Math.floor(Date.now() / 1000), base_url: provider.baseUrl, body }));',
    "    const runtime = new metacodes.Runtime({ tools: ['WebSearch'] });",
    '    try {',
    '      for (const webSearch of [undefined, { baseUrl: provider.baseUrl }]) {',
    "        const session = runtime.session('mock-model', { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: process.env.TEST_WORKSPACE, webSearch });",
    '        assert.equal(session.describe().max_tokens, 1234, `webSearch=${JSON.stringify(webSearch)}`);',
    "        await session.run('hello', { maxTurns: 1 });",
    '        assert.equal(provider.requests[provider.requests.length - 1].max_tokens, 1234, `webSearch=${JSON.stringify(webSearch)}`);',
    '        session.close();',
    '      }',
    '    } finally {',
    '      runtime.close();',
    '    }',
    '  } finally {',
    '    await provider.close();',
    '  }',
    '})().catch((err) => { console.error(err); process.exit(1); });',
  ].join('\n');
  const res = spawnSync(process.execPath, ['-e', childScript], {
    env: { ...process.env, METACODES_HOME: path.join(root, 'state'), TEST_WORKSPACE: root },
    encoding: 'utf8',
    timeout: TIMEOUT,
  });
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
});

test('webSearch options are checked before the Session is created and the library refuses a backend that needs a key', { skip }, (t) => {
  const runtime = new metacodes.Runtime({ tools: ['WebSearch'] });
  t.after(() => runtime.close());
  const base = { provider: 'openai', baseUrl: 'http://127.0.0.1:9/v1/chat/completions', apiKey: 'test-key', workspace: workspace(t) };
  for (const webSearch of ['http://127.0.0.1:9/v1/messages', [], { baseUrl: '' }, { baseUrl: 'http://127.0.0.1:9/v1/messages', protocol: 'responses' }, { baseUrl: 'http://127.0.0.1:9/v1/messages', model: 7 }, { baseUrl: 'http://127.0.0.1:9/v1/messages', apiKey: '' }]) {
    assert.throws(() => runtime.session('mock-model', { ...base, webSearch }), TypeError);
  }
  assert.throws(() => runtime.session('mock-model', { ...base, webSearch: { baseUrl: 'http://127.0.0.1:10/v1/messages', model: 'search-model' } }), /web_search_credential_required/);
  assert.throws(() => runtime.session('mock-model', { ...base, apiKey: '', webSearch: { baseUrl: 'http://127.0.0.1:9/v1/messages' } }), /apiKey/);
  assert.equal(runtime.sessions.size, 0);
  const session = runtime.session('mock-model', { ...base, webSearch: { baseUrl: 'http://127.0.0.1:9/v1/messages' } });
  assert.deepEqual(session.describe().web_search, { base_url: 'http://127.0.0.1:9/v1/messages', model: null, auth_scheme: null, credential: 'route' });
});

test('run constraints gate rejects before network and restores defaults', { skip }, async (t) => {
  const provider = await withProvider(t, [['text', 'allowed']]);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  const bounds = [];
  const denied = await session.run('budget', { requestGate: (bound) => { bounds.push(bound); return false; } });
  assert.equal(denied.stopReason, 'budget');
  assert.equal(provider.requests.length, 0);
  assert.equal(bounds[0].runId, 1n);
  assert.ok(bounds[0].maxInputTokens > 0n);
  assert.ok(bounds[0].maxOutputTokens > 0n);
  assert.equal((await session.run('ordinary', { constraints: {} })).text, 'allowed');
  assert.equal(provider.requests.length, 1);
});

test('run constraints gate asks before every WebSearch attempt and a refusal is a tool error', { skip, timeout: TIMEOUT }, async (t) => {
  const isSearch = (body) => (body.tools || []).some((entry) => entry.type === 'web_search_20250305');
  const search = ['tool', 'WebSearch', { query: 'fixture' }];
  const busy = ['status', 503, {}, { type: 'error', error: { type: 'api_error', message: 'busy' } }];
  const cases = [
    { answers: [true, false, true], script: [search, ['echo']], asked: 3, requests: 2, searches: 0, refused: true },
    { answers: [true, true, false, true], script: [search, busy, ['echo']], asked: 4, requests: 3, searches: 1, refused: true },
    { answers: [true, true, true], script: [search, ['text', 'search answer'], ['echo']], asked: 3, requests: 3, searches: 1, refused: false },
  ];
  for (const expected of cases) {
    const provider = await withProvider(t, expected.script);
    const { session } = open(t, { tools: ['WebSearch'] }, provider, workspace(t), { permissionMode: 'full_access' });
    const bounds = [];
    const result = await session.run('search', {
      maxTurns: 4,
      requestGate: (bound) => { bounds.push(bound); return expected.answers[bounds.length - 1] === true; },
    });
    assert.equal(result.stopReason, 'end_turn');
    assert.equal(bounds.length, expected.asked);
    assert.equal(provider.requests.length, expected.requests);
    assert.equal(provider.requests.filter(isSearch).length, expected.searches);
    assert.equal(/request gate refused/.test(result.text), expected.refused);
    if (expected.searches > 0) {
      const sent = provider.requests.find(isSearch);
      assert.equal(bounds[1].maxOutputTokens, BigInt(sent.max_tokens));
    }
  }
});

test('run constraints callback failure poisons the Session', { skip }, async (t) => {
  const provider = await withProvider(t, []);
  const { session } = open(t, { tools: [] }, provider, workspace(t));
  await assert.rejects(session.run('invalid callback', { requestGate: () => null }), TypeError);
  assert.equal(provider.requests.length, 0);
  await assert.rejects(session.run('poisoned'), /poison/);
});

test('run constraints background callbacks drain through asynchronous lifecycle', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'Task', { description: 'leased', prompt: 'child', run_in_background: true }]]);
  const { session } = open(t, { tools: ['Task'] }, provider, workspace(t), { permissionMode: 'full_access' });
  let calls = 0;
  let childAsked;
  const asked = new Promise((resolve) => { childAsked = resolve; });
  await session.run('delegate', {
    maxTurns: 1,
    requestGate: (bound) => { assert.equal(bound.runId, 1n); if (++calls === 2) childAsked(); return calls === 1; },
  });
  await asked;
  await session.stopBackgroundWorkAsync();
  assert.ok(calls >= 2);
  assert.equal(provider.requests.length, 1);
  const closing = session.closeAsync();
  assert.throws(() => session.describe(), /lifecycle/);
  await closing;
});

test('sessionsDir option overrides METACODES_SESSIONS_DIR and persists transcripts under sessionsDir', { skip, timeout: TIMEOUT }, (t) => {
  assert.throws(() => new metacodes.Runtime({ sessionsDir: 123 }), TypeError);

  const root = workspace(t);
  const stateDir = path.join(root, 'state');
  const envSessions = path.join(root, 'env-sessions');
  const explicitSessions = path.join(root, 'explicit-sessions');
  const otherSessions = path.join(root, 'other-sessions');
  const workDir = path.join(root, 'work');
  fs.mkdirSync(workDir, { recursive: true });

  const childScript = [
    "const assert = require('node:assert/strict');",
    `const metacodes = require(${JSON.stringify(path.resolve(__dirname, '..'))});`,
    `const { startMockProvider } = require(${JSON.stringify(path.resolve(__dirname, 'mock_provider.js'))});`,
    '(async () => {',
    "  const provider = await startMockProvider([['text', 'persisted under explicit sessionsDir']]);",
    '  try {',
    '    const runtime = new metacodes.Runtime({ tools: [], sessionsDir: process.env.TEST_EXPLICIT_SESSIONS });',
    '    try {',
    "      const session = runtime.session('mock-model', {",
    "        baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: process.env.TEST_WORKSPACE, persistTranscript: true,",
    '      });',
    "      const result = await session.run('hello explicit sessions');",
    "      assert.equal(result.text, 'persisted under explicit sessionsDir');",
    "      assert.equal(result.transcriptOutcome, 'written');",
    '      assert.throws(() => new metacodes.Runtime({ tools: [], sessionsDir: process.env.TEST_OTHER_SESSIONS }), /INVALID_ARGUMENT/);',
    '    } finally {',
    '      runtime.close();',
    '    }',
    '  } finally {',
    '    await provider.close();',
    '  }',
    '})().catch((err) => { console.error(err); process.exit(1); });',
  ].join('\n');

  const res = spawnSync(process.execPath, ['-e', childScript], {
    env: {
      ...process.env,
      METACODES_HOME: stateDir,
      METACODES_SESSIONS_DIR: envSessions,
      TEST_EXPLICIT_SESSIONS: explicitSessions,
      TEST_OTHER_SESSIONS: otherSessions,
      TEST_WORKSPACE: workDir,
    },
    encoding: 'utf8',
    timeout: TIMEOUT,
  });
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

  const findTranscripts = (dir) => {
    if (!fs.existsSync(dir)) return [];
    const found = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) found.push(...findTranscripts(full));
      else if (entry.name === 'transcript.jsonl') found.push(full);
    }
    return found;
  };
  assert.equal(findTranscripts(path.join(explicitSessions, 'projects')).length, 1);
  assert.equal(fs.existsSync(path.join(envSessions, 'projects')), false);
  assert.equal(fs.existsSync(path.join(stateDir, 'projects')), false);
});

function runtimeChild(t, script) {
  const home = workspace(t);
  const inherited = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !/^(METACODES_(HOME|SESSIONS_DIR|LOG|LOG_FILE)|METASK_HOME|HOMEDRIVE|HOMEPATH)$/i.test(name)));
  const result = spawnSync(process.execPath, ['-e', `const assert = require('node:assert/strict');
const { Runtime } = require(process.env.TEST_SDK);
${script}`], {
    env: {
      ...inherited, HOME: home, USERPROFILE: home, TEST_SDK: path.resolve(__dirname, '..'),
      METACODES_AGENTCORE_LIB: path.resolve(metacodes.candidateLibraryPaths().find((candidate) => fs.existsSync(candidate))),
    },
    cwd: home, encoding: 'utf8', timeout: TIMEOUT,
  });
  assert.equal(result.status, 0, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`);
  return { home, stderr: result.stderr };
}

test('stateDir and the log settings of the first Runtime hold for the process', { skip, timeout: TIMEOUT }, (t) => {
  const { home, stderr } = runtimeChild(t, `
    const settings = { stateDir: 'state', logLevel: 'info', logFile: 'agent.log', logStderr: 'suppressed' };
    new Runtime({ tools: [], settings }).close();
    new Runtime({ tools: [], settings }).close();
    new Runtime({ tools: [] }).close();
    new Runtime({ tools: [], settings: {} }).close();
    for (const change of [{ stateDir: 'other' }, { logLevel: 'debug' }, { logFile: 'other.log' }, { logStderr: 'allowed' }]) {
      assert.throws(() => new Runtime({ tools: [], settings: { ...settings, ...change } }), (error) => error.code === 'INVALID_ARGUMENT');
    }
    assert.throws(() => new Runtime({ tools: [], settings: { logStderr: 'allowed' } }), (error) => error.code === 'INVALID_ARGUMENT');`);
  assert.equal(stderr, '');
  assert.match(fs.readFileSync(path.join(home, 'agent.log'), 'utf8'), /runtime settings applied/);
  assert.ok(fs.readdirSync(path.join(home, 'state')).length > 0);
  assert.deepEqual(fs.readdirSync(home).filter((name) => /other|metacodes|metask/.test(name)), []);
});

test('logModules overrides logLevel for one module and stderr stays the default', { skip, timeout: TIMEOUT }, (t) => {
  const quiet = runtimeChild(t, "new Runtime({ tools: [], settings: { stateDir: 'state', logLevel: 'error' } }).close();");
  assert.doesNotMatch(quiet.stderr, /runtime settings applied/);
  const loud = runtimeChild(t, "new Runtime({ tools: [], settings: { stateDir: 'state', logLevel: 'error', logModules: 'agentcore:info' } }).close();");
  assert.match(loud.stderr, /runtime settings applied/);
});

test('settings.sessionsDir and sessionsDir name the same setting', { skip, timeout: TIMEOUT }, (t) => {
  runtimeChild(t, `
    new Runtime({ tools: [], settings: { sessionsDir: 'sessions' } }).close();
    new Runtime({ tools: [], sessionsDir: 'sessions' }).close();
    new Runtime({ tools: [], sessionsDir: 'sessions', settings: { sessionsDir: 'sessions' } }).close();
    for (const other of [{ sessionsDir: 'other' }, { settings: { sessionsDir: 'other' } }]) {
      assert.throws(() => new Runtime({ tools: [], ...other }), (error) => error.code === 'INVALID_ARGUMENT');
    }`);
});

test('a session restored from a checkpoint goes on with its history, id and Run numbers', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [
    ['text', 'first answer'], ['tool', 'where', {}], ['text', 'second answer'], ['text', 'third answer'],
  ]);
  const root = workspace(t);
  const calls = [];
  const where = metacodes.tool({ name: 'where', handler: (_, { sessionId, runId }) => { calls.push({ sessionId, runId }); return 'here'; } });
  const options = { permissionMode: 'bypassPermissions' };
  const { runtime, session } = open(t, { tools: ['Read'], hostTools: [where] }, provider, root, options);
  assert.equal(session.restoreReport, null);
  await session.run('remember the number 4827');
  const id = session.describe().session_id;
  const checkpoint = session.exportCheckpoint();
  assert.ok(Buffer.isBuffer(checkpoint.data) && checkpoint.data.length > 0);
  assert.equal(checkpoint.checkpointGeneration, 1n);
  assert.match(checkpoint.digest, /^[0-9a-f]{64}$/);
  assert.equal(session.exportCheckpoint().checkpointGeneration, 2n);

  const restore = (extra = {}) => runtime.restoreSession({
    checkpoint: checkpoint.data, baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root, ...options, ...extra,
  });
  assert.throws(() => restore(), { code: 'LOGICAL_SESSION_CONFLICT' });
  session.close();
  assert.throws(() => session.exportCheckpoint());

  const restored = restore({ onEvent: () => {} });
  assert.equal(restored.model, 'mock-model');
  assert.equal(restored.describe().session_id, id);
  assert.equal(restored.describe().origin, 'restored');
  assert.equal(restored.restoreReport.health, 'complete');
  assert.equal(restored.restoreReport.session_id, id);
  const result = await restored.run('where are you?');
  assert.equal(result.text, 'second answer');
  assert.equal(result.runId, 2n);
  assert.deepEqual(calls, [{ sessionId: id, runId: 2n }]);
  const sent = provider.requests[1].messages;
  assert.match(JSON.stringify(sent[0]), /remember the number 4827/);
  assert.match(JSON.stringify(sent[1]), /first answer/);
  restored.close();

  const copy = restore({ checkpoint: new Uint8Array(checkpoint.data) });
  assert.equal((await copy.run('again')).text, 'third answer');
  assert.equal(provider.requests[3].messages.length, 3);
});

test('Run ids stay exact up to the largest uint64, also through a checkpoint', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'where', {}], ['text', 'one'], ['tool', 'where', {}], ['text', 'two']]);
  const root = workspace(t);
  const seen = [];
  const where = metacodes.tool({ name: 'where', handler: (_, { runId }) => { seen.push(runId); return 'here'; } });
  const { runtime, session } = open(t, { tools: [], hostTools: [where] }, provider, root, { permissionMode: 'bypassPermissions' });
  const last = 2n ** 64n - 1n;
  const requestGate = ({ runId }) => { seen.push(runId); return true; };
  session._nextRunId = last - 1n;
  const first = await session.run('go', { requestGate });
  assert.deepEqual([first.text, first.runId, ...seen.splice(0)], ['one', ...Array(4).fill(last - 1n)]);
  const { data } = session.exportCheckpoint();
  session.close();

  const restored = runtime.restoreSession({
    checkpoint: data, baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root, permissionMode: 'bypassPermissions',
  });
  assert.equal(restored.abort(), 'TOO_LATE');
  const second = await restored.run('go on', { requestGate });
  assert.deepEqual([second.text, second.runId, ...seen.splice(0)], ['two', ...Array(4).fill(last)]);
  assert.equal(restored.abort(), 'TOO_LATE');
  await assert.rejects(restored.run('one too many'), /used its last Run id/);
  assert.equal(restored.abort(), 'TOO_LATE');
  assert.equal(provider.requests.length, 4);
});

test('exportState keeps the messages a compaction folded, exportCheckpoint only their summary', { skip, timeout: TIMEOUT }, async (t) => {
  const tooLong = { type: 'error', error: { type: 'invalid_request_error', message: 'prompt is too long: 210000 tokens > 200000 maximum' } };
  const provider = await withProvider(t, [
    ...Array.from({ length: 10 }, (_, index) => ['text', `answer ${index}`]), ['status', 400, {}, tooLong],
    ['text', '<summary>numbers were named</summary>'], ['text', 'four'],
  ]);
  const root = workspace(t);
  const { runtime, session } = open(t, { tools: [] }, provider, root);
  for (let index = 0; index < 10; index++) await session.run(`question ${index} ${'word '.repeat(500)}`);
  assert.equal((await session.run('one more')).text, 'four');
  const compacted = session.describe().conversation;
  assert.ok(compacted.compact_boundary > 0);
  const projected = session.exportCheckpoint();
  const full = session.exportState();
  session.close();
  const history = ({ data }) => {
    const restored = runtime.restoreSession({ checkpoint: data, apiKey: 'test-key', baseUrl: provider.baseUrl, workspace: root });
    const { conversation } = restored.describe();
    restored.close();
    return conversation;
  };
  assert.deepEqual(history(full), compacted);
  const folded = history(projected);
  assert.equal(folded.compact_boundary, 0);
  assert.ok(folded.message_count < compacted.message_count);
  const holds = (text) => [full, projected].map(({ data }) => data.includes(text));
  assert.deepEqual(holds('question 0 '), [true, false]);
  assert.deepEqual(holds('question 9 '), [true, true]);
  assert.deepEqual(holds('numbers were named'), [true, true]);
});

test('a session restored from a saved one leaves the saved conversation as it is', { skip, timeout: TIMEOUT }, (t) => {
  runtimeChild(t, `
    const { startMockProvider } = require(process.env.TEST_SDK + '/test/mock_provider.js');
    (async () => {
      const provider = await startMockProvider([['text', 'one'], ['text', 'two']]);
      const runtime = new Runtime({ tools: [], sessionsDir: 'sessions' });
      const options = { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: '.' };
      const session = runtime.session('mock-model', { ...options, persistTranscript: true });
      await session.run('hello');
      const { data } = session.exportState();
      session.close();
      const listed = async () => (await runtime.listSessions({ cwd: process.cwd() })).sessions;
      const before = await listed();
      const restored = runtime.restoreSession({ ...options, checkpoint: data });
      const result = await restored.run('go on');
      assert.equal(result.text, 'two');
      assert.equal(result.transcriptOutcome, 'none');
      restored.close();
      assert.equal(before.length, 1);
      assert.deepEqual(await listed(), before);
      runtime.close();
      await provider.close();
    })();`);
});

test('a restored session keeps its grants under the same permissions and reports the ones it lost', { skip, timeout: TIMEOUT }, async (t) => {
  const root = workspace(t);
  const note = path.join(root, 'note.txt');
  const write = (content) => ['tool', 'Write', { file_path: note, content }];
  const provider = await withProvider(t, [write('one'), ['text', 'ok'], ['tool', 'Read', { file_path: note }], write('two'), ['text', 'ok']]);
  let asked = 0;
  const host = { onUiRequest: (request) => { asked += 1; return request.allowSession(); } };
  const { runtime, session } = open(t, { tools: ['Read', 'Write'] }, provider, root, host);
  await session.run('write one');
  const { data } = session.exportCheckpoint();
  session.close();
  const restore = (extra) => runtime.restoreSession({
    checkpoint: data, baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: root, ...host, ...extra,
  });
  const narrowed = restore({ permissionMode: 'dontAsk' });
  assert.equal(narrowed.restoreReport.health, 'degraded');
  assert.deepEqual(narrowed.restoreReport.issues.map((issue) => issue.canonical_name), ['Write']);
  narrowed.close();
  const same = restore();
  assert.equal(same.restoreReport.health, 'complete');
  await same.run('write two');
  assert.equal(fs.readFileSync(note, 'utf8'), 'two');
  assert.equal(asked, 1);
});

test('a checkpoint that cannot be exported or restored leaves no session', { skip, timeout: TIMEOUT }, async (t) => {
  const provider = await withProvider(t, [['tool', 'probe', {}], ['text', 'done']]);
  const root = workspace(t);
  const refused = [];
  const probe = metacodes.tool({
    name: 'probe',
    handler: () => {
      for (const name of ['exportCheckpoint', 'exportState']) {
        try { session[name](); } catch (error) { refused.push(error.code); }
      }
      return 'ok';
    },
  });
  const { runtime, session } = open(t, { tools: [], hostTools: [probe] }, provider, root, { permissionMode: 'bypassPermissions' });
  const run = session.run('call the probe');
  assert.throws(() => session.exportCheckpoint(), { code: 'BUSY' });
  assert.throws(() => session.exportState(), { code: 'BUSY' });
  await run;
  assert.deepEqual(refused, ['BUSY', 'BUSY']);
  const { data } = session.exportState();
  session.close();

  const host = { apiKey: 'test-key', baseUrl: provider.baseUrl, workspace: root };
  for (const checkpoint of [undefined, null, '', data.toString('base64'), new Uint8Array(0), data.buffer, new Uint16Array(8), [...data]]) {
    assert.throws(() => runtime.restoreSession({ ...host, checkpoint }), /non-empty Uint8Array/);
  }
  assert.throws(() => runtime.restoreSession(), /non-empty Uint8Array/);
  for (const extra of [{ model: 'other' }, { newSessionId: 'a'.repeat(24) }, { initialGoalJson: '' }, { persistTranscript: true }, { autoTitle: false }, { workspce: root }]) {
    assert.throws(() => runtime.restoreSession({ ...host, checkpoint: data, ...extra }), new RegExp(`no option ${Object.keys(extra)[0]}`));
  }
  const broken = Buffer.from(data);
  broken[broken.length >> 1] ^= 1;
  for (const checkpoint of [broken, data.subarray(0, data.length - 1), Buffer.from('not a checkpoint')]) {
    assert.throws(() => runtime.restoreSession({ ...host, checkpoint }), (error) => /^CHECKPOINT_/.test(error.code) && /session\.restore/.test(error.message));
  }
  assert.throws(() => runtime.restoreSession({ ...host, checkpoint: data, apiKey: '' }), { code: 'INVALID_ARGUMENT' });
  assert.equal(runtime.sessions.size, 0);
  const restored = runtime.restoreSession({ ...host, checkpoint: data, model: undefined });
  assert.equal(restored.describe().conversation.message_count, 4);
});

test('refused settings change nothing', { skip, timeout: TIMEOUT }, (t) => {
  runtimeChild(t, `
    for (const settings of [null, [], 'state', { stateDir: 1 }, { sessionsDir: 1 }, { logFile: null }, { logModules: [] }, { statedir: 'state' }]) {
      assert.throws(() => new Runtime({ tools: [], settings }), TypeError);
    }
    assert.throws(() => new Runtime({ tools: [], sessionsDir: 'a', settings: { sessionsDir: 'b' } }), /sessionsDir and settings.sessionsDir differ/);
    assert.throws(() => new Runtime({ tools: [], settings: { logLevel: 'loud' } }), /logLevel must be one of from_environment, debug, info, warn, error/);
    assert.throws(() => new Runtime({ tools: [], settings: { logStderr: false } }), /logStderr must be one of allowed, suppressed/);
    for (const settings of [{ logModules: 'agentcore:info' }, { logLevel: 'info', logModules: 'agentcore' }, { stateDir: 'state', logFile: 'missing/agent.log' }]) {
      assert.throws(() => new Runtime({ tools: [], settings }), (error) => error.code === 'INVALID_ARGUMENT');
    }
    new Runtime({ tools: [], settings: { stateDir: 'state', logLevel: 'error' } }).close();`);
  const { home } = runtimeChild(t, `
    new Runtime({ tools: [] }).close();
    assert.throws(() => new Runtime({ tools: [], settings: { stateDir: 'state' } }), (error) => error.code === 'INVALID_ARGUMENT');`);
  assert.equal(fs.existsSync(path.join(home, 'state')), false);
});

test('rev 37 transcript APIs, active session renameSession, autoTitle, and session_title_updated roundtrip', { skip, timeout: TIMEOUT }, (t) => {
  const root = workspace(t);
  const stateDir = path.join(root, 'state');
  const sessionsDir = path.join(root, 'sessions');
  const migrateSrc = path.join(root, 'legacy-src');
  const workDir = path.join(root, 'work');
  fs.mkdirSync(workDir, { recursive: true });
  fs.mkdirSync(migrateSrc, { recursive: true });

  const childScript = [
    "const assert = require('node:assert/strict');",
    `const metacodes = require(${JSON.stringify(path.resolve(__dirname, '..'))});`,
    `const { startMockProvider } = require(${JSON.stringify(path.resolve(__dirname, 'mock_provider.js'))});`,
    '(async () => {',
    "  assert.equal(metacodes.ABI_REVISION, 39);",
    "  const provider = await startMockProvider([['text', 'hello rev 37']]);",
    '  const events = [];',
    '  try {',
    '    const runtime = new metacodes.Runtime({ tools: [], sessionsDir: process.env.TEST_SESSIONS });',
    '    try {',
    "      const session = runtime.session('mock-model', {",
    "        baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: process.env.TEST_WORKSPACE,",
    '        persistTranscript: true, autoTitle: false, extendedEvents: true,',
    '        onEvent: (event) => events.push(event),',
    '      });',
    "      const result = await session.run('node initial prompt');",
    "      assert.equal(result.transcriptOutcome, 'written');",
    '      const sid = session.describe().session_id;',
    "      const renamed = session.renameSession('Node Active Title');",
    '      assert.equal(renamed.session_id, sid);',
    "      assert.equal(renamed.title, 'Node Active Title');",
    "      assert.equal(renamed.custom_title, 'Node Active Title');",
    "      assert.equal(renamed.title_source, 'user');",
    "      assert.equal(renamed.display_label, 'Node Active Title');",
    '      session.pollEvents();',
    '      await new Promise(setImmediate);',
    "      const titleEvents = events.filter((e) => 'session_title_updated' in e).map((e) => e.session_title_updated);",
    '      assert.equal(titleEvents.length, 1);',
    '      assert.equal(titleEvents[0].session_id, sid);',
    "      assert.equal(titleEvents[0].title, 'Node Active Title');",
    "      assert.equal(titleEvents[0].title_source, 'user');",
    "      assert.equal('usage' in titleEvents[0], false);",
    "      await assert.rejects(runtime.renameSession({ cwd: process.env.TEST_WORKSPACE, session_id: sid, custom_title: 'Conflict' }), { code: 'LOGICAL_SESSION_CONFLICT' });",
    '      const contentId = session.describe().transcript.content_id;',
    '      session.close();',
    "      const listed = await runtime.listSessions({ cwd: process.env.TEST_WORKSPACE, query: 'Node Active' });",
    '      assert.equal(listed.sessions.length, 1);',
    '      assert.equal(listed.sessions[0].session_id, sid);',
    "      assert.equal(listed.sessions[0].display_label, 'Node Active Title');",
    "      assert.equal(listed.sessions[0].title_source, 'user');",
    '      const resolved = await runtime.resolveSessionId({ cwd: process.env.TEST_WORKSPACE, latest: true });',
    '      assert.equal(resolved.session_id, sid);',
    "      const cleared = await runtime.renameSession({ cwd: process.env.TEST_WORKSPACE, session_id: sid, custom_title: '' });",
    "      assert.equal(cleared.custom_title, '');",
    "      assert.equal(cleared.title, 'node initial prompt');",
    "      assert.equal(cleared.title_source, 'guess');",
    '      const archived = await runtime.setArchived({ cwd: process.env.TEST_WORKSPACE, session_id: sid, archived: true });',
    '      assert.deepEqual(archived, { session_id: sid, archived: true });',
    '      assert.equal((await runtime.listSessions({ cwd: process.env.TEST_WORKSPACE })).sessions.length, 0);',
    '      assert.equal((await runtime.listSessions({ cwd: process.env.TEST_WORKSPACE, include_archived: true })).sessions.length, 1);',
    '      const occupancy = (await runtime.sessionOccupancy({ cwd: process.env.TEST_WORKSPACE, session_ids: [sid, \'0123456789abcdef01234567\'] })).sessions;',
    "      assert.equal(occupancy[0].occupancy.state, 'free');",
    '      assert.equal(typeof occupancy[0].last_modified_ns, \'number\');',
    '      assert.deepEqual(occupancy[1], { session_id: \'0123456789abcdef01234567\', exists: false, deleted: false });',
    "      assert.deepEqual(await runtime.requestHandoff({ cwd: process.env.TEST_WORKSPACE, session_id: sid, action: 'request' }), { outcome: 'free' });",
    '      const unarchived = await runtime.setArchived({ cwd: process.env.TEST_WORKSPACE, session_id: sid, archived: false });',
    '      assert.equal(unarchived.archived, false);',
    '      const migrated = await runtime.migrateSessions({ source_state_dir: process.env.TEST_MIGRATE_SRC, dry_run: true });',
    "      assert.equal(migrated.outcome, 'completed');",
    '      assert.deepEqual(migrated.migrated, []);',
    '      assert.deepEqual(migrated.failed, []);',
    '      const named = { cwd: process.env.TEST_WORKSPACE, session_id: sid };',
    '      const refusal = (error) => (thrown) => thrown.refusal.error === error;',
    "      await assert.rejects(runtime.deleteSession({ ...named, expected_content_id: 'none' }), refusal('content_changed'));",
    "      await assert.rejects(runtime.deleteSession({ ...named, expected_content_id: 'newest' }), refusal('invalid_content_id'));",
    '      assert.deepEqual(await runtime.deleteSession({ ...named, expected_content_id: contentId }), { session_id: sid, deleted: true });',
    '      assert.equal((await runtime.listSessions({ cwd: process.env.TEST_WORKSPACE })).sessions.length, 0);',
    '    } finally {',
    '      runtime.close();',
    '    }',
    '  } finally {',
    '    await provider.close();',
    '  }',
    '})().catch((err) => { console.error(err); process.exit(1); });',
  ].join('\n');

  const res = spawnSync(process.execPath, ['-e', childScript], {
    env: {
      ...process.env,
      METACODES_HOME: stateDir,
      TEST_SESSIONS: sessionsDir,
      TEST_MIGRATE_SRC: migrateSrc,
      TEST_WORKSPACE: workDir,
    },
    encoding: 'utf8',
    timeout: TIMEOUT,
  });
  assert.equal(res.status, 0, `stdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
});

test('a saved session opens again with its history and keeps its id', { skip, timeout: TIMEOUT }, (t) => {
  runtimeChild(t, `
    const { startMockProvider } = require(process.env.TEST_SDK + '/test/mock_provider.js');
    (async () => {
      const provider = await startMockProvider([['text', 'first answer'], ['text', 'second answer']]);
      const runtime = new Runtime({ tools: [], sessionsDir: 'sessions' });
      const options = { baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: '.' };
      const session = runtime.session('mock-model', { ...options, persistTranscript: true });
      await session.run('remember the number 4827');
      const id = session.describe().session_id;
      const cwd = process.cwd();
      assert.throws(() => runtime.session('mock-model', { ...options, savedSessionId: id }), { code: 'LOGICAL_SESSION_CONFLICT' });
      assert.equal((await runtime.readMessages({ cwd, session_id: id })).total, 2);
      session.close();

      const page = await runtime.readMessages({ cwd, session_id: id, offset: 0, limit: 1 });
      assert.equal(page.session_id, id);
      assert.equal(page.total, 2);
      assert.equal(page.messages.length, 1);
      assert.equal(page.messages[0].role, 'user');
      assert.match(JSON.stringify(page.messages[0].blocks), /remember the number 4827/);
      assert.equal((await runtime.readMessages({ cwd, session_id: id, offset: page.next_offset })).messages[0].role, 'assistant');
      await assert.rejects(runtime.readMessages({ cwd, session_id: 'f'.repeat(24) }), { code: 'INVALID_ARGUMENT' });

      const reopened = runtime.session('mock-model', { ...options, savedSessionId: id });
      assert.equal(reopened.describe().session_id, id);
      const result = await reopened.run('which number was it?');
      assert.equal(result.text, 'second answer');
      assert.equal(result.transcriptOutcome, 'written');
      const sent = provider.requests[1].messages;
      assert.deepEqual(sent.map((message) => message.role), ['user', 'assistant', 'user']);
      assert.match(JSON.stringify(sent[0]), /remember the number 4827/);
      assert.match(JSON.stringify(sent[1]), /first answer/);
      reopened.close();
      assert.equal((await runtime.readMessages({ cwd, session_id: id })).total, 4);
      assert.equal((await runtime.listSessions({ cwd })).sessions.length, 1);
      runtime.close();
      await provider.close();
    })();`);
});

test('a savedSessionId that cannot be opened creates no session', { skip, timeout: TIMEOUT }, (t) => {
  const { home } = runtimeChild(t, `(async () => {
    const runtime = new Runtime({ tools: [], sessionsDir: 'sessions' });
    const id = '0123456789abcdef01234567';
    const open = (options) => () => runtime.session('mock-model', { apiKey: 'test-key', workspace: '.', ...options });
    for (const savedSessionId of ['', null, 7]) assert.throws(open({ savedSessionId }), /savedSessionId must be a non-empty string/);
    assert.throws(open({ savedSessionId: id, newSessionId: id }), /cannot be used together/);
    assert.throws(open({ savedSessionId: id, persistTranscript: false }), /needs persistTranscript/);
    for (const savedSessionId of [id, '../escape']) assert.throws(open({ savedSessionId }), { code: 'INVALID_ARGUMENT' });
    assert.equal(runtime.sessions.size, 0);
    assert.deepEqual((await runtime.listSessions({ cwd: process.cwd() })).sessions, []);
    runtime.close();
  })();`);
  assert.equal(fs.existsSync(path.join(home, 'escape')), false);
});
