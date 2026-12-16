export default {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/test/unit/**/*.test.js'],
  extensionsToTreatAsEsm: ['.ts'],
  // Source imports use .js extensions for TypeScript's Node module conventions.
  moduleNameMapper: {
    '^(\\.{1,2}/.*)\\.js$': '$1',
  },
  transform: {
    '^.+\\.[jt]s$': ['babel-jest', {
      babelrc: false,
      configFile: false,
      presets: [
        ['@babel/preset-env', { targets: { node: '22' }, modules: false }],
        '@babel/preset-typescript',
      ],
    }],
  },
};
