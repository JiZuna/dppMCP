import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";
import { DppError } from "./errors.js";
import { Secret } from "./secret.js";

/**
 * Domény, na které server smí posílat dotazy. Napevno v kódu, konfigurace je nerozšíří.
 * Ověřeno ve fázi A (30. 11. 2026): Golemio produkce a test, data.pid.cz (GTFS, zastávky), pid.cz (RSS).
 */
export const POVOLENE_DOMENY: ReadonlySet<string> = new Set(["api.golemio.cz", "rabin.golemio.cz", "data.pid.cz", "pid.cz"]);

/** Host Golemia pro každé prostředí. V režimu test nejde použít produkční host a naopak. */
const GOLEMIO_HOST = { production: "api.golemio.cz", test: "rabin.golemio.cz" } as const;
const PID_HOSTY: ReadonlySet<string> = new Set(["pid.cz", "data.pid.cz"]);

export type Prostredi = keyof typeof GOLEMIO_HOST;

const HttpsUrl = z.string().url();

/** Netajná konfigurace ze souboru config/dpp.json. Tajemství (klíče) jsou jen v proměnných prostředí. */
const SouborSchema = z
  .object({
    golemio: z.object({ production: HttpsUrl, test: HttpsUrl }).strict(),
    pid: z.object({ rss_mimoradnosti: HttpsUrl, rss_vyluky: HttpsUrl, stops_json: HttpsUrl, gtfs_zip: HttpsUrl }).strict(),
    http: z
      .object({
        timeout_ms: z.number().int().min(1000).max(60000),
        max_response_bytes: z.number().int().min(10000).max(20_000_000),
        max_stops_bytes: z.number().int().min(1_000_000).max(100_000_000),
        max_gtfs_bytes: z.number().int().min(10_000_000).max(500_000_000),
        gtfs_timeout_ms: z.number().int().min(10_000).max(900_000),
        rate_limit_requests: z.number().int().min(1).max(20),
        rate_limit_window_s: z.number().int().min(1).max(60),
      })
      .strict(),
    cache_s: z
      .object({
        departures: z.number().int().min(5).max(600),
        vehicles: z.number().int().min(5).max(600),
        disruptions: z.number().int().min(10).max(3600),
        trip_updates: z.number().int().min(10).max(600),
        stops: z.number().int().min(3600).max(7 * 86400),
      })
      .strict(),
    text: z.object({ max_text: z.number().int().min(50).max(500), max_title: z.number().int().min(20).max(200) }).strict(),
    gtfs: z
      .object({
        kontrola_h: z.number().min(1).max(168),
        pesky_okruh_m: z.number().int().min(0).max(1500),
        pesky_uzel_m: z.number().int().min(0).max(2000),
        rychlost_chuze_kmh: z.number().min(2).max(7),
        oklika: z.number().min(1).max(2),
        min_pesky_s: z.number().int().min(0).max(900),
        min_prestup_s: z.number().int().min(0).max(900),
        prirazka_pesky_s: z.number().int().min(0).max(900),
        pripravit_pri_startu: z.boolean(),
      })
      .strict(),
    data_dir: z.string().min(1).nullable(),
  })
  .strict();

export type SouborKonfigurace = z.infer<typeof SouborSchema>;

export interface Config {
  prostredi: Prostredi;
  golemioBaseUrl: string;
  /** Klíč pro zvolené prostředí: production = GOLEMIO_API_KEY, test = GOLEMIO_API_KEY_TEST. Druhý se nikdy nepoužije. */
  golemioKey: Secret | undefined;
  pid: SouborKonfigurace["pid"];
  http: SouborKonfigurace["http"];
  cacheS: SouborKonfigurace["cache_s"];
  text: SouborKonfigurace["text"];
  gtfs: SouborKonfigurace["gtfs"];
  dataDir: string;
}

/** Kořen balíčku: src/ i dist/ jsou o úroveň níž. */
export const KOREN_BALICKU = resolve(__dirname, "..");

