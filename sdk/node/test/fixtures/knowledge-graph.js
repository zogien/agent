'use strict';

// A Session that names the KG tools starts the bundled metacodes-kgd on first
// use; what KgRemember stores, KgRecall finds. Runs in its own process because
// runtime settings are process-wide.
const assert = require('node:assert/strict');
const { Runtime } = require('../..');
const { startMockProvider } = require('../mock_provider');

async function main() {
  const [kgServiceExecutable, stateDir] = process.argv.slice(2);
  const fact = 'The deploy freeze starts on Friday';
  const plan = {
    schema_version: 'lexical-query-plan-v3', intent: 'fact_lookup', stage: 'seed',
    variants: [{ kind: 'exact', text: 'deploy freeze' }],
  };
  const provider = await startMockProvider([
    ['tool', 'KgRemember', { text: fact, kind: 'decision' }],
    ['tool', 'KgRecall', { query: 'deploy freeze', lexical_plan: plan }],
    ['echo'],
  ]);
  const runtime = new Runtime({ tools: ['KgRemember', 'KgRecall'], settings: { stateDir, kgServiceExecutable } });
  try {
    const session = runtime.session('mock-model', {
      baseUrl: provider.baseUrl, apiKey: 'test-key', workspace: process.cwd(),
      onUiRequest: (request) => request.allowOnce(),
    });
    const result = await session.run('remember the freeze, then recall it');
    assert.match(result.text, /deploy freeze starts on Friday/, result.text);
  } finally {
    runtime.close();
    await provider.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
