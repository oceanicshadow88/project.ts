// No-op Jest globalTeardown used by the testing agent (see runJest in runners.mjs).
//
// backend/jest.config.ts points globalTeardown at backend/test/testTeardownGlobals.js, which
// calls process.exit(0). Jest runs globalTeardown BEFORE it writes the --json report and sets
// the exit code, so that call (a) loses the report and (b) makes every run exit 0, even when
// tests fail. The agent swaps in this file and passes --forceExit instead, which still ends the
// process if open handles (Mongo, sockets) remain, but only after results are written.
module.exports = async () => {};
