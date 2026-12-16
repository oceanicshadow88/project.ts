export default {
  preset: 'ts-jest',
  testEnvironment: 'node',
  coverageProvider: 'v8',
  globalTeardown: './test/testTeardownGlobals.js',
  setupFilesAfterEnv: ['./test/setup/jest-setup.js'],
  transform: {
    '^.+\\.(js|ts|tsx)$': [
      'babel-jest',
      {
        // Use this Babel config for backend and shared config files outside backend.
        configFile: require.resolve('./.babelrc'),
      },
    ],
  },
  testMatch: [
    '**/__tests__/**/*.test.[jt]s?(x)',
    '**/?(*.)+(spec|test).[jt]s?(x)',
  ],
};
