import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  checkSchema,
  findDisabledTests,
  isReadable,
  isSpec,
  isTestPath,
  isWritable,
  parseHandoff,
  resolveInRoot,
} from './policy.mjs';
import { caseStatuses, criterionStatuses } from './report.mjs';
import { parseJestReport, testEnv } from './runners.mjs';
import { validateTestPlan } from './subagents.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const example = JSON.parse(fs.readFileSync(path.join(here, '../examples/handoff.example.json'), 'utf8'));

test('writers may only write inside their own area test folders', () => {
  assert.ok(isWritable('backend', 'backend/test/__tests__/apiToken.test.js'));
  assert.ok(isWritable('backend', 'backend/test/__tests__/builders/apiTokenBuilder.js'));
  assert.ok(isWritable('frontend', 'frontend/cypress/component/ServiceAccount.cy.tsx'));
  assert.ok(!isWritable('backend', 'backend/src/app/services/apiTokenService.ts'));
  assert.ok(!isWritable('backend', 'frontend/cypress/component/ServiceAccount.cy.tsx'));
  assert.ok(!isWritable('backend', 'backend/test/setup/jest-setup.js'), 'shared test setup is off limits');
  assert.ok(!isWritable('frontend', 'frontend/cypress.config.ts'));
  assert.ok(isSpec('backend', 'backend/test/__tests__/apiToken.test.js'));
  assert.ok(!isSpec('backend', 'backend/test/__tests__/builders/apiTokenBuilder.js'));
  assert.ok(isTestPath('frontend/cypress/fixtures/tokens.json'));
  assert.ok(!isTestPath('backend/src/app/routes/v2/api.ts'));
});

test('secrets and generated folders are unreadable', () => {
  assert.ok(!isReadable('backend/.env'));
  assert.ok(!isReadable('frontend/.env.local'));
  assert.ok(isReadable('backend/.env.example'));
  assert.ok(!isReadable('node_modules/x/index.js'));
  assert.ok(!isReadable('backend/storage/logs/logger.log'));
  assert.ok(isReadable('backend/src/app/services/apiTokenService.ts'));
});

