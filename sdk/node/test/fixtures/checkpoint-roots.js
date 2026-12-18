'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const metacodes = require('../..');
const { startMockProvider } = require('../mock_provider');

const cwd = process.cwd();
const bytes = 'z'.repeat(180000) + 'portable-result';
const sha256 = createHash('sha256').update(bytes).digest('hex');
const large = metacodes.tool({ name: 'large', handler: () => bytes });
const under = (dir, parent) => fs.realpathSync(dir).startsWith(fs.realpathSync(parent) + path.sep);
const made = (...parts) => {
  const dir = path.join(cwd, ...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

async function roundTrip({ settings, sessionOptions = {}, exportRoot, earlierRoot = null, restoreRoot }) {
  const config = { tools: ['ReadArtifact'], hostTools: [large], settings };
  const provider = await startMockProvider([
    ['tool', 'large', {}], ['text', 'remember this response'],
    ['tool', 'ReadArtifact', { artifact_id: 'sha256:' + sha256, offset: 180000, limit: 15 }], ['echo'],
  ]);
  const options = { baseUrl: provider.baseUrl, apiKey: 'test-key', permissionMode: 'full_access' };
  const snapshot = path.join(cwd, 'snapshot');
  try {
    const home = made('original');
    const runtime = new metacodes.Runtime(config);
    try {
      const session = runtime.session('mock-model', { ...options, workspace: home, ...sessionOptions });
      await session.run('make a large result');
      const { session_id: id, artifacts } = session.describe();
      assert.ok(under(artifacts.root, exportRoot), artifacts.root);
      assert.equal(artifacts.earlier_root && path.resolve(artifacts.earlier_root),
        earlierRoot && path.join(earlierRoot, 'agentcore', 'sessions', id));
      assert.ok(fs.existsSync(path.join(artifacts.root, 'tool-results', 'sha256', sha256 + '.blob')));
      assert.equal(fs.existsSync(path.join(home, '.metacodes')), false);
      assert.deepEqual((await session.exportCheckpoint(snapshot)).missingArtifacts, []);
      const manifest = JSON.parse(fs.readFileSync(path.join(snapshot, 'manifest.json'), 'utf8'));
      assert.deepEqual(manifest.blobs.map(blob => blob.sha256), [sha256]);
    } finally { runtime.close(); }

    const target = made('restored');
    const fresh = new metacodes.Runtime(config);
    try {
      const restored = await fresh.restoreSession(snapshot, { ...options, workspace: target });
      const { artifacts } = restored.describe();
      assert.ok(under(artifacts.root, restoreRoot), artifacts.root);
      assert.match((await restored.run('read the saved artifact')).text, /"data":"portable-result"/);
      assert.equal(fs.existsSync(path.join(target, '.metacodes')), false);
    } finally { fresh.close(); }
  } finally { await provider.close(); }
}

const scenarios = {
  'state-dir': () => {
    const stateDir = made('state');
    return roundTrip({ settings: { stateDir }, exportRoot: stateDir, restoreRoot: stateDir });
  },
  'metacodes-home': () => {
    const home = process.env.METACODES_HOME;
    return roundTrip({ exportRoot: home, restoreRoot: home });
  },
  'saved-session': () => {
    const home = process.env.METACODES_HOME;
    const sessionsDir = made('sessions');
    return roundTrip({
      settings: { sessionsDir }, sessionOptions: { persistTranscript: true },
      exportRoot: sessionsDir, earlierRoot: home, restoreRoot: home,
    });
  },
};

scenarios[process.argv[2]]().catch(error => {
  console.error(error);
  process.exit(1);
});
