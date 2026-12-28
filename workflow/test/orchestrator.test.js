const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const ts = require('../../agents/node_modules/typescript');

// Load the workflow with fake processes and agents: these tests never push or call GitHub.
function workflow({ existing = [], ahead = '1', pushError = false, testFailure = false, changedBranch = false, authError = false, prError = false, reviewError = false } = {}) {
  const calls = [];
  const writes = [];
  let statuses = 0;
  const ticket = { key: 'PRO-20', title: 'Fix page title', description: 'Page title is Retro', type: 'bug' };
  const report = { status: testFailure ? 'fail' : 'pass', summary: 'Backend checks passed',
    criteria: [{ criterion: 'Correct title', status: testFailure ? 'fail' : 'pass', notes: '', tests: [] }], bugs: [], testFiles: [] };
  const execFileSync = (command, args) => {
    calls.push([command, ...args]);
    if (command === 'git') {
      if (args[0] === 'status') return statuses++ === 0 ? '' : 'M file.ts';
      if (args[0] === 'branch') return changedBranch ? 'develop' : 'bug/PRO-20';
      if (args[0] === 'rev-list') return ahead;
      if (args[0] === 'remote') return 'https://github.com/example/project.git';
      if (args[0] === 'log') return 'PRO-20: Fix page title';
      if (args[0] === 'push' && pushError) throw new Error('Push rejected');
      return '';
    }
    if (args[0] === 'auth' && authError) throw new Error('Not logged in');
    if (args[0] === 'pr' && args[1] === 'list') return JSON.stringify(existing);
    if (args[0] === 'pr' && args[1] === 'create') {
      if (prError) throw new Error('PR creation failed');
      return 'https://github.com/example/project/pull/20';
    }
    return '';
  };
  const sourcePath = path.resolve(__dirname, '../orchestrator.ts');
  const source = fs.readFileSync(sourcePath, 'utf8').replaceAll('import.meta.url', JSON.stringify(pathToFileURL(sourcePath).href));
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true } }).outputText;
  const exports = {};
  vm.runInNewContext(compiled, {
    exports, process, URL,
    console: { log() {} },
    require(name) {
      if (name.includes('mcpClient')) return { connectMcpClient: async () => ({ getTicket: async () => ticket, updateTicketStatus: async (key, status) => {
        calls.push(['mcp', 'status', key, status]);
        if (reviewError && status === 'Review') throw new Error('Review update failed');
        return { key, status };
      }, close: async () => { calls.push(['mcp', 'close']); } }) };
      if (name.includes('codingAgent/codingAgent')) return { runCodingAgent: async () => ({ subtype: 'success', num_turns: 1, result: 'COMMIT: Fix page title' }) };
      if (name.includes('testingAgent/testingAgent')) return { runTestingAgent: async () => report };
      if (name === 'node:child_process') return { execFileSync };
      if (name === 'node:fs/promises') return { mkdir: async () => {}, mkdtemp: async () => '/tmp/adlc-pr-test', writeFile: async (...args) => writes.push(args), rm: async (...args) => calls.push(['rm', ...args]) };
      return require(name);
    },
  });
  return { run: () => exports.runWorkflow(ticket.key), calls, writes };
}

test('commits, pushes the ticket branch and creates a regular PR against develop', async () => {
  const { run, calls, writes } = workflow();
  await run();
  const push = calls.findIndex(c => c[0] === 'git' && c[1] === 'push');
  const create = calls.findIndex(c => c[0] === 'gh' && c[2] === 'create');
  assert.ok(push > calls.findIndex(c => c[1] === 'commit'));
  assert.ok(create > push);
  assert.deepEqual(calls[push].slice(2), ['--set-upstream', 'origin', 'HEAD:refs/heads/bug/PRO-20']);
  assert.ok(!calls[create].includes('--draft'));
  assert.equal(calls[create][calls[create].indexOf('--base') + 1], 'develop');
  assert.ok(calls[create].includes('--body-file'));
  const body = writes.find(w => w[0].endsWith('body.md'))[1];
  assert.match(body, /PRO-20: Fix page title/);
  // The test report stays in .adlc and is not published
  assert.doesNotMatch(body, /Backend checks passed|Validation/);
  assert.ok(calls.some(c => c[0] === 'rm'));
  assert.ok(calls.findIndex(c => c[0] === 'mcp' && c[3] === 'Review') > create);
});
test('reuses an existing PR', async () => {
  const { run, calls } = workflow({ existing: [{ url: 'https://github.com/example/project/pull/20' }] });
  await run();
  assert.ok(calls.some(c => c[1] === 'push'));
  assert.ok(!calls.some(c => c[0] === 'gh' && c[2] === 'create'));
  assert.ok(calls.some(c => c[0] === 'mcp' && c[3] === 'Review'));
});
test('skips publishing when the branch has no commits ahead', async () => {
  const { run, calls } = workflow({ ahead: '0' });
  await run();
  assert.ok(!calls.some(c => c[1] === 'push' || (c[0] === 'gh' && c[1] === 'pr')));
});
test('does not create a PR when push fails', async () => {
  const { run, calls } = workflow({ pushError: true });
  await assert.rejects(run(), /Push rejected/);
  assert.ok(!calls.some(c => c[0] === 'gh' && c[2] === 'create'));
});
test('does not publish failed tests', async () => {
  const { run, calls } = workflow({ testFailure: true });
  await assert.rejects(run(), /Testing agent did not pass/);
  assert.ok(!calls.some(c => c[1] === 'push' || (c[0] === 'gh' && c[1] === 'pr')));
});
test('refuses publishing from an unexpected branch', async () => {
  const { run, calls } = workflow({ changedBranch: true });
  await assert.rejects(run(), /Expected branch/);
  assert.ok(!calls.some(c => c[1] === 'push' || (c[0] === 'gh' && c[1] === 'pr')));
});
test('stops before any work when gh is not logged in', async () => {
  const { run, calls } = workflow({ authError: true });
  await assert.rejects(run(), /Not logged in/);
  assert.ok(!calls.some(c => c[0] === 'git'));
});

test('does not move the ticket to Review without a PR', async () => {
  for (const options of [{ ahead: '0' }, { pushError: true }, { prError: true }, { testFailure: true }]) {
    const { run, calls } = workflow(options);
    if (options.ahead === '0') await run();
    else await assert.rejects(run());
    assert.ok(!calls.some(c => c[0] === 'mcp' && c[3] === 'Review'));
  }
});
test('reports status update failure and closes the second MCP connection', async () => {
  const { run, calls } = workflow({ reviewError: true });
  await assert.rejects(run(), /Review update failed/);
  assert.equal(calls.filter(c => c[0] === 'mcp' && c[1] === 'close').length, 2);
});
