#!/usr/bin/env node
// Testing agent: independently tests the code the coding agent wrote for a ticket.
//
// Input:  a handoff.json from the coding agent (format: examples/handoff.example.json): the
//         planning agent's plan plus the commits to test (baseSha..headSha).
// Output: new test files committed on top of headSha (branch adlc/tests/<ticket>), and a report
//         (.adlc/<ticket>/test-report.{md,json}) with an acceptance-criteria coverage matrix,
//         the code bugs found, and whether the tests really detect the change.
//
// Pipeline (code decides the order; Claude does the judgement calls):
//   1. validate the handoff; make a private git worktree at headSha
//   2. baseline: run the existing backend suite, so old failures are not blamed on this change
//   3. test-planner subagent: acceptance criteria + diff -> test cases
//   4. one writer subagent per area (backend Jest / frontend Cypress), in parallel
//   5. audit: only test files changed, nothing skipped or focused
//   6. run the new tests; triage subagent classifies failures; test bugs go back to the writer
//      (up to ADLC_FIX_ROUNDS times); code bugs are reported, not fixed
//   7. revert check: reset the source files to baseSha and confirm the passing tests now fail
//   8. write the report, commit the tests, remove the worktree
//
// Usage:
//   node tools/adlc/testing-agent.mjs --handoff path/to/handoff.json [options]
//     --out <dir>        report folder (default: <repo>/.adlc/<ticket>)
//     --dry-run          validate and show what would be tested; no API calls, no test runs
//     --skip-baseline    do not run the existing backend suite first
//     --no-commit        leave the new tests uncommitted (use with --keep-worktree to inspect)
//     --keep-worktree    do not delete the worktree at the end
//
// Env: ANTHROPIC_API_KEY (or an `ant auth login` profile), optional ADLC_MODEL (default
// claude-opus-5-5), ADLC_EFFORT (high), ADLC_FIX_ROUNDS (2), ADLC_RUNS_PER_WRITER (6),
// ADLC_WORK_DIR (worktree parent, default OS temp dir).
//
// Exit codes: 0 every acceptance criterion passes (or is explained as untestable)
//             1 code bugs found, or criteria not covered / failing
//             2 the agent itself failed (bad handoff, API error, broken environment)

import Anthropic from '@anthropic-ai/sdk';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MODEL, runSubagent, usageTotals } from './lib/agentLoop.mjs';
import {
  assertCommit,
  changedFiles,
  commitTests,
  createWorktree,
  diffStat,
  diffText,
  dirtyPaths,
  prepareDependencies,
  removeWorktree,
  repoRootFrom,
  restoreSources,
  revertSources,
} from './lib/git.mjs';
import { findDisabledTests, isSpec, isTestPath, parseHandoff } from './lib/policy.mjs';
import { buildReport, caseStatuses, criterionStatuses } from './lib/report.mjs';
import { cypressAvailable, runArea, runJest } from './lib/runners.mjs';
import {
  fixPrompt,
  plannerPrompt,
  plannerSystem,
  plannerTool,
  triagePrompt,
  triageSystem,
  triageTool,
  validateTestPlan,
  validateTriage,
  validateWriterResult,
  wrap,
  writerPrompt,
  writerSystem,
  writerTool,
} from './lib/subagents.mjs';
import { createAreaState, createToolbox } from './lib/tools.mjs';

const FIX_ROUNDS = Number(process.env.ADLC_FIX_ROUNDS ?? 2);
const RUNS_PER_WRITER = Number(process.env.ADLC_RUNS_PER_WRITER ?? 6);
// Diffs larger than this are not put in the prompt; the subagents get the --stat summary and
// read the files they need with read_file instead. Nothing is silently cut.
const MAX_DIFF_CHARS = 300_000;

const log = (msg) => console.log(msg);

async function main() {
  const { values: args } = parseArgs({
    options: {
      handoff: { type: 'string' },
      out: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      'skip-baseline': { type: 'boolean', default: false },
      'no-commit': { type: 'boolean', default: false },
      'keep-worktree': { type: 'boolean', default: false },
    },
  });
  if (!args.handoff) throw new UsageError('--handoff <file> is required');

  // 1. Handoff -------------------------------------------------------------------------------
  const { errors, handoff } = parseHandoff(JSON.parse(fs.readFileSync(args.handoff, 'utf8')));
  if (errors.length) throw new UsageError(`invalid handoff:\n- ${errors.join('\n- ')}`);
  const { plan } = handoff;
  const repoRoot = repoRootFrom(process.cwd());
  handoff.baseSha = assertCommit(repoRoot, handoff.baseSha);
  handoff.headSha = assertCommit(repoRoot, handoff.headSha);
  const outDir = path.resolve(args.out ?? path.join(repoRoot, '.adlc', plan.ticket));
  log(`Testing ${plan.ticket} (${handoff.branch} @ ${handoff.headSha.slice(0, 10)}), scope: ${plan.scope.join(', ')}`);

  const worktree = createWorktree(repoRoot, handoff.headSha, plan.ticket);
  log(`Worktree: ${worktree}`);
  try {
    return await testInWorktree({ args, handoff, plan, repoRoot, worktree, outDir });
  } finally {
    if (args['keep-worktree']) log(`Kept worktree: ${worktree}`);
    else removeWorktree(repoRoot, worktree);
  }
}

