'use strict';

const assert = require('node:assert/strict');
const { Runtime } = require('../..');

async function main() {
  const runtime = new Runtime();
  try {
    assert.deepEqual(runtime.tools, ['Read', 'Glob', 'Grep']);
    const session = runtime.session('mock-model', {
      baseUrl: process.argv[2], apiKey: 'test-key', workspace: process.cwd(),
    });
    assert.equal((await session.run('search the workspace')).stopReason, 'end_turn');
  } finally {
    runtime.close();
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
