# ADLC agents

Agents for the AI development lifecycle (ticket → plan → code → test → review), built on the
[Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk/quickstart).

```
tools/adlc/
└── agents/
    └── testingAgent.ts   # writes and runs tests for a ticket, reports against its acceptance criteria
```

## Testing agent

```bash
npm install --prefix tools/adlc            # once
export ANTHROPIC_API_KEY=...               # the SDK reads the key from the environment

cd tools/adlc
node agents/testingAgent.ts --ticket TS-67 --base origin/develop \
  --criteria "GET /api/v2/projects/:id/api-tokens returns the project's tokens, newest first" \
  --criteria "A revoked token can no longer authenticate requests"
```

The agent reads `git diff <base>...HEAD`, writes Jest tests in `backend/test/__tests__/` (or Cypress
component tests in `frontend/cypress/` for UI criteria), runs them, and reports each criterion as
pass, fail or untested, plus any bugs it found. The report is printed and saved to
`.adlc/<ticket>/test-report.json`. The workflow orchestrator can call `runTestingAgent()` instead.

It can only write files under `backend/test/` and `frontend/cypress/`, and run read-only `git` and
the project's test commands; `canUseTool` in `testingAgent.ts` denies everything else.

Exit codes: `0` every criterion passes, `1` failures or bugs found, `2` the agent itself failed.

Settings: `ADLC_MODEL` (default `claude-opus-5-5`). The backend tests' in-memory MongoDB is pinned
to `MONGOMS_VERSION=6.0.19` and, on Linux, `MONGOMS_ARCHIVE_NAME=mongodb-linux-x86_64-ubuntu2204-6.0.19.tgz`
(the Ubuntu 22.04 build, which uses OpenSSL 3). Without them, mongodb-memory-server downloads a
build that needs OpenSSL 1.1, which current Ubuntu doesn't have. Set either variable to override.
