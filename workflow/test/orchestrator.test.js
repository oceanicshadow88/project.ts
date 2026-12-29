const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { pathToFileURL } = require('node:url');
const ts = require('typescript');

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
  expect(push).toBeGreaterThan(calls.findIndex(c => c[1] === 'commit'));
  expect(create).toBeGreaterThan(push);
  expect(calls[push].slice(2)).toEqual(['--set-upstream', 'origin', 'HEAD:refs/heads/bug/PRO-20']);
  expect(calls[create]).not.toContain('--draft');
  expect(calls[create][calls[create].indexOf('--base') + 1]).toBe('develop');
  expect(calls[create]).toContain('--body-file');
  const body = writes.find(w => w[0].endsWith('body.md'))[1];
  expect(body).toMatch(/PRO-20: Fix page title/);
  // The test report stays in .adlc and is not published
  expect(body).not.toMatch(/Backend checks passed|Validation/);
  expect(calls.some(c => c[0] === 'rm')).toBe(true);
  expect(calls.findIndex(c => c[0] === 'mcp' && c[3] === 'Review')).toBeGreaterThan(create);
});
test('reuses an existing PR', async () => {
  const { run, calls } = workflow({ existing: [{ url: 'https://github.com/example/project/pull/20' }] });
  await run();
  expect(calls.some(c => c[1] === 'push')).toBe(true);
  expect(calls.some(c => c[0] === 'gh' && c[2] === 'create')).toBe(false);
  expect(calls.some(c => c[0] === 'mcp' && c[3] === 'Review')).toBe(true);
});
test('skips publishing when the branch has no commits ahead', async () => {
  const { run, calls } = workflow({ ahead: '0' });
  await run();
  expect(calls.some(c => c[1] === 'push' || (c[0] === 'gh' && c[1] === 'pr'))).toBe(false);
});
test('does not create a PR when push fails', async () => {
  const { run, calls } = workflow({ pushError: true });
  await expect(run()).rejects.toThrow(/Push rejected/);
  expect(calls.some(c => c[0] === 'gh' && c[2] === 'create')).toBe(false);
});
test('does not publish failed tests', async () => {
  const { run, calls } = workflow({ testFailure: true });
  await expect(run()).rejects.toThrow(/Testing agent did not pass/);
  expect(calls.some(c => c[1] === 'push' || (c[0] === 'gh' && c[1] === 'pr'))).toBe(false);
});
test('refuses publishing from an unexpected branch', async () => {
  const { run, calls } = workflow({ changedBranch: true });
  await expect(run()).rejects.toThrow(/Expected branch/);
  expect(calls.some(c => c[1] === 'push' || (c[0] === 'gh' && c[1] === 'pr'))).toBe(false);
});
test('stops before any work when gh is not logged in', async () => {
  const { run, calls } = workflow({ authError: true });
  await expect(run()).rejects.toThrow(/Not logged in/);
  expect(calls.some(c => c[0] === 'git')).toBe(false);
});

test('does not move the ticket to Review without a PR', async () => {
  for (const options of [{ ahead: '0' }, { pushError: true }, { prError: true }, { testFailure: true }]) {
    const { run, calls } = workflow(options);
    if (options.ahead === '0') await run();
    else await expect(run()).rejects.toThrow();
    expect(calls.some(c => c[0] === 'mcp' && c[3] === 'Review')).toBe(false);
  }
});
test('reports status update failure and closes the second MCP connection', async () => {
  const { run, calls } = workflow({ reviewError: true });
  await expect(run()).rejects.toThrow(/Review update failed/);
  expect(calls.filter(c => c[0] === 'mcp' && c[1] === 'close')).toHaveLength(2);
});
