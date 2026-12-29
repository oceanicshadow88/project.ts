// Run with `yarn --cwd workflow test` from the repository root.
module.exports = {
  rootDir: __dirname,
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/**/*.test.js'],
  // The test is plain JavaScript and compiles orchestrator.ts itself
  transform: {},
};
