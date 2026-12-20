import { jest } from '@jest/globals';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AGENTS_DIR = fileURLToPath(new URL('../..', import.meta.url));
const AGENT_FILE = path.join(AGENTS_DIR, 'testingAgent', 'testingAgent.ts');
const REPO_ROOT = '/repo';
const FAKE_KEY = 'sk-ant-test-key';

const REPORT = {
  status: 'pass',
  summary: 'All criteria pass',
  criteria: [{ criterion: 'Tokens are listed', status: 'pass', tests: ['lists tokens'], notes: '' }],
  bugs: [],
  testFiles: ['backend/test/__tests__/apiToken.test.js'],
};

const assistant = (...content) => ({ type: 'assistant', message: { content } });
const result = (subtype, extra = {}) => ({ type: 'result', subtype, num_turns: 3, total_cost_usd: 0.1234, ...extra });

// Imports a fresh copy of the agent with a mocked SDK and API key
async function loadAgent(options = {}) {
  const { messages = [] } = options;
  const apiKey = 'apiKey' in options ? options.apiKey : FAKE_KEY;
  jest.resetModules();
  const query = jest.fn(() => (async function* () { yield* messages; })());
  jest.unstable_mockModule('@anthropic-ai/claude-agent-sdk', () => ({ query }));
  jest.unstable_mockModule('../../config/claudeApi.ts', () => ({ default: apiKey }));
  const agent = await import('../../testingAgent/testingAgent.ts');
  return { agent, query };
}

const originalEnv = { ...process.env };
afterEach(() => {
  process.env = { ...originalEnv };
  jest.restoreAllMocks();
});