async function testInWorktree({ args, handoff, plan, repoRoot, worktree, outDir }) {
  prepareDependencies(repoRoot, worktree, log);

  // The change under test: source files only. Test files the coding agent wrote itself are left
  // out on purpose, so the planner designs its own tests instead of copying theirs.
  const changes = changedFiles(worktree, handoff.baseSha, handoff.headSha);
  const sourceChanges = changes.filter((c) => !isTestPath(c.path) && !(c.oldPath && isTestPath(c.oldPath)));
  const sourcePaths = [...new Set(sourceChanges.flatMap((c) => (c.oldPath ? [c.oldPath, c.path] : [c.path])))];
  if (!sourceChanges.length) log('Warning: the change has no source files outside the test folders.');
  const diff = diffText(worktree, handoff.baseSha, handoff.headSha, sourcePaths);
  const diffBlock =
    diff.length <= MAX_DIFF_CHARS
      ? wrap('diff', diff || '(no source changes)')
      : `The diff is ${diff.length} characters, too large to include. Summary below; read the changed files with read_file.\n${wrap(
          'diff-stat',
          diffStat(worktree, handoff.baseSha, handoff.headSha, sourcePaths),
        )}`;
  const changedList = changes.map((c) => `${c.status}\t${c.oldPath ? `${c.oldPath} -> ` : ''}${c.path}`).join('\n');

  if (args['dry-run']) {
    log(`\nChanged files:\n${changedList || '(none)'}`);
    log(`\nAcceptance criteria:\n${plan.acceptanceCriteria.map((a) => `  ${a.id}: ${a.text}`).join('\n')}`);
    log(`\nDiff for the subagents: ${diff.length} characters${diff.length > MAX_DIFF_CHARS ? ' (too large: stat only)' : ''}`);
    log('Dry run: no API calls or test runs.');
    return 0;
  }

  // Areas that cannot run are reported as blocked instead of producing untested test files.
  const blocked = {};
  if (plan.scope.includes('frontend')) {
    const cypress = await cypressAvailable(worktree);
    if (!cypress.ok) blocked.frontend = 'the Cypress binary is not installed or failed `cypress verify` on this machine';
  }

  // 2. Baseline ------------------------------------------------------------------------------
  let baseline = null;
  if (plan.scope.includes('backend') && !args['skip-baseline']) {
    log('Baseline: running the existing backend suite ...');
    const run = await runJest(worktree, []);
    if (!run.ran) throw new Error(`the existing backend suite could not run, so the environment is broken:\n${run.output}`);
    baseline = [
      ...run.tests.filter((t) => t.status === 'failed').map((t) => ({ file: t.file, name: t.name })),
      ...run.suiteErrors.map((s) => ({ file: s.file, name: '(suite failed to run)' })),
    ];
    log(`Baseline: ${run.tests.length} tests, ${baseline.length} already failing.`);
  }

  const client = new Anthropic();

  // 3. Plan the tests ------------------------------------------------------------------------
  log('test-planner: designing test cases ...');
  const testPlan = await runSubagent({
    client,
    name: 'test-planner',
    system: plannerSystem,
    prompt: plannerPrompt({ plan, diffBlock, changedList }),
    toolbox: createToolbox({ root: worktree, areaState: null, finalTool: plannerTool, log }),
    finalTool: plannerTool.name,
    validate: (input) => validateTestPlan(input, { plan, worktree }),
    log,
  });
  log(`test-planner: ${testPlan.cases.length} case(s), ${testPlan.untestable.length} untestable criterion/criteria.`);

  // 4. Write the tests, one writer per area, in parallel -------------------------------------
  const areas = plan.scope.filter((a) => !blocked[a] && testPlan.cases.some((c) => c.area === a));
  const states = Object.fromEntries(areas.map((a) => [a, createAreaState(a, RUNS_PER_WRITER)]));
  const writers = {};
  const runWriter = (area, prompt) => {
    const cases = testPlan.cases.filter((c) => c.area === area);
    return runSubagent({
      client,
      name: `${area}-writer`,
      system: writerSystem(area),
      prompt,
      toolbox: createToolbox({ root: worktree, areaState: states[area], finalTool: writerTool, log }),
      finalTool: writerTool.name,
      validate: (input) => validateWriterResult(input, { cases, areaState: states[area], worktree }),
      maxTurns: 60,
      log,
    });
  };
  log(`Writers: ${areas.join(', ') || '(none)'} ...`);
  await Promise.all(
    areas.map(async (area) => {
      const cases = testPlan.cases.filter((c) => c.area === area);
      writers[area] = await runWriter(area, writerPrompt({ plan, area, cases, diffBlock }));
    }),
  );

  // 5-6. Audit, run, triage, fix -------------------------------------------------------------
  let finalRuns = {};
  let verdicts = [];
  for (let round = 0; ; round += 1) {
    auditWorktree(worktree);
    finalRuns = await runNewTests(worktree, areas, states);
    const failures = collectFailures(finalRuns);
    verdicts = [];
    if (!failures.length) {
      log('All new tests pass.');
      break;
    }
    log(`${failures.length} failure(s); triaging ...`);
    const triage = await runSubagent({
      client,
      name: 'failure-triager',
      system: triageSystem,
      prompt: triagePrompt({ plan, failures, diffBlock }),
      toolbox: createToolbox({ root: worktree, areaState: null, finalTool: triageTool, log }),
      finalTool: triageTool.name,
      validate: (input) => validateTriage(input, { failures }),
      log,
    });
    verdicts = triage.verdicts.map((v) => ({ ...failures.find((f) => f.failureId === v.failureId), ...v }));
    const counts = ['code_bug', 'test_bug', 'environment'].map((k) => `${verdicts.filter((v) => v.classification === k).length} ${k}`);
    log(`Triage: ${counts.join(', ')}.`);

    const testBugs = verdicts.filter((v) => v.classification === 'test_bug');
    if (!testBugs.length || round >= FIX_ROUNDS) break;
    // Test bugs go back to the writer that owns them, in a fresh conversation (same file
    // permissions and remaining run budget). Code bugs are never "fixed" by editing tests.
    await Promise.all(
      [...new Set(testBugs.map((v) => v.area))].map(async (area) => {
        const items = testBugs
          .filter((v) => v.area === area)
          .map(({ file, title, failure, explanation, fixHint }) => ({ file, test: title, failure, explanation, fixHint }));
        log(`${area}-writer: fixing ${items.length} test(s), round ${round + 1} ...`);
        writers[area] = await runWriter(area, fixPrompt({ area, items }));
      }),
    );
  }

  // 7. Revert check --------------------------------------------------------------------------
  const revertCheck = sourceChanges.length ? await runRevertCheck(worktree, handoff, sourceChanges, areas, finalRuns) : null;

  // 8. Report and commit ---------------------------------------------------------------------
  const cases = caseStatuses({ testPlan, writers, finalRuns, verdicts, blocked });
  const criteria = criterionStatuses({ plan, testPlan, cases });
  const codeBugs = verdicts
    .filter((v) => v.classification === 'code_bug')
    .map((v) => ({
      ...v,
      acceptanceCriteria: [...new Set(cases.filter((c) => c.tests.some((t) => t.file === v.file)).flatMap((c) => c.acceptanceCriteria))],
    }));
  const unresolved = verdicts.filter((v) => v.classification !== 'code_bug');

  const files = [...new Set(areas.flatMap((a) => [...states[a].written]))];
  let testsCommit = null;
  const testsBranch = `adlc/tests/${plan.ticket}`;
  if (files.length && !args['no-commit']) {
    testsCommit = commitTests(worktree, files, `${plan.ticket}: Add tests for ${plan.summary}`, testsBranch);
    log(`Committed ${files.length} test file(s) as ${testsCommit.slice(0, 10)} on ${testsBranch}.`);
  }

  const { json, markdown, ok } = buildReport({
    plan,
    handoff,
    testPlan,
    cases,
    criteria,
    codeBugs,
    unresolved,
    revertCheck,
    baseline,
    blocked,
    usage: usageTotals,
    model: MODEL,
    testsCommit,
    testsBranch: testsCommit ? testsBranch : null,
  });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'test-report.json'), JSON.stringify(json, null, 2));
  fs.writeFileSync(path.join(outDir, 'test-report.md'), markdown);
  // The test plan is kept too: the coding agent can use it to understand a failing test.
  fs.writeFileSync(path.join(outDir, 'test-plan.json'), JSON.stringify(testPlan, null, 2));
  log(`\n${markdown}\n\nReport: ${path.join(outDir, 'test-report.md')}`);
  return ok ? 0 : 1;
}

