import { copyFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { KOREN_BALICKU, loadConfig } from "../../src/config";
import type { Kontext } from "../../src/context";
import { TtlCache } from "../../src/http/cache";
import { HttpClient } from "../../src/http/fetcher";
import { RateLimiter } from "../../src/http/rateLimiter";
import { GolemioClient, InfotextyOdpovedSchema, JisOdpovedSchema } from "../../src/sources/golemio";
import { dekodovatAlerts, dekodovatTripUpdates } from "../../src/sources/gtfsrt";
import { VYCHOZI_PESKY } from "../../src/raptor/build";
import { SluzbaJizdnihoRadu } from "../../src/raptor/service";
import { StopsRegistry } from "../../src/sources/stopsRegistry";
import { getDepartures } from "../../src/tools/departures";
import { getDisruptions } from "../../src/tools/disruptions";
import { getTransfers } from "../../src/tools/transfers";
import { getTrip } from "../../src/tools/trip";
import { getVehiclePositions } from "../../src/tools/vehicles";
import { FIXTURES } from "../helpers/replayServer";

/**
 * Integrační testy proti TESTOVACÍMU prostředí Golemia (rabin.golemio.cz).
 * HTTP klient tu povolí jen rabin.golemio.cz: produkce, pid.cz ani data.pid.cz nejsou dosažitelné.
 * Seznam zastávek je předvyplněný na disku z tests/fixtures (data.pid.cz testovací prostředí nemá).
 * Testovací data nejsou pevná (vývojová instance), proto se ověřuje schéma a vlastnosti, ne hodnoty.
 */

const cfg = loadConfig(process.env);
const klic = cfg.golemioKey !== undefined;
const sKlicem = klic ? test : test.skip;
if (!klic) console.warn("GOLEMIO_API_KEY_TEST chybí: testy s klíčem se přeskočí.");

function predvyplnenaData(): string {
  const dir = mkdtempSync(join(tmpdir(), "dppmcp-int-"));
  copyFileSync(join(FIXTURES, "pid", "stops.json"), join(dir, "stops.json"));
  writeFileSync(join(dir, "stops.meta.json"), JSON.stringify({ stazeno: Date.now() }));
  return dir;
}

function kontext(): Kontext {
  const http = new HttpClient({
    povoleneDomeny: new Set(["rabin.golemio.cz"]),
    timeoutMs: 20000,
    maxBytes: cfg.http.max_response_bytes,
    omezovac: (() => {
      const om = new RateLimiter(cfg.http.rate_limit_requests, cfg.http.rate_limit_window_s * 1000);
      return () => om;
    })(),
  });
  const dataDir = predvyplnenaData();
  return {
    http,
    golemio: new GolemioClient(http, cfg.golemioBaseUrl, cfg.golemioKey),
    zastavky: new StopsRegistry(http, cfg.pid.stops_json, dataDir, 86400_000, cfg.http.max_stops_bytes),
    // GTFS testovací prostředí nemá; plan_journey se tu nevolá (data.pid.cz není povolený host).
    jizdniRad: new SluzbaJizdnihoRadu(http, { url: cfg.pid.gtfs_zip, dataDir, kontrolaMs: 3600_000, maxBytes: 1, timeoutMs: 1000, pesky: VYCHOZI_PESKY }),
    cache: new TtlCache(),
    pid: cfg.pid,
    cacheS: cfg.cacheS,
    text: cfg.text,
    now: () => new Date(),
  };
}

test("konfigurace míří na testovací prostředí, ne na produkci", () => {
  expect(cfg.prostredi).toBe("test");
  expect(cfg.golemioBaseUrl).toBe("https://rabin.golemio.cz");
});

test("GTFS-RT alerts (bez klíče) se dekódují", async () => {
  const ctx = kontext();
  const alerty = dekodovatAlerts(await ctx.golemio.alertsPb());
  for (const a of alerty) {
    expect(typeof a.id).toBe("string");
    expect(a.routeIds.every((r) => typeof r === "string")).toBe(true);
  }
});

sKlicem("události JIS projdou schématem", async () => {
  const ctx = kontext();
  const od = new Date();
  const udalosti = await ctx.golemio.jisUdalosti(od, new Date(od.getTime() + 14 * 86400_000));
  expect(JisOdpovedSchema.safeParse(udalosti).success).toBe(true);
});

sKlicem("infotexty projdou schématem", async () => {
  const ctx = kontext();
  expect(InfotextyOdpovedSchema.safeParse(await ctx.golemio.infotexty(true)).success).toBe(true);
});

sKlicem("get_departures: Radlická", async () => {
  const ctx = kontext();
  const out = await getDepartures.spustit(getDepartures.vstup.parse({ stop: "Radlická", limit: 10, minutes_after: 120 }), ctx);
  expect(getDepartures.vystup.safeParse(out).success).toBe(true);
  expect(out.zastavka.nazev).toBe("Radlická");
  for (const o of out.odjezdy) expect(o.odjezd_plan).toMatch(/[+-]\d\d:\d\d$/);
});

sKlicem("get_disruptions: hlavní zdroj z testovacího prostředí", async () => {
  const ctx = kontext();
  for (const kind of ["current", "all"] as const) {
    const out = await getDisruptions.spustit(getDisruptions.vstup.parse({ kind, limit: 50 }), ctx);
    expect(getDisruptions.vystup.safeParse(out).success).toBe(true);
    expect(out.zdroje.jis).toBe("ok");
    for (const m of out.mimoradnosti) expect(Array.from(m.text).length).toBeLessThanOrEqual(500);
  }
});

sKlicem("get_vehicle_positions: linka 9", async () => {
  const ctx = kontext();
  const out = await getVehiclePositions.spustit(getVehiclePositions.vstup.parse({ line: "9", near_stop: "Anděl" }), ctx);
  expect(getVehiclePositions.vystup.safeParse(out).success).toBe(true);
});

test("GTFS-RT trip updates (bez klíče) se dekódují", async () => {
  const ctx = kontext();
  const feed = dekodovatTripUpdates(await ctx.golemio.tripUpdatesPb());
  expect(feed.spoje.length).toBeGreaterThan(0);
  for (const s of feed.spoje.slice(0, 50)) {
    expect(s.tripId).not.toBe("");
    for (const z of s.zastaveni) expect(z.prijezdZpozdeni === null || Number.isInteger(z.prijezdZpozdeni)).toBe(true);
  }
});

sKlicem("get_trip a get_transfers: jedoucí tramvaj 9 (bez jízdního řádu: jen živá data)", async () => {
  const ctx = kontext();
  const polohy = await getVehiclePositions.spustit(getVehiclePositions.vstup.parse({ line: "9", limit: 50 }), ctx);
  const vuz = polohy.vozidla.find((v) => v.sledovano && v.dalsi_zastavka);
  if (!vuz) return console.warn("Linka 9 teď nemá sledovaný vůz: get_trip a get_transfers neověřeny.");
  const trip = await getTrip.spustit(getTrip.vstup.parse({ trip_id: vuz.trip_id, stop: vuz.dalsi_zastavka!.id }), ctx);
  expect(getTrip.vystup.safeParse(trip).success).toBe(true);
  expect(trip.chyby_zdroju.jizdni_rad).not.toBeNull(); // GTFS tu není dosažitelné
  expect(trip.realtime).toBe(true);
  expect(trip.linka).toBe("9");
  const prestupy = await getTransfers.spustit(getTransfers.vstup.parse({ trip_id: vuz.trip_id, stop: vuz.dalsi_zastavka!.id }), ctx);
  expect(getTransfers.vystup.safeParse(prestupy).success).toBe(true);
});

test("server přes stdio: tools/list a volání nástroje", async () => {
  const env: Record<string, string> = {
    DPP_ENV: "test",
    DPP_DATA_DIR: predvyplnenaData(),
    PATH: process.env.PATH ?? "",
    SYSTEMROOT: process.env.SYSTEMROOT ?? "",
  };
  if (process.env.GOLEMIO_API_KEY_TEST) env.GOLEMIO_API_KEY_TEST = process.env.GOLEMIO_API_KEY_TEST;
  const transport = new StdioClientTransport({
    command: process.execPath,
    // --use-system-ca: úložiště certifikátů OS (antivirus může kontrolovat HTTPS), ověřování zůstává zapnuté
    args: ["--use-system-ca", "--import", "tsx", join(KOREN_BALICKU, "src", "server.ts")],
    cwd: KOREN_BALICKU,
    env,
    stderr: "pipe",
  });
  const client = new Client({ name: "int", version: "0" });
  await client.connect(transport);
  try {
    const { tools } = await client.listTools();
    expect(tools).toHaveLength(7);
    const r = await client.callTool({ name: "search_stops", arguments: { query: "poliklinika barrandov" } });
    expect((r.structuredContent as { zastavky: { nazev: string }[] }).zastavky[0]!.nazev).toBe("Poliklinika Barrandov");
    if (klic) {
      const d = await client.callTool({ name: "get_departures", arguments: { stop: "Radlická", limit: 3 } });
      expect(d.isError).toBeFalsy();
    }
  } finally {
    await client.close();
  }
});
