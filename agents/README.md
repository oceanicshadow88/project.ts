# ADLC agents

Agents for the AI development lifecycle (ticket → plan → code → test → review), built on the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/quickstart).

```
agents/
├── codingAgent/          # implements a plan, with frontend and backend subagents
├── testingAgent/
│   └── testingAgent.ts   # writes and runs tests for a ticket, reports against its acceptance criteria
├── test/unit/            # unit tests for both agents (npm test)
└── package.json, package-lock.json
config/claudeAi.ts        # (repo root) CLAUDE_API_KEY from the root .env, shared with the backend
```

## Testing agent

```bash
cp .env.example .env                       # once, at the repo root; then set CLAUDE_API_KEY in it
cd agents
npm install                                # once

npm run test-agent -- --ticket TS-67 --base origin/develop \
  --criteria "GET /api/v2/projects/:id/api-tokens returns the project's tokens, newest first" \
  --criteria "A revoked token can no longer authenticate requests"
```

The agent reads `git diff <base>...HEAD`, writes Jest tests in `backend/test/__tests__/`, runs them,
and reports each criterion as pass, fail or untested, plus any bugs it found. Frontend (Cypress)
testing is turned off for now because those runs were unreliable: criteria that can only be checked
in the UI are reported as untested, so a ticket with any makes the report `fail`. The report is printed and saved to
`.adlc/<ticket>/test-report.json`. The workflow orchestrator can call `runTestingAgent()` instead.

It can only write files under `backend/test/`, and run read-only `git` and the backend test
command; `canUseTool` in `testingAgent.ts` denies everything else.

Exit codes: `0` every criterion passes, `1` failures or bugs found, `2` the agent itself failed.

API key: `CLAUDE_API_KEY`, from the shared `config/claudeAi.ts` at the repo root, which loads the
root `.env` whatever folder the agent is started from. A `CLAUDE_API_KEY` exported in the shell wins
over the file. The agent passes it to the SDK as `ANTHROPIC_API_KEY` (an exported
`ANTHROPIC_API_KEY` is not used), and stops with an error if there is no key. Run the agents with
`tsx` (as `npm run test-agent` does), not plain `node`: the shared config uses `__dirname`, which
plain `node` doesn't provide when an ES module imports it.

Settings: `ADLC_MODEL` (default `claude-opus-5-5`).

The agent runs the backend tests with the terminal's environment, so the backend's in-memory MongoDB
must work there first. mongodb-memory-server 8 downloads MongoDB 5.0.8 built for Ubuntu 20.04, which
needs OpenSSL 1.1; Ubuntu 22.04 and later only have OpenSSL 3. On those, add to `~/.bashrc`:

```bash
export MONGOMS_VERSION=6.0.19
export MONGOMS_ARCHIVE_NAME=mongodb-linux-x86_64-ubuntu2204-6.0.19.tgz
```

