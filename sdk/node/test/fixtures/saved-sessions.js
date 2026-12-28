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
    assert.throws(() => new Runtime({ settings: { [key]: 42 } }), /must be/);
  for (const key of Object.keys(modelPrice))
    assert.throws(() => new Runtime({ settings: { modelPrices: [{ ...modelPrice, [key]: false }] } }), TypeError);
  assert.throws(() => new Runtime({ settings: [] }), TypeError);
  const runtime = new Runtime({ tools: [], settings });
  const provider = await startMockProvider([['text', 'ephemeral'], ['text', 'first reply'],
    ['text', 'discard this'], ['text', 'continued'], ['text', 'restored']]);
  const open = options => runtime.session('mock-model', { ...openOptions, baseUrl: provider.baseUrl, ...options });
  try {
    new Runtime({ settings }).close();
    assert.throws(() => new Runtime({ settings: { ...settings, modelPrices: [] } }), status('INVALID_ARGUMENT'));
    assert.match(fs.readFileSync(settings.logFile, 'utf8'), /runtime settings applied/);
    assert.throws(() => open({ persistTranscript: 1 }), TypeError);
    assert.throws(() => open({ savedSessionId: null }), TypeError);
    await assert.rejects(runtime.listSessions({ cwd: false }), status('INVALID_ARGUMENT'));
    await assert.rejects(runtime.readMessages({ cwd, session_id: 'x', offset: 0, limit: 1 }), status('INVALID_ARGUMENT'));

    const ephemeral = open({ persistTranscript: false });
    assert.equal((await ephemeral.run('temporary')).text, 'ephemeral');
    ephemeral.close();
    assert.deepEqual((await runtime.listSessions({ cwd })).sessions, []);

    const session = open({ persistTranscript: true });
    const first = await session.run('first question');
    assert.equal(first.text, 'first reply');
    assert.equal(first.transcriptOutcome, 'written');
    assert.equal(first.transcriptError, null);
    const id = session.describe().session_id;
    const list = await runtime.listSessions({ cwd });
    assert.equal(list.sessions.length, 1);
    const [entry] = list.sessions;
    assert.equal(entry.session_id, id);
    assert.equal(entry.message_count, 2);
    assert.equal(path.resolve(list.project_dir, '..'), path.join(stateDir, 'projects'));
    for (const request of [{ query: id }, { query: entry.title }, { latest: true }])
      assert.deepEqual(await runtime.resolveSessionId({ cwd, ...request }), entry);
    await assert.rejects(runtime.resolveSessionId({ cwd, query: id.slice(0, 6) }), failure('no_matching_session'));
    await assert.rejects(runtime.resolveSessionId({ cwd, query: 'absent' }), failure('no_matching_session'));
    const read = (options = {}) => runtime.readMessages({ cwd, session_id: id, ...options });
    const page = await read();
    assert.deepEqual(page.messages.map(m => m.role), ['user', 'assistant']);
    for (const [index, text] of ['first question', 'first reply'].entries())
      assert.ok(page.messages[index].blocks.some(b => b.type === 'text' && b.text === text && b.host_injected === false));
    assert.equal((await read({ offset: 1, limit: 1 })).messages[0].index, 1);
    const resume = { savedSessionId: id };
    assert.throws(() => open(resume), status('LOGICAL_SESSION_CONFLICT'));
    const otherWorkspace = path.join(cwd, 'other');
    fs.mkdirSync(otherWorkspace);
    const openInOtherWorkspace = () => open({ ...resume, workspace: otherWorkspace });
    assert.throws(openInOtherWorkspace, status('LOGICAL_SESSION_CONFLICT'));
    assert.throws(() => open({ savedSessionId: id, persistTranscript: false }), /needs persistTranscript/);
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
    const secret = 'sk-abcdefgh12345678';
    assert.equal((await reopened.run('another question ' + secret)).text, 'continued');
    const history = JSON.stringify(provider.requests.at(-1).messages);
    assert.match(history, /first question/);
    assert.match(history, /first reply/);
    assert.doesNotMatch(history, /discarded question/);
    assert.equal((await read()).total, 4);
    reopened.close();

    const destDir = path.join(cwd, 'export');
    fs.mkdirSync(destDir);
    const request = { cwd, session_id: id, dest_dir: destDir };
    const bundle = await runtime.exportSession(request);
    assert.ok(bundle.files.find(file => file.name === 'transcript.jsonl').masked_lines > 0);
    const transcript = path.join(destDir, 'transcript.jsonl');
    const contents = fs.readFileSync(transcript, 'utf8');
    assert.ok(contents.includes('[REDACTED]'));
    assert.ok(!contents.includes(secret));
    await assert.rejects(runtime.exportSession(request), failure('dest_dir_occupied'));
    const restored = await runtime.importSession({ cwd, source: 'metacodes', path: transcript, report_id: 'case-42' });
    assert.notEqual(restored.session_id, id);
    assert.match(restored.title, /^\[case-42\]/);
    const continued = open({ persistTranscript: true, savedSessionId: restored.session_id });
    assert.equal((await continued.run('after import')).text, 'restored');
    assert.match(JSON.stringify(provider.requests.at(-1).messages), /first reply/);
    continued.close();
    assert.deepEqual(await runtime.deleteSession({ cwd, session_id: restored.session_id }),
      { session_id: restored.session_id, deleted: true });
    assert.deepEqual((await runtime.listSessions({ cwd })).sessions.map(entry => entry.session_id), [id]);

    const file = path.resolve(__dirname, '../../../fixtures/saved-claude-code.jsonl');
    const imported = await runtime.importSession({ cwd, source: 'claude-code', path: file });
    assert.equal(imported.model, 'imported:claude-code');
    assert.equal(typeof imported.last_modified_ns, 'number');
    open({ persistTranscript: true, savedSessionId: imported.session_id }).close();
    await assert.rejects(runtime.importSession({ cwd, source: 'unknown', path: file }), failure('invalid_source'));
    await assert.rejects(runtime.importSession({ cwd, source: 'claude-code', path: 'relative' }), failure('invalid_path'));
  } finally {
    runtime.close();
    await provider.close();
  }
}

if (process.argv[2] === 'no-root') {
  for (const name of ['HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'METACODES_HOME', 'METASK_HOME']) delete process.env[name];
  const runtime = new Runtime({ tools: [] });
  try {
    assert.throws(() => runtime.session('mock-model', { ...openOptions, persistTranscript: true }), status('INVALID_STATE'));
  } finally { runtime.close(); }
} else {
  savedSessions().catch(error => { console.error(error); process.exitCode = 1; });
}
