// Turns the run's raw results into the test report: per test case, per acceptance criterion,
// and an overall verdict. The coding agent reads report.json; people read report.md (it is also
// meant to be pasted into the pull request body).
//
// All decisions here are deterministic (no model calls), so the same results always give the
// same verdict and exit code.

// Finds the result rows that belong to one written test.
// Backend rows are per test (matched by file + it() title); Cypress rows are per spec file.
function rowsFor(test, rows) {
  return rows.filter(
    (r) => r.file === test.file && (r.title === test.testTitle || r.name === test.file || r.name.endsWith(` ${test.testTitle}`)),
  );
}

// Status of one planned case:
//   passing | failing | not-written | blocked
export function caseStatuses({ testPlan, writers, finalRuns, verdicts, blocked }) {
  return testPlan.cases.map((c) => {
    if (blocked[c.area]) return { ...c, status: 'blocked', reason: blocked[c.area], tests: [] };
    const writer = writers[c.area];
    const skipped = writer?.notWritten.find((n) => n.caseId === c.id);
    if (!writer || skipped) return { ...c, status: 'not-written', reason: skipped?.reason ?? 'writer did not run', tests: [] };

    const run = finalRuns[c.area] ?? { tests: [], suiteErrors: [] };
    const tests = writer.tests
      .filter((t) => t.caseId === c.id)
      .map((t) => {
        const suiteError = run.suiteErrors.find((s) => s.file === t.file);
        const rows = rowsFor(t, run.tests);
        let status = 'not-run';
        if (suiteError || rows.some((r) => r.status === 'failed')) status = 'failed';
        else if (rows.length && rows.every((r) => r.status === 'passed')) status = 'passed';
        const verdict = verdicts.find((v) => v.file === t.file && (v.title === t.testTitle || v.title === t.file || v.suite));
        return { ...t, status, verdict: status === 'failed' ? verdict ?? null : null };
      });
    if (!tests.length) return { ...c, status: 'not-written', reason: 'no test submitted for this case', tests };
    const status = tests.every((t) => t.status === 'passed') ? 'passing' : 'failing';
    return { ...c, status, tests };
  });
}

// Status of one acceptance criterion, from the cases that cover it:
//   passing            every case passes
//   failing-code-bug   a test shows the code does not meet the criterion
//   failing            a test fails for another reason (unresolved test bug, environment)
//   partially-covered  some cases pass, others were not written or were blocked
//   not-covered        no case for it ran
//   untestable         the planner explained why it cannot be tested automatically
export function criterionStatuses({ plan, testPlan, cases }) {
  return plan.acceptanceCriteria.map((ac) => {
    const mine = cases.filter((c) => c.acceptanceCriteria.includes(ac.id));
    const untestable = testPlan.untestable.find((u) => u.acceptanceCriterion === ac.id);
    if (!mine.length) {
      return untestable
        ? { ...ac, status: 'untestable', reason: untestable.reason, cases: [] }
        : { ...ac, status: 'not-covered', cases: [] };
    }
    const ids = mine.map((c) => c.id);
    const failingTests = mine.flatMap((c) => c.tests.filter((t) => t.status === 'failed'));
    let status;
    if (failingTests.some((t) => t.verdict?.classification === 'code_bug')) status = 'failing-code-bug';
    else if (failingTests.length || mine.some((c) => c.status === 'failing')) status = 'failing';
    else if (mine.every((c) => c.status === 'passing')) status = 'passing';
    else if (mine.some((c) => c.status === 'passing')) status = 'partially-covered';
    else status = 'not-covered';
    return { ...ac, status, cases: ids };
  });
}

const ICON = {
  passing: '✅',
  'failing-code-bug': '❌',
  failing: '⚠️',
  'partially-covered': '🟡',
  'not-covered': '⬜',
  untestable: '➖',
};

// Rough cost from token usage, for claude-opus-5-5 list prices ($ per million tokens:
// input 4, output 20, cache read 0.20, cache write 5). Other models: no estimate.
function estimateCost(model, u) {
  if (model !== 'claude-opus-5-5') return null;
  const dollars = (u.input * 4 + u.output * 20 + u.cacheRead * 0.2 + u.cacheWrite * 5) / 1e6;
  return Math.round(dollars * 100) / 100;
}

