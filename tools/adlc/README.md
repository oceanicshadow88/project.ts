# ADLC agents

Agents for the AI development lifecycle (ticket → plan → code → test → PR → review).
So far this folder contains the **testing agent**. The coding agent will hand off to it.

## Testing agent

The testing agent independently tests the code a coding agent wrote for a ticket. It works
from the planning agent's acceptance criteria and the real git diff. It never sees the coding
agent's notes or reasoning, so the two agents don't share blind spots.

```bash
npm ci --prefix tools/adlc                 # once
ant auth login                             # or export ANTHROPIC_API_KEY=...

# Check a handoff without calling the API
node tools/adlc/testing-agent.mjs --handoff tools/adlc/examples/handoff.example.json --dry-run

# Full run
node tools/adlc/testing-agent.mjs --handoff path/to/handoff.json
```

**Input:** a `handoff.json` like [examples/handoff.example.json](examples/handoff.example.json).
It contains the plan (ticket, summary, scope, acceptance criteria, steps) and the commits to test
(`baseSha`..`headSha`, which must exist in the local repo).

**Output:**
- `.adlc/<ticket>/test-report.md`: a coverage matrix for the acceptance criteria, any code
  bugs found (with the failing test as a repro), and whether the tests detect the change.
  It can go straight into the PR body.
- `.adlc/<ticket>/test-report.json`: the same report, for the coding agent to read.
- The new tests, committed on top of `headSha` on branch `adlc/tests/<ticket>`.
  Add them to the feature branch with `git merge --ff-only adlc/tests/<ticket>`.

**Exit codes:**

| Code | Meaning |
|---|---|
| `0` | Every criterion passes (or the planner explained why it can't be tested automatically) |
| `1` | Code bugs were found, or some criteria are not covered |
| `2` | The agent itself failed |

### How it works

| Step | Who | What |
|---|---|---|
| Worktree | code | Creates a private detached worktree at `headSha` and links `node_modules` (or runs `yarn install` if `yarn.lock` changed) |
| Baseline | code | Runs the existing backend suite, so failures that were already there aren't blamed on the change |
| Plan | `test-planner` subagent (read-only) | Turns the acceptance criteria into test cases and maps every criterion to a case or an "untestable" reason |
| Write | one writer subagent per area, in parallel | Backend: Jest + supertest in `backend/test/__tests__`. Frontend: Cypress component tests. Each writer can run its own new specs |
| Triage | `failure-triager` subagent (read-only) | Labels each failure as `code_bug`, `test_bug` or `environment`. Test bugs go back to the writer (2 rounds by default); code bugs are reported, never "fixed" in the test |
| Revert check | code | Resets the source files to `baseSha` and checks that the passing tests now fail |
| Report + commit | code | Writes the report and commits the test files |

### Limits enforced in code, not just in prompts

- **Writing:** a writer can only write inside its own area's test folders
  (`lib/policy.mjs` → `AREAS`). It can't edit existing spec files, only add new ones and
  extend builders and fixtures.
- **Skipping:** `.only`, `.skip`, `.todo`, `xit` and similar are refused when a file is written,
  and checked again before the run is accepted.
- **Reading:** subagents can't read `.env` files, `node_modules` or build output, or follow a
  path outside the worktree.
- **No shell:** subagents get no shell. Their only tools are list, read, search, write test file
  and run own tests.
- **Test environment:** tests run with credentials removed from the environment and with the
  same dummy JWT secrets CI uses.

### Settings (environment variables)

| Variable | Default | Purpose |
|---|---|---|
| `ADLC_MODEL` | `claude-opus-5-5` | Model for all subagents |
| `ADLC_EFFORT` | `high` | Effort level |
| `ADLC_FIX_ROUNDS` | `2` | Rounds of writer fixes after triage |
| `ADLC_RUNS_PER_WRITER` | `6` | How many test runs a writer may start |
| `ADLC_WORK_DIR` | OS temp dir | Where worktrees are created |
| `ADLC_JEST_TIMEOUT_MS` / `ADLC_CYPRESS_TIMEOUT_MS` | 15 min / 10 min | Per-run timeouts |
| `ADLC_JEST_TEST_TIMEOUT_MS` | 60 s | Jest per-test and per-hook timeout (the setup's `beforeAll` needs more than 5 s on slow disks) |
| `MONGOMS_VERSION` | 6.0.19 | MongoDB used by the in-memory test database (see below) |

### How backend Jest is run, and why

The agent runs the project's Jest setup with three deliberate differences:

- **`--globalTeardown` is replaced with a no-op, and `--forceExit` is used.**
  `backend/test/testTeardownGlobals.js` calls `process.exit(0)`, and Jest runs global teardown
  *before* it writes results and sets the exit code. With the project's own teardown, the JSON
  report is never written and every run exits 0, even when tests fail.
- **MongoDB 6.0.19 instead of the 5.0 default.** The backend's mongodb-memory-server 8.x
  defaults to MongoDB 5.0, which needs libssl1.1 (missing on current Ubuntu). It also always
  uses the `ephemeralForTest` storage engine, which MongoDB 7 removed. So neither the default
  nor the 7.0.14 in `.circleci/config.yml` can start. MongoDB 6.0 can.
- **`--testTimeout=60000`.** The shared `beforeAll` starts two in-memory MongoDB servers and the
  app, which takes longer than Jest's 5-second default on slow disks.

Frontend tests need the Cypress binary. CI skips installing it, so in CI the frontend area is
reported as blocked rather than tested.

### Self-tests

```bash
npm --prefix tools/adlc run selftest       # policy, handoff, report logic; no API or DB needed
```