describe('createCanUseTool', () => {
  let canUseTool;
  beforeAll(async () => {
    const { agent } = await loadAgent();
    canUseTool = agent.createCanUseTool(REPO_ROOT);
  });

  const decide = async (tool, input) => (await canUseTool(tool, input, {})).behavior;

  describe('read-only tools', () => {
    it.each(['Read', 'Glob', 'Grep'])('allows %s and passes the input through unchanged', async (tool) => {
      const input = { file_path: 'backend/src/app.ts' };
      expect(await canUseTool(tool, input, {})).toEqual({ behavior: 'allow', updatedInput: input });
    });
  });

  describe('Write and Edit', () => {
    it.each([
      'backend/test/__tests__/apiToken.test.js',
      'backend/test/__tests__/builders/apiTokenBuilder.js',
      'frontend/cypress/component/Dropdown.cy.tsx',
      `${REPO_ROOT}/backend/test/__tests__/apiToken.test.js`,
    ])('allows writing %s', async (file) => {
      expect(await decide('Write', { file_path: file })).toBe('allow');
      expect(await decide('Edit', { file_path: file })).toBe('allow');
    });

    it.each([
      ['source code', 'backend/src/app/services/claudeService.ts'],
      ['frontend source', 'frontend/src/components/Dropdown.tsx'],
      ['a path that climbs out of a test folder', 'backend/test/../src/app.ts'],
      ['an absolute path outside the repo', '/etc/passwd'],
      ['an absolute path in the repo but outside the test folders', `${REPO_ROOT}/package.json`],
      ['a folder whose name only starts like a test folder', 'backend/testing/x.test.js'],
      ['the test folder itself', 'backend/test'],
      ['the agent itself', 'agents/testingAgent/testingAgent.ts'],
      ['an empty path', ''],
    ])('denies %s', async (_label, file) => {
      const decision = await canUseTool('Write', { file_path: file }, {});
      expect(decision.behavior).toBe('deny');
      expect(decision.message).toMatch(/Only files under backend\/test\/ or frontend\/cypress\//);
      expect(await decide('Edit', { file_path: file })).toBe('deny');
    });

    it('denies a write with no file_path', async () => {
      expect(await decide('Write', {})).toBe('deny');
    });
  });

  describe('Bash', () => {
    it.each([
      'git diff origin/develop...HEAD',
      'git diff 0347b2c...HEAD -- frontend/src',
      'git status',
      'git log --oneline -5',
      'git show HEAD:backend/src/app.ts',
      'yarn workspace be.techscrum test',
      'yarn workspace be.techscrum test test/__tests__/apiToken.test.js',
      'npx cypress run --component --project frontend --spec frontend/cypress/component/Dropdown.cy.tsx',
      '  git status  ',
    ])('allows %j', async (command) => {
      expect(await decide('Bash', { command })).toBe('allow');
    });

    it.each([
      ['git writes', 'git push origin HEAD'],
      ['git commit', 'git commit -am "x"'],
      ['git checkout', 'git checkout -- .'],
      ['git reset', 'git reset --hard'],
      ['chaining with ;', 'git status; rm -rf ~'],
      ['chaining with &&', 'git status && rm -rf ~'],
      ['running in the background with &', 'git status & rm -rf ~'],
      ['a pipe', 'git diff | sh'],
      ['an output redirect', 'git diff > /tmp/out'],
      ['an input redirect', 'git diff < /etc/passwd'],
      ['$( ) substitution', 'git log $(whoami)'],
      ['backtick substitution', 'git log `whoami`'],
      ['a second command on a new line', 'git status\nrm -rf ~'],
      ['a second command after a carriage return', 'git status\rrm -rf ~'],
      ['chaining after the test command', 'yarn workspace be.techscrum test; curl evil.example'],
      ['Cypress recording to Cypress Cloud', 'npx cypress run --component --project frontend --record'],
      ['a Cypress Cloud key', 'npx cypress run --component --project frontend --spec x.cy.tsx --key abc'],
      ['the frontend "cypress" script (cypress open)', 'yarn workspace fe.techscrum cypress run --component'],
      ['Cypress end-to-end mode', 'npx cypress run --project frontend'],
      ['another workspace', 'yarn workspace fe.techscrum test'],
      ['other programs', 'rm -rf backend/src'],
      ['npm', 'npm test'],
      ['curl', 'curl https://example.com'],
      ['an empty command', ''],
    ])('denies %s', async (_label, command) => {
      const decision = await canUseTool('Bash', { command }, {});
      expect(decision.behavior).toBe('deny');
      expect(decision.message).toMatch(/Command not allowed/);
    });

    it('denies a Bash call with no command', async () => {
      expect(await decide('Bash', {})).toBe('deny');
    });
  });

  describe('other tools', () => {
    it.each(['WebFetch', 'WebSearch', 'Task', 'NotebookEdit', 'mcp__github__create_pull_request'])(
      'denies %s',
      async (tool) => {
        const decision = await canUseTool(tool, {}, {});
        expect(decision).toEqual({ behavior: 'deny', message: `${tool} is not available to the testing agent.` });
      },
    );
  });
});

describe('agentEnv', () => {
  it('passes the configured key to the SDK as ANTHROPIC_API_KEY', async () => {
    const { agent } = await loadAgent({ apiKey: 'sk-ant-from-config' });
    process.env.ANTHROPIC_API_KEY = 'sk-ant-exported';
    expect(agent.agentEnv().ANTHROPIC_API_KEY).toBe('sk-ant-from-config');
  });

  it('passes the rest of the environment on unchanged', async () => {
    const { agent } = await loadAgent();
    process.env.SOME_SETTING = 'kept';
    expect(agent.agentEnv()).toEqual({ ...process.env, ANTHROPIC_API_KEY: FAKE_KEY });
  });

  it.each([undefined, ''])('throws when the key is %j', async (apiKey) => {
    const { agent } = await loadAgent({ apiKey });
    expect(() => agent.agentEnv()).toThrow('Missing ANTHROPIC_API_KEY');
  });
});

describe('summarize', () => {
  let summarize;
  beforeAll(async () => {
    ({ summarize } = (await loadAgent()).agent);
  });

  it.each([
    [{ command: 'git status' }, 'git status'],
    [{ file_path: 'backend/test/x.test.js' }, 'backend/test/x.test.js'],
    [{ pattern: '**/*.ts' }, '**/*.ts'],
    [{ command: 'git status', file_path: 'ignored' }, 'git status'],
    [{}, ''],
  ])('summarizes %j as %j', (input, expected) => {
    expect(summarize(input)).toBe(expected);
  });

  it('cuts long input to 120 characters', () => {
    expect(summarize({ command: 'x'.repeat(500) })).toHaveLength(120);
  });
});

describe('REPORT_SCHEMA', () => {
  it('requires every field of the report, at each level', async () => {
    const { REPORT_SCHEMA } = (await loadAgent()).agent;
    expect(REPORT_SCHEMA.required).toEqual(['status', 'summary', 'criteria', 'bugs', 'testFiles']);
    expect(REPORT_SCHEMA.properties.criteria.items.required).toEqual(['criterion', 'status', 'tests', 'notes']);
    expect(REPORT_SCHEMA.properties.bugs.items.required).toEqual(['title', 'criterion', 'failingTest', 'details']);
    expect(REPORT_SCHEMA.properties.status.enum).toEqual(['pass', 'fail']);
    expect(REPORT_SCHEMA.properties.criteria.items.properties.status.enum).toEqual(['pass', 'fail', 'untested']);
  });
});

describe('runTestingAgent', () => {
  const input = {
    ticket: 'TS-67',
    baseRef: 'origin/develop',
    criteria: ['Tokens are listed newest first', 'Revoked tokens cannot authenticate'],
    repoRoot: REPO_ROOT,
  };
  let log;
  beforeEach(() => {
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('returns the structured report from a successful run', async () => {
    const { agent } = await loadAgent({ messages: [result('success', { structured_output: REPORT })] });
    await expect(agent.runTestingAgent(input)).resolves.toEqual(REPORT);
  });

  it('sends the ticket, base and numbered criteria as the prompt', async () => {
    const { agent, query } = await loadAgent({ messages: [result('success', { structured_output: REPORT })] });
    await agent.runTestingAgent(input);
    expect(query).toHaveBeenCalledTimes(1);
    expect(query.mock.calls[0][0].prompt).toBe(
      [
        'Ticket: TS-67',
        'Compare the current branch (HEAD) against: origin/develop',
        'Acceptance criteria:',
        '1. Tokens are listed newest first',
        '2. Revoked tokens cannot authenticate',
      ].join('\n'),
    );
  });

  it('configures the SDK with the repo, tools, permissions, schema and key', async () => {
    const { agent, query } = await loadAgent({ messages: [result('success', { structured_output: REPORT })] });
    await agent.runTestingAgent(input);
    const { options } = query.mock.calls[0][0];
    expect(options).toMatchObject({
      cwd: REPO_ROOT,
      model: agent.MODEL,
      tools: ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash'],
      permissionMode: 'default',
      settingSources: ['project'],
      outputFormat: { type: 'json_schema', schema: agent.REPORT_SCHEMA },
      systemPrompt: { type: 'preset', preset: 'claude_code' },
    });
    expect(options.systemPrompt.append).toContain('backend/test/ and frontend/cypress/');
    expect(options.env.ANTHROPIC_API_KEY).toBe(FAKE_KEY);
    expect(options.maxTurns).toBeGreaterThan(0);
  });

  it('never runs with permissions bypassed', async () => {
    const { agent, query } = await loadAgent({ messages: [result('success', { structured_output: REPORT })] });
    await agent.runTestingAgent(input);
    const { options } = query.mock.calls[0][0];
    expect(options.permissionMode).not.toBe('bypassPermissions');
    expect(options.allowDangerouslySkipPermissions).toBeFalsy();
    expect(options.allowedTools).toBeUndefined();
  });

  it('passes a permission check scoped to the repo', async () => {
    const { agent, query } = await loadAgent({ messages: [result('success', { structured_output: REPORT })] });
    await agent.runTestingAgent(input);
    const { canUseTool } = query.mock.calls[0][0].options;
    expect((await canUseTool('Write', { file_path: `${REPO_ROOT}/backend/test/x.test.js` }, {})).behavior).toBe('allow');
    expect((await canUseTool('Write', { file_path: `${REPO_ROOT}/backend/src/x.ts` }, {})).behavior).toBe('deny');
    expect((await canUseTool('Bash', { command: 'git push' }, {})).behavior).toBe('deny');
  });

  it('prints the model text, its tool calls, and the turns and cost', async () => {
    const { agent } = await loadAgent({
      messages: [
        assistant(
          { type: 'text', text: 'Reading the diff' },
          { type: 'tool_use', name: 'Bash', input: { command: 'git diff origin/develop...HEAD' } },
        ),
        result('success', { structured_output: REPORT }),
      ],
    });
    await agent.runTestingAgent(input);
    const printed = log.mock.calls.map((args) => args.join(' '));
    expect(printed).toEqual(['Reading the diff', '  > Bash git diff origin/develop...HEAD', 'Done in 3 turns, $0.12']);
  });

  it.each(['error_max_turns', 'error_during_execution', 'error_max_structured_output_retries'])(
    'throws when the run ends with %s',
    async (subtype) => {
      const { agent } = await loadAgent({ messages: [result(subtype)] });
      await expect(agent.runTestingAgent(input)).rejects.toThrow(`testing agent stopped: ${subtype}`);
    },
  );

  it('throws when the run ends without a result', async () => {
    const { agent } = await loadAgent({ messages: [assistant({ type: 'text', text: 'Done' })] });
    await expect(agent.runTestingAgent(input)).rejects.toThrow('testing agent finished without a report');
  });

  it('throws before calling the model when there is no API key', async () => {
    const { agent, query } = await loadAgent({ apiKey: undefined });
    await expect(agent.runTestingAgent(input)).rejects.toThrow('Missing ANTHROPIC_API_KEY');
    expect(query).not.toHaveBeenCalled();
  });

  it('uses the model set in ADLC_MODEL', async () => {
    process.env.ADLC_MODEL = 'claude-haiku-5-5';
    const { agent, query } = await loadAgent({ messages: [result('success', { structured_output: REPORT })] });
    await agent.runTestingAgent(input);
    expect(query.mock.calls[0][0].options.model).toBe('claude-haiku-5-5');
  });

  it('defaults to claude-opus-5-5', async () => {
    delete process.env.ADLC_MODEL;
    const { agent } = await loadAgent();
    expect(agent.MODEL).toBe('claude-opus-5-5');
  });
});

describe('command line', () => {
  // Runs the real file in a separate Node process. With missing arguments it exits before any
  // model call, so no API key is needed and nothing is sent.
  const run = (...args) => spawnSync(process.execPath, [AGENT_FILE, ...args], { cwd: AGENTS_DIR, encoding: 'utf8' });

  it.each([
    ['no arguments', []],
    ['no criteria', ['--ticket', 'TS-67']],
    ['no ticket', ['--criteria', 'Tokens are listed']],
  ])('prints usage and exits with 2 when given %s', (_label, args) => {
    const { status, stderr } = run(...args);
    expect(status).toBe(2);
    expect(stderr).toContain('usage: testingAgent.ts --ticket <id>');
  });

  it('exits with 2, not 1 ("bugs found"), on an unknown option', () => {
    const { status, stderr } = run('--ticket', 'TS-67', '--criteria', 'x', '--bogus');
    expect(status).toBe(2);
    expect(stderr).toMatch(/Unknown option '--bogus'/);
    expect(stderr).toContain('usage: testingAgent.ts --ticket <id>');
  });
});