export function buildReport(data) {
  const { plan, handoff, testPlan, cases, criteria, codeBugs, unresolved, revertCheck, baseline, blocked, usage, model } = data;
  const ok = criteria.every((c) => c.status === 'passing' || c.status === 'untestable');
  const verdict = ok ? 'pass' : codeBugs.length ? 'code-bugs-found' : 'incomplete';

  const json = {
    ticket: plan.ticket,
    verdict,
    branch: handoff.branch,
    baseSha: handoff.baseSha,
    headSha: handoff.headSha,
    testsCommit: data.testsCommit ?? null,
    testsBranch: data.testsBranch ?? null,
    criteria,
    cases,
    codeBugs,
    unresolvedTestProblems: unresolved,
    revertCheck,
    preExistingFailures: baseline,
    blockedAreas: blocked,
    plannerNotes: testPlan.notes,
    usage: { ...usage, model, estimatedUsd: estimateCost(model, usage) },
  };

  const md = [];
  md.push(`# Test report: ${plan.ticket}`, '');
  md.push(`**Verdict: ${verdict}** · ${criteria.filter((c) => c.status === 'passing').length}/${criteria.length} acceptance criteria passing`);
  md.push('', `Tested \`${handoff.headSha.slice(0, 10)}\` (branch \`${handoff.branch}\`) against \`${handoff.baseSha.slice(0, 10)}\`.`);
  if (data.testsCommit) {
    md.push(`New tests are committed as \`${data.testsCommit.slice(0, 10)}\` on \`${data.testsBranch}\` (parent: the tested commit, so \`git merge --ff-only ${data.testsBranch}\` adds them to the feature branch).`);
  }

  md.push('', '## Acceptance criteria', '', '| | Criterion | Status | Cases |', '|---|---|---|---|');
  for (const c of criteria) {
    const detail = c.reason ? ` (${c.reason})` : '';
    md.push(`| ${ICON[c.status] ?? ''} | **${c.id}** ${c.text.replace(/\|/g, '\\|')} | ${c.status}${detail.replace(/\|/g, '\\|')} | ${c.cases.join(', ')} |`);
  }

  if (codeBugs.length) {
    md.push('', '## Code bugs found', '');
    for (const b of codeBugs) {
      md.push(`### ${b.acceptanceCriteria.join(', ')}: ${b.title}`, `\`${b.file}\` › ${b.title}`, '', b.explanation, '');
      if (b.fixHint) md.push(`**What the code does wrong:** ${b.fixHint}`, '');
      md.push('```', b.failure.slice(0, 1500), '```', '');
    }
  }

  if (unresolved.length) {
    md.push('', '## Needs a human', '');
    for (const u of unresolved) md.push(`- \`${u.file}\` › ${u.title}: ${u.classification}: ${u.explanation}`);
  }

  md.push('', '## Test cases', '', '| Case | Criteria | Area | Test | Status |', '|---|---|---|---|---|');
  for (const c of cases) {
    const where = c.tests.length ? c.tests.map((t) => `\`${t.file}\` › ${t.testTitle} (${t.status})`).join('<br>') : c.reason ?? '';
    md.push(`| ${c.id} | ${c.acceptanceCriteria.join(', ')} | ${c.area} | ${where.replace(/\|/g, '\\|')} | ${c.status} |`);
  }

  if (revertCheck) {
    const weak = revertCheck.filter((r) => r.result === 'passes-without-change');
    md.push('', '## Do the tests detect the change?', '');
    md.push(`Source files were reset to the base commit and the passing tests run again: ${revertCheck.length - weak.length}/${revertCheck.length} failed, as they should.`);
    if (weak.length) {
      md.push('', 'These still pass without the change, so they do not prove it (fine for "existing behaviour is kept" criteria, a gap otherwise):');
      for (const w of weak) md.push(`- \`${w.file}\` › ${w.title}`);
    }
  }

  if (baseline?.length) {
    md.push('', '## Failures that already existed before the new tests', '');
    for (const b of baseline) md.push(`- \`${b.file}\` › ${b.name}`);
  }
  for (const [area, reason] of Object.entries(blocked)) md.push('', `> ${area} tests were not run: ${reason}`);

  const cost = json.usage.estimatedUsd;
  md.push('', `<sub>${usage.requests} model request(s) · ${usage.input + usage.cacheRead + usage.cacheWrite} input / ${usage.output} output tokens${cost !== null ? ` · ~$${cost}` : ''} · ${model}</sub>`);

  return { json, markdown: md.join('\n'), ok };
}
