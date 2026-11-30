/**
 * Vývojové spuštění (npm run dev): vždy testovací prostředí Golemia, pokud není výslovně zadané jinak.
 * Klíč GOLEMIO_API_KEY_TEST z .env (node --env-file-if-exists).
 */
process.env.DPP_ENV ??= "test";
// eslint-disable-next-line @typescript-eslint/no-require-imports
require("./server").main();
