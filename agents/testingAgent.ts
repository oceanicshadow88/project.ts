// Testing agent: writes and runs tests for the changes on the current branch, checks them against
// the ticket's acceptance criteria, and reports what passes, what fails and which bugs it found.
//
// Built on the Claude Agent SDK (https://code.claude.com/docs/en/agent-sdk/quickstart)
//
// Run directly (from the repo root, or `node testingAgent.ts` inside agents/):
//   node agents/testingAgent.ts --ticket TS-67 --base origin/develop \
//     --criteria "GET /api/v2/projects/:id/api-tokens lists the project's tokens" \
//     --criteria "Revoked tokens cannot authenticate"
// or import `runTestingAgent` from the workflow orchestrator.
//
// Exit codes: 0 all criteria pass, 1 failures or bugs found, 2 the agent itself failed.

import { query, type CanUseTool } from '@anthropic-ai/claude-agent-sdk';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { CLAUDE_API_KEY } from './claudeAi.ts';

export interface TestingInput {
  ticket: string;
  baseRef: string;
  criteria: string[];
  repoRoot?: string;
}

export interface TestReport {
  status: 'pass' | 'fail';
  summary: string;
  criteria: { criterion: string; status: 'pass' | 'fail' | 'untested'; tests: string[]; notes: string }[];
  bugs: { title: string; criterion: string; failingTest: string; details: string }[];
  testFiles: string[];
}

const MODEL = process.env.ADLC_MODEL ?? 'claude-opus-5-5';

// Folders the agent may create or edit files in
const TEST_DIRS = ['backend/test/', 'frontend/cypress/'];

