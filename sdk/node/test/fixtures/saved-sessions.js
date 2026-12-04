'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Runtime, AgentCoreError } = require('../..');
const { startMockProvider } = require('../mock_provider');

const cwd = process.cwd();
const openOptions = { workspace: cwd, apiKey: 'test-key' };
const status = code => error => error instanceof AgentCoreError && error.code === code;
const failure = kind => error => status('INVALID_ARGUMENT')(error) && error.failure.error === kind;

async function savedSessions() {
  const stateDir = path.join(cwd, 'state');
  fs.mkdirSync(stateDir);
  const modelPrice = { model: 'mock-model', inputPerMtok: 1, outputPerMtok: 2, cacheReadPerMtok: 3, cacheWritePerMtok: 4 };
  const settings = { stateDir, logLevel: 'info', logModules: 'agentcore:debug', logFile: path.join(cwd, 'runtime.log'),
    logStderr: 'suppressed', installLayout: 'release', signalPolicy: 'default', telemetry: 'off',
    kgServiceExecutable: process.execPath, modelPrices: [modelPrice] };
  for (const key of Object.keys(settings))
    assert.throws(() => new Runtime({ settings: { [key]: 42 } }), TypeError);
  for (const key of Object.keys(modelPrice))
    assert.throws(() => new Runtime({ settings: { modelPrices: [{ ...modelPrice, [key]: false }] } }), TypeError);
  assert.throws(() => new Runtime({ settings: [] }), TypeError);
  const runtime = new Runtime({ tools: [], settings });
  const provider = await startMockProvider([['text', 'ephemeral'], ['text', 'first reply'],
    ['text', 'discard this'], ['text', 'continued']]);
  const open = options => runtime.session('mock-model', { ...openOptions, baseUrl: provider.baseUrl, ...options });
  try {
    new Runtime({ settings }).close();
    assert.throws(() => new Runtime({ settings: { ...settings, modelPrices: [] } }), status('INVALID_ARGUMENT'));
    assert.match(fs.readFileSync(settings.logFile, 'utf8'), /runtime settings applied/);
    assert.throws(() => open({ persistTranscript: 1 }), TypeError);
    assert.throws(() => open({ savedSessionId: null }), TypeError);
    for (const [method, args] of [
      ['listSessions', { cwd }], ['resolveSessionId', { cwd, query: 'a' }],
      ['readMessages', { cwd, sessionId: 'x', offset: 0, limit: 1 }],
      ['importSession', { cwd, source: 'claude-code', path: cwd }],
    ]) {
      for (const key of Object.keys(args))
        await assert.rejects(runtime[method]({ ...args, [key]: false }), TypeError);
    }

    const ephemeral = open({ persistTranscript: false });
    assert.equal((await ephemeral.run('temporary')).text, 'ephemeral');
    ephemeral.close();
    assert.deepEqual((await runtime.listSessions({ cwd })).sessions, []);

    const session = open({ persistTranscript: true });
    assert.equal((await session.run('first question')).text, 'first reply');
    const id = session.describe().session_id;
    const list = await runtime.listSessions({ cwd });
    assert.equal(list.sessions.length, 1);
    const [entry] = list.sessions;
    assert.equal(entry.session_id, id);
    assert.equal(entry.message_count, 2);
    assert.equal(path.resolve(list.project_dir, '..'), path.join(stateDir, 'projects'));
    const meta = fs.readFileSync(path.join(list.project_dir, id, 'meta.json'), 'utf8');
    assert.equal(entry.last_modified_ns, BigInt(meta.match(/"last_modified_ns"\s*:\s*(\d+)/)[1]));
    assert.deepEqual(await runtime.resolveSessionId({ cwd, query: id.slice(0, 6) }), entry);
    await assert.rejects(runtime.resolveSessionId({ cwd, query: 'absent' }), failure('no_matching_session'));
    const read = (options = {}) => runtime.readMessages({ cwd, sessionId: id, ...options });
    const page = await read();
    assert.deepEqual(page.messages.map(m => m.role), ['user', 'assistant']);
    for (const [index, text] of ['first question', 'first reply'].entries())
      assert.ok(page.messages[index].blocks.some(b => b.type === 'text' && b.text === text && b.host_injected === false));
    assert.equal((await read({ offset: 1, limit: 1 })).messages[0].index, 1);
    const resume = { persistTranscript: true, savedSessionId: id };
    assert.throws(() => open(resume), status('LOGICAL_SESSION_CONFLICT'));
    const otherWorkspace = path.join(cwd, 'other');
    fs.mkdirSync(otherWorkspace);
    const openInOtherWorkspace = () => open({ ...resume, workspace: otherWorkspace });
    assert.throws(openInOtherWorkspace, status('LOGICAL_SESSION_CONFLICT'));
    assert.throws(() => open({ savedSessionId: id }), status('INVALID_ARGUMENT'));
    await session.run('discarded question');
    assert.equal((await read()).total, 4);
    session.setModel('updated-model');
    assert.equal(session.describe().model, 'updated-model');
    assert.equal((await runtime.listSessions({ cwd })).sessions[0].model, 'mock-model');
    session.rewindToUserMessage(3);
    assert.equal((await read()).total, 2);
    assert.equal((await runtime.listSessions({ cwd })).sessions[0].model, 'updated-model');
    session.close();
    assert.throws(openInOtherWorkspace, status('INVALID_ARGUMENT'));
    const reopened = open(resume);
    assert.equal((await reopened.run('another question')).text, 'continued');
    const history = JSON.stringify(provider.requests.at(-1).messages);
    assert.match(history, /first question/);
    assert.match(history, /first reply/);
    assert.doesNotMatch(history, /discarded question/);
    assert.equal((await read()).total, 4);
    reopened.close();

    const file = path.resolve(__dirname, '../../../fixtures/saved-claude-code.jsonl');
    const imported = await runtime.importSession({ cwd, source: 'claude-code', path: file });
    assert.equal(imported.model, 'imported:claude-code');
    assert.equal(typeof imported.last_modified_ns, 'bigint');
    open({ persistTranscript: true, savedSessionId: imported.session_id }).close();
    await assert.rejects(runtime.importSession({ cwd, source: 'unknown', path: file }), failure('invalid_source'));
    await assert.rejects(runtime.importSession({ cwd, source: 'claude-code', path: 'relative' }), failure('invalid_path'));
  } finally {
    runtime.close();
    await provider.close();
  }
}

if (process.argv[2] === 'no-root') {
  delete process.env.HOME;
  delete process.env.USERPROFILE;
  const runtime = new Runtime({ tools: [] });
  try {
    assert.throws(() => runtime.session('mock-model', { ...openOptions, persistTranscript: true }), status('INVALID_STATE'));
  } finally { runtime.close(); }
} else {
  savedSessions().catch(error => { console.error(error); process.exitCode = 1; });
}