// Proves the run changed nothing but test files, and that no test was skipped or focused.
// Runs after every writing round; the tools already prevent both, this is the backstop.
function auditWorktree(worktree) {
  const dirty = dirtyPaths(worktree);
  const outside = dirty.filter((p) => !isTestPath(p));
  if (outside.length) throw new Error(`the run changed files outside the test folders: ${outside.join(', ')}`);
  for (const rel of dirty) {
    const abs = path.join(worktree, rel);
    if (!fs.existsSync(abs)) continue;
    const disabled = findDisabledTests(fs.readFileSync(abs, 'utf8'));
    if (disabled.length) throw new Error(`${rel} skips or focuses tests (line ${disabled[0].line})`);
  }
}

// Runs every spec the writers created, per area. A run that did not start (environment
// problem) is retried once before it is reported.
async function runNewTests(worktree, areas, states) {
  const runs = {};
  for (const area of areas) {
    const specs = [...states[area].created].filter((f) => isSpec(area, f));
    if (!specs.length) continue;
    log(`Running ${specs.length} new ${area} spec(s) ...`);
    let run = await runArea(area, worktree, specs);
    if (!run.ran) {
      log(`  ${area} run did not complete; retrying once ...`);
      run = await runArea(area, worktree, specs);
    }
    runs[area] = run;
  }
  return runs;
}

