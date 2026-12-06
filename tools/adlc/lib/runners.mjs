// Runs the project's real test tools and turns their output into structured results.
//
//  backend  -> Jest (backend/jest.config.ts, in-memory MongoDB), read from Jest's --json report
//  frontend -> Cypress component tests, one `cypress run` per spec so each spec gets its own
//              pass/fail (Cypress has no stable machine-readable report without extra plugins)
//
// Both run as child processes in the agent's worktree with a scrubbed environment: the code
// under test was written by another agent, so it must not see the Anthropic key or other
// tokens in the developer's shell.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const NOOP_TEARDOWN = fileURLToPath(new URL('./jestNoopTeardown.cjs', import.meta.url));
const JEST_TIMEOUT_MS = Number(process.env.ADLC_JEST_TIMEOUT_MS || 15 * 60_000);
const JEST_TEST_TIMEOUT_MS = Number(process.env.ADLC_JEST_TEST_TIMEOUT_MS || 60_000);
const CYPRESS_TIMEOUT_MS = Number(process.env.ADLC_CYPRESS_TIMEOUT_MS || 10 * 60_000);

// Environment for test processes:
// - drop anything that looks like a credential (API keys, tokens, secrets, passwords);
// - add the dummy JWT secrets CI uses for backend_test (.circleci/config.yml), because
//   jest-setup.js only loads backend/.env, which a fresh worktree does not have.
export function testEnv() {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (/^ANTHROPIC_|^ADLC_|API_KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(key)) continue;
    env[key] = value;
  }
  return {
    ...env,
    CI: 'true',
    NODE_ENV: 'test',
    HUSKY: '0',
    ACCESS_SECRET: 'ci-access-secret',
    EMAIL_SECRET: 'ci-email-secret',
    FORGET_SECRET: 'ci-forget-secret',
    // Which MongoDB binary the in-memory test database uses, unless the developer set one:
    // - mongodb-memory-server 8.x (backend devDependency) defaults to MongoDB 5.0, whose Linux
    //   builds need libssl1.1 and fail on current Ubuntu ("libcrypto.so.1.1" missing);
    // - it also always starts mongod with the ephemeralForTest storage engine, which MongoDB 7
    //   removed, so the 7.0.14 that .circleci/config.yml sets cannot start either;
    // - MongoDB 6.0 still has that engine, and has Ubuntu 22.04 builds. Downloaded once, cached.
    ...(env.MONGOMS_VERSION
      ? {}
      : {
          MONGOMS_VERSION: '6.0.19',
          ...(process.platform === 'linux' ? { MONGOMS_ARCHIVE_NAME: 'mongodb-linux-x86_64-ubuntu2204-6.0.19.tgz' } : {}),
        }),
  };
}

// Promise wrapper around spawn. Test runs take minutes; running them asynchronously keeps the
// event loop free, so the backend and frontend writers (which run in parallel) can keep
// streaming from the API while the other one is waiting on Jest or Cypress.
function exec(cmd, args, { cwd, env, timeout }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    // Keep only the last 2 MB of each stream; we only ever show the tail.
    const keep = (buf, chunk) => (buf + chunk).slice(-2_000_000);
    child.stdout.on('data', (c) => { stdout = keep(stdout, c); });
    child.stderr.on('data', (c) => { stderr = keep(stderr, c); });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeout);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: `${stderr}\n${error.message}`, timedOut });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut });
    });
  });
}

const tail = (text, max = 6000) =>
  !text ? '' : text.length <= max ? text : `[... ${text.length - max} earlier characters cut ...]\n${text.slice(-max)}`;

// ---------------------------------------------------------------------------------------------
// Jest
// ---------------------------------------------------------------------------------------------

// files: repo-relative paths such as backend/test/__tests__/label.test.js. Empty = whole suite.
// Returns { ran, tests[], suiteErrors[], output }. `ran: false` means Jest itself did not
// produce a report (crash, timeout, missing binary): an environment problem, not a test result.
export async function runJest(worktree, files = []) {
  const backendDir = path.join(worktree, 'backend');
  const reportFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'adlc-jest-')), 'report.json');
  const args = [
    '--no-install',
    'jest',
    '--ci',
    '--runInBand',
    '--json',
    `--outputFile=${reportFile}`,
    // The project's own globalTeardown calls process.exit(0) before Jest writes the report;
    // see jestNoopTeardown.cjs for why it is replaced and --forceExit used instead.
    `--globalTeardown=${NOOP_TEARDOWN}`,
    '--forceExit',
    // Jest's 5 s default also applies to hooks. jest-setup.js starts two in-memory MongoDB
    // servers and loads the app in beforeAll, which takes longer than 5 s on slow disks (WSL on
    // /mnt/c), so every test would fail before running. Agent runs value a real result over a
    // fast failure.
    `--testTimeout=${JEST_TEST_TIMEOUT_MS}`,
  ];
  if (files.length) args.push('--runTestsByPath', ...files.map((f) => path.posix.relative('backend', f)));

  const proc = await exec('npx', args, { cwd: backendDir, env: testEnv(), timeout: JEST_TIMEOUT_MS });
  const output = tail(`${proc.stdout ?? ''}\n${proc.stderr ?? ''}`);

  const report = fs.existsSync(reportFile) ? JSON.parse(fs.readFileSync(reportFile, 'utf8')) : null;
  fs.rmSync(path.dirname(reportFile), { recursive: true, force: true });
  if (!report) {
    const why = proc.timedOut ? `timed out after ${JEST_TIMEOUT_MS} ms` : `exited with ${proc.status}`;
    return { ran: false, tests: [], suiteErrors: [], output: `Jest produced no report (${why}).\n${output}` };
  }
  return { ran: true, ...parseJestReport(report, worktree), output };
}

