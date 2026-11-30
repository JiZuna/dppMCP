import { z } from "zod";
import { DppError } from "../errors.js";
import { casNaPrahu, doPrahy } from "../time.js";
import { IsoCas, LinkaVstup, nastroj, TypVozidla, typVozidla, ZastavkaVstup } from "./common.js";
import { rozpoznatZastavku } from "./resolve.js";

const Odjezd = z.object({
  linka: z.string(),
  typ: TypVozidla,
  cil: z.string().describe("Cílová zastávka spoje (z jízdního řádu)"),
  nastupiste: z.string().nullable(),
  gtfs_stop_id: z.string(),
  odjezd_plan: IsoCas,
  odjezd_odhad: IsoCas.nullable().describe("Plán + zpoždění; null, když odhad není"),
  zpozdeni_s: z.number().nullable(),
  zpozdeni_k_dispozici: z.boolean(),
  zruseno: z.boolean(),
  ve_stanici: z.boolean(),
  nocni: z.boolean(),
  nahradni_doprava: z.boolean(),
  bezbarierove: z.boolean().nullable(),
  trip_id: z.string(),
});

export const getDepartures = nastroj({
  name: "get_departures",
  description:
    "Živé odjezdy ze zastávky PID včetně zpoždění a zrušených spojů. Zastávka jako název (i bez diakritiky) nebo GTFS id. " +
    "Volitelně jen vybrané linky. Výstup neobsahuje informační texty z tabulí; když na zastávce nějaké platí, " +
    "je ma_infotexty true a text vrátí get_disruptions.",
  vstup: z
    .object({
      stop: ZastavkaVstup.describe("Název zastávky nebo GTFS id (např. U957Z1P)"),
      lines: z.array(LinkaVstup).max(20).optional().describe("Jen tyto linky, např. [\"21\", \"B\"]"),
      limit: z.number().int().min(1).max(50).default(10).describe("Nejvýš kolik odjezdů (1–50)"),
      minutes_after: z.number().int().min(1).max(360).default(60).describe("Časové okno v minutách od teď (1–360)"),
    })
    .strict(),
  vystup: z.object({
    zastavka: z.object({ nazev: z.string().nullable(), obec: z.string().nullable(), gtfs_ids: z.array(z.string()) }),
    odjezdy: z.array(Odjezd),
    ma_infotexty: z.boolean(),
    aktualizovano: IsoCas,
  }),
  anotace: { title: "Odjezdy ze zastávky", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  async spustit(args, ctx) {
    const z_ = await rozpoznatZastavku(ctx, args.stop);
    const filtr = args.lines ? new Set(args.lines.map((l) => normalizovatLinku(l, ctx.zastavky.nazevLinky.bind(ctx.zastavky)))) : null;
    // Golemio v2 neumí filtr linek: s filtrem se načte víc odjezdů a vyfiltrují se tady.
    const pozadovano = filtr ? 300 : args.limit;
    const klic = `odjezdy:${z_.gtfsIds.join(",")}:${args.minutes_after}:${pozadovano}`;
    const data = await ctx.cache.ziskat(klic, ctx.cacheS.departures * 1000, () => ctx.golemio.odjezdy(z_.gtfsIds, args.minutes_after, pozadovano));

    const odjezdy = [];
    for (const d of data.odjezdy) {
      const linka = d.route.short_name ?? "";
      if (filtr && !filtr.has(linka.toUpperCase())) continue;
      const plan = casNaPrahu(d.departure_timestamp.scheduled);
      if (!plan) throw new DppError("neplatna_odpoved", "Golemio vrátilo neplatný čas odjezdu.");
      odjezdy.push({
        linka,
        typ: typVozidla(d.route.type),
        cil: d.trip.headsign,
        nastupiste: d.stop.platform_code ?? null,
        gtfs_stop_id: d.stop.id,
        odjezd_plan: plan,
        odjezd_odhad: casNaPrahu(d.departure_timestamp.predicted),
        zpozdeni_s: d.delay?.is_available ? (d.delay.seconds ?? null) : null,
        zpozdeni_k_dispozici: d.delay?.is_available ?? false,
        zruseno: d.trip.is_canceled ?? false,
        ve_stanici: d.trip.is_at_stop ?? false,
        nocni: d.route.is_night ?? false,
        nahradni_doprava: d.route.is_substitute_transport ?? false,
        bezbarierove: d.trip.is_wheelchair_accessible ?? null,
        trip_id: d.trip.id,
      });
      if (odjezdy.length >= args.limit) break;
    }
    return {
      zastavka: { nazev: z_.skupina?.nazev ?? null, obec: z_.skupina?.obec ?? null, gtfs_ids: z_.gtfsIds },
      odjezdy,
      ma_infotexty: data.pocetInfotextu > 0,
      aktualizovano: doPrahy(ctx.now()),
    };
  },
});

/** "l15" → "15" (přes číselník linek), "b" → "B". */
export function normalizovatLinku(l: string, nazevLinky: (routeId: string) => string): string {
  const u = l.trim().toUpperCase();
  return /^L\d+$/.test(u) ? nazevLinky(u).toUpperCase() : u;
}