// One entry per failing test (or per spec that failed to load), with an id the triager answers to.
function collectFailures(runs) {
  const failures = [];
  for (const [area, run] of Object.entries(runs)) {
    for (const t of run.tests.filter((x) => x.status === 'failed')) {
      failures.push({ area, file: t.file, title: t.title, name: t.name, suite: false, failure: t.failure });
    }
    for (const s of run.suiteErrors) {
      failures.push({ area, file: s.file, title: '(suite failed to run)', name: s.file, suite: true, failure: s.message });
    }
    if (!run.ran && !run.tests.length && !run.suiteErrors.length) {
      failures.push({ area, file: '(run)', title: '(test run did not start)', name: area, suite: true, failure: run.output });
    }
  }
  return failures.map((f, i) => ({ failureId: `F${i + 1}`, ...f }));
}

// Puts the change's source files back to baseSha, runs the tests that passed, and records which
// of them now fail. A test that still passes without the change does not prove the change.
async function runRevertCheck(worktree, handoff, sourceChanges, areas, finalRuns) {
  const passing = Object.entries(finalRuns).flatMap(([area, run]) =>
    run.tests.filter((t) => t.status === 'passed').map((t) => ({ ...t, area })),
  );
  if (!passing.length) return [];
  log('Revert check: resetting source files to the base commit ...');
  revertSources(worktree, handoff.baseSha, sourceChanges);
  const results = [];
  try {
    for (const area of areas) {
      const mine = passing.filter((t) => t.area === area);
      if (!mine.length) continue;
      const run = await runArea(area, worktree, [...new Set(mine.map((t) => t.file))]);
      for (const t of mine) {
        const brokeSuite = !run.ran || run.suiteErrors.some((s) => s.file === t.file);
        const row = run.tests.find((r) => r.file === t.file && r.name === t.name);
        const detects = brokeSuite || !row || row.status !== 'passed';
        results.push({ area, file: t.file, title: t.title, result: detects ? 'detects-change' : 'passes-without-change' });
      }
    }
  } finally {
    restoreSources(worktree, handoff.headSha, sourceChanges);
  }
  const weak = results.filter((r) => r.result === 'passes-without-change').length;
  log(`Revert check: ${results.length - weak}/${results.length} passing test(s) fail without the change.`);
  return results;
}

class UsageError extends Error {}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    if (err instanceof UsageError) console.error(`testing-agent: ${err.message}`);
    else if (err instanceof Anthropic.AuthenticationError) console.error('testing-agent: no valid Anthropic credentials (run `ant auth login` or set ANTHROPIC_API_KEY).');
    else if (err instanceof Anthropic.RateLimitError) console.error('testing-agent: rate limited by the Anthropic API; run it again later.');
    else if (err instanceof Anthropic.APIError) console.error(`testing-agent: Anthropic API error ${err.status}: ${err.message}`);
    else console.error(`testing-agent failed: ${err.stack || err.message}`);
    process.exit(2);
  });
