import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Kontext } from "../../src/context";
import { TtlCache } from "../../src/http/cache";
import { HttpClient } from "../../src/http/fetcher";
import { Secret } from "../../src/secret";
import { GolemioClient } from "../../src/sources/golemio";
import { VYCHOZI_PESKY } from "../../src/raptor/build";
import { SluzbaJizdnihoRadu } from "../../src/raptor/service";
import { StopsRegistry } from "../../src/sources/stopsRegistry";
import { fixture, json, ReplayServer, soubor } from "./replayServer";
import { protobuf } from "./zive";

/** Klíč pro testy. Žádný výstup ani chyba ho nesmí obsahovat. */
export const TESTOVACI_KLIC = "TAJNY-KLIC-3f9a7c1e5b";

/** Pevný čas testů: nahrané ukázky jsou z 30. 11. 2026 večer. Mimořádnost linky 304 platí 20:53–22:30. */
export const TED = new Date("2026-11-30T21:00:00+01:00");

export interface TestKontext {
  ctx: Kontext;
  server: ReplayServer;
  dataDir: string;
}

/** Standardní trasy lokálního serveru: Golemio pod /golemio, PID pod /pid. */
export function vychoziTrasy(s: ReplayServer): ReplayServer {
  return s
    .nastavit("/golemio/v2/pid/departureboards", soubor("golemio/departures-radlicka.json", "application/json"))
    .nastavit("/golemio/v2/vehiclepositions", soubor("golemio/vehicles.json", "application/json"))
    .nastavit("/golemio/v1/jis/events/custom-format", soubor("golemio/jis-events.json", "application/json"))
    .nastavit("/golemio/v3/pid/infotexts", soubor("golemio/infotexts.json", "application/json"))
    .nastavit("/golemio/v2/vehiclepositions/gtfsrt/alerts.pb", soubor("golemio/alerts-produkce.pb", "application/octet-stream"))
    .nastavit("/golemio/v2/vehiclepositions/gtfsrt/trip_updates.pb", protobuf([]))
    .nastavit("/pid/stops.json", soubor("pid/stops.json", "application/json", { etag: '"v1"' }))
    .nastavit("/pid/rss-mimoradnosti/", soubor("pid/rss-mimoradnosti.xml", "application/rss+xml"))
    .nastavit("/pid/rss-vyluky/", soubor("pid/rss-vyluky.xml", "application/rss+xml"))
    .nastavit("/pid/PID_GTFS.zip", soubor("gtfs/pid-vyrez.zip", "application/zip", { etag: '"gtfs1"' }));
}

export async function testKontext(volby: { klic?: boolean; now?: Date; maxBytes?: number; timeoutMs?: number } = {}): Promise<TestKontext> {
  const server = vychoziTrasy(new ReplayServer());
  await server.start();
  const dataDir = mkdtempSync(join(tmpdir(), "dppmcp-test-"));
  const http = new HttpClient({
    povoleneDomeny: new Set(["127.0.0.1"]),
    povolitLokalniHttp: true,
    timeoutMs: volby.timeoutMs ?? 3000,
    maxBytes: volby.maxBytes ?? 5_000_000,
  });
  const now = volby.now ?? TED;
  const ctx: Kontext = {
    http,
    golemio: new GolemioClient(http, `${server.base}/golemio`, volby.klic === false ? undefined : new Secret(TESTOVACI_KLIC)),
    zastavky: new StopsRegistry(http, `${server.base}/pid/stops.json`, dataDir, 86400_000, 40_000_000),
    jizdniRad: new SluzbaJizdnihoRadu(http, {
      url: `${server.base}/pid/PID_GTFS.zip`,
      dataDir,
      kontrolaMs: 6 * 3600_000,
      maxBytes: 50_000_000,
      timeoutMs: 10_000,
      pesky: VYCHOZI_PESKY,
      now: () => now.getTime(),
      log: () => undefined,
    }),
    cache: new TtlCache(),
    pid: {
      rss_mimoradnosti: `${server.base}/pid/rss-mimoradnosti/`,
      rss_vyluky: `${server.base}/pid/rss-vyluky/`,
      stops_json: `${server.base}/pid/stops.json`,
      gtfs_zip: `${server.base}/pid/PID_GTFS.zip`,
    },
    cacheS: { departures: 20, vehicles: 10, disruptions: 60, trip_updates: 30, stops: 86400 },
    text: { max_text: 500, max_title: 200 },
    now: () => now,
  };
  return { ctx, server, dataDir };
}

export { fixture, json };
