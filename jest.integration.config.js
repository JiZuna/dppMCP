/**
 * Integrační testy proti TESTOVACÍMU prostředí Golemia (https://rabin.golemio.cz).
 * Produkce se tu nikdy nevolá: setupEnv vynutí DPP_ENV=test a konfigurace v režimu test produkční host odmítne.
 * Klíč GOLEMIO_API_KEY_TEST z .env; bez něj se testy odjezdů a poloh přeskočí.
 * @type {import('jest').Config}
 */
module.exports = {
  testEnvironment: "node",
  transform: { "^.+\\.ts$": ["ts-jest", { tsconfig: "tsconfig.json" }] },
  roots: ["<rootDir>/tests/integration"],
  testMatch: ["**/*.test.ts"],
  // zdrojáky importují s příponou .js (nodenext), Jest je hledá jako .ts
  moduleNameMapper: { "^(\\.{1,2}/.*)\\.js$": "$1" },
  setupFiles: ["<rootDir>/tests/helpers/setupEnv.ts"],
  testTimeout: 30000,
};