// Shell commands the agent may run: read-only git, and the project's test runners
const ALLOWED_COMMANDS = [
  /^git (diff|log|show|status)( [^;&|<>`$]*)?$/,
  /^yarn workspace be\.techscrum test( [^;&|<>`$]*)?$/,
  // `yarn workspace fe.techscrum cypress` would run the frontend's "cypress" script (`cypress open`)
  // instead of the program, so Cypress is called directly
  /^npx cypress run --component --project frontend(?!.*--(record|key))( [^;&|<>`$]*)?$/,
];

const REPORT_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['status', 'summary', 'criteria', 'bugs', 'testFiles'],
  properties: {
    status: { type: 'string', enum: ['pass', 'fail'] },
    summary: { type: 'string' },
    criteria: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['criterion', 'status', 'tests', 'notes'],
        properties: {
          criterion: { type: 'string' },
          status: { type: 'string', enum: ['pass', 'fail', 'untested'] },
          tests: { type: 'array', items: { type: 'string' } },
          notes: { type: 'string' },
        },
      },
    },
    bugs: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'criterion', 'failingTest', 'details'],
        properties: {
          title: { type: 'string' },
          criterion: { type: 'string' },
          failingTest: { type: 'string' },
          details: { type: 'string' },
        },
      },
    },
    testFiles: { type: 'array', items: { type: 'string' } },
  },
};

const SYSTEM_PROMPT = `You are the testing agent in an AI development workflow for TechScrum, a monorepo with
an Express + MongoDB backend (backend/) and a React frontend (frontend/). A coding agent has
implemented a ticket. Your job is to test it independently against the acceptance criteria.

How to work:
1. Read the change with \`git diff <base>...HEAD\` and the files it touches.
2. Write tests that check each acceptance criterion through the public behaviour (HTTP API for
   the backend), not the implementation details.
   - Backend: Jest + supertest in backend/test/__tests__/, following the existing tests there
     (app from ../setup/app, db from ../setup/db, builders in ./builders/). Run them with
     \`yarn workspace be.techscrum test <path relative to backend/>\`.
   - Frontend: Cypress component tests in frontend/cypress/component/, run with
     \`npx cypress run --component --project frontend --spec frontend/cypress/component/<file>.cy.tsx\`
     (the spec path is relative to the repository root).
     Only add frontend tests when a criterion is about the UI.
3. Run your tests. The backend's global teardown calls process.exit(0), so the exit code is
   always 0: read the test output to see what passed and failed.
4. When a test fails, decide whether the test or the code is wrong. Fix your own test bugs. Never
   weaken a test to make a real bug pass: report it as a bug, with the failing test as proof.

Rules:
- You can only create or edit files under ${TEST_DIRS.join(' and ')}. Do not edit existing tests;
  add new files (you may add new builders and fixtures).
- Do not use .only, .skip, xit or similar.
- Shell commands are limited to read-only git (diff, log, show, status) and the two test
  commands above, without pipes, redirects or chaining.

Finish with the report: each criterion with pass, fail or untested (and why), the tests that cover
it, the bugs you found, and the test files you wrote. status is "pass" only if every criterion
passes.`;

export async function runTestingAgent(input: TestingInput): Promise<TestReport> {
  const repoRoot = input.repoRoot ?? gitRoot(process.cwd());

  // Allows writes only inside the test folders and only the listed shell commands
  const canUseTool: CanUseTool = async (toolName, toolInput) => {
    if (['Read', 'Glob', 'Grep'].includes(toolName)) return { behavior: 'allow', updatedInput: toolInput };
    if (toolName === 'Write' || toolName === 'Edit') {
      const rel = path.relative(repoRoot, path.resolve(repoRoot, String(toolInput.file_path ?? '')));
      const posix = rel.split(path.sep).join('/');
      if (TEST_DIRS.some((dir) => posix.startsWith(dir)) && !posix.includes('..')) {
        return { behavior: 'allow', updatedInput: toolInput };
      }
      return { behavior: 'deny', message: `Only files under ${TEST_DIRS.join(' or ')} may be written.` };
    }
    if (toolName === 'Bash') {
      const command = String(toolInput.command ?? '').trim();
      if (ALLOWED_COMMANDS.some((re) => re.test(command))) return { behavior: 'allow', updatedInput: toolInput };
      return { behavior: 'deny', message: 'Command not allowed. Use read-only git or the project test commands, without pipes or chaining.' };
    }
    return { behavior: 'deny', message: `${toolName} is not available to the testing agent.` };
  };

  const prompt = [
    `Ticket: ${input.ticket}`,
    `Compare the current branch (HEAD) against: ${input.baseRef}`,
    'Acceptance criteria:',
    ...input.criteria.map((c, i) => `${i + 1}. ${c}`),
  ].join('\n');

  let report: TestReport | undefined;
  for await (const message of query({
    prompt,
    options: {
      cwd: repoRoot,
      model: MODEL,
      effort: 'high',
      systemPrompt: { type: 'preset', preset: 'claude_code', append: SYSTEM_PROMPT },
      tools: ['Read', 'Glob', 'Grep', 'Write', 'Edit', 'Bash'],
      permissionMode: 'default',
      canUseTool,
      settingSources: ['project'],
      maxTurns: 150,
      outputFormat: { type: 'json_schema', schema: REPORT_SCHEMA },
      env: agentEnv(),
    },
  })) {
    if (message.type === 'assistant') {
      for (const block of message.message.content) {
        if (block.type === 'text') console.log(block.text);
        else if (block.type === 'tool_use') console.log(`  > ${block.name} ${summarize(block.input)}`);
      }
    } else if (message.type === 'result') {
      if (message.subtype !== 'success') throw new Error(`testing agent stopped: ${message.subtype}`);
      console.log(`Done in ${message.num_turns} turns, $${message.total_cost_usd.toFixed(2)}`);
      report = message.structured_output as TestReport;
    }
  }
  if (!report) throw new Error('testing agent finished without a report');
  return report;
}

// The SDK reads its key from ANTHROPIC_API_KEY: it gets CLAUDE_API_KEY (./claudeAi.ts) under that
// name, and any ANTHROPIC_API_KEY exported in the shell is dropped so it is never used instead.
function agentEnv(): Record<string, string | undefined> {
  if (!CLAUDE_API_KEY) throw new Error('Missing CLAUDE_API_KEY: set it in agents/.env');
  const { ANTHROPIC_API_KEY: _exported, ...env } = process.env;
  return { ...env, ANTHROPIC_API_KEY: CLAUDE_API_KEY, ...mongoTestBinaryEnv() };
}

// Backend test's in-memory MongoDB server
// - Version 6.0: 7.0 removed the ephemeralForTest storage engine the test setup uses, and the
//   default, 5.0, needs OpenSSL 1.1.
// - On Linux, the Ubuntu 22.04 build: mongodb-memory-server 8 picks the Ubuntu 20.04 build on any
//   Ubuntu from 21.04 on, which needs OpenSSL 1.1 (libcrypto.so.1.1). Ubuntu 22.04 and later only
//   ship OpenSSL 3, so that binary can't start.
// Both can be overridden with the MONGOMS_VERSION / MONGOMS_ARCHIVE_NAME environment variables.
function mongoTestBinaryEnv(): Record<string, string> {
  const version = process.env.MONGOMS_VERSION ?? '6.0.19';
  const env: Record<string, string> = { MONGOMS_VERSION: version };
  const arch = { x64: 'x86_64', arm64: 'aarch64' }[process.arch as string];
  if (process.env.MONGOMS_ARCHIVE_NAME) env.MONGOMS_ARCHIVE_NAME = process.env.MONGOMS_ARCHIVE_NAME;
  else if (process.platform === 'linux' && arch) env.MONGOMS_ARCHIVE_NAME = `mongodb-linux-${arch}-ubuntu2204-${version}.tgz`;
  return env;
}

function summarize(input: unknown): string {
  const i = input as Record<string, unknown>;
  return String(i.command ?? i.file_path ?? i.pattern ?? '').slice(0, 120);
}

function gitRoot(dir: string): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8' }).trim();
}

// Direct run: `node agents/testingAgent.ts --ticket ... --base ... --criteria ...`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: {
      ticket: { type: 'string' },
      base: { type: 'string', default: 'origin/develop' },
      criteria: { type: 'string', multiple: true },
    },
  });
  if (!values.ticket || !values.criteria?.length) {
    console.error('usage: testingAgent.ts --ticket <id> [--base <ref>] --criteria "<text>" [--criteria ...]');
    process.exit(2);
  }
  try {
    const repoRoot = gitRoot(process.cwd());
    const report = await runTestingAgent({ ticket: values.ticket, baseRef: values.base!, criteria: values.criteria, repoRoot });
    const outFile = path.join(repoRoot, '.adlc', values.ticket, 'test-report.json');
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
    console.log(`\n${report.status.toUpperCase()}: ${report.summary}\nReport: ${outFile}`);
    process.exit(report.status === 'pass' ? 0 : 1);
  } catch (err) {
    console.error(`testing agent failed: ${err instanceof Error ? err.message : err}`);
    process.exit(2);
  }
}
