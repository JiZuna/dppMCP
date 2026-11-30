import { z } from "zod";
import type { Kontext } from "../context.js";
import { casNaPrahu, doPrahy } from "../time.js";
import { IsoCas, LinkaVstup, nastroj, ZastavkaVstup } from "./common.js";
import { normalizovatLinku } from "./departures.js";
import { rozpoznatZastavku } from "./resolve.js";

const ZastavkaRef = z.object({ id: z.string(), nazev: z.string().nullable() }).nullable();

const Vozidlo = z.object({
  vozidlo: z.string().nullable().describe("Evidenční číslo vozidla"),
  linka: z.string(),
  cil: z.string().nullable(),
  trip_id: z.string(),
  lat: z.number(),
  lon: z.number(),
  smer_deg: z.number().nullable(),
  zpozdeni_s: z.number().nullable(),
  posledni_zastavka: ZastavkaRef,
  dalsi_zastavka: ZastavkaRef,
  zruseno: z.boolean(),
  sledovano: z.boolean(),
  aktualizace: IsoCas.nullable(),
  vzdalenost_m: z.number().nullable().describe("Vzdálenost od near_stop vzdušnou čarou"),
});

/** Vzdálenost dvou bodů v metrech (haversine). */
export function vzdalenostM(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(a)));
}

function ref(ctx: Kontext, id: string | null | undefined) {
  return id ? { id, nazev: ctx.zastavky.skupinaPodleGtfs(id)?.nazev ?? null } : null;
}

export const getVehiclePositions = nastroj({
  name: "get_vehicle_positions",
  description:
    "Kde jsou vozidla linky PID: poloha, zpoždění, poslední projetá a další zastávka. " +
    "S near_stop seřadí vozidla podle vzdálenosti od zastávky (vzdušnou čarou).",
  vstup: z
    .object({
      line: LinkaVstup.describe("Linka, např. 130 nebo 21"),
      near_stop: ZastavkaVstup.optional().describe("Zastávka (název nebo GTFS id) pro řazení podle vzdálenosti"),
      limit: z.number().int().min(1).max(50).default(20),
    })
    .strict(),
  vystup: z.object({
    linka: z.string(),
    zastavka: z.object({ nazev: z.string().nullable(), lat: z.number(), lon: z.number() }).nullable(),
    vozidla: z.array(Vozidlo),
    aktualizovano: IsoCas,
  }),
  anotace: { title: "Polohy vozidel linky", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async spustit(args, ctx) {
    // Seznam zastávek jen kvůli názvům; když selže, názvy budou null.
    await ctx.zastavky.pripravit().catch(() => undefined);
    const linka = normalizovatLinku(args.line, ctx.zastavky.nazevLinky.bind(ctx.zastavky));
    let bod: { nazev: string | null; lat: number; lon: number } | null = null;
    if (args.near_stop) {
      const r = await rozpoznatZastavku(ctx, args.near_stop);
      const s = r.skupina ?? ctx.zastavky.skupinaPodleGtfs(r.gtfsIds[0] ?? "");
      if (s) bod = { nazev: s.nazev, lat: s.lat, lon: s.lon };
    }
    const polohy = await ctx.cache.ziskat(`polohy:${linka}`, ctx.cacheS.vehicles * 1000, () => ctx.golemio.polohy(linka));
    const vozidla = polohy
      .filter((p) => (p.properties.trip.gtfs.route_short_name ?? "").toUpperCase() === linka)
      .map((p) => {
        const [lon, lat] = p.geometry.coordinates;
        const lp = p.properties.last_position;
        const reg = p.properties.trip.vehicle_registration_number;
        return {
          vozidlo: reg === null || reg === undefined ? null : String(reg),
          linka: p.properties.trip.gtfs.route_short_name ?? linka,
          cil: p.properties.trip.gtfs.trip_headsign ?? null,
          trip_id: p.properties.trip.gtfs.trip_id,
          lat,
          lon,
          smer_deg: lp.bearing ?? null,
          zpozdeni_s: lp.delay?.actual ?? null,
          posledni_zastavka: ref(ctx, lp.last_stop?.id),
          dalsi_zastavka: ref(ctx, lp.next_stop?.id),
          zruseno: lp.is_canceled ?? false,
          sledovano: lp.tracking ?? true,
          aktualizace: casNaPrahu(lp.origin_timestamp),
          vzdalenost_m: bod ? vzdalenostM(bod.lat, bod.lon, lat, lon) : null,
        };
      });
    if (bod) vozidla.sort((a, b) => (a.vzdalenost_m ?? 0) - (b.vzdalenost_m ?? 0));
    return { linka, zastavka: bod, vozidla: vozidla.slice(0, args.limit), aktualizovano: doPrahy(ctx.now()) };
  },
});