// Exported for unit tests. Turns Jest's JSON report into one row per test, with repo-relative
// file paths. A suite that fails before any test runs (syntax error, failing import, a crash in
// beforeAll) has no assertion results, so it is reported separately as a suite error.
export function parseJestReport(report, worktree) {
  const tests = [];
  const suiteErrors = [];
  for (const suite of report.testResults ?? []) {
    const file = path.relative(worktree, suite.name).split(path.sep).join('/');
    const assertions = suite.assertionResults ?? [];
    for (const a of assertions) {
      tests.push({
        file,
        name: a.fullName || [...(a.ancestorTitles ?? []), a.title].join(' '),
        title: a.title,
        status: a.status, // passed | failed | pending | todo | skipped
        failure: tail((a.failureMessages ?? []).join('\n'), 4000),
      });
    }
    if (suite.status === 'failed' && !assertions.some((a) => a.status === 'failed')) {
      suiteErrors.push({ file, message: tail(suite.message || 'suite failed to run', 4000) });
    }
  }
  return { tests, suiteErrors };
}

// ---------------------------------------------------------------------------------------------
// Cypress component tests
// ---------------------------------------------------------------------------------------------

// Cypress needs its binary (CI skips the download with CYPRESS_INSTALL_BINARY=0, so frontend
// testing only works where the binary is cached, e.g. a developer machine). `cypress verify`
// tells us up front instead of failing every spec with the same error.
export async function cypressAvailable(worktree) {
  const proc = await exec('npx', ['--no-install', 'cypress', 'verify'], {
    cwd: path.join(worktree, 'frontend'),
    env: testEnv(),
    timeout: 120_000,
  });
  return { ok: proc.status === 0, output: tail(`${proc.stdout ?? ''}\n${proc.stderr ?? ''}`, 2000) };
}

// Runs each spec on its own. No --record: the project's cy:run script records to Cypress Cloud,
// which an agent run must not do.
export async function runCypress(worktree, specs) {
  const results = [];
  // Sequential on purpose: parallel Cypress runs in one folder fight over the dev server port.
  for (const spec of specs) {
    const proc = await exec(
      'npx',
      ['--no-install', 'cypress', 'run', '--component', '--spec', path.posix.relative('frontend', spec)],
      { cwd: path.join(worktree, 'frontend'), env: testEnv(), timeout: CYPRESS_TIMEOUT_MS },
    );
    const output = tail(`${proc.stdout ?? ''}\n${proc.stderr ?? ''}`);
    // Cypress exits with the number of failed tests; null/large codes mean it never ran.
    const ran = proc.status !== null && !proc.timedOut && !/Cypress failed to start|No spec files were found/i.test(output);
    results.push({
      file: spec,
      name: spec, // per-file granularity: every case in a spec shares its status
      title: spec,
      status: !ran ? 'error' : proc.status === 0 ? 'passed' : 'failed',
      failure: proc.status === 0 ? '' : output,
    });
  }
  const broken = results.filter((r) => r.status === 'error');
  return {
    ran: broken.length === 0,
    tests: results.filter((r) => r.status !== 'error'),
    suiteErrors: broken.map((r) => ({ file: r.file, message: r.failure })),
    output: results.map((r) => `${r.file}: ${r.status}`).join('\n'),
  };
}

// ---------------------------------------------------------------------------------------------
// Shared helpers
// ---------------------------------------------------------------------------------------------

export function runArea(area, worktree, files) {
  return area === 'backend' ? runJest(worktree, files) : runCypress(worktree, files);
}

// Text the subagents read after a run_tests call or in the triage prompt.
export function formatRun(result) {
  if (!result.ran && !result.tests.length) return result.output;
  const lines = [];
  const count = (s) => result.tests.filter((t) => t.status === s).length;
  lines.push(`${count('passed')} passed, ${count('failed')} failed, ${result.suiteErrors.length} suite error(s).`);
  for (const t of result.tests.filter((x) => x.status === 'failed')) {
    lines.push('', `FAILED ${t.file} › ${t.name}`, t.failure);
  }
  for (const s of result.suiteErrors) lines.push('', `SUITE ERROR ${s.file}`, s.message);
  return lines.join('\n');
}