function overUrl(url: string, popis: string, hosty: ReadonlySet<string>): string {
  const u = new URL(url);
  if (u.protocol !== "https:") throw new DppError("konfigurace", `${popis}: povolené je jen https.`);
  if (!hosty.has(u.hostname) || !POVOLENE_DOMENY.has(u.hostname)) {
    throw new DppError("konfigurace", `${popis}: host ${u.hostname} není povolený.`);
  }
  if (u.username || u.password || u.search || u.hash) throw new DppError("konfigurace", `${popis}: adresa nesmí obsahovat přihlášení ani parametry.`);
  return u.toString().replace(/\/$/, "");
}

export function vychoziDataDir(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  if (platform === "win32") return join(env.LOCALAPPDATA ?? join(homedir(), "AppData", "Local"), "dppMCP");
  if (platform === "darwin") return join(homedir(), "Library", "Caches", "dppMCP");
  return join(env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "dppMCP");
}

function nactiKlic(hodnota: string | undefined): Secret | undefined {
  const v = hodnota?.trim();
  return v ? new Secret(v) : undefined;
}

/**
 * Proměnné prostředí:
 * - DPP_ENV: "production" (výchozí) | "test". npm run dev a testy nastavují test.
 * - GOLEMIO_API_KEY (production), GOLEMIO_API_KEY_TEST (test).
 * - DPP_CONFIG: cesta ke konfiguraci (výchozí config/dpp.json v balíčku).
 * - DPP_DATA_DIR: složka pro stažená data (přebije data_dir z konfigurace).
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const prostrediRaw = (env.DPP_ENV ?? "production").trim();
  if (prostrediRaw !== "production" && prostrediRaw !== "test") {
    throw new DppError("konfigurace", 'DPP_ENV musí být "production" nebo "test".');
  }
  const prostredi: Prostredi = prostrediRaw;

  const cesta = env.DPP_CONFIG?.trim() || join(KOREN_BALICKU, "config", "dpp.json");
  let surovy: unknown;
  try {
    surovy = JSON.parse(readFileSync(cesta, "utf8"));
  } catch {
    throw new DppError("konfigurace", "Konfiguraci nejde načíst (DPP_CONFIG nebo config/dpp.json).");
  }
  const parsed = SouborSchema.safeParse(surovy);
  if (!parsed.success) {
    const pole = parsed.error.issues.map((i) => i.path.join(".") || "(kořen)").join(", ");
    throw new DppError("konfigurace", `Neplatná konfigurace: ${pole}.`);
  }
  const s = parsed.data;

  const golemioBaseUrl = overUrl(s.golemio[prostredi], `golemio.${prostredi}`, new Set([GOLEMIO_HOST[prostredi]]));
  // Druhé prostředí se ověří také, aby chyba v konfiguraci nečekala na přepnutí.
  const druhe: Prostredi = prostredi === "test" ? "production" : "test";
  overUrl(s.golemio[druhe], `golemio.${druhe}`, new Set([GOLEMIO_HOST[druhe]]));
  const pid = {
    rss_mimoradnosti: overUrl(s.pid.rss_mimoradnosti, "pid.rss_mimoradnosti", PID_HOSTY) + "/",
    rss_vyluky: overUrl(s.pid.rss_vyluky, "pid.rss_vyluky", PID_HOSTY) + "/",
    stops_json: overUrl(s.pid.stops_json, "pid.stops_json", PID_HOSTY),
    gtfs_zip: overUrl(s.pid.gtfs_zip, "pid.gtfs_zip", PID_HOSTY),
  };

  return {
    prostredi,
    golemioBaseUrl,
    golemioKey: nactiKlic(prostredi === "test" ? env.GOLEMIO_API_KEY_TEST : env.GOLEMIO_API_KEY),
    pid,
    http: s.http,
    cacheS: s.cache_s,
    text: s.text,
    gtfs: s.gtfs,
    dataDir: env.DPP_DATA_DIR?.trim() || s.data_dir || vychoziDataDir(env),
  };
}
