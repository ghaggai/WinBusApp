/** Logic tests run in plain Node against a real SQLite engine (node:sqlite). */
module.exports = {
  testEnvironment: 'node',
  testMatch: ['<rootDir>/tests/**/*.test.ts'],
  transform: { '^.+\\.[tj]sx?$': 'babel-jest' },
  setupFiles: ['<rootDir>/tests/helpers/silenceSqliteWarning.js'],
};
