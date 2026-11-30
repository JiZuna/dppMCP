/**
 * Jednotkové testy: nikdy nesahají na síť mimo 127.0.0.1 a nepotřebují klíč.
 * Data přehrává lokální testovací server (tests/helpers/replayServer.ts) z tests/fixtures.
 * @type {import('jest').Config}
 */
module.exports = {
  testEnvironment: "node",
  transform: { "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.json" }] },
  roots: ["<rootDir>/tests/unit"],
  testMatch: ["**/*.test.ts"],
  // zdrojáky importují s příponou .js (nodenext), Jest je hledá jako .ts
  moduleNameMapper: { "^(\\.{1,2}/.*)\\.js$": "$1" },
  setupFiles: ["<rootDir>/tests/helpers/setupEnv.ts"],
  collectCoverageFrom: ["src/**/*.ts", "!src/dev.ts", "!src/server.ts"],
  coverageReporters: ["text", "html"],
  clearMocks: true,
};
