import type { Config } from "./config.js";
import { POVOLENE_DOMENY } from "./config.js";
import { TtlCache } from "./http/cache.js";
import { HttpClient } from "./http/fetcher.js";
import { RateLimiter } from "./http/rateLimiter.js";
import { GolemioClient } from "./sources/golemio.js";
import { SluzbaJizdnihoRadu } from "./raptor/service.js";
import { StopsRegistry } from "./sources/stopsRegistry.js";

/** Vše, co nástroje potřebují. Testy si kontext skládají samy (lokální server místo internetu). */
export interface Kontext {
  http: HttpClient;
  golemio: GolemioClient;
  zastavky: StopsRegistry;
  jizdniRad: SluzbaJizdnihoRadu;
  cache: TtlCache;
  pid: Config["pid"];
  cacheS: Config["cacheS"];
  text: Config["text"];
  now: () => Date;
}

export function vytvoritKontext(cfg: Config): Kontext {
  const golemioHost = new URL(cfg.golemioBaseUrl).hostname;
  const omezovac = new RateLimiter(cfg.http.rate_limit_requests, cfg.http.rate_limit_window_s * 1000);
  const http = new HttpClient({
    povoleneDomeny: POVOLENE_DOMENY,
    timeoutMs: cfg.http.timeout_ms,
    maxBytes: cfg.http.max_response_bytes,
    omezovac: (host) => (host === golemioHost ? omezovac : undefined),
  });
  return {
    http,
    golemio: new GolemioClient(http, cfg.golemioBaseUrl, cfg.golemioKey),
    zastavky: new StopsRegistry(http, cfg.pid.stops_json, cfg.dataDir, cfg.cacheS.stops * 1000, cfg.http.max_stops_bytes),
    jizdniRad: new SluzbaJizdnihoRadu(http, {
      url: cfg.pid.gtfs_zip,
      dataDir: cfg.dataDir,
      kontrolaMs: cfg.gtfs.kontrola_h * 3600_000,
      maxBytes: cfg.http.max_gtfs_bytes,
      timeoutMs: cfg.http.gtfs_timeout_ms,
      pesky: {
        okruhM: cfg.gtfs.pesky_okruh_m,
        okruhUzelM: cfg.gtfs.pesky_uzel_m,
        rychlostKmh: cfg.gtfs.rychlost_chuze_kmh,
        oklika: cfg.gtfs.oklika,
        minPeskyS: cfg.gtfs.min_pesky_s,
        minZmenaS: cfg.gtfs.min_prestup_s,
        prirazkaS: cfg.gtfs.prirazka_pesky_s,
      },
    }),
    cache: new TtlCache(),
    pid: cfg.pid,
    cacheS: cfg.cacheS,
    text: cfg.text,
    now: () => new Date(),
  };
}