test('paths cannot escape the worktree', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adlc-policy-'));
  fs.mkdirSync(path.join(root, 'backend'));
  fs.symlinkSync(os.tmpdir(), path.join(root, 'backend', 'link'));
  assert.equal(resolveInRoot(root, './backend/new/file.js').rel, 'backend/new/file.js');
  assert.throws(() => resolveInRoot(root, '../outside.js'), /escapes/);
  assert.throws(() => resolveInRoot(root, '/etc/passwd'), /relative/);
  assert.throws(() => resolveInRoot(root, 'backend/link/x.js'), /outside/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('skipped and focused tests are detected', () => {
  const found = findDisabledTests("it.only('a', () => {});\nxit('b', () => {});\ndescribe.skip('c', () => {});\nit('fine', () => {});\nit.todo('later');");
  assert.deepEqual(found.map((f) => f.line), [1, 2, 3, 5]);
  assert.deepEqual(findDisabledTests("const skip = 1; it('only works when', () => {});"), []);
});

test('handoff: example is valid and coding-agent notes are dropped', () => {
  const { errors, handoff } = parseHandoff(example);
  assert.deepEqual(errors, []);
  assert.equal(handoff.plan.ticket, 'TS-67');
  assert.equal(handoff.notes, undefined);
  assert.equal(JSON.stringify(handoff).includes('ignored by the testing agent'), false);
});

test('handoff: bad input is rejected with reasons', () => {
  const { errors } = parseHandoff({ schemaVersion: 2, plan: { ticket: 'ts67', scope: ['mobile'], acceptanceCriteria: [] } });
  assert.ok(errors.some((e) => e.includes('schemaVersion')));
  assert.ok(errors.some((e) => e.includes('ticket')));
  assert.ok(errors.some((e) => e.includes('scope')));
  assert.ok(errors.some((e) => e.includes('acceptanceCriteria')));
});

test('schema checker catches truncated or wrong tool input', () => {
  const schema = {
    type: 'object',
    properties: { path: { type: 'string' }, files: { type: 'array', items: { type: 'string' }, minItems: 1 } },
    required: ['path', 'files'],
    additionalProperties: false,
  };
  assert.deepEqual(checkSchema(schema, { path: 'a', files: ['b'] }), []);
  assert.equal(checkSchema(schema, { path: 'a' }).length, 1);
  assert.equal(checkSchema(schema, { path: 1, files: [], extra: true }).length, 3);
});

test('test env strips credentials and adds the CI dummy secrets', () => {
  process.env.ANTHROPIC_API_KEY = 'sk-test';
  process.env.GITHUB_TOKEN = 'ghp-test';
  const env = testEnv();
  assert.equal(env.ANTHROPIC_API_KEY, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.ACCESS_SECRET, 'ci-access-secret');
  assert.ok(env.PATH);
});

test('Jest JSON report becomes per-test rows and suite errors', () => {
  const root = '/wt';
  const { tests, suiteErrors } = parseJestReport(
    {
      testResults: [
        {
          name: '/wt/backend/test/__tests__/apiToken.test.js',
          status: 'failed',
          assertionResults: [
            { fullName: 'API tokens lists tokens', title: 'lists tokens', status: 'passed', failureMessages: [] },
            { fullName: 'API tokens revokes', title: 'revokes', status: 'failed', failureMessages: ['expected 200'] },
          ],
        },
        { name: '/wt/backend/test/__tests__/broken.test.js', status: 'failed', message: 'SyntaxError', assertionResults: [] },
      ],
    },
    root,
  );
  assert.equal(tests.length, 2);
  assert.equal(tests[1].file, 'backend/test/__tests__/apiToken.test.js');
  assert.equal(tests[1].failure, 'expected 200');
  assert.deepEqual(suiteErrors, [{ file: 'backend/test/__tests__/broken.test.js', message: 'SyntaxError' }]);
});

test('test plan must cover every criterion with new backend specs in scope', () => {
  const { handoff } = parseHandoff(example);
  const worktree = path.resolve(here, '../../..');
  const good = {
    cases: handoff.plan.acceptanceCriteria.map((ac, i) => ({
      id: `TC${i + 1}`,
      acceptanceCriteria: [ac.id],
      area: 'backend',
      targetFile: 'backend/test/__tests__/apiTokenRevoke.test.js',
      title: 't',
      setup: 's',
      action: 'a',
      expected: 'e',
    })),
    untestable: [],
    notes: '',
  };
  assert.deepEqual(validateTestPlan(good, { plan: handoff.plan, worktree }), []);

  const bad = { ...good, cases: good.cases.slice(1).map((c) => ({ ...c })) };
  bad.cases[0] = { ...bad.cases[0], area: 'frontend', targetFile: 'frontend/cypress/component/X.cy.tsx' };
  bad.cases[1] = { ...bad.cases[1], targetFile: 'backend/test/__tests__/label.test.js' };
  const problems = validateTestPlan(bad, { plan: handoff.plan, worktree });
  assert.ok(problems.some((p) => p.includes('AC1 has no test case')));
  assert.ok(problems.some((p) => p.includes('not in the plan')));
  assert.ok(problems.some((p) => p.includes('already exists')));
});

test('verdicts: code bug, passing and untestable criteria', () => {
  const plan = {
    acceptanceCriteria: [
      { id: 'AC1', text: 'lists' },
      { id: 'AC2', text: 'revokes' },
      { id: 'AC3', text: 'looks nice' },
    ],
  };
  const file = 'backend/test/__tests__/apiTokenRevoke.test.js';
  const testPlan = {
    cases: [
      { id: 'TC1', acceptanceCriteria: ['AC1'], area: 'backend' },
      { id: 'TC2', acceptanceCriteria: ['AC2'], area: 'backend' },
    ],
    untestable: [{ acceptanceCriterion: 'AC3', reason: 'visual only' }],
  };
  const writers = {
    backend: {
      tests: [
        { caseId: 'TC1', file, testTitle: 'lists tokens' },
        { caseId: 'TC2', file, testTitle: 'revokes' },
      ],
      notWritten: [],
    },
  };
  const finalRuns = {
    backend: {
      tests: [
        { file, title: 'lists tokens', name: 'API tokens lists tokens', status: 'passed' },
        { file, title: 'revokes', name: 'API tokens revokes', status: 'failed' },
      ],
      suiteErrors: [],
    },
  };
  const verdicts = [{ file, title: 'revokes', suite: false, classification: 'code_bug' }];
  const cases = caseStatuses({ testPlan, writers, finalRuns, verdicts, blocked: {} });
  assert.deepEqual(cases.map((c) => c.status), ['passing', 'failing']);
  const criteria = criterionStatuses({ plan, testPlan, cases });
  assert.deepEqual(criteria.map((c) => c.status), ['passing', 'failing-code-bug', 'untestable']);
});

// The loop's control flow, with a fake client standing in for the API: no network, no cost.
test('subagent loop: reminds, rejects a bad submission, then accepts a good one', async () => {
  const { runSubagent } = await import('./agentLoop.mjs');
  const { createToolbox } = await import('./tools.mjs');
  const finalTool = {
    name: 'submit_x',
    description: 'submit',
    input_schema: { type: 'object', properties: { n: { type: 'integer' } }, required: ['n'], additionalProperties: false },
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adlc-loop-'));
  const toolbox = createToolbox({ root, areaState: null, finalTool, log: () => {} });
  const replies = [
    [{ type: 'text', text: 'thinking out loud, no tool call' }],
    [{ type: 'tool_use', id: 't1', name: 'submit_x', input: { n: 'one' } }],
    [{ type: 'tool_use', id: 't2', name: 'read_file', input: { path: 'missing.txt' } }],
    [{ type: 'tool_use', id: 't3', name: 'submit_x', input: { n: 3 } }],
  ];
  const seen = [];
  const client = {
    beta: {
      messages: {
        stream: (req) => {
          seen.push(JSON.parse(JSON.stringify(req.messages)));
          const content = replies.shift();
          return { finalMessage: async () => ({ content, stop_reason: content[0].type === 'tool_use' ? 'tool_use' : 'end_turn', usage: {} }) };
        },
      },
    },
  };
  const result = await runSubagent({
    client, name: 'fake', system: 's', prompt: 'p', toolbox, finalTool: 'submit_x',
    validate: (input) => (input.n > 5 ? ['too big'] : []), log: () => {},
  });
  assert.deepEqual(result, { n: 3 });
  const last = seen.at(-1);
  assert.match(last[2].content, /submit_x/, 'reminded to submit');
  assert.equal(last[4].content[0].is_error, true, 'bad submission rejected');
  assert.equal(last[6].content[0].is_error, true, 'missing file reported as tool error');
  // History is append-only: every earlier request is a prefix of the next one.
  for (let i = 1; i < seen.length; i += 1) assert.deepEqual(seen[i].slice(0, seen[i - 1].length), seen[i - 1]);
  fs.rmSync(root, { recursive: true, force: true });
});

test('subagent loop: a refusal stops the run instead of running tools', async () => {
  const { runSubagent } = await import('./agentLoop.mjs');
  const client = {
    beta: { messages: { stream: () => ({ finalMessage: async () => ({ content: [], stop_reason: 'refusal', stop_details: { category: 'cyber' }, usage: {} }) }) } },
  };
  await assert.rejects(
    runSubagent({ client, name: 'fake', system: 's', prompt: 'p', toolbox: { definitions: [], schemas: new Map() }, finalTool: 'x', log: () => {} }),
    /declined/,
  );
});
